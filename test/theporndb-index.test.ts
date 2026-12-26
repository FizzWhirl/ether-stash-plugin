// ThePornDB's studio Scenes in the Scene index (#224; docs/scene-index/spec.md, "Filling it").

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { THEPORNDB_INDEX_KEY, thePornDBWalked } from "../src/theporndb/index-state.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

describe("whether a list still asks ThePornDB itself", () => {
  it("does until every list was walked to its end", async () => {
    const h = new MemoryHost();
    assert.equal(await thePornDBWalked(h), false);
    await h.kv.put(THEPORNDB_INDEX_KEY, JSON.stringify({ v: 1, read: 4, platforms: {}, walked: true }));
    assert.equal(await thePornDBWalked(h), true);
  });
});
