// Favourites' Packs listed ahead of Play (`src/playback/pack-favourites.ts`, 2026-11-23): a newly
// starred Studio's SiteRips and MegaPACKs are searched and listed in the background, one step a
// call, within a day's NZB grabs, so a Play finds them in the pack index.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ReleaseFile } from "../src/host.ts";
import {
  GRABS_PER_DAY,
  packFavouritesWanted,
  packFavouritesStep,
  readPackFavouritesState,
  RESCAN_MS,
  SETTINGS,
  STATE_KEY,
} from "../src/playback/pack-favourites.ts";
import { PackIndex } from "../src/playback/pack-index.ts";
import { releaseKey } from "../src/playback/search.ts";
import type { StashDB } from "../src/stashdb/client.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const T = 1_800_000_000_000;
const STUDIO = "a1000000-0000-4000-8000-000000000001";
const nzb = (t: string) => `https://indexer.example/getnzb/${t.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
const HASH = "3".repeat(40);
const UNCACHED = "4".repeat(40);
const video = (name: string): ReleaseFile[] => [{ index: 0, path: `${name}.mp4`, size: 1e9 }, { index: 1, path: `${name}.2.mp4`, size: 1e9 }];

const parts = [1, 2, 3].map((p) => ({ title: `WowGirls.SiteRip.PART.${p}.MegaPACK`, nzbRef: nzb(`WowGirls.SiteRip.PART.${p}.MegaPACK`), seeders: 0, indexer: "x" }));
const torrent = { title: "WowGirls.2023.54Clips.XXX.HEVC.x265.MegaPACK", infoHash: HASH, seeders: 9, indexer: "x" };
const notHeld = { title: "WowGirls.2022.40Clips.MegaPACK", infoHash: UNCACHED, seeders: 9, indexer: "x" };
const other = { title: "Someone Else MegaPACK", nzbRef: nzb("someone"), seeders: 0, indexer: "x" };

function setup() {
  const calls: Array<Record<string, unknown>> = [];
  const host = new MemoryHost({
    sources: {
      calls,
      search: (q: string) => (q === "WowGirls siterip" ? [...parts, other] : q === "WowGirls megapack" ? [torrent, notHeld] : []),
      cached: [HASH],
      torrentFiles: { [HASH]: video("WowGirls.23.05.01.A") },
      nzbFiles: Object.fromEntries(parts.map((p, i) => [p.nzbRef, video(`WowGirls.19.0${i + 1}.10.B`)])),
    },
  });
  host.kv.put("favourites/viewer-1", JSON.stringify({ studio: [STUDIO], performer: [] }));
  const db = { names: async (kind: string, ids: string[]) => (kind === "studio" && ids[0] === STUDIO ? ["WowGirls"] : []) } as unknown as StashDB;
  const of = (kind: string) => calls.filter((c) => c.kind === kind);
  return { host, db, of };
}

/** One job run as Ether drives it: each call is handed the last answer's `continuation`; `until` drops the run there. */
async function run(host: MemoryHost, db: StashDB, now: number, until: (progress: string) => boolean = () => false) {
  const steps = [];
  let body: { continuation?: unknown } = {};
  for (let i = 0; i < 40; i++) {
    const step = await packFavouritesStep(host, now, db, body);
    steps.push(step);
    if (step.done || until(step.progress)) break;
    body = { continuation: step.continuation };
    now += step.continueInMs ?? 1000;
  }
  return steps;
}

describe("favourites' packs, listed ahead of Play", () => {
  it("lists a torrent known by Ether's descriptor alone after the torrents it can ask debrid about, and counts no NZB grab for it", async () => {
    // Live 2026-12-01: XXXClub's torrents carry `torrentRef` alone; Ether lists one by its candidate
    // (`release_files` fetches the torrent through the indexer, then asks debrid; kindresolver.go at 9e06f652a).
    const REF = "r1:" + "cd".repeat(32);
    const described = { title: "MegaPACK - WowGirls 41 videos 2023", torrentRef: REF, seeders: 5, indexer: "XXXClub" };
    const calls: Array<Record<string, unknown>> = [];
    const host = new MemoryHost({
      sources: { calls, search: (q: string) => (q === "WowGirls megapack" ? [{ ...described }, torrent] : []), cached: [HASH, "5".repeat(40)], descriptors: { [REF]: "5".repeat(40) }, torrentFiles: { [HASH]: video("WowGirls.23.05.01.A"), ["5".repeat(40)]: video("WowGirls.23.06.01.C") } },
    });
    host.kv.put("favourites/viewer-1", JSON.stringify({ studio: [STUDIO], performer: [] }));
    const db = { names: async (kind: string, ids: string[]) => (kind === "studio" && ids[0] === STUDIO ? ["WowGirls"] : []) } as unknown as StashDB;
    await run(host, db, T);
    const listed = calls.filter((c) => c.kind === "release_files").map((c) => (c.infoHash as string | undefined) ?? (c.candidate as { torrentRef?: string }).torrentRef);
    assert.deepEqual(listed, [HASH, REF]);
    assert.equal((await new PackIndex(host).get(releaseKey(described)))?.lo, Date.UTC(2023, 5, 1), "its days indexed for Play");
    assert.equal((await readPackFavouritesState(host, T)).grabs, 0);
  });

  it("starts for a newly starred Studio, and not again until it is due", async () => {
    const { host, db } = setup();
    assert.equal(await packFavouritesWanted(host, T), true);
    await run(host, db, T);
    assert.equal(await packFavouritesWanted(host, T + 60_000), false);
    assert.equal(await packFavouritesWanted(host, T + RESCAN_MS + 60_000), true, "looked at again for new packs");
  });

  it("searches the Studio's site rips and mega packs, and lists its packs that play now, torrents first", async () => {
    const { host, db, of } = setup();
    const steps = await run(host, db, T);
    assert.deepEqual(of("indexer_search").map((c) => c.query), ["WowGirls siterip", "WowGirls megapack"]);
    const listed = of("release_files").map((c) => (c.infoHash as string | undefined) ?? (c.candidate as { title: string }).title);
    assert.deepEqual(listed, [HASH, ...parts.map((p) => p.title)], "not the pack no debrid service holds, nor someone else's");
    const index = new PackIndex(host);
    assert.equal((await index.get(releaseKey(torrent)))?.lo, Date.UTC(2023, 4, 1));
    for (const p of parts) assert.ok(await index.get(releaseKey(p)), p.title);
    assert.equal(steps.at(-1)!.progress, "4 packs listed for 1 favourite.");
    assert.deepEqual(host.logs, ["info: Favourites' Packs: Favourites' Packs: every favourite is up to date. Last: WowGirls, 4 packs listed."]);
    assert.equal((await readPackFavouritesState(host, T)).grabs, 3, "three NZB listings counted as grabs");
    // Looked at again when due, with nothing new to list: every count is 0.
    const again = await run(host, db, T + RESCAN_MS + 60_000);
    assert.equal(again.at(-1)!.progress, "Nothing new.");
    assert.equal(host.logs.length, 2, "one log line a job run");
  });

  it("a run Ether drops mid-way leaves its counts out of the next run's sentence", async () => {
    const { host, db } = setup();
    // The favourite's pass finishes, and Ether drops the run before its last call (a restart).
    const dropped = await run(host, db, T, (progress) => /WowGirls done, 4 packs listed/.test(progress));
    assert.equal(dropped.at(-1)!.done, false);
    const next = await run(host, db, T + 60_000);
    assert.equal(next.at(-1)!.progress, "Nothing new.", "the next run listed nothing itself");
  });

  it("stops at the day's NZB grabs and carries on the next day without listing a pack twice", async () => {
    const { host, db, of } = setup();
    await host.kv.put(STATE_KEY, JSON.stringify({ v: 1, done: {}, day: new Date(T).toISOString().slice(0, 10), grabs: GRABS_PER_DAY - 1 }));
    const today = await run(host, db, T);
    assert.equal(today.at(-1)!.progress, "2 packs listed for 1 favourite.");
    assert.match(host.logs.at(-1)!, /NZB listings are used/);
    assert.equal(of("release_files").length, 2, "the torrent, and one NZB");
    assert.equal(await packFavouritesWanted(host, T + 60_000), false, "no start while today's grabs are used");
    const tomorrow = T + 86_400_000;
    assert.equal(await packFavouritesWanted(host, tomorrow), true);
    await run(host, db, tomorrow);
    const titles = of("release_files").map((c) => (c.infoHash as string | undefined) ?? (c.candidate as { title: string }).title);
    assert.equal(new Set(titles).size, titles.length, "no pack listed twice");
    assert.equal(titles.length, 4);
  });

  it("follows the owner's settings: off, NZB listings a day, packs per favourite, days between looks", async () => {
    const withSettings = (values: Record<string, unknown>) => {
      const env = setup();
      (env.host as unknown as Record<string, unknown>).settings = { get: () => values };
      return env;
    };
    const off = withSettings({ [SETTINGS.on]: false });
    assert.equal(await packFavouritesWanted(off.host, T), false);
    assert.match((await packFavouritesStep(off.host, T, off.db)).progress, /turned off/);

    const one = withSettings({ [SETTINGS.grabsPerDay]: 1 });
    await run(one.host, one.db, T);
    assert.equal(one.of("release_files").length, 2, "the torrent, and one NZB");

    const torrentsOnly = withSettings({ [SETTINGS.grabsPerDay]: 0 });
    await run(torrentsOnly.host, torrentsOnly.db, T);
    assert.deepEqual(torrentsOnly.of("release_files").map((c) => c.infoHash), [HASH], "0 a day: debrid-cached torrents only");

    const few = withSettings({ [SETTINGS.perFavourite]: 2, [SETTINGS.everyDays]: 1 });
    await run(few.host, few.db, T);
    assert.equal(few.of("release_files").length, 2, "two packs for the favourite this time");
    assert.equal(await packFavouritesWanted(few.host, T + 60_000), false);
    assert.equal(await packFavouritesWanted(few.host, T + 86_400_000 + 60_000), true, "looked at again after a day");
  });
});
