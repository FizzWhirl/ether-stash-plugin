// StashFlow's prewarm of the next queued Scene (issue #118): answered at once without a Play, and
// the Scene queued for Prepared ahead, instead of Ether starting a search StashFlow cancels.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { localSceneId } from "../src/catalogue/scene-id.ts";
import type { KindItemInput } from "../src/host.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { readQueue } from "../src/playback/prewarm-queue.ts";
import { stashRoute } from "../src/stash/routes.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const ID = "01a1ed63-d704-70ef-8609-fa13dadd57ea";
const PREWARM = { Range: "bytes=0-2097151", "User-Agent": "Dart/3.9 (dart:io)" };

function setUp(availability?: string) {
  const host = new MemoryHost();
  const scene = FakeStashDB.scene(1, Date.now());
  const base = sceneToItem({ ...scene, id: ID }, false);
  const item = (availability ? { ...base, fields: { ...base.fields, availability } } : base) as KindItemInput;
  const h = host as unknown as Record<string, unknown>;
  h.kinds = { ...host.kinds, browse: etherBrowse([item]).browse };
  return host;
}
const get = (host: MemoryHost, id: string, headers: Record<string, string>) => stashRoute(host, { method: "GET", path: `/scene/${id}/stream`, headers });

describe("StashFlow's prewarm of the next queued Scene", () => {
  it("is answered at once, without a Play, and queues the Scene for Prepared ahead", async () => {
    const host = setUp();
    const r = await get(host, ID, PREWARM);
    assert.equal(r.status, 200);
    assert.equal((r as { media?: unknown }).media, undefined, "no Play: Ether searches nothing");
    assert.deepEqual((await readQueue(host.kv)).ids, [ID]);
  });

  it("does not queue a Scene that is Available already", async () => {
    const host = setUp("yes");
    assert.equal(((await get(host, ID, PREWARM)) as { media?: unknown }).media, undefined);
    assert.deepEqual((await readQueue(host.kv)).ids, []);
  });

  it("leaves the player's own requests, and a Local Scene's prewarm, to Ether's Play", async () => {
    const host = setUp();
    for (const headers of [{ Range: "bytes=0-" }, { ...PREWARM, "User-Agent": "libmpv" }, { "User-Agent": "Dart/3.9 (dart:io)", Range: "bytes=2097152-" }]) {
      assert.ok(((await get(host, ID, headers)) as { media?: unknown }).media, JSON.stringify(headers));
    }
    assert.ok(((await get(host, localSceneId("d41d8cd98f00b204e9800998ecf8427e"), PREWARM)) as { media?: unknown }).media, "a Local Scene plays from disk at once");
  });
});
