// Measures what each kind of plugin-storage record costs, with realistic records written through
// the plugin's own stores, on the memory host (whose `kv.usage()` sums as Ether's does: stored
// bytes plus 256 per key). Run: `node scripts/measure-storage.ts`.

import { createHash } from "node:crypto";

import { ReleaseStore, bucketOf, type SceneReleases } from "../src/playback/store.ts";
import { PackStore } from "../src/playback/pack-store.ts";
import { PutAside } from "../src/playback/put-aside.ts";
import { afterPass, asGood } from "../src/playback/readiness.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ViewerState } from "../src/stash/viewer-state.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { IMAGE_BUCKET_BYTES } from "../src/storage.ts";

const hex = (n: number, seed: number) => {
  let out = "";
  for (let k = 0; out.length < n; k++) out += createHash("sha1").update(`${seed}/${k}`).digest("hex");
  return out.slice(0, n);
};
const uuid = (i: number) => {
  const h = hex(32, i);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/** A torrent as Ether's indexer search returns it, after rule (f): a real-length release name. */
const torrent = (i: number, k: number): Candidate => ({
  infoHash: hex(40, i * 31 + k),
  title: `BrazzersExxtra.24.11.${10 + k}.Jane.Doe.And.Johnny.Example.Something.Long.Enough.XXX.2160p.MP4-WRB[XC]`,
  size: 4_812_345_678 + k,
  seeders: 120 + k,
  cached: k % 2 === 0,
  indexer: "The Pirate Bay",
  score: 1450 - k,
  resolution: 2160,
});
/** A Usenet release: the NZB URL is the long part. */
const usenet = (i: number, k: number): Candidate => ({
  nzbRef: `https://api.nzbgeek.info/api?t=get&id=${hex(32, i * 17 + k)}&apikey=${hex(32, 7)}`,
  title: `BrazzersExxtra.24.11.${10 + k}.Jane.Doe.XXX.1080p.HEVC.x265.PRT`,
  size: 1_234_567_890,
  indexer: "NZBgeek",
  score: 1200,
  resolution: 1080,
});

type Row = { what: string; unit: string; bytes: number };
const rows: Row[] = [];

async function perUnit(what: string, unit: string, count: number, write: (host: MemoryHost, i: number) => Promise<void>) {
  const host = new MemoryHost();
  const before = (await host.kv.usage!()).bytes;
  for (let i = 0; i < count; i++) await write(host, i);
  const after = await host.kv.usage!();
  rows.push({ what, unit, bytes: Math.round((after.bytes - before) / count) });
  return after;
}

const N = 5000;
// 5 Releases (3 torrents, 2 Usenet), as `findReleases` keeps at most 5.
await perUnit("Release record, 5 Releases", "Scene", N, async (host, i) => {
  const record: SceneReleases = { releases: [torrent(i, 0), torrent(i, 1), torrent(i, 2), usenet(i, 3), usenet(i, 4)], checkedAt: 1_763_600_000_000, searchedAt: 1_763_600_000_000, servedAt: 1_763_600_000_000 };
  await new ReleaseStore(host).update(uuid(i), () => record);
});
await perUnit("Release record, 1 Release", "Scene", N, async (host, i) => {
  await new ReleaseStore(host).update(uuid(i), () => ({ releases: [torrent(i, 0)], checkedAt: 1_763_600_000_000, searchedAt: 1_763_600_000_000 }));
});
await perUnit("Release record, nothing found", "Scene", N, async (host, i) => {
  await new ReleaseStore(host).update(uuid(i), () => ({ releases: [], checkedAt: 1_763_600_000_000, searchedAt: 1_763_600_000_000 }));
});
/** 20 torrents put aside for good (the cap). */
const twentyAside = (i: number) => Array.from({ length: 20 }, (_, k) => k).reduce((aside, k) => aside.add({ infoHash: hex(40, i * 101 + k) }, "failedToPlay", 1), PutAside.none);
await perUnit("Release record, 5 Releases + 20 put aside (the cap)", "Scene", 2000, async (host, i) => {
  await new ReleaseStore(host).update(uuid(i), () => ({ releases: [torrent(i, 0), torrent(i, 1), torrent(i, 2), usenet(i, 3), usenet(i, 4)], checkedAt: 1, searchedAt: 1_763_600_000_000, putAside: twentyAside(i) }));
});
await perUnit("Watch history (resume, duration, plays, O, rating, playedAt)", "Scene watched", N, async (host, i) => {
  await new ViewerState(host.kv, "12").update(uuid(i), () => ({ resume: 1234.567, duration: 3456.789, plays: 3, o: 1, rating: 80, playedAt: 1_763_600_000_000 }));
});
await perUnit("Favourite Performer", "favourite", 1000, async (host, i) => {
  await new ViewerState(host.kv, "12").setFavourite("performer", uuid(i), true);
});
await perUnit("Performer rating", "rating", 1000, async (host, i) => {
  await new ViewerState(host.kv, "12").setRating("performer", uuid(i), 80);
});
await perUnit("Preset (a typical Scene filter)", "preset", 200, async (host, i) => {
  await new ViewerState(host.kv, "12").savePreset({
    mode: "SCENES",
    name: `Favourites in 4K ${i}`,
    find_filter: { q: "", page: 1, per_page: 40, sort: "date", direction: "DESC" },
    object_filter: { performer_favorite: true, resolution: { value: "FOUR_K", modifier: "GREATER_THAN" }, tags: { value: [uuid(i), uuid(i + 1)], modifier: "INCLUDES", depth: 0 } },
    ui_options: { display_mode: 0, zoom_index: 1 },
  });
});
// An image ref as `rememberImage` stores it: id → [blob ref, media type].
await perUnit("Image ref", "image", N, async (host, i) => {
  const id = uuid(i);
  const key = `images/${id.slice(0, 2)}`;
  const group = JSON.parse((await host.kv.get(key)) ?? "{}") as Record<string, unknown>;
  group[id] = [`blob:${hex(64, i)}`, "image/jpeg"];
  await host.kv.put(key, JSON.stringify(group));
});

// A Pack Release kept short (`PackFileRef`), an NZB Pack's file in each state (`readiness.ts`): the
// characters it takes in its Scene's record (the Pack's blob is durable storage, not counted here).
{
  const T = 1_764_700_000_000;
  const pack: Candidate = { nzbRef: `https://api.nzbgeek.info/api?t=get&id=${hex(32, 1)}&apikey=${hex(32, 7)}`, title: "BrazzersExxtra.SiteRip.2024.XXX.1080p", size: 99_000_000_000, indexer: "NZBgeek", score: 1200, resolution: 1080 };
  const file = { index: 3, path: "BrazzersExxtra.24.11.10.Jane.Doe.And.Johnny.Example.XXX.1080p.mp4", size: 1_234_567_890 };
  const chosen: Candidate = { ...pack, fileIndex: file.index, file: file.path, fileSize: file.size };
  for (const [what, c] of [
    ["never checked", chosen],
    ["good", asGood(chosen, T)],
    ["couldn't be checked", afterPass(chosen, T)],
  ] as const) {
    const host = new MemoryHost();
    await new PackStore(host).put(`n:${pack.nzbRef}`, [file], T, pack);
    await new ReleaseStore(host).update(uuid(0), () => ({ releases: [c], checkedAt: T }));
    const kept = (JSON.parse((await host.kv.get(bucketOf(uuid(0))))!) as Record<string, { releases: unknown[] }>)[uuid(0)]!.releases[0];
    rows.push({ what: `Pack Release (NZB file, short), ${what}`, unit: "Release", bytes: JSON.stringify(kept).length });
  }
}

const pad = (s: string, n: number) => s.padEnd(n);
console.log(pad("Record", 62) + pad("Per", 16) + "Bytes");
for (const r of rows) console.log(pad(r.what, 62) + pad(r.unit, 16) + r.bytes);

// Headroom: 50,000 Scenes searched (half with 5 Releases, a quarter with 1, a quarter nothing
// found; one in ten with 20 put aside), 60,000 images seen, and 10 Viewers who each watched
// 2,000 Scenes, starred 300 Performers, rated 100 and saved 20 presets. Everything is written
// through the plugin's own stores, so the caps apply as they would in Ether.
{
  const host = new MemoryHost();
  const store = new ReleaseStore(host);
  const scenes = 50_000;
  for (let i = 0; i < scenes; i++) {
    const kind = i % 4;
    const releases = kind < 2 ? [torrent(i, 0), torrent(i, 1), torrent(i, 2), usenet(i, 3), usenet(i, 4)] : kind === 2 ? [torrent(i, 0)] : [];
    await store.update(uuid(i), () => ({ releases, checkedAt: i, searchedAt: 1_763_600_000_000 + i, ...(i % 10 === 0 ? { putAside: twentyAside(i) } : {}) }));
  }
  const afterReleases = await host.kv.usage!();
  const counts = await store.counts();
  for (let i = 0; i < 60_000; i++) {
    const id = uuid(1_000_000 + i);
    const key = `images/${id.slice(0, 2)}`;
    const group = JSON.parse((await host.kv.get(key)) ?? "{}") as Record<string, unknown>;
    group[id] = [`blob:${hex(64, i)}`, "image/jpeg"];
    let size = JSON.stringify(group).length;
    for (const old of Object.keys(group)) {
      if (size <= IMAGE_BUCKET_BYTES) break;
      if (old === id) continue;
      size -= JSON.stringify(old).length + JSON.stringify(group[old]).length + 2;
      delete group[old];
    }
    await host.kv.put(key, JSON.stringify(group));
  }
  const afterImages = await host.kv.usage!();
  for (let v = 1; v <= 10; v++) {
    const s = new ViewerState(host.kv, String(v));
    for (let i = 0; i < 2000; i++) await s.update(uuid(v * 10_000 + i), () => ({ resume: 1234.5, duration: 3456.7, plays: 2, playedAt: 1_763_600_000_000 }));
    for (let i = 0; i < 300; i++) await s.setFavourite("performer", uuid(500_000 + i), true);
    for (let i = 0; i < 100; i++) await s.setRating("performer", uuid(600_000 + i), 80);
    for (let i = 0; i < 20; i++) await s.savePreset({ mode: "SCENES", name: `p${i}`, find_filter: { per_page: 40, sort: "date", direction: "DESC" }, object_filter: { performer_favorite: true }, ui_options: {} });
  }
  const end = await host.kv.usage!();
  const m = (b: number) => (b / 1024 / 1024).toFixed(1);
  console.log(`\nHeadroom run: ${scenes} Scenes written, ${counts.scenes} kept (${counts.available} with Releases)`);
  console.log(`  Releases: ${m(afterReleases.bytes)} MiB; images: ${m(afterImages.bytes - afterReleases.bytes)} MiB; 10 Viewers: ${m(end.bytes - afterImages.bytes)} MiB`);
  console.log(`  Total: ${m(end.bytes)} of ${m(end.quotaBytes)} MiB, ${end.keys} of ${end.quotaKeys} keys`);
}
