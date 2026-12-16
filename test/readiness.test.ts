// Each Release's own state, and every question asked of it (`src/playback/readiness.ts`, play-tiers
// ticket 02): every state × every question, from the spec's "Release state".

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { afterPass, asGood, awaitsFirstCheck, checkedGood, handTier, inTiers, knownToPlay, needsCheck, playsNow, startsAtOnce, stateOf, withoutState } from "../src/playback/readiness.ts";
import type { Candidate } from "../src/playback/search.ts";

const T = Date.UTC(2026, 11, 2, 12);
const MIN = 60_000;
const nzb: Candidate = { title: "Studio.26.12.01.Some.One.XXX.1080p", nzbRef: "https://nzb.example/a" };

/** Every state a Release can be in, as the add-on stores it. */
const STATES: Record<string, Candidate> = {
  cached: { title: "t", infoHash: "aa", cached: true },
  notHeld: { title: "t", infoHash: "bb", cached: false },
  cachedByDescriptor: { title: "t", torrentRef: "r1:cc", cached: true },
  notHeldByDescriptor: { title: "t", torrentRef: "r1:dd" },
  neverChecked: nzb,
  good: asGood(nzb, T - MIN),
  goodLongAgo: asGood(nzb, T - 10 * MIN),
  couldNotCheck: afterPass(nzb, T - MIN),
};

/** What each question answers, by state (spec "Release state"; today's rules, play-tiers decision 1). */
const ANSWERS: Record<string, Record<string, boolean | number | null>> = {
  //                         playsNow startsAtOnce knownToPlay checkedGood awaitsFirstCheck needsCheck(5 min) handTier
  cached: row(1, 1, 1, 0, 0, 0, 1),
  notHeld: row(0, 0, 0, 0, 0, 0, 3),
  cachedByDescriptor: row(1, 1, 1, 0, 0, 0, 1),
  notHeldByDescriptor: row(0, 0, 0, 0, 0, 0, 3),
  neverChecked: row(1, 0, 0, 0, 1, 1, 2),
  good: row(1, 1, 1, 1, 0, 0, 1),
  goodLongAgo: row(1, 1, 1, 1, 0, 1, 1),
  couldNotCheck: row(1, 1, 0, 0, 0, 1, 1),
};

function row(...a: (number | null)[]): Record<string, boolean | number | null> {
  const names = ["playsNow", "startsAtOnce", "knownToPlay", "checkedGood", "awaitsFirstCheck", "needsCheck"];
  return { ...Object.fromEntries(names.map((n, i) => [n, a[i] === 1])), handTier: a[names.length]! };
}

const ask = (c: Candidate): Record<string, boolean | number | null> => ({
  playsNow: playsNow(c),
  startsAtOnce: startsAtOnce(c),
  knownToPlay: knownToPlay(c),
  checkedGood: checkedGood(c),
  awaitsFirstCheck: awaitsFirstCheck(c),
  needsCheck: needsCheck(c, T, 5 * MIN),
  handTier: handTier(c),
});

describe("a Release's readiness", () => {
  for (const [state, c] of Object.entries(STATES)) {
    it(`answers every question for a Release ${state}`, () => {
      assert.deepEqual(ask(c), ANSWERS[state]);
    });
  }

  it("reads each state from what the Release carries", () => {
    assert.deepEqual(stateOf(STATES.cached!), { is: "cached" });
    assert.deepEqual(stateOf(STATES.notHeldByDescriptor!), { is: "notHeld" });
    assert.deepEqual(stateOf(STATES.neverChecked!), { is: "neverChecked" });
    assert.deepEqual(stateOf(STATES.good!), { is: "good", at: T - MIN });
    assert.deepEqual(stateOf(STATES.couldNotCheck!), { is: "couldNotCheck", at: T - MIN });
    assert.deepEqual(stateOf({ title: "t", magnet: "magnet:?xt=urn:btih:ee" }), { is: "neither" });
  });

  it("has a finished pass leave an NZB it did not find good as couldn't be checked, and a good one or a torrent as it was", () => {
    assert.deepEqual(stateOf(afterPass(STATES.neverChecked!, T)), { is: "couldNotCheck", at: T });
    assert.deepEqual(stateOf(afterPass(STATES.couldNotCheck!, T)), { is: "couldNotCheck", at: T }, "not reached again: from now");
    assert.equal(afterPass(STATES.good!, T), STATES.good);
    assert.equal(afterPass(STATES.notHeld!, T), STATES.notHeld);
    assert.deepEqual(stateOf(asGood(STATES.couldNotCheck!, T)), { is: "good", at: T }, "checked since: good");
  });

  it("hands Ether nothing of the state", () => {
    for (const c of Object.values(STATES)) {
      const out = withoutState(c) as Record<string, unknown>;
      assert.equal(out.usenetOk, undefined);
      assert.equal(out.usenetCheckedAt, undefined);
      assert.equal(out.usenetMissedAt, undefined);
    }
  });

  it("hands a torrent refused under Cached torrents only, and a bare magnet, in no tier", () => {
    assert.equal(handTier({ ...STATES.notHeld!, downloadRefused: true }), null);
    assert.equal(handTier({ title: "t", magnet: "magnet:?xt=urn:btih:ee" }), null);
  });

  it("orders by tier, and gives Releases of one tier and one quality one Ether tier", () => {
    const uhd = { ...STATES.cached!, score: 300, resolution: 2160 };
    const hd = { ...STATES.good!, score: 200, resolution: 1080 };
    const hd2 = { ...STATES.couldNotCheck!, score: 200, resolution: 1080 };
    const order = inTiers([STATES.notHeld!, STATES.neverChecked!, uhd, hd, hd2]);
    assert.deepEqual(order.map((t) => t.release), [uhd, hd, hd2, STATES.neverChecked, STATES.notHeld]);
    assert.deepEqual(order.map((t) => t.tier), [100, 101, 101, 200, 300]);
  });
});
