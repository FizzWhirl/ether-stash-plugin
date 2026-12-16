// Pack searches kept a day (`src/playback/pack-search-cache.ts`): the next Scene of the same
// performer or Studio does not wait on the indexers again.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { EMPTY_TTL_MS, fitBucket, PACK_SEARCH_TTL_MS, packSearch, packSearchKey } from "../src/playback/pack-search-cache.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

function counting(answers: Record<string, unknown[]>) {
  const host = new MemoryHost();
  const asked: string[] = [];
  host.sources = {
    resolve: async (q: { query?: string }) => {
      asked.push(q.query ?? "");
      return { candidates: answers[q.query ?? ""] ?? [] };
    },
  } as unknown as MemoryHost["sources"];
  return { host, asked };
}

const T = Date.parse("2026-11-23T00:00:00Z");
const pack = (title: string) => ({ title, infoHash: title.length.toString(16).padStart(40, "0") });

describe("pack searches", () => {
  it("are asked once a day per query, whatever its case or spacing", async () => {
    const { host, asked } = counting({ "Wicked siterip": [pack("Wicked SiteRip 2018")] });
    const first = await packSearch(host, "Wicked siterip", T);
    const again = await packSearch(host, "wicked  SITERIP", T + 60_000);
    assert.deepEqual(again, first);
    assert.equal(first.candidates.length, 1);
    assert.equal(asked.length, 1);
    await packSearch(host, "Wicked siterip", T + PACK_SEARCH_TTL_MS + 1);
    assert.equal(asked.length, 2, "asked again after a day");
  });

  it("keep an empty answer only an hour (an indexer may have been down)", async () => {
    const { host, asked } = counting({});
    await packSearch(host, "Nobody pack", T);
    await packSearch(host, "Nobody pack", T + EMPTY_TTL_MS - 1);
    assert.equal(asked.length, 1);
    await packSearch(host, "Nobody pack", T + EMPTY_TTL_MS + 1);
    assert.equal(asked.length, 2);
  });

  it("are not kept when the search fails", async () => {
    const host = new MemoryHost();
    let n = 0;
    host.sources = { resolve: async () => { n++; throw new Error("indexers down"); } } as unknown as MemoryHost["sources"];
    await assert.rejects(packSearch(host, "X pack", T));
    await assert.rejects(packSearch(host, "X pack", T));
    assert.equal(n, 2);
    assert.equal(host.kv.get(packSearchKey("x pack")), null);
  });

  it("drop stale answers, then the oldest, to fit a key", () => {
    const big = Array.from({ length: 40 }, (_, i) => pack(`Pack ${i} `.repeat(20)));
    const bucket = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`q${i}`, { at: T + i, c: big }]));
    bucket.stale = { at: T - PACK_SEARCH_TTL_MS - 5, c: big };
    const fitted = fitBucket(bucket as never, T + 100);
    assert.ok(JSON.stringify(fitted).length <= 64 * 1024);
    assert.ok(!("stale" in fitted));
    assert.ok("q29" in fitted && !("q0" in fitted), "newest kept");
  });
});
