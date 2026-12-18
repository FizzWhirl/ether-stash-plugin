// What the Owner sees of Favourites' Packs (pack-favourites-match ticket 07): the "Packs of
// Favourites" job's last line counts Packs listed, Scenes made Available, versions added and Usenet
// checks waiting, and points to Ether's daily budget when checks wait past the day; Diagnostics
// shows the feature's state and how full the Release store is.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import { checkNextPackFile, queuePackChecks } from "../src/playback/pack-checks.ts";
import { catalogueSources } from "../src/catalogue/sources.ts";
import { packFavouritesStep } from "../src/playback/pack-favourites.ts";
import { PackIndex } from "../src/playback/pack-index.ts";
import { PackStore } from "../src/playback/pack-store.ts";
import { keptKeyOf, releaseKey, type Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { countPlayback, diagnosticsPage } from "../src/status/diagnostics.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { mib } from "../src/status/view.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { value } from "./status-helpers.ts";

const T = Date.UTC(2027, 0, 10, 6, 0, 0);
const DAY = 86_400_000;
const STUDIO = "a1000000-0000-4000-8000-000000000001";
const NZB = "https://nzb.example/pack-1";
const HASH = "5".repeat(40);
const studio = { id: STUDIO, name: "WowGirls", parent: null };
const BUDGET = "Usenet checks wait past the day: raise Ether's daily budget (Sources › Indexers › Daily budgets).";

let n = 0;
function scene(title: string, date: string): StashScene {
  n++;
  return { ...FakeStashDB.scene(n, T - n * 1000), id: `e${String(n).padStart(7, "0")}-0000-4000-8000-000000000000`, title, release_date: date, studio, duration: 1800 };
}

const files = (...paths: string[]): ReleaseFile[] => paths.map((path, index) => ({ index, path, size: 1e9 + index }));
const nameOf = (s: StashScene) => `WowGirls.${s.release_date!.slice(2).replace(/-/g, ".")}.${s.title!.replace(/ /g, ".")}.mp4`;

/** A Studio Favourite with one NZB Pack holding `scenes`' files; `available` already play from elsewhere. */
async function setup(scenes: StashScene[], available: StashScene[], perDay: number) {
  const clock = { now: T };
  const pack = { title: "WowGirls.2023.SiteRip.XXX.MegaPACK", nzbRef: NZB, indexer: "x" };
  const probe: Record<string, { durationSec: number }> = {};
  scenes.forEach((_, i) => (probe[`${NZB}#${i}`] = { durationSec: 1800 }));
  const host = new MemoryHost({
    sources: {
      search: (q: string) => (q === "WowGirls siterip" ? [pack] : []),
      nzbFiles: { [NZB]: files(...scenes.map(nameOf)) },
      usenet: { probe, daily: { perDay, now: () => clock.now } },
    },
  });
  host.kv.put("favourites/viewer-1", JSON.stringify({ studio: [STUDIO], performer: [] }));
  const db = new FakeStashDB();
  db.scenes = scenes;
  for (const s of scenes) host.kinds!.upsert(KIND, [sceneToItem(s, false)]);
  for (const v of available) {
    const own: Candidate = { title: `WowGirls.${v.release_date}.1080p`, infoHash: HASH, cached: true };
    await new ReleaseStore(host).update(v.id, () => ({ releases: [own], checkedAt: T - DAY }));
    host.kinds!.upsert(KIND, [sceneToItem(v, true)]);
  }
  return { host, db, clock };
}

/** One job run as Ether drives it; its last line. */
async function lastLine(host: MemoryHost, db: FakeStashDB, clock: { now: number }): Promise<string> {
  let body: { continuation?: unknown } = {};
  for (let i = 0; i < 500; i++) {
    const step = await packFavouritesStep(host, clock.now, db, body);
    if (step.done) return step.progress;
    body = { continuation: step.continuation };
    clock.now += step.continueInMs ?? 1000;
  }
  assert.fail("the run does not end");
}

describe("what the Owner sees of Favourites' Packs", () => {
  it("counts Packs listed, Scenes made Available, versions added and checks waiting, and points to Ether's daily budget", async () => {
    const all = ["First Light", "Second Wind", "Third Time", "Fourth Wall", "Fifth Gear"].map((t, i) => scene(t, `2023-0${i + 1}-01`));
    const { host, db, clock } = await setup(all, [all[2]!, all[3]!], 2);
    // The two extra versions are held, not waiting: only a check that could make a Scene Available
    // is counted (play-tiers ticket 06).
    assert.equal(
      await lastLine(host, db, clock),
      `1 pack listed for 1 favourite, 2 Scenes made Available, 2 versions added, 1 Usenet check waiting. ${BUDGET}`,
    );
    assert.equal(value((await diagnosticsPage(host, clock.now)).data.playback, "favPacks"), `Not counted yet; 1 Usenet check waiting. ${BUDGET}`);
  });

  it("says only the counts that are not zero, and no budget while the day's checks last", async () => {
    const all = ["First Light", "Second Wind"].map((t, i) => scene(t, `2023-0${i + 1}-01`));
    const { host, db, clock } = await setup(all, [], 20);
    assert.equal(await lastLine(host, db, clock), "1 pack listed for 1 favourite, 2 Scenes made Available.");
  });
});

describe("Diagnostics, for Favourites' Packs", () => {
  const NOW = Date.UTC(2027, 0, 10, 12, 0, 0);
  const NZB_PACK: Candidate = { title: "WowGirls.2023.SiteRip.XXX.MegaPACK", nzbRef: NZB, indexer: "x" };
  const TORRENT_PACK: Candidate = { title: "WowGirls.2022.SiteRip.XXX", infoHash: "b".repeat(40), indexer: "x" };
  const videos = (n: number) => files(...Array.from({ length: n }, (_, i) => `WowGirls.Scene.${i + 1}.mp4`));
  const nzbFiles = videos(40);
  const torrentFiles = videos(12);
  const fileOf = (pack: Candidate, f: ReleaseFile): Candidate => ({ ...pack, fileIndex: f.index, file: f.path, fileSize: f.size });
  const check = (s: string, f: number) => ({ s, p: keptKeyOf(NZB_PACK), f: String(f), d: "2023-01-01", x: 0 as const, k: `studio:${STUDIO}` });
  /** When Ether's daily allowance of background Usenet checks is asked (`spendTheDay`). */
  let clock = NOW;

  async function counted() {
    // Ether's background Usenet checks, none left in the day.
    const h = new MemoryHost({ sources: { usenet: { daily: { perDay: 0, now: () => clock } } } });
    const packs = new PackStore(h);
    const kept = [await packs.put(releaseKey(NZB_PACK), nzbFiles, NOW, NZB_PACK), await packs.put(releaseKey(TORRENT_PACK), torrentFiles, NOW, TORRENT_PACK)];
    // Listed, but Ether refused its blob: not a Pack kept.
    await new PackIndex(h).put("h:" + "c".repeat(40), { t: "C", at: NOW, n: 3, r: 1 });
    const store = new ReleaseStore(h);
    // A cached torrent Pack's file: Available from a Pack.
    await store.update("s1", () => ({ releases: [{ ...fileOf(TORRENT_PACK, torrentFiles[0]!), cached: true }], checkedAt: NOW }));
    // An NZB Pack's file not checked yet: not Available.
    await store.update("s2", () => ({ releases: [fileOf(NZB_PACK, nzbFiles[1]!)], checkedAt: NOW }));
    // Available, but from a Release of its own.
    await store.update("s3", () => ({ releases: [{ title: "own", infoHash: HASH, cached: true }], checkedAt: NOW }));
    // A key near its 128 KiB: Scenes are about to be dropped from it.
    await store.update("s4", () => ({ releases: [{ title: "x".repeat(123_000) }], checkedAt: NOW }));
    // The blob space counted is what the two blobs hold.
    const blobBytes = kept[0]!.z! + kept[1]!.z!;
    assert.equal((await countPlayback(h, NOW)).packBytes, blobBytes);
    return { h, blobs: mib(blobBytes) };
  }

  /** Ether says at `at` that the day's background Usenet checks are spent: those waiting wait for the next day. */
  async function spendTheDay(h: MemoryHost, at: number) {
    clock = at;
    const db = new FakeStashDB();
    db.scenes = [{ ...FakeStashDB.scene(2, at), id: "s2", studio, duration: 1800 }];
    assert.match((await checkNextPackFile(h, catalogueSources({ stashdb: db }), at)).progress, /today's Usenet checks are used/);
  }

  it("shows the Packs kept, their blob space, the Scenes Available from Packs and the checks waiting", async () => {
    const { h, blobs } = await counted();
    await queuePackChecks(h, [check("s2", 1), check("s5", 5)]);
    const row = (await diagnosticsPage(h, NOW)).data.playback.find((r) => r.key === "favPacks")!;
    assert.equal(row.label, "Favourites' Packs");
    assert.equal(row.value, `2 Packs kept (${blobs}), 1 Scene Available from Packs, 2 Usenet checks waiting`);
    assert.equal(row.tone, "default");
  });

  it("points to Ether's daily budget when checks wait past the day", async () => {
    const { h, blobs } = await counted();
    await queuePackChecks(h, [check("s2", 1)]);
    await spendTheDay(h, NOW - DAY);
    const row = (await diagnosticsPage(h, NOW)).data.playback.find((r) => r.key === "favPacks")!;
    assert.equal(row.value, `2 Packs kept (${blobs}), 1 Scene Available from Packs, 1 Usenet check waiting. ${BUDGET}`);
    assert.equal(row.tone, "warning");
    // The allowance ran out long ago: no pointer.
    await spendTheDay(h, NOW - 9 * DAY);
    assert.equal(value((await diagnosticsPage(h, NOW)).data.playback, "favPacks"), `2 Packs kept (${blobs}), 1 Scene Available from Packs, 1 Usenet check waiting`);
  });

  it("shows how full the Release store is, of its 32 MiB, warning when a key nears its share", async () => {
    const { h } = await counted();
    const row = (await diagnosticsPage(h, NOW)).data.playback.find((r) => r.key === "releaseStore")!;
    assert.equal(row.label, "Release store");
    assert.equal(row.value, "About 120 KiB of 32.0 MiB (0%); its fullest key 94% of 128 KiB: a full key drops its Scenes used longest ago");
    assert.equal(row.tone, "warning");
  });

  it("says the checks waiting before Releases are counted", async () => {
    const h = new MemoryHost();
    await queuePackChecks(h, [check("s2", 1)]);
    assert.equal(value((await diagnosticsPage(h, NOW)).data.playback, "favPacks"), "Not counted yet; 1 Usenet check waiting");
  });
});
