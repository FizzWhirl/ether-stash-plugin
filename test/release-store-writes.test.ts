// The Release store's writes (play-tiers ticket 14, grilling notes decision 8): `searched` puts a
// search's outcome in place of the record's search part and keeps the rest; `update` makes any
// other change to the latest record. There is no whole-record write.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PutAside } from "../src/playback/put-aside.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore, type SceneReleases } from "../src/playback/store.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const NOW = 1_800_000_000_000;
const OLD: Candidate = { title: "Studio.26.01.01.Scene.720p", infoHash: "a".repeat(40), cached: true };
const NEW: Candidate = { title: "Studio.26.01.01.Scene.1080p", infoHash: "b".repeat(40), cached: true };
const HINTED: Candidate = { title: "Studio.26.01.01.Scene.2160p", infoHash: "c".repeat(40), cached: false };
const BAD: Candidate = { title: "Studio.26.01.01.Scene.nzb", nzbRef: "https://nzb.example/bad" };

/** A record that knows everything a record can. */
const everything = (): SceneReleases => ({
  releases: [{ ...OLD }],
  checkedAt: NOW - 5000,
  searchedAt: NOW - 5000,
  servedAt: NOW - 4000,
  failed: true,
  putAside: PutAside.none.add(BAD, "incomplete", NOW - 3000),
  cacheCheckedAt: NOW - 2000,
  hintedAt: NOW - 1000,
  hintNames: ["Studio.26.01.01.Scene.2160p"],
  hintReleases: [{ ...HINTED }],
  lengthChecked: `${OLD.infoHash}:`,
  recheckedAt: NOW - 500,
  miss: { searches: 3, unmatched: 1, matched: 0, playable: 0, bad: 0 },
  provisional: true,
});

async function seeded() {
  const host = new MemoryHost();
  const store = new ReleaseStore(host);
  await store.update("s1", everything);
  return { host, store };
}

describe("a search's write to the Release store (searched)", () => {
  it("replaces the search's part: Releases, when they were found, misses, and what was known of the old Releases", async () => {
    const { store } = await seeded();
    await store.searched("s1", { releases: [{ ...NEW }], checkedAt: NOW, searchedAt: NOW, hintsRanked: true });
    const r = (await store.get("s1"))!;
    assert.deepEqual(r.releases.map((c) => c.infoHash), [NEW.infoHash]);
    assert.deepEqual([r.checkedAt, r.searchedAt], [NOW, NOW]);
    assert.deepEqual([r.miss, r.failed, r.provisional, r.servedAt], [undefined, undefined, undefined, undefined]);
    assert.deepEqual([r.recheckedAt, r.lengthChecked, r.cacheCheckedAt], [undefined, undefined, undefined]);
  });

  it("keeps what is put aside, the Hint provider's names and when it was asked", async () => {
    const { store } = await seeded();
    await store.searched("s1", { releases: [{ ...NEW }], checkedAt: NOW, searchedAt: NOW, hintsRanked: true });
    const r = (await store.get("s1"))!;
    assert.equal(r.putAside?.has(BAD, NOW), true);
    assert.deepEqual([r.hintNames, r.hintedAt], [["Studio.26.01.01.Scene.2160p"], NOW - 1000]);
  });

  it("uses up the Hint provider's torrents only when the search ranked them", async () => {
    const ranked = await seeded();
    await ranked.store.searched("s1", { releases: [{ ...NEW }], checkedAt: NOW, searchedAt: NOW, hintsRanked: true });
    assert.equal((await ranked.store.get("s1"))!.hintReleases, undefined);
    // A record emptied for the next search to run (a Play's Releases all failed): they wait for it.
    const emptied = await seeded();
    await emptied.store.searched("s1", { releases: [], checkedAt: 0 });
    const r = (await emptied.store.get("s1"))!;
    assert.deepEqual(r.hintReleases?.map((c) => c.infoHash), [HINTED.infoHash]);
    assert.deepEqual([r.checkedAt, r.searchedAt], [0, undefined], "searched again when next played");
  });

  it("takes what the caller gives in place of what it keeps", async () => {
    const { store } = await seeded();
    const putAside = PutAside.none.add(OLD, "failedToPlay", NOW);
    await store.searched("s1", { releases: [], checkedAt: 0, putAside, hintedAt: NOW, hintNames: ["another"], hintReleases: [] });
    const r = (await store.get("s1"))!;
    assert.deepEqual([r.putAside?.has(OLD, NOW), r.putAside?.has(BAD, NOW), r.hintedAt, r.hintNames, r.hintReleases], [true, false, NOW, ["another"], undefined]);
  });

  it("decides from the latest record, and writes nothing when it answers null", async () => {
    const { host, store } = await seeded();
    // Another writer's change since this store was made.
    await new ReleaseStore(host).update("s1", (r) => ({ ...r, hintNames: ["latest"] }));
    let seen: string[] | undefined;
    assert.equal(await store.searched("s1", (latest) => ((seen = latest?.hintNames), null)), null);
    assert.deepEqual(seen, ["latest"]);
    assert.deepEqual((await store.get("s1"))!.releases.map((c) => c.infoHash), [OLD.infoHash], "unchanged");
  });
});

describe("any other write to the Release store (update)", () => {
  it("changes the latest record and keeps what it does not change", async () => {
    const { host, store } = await seeded();
    await new ReleaseStore(host).update("s1", (r) => ({ ...r, hintNames: ["latest"] }));
    await store.update("s1", (r) => ({ ...r, servedAt: NOW }));
    const r = (await store.get("s1"))!;
    assert.deepEqual([r.servedAt, r.hintNames, r.recheckedAt, r.releases.length], [NOW, ["latest"], NOW - 500, 1]);
  });

  it("starts a Scene with no record from an empty one, and writes nothing when it answers null", async () => {
    const host = new MemoryHost();
    const store = new ReleaseStore(host);
    assert.equal(await store.update("s2", () => null), null);
    assert.equal(await store.get("s2"), null);
    await store.update("s2", (r) => ({ ...r, putAside: PutAside.none.add(BAD, "incomplete", NOW) }));
    const r = (await store.get("s2"))!;
    assert.deepEqual([r.releases, r.checkedAt, r.putAside?.has(BAD, NOW)], [[], 0, true]);
  });
});
