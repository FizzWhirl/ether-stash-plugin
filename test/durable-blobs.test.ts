// Ether's durable blobs (#856, v0.3.23) as `MemoryHost` keeps them: `cache.put` with
// `{durable: true}` is kept apart from the evictable cache, never evicted, removed by
// `cache.delete`, and refused past the plugin's quota (1 GiB and 10,000 blobs by default), as
// `internal/plugins/host_storage.go` `cachePutDurable` and `callCachePut` do at 9e06f652a.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { blobRef } from "../src/stash/images.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const put = (host: MemoryHost, text: string, options?: { durable?: boolean }) => ({
  blob: blobRef(host.cache.put("", `${text}.json`, { body: text }, options))!,
});
const text = async (host: MemoryHost, ref: string) => new TextDecoder().decode((await host.cache.open(ref)) as Uint8Array);

describe("durable blobs in the memory host", () => {
  it("are kept through a cache eviction, and an evictable blob is not", async () => {
    const host = new MemoryHost();
    const durable = put(host, "kept", { durable: true }).blob;
    const evictable = put(host, "dropped").blob;
    assert.match(durable, /^durable:[0-9a-f]{64}$/);
    assert.match(evictable, /^blob:[0-9a-f]{64}$/);
    host.evictCache();
    assert.equal(await text(host, durable), "kept");
    assert.throws(() => host.cache.open(evictable), /no such blob/);
  });

  it("are removed by cache.delete", async () => {
    const host = new MemoryHost();
    const ref = put(host, "gone", { durable: true }).blob;
    await host.cache.delete(ref);
    assert.throws(() => host.cache.open(ref), /no such blob/);
    assert.deepEqual(await host.cache.usage({ durable: true }), { bytes: 0, files: 0, quotaBytes: 1 << 30, quotaFiles: 10_000 });
  });

  it("are refused past the quota's blobs or bytes, and identical bytes share one ref", async () => {
    const host = new MemoryHost();
    host.durableQuotaFiles = 2;
    host.durableQuotaBytes = 10;
    const a = put(host, "aaaa", { durable: true }).blob;
    assert.equal(put(host, "aaaa", { durable: true }).blob, a, "the same bytes, no new blob");
    put(host, "bbbb", { durable: true });
    assert.throws(() => put(host, "c", { durable: true }), /storage quota exceeded/);
    await host.cache.delete(a);
    assert.throws(() => put(host, "ccccccc", { durable: true }), /storage quota exceeded/, "past the bytes");
    put(host, "cccccc", { durable: true });
    assert.deepEqual(await host.cache.usage({ durable: true }), { bytes: 10, files: 2, quotaBytes: 10, quotaFiles: 2 });
  });

  it("must not name a library, as Ether refuses", () => {
    const host = new MemoryHost();
    assert.throws(() => host.cache.put("stash-scene", "x", { body: "x" }, { durable: true }), /cache\.put/);
  });
});
