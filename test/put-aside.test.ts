// PutAside (play-tiers spec, "PutAside" and "Per-file Usenet checks"; grilling notes decisions 7, 35–37): each reason × a Pack's file and
// a Release of one file, what it covers and for how long, lapsing at Ether's 30 minutes, the cap,
// and no NZB link's indexer key kept, read back from the Release store.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PutAside, type PutAsideReason } from "../src/playback/put-aside.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const T = 1_800_000_000_000;
const MIN = 60_000;
const NZB_PACK: Candidate = { title: "Studio Pack", nzbRef: "https://indexer.example/getnzb/pack?r=SECRETKEY&i=7" };
const TORRENT_PACK: Candidate = { title: "Studio Pack", infoHash: "aa".repeat(20) };
const NZB: Candidate = { title: "Studio 26 11 17 One", nzbRef: "https://indexer.example/getnzb/one?apikey=SECRETKEY" };
const TORRENT: Candidate = { title: "Studio 26 11 17 One", infoHash: "bb".repeat(20) };
const fileOf = (pack: Candidate, n: number): Candidate => ({ ...pack, file: `Pack/Scene.${n}.mp4`, fileIndex: n });

/** What a reason puts aside, at `T` and at `T + 30 min + 1 ms`: the file itself, the Pack's other file, the whole Pack. */
function covers(release: Candidate, reason: PutAsideReason, pack = release) {
  const aside = PutAside.none.add(release, reason, T);
  const other = release.file ? fileOf(pack, 99) : null;
  const at = (now: number) => ({ it: aside.has(release, now), other: other ? aside.has(other, now) : null, whole: aside.has({ ...pack, file: undefined, fileIndex: undefined }, now) });
  return { now: at(T), later: at(T + 30 * MIN + 1) };
}

describe("what PutAside puts aside, and for how long (grilling notes decision 7)", () => {
  const forAWhile = { it: true, other: false, whole: false };
  const gone = { it: false, other: false, whole: false };
  const forGood = forAWhile;
  const inArchive = (pack: Candidate, n: number): Candidate => ({ ...fileOf(pack, n), insideArchive: true });
  it("incomplete: a Pack's file for good, one inside an archive set for 30 minutes, a one-file Release for good (decision 35)", () => {
    assert.deepEqual(covers(fileOf(NZB_PACK, 2), "incomplete", NZB_PACK), { now: forGood, later: forGood });
    assert.deepEqual(covers(inArchive(NZB_PACK, 2), "incomplete", NZB_PACK), { now: forAWhile, later: gone });
    assert.deepEqual(covers(NZB, "incomplete"), { now: { it: true, other: null, whole: true }, later: { it: true, other: null, whole: true } });
  });
  it("failed to play: an NZB Pack's file for good, inside an archive set 30 minutes, a torrent Pack whole for good, a one-file Release for good (decision 36)", () => {
    assert.deepEqual(covers(fileOf(NZB_PACK, 2), "failedToPlay", NZB_PACK), { now: forGood, later: forGood });
    assert.deepEqual(covers(inArchive(NZB_PACK, 2), "failedToPlay", NZB_PACK), { now: forAWhile, later: gone });
    const whole = { it: true, other: true, whole: true };
    assert.deepEqual(covers(fileOf(TORRENT_PACK, 2), "failedToPlay", TORRENT_PACK), { now: whole, later: whole });
    assert.deepEqual(covers(NZB, "failedToPlay").later, { it: true, other: null, whole: true });
    assert.deepEqual(covers(TORRENT, "failedToPlay").later, { it: true, other: null, whole: true });
  });
  it("not found (Ether cannot find the file its check names): that file for 30 minutes, inside an archive set too (decision 44)", () => {
    assert.deepEqual(covers(fileOf(NZB_PACK, 2), "notFound", NZB_PACK), { now: forAWhile, later: gone });
    assert.deepEqual(covers(inArchive(NZB_PACK, 2), "notFound", NZB_PACK), { now: forAWhile, later: gone });
  });
  it("may have failed (Ether did not say which file): an NZB Pack's file for 30 minutes, anything else as failed to play (decision 37)", () => {
    assert.deepEqual(covers(fileOf(NZB_PACK, 2), "mayHaveFailed", NZB_PACK), { now: forAWhile, later: gone });
    const whole = { it: true, other: true, whole: true };
    assert.deepEqual(covers(fileOf(TORRENT_PACK, 2), "mayHaveFailed", TORRENT_PACK), { now: whole, later: whole }, "a torrent Pack whole, for good");
    assert.deepEqual(covers(NZB, "mayHaveFailed").later, { it: true, other: null, whole: true }, "a one-file NZB for good");
  });
  it("failed and not held: a whole NZB for 30 minutes, anything else for good", () => {
    assert.deepEqual(covers(NZB, "failedNotHeld"), { now: { it: true, other: null, whole: true }, later: { it: false, other: null, whole: false } });
    assert.deepEqual(covers(fileOf(NZB_PACK, 2), "failedNotHeld", NZB_PACK).now, { it: true, other: true, whole: true }, "the whole NZB");
    assert.deepEqual(covers(TORRENT, "failedNotHeld").later, { it: true, other: null, whole: true });
  });
  it("wrong length: a Pack's file for good, a one-file Release for good", () => {
    assert.deepEqual(covers(fileOf(TORRENT_PACK, 2), "wrongLength", TORRENT_PACK), { now: forAWhile, later: forAWhile });
    assert.deepEqual(covers(NZB, "wrongLength").later, { it: true, other: null, whole: true });
  });
  it("no file left: the whole Pack for good", () => {
    const whole = { it: true, other: true, whole: true };
    assert.deepEqual(covers(fileOf(NZB_PACK, 2), "noFileLeft", NZB_PACK), { now: whole, later: whole });
  });
});

describe("a 30-minute put-aside", () => {
  it("is put aside until 30 minutes, and free again at 30 minutes and 1 ms", () => {
    const file = { ...fileOf(NZB_PACK, 2), insideArchive: true };
    const aside = PutAside.none.add(file, "incomplete", T);
    assert.equal(aside.has(file, T + 30 * MIN - 1), true);
    assert.equal(aside.has(file, T + 30 * MIN + 1), false);
  });
  it("one for good never lapses", () => {
    assert.equal(PutAside.none.add(NZB, "incomplete", T).has(NZB, T + 365 * 24 * 60 * MIN), true);
  });
});

describe("a Scene's put-aside list in the Release store", () => {
  it("keeps no NZB link's indexer key, and reads back what it put aside", async () => {
    const host = new MemoryHost();
    const file = fileOf(NZB_PACK, 2);
    const putAside = PutAside.none.add(NZB, "incomplete", T).add(file, "incomplete", T).add(NZB_PACK, "noFileLeft", T);
    await new ReleaseStore(host).update("scene-1", () => ({ releases: [], checkedAt: T, putAside }));
    const raw = (await Promise.all((await host.kv.list("releases/")).map((k) => host.kv.get(k)))).join("");
    assert.doesNotMatch(raw, /SECRETKEY|indexer\.example/, "neither the key nor the link");
    const back = (await new ReleaseStore(host).get("scene-1"))!.putAside!;
    assert.equal(back.has(NZB, T), true);
    assert.equal(back.has({ ...NZB, nzbRef: "https://indexer.example/getnzb/one?apikey=ROTATED" }, T), true, "the same NZB whatever its key");
    assert.equal(back.has(file, T + 31 * MIN), true, "the whole Pack, for good");
  });
});

describe("the cap", () => {
  const torrent = (n: number): Candidate => ({ title: `t${n}`, infoHash: n.toString(16).padStart(40, "0") });
  it("keeps the 20 newest", () => {
    let aside = PutAside.none;
    for (let n = 1; n <= 25; n++) aside = aside.add(torrent(n), "failedToPlay", T + n);
    assert.equal(aside.size, 20);
    assert.equal(aside.has(torrent(5), T), false, "the oldest five dropped");
    assert.equal(aside.has(torrent(6), T), true);
  });
  it("drops those lapsed first", () => {
    const file = { ...fileOf(NZB_PACK, 2), insideArchive: true };
    let aside = PutAside.none.add(torrent(1), "failedToPlay", T).add(file, "incomplete", T);
    for (let n = 2; n <= 20; n++) aside = aside.add(torrent(n), "failedToPlay", T + 31 * MIN);
    assert.equal(aside.size, 20);
    assert.equal(aside.has(torrent(1), T + 31 * MIN), true, "the oldest kept: the lapsed file went instead");
  });
});
