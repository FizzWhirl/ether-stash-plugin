// Scenes a Favourite gains on StashDB are Matched on its next pass (pack-favourites-match ticket 05,
// `src/playback/pack-favourites.ts`): against every Pack kept and Matched for it, with no listing;
// Scenes Matched before are not Matched again; a new Pack the pass finds is listed and Matched
// against all the Favourite's Scenes. One Scene per file holds across passes: a new Scene that
// out-scores, or ties with, the Scene an earlier Match gave a file takes it from that Scene.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import { packFavouritesStep, RESCAN_MS, STATE_KEY } from "../src/playback/pack-favourites.ts";
import { recheckStep } from "../src/playback/recheck.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { awaitsFirstCheck } from "../src/playback/readiness.ts";

const T = 1_800_000_000_000;
const LATER = T + RESCAN_MS + 60_000;
const STUDIO = "a1000000-0000-4000-8000-000000000001";
const HASH = "3".repeat(40);
const NEW_HASH = "6".repeat(40);
const studio = { id: STUDIO, name: "WowGirls", parent: null };

let n = 0;
function scene(title: string, date: string, opts: Partial<StashScene> = {}): StashScene {
  n++;
  return { ...FakeStashDB.scene(n, T - n * 1000), id: `d${String(n).padStart(7, "0")}-0000-4000-8000-000000000000`, title, release_date: date, studio, duration: 1800, ...opts };
}

const PERFORMER = "b1000000-0000-4000-8000-000000000001";
const ann = { as: null, performer: { id: PERFORMER, name: "Ann Example", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } };
/** A Studio of the same name that is not the favourite one: its Scenes are the Performer's alone. */
const namesake = { id: "a1000000-0000-4000-8000-000000000009", name: "WowGirls", parent: null };

const files = (...paths: string[]): ReleaseFile[] => paths.map((path, index) => ({ index, path, size: 1e9 + index }));

function setup(packFiles: ReleaseFile[], scenes: StashScene[], opts: { performer?: boolean } = {}) {
  const calls: Array<Record<string, unknown>> = [];
  const title = opts.performer ? "WowGirls.Ann.Example.2023.MegaPACK" : "WowGirls.2023.54Clips.XXX.HEVC.x265.MegaPACK";
  const packs = [{ title, infoHash: HASH, seeders: 9, indexer: "x" }];
  const torrentFiles: Record<string, ReleaseFile[]> = { [HASH]: packFiles };
  const host = new MemoryHost({
    sources: { calls, search: (q: string) => (q === "WowGirls megapack" || q === "Ann Example megapack" ? packs : []), cached: [HASH, NEW_HASH], torrentFiles },
  });
  host.kv.put("favourites/viewer-1", JSON.stringify({ studio: [STUDIO], performer: opts.performer ? [PERFORMER] : [] }));
  const db = new FakeStashDB();
  db.scenes = [...scenes];
  for (const s of scenes) host.kinds!.upsert(KIND, [sceneToItem(s, false)]);
  /** A Scene StashDB gains for the Favourite. */
  const gain = (s: StashScene) => {
    db.scenes.push(s);
    host.kinds!.upsert(KIND, [sceneToItem(s, false)]);
  };
  /** A Pack the indexers start answering. */
  const release = (title: string, infoHash: string, list: ReleaseFile[]) => {
    packs.push({ title, infoHash, seeders: 9, indexer: "x" });
    torrentFiles[infoHash] = list;
  };
  const listings = () => calls.filter((c) => c.kind === "release_files").length;
  return { host, db, gain, release, listings };
}

async function run(host: MemoryHost, db: FakeStashDB, now: number, until?: (progress: string) => boolean) {
  let body: { continuation?: unknown } = {};
  for (let i = 0; i < 500; i++) {
    const step = await packFavouritesStep(host, now, db, body);
    if (step.done || until?.(step.progress)) return step;
    body = { continuation: step.continuation };
    now += step.continueInMs ?? 1000;
  }
  assert.fail("the run does not end");
}

const availability = (host: MemoryHost, id: string) => (host.storedItems(KIND).find((i) => i.id === id)?.fields as { availability?: string } | undefined)?.availability;
const filesOf = async (host: MemoryHost, id: string) => ((await new ReleaseStore(host).get(id))?.releases ?? []).map((r) => r.file);

describe("Scenes a Favourite gains, Matched on its next pass", () => {
  it("Matches a Scene StashDB adds later against the Packs kept, with no listing, and makes it Available", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const later = scene("Garden Party", "2023-06-12");
    const { host, db, gain, listings } = setup(files("WowGirls.23.05.01.Sunny.Smile.mp4", "WowGirls.23.06.12.Garden.Party.mp4"), [a]);
    await run(host, db, T);
    assert.equal(availability(host, a.id), "yes");
    const listed = listings();
    gain(later);
    const last = await run(host, db, LATER);
    assert.equal(listings(), listed, "no Pack listed again");
    assert.equal(availability(host, later.id), "yes");
    assert.deepEqual(await filesOf(host, later.id), ["WowGirls.23.06.12.Garden.Party.mp4"]);
    assert.match(last.progress, /1 Scene made Available/);
  });

  it("stores a gained Scene's file of a Pack since gone from the debrid cache unchecked, not Available", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const later = scene("Garden Party", "2023-06-12");
    const { host, db, gain } = setup(files("WowGirls.23.05.01.Sunny.Smile.mp4", "WowGirls.23.06.12.Garden.Party.mp4"), [a]);
    await run(host, db, T);
    assert.equal(availability(host, a.id), "yes");
    // The debrid service no longer holds the Pack.
    const resolve = host.sources!.resolve;
    host.sources = {
      resolve: async (q: Parameters<typeof resolve>[0]) =>
        q.kind === "debrid_check" ? { candidates: (q.infoHashes ?? []).map((infoHash: string) => ({ infoHash, cached: false })) } : resolve(q),
    } as typeof host.sources;
    gain(later);
    await run(host, db, LATER);
    const [r] = (await new ReleaseStore(host).get(later.id))?.releases ?? [];
    assert.equal(r?.file, "WowGirls.23.06.12.Garden.Party.mp4", "kept, for Play");
    assert.notEqual(r?.cached, true);
    assert.equal(availability(host, later.id), "no");
  });

  it("leaves a gained Scene's Match of a Pack whose download the Owner refuses for a later pass, taking no file from another Scene", async () => {
    const b = scene("Morning Light", "2023-05-01");
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, gain } = setup(files("WowGirls.23.05.01.Sunny.Smile.mp4"), [b]);
    await run(host, db, T);
    assert.deepEqual(await filesOf(host, b.id), ["WowGirls.23.05.01.Sunny.Smile.mp4"]);
    // The debrid service no longer holds the Pack, and "Cached torrents only" refuses its download.
    const resolve = host.sources!.resolve;
    host.sources = {
      resolve: async (q: Parameters<typeof resolve>[0]) =>
        q.kind === "debrid_check" ? { candidates: (q.infoHashes ?? []).map((infoHash: string) => ({ infoHash, cached: false })), cachedOnly: true } : resolve(q),
    } as typeof host.sources;
    gain(a);
    await run(host, db, LATER);
    assert.deepEqual(await filesOf(host, b.id), ["WowGirls.23.05.01.Sunny.Smile.mp4"], "b keeps its file");
    assert.equal(availability(host, b.id), "yes");
    assert.deepEqual(await filesOf(host, a.id), []);
    // Cached again: the next pass Matches a.
    host.sources = { resolve } as typeof host.sources;
    await run(host, db, LATER + RESCAN_MS + 60_000);
    assert.deepEqual(await filesOf(host, a.id), ["WowGirls.23.05.01.Sunny.Smile.mp4"]);
    assert.equal(availability(host, a.id), "yes");
    assert.deepEqual(await filesOf(host, b.id), []);
  });

  it("does not Match again a Scene Matched before, though a new Scene is Matched on the same pass", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const later = scene("Garden Party", "2023-06-12");
    const { host, db, gain } = setup(files("WowGirls.23.05.01.Sunny.Smile.mp4", "WowGirls.23.06.12.Garden.Party.mp4"), [a]);
    await run(host, db, T);
    // Play dropped its Release since (a failed Play, say): Matching it again would bring it back.
    await new ReleaseStore(host).update(a.id, () => ({ releases: [], checkedAt: T }));
    gain(later);
    await run(host, db, LATER);
    assert.deepEqual(await filesOf(host, a.id), []);
    assert.equal(availability(host, later.id), "yes");
  });

  it("lists a new Pack the pass finds and Matches it against all the Favourite's Scenes", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const b = scene("Blue Hour", "2023-07-03");
    const { host, db, release, listings } = setup(files("WowGirls.23.05.01.Sunny.Smile.mp4"), [a, b]);
    await run(host, db, T);
    assert.equal(availability(host, b.id), "no");
    const listed = listings();
    release("WowGirls.2023.Part.2.MegaPACK", NEW_HASH, files("WowGirls.23.07.03.Blue.Hour.mp4", "WowGirls.23.05.01.Sunny.Smile.2160p.mp4"));
    await run(host, db, LATER);
    assert.equal(listings(), listed + 1, "the new Pack listed, the old one not");
    assert.equal(availability(host, b.id), "yes");
    assert.deepEqual(await filesOf(host, b.id), ["WowGirls.23.07.03.Blue.Hour.mp4"]);
    assert.equal((await filesOf(host, a.id)).length, 2, "a Scene Matched before gains the new Pack's file too");
  });

  it("gives a file to a new Scene that out-scores the Scene an earlier Match gave it, which loses it", async () => {
    // Alone, b Matches a's file by its day and the Studio; a, added later, Matches it by its title too.
    const b = scene("Morning Light", "2023-05-01");
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, gain } = setup(files("WowGirls.23.05.01.Sunny.Smile.mp4"), [b]);
    await run(host, db, T);
    assert.deepEqual(await filesOf(host, b.id), ["WowGirls.23.05.01.Sunny.Smile.mp4"]);
    assert.equal(availability(host, b.id), "yes");
    gain(a);
    await run(host, db, LATER);
    assert.deepEqual(await filesOf(host, a.id), ["WowGirls.23.05.01.Sunny.Smile.mp4"]);
    assert.equal(availability(host, a.id), "yes");
    assert.deepEqual(await filesOf(host, b.id), [], "the weaker Match loses the file");
    assert.equal(availability(host, b.id), "no");
  });

  it("gives a file to neither when a new Same-day Scene ties with the Scene an earlier Match gave it", async () => {
    const d = scene("Blue Hour", "2023-05-03");
    const e = scene("Red Door", "2023-05-03");
    const { host, db, gain } = setup(files("WowGirls.23.05.03.mp4"), [d]);
    await run(host, db, T);
    assert.deepEqual(await filesOf(host, d.id), ["WowGirls.23.05.03.mp4"], "alone, the day's only file");
    gain(e);
    await run(host, db, LATER);
    assert.deepEqual(await filesOf(host, d.id), []);
    assert.equal(availability(host, d.id), "no");
    assert.deepEqual(await filesOf(host, e.id), []);
    assert.equal(availability(host, e.id), "no");
  });

  it("writes the same Scenes when a pass is lost after weighing its new Scenes, before writing them", async () => {
    const b = scene("Morning Light", "2023-05-01");
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, gain } = setup(files("WowGirls.23.05.01.Sunny.Smile.mp4"), [b]);
    await run(host, db, T);
    gain(a);
    await run(host, db, LATER, (progress) => /new Scenes against/.test(progress));
    assert.equal(availability(host, a.id), "no", "not written yet");
    await host.kv.delete(STATE_KEY);
    await run(host, db, LATER + 60_000);
    assert.deepEqual(await filesOf(host, a.id), ["WowGirls.23.05.01.Sunny.Smile.mp4"]);
    assert.equal(availability(host, a.id), "yes");
    assert.deepEqual(await filesOf(host, b.id), []);
    assert.equal(availability(host, b.id), "no");
  });

  it("gives a file two Favourites' Matches give to different Scenes to the stronger, the weaker losing it", async () => {
    // The Studio's Scene Matches the file by its day and the Studio; the Performer's, of a namesake
    // Studio, by its title too. The Studio is Matched first.
    const x = scene("Morning Light", "2023-05-01");
    const y = scene("Sunny Smile", "2023-05-01", { studio: namesake, performers: [ann] });
    const { host, db } = setup(files("WowGirls.23.05.01.Sunny.Smile.mp4"), [x, y], { performer: true });
    await run(host, db, T);
    assert.deepEqual(await filesOf(host, y.id), ["WowGirls.23.05.01.Sunny.Smile.mp4"]);
    assert.equal(availability(host, y.id), "yes");
    assert.deepEqual(await filesOf(host, x.id), [], "the weaker Match loses the file");
    assert.equal(availability(host, x.id), "no");
  });

  it("gives a file two Favourites' Matches tie on to neither", async () => {
    const x = scene("Sunny Smile", "2023-05-01");
    const y = scene("Sunny Smile", "2023-05-01", { studio: namesake, performers: [ann] });
    const { host, db } = setup(files("WowGirls.23.05.01.Sunny.Smile.mp4"), [x, y], { performer: true });
    await run(host, db, T);
    assert.deepEqual(await filesOf(host, x.id), []);
    assert.equal(availability(host, x.id), "no");
    assert.deepEqual(await filesOf(host, y.id), []);
    assert.equal(availability(host, y.id), "no");
  });

  it("takes a tied file from the Scene holding it, though its Match gave it another first", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, gain } = setup(files("WowGirls.23.05.01.Sunny.Smile.2160p.mp4", "WowGirls.23.05.01.Sunny.Smile.720p.mp4"), [a]);
    await run(host, db, T);
    const first = (await new ReleaseStore(host).get(a.id))!.releases[0]!;
    (host as unknown as { media: unknown }).media = {
      probe: async (q: { release?: { fileIndex?: number } }) => ({ durationSec: q.release?.fileIndex === first.fileIndex ? 300 : 1790 }),
    };
    await recheckStep(host, T + 120_000, db);
    assert.deepEqual(await filesOf(host, a.id), ["WowGirls.23.05.01.Sunny.Smile.2160p.mp4"], "the wrong length put aside, the Pack's next file held");
    // The same Scene twice on StashDB: it ties with a on both files.
    gain(scene("Sunny Smile", "2023-05-01"));
    await run(host, db, LATER);
    assert.deepEqual(await filesOf(host, a.id), []);
    assert.equal(availability(host, a.id), "no");
  });

  it("after a wrong length found while a Match takes a Scene's file from it, tries none of the files given another Scene or tied", async () => {
    const b = scene("Morning Light", "2023-05-01");
    const c = scene("Evening Glow", "2023-05-01");
    // b's own; c's (b Matches it by the day and the Studio); the day alone, which b and c tie on.
    const { host, db, gain } = setup(files("WowGirls.23.05.01.Morning.Light.mp4", "WowGirls.23.05.01.Evening.Glow.mp4", "WowGirls.23.05.01.mp4"), [b, c]);
    await run(host, db, T);
    const first = (await new ReleaseStore(host).get(b.id))!.releases[0]!;
    assert.equal(first.file, "WowGirls.23.05.01.Morning.Light.mp4");
    // The same Scene twice on StashDB: it ties with b on b's file, which goes to neither.
    gain(scene("Morning Light", "2023-05-01"));
    await run(host, db, LATER, (progress) => /new Scenes against/.test(progress));
    (host as unknown as { media: unknown }).media = {
      probe: async (q: { release?: { fileIndex?: number } }) => ({ durationSec: q.release?.fileIndex === first.fileIndex ? 300 : 1790 }),
    };
    await recheckStep(host, LATER + 120_000, db);
    assert.deepEqual(await filesOf(host, b.id), [], "neither c's file nor the tied one");
    assert.deepEqual(await filesOf(host, c.id), ["WowGirls.23.05.01.Evening.Glow.mp4"]);
  });

  it("drops what a lost pass decided but never wrote once its Favourite is un-starred", async () => {
    const b = scene("Morning Light", "2023-05-01");
    const a = scene("Sunny Smile", "2023-05-01");
    // b Matches both by the day and the Studio; a, gained later, by its title too.
    const { host, db, gain } = setup(files("WowGirls.23.05.01.Sunny.Smile.720p.mp4", "WowGirls.23.05.01.Sunny.Smile.2160p.mp4"), [b]);
    await run(host, db, T);
    const first = (await new ReleaseStore(host).get(b.id))!.releases[0]!;
    gain(a);
    await run(host, db, LATER, (progress) => /new Scenes against/.test(progress));
    // The pass is lost before its Scenes are written; the next starts, and the Favourite is un-starred.
    await host.kv.delete(STATE_KEY);
    await run(host, db, LATER + 60_000, () => true);
    await host.kv.put("favourites/viewer-1", JSON.stringify({ studio: [], performer: [] }));
    await run(host, db, LATER + 120_000);
    (host as unknown as { media: unknown }).media = {
      probe: async (q: { release?: { fileIndex?: number } }) => ({ durationSec: q.release?.fileIndex === first.fileIndex ? 300 : 1790 }),
    };
    await recheckStep(host, LATER + 180_000, db);
    assert.equal((await filesOf(host, b.id)).length, 1, "the Pack's other file, b's by the record, takes its place");
    assert.notEqual((await filesOf(host, b.id))[0], first.file);
  });

  it("writes a Scene not Available though StashDB or Ether fail once on the way", async () => {
    const b = scene("Morning Light", "2023-05-01");
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, gain } = setup(files("WowGirls.23.05.01.Sunny.Smile.mp4"), [b]);
    await run(host, db, T);
    gain(a);
    const realScene = db.scene.bind(db);
    let sceneFails = 1;
    db.scene = async (id: string) => {
      if (id === b.id && sceneFails-- > 0) throw new Error("StashDB is down");
      return realScene(id);
    };
    const kinds = host.kinds!;
    const realUpsert = kinds.upsert.bind(kinds);
    let upsertFails = 1;
    kinds.upsert = (async (kind: string, items: { id: string; fields?: { availability?: string } }[]) => {
      if (items.some((i) => i.id === b.id && i.fields?.availability === "no") && upsertFails-- > 0) throw new Error("Ether is busy");
      return realUpsert(kind, items as never);
    }) as typeof kinds.upsert;
    await run(host, db, LATER).catch(() => undefined);
    await run(host, db, LATER + 60_000);
    assert.deepEqual(await filesOf(host, b.id), []);
    assert.equal(availability(host, b.id), "no");
  });

  it("keeps a Scene Available that loses one Pack file when another Release still starts at once", async () => {
    const b = scene("Morning Light", "2023-05-01");
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, gain } = setup(files("WowGirls.23.05.01.Sunny.Smile.mp4"), [b]);
    await run(host, db, T);
    const store = new ReleaseStore(host);
    const own = { title: "WowGirls.23.05.01.Morning.Light.1080p", infoHash: "7".repeat(40), cached: true };
    const was = (await store.get(b.id))!;
    await store.update(b.id, () => ({ ...was, releases: [...was.releases, own] }));
    gain(a);
    await run(host, db, LATER);
    assert.deepEqual(await filesOf(host, b.id), [undefined], "its own Release kept");
    assert.equal(availability(host, b.id), "yes");
  });
});

describe("Scenes a Favourite gains, Matched in its NZB Packs", () => {
  const NZB = "https://nzb.example/pack-1";

  function nzbSetup(packFiles: ReleaseFile[], scenes: StashScene[]) {
    const calls: Array<Record<string, unknown>> = [];
    const clock = { now: T };
    const pack = { title: "WowGirls.2023.SiteRip.XXX.MegaPACK", nzbRef: NZB, indexer: "x" };
    const probe: Record<string, { durationSec: number }> = {};
    for (const f of packFiles) probe[`${NZB}#${f.index}`] = { durationSec: 1800 };
    const host = new MemoryHost({
      sources: {
        calls,
        search: (q: string) => (q === "WowGirls siterip" ? [pack] : []),
        nzbFiles: { [NZB]: packFiles },
        usenet: { probe, daily: { perDay: 20, now: () => clock.now } },
      },
    });
    host.kv.put("favourites/viewer-1", JSON.stringify({ studio: [STUDIO], performer: [] }));
    const db = new FakeStashDB();
    db.scenes = [...scenes];
    for (const s of scenes) host.kinds!.upsert(KIND, [sceneToItem(s, false)]);
    const gain = (s: StashScene) => {
      db.scenes.push(s);
      host.kinds!.upsert(KIND, [sceneToItem(s, false)]);
    };
    const listings = () => calls.filter((c) => c.kind === "release_files").length;
    const checked = () => calls.filter((c) => c.kind === "usenet_check").map((c) => (c.candidate as { fileIndex?: number }).fileIndex);
    return { host, db, clock, gain, listings, checked };
  }

  async function runAt(host: MemoryHost, db: FakeStashDB, clock: { now: number }) {
    let body: { continuation?: unknown } = {};
    for (let i = 0; i < 500; i++) {
      const step = await packFavouritesStep(host, clock.now, db, body);
      if (step.done) return step;
      body = { continuation: step.continuation };
      clock.now += step.continueInMs ?? 1000;
    }
    assert.fail("the run does not end");
  }

  it("stores a gained Scene's NZB Pack file unchecked, with no listing, and makes it Available once its own check passes", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const later = scene("Garden Party", "2023-06-12");
    const { host, db, clock, gain, listings, checked } = nzbSetup(files("WowGirls.23.05.01.Sunny.Smile.mp4", "WowGirls.23.06.12.Garden.Party.mp4"), [a]);
    await runAt(host, db, clock);
    assert.equal(availability(host, a.id), "yes");
    const listed = listings();
    gain(later);
    clock.now = LATER;
    await runAt(host, db, clock);
    assert.equal(listings(), listed, "no Pack listed again");
    assert.deepEqual(checked(), [0, 1], "its own file checked");
    assert.deepEqual(await filesOf(host, later.id), ["WowGirls.23.06.12.Garden.Party.mp4"]);
    assert.equal(availability(host, later.id), "yes");
  });

  it("gives an NZB Pack's file to a gained Scene that out-scores the Scene an earlier Match gave it, which loses it", async () => {
    const b = scene("Morning Light", "2023-05-01");
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, clock, gain } = nzbSetup(files("WowGirls.23.05.01.Sunny.Smile.mp4"), [b]);
    await runAt(host, db, clock);
    assert.equal(availability(host, b.id), "yes");
    gain(a);
    clock.now = LATER;
    await runAt(host, db, clock);
    assert.deepEqual(await filesOf(host, b.id), []);
    assert.equal(availability(host, b.id), "no");
    assert.deepEqual(await filesOf(host, a.id), ["WowGirls.23.05.01.Sunny.Smile.mp4"]);
    assert.equal(availability(host, a.id), "yes");
  });
});

describe("Scenes a Favourite gains, Matched against a torrent known by Ether's descriptor alone", () => {
  // Merged from main's descriptor torrents (cc3db84): `debrid_check` takes info hashes only, so the
  // Pack is asked again through `release_files` (kindresolver.go at 9e06f652a) before the Match.
  const REF = "r1:" + "ef".repeat(32);
  const READ = "8".repeat(40);

  it("asks debrid through `release_files` first, and stores the file of one no longer held unchecked, not Available", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const later = scene("Garden Party", "2023-06-12");
    const calls: Array<Record<string, unknown>> = [];
    const host = new MemoryHost({
      sources: {
        calls,
        search: (q: string) => (q === "WowGirls megapack" ? [{ title: "WowGirls.2023.54Clips.XXX.HEVC.x265.MegaPACK", torrentRef: REF, seeders: 9, indexer: "x" }] : []),
        cached: [READ],
        descriptors: { [REF]: READ },
        torrentFiles: { [READ]: files("WowGirls.23.05.01.Sunny.Smile.mp4", "WowGirls.23.06.12.Garden.Party.mp4") },
      },
    });
    host.kv.put("favourites/viewer-1", JSON.stringify({ studio: [STUDIO], performer: [] }));
    const db = new FakeStashDB();
    db.scenes = [a];
    host.kinds!.upsert(KIND, [sceneToItem(a, false)]);
    await run(host, db, T);
    assert.equal(availability(host, a.id), "yes");
    // The debrid service no longer holds it: Ether leaves `cached` out (`omitempty`).
    const resolve = host.sources!.resolve;
    const asked: unknown[] = [];
    host.sources = {
      resolve: async (q: Parameters<typeof resolve>[0]) => (q.kind === "release_files" && q.candidate ? (asked.push(q), { candidates: [{ ...q.candidate, infoHash: READ }] }) : resolve(q)),
    } as typeof host.sources;
    db.scenes.push(later);
    host.kinds!.upsert(KIND, [sceneToItem(later, false)]);
    await run(host, db, LATER);
    assert.ok(asked.length >= 1, "asked by its descriptor");
    const [r] = (await new ReleaseStore(host).get(later.id))?.releases ?? [];
    assert.equal(r?.file, "WowGirls.23.06.12.Garden.Party.mp4", "kept, for Play");
    assert.notEqual(r?.cached, true);
    assert.equal(awaitsFirstCheck(r!), false, "a torrent: no Usenet check");
    assert.equal(availability(host, later.id), "no");
  });
});
