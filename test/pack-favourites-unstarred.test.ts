// An un-starred Favourite keeps what is done and gets no new work (pack-favourites-match ticket 06,
// `src/playback/pack-favourites.ts`, `src/playback/pack-checks.ts`): its Scenes stay Available with
// their Pack Releases and its Packs stay kept, but it gets no pass and its Usenet checks waiting are
// dropped. Starred again, its next pass Matches only what is new.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import { packChecksWaiting } from "../src/playback/pack-checks.ts";
import { packFavouritesWanted, packFavouritesStep, RESCAN_MS } from "../src/playback/pack-favourites.ts";
import { PackStore } from "../src/playback/pack-store.ts";
import { recheckStep } from "../src/playback/recheck.ts";
import { keptKeyOf } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const T = Date.UTC(2027, 0, 10, 6, 0, 0);
const STUDIO = "a1000000-0000-4000-8000-000000000001";
const OTHER = "a2000000-0000-4000-8000-000000000001";
const HASH = "3".repeat(40);
const NEW_HASH = "4".repeat(40);
const NZB = "https://nzb.example/pack-1";
const OTHER_NZB = "https://nzb.example/pack-2";
const studio = { id: STUDIO, name: "WowGirls", parent: null };
const other = { id: OTHER, name: "Nubiles", parent: null };

let n = 0;
function scene(title: string, date: string, opts: Partial<StashScene> = {}): StashScene {
  n++;
  return { ...FakeStashDB.scene(n, T - n * 1000), id: `e${String(n).padStart(7, "0")}-0000-4000-8000-000000000000`, title, release_date: date, studio, duration: 1800, ...opts };
}

const files = (...paths: string[]): ReleaseFile[] => paths.map((path, index) => ({ index, path, size: 1e9 + index }));
const nameOf = (s: StashScene) => `${s.studio!.name}.${s.release_date!.slice(2).replace(/-/g, ".")}.${s.title!.replace(/ /g, ".")}.mp4`;

interface Packs {
  /** What each search answers. */
  search: Record<string, Record<string, unknown>[]>;
  torrentFiles?: Record<string, ReleaseFile[]>;
  nzbFiles?: Record<string, ReleaseFile[]>;
}

function setup(scenes: StashScene[], packs: Packs, perDay = 20) {
  const calls: Array<Record<string, unknown>> = [];
  const clock = { now: T };
  const daily = { perDay, now: () => clock.now };
  const probe: Record<string, { durationSec: number }> = {};
  for (const [ref, fs] of Object.entries(packs.nzbFiles ?? {})) for (const f of fs) probe[`${ref}#${f.index}`] = { durationSec: 1800 };
  const host = new MemoryHost({
    sources: {
      calls,
      search: (q: string) => packs.search[q] ?? [],
      cached: [HASH, NEW_HASH],
      torrentFiles: packs.torrentFiles ?? {},
      nzbFiles: packs.nzbFiles ?? {},
      usenet: { probe, daily },
    },
  });
  const db = new FakeStashDB();
  db.scenes = scenes;
  for (const s of scenes) host.kinds!.upsert(KIND, [sceneToItem(s, false)]);
  const of = (kind: string) => calls.filter((c) => c.kind === kind);
  return { host, db, clock, of, daily };
}

const star = (host: MemoryHost, viewer: string, studios: string[]) => host.kv.put(`favourites/${viewer}`, JSON.stringify({ studio: studios, performer: [] }));

/** One job run as Ether drives it; `clock.now` moves with each call's wait; `until` drops the run there. */
async function run(host: MemoryHost, db: FakeStashDB, clock: { now: number }, until?: (progress: string) => boolean) {
  const steps = [];
  let body: { continuation?: unknown } = {};
  for (let i = 0; i < 500; i++) {
    const step = await packFavouritesStep(host, clock.now, db, body);
    steps.push(step);
    clock.now += step.continueInMs ?? 1000;
    if (step.done || until?.(step.progress)) return steps;
    body = { continuation: step.continuation };
  }
  assert.fail("the run does not end");
}

const availability = (host: MemoryHost, id: string) => (host.storedItems(KIND).find((i) => i.id === id)?.fields as { availability?: string } | undefined)?.availability;
const releasesOf = async (host: MemoryHost, id: string) => (await new ReleaseStore(host).get(id))?.releases ?? [];

const torrentPack = { title: "WowGirls.2023.54Clips.XXX.MegaPACK", infoHash: HASH, seeders: 9, indexer: "x" };
const newTorrentPack = { title: "WowGirls.2024.30Clips.XXX.MegaPACK", infoHash: NEW_HASH, seeders: 9, indexer: "x" };
const nzbPack = { title: "WowGirls.2023.SiteRip.XXX.MegaPACK", nzbRef: NZB, indexer: "x" };
const otherNzbPack = { title: "Nubiles.2023.SiteRip.XXX.MegaPACK", nzbRef: OTHER_NZB, indexer: "x" };

describe("an un-starred Favourite keeps what is done and gets no new work", () => {
  it("keeps its Scenes Available with their Pack Releases and its Packs, and gets no pass", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, clock, of } = setup([a], { search: { "WowGirls megapack": [torrentPack] }, torrentFiles: { [HASH]: files(nameOf(a)) } });
    await star(host, "viewer-1", [STUDIO]);
    await run(host, db, clock);
    assert.equal(availability(host, a.id), "yes");

    await star(host, "viewer-1", []);
    clock.now += 30 * 86_400_000;
    const searches = of("indexer_search").length;
    assert.equal(await packFavouritesWanted(host, clock.now), false, "no pass is due");
    await run(host, db, clock);
    assert.equal(of("indexer_search").length, searches, "no search");
    assert.equal(availability(host, a.id), "yes");
    assert.equal((await releasesOf(host, a.id))[0]?.infoHash, HASH, "its Pack Release kept");
    assert.ok(await new PackStore(host).withRelease(keptKeyOf(torrentPack)), "its Pack kept");

    // Recheck treats it as any Available Scene: probed, of the right length, still Available.
    (host as unknown as { media: unknown }).media = { probe: async () => ({ durationSec: 1800 }) };
    await recheckStep(host, clock.now, db);
    assert.equal(availability(host, a.id), "yes");
    assert.equal((await releasesOf(host, a.id))[0]?.infoHash, HASH);
  });

  it("drops its Scenes' Usenet checks waiting, and keeps those of a Favourite still starred", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const b = scene("Garden Party", "2023-06-12", { studio: other });
    const { host, db, clock, of, daily } = setup(
      [a, b],
      { search: { "WowGirls siterip": [nzbPack], "Nubiles siterip": [otherNzbPack] }, nzbFiles: { [NZB]: files(nameOf(a)), [OTHER_NZB]: files(nameOf(b)) } },
      0,
    );
    await star(host, "viewer-1", [STUDIO, OTHER]);
    await run(host, db, clock);
    assert.equal(await packChecksWaiting(host), 2, "the day's checks were spent: both wait");

    await star(host, "viewer-1", [OTHER]);
    daily.perDay = 20;
    const before = of("usenet_check").length;
    const checks = () => of("usenet_check").slice(before).map((q) => (q.candidate as Candidate).nzbRef);
    clock.now = Date.UTC(2027, 0, 11, 0, 5);
    assert.equal(await packFavouritesWanted(host, clock.now), true);
    await run(host, db, clock);
    assert.deepEqual(checks(), [OTHER_NZB], "the un-starred Favourite's check dropped");
    assert.equal(availability(host, b.id), "yes");
    assert.equal(availability(host, a.id), "no");
    assert.equal((await releasesOf(host, a.id))[0]?.nzbRef, NZB, "its file stays, unchecked, for Play");
    assert.equal(await packChecksWaiting(host), 0);
  });

  it("stops a pass under way when its Favourite is un-starred", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, clock, of } = setup([a], { search: { "WowGirls megapack": [torrentPack] }, torrentFiles: { [HASH]: files(nameOf(a)) } });
    await star(host, "viewer-1", [STUDIO]);
    await run(host, db, clock, (p) => /searched "WowGirls megapack"/.test(p));
    await star(host, "viewer-1", []);
    await run(host, db, clock);
    assert.equal(of("release_files").length, 0, "nothing listed");
    assert.equal(availability(host, a.id), "no");
    assert.equal(await packFavouritesWanted(host, clock.now), false);
  });

  it("un-starred once a Pack is Matched, writes what the Match decided and Matches nothing more", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const b = scene("Garden Party", "2023-06-12");
    const { host, db, clock, of } = setup([a, b], {
      search: { "WowGirls megapack": [torrentPack, newTorrentPack] },
      torrentFiles: { [HASH]: files(nameOf(a)), [NEW_HASH]: files(nameOf(b)) },
    });
    await star(host, "viewer-1", [STUDIO]);
    await run(host, db, clock, (p) => /^Favourites' Packs: Matched .* to write/.test(p));
    await star(host, "viewer-1", []);
    await run(host, db, clock);
    assert.equal(availability(host, a.id), "yes", "the Match decided is written");
    assert.equal(of("release_files").length, 1, "the next Pack not listed");
    assert.equal(availability(host, b.id), "no");
  });

  it("starred again, Matches only what is new: no Pack listed or Matched twice", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const c = scene("Blue Hour", "2024-02-03");
    const search: Packs["search"] = { "WowGirls megapack": [torrentPack] };
    const { host, db, clock, of } = setup([a, c], { search, torrentFiles: { [HASH]: files(nameOf(a)), [NEW_HASH]: files(nameOf(c)) } });
    await star(host, "viewer-1", [STUDIO]);
    await run(host, db, clock);
    assert.equal(of("release_files").length, 1);
    await star(host, "viewer-1", []);
    clock.now += 86_400_000;
    await run(host, db, clock);

    // A new Pack appeared meanwhile.
    search["WowGirls megapack"] = [torrentPack, newTorrentPack];
    await star(host, "viewer-1", [STUDIO]);
    // Its next pass, when due as any Favourite's.
    clock.now += RESCAN_MS;
    assert.equal(await packFavouritesWanted(host, clock.now), true);
    const steps = await run(host, db, clock);
    assert.deepEqual(of("release_files").map((q) => q.infoHash ?? (q.candidate as Candidate).infoHash), [HASH, NEW_HASH], "the new Pack alone listed");
    assert.equal(availability(host, c.id), "yes");
    assert.equal((await releasesOf(host, a.id)).length, 1);
    assert.doesNotMatch(steps.at(-1)!.progress, /version/, "the kept Pack not Matched again");
    assert.match(steps.at(-1)!.progress, /1 Scene made Available/);
  });

  it("leaves a Favourite another Viewer still has as it was", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, clock, daily } = setup([a], { search: { "WowGirls siterip": [nzbPack] }, nzbFiles: { [NZB]: files(nameOf(a)) } }, 0);
    await star(host, "viewer-1", [STUDIO]);
    await star(host, "viewer-2", [STUDIO]);
    await run(host, db, clock);
    assert.equal(await packChecksWaiting(host), 1);
    await star(host, "viewer-1", []);
    clock.now = Date.UTC(2027, 0, 11, 0, 5);
    daily.perDay = 20;
    assert.equal(await packFavouritesWanted(host, clock.now), true);
    await run(host, db, clock);
    assert.equal(availability(host, a.id), "yes");
  });
});

type Candidate = import("../src/playback/search.ts").Candidate;
