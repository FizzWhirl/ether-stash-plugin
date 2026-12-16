// Favourites' Packs Matched ahead of Play (ticket 03, `src/playback/pack-favourites.ts`): a
// debrid-cached torrent Pack the job lists is Matched, file by file, against the Favourite's own
// Scenes, and each Matched Scene is made Available at once, kept out of "Newly prepared" and
// rechecked from a queue of its own.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import { GENDER_SETTING } from "../src/catalogue/filters.ts";
import { packFavouritesStep, RESCAN_MS, STATE_KEY } from "../src/playback/pack-favourites.ts";
import { readPrepared } from "../src/playback/prepared.ts";
import { recheckStep } from "../src/playback/recheck.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { awaitsFirstCheck } from "../src/playback/readiness.ts";

const T = 1_800_000_000_000;
const STUDIO = "a1000000-0000-4000-8000-000000000001";
const SUB = "a1000000-0000-4000-8000-000000000002";
const PERFORMER = "b1000000-0000-4000-8000-000000000001";
const HASH = "3".repeat(40);
const OTHER_HASH = "5".repeat(40);
const studio = { id: STUDIO, name: "WowGirls", parent: null };
const sub = { id: SUB, name: "WowGirls Extra", parent: { id: STUDIO, name: "WowGirls" } };
const performer = (name: string, id = PERFORMER) => ({
  as: null,
  performer: { id, name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null },
});

let n = 0;
function scene(title: string, date: string, opts: Partial<StashScene> = {}): StashScene {
  n++;
  return { ...FakeStashDB.scene(n, T - n * 1000), id: `c${String(n).padStart(7, "0")}-0000-4000-8000-000000000000`, title, release_date: date, studio, duration: 1800, ...opts };
}

const files = (...paths: string[]): ReleaseFile[] => paths.map((path, index) => ({ index, path, size: 1e9 + index }));

function setup(opts: { packFiles: ReleaseFile[]; scenes: StashScene[]; favourite?: { studio?: string[]; performer?: string[] }; packTitle?: string; search?: (q: string) => Record<string, unknown>[] }) {
  const calls: Array<Record<string, unknown>> = [];
  const pack = { title: opts.packTitle ?? "WowGirls.2023.54Clips.XXX.HEVC.x265.MegaPACK", infoHash: HASH, seeders: 9, indexer: "x" };
  const host = new MemoryHost({
    sources: {
      calls,
      search: opts.search ?? ((q: string) => (q === "WowGirls megapack" ? [pack] : [])),
      cached: [HASH, OTHER_HASH],
      torrentFiles: { [HASH]: opts.packFiles },
    },
  });
  host.kv.put("favourites/viewer-1", JSON.stringify({ studio: opts.favourite?.studio ?? [STUDIO], performer: opts.favourite?.performer ?? [] }));
  const db = new FakeStashDB();
  db.scenes = opts.scenes;
  for (const s of opts.scenes) host.kinds!.upsert(KIND, [sceneToItem(s, false)]);
  const of = (kind: string) => calls.filter((c) => c.kind === kind);
  return { host, db, of, pack };
}

/** One job run as Ether drives it, each call handed the last answer's `continuation`; `until` drops the run there. */
async function run(host: MemoryHost, db: FakeStashDB, now: number, until?: (progress: string) => boolean) {
  const steps = [];
  let body: { continuation?: unknown } = {};
  for (let i = 0; i < 500; i++) {
    const step = await packFavouritesStep(host, now, db, body);
    steps.push(step);
    if (step.done || until?.(step.progress)) return steps;
    body = { continuation: step.continuation };
    now += step.continueInMs ?? 1000;
  }
  assert.fail("the run does not end");
}

const availability = (host: MemoryHost, id: string) => (host.storedItems(KIND).find((i) => i.id === id)?.fields as { availability?: string } | undefined)?.availability;
const releasesOf = async (host: MemoryHost, id: string) => (await new ReleaseStore(host).get(id))?.releases ?? [];

describe("favourites' packs Matched ahead of Play", () => {
  it("makes a Favourite Studio's Scenes in a debrid-cached Pack Available, its sub-studios' too, each with its Pack file", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const c = scene("Garden Party", "2023-06-12", { studio: sub });
    const none = scene("Not In The Pack", "2023-07-01");
    const { host, db, of } = setup({
      scenes: [a, c, none],
      packFiles: files("WowGirls.23.05.01.Sunny.Smile.mp4", "WowGirls.Extra.23.06.12.Garden.Party.mp4", "WowGirls.23.08.08.Someone.Else.mp4"),
    });
    const steps = await run(host, db, T);
    assert.equal(availability(host, a.id), "yes");
    assert.equal(availability(host, c.id), "yes", "a sub-studio's Scene");
    assert.equal(availability(host, none.id), "no");
    const [r] = await releasesOf(host, a.id);
    assert.equal(r?.infoHash, HASH);
    assert.equal(r?.file, "WowGirls.23.05.01.Sunny.Smile.mp4");
    assert.equal((await releasesOf(host, c.id))[0]?.file, "WowGirls.Extra.23.06.12.Garden.Party.mp4");
    assert.equal((await releasesOf(host, none.id)).length, 0, "a file Matching none is left alone");
    assert.equal(of("usenet_check").length, 0);
    assert.equal(host.calls.upserts > 0, true);
    assert.deepEqual((await readPrepared(host.kv)).entries, [], "not in Newly prepared");
    assert.match(steps.at(-1)!.progress, /2 Scenes made Available/);
  });

  it("gives a file two Scenes Match to the stronger, and an even tie of Same-day Scenes to neither", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const b = scene("Morning Light", "2023-05-01");
    const d = scene("Blue Hour", "2023-05-03");
    const e = scene("Red Door", "2023-05-03");
    const { host, db } = setup({
      scenes: [a, b, d, e],
      // The first carries a's date and title (b Matches it by date and Studio only); the second
      // carries the day and the Studio alone, which d and e both Match as well as each other.
      packFiles: files("WowGirls.23.05.01.Sunny.Smile.mp4", "WowGirls.23.05.03.mp4"),
    });
    await run(host, db, T);
    assert.equal((await releasesOf(host, a.id))[0]?.file, "WowGirls.23.05.01.Sunny.Smile.mp4");
    assert.equal((await releasesOf(host, b.id)).length, 0, "the weaker Match gets nothing");
    assert.equal(availability(host, b.id), "no");
    assert.equal((await releasesOf(host, d.id)).length, 0, "an even tie: neither");
    assert.equal((await releasesOf(host, e.id)).length, 0, "an even tie: neither");
  });

  it("gives a Scene already Available the Pack file as another Release", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db } = setup({ scenes: [a], packFiles: files("WowGirls.23.05.01.Sunny.Smile.mp4") });
    const own: Candidate = { title: "WowGirls.23.05.01.Sunny.Smile.1080p", infoHash: OTHER_HASH, cached: true };
    await new ReleaseStore(host).update(a.id, () => ({ releases: [own], checkedAt: T - 1000 }));
    host.kinds!.upsert(KIND, [sceneToItem(a, true)]);
    const steps = await run(host, db, T);
    const releases = await releasesOf(host, a.id);
    assert.deepEqual(releases.map((r) => r.infoHash).sort(), [HASH, OTHER_HASH]);
    assert.equal(availability(host, a.id), "yes");
    assert.match(steps.at(-1)!.progress, /1 version added/);
  });

  it("Matches a Favourite Performer's every Scene, across StashDB pages and a Pack Matched over several calls", async () => {
    const name = "Ava Example";
    const scenes = Array.from({ length: 150 }, (_, i) => {
      const day = new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
      return scene(`Title Number ${i}`, day, { studio: { id: `s-${i}`, name: `Studio${i % 7}`, parent: null }, performers: [performer(name)] });
    });
    const paths = scenes.map((s, i) => `Studio${i % 7}.${s.release_date!.slice(2).replace(/-/g, ".")}.${name.replace(" ", ".")}.Title.Number.${i}.mp4`);
    const filler = Array.from({ length: 300 }, (_, i) => `Elsewhere.Clip.${i}.mp4`);
    const { host, db } = setup({
      scenes,
      packFiles: files(...paths, ...filler),
      favourite: { studio: [], performer: [PERFORMER] },
      search: (q) => (q === `${name} megapack` ? [{ title: `${name} MegaPACK`, infoHash: HASH, seeders: 9, indexer: "x" }] : []),
    });
    await run(host, db, T);
    for (const s of scenes) assert.equal(availability(host, s.id), "yes", s.title!);
    assert.ok(db.asked.length >= 2, "paged from StashDB");
  });

  it("does not Match a Pack again on a later pass", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db } = setup({ scenes: [a], packFiles: files("WowGirls.23.05.01.Sunny.Smile.mp4") });
    await run(host, db, T);
    // Play dropped the Release since (a failed Play, say): a second Matching would bring it back.
    await new ReleaseStore(host).update(a.id, () => ({ releases: [], checkedAt: T }));
    await run(host, db, T + RESCAN_MS + 60_000);
    assert.equal((await releasesOf(host, a.id)).length, 0);
  });

  it("Matches a Pack a Play listed before from its kept list, with no listing", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, of, pack } = setup({ scenes: [a], packFiles: files("WowGirls.23.05.01.Sunny.Smile.mp4") });
    const { PackStore } = await import("../src/playback/pack-store.ts");
    const { releaseKey } = await import("../src/playback/search.ts");
    await new PackStore(host).put(releaseKey(pack), files("WowGirls.23.05.01.Sunny.Smile.mp4"), T - 1000, pack);
    await run(host, db, T);
    assert.equal(of("release_files").length, 0, "no listing");
    assert.equal(availability(host, a.id), "yes");
  });

  it("is rechecked from a queue of its own: a wrong-length file is put aside and the Pack's next Matching file tried", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db } = setup({ scenes: [a], packFiles: files("WowGirls.23.05.01.Sunny.Smile.2160p.mp4", "WowGirls.23.05.01.Sunny.Smile.720p.mp4") });
    await run(host, db, T);
    const first = (await releasesOf(host, a.id))[0]!;
    assert.equal(first.file, "WowGirls.23.05.01.Sunny.Smile.720p.mp4", "the larger file first");
    const probed: unknown[] = [];
    (host as unknown as { media: unknown }).media = {
      probe: async (s: { release?: { fileIndex?: number } }) => (probed.push(s), { durationSec: s.release?.fileIndex === first.fileIndex ? 300 : 1790 }),
    };
    await recheckStep(host, T + 120_000, db);
    assert.ok(probed.length >= 1, "probed soon after, not a week later");
    const after = await releasesOf(host, a.id);
    assert.equal(after[0]?.file, "WowGirls.23.05.01.Sunny.Smile.2160p.mp4", "the Pack's next Matching file");
    assert.equal(availability(host, a.id), "yes");
  });

  it("counts a Same-day Scene the Owner's filters hide in a tie, so the Scene shown does not take its file", async () => {
    const a = scene("Sunny Smile", "2023-05-01", { performers: [performer("Ann Example")] });
    const hidden = scene("Morning Light", "2023-05-01", { performers: [performer("Bob Example", "b1000000-0000-4000-8000-000000000002")] });
    hidden.performers[0]!.performer.gender = "MALE";
    const { host, db } = setup({ scenes: [a, hidden], packFiles: files("WowGirls.23.05.01.mp4") });
    (host as unknown as { settings: unknown }).settings = { get: () => ({ [GENDER_SETTING("FEMALE")]: "required" }) };
    await run(host, db, T);
    assert.equal((await releasesOf(host, a.id)).length, 0, "an even tie with the hidden Scene: neither");
    assert.equal(availability(host, a.id), "no");
  });

  it("reads every Scene of the Favourite though one is edited on StashDB mid-pass", async () => {
    const scenes = Array.from({ length: 150 }, (_, i) => {
      const day = new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
      return scene(`Title Number ${i}`, day);
    });
    const paths = scenes.map((s, i) => `WowGirls.${s.release_date!.slice(2).replace(/-/g, ".")}.Title.Number.${i}.mp4`);
    const { host, db } = setup({ scenes, packFiles: files(...paths) });
    // After the first page, every Scene not yet read is edited: StashDB's newest edits come first.
    const read = new Set<string>();
    db.afterPage = (page) => {
      if (page !== 1) return;
      for (const s of db.scenes) if (!read.has(s.id)) s.updated = new Date(T + 60_000).toISOString();
    };
    const real = db.scenesByCreated.bind(db);
    db.scenesByCreated = async (...args: Parameters<typeof real>) => {
      const got = await real(...args);
      for (const s of got.scenes) read.add(s.id);
      return got;
    };
    const realUpdated = db.scenesByUpdated.bind(db);
    db.scenesByUpdated = async (...args: Parameters<typeof realUpdated>) => {
      const got = await realUpdated(...args);
      for (const s of got.scenes) read.add(s.id);
      return got;
    };
    await run(host, db, T);
    for (const s of scenes) assert.equal(availability(host, s.id), "yes", s.title!);
  });

  it("Matches a Pack again on the next pass when its Scenes were not all written before the pass was lost", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db } = setup({ scenes: [a], packFiles: files("WowGirls.23.05.01.Sunny.Smile.mp4") });
    await run(host, db, T, (progress) => /Matched .* to write/.test(progress));
    assert.equal(availability(host, a.id), "no", "not written yet");
    await host.kv.delete(STATE_KEY);
    await run(host, db, T + 60_000);
    assert.equal(availability(host, a.id), "yes");
  });

  it("after a wrong length, tries none of the Pack's files its Match gave another Scene or left tied, and puts the Pack aside", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const b = scene("Morning Light", "2023-05-01");
    const c = scene("Evening Glow", "2023-05-01");
    const { host, db, pack } = setup({
      scenes: [a, b, c],
      // a's own; b's (a Matches it by day and Studio, b by title too); and the day alone, which all three tie on.
      packFiles: files("WowGirls.23.05.01.Sunny.Smile.mp4", "WowGirls.23.05.01.Morning.Light.mp4", "WowGirls.23.05.01.mp4"),
    });
    await run(host, db, T);
    const first = (await releasesOf(host, a.id))[0]!;
    assert.equal(first.file, "WowGirls.23.05.01.Sunny.Smile.mp4");
    (host as unknown as { media: unknown }).media = {
      probe: async (s: { release?: { fileIndex?: number } }) => ({ durationSec: s.release?.fileIndex === first.fileIndex ? 300 : 1790 }),
    };
    await recheckStep(host, T + 120_000, db);
    const after = await new ReleaseStore(host).get(a.id);
    assert.deepEqual(after!.releases.map((r) => r.file), [], "neither b's file nor the tied one");
    assert.ok(after!.putAside?.has(pack, T + 120_000), "the Pack put aside for the Scene");
    assert.equal(availability(host, a.id), "no");
    assert.equal((await releasesOf(host, b.id))[0]?.file, "WowGirls.23.05.01.Morning.Light.mp4", "b keeps its own");
  });

  it("after a wrong length found while the Match's Scenes are still being written, tries none of the files it gave another Scene", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const b = scene("Morning Light", "2023-05-01");
    // More Scenes than one call writes, so Recheck can run between two calls of writing.
    const rest = Array.from({ length: 10 }, (_, i) => scene(`Scene ${i + 1}`, `2023-06-${String(i + 10)}`));
    const { host, db } = setup({
      scenes: [a, b, ...rest],
      packFiles: files("WowGirls.23.05.01.Sunny.Smile.mp4", "WowGirls.23.05.01.Morning.Light.mp4", ...rest.map((s) => `WowGirls.${s.release_date!.slice(2).replace(/-/g, ".")}.${s.title!.replace(" ", ".")}.mp4`)),
    });
    await run(host, db, T, (progress) => /made Available, [1-9]\d* left to write/.test(progress));
    const first = (await releasesOf(host, a.id))[0]!;
    assert.equal(first.file, "WowGirls.23.05.01.Sunny.Smile.mp4");
    (host as unknown as { media: unknown }).media = {
      probe: async (s: { release?: { fileIndex?: number } }) => ({ durationSec: s.release?.fileIndex === first.fileIndex ? 300 : 1790 }),
    };
    await recheckStep(host, T + 120_000, db);
    assert.deepEqual((await releasesOf(host, a.id)).map((r) => r.file), [], "not b's file");
    assert.equal(availability(host, a.id), "no");
  });

  it("is written as not Available by Recheck once its Pack's kept list is gone", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, pack } = setup({ scenes: [a], packFiles: files("WowGirls.23.05.01.Sunny.Smile.mp4") });
    await run(host, db, T);
    assert.equal(availability(host, a.id), "yes");
    const { PackIndex } = await import("../src/playback/pack-index.ts");
    const { releaseKey } = await import("../src/playback/search.ts");
    const span = await new PackIndex(host).get(releaseKey(pack));
    await host.cache!.delete(span!.b!);
    await recheckStep(host, T + 120_000, db);
    assert.equal(availability(host, a.id), "no");
  });
});

describe("favourites' packs Matched ahead of Play: a torrent known by Ether's descriptor alone", () => {
  // Merged from main's descriptor torrents (cc3db84): `torrentRef` alone, listed by its candidate
  // (`release_files` fetches the torrent, then asks debrid; kindresolver.go at 9e06f652a).
  const REF = "r1:" + "cd".repeat(32);
  const READ = "7".repeat(40);
  function described(packFiles: ReleaseFile[], scenes: StashScene[]) {
    const calls: Array<Record<string, unknown>> = [];
    const host = new MemoryHost({
      sources: {
        calls,
        search: (q: string) => (q === "WowGirls megapack" ? [{ title: "WowGirls.2023.54Clips.XXX.HEVC.x265.MegaPACK", torrentRef: REF, seeders: 9, indexer: "x" }] : []),
        cached: [READ],
        descriptors: { [REF]: READ },
        torrentFiles: { [READ]: packFiles },
      },
    });
    host.kv.put("favourites/viewer-1", JSON.stringify({ studio: [STUDIO], performer: [] }));
    const db = new FakeStashDB();
    db.scenes = scenes;
    for (const s of scenes) host.kinds!.upsert(KIND, [sceneToItem(s, false)]);
    return { host, db, calls };
  }

  it("is a torrent: its Matched Scene made Available at once, kept short by its descriptor, with no Usenet check", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, calls } = described(files("WowGirls.23.05.01.Sunny.Smile.mp4"), [a]);
    await run(host, db, T);
    assert.equal(availability(host, a.id), "yes");
    const [r] = await releasesOf(host, a.id);
    assert.equal(r?.torrentRef, REF);
    assert.equal(r?.infoHash, undefined, "the hash Ether read is not adopted");
    assert.equal(r?.cached, true);
    assert.equal(r?.file, "WowGirls.23.05.01.Sunny.Smile.mp4");
    assert.equal(awaitsFirstCheck(r!), false);
    assert.equal(calls.filter((c) => c.kind === "usenet_check").length, 0);
    const { bucketOf } = await import("../src/playback/store.ts");
    const raw = (JSON.parse((await host.kv.get(bucketOf(a.id)))!) as Record<string, { releases: Record<string, unknown>[] }>)[a.id]!.releases;
    assert.equal(raw[0]?.p, `t:${REF}`, "a short Pack Release, read back whole from the durable store");
  });

  it("kept before and found again by a pass's search, is asked through `release_files` first: one debrid holds nothing of stores its file uncached, not Available", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, calls } = described([], [a]);
    // Listed by an earlier Play, then dropped from the debrid cache (the fake holds nothing for it now).
    const { PackStore } = await import("../src/playback/pack-store.ts");
    const pack = { title: "WowGirls.2023.54Clips.XXX.HEVC.x265.MegaPACK", torrentRef: REF, seeders: 9, indexer: "x" };
    await new PackStore(host).put(`t:${REF}`, files("WowGirls.23.05.01.Sunny.Smile.mp4"), T - 86_400_000, pack);
    const resolve = host.sources!.resolve;
    host.sources = {
      resolve: async (q: Parameters<typeof resolve>[0]) => (q.kind === "release_files" && q.candidate ? (calls.push(q), { candidates: [{ ...q.candidate, infoHash: READ }] }) : resolve(q)),
    } as typeof host.sources;
    await run(host, db, T);
    assert.ok(calls.some((c) => c.kind === "release_files"), "asked by its descriptor");
    const [r] = await releasesOf(host, a.id);
    assert.equal(r?.file, "WowGirls.23.05.01.Sunny.Smile.mp4", "kept, for Play");
    assert.notEqual(r?.cached, true);
    assert.equal(availability(host, a.id), "no");
  });

  it("is rechecked through `release_files`: one debrid no longer holds leaves its Scene not Available", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, calls } = described(files("WowGirls.23.05.01.Sunny.Smile.mp4"), [a]);
    await run(host, db, T);
    assert.equal(availability(host, a.id), "yes");
    // The debrid service no longer holds it: Ether leaves `cached` out (`omitempty`).
    const resolve = host.sources!.resolve;
    host.sources = {
      resolve: async (q: Parameters<typeof resolve>[0]) => (q.kind === "release_files" && q.candidate ? (calls.push(q), { candidates: [{ ...q.candidate, infoHash: READ }] }) : resolve(q)),
    } as typeof host.sources;
    const before = calls.filter((c) => c.kind === "release_files").length;
    await recheckStep(host, T + 120_000, db);
    assert.equal(calls.filter((c) => c.kind === "release_files").length, before + 1, "asked by its descriptor");
    assert.equal(availability(host, a.id), "no");
  });
});
