// Prewarming Groups (2026-11-23): a Group's listed Scenes, and the top of Trending once a day.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { queueTrending, TRENDING_PREWARM } from "../src/playback/prewarm.ts";
import { ITEM_PREFIX, queueItemsForPrewarm, readQueue } from "../src/playback/prewarm-queue.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashDB } from "../src/stashdb/client.ts";
import { fakeWith } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { sceneToItem } from "../src/catalogue/item.ts";

const NOW = Date.parse("2026-11-23T12:00:00Z");

describe("prewarming Groups", () => {
  it("queues a Group page's Scenes that are not ready, once each, at most ten", async () => {
    const host = new MemoryHost();
    const db = fakeWith(15);
    const items = db.scenes.map((s) => sceneToItem(s, false));
    items[0] = { ...items[0]!, fields: { ...items[0]!.fields, availability: "yes" } };
    assert.equal(await queueItemsForPrewarm(host.kv, items, NOW), 10);
    const queue = await readQueue(host.kv);
    assert.equal(queue.ids.length, 10);
    assert.ok(!queue.ids.includes(items[0]!.id), "an Available Scene is not queued");
    assert.ok(host.kv.get(ITEM_PREFIX + queue.ids[0]) !== null, "its item is stored for the job");
    assert.equal(await queueItemsForPrewarm(host.kv, items, NOW), 4, "the rest, not the ones queued");
    assert.equal(await queueItemsForPrewarm(host.kv, items, NOW), 0);
  });

  it("queues the top of Trending from StashDB once a UTC day, skipping Scenes that start at once", async () => {
    const host = new MemoryHost();
    host.secrets.set("stashdbApiKey", "k");
    const db = fakeWith(30);
    const ids = db.scenes.map((s) => s.id);
    await host.kv.put("catalogue/trending", JSON.stringify({ at: NOW, tried: NOW, ids }));
    // A good NZB: tier 1 (a never-checked one would not skip it, play-tiers decision 16).
    await new ReleaseStore(host).update(ids[0]!, () => ({ releases: [{ title: "r", nzbRef: "https://nzb/1", usenetOk: true, usenetCheckedAt: NOW }], checkedAt: NOW }));
    assert.equal(await queueTrending(host, NOW, db as unknown as StashDB), TRENDING_PREWARM);
    const queue = await readQueue(host.kv);
    assert.ok(!queue.ids.includes(ids[0]!), "starts at once already");
    assert.equal(queue.ids[0], ids[1]);
    assert.equal(await queueTrending(host, NOW + 3600_000, db as unknown as StashDB), 0, "once a day");
    assert.ok((await queueTrending(host, NOW + 86_400_000, db as unknown as StashDB)) > 0, "again the next day");
  });
});
