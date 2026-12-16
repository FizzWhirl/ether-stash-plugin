// A Scene's length when StashDB has none: from the files people matched to it (`sceneDuration`).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneDuration, sceneToItem } from "../src/catalogue/item.ts";
import { fakeWith } from "../src/testing/fake-stashdb.ts";

const fp = (duration: number, submissions: number, reports = 0) => ({ duration, submissions, reports });

describe("a Scene's length", () => {
  it("is StashDB's own when it has one", () => {
    assert.equal(sceneDuration({ duration: 1800.4, fingerprints: [fp(60, 9)] }), 1800);
  });

  it("is the middle of its files' lengths, each counted as often as submitted, less reports", () => {
    // 1,800 s submitted 5 times outweighs a 60 s trailer submitted twice.
    assert.equal(sceneDuration({ duration: null, fingerprints: [fp(60, 2), fp(1800, 5), fp(1802, 1)] }), 1800);
    // A file reported as often as it was submitted does not count.
    assert.equal(sceneDuration({ duration: null, fingerprints: [fp(60, 3, 3), fp(2400, 1)] }), 2400);
    assert.equal(sceneDuration({ duration: 0, fingerprints: [fp(1200, 1)] }), 1200);
  });

  it("is none when neither StashDB nor a file gives one", () => {
    assert.equal(sceneDuration({ duration: null }), null);
    assert.equal(sceneDuration({ duration: null, fingerprints: [] }), null);
    assert.equal(sceneDuration({ duration: null, fingerprints: [fp(0, 4), fp(900, 0)] }), null);
  });

  it("goes on the item", () => {
    const scene = { ...fakeWith(1).scenes[0]!, fingerprints: [fp(1500, 2)] };
    assert.equal((sceneToItem(scene).fields as { duration?: number }).duration, 1500);
  });
});
