// Item shape 11 (2026-11-29): what three Stash Scene sorts need, written with the rewrite that
// also brings each Scene its sister Studios' names. Ether sorts by an item's own columns only, so
// the length goes in the unused `index` column; the counts are indexed numbers, to be read in
// ranges. The sorts themselves come after the rewrite.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { ITEM_SHAPE, sceneToItem } from "../src/catalogue/item.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";

const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const fields = manifest.ether.contributes.mediaKinds[0].fields as { key: string; type: string; indexed?: boolean }[];
const performer = (id: string) => ({ as: null, performer: { id, name: `Performer ${id}`, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } });

describe("item shape 11", () => {
  it("is written", () => {
    assert.ok(ITEM_SHAPE >= 11);
  });

  it("keeps a Scene's length in its index, and how many Performers and Tags it has", () => {
    const s = FakeStashDB.scene(1, 0);
    s.duration = 1834;
    s.performers = [performer("a"), performer("b"), performer("c")];
    s.tags = [{ id: "t1", name: "One" }, { id: "t2", name: "Two" }];
    const item = sceneToItem(s, false);
    assert.equal(item.index, 1834);
    assert.equal(item.fields?.performerCount, 3);
    assert.equal(item.fields?.tagCount, 2);
  });

  it("counts none as 0, and leaves the index out when the length is not known", () => {
    const s = FakeStashDB.scene(2, 0);
    s.duration = null;
    s.fingerprints = [];
    s.performers = [];
    s.tags = [];
    const item = sceneToItem(s, false);
    assert.equal(item.index, undefined);
    assert.equal(item.fields?.performerCount, 0);
    assert.equal(item.fields?.tagCount, 0);
  });

  it("declares the counts as indexed numbers", () => {
    for (const key of ["performerCount", "tagCount"]) {
      const f = fields.find((x) => x.key === key);
      assert.deepEqual([f?.type, f?.indexed], ["int", true], key);
    }
  });
});
