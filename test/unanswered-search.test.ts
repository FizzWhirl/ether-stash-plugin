// A search no indexer answered is not "nothing found" (#7). From Ether v0.3.33 a search made from
// Background work waits at most 8 s for an indexer's pacer turn, then that indexer answers
// `host_busy`; Ether still answers the add-on with no error and no candidates
// (`resolveIndexerSearch`, `internal/plugins/adapters/kindresolver.go` at v0.3.33). Through the
// prepare job, the pack-search cache and New releases on the memory host.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { FEED_RETRY_MS, feedStep, readFeedState } from "../src/playback/feed.ts";
import { packSearch } from "../src/playback/pack-search-cache.ts";
import { resolve, SEARCH_FAILED_TTL_MS } from "../src/playback/resolve.ts";
import { noIndexerAnswered } from "../src/playback/search.ts";
import type { StashDB, StashScene } from "../src/stashdb/client.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const T = Date.parse("2026-12-09T20:00:00Z");

const busy = (id: string) => ({ indexerId: id, indexer: `Indexer ${id}`, status: "error", error: "host_busy", ms: 8000 });
const answered = (id: string, results = 0) => ({ indexerId: id, indexer: `Indexer ${id}`, status: "answered", results, ms: 200 });
const skipped = (id: string) => ({ indexerId: id, indexer: `Indexer ${id}`, status: "skipped", ms: 0 });

/** A host whose every `indexer_search` is answered with `answer`; the queries asked are counted. */
function hostAnswering(answer: () => Record<string, unknown>) {
  const host = new MemoryHost();
  const asked: string[] = [];
  (host as unknown as { sources: unknown }).sources = {
    resolve: (q: { kind: string; query?: string }) => {
      if (q.kind !== "indexer_search") return { candidates: [] };
      asked.push(q.query ?? "");
      return answer();
    },
  };
  return { host, asked };
}

const allBusy = () => ({ candidates: [], indexers: [busy("1"), busy("2")] });

describe("an indexer_search answer no indexer answered", () => {
  it("is every indexer refused or still waiting, with nothing found", () => {
    assert.equal(noIndexerAnswered(allBusy()), true);
    assert.equal(noIndexerAnswered({ candidates: [], indexers: [busy("1"), { ...busy("2"), status: "timed_out" }] }), true);
    assert.equal(noIndexerAnswered({ candidates: [], indexers: [busy("1"), { ...skipped("2"), reason: "paused_backoff" }] }), true, "an indexer paused after failures was not asked");
    assert.equal(noIndexerAnswered({ candidates: [], indexers: [busy("1"), skipped("2")] }), true, "an indexer the Owner left out is not asked");
  });

  it("is not one indexer that answered with nothing", () => {
    assert.equal(noIndexerAnswered({ candidates: [], indexers: [busy("1"), answered("2")] }), false);
  });

  it("is not one still answering: a Play's search stops waiting at 3 s, and its releases come to the next wave", () => {
    assert.equal(noIndexerAnswered({ candidates: [], indexers: [busy("1"), { ...busy("2"), status: "pending" }] }), false);
  });

  it("is not an answer with candidates, whatever the indexers say", () => {
    assert.equal(noIndexerAnswered({ candidates: [{ title: "x" }], indexers: [busy("1")] }), false);
    assert.equal(noIndexerAnswered({ candidates: [{ title: "x" }] }), false);
  });

  it("is not an answer that lists no indexer to ask (none set up, or every one left out)", () => {
    assert.equal(noIndexerAnswered({ candidates: [] }), false);
    assert.equal(noIndexerAnswered({ candidates: [], indexers: [] }), false);
    assert.equal(noIndexerAnswered({ candidates: [], indexers: [skipped("1")] }), false);
    assert.equal(noIndexerAnswered(null), false);
  });
});

const scene = {
  id: "a3f0c2d4-0000-4000-8000-000000000071",
  title: "Corrupting Abstinence",
  release_date: "2026-11-17",
  production_date: null,
  duration: 1800,
  code: null,
  director: null,
  details: null,
  deleted: false,
  created: "2026-11-01T00:00:00Z",
  updated: "2026-11-01T00:00:00Z",
  urls: [],
  studio: { id: "s1", name: "Brazzers Exxtra", parent: null },
  performers: [{ as: null, performer: { id: "p1", name: "Nomi Carter", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
  tags: [],
  images: [],
} as unknown as StashScene;
const item = sceneToItem(scene, false);

describe("the prepare job, when no indexer answers its searches", () => {
  it("says the indexers could not be searched, and the Scene is looked for again soon, not after an hour", async () => {
    const { host } = hostAnswering(allBusy);
    host.kinds!.upsert(KIND, [item]);
    const step = await prepare(host, { item }, T);
    assert.match(step.progress, /the indexers could not be searched/);
    const soon = (await resolve(host, { item }, T + 1000)) as { reasons?: string[] };
    assert.match(soon.reasons?.[0] ?? "", /could not be searched/);
    assert.ok("pending" in ((await resolve(host, { item }, T + SEARCH_FAILED_TTL_MS + 1)) as object), "searched again");
  });

  it("still says nothing was found when an indexer answered with nothing", async () => {
    const { host } = hostAnswering(() => ({ candidates: [], indexers: [busy("1"), answered("2")] }));
    host.kinds!.upsert(KIND, [item]);
    const step = await prepare(host, { item }, T);
    assert.doesNotMatch(step.progress, /could not be searched/);
  });
});

describe("a pack search no indexer answered", () => {
  it("is used but not kept: the next Scene asks again", async () => {
    const { host, asked } = hostAnswering(allBusy);
    await packSearch(host, "Nomi Carter pack", T);
    await packSearch(host, "Nomi Carter pack", T + 60_000);
    assert.equal(asked.length, 2);
  });
});

describe("New releases, when no indexer answered its poll", () => {
  const db = {} as StashDB;

  it("says so, and polls the indexers again within minutes instead of half an hour", async () => {
    const { host, asked } = hostAnswering(allBusy);
    await feedStep(host, T, () => 0, db);
    assert.equal(asked.length, 1);
    assert.ok(((await readFeedState(host)).errors ?? []).some((e) => /Indexers: no indexer answered/.test(e)));
    await feedStep(host, T + FEED_RETRY_MS - 61_000, () => 0, db);
    assert.equal(asked.length, 1, "not before the retry");
    await feedStep(host, T + FEED_RETRY_MS, () => 0, db);
    assert.equal(asked.length, 2, "asked again");
  });

  it("waits the usual half hour after a poll an indexer answered", async () => {
    const { host, asked } = hostAnswering(() => ({ candidates: [], indexers: [answered("1")] }));
    await feedStep(host, T, () => 0, db);
    await feedStep(host, T + FEED_RETRY_MS, () => 0, db);
    assert.equal(asked.length, 1);
  });
});
