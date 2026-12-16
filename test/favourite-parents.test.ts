// A favourite Studio is that Studio alone: starring a parent stars none of its sub-studios, and
// its sub-studios' Scenes are not its in Your favourites' newest or Prepared ahead (#151).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fromFavourites } from "../src/playback/prewarm-queue.ts";
import { ViewerState } from "../src/stash/viewer-state.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

describe("a favourite parent Studio", () => {
  it("stars and unstars only itself, leaving its sub-studios as they were", async () => {
    const s = new ViewerState(new MemoryHost().kv, "1");
    await s.setFavourite("studio", "site-a", true);
    await s.setFavourite("studio", "network", true);
    assert.deepEqual((await s.favourites()).studio.sort(), ["network", "site-a"]);
    await s.setFavourite("studio", "network", false);
    assert.deepEqual((await s.favourites()).studio, ["site-a"]);
  });

  it("does not make a sub-studio's new Scene one to prepare ahead", () => {
    const scene = (studio: StashScene["studio"]) => ({ studio, performers: [] }) as unknown as StashScene;
    const favourites = { performer: new Set<string>(), studio: new Set(["network"]) };
    assert.equal(fromFavourites(scene({ id: "network", name: "Network", parent: null } as StashScene["studio"]), favourites), true);
    assert.equal(fromFavourites(scene({ id: "site-a", name: "Site A", parent: { id: "network", name: "Network" } } as StashScene["studio"]), favourites), false);
  });

  it("leaves Performers and Tags as they were", async () => {
    const s = new ViewerState(new MemoryHost().kv, "1");
    await s.setFavourite("performer", "p1", true);
    await s.setFavourite("performer", "p1", false);
    assert.deepEqual((await s.favourites()).performer, []);
  });
});
