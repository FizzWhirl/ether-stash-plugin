// Stash's `created_at`/`updated_at` are `Time!`, and StashFlow's generated models fail on a null
// one; a fill of the Unix epoch showed Scenes "from 1970" live (2026-11-22). They come from StashDB.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toStashScene } from "../src/stash/stash-scene.ts";
import { toStashPerformer, toStashStudio, toStashTag } from "../src/stash/directory.ts";
import type { StashPerformer, StashStudio, StashTag } from "../src/stashdb/client.ts";

describe("Stash times", () => {
  it("are StashDB's last change for a Scene, else its release date", () => {
    const scene = toStashScene({ id: "s1", title: "A", etag: "2026-10-24T19:18:00.336015Z", released: 1_700_000_000 } as never);
    assert.equal(scene.created_at, "2026-10-24T19:18:00.336015Z");
    assert.equal(scene.updated_at, "2026-10-24T19:18:00.336015Z");
    const dated = toStashScene({ id: "s2", title: "B", released: 1_795_046_400 } as never);
    assert.equal(dated.created_at, "2026-11-19T00:00:00Z");
    const bare = toStashScene({ id: "s3", title: "C" } as never);
    assert.equal(bare.created_at, null, "no date at all: the selection fill's last resort");
  });

  it("are StashDB's created and updated for Performers, Studios and Tags", () => {
    const times = { created: "2020-01-02T03:04:05Z", updated: "2025-06-07T08:09:10Z" };
    const p = toStashPerformer({ id: "p", name: "P", aliases: [], urls: [], images: [], tattoos: [], piercings: [], ...times } as unknown as StashPerformer, 1);
    assert.deepEqual([p.created_at, p.updated_at], [times.created, times.updated]);
    const s = toStashStudio({ id: "st", name: "S", urls: [], images: [], performers: { count: 0 }, ...times } as unknown as StashStudio, 1);
    assert.deepEqual([s.created_at, s.updated_at], [times.created, times.updated]);
    const t = toStashTag({ id: "t", name: "T", description: null, ...times } as unknown as StashTag, 1);
    assert.deepEqual([t.created_at, t.updated_at], [times.created, times.updated]);
  });
});

describe("a Scene's code", () => {
  it("is StashDB's, as the item's hints keep it, and null when it has none", () => {
    assert.equal(toStashScene({ id: "s1", title: "A", hints: { code: " MIDA-139 " } } as never).code, "MIDA-139");
    assert.equal(toStashScene({ id: "s2", title: "B", hints: { code: null } } as never).code, null);
    assert.equal(toStashScene({ id: "s3", title: "C" } as never).code, null);
  });
});
