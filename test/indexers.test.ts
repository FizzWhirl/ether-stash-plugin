// Indexers left out of the plugin's searches (`src/playback/indexers.ts`, 2026-11-27).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { indexerOptions, SKIP_INDEXERS_SETTING, skippedIndexers, withSkipped } from "../src/playback/indexers.ts";
import { packSearch } from "../src/playback/pack-search-cache.ts";
import { factsFromItem, findReleases } from "../src/playback/search.ts";
import { handle } from "../src/plugin.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const realScene = (
  JSON.parse(await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8")) as { data: { queryScenes: { scenes: StashScene[] } } }
).data.queryScenes.scenes[0]!;

const LISTED = [
  { indexerId: "idx-1", indexer: "Usenet One", kind: "newznab" },
  { indexerId: "site-2", indexer: "Torrent Two", kind: "builtin" },
];

function setUp(settings: Record<string, unknown> = {}) {
  const host = new MemoryHost();
  const calls: Record<string, unknown>[] = [];
  (host as unknown as { settings: unknown }).settings = { get: () => settings };
  (host as unknown as { sources: unknown }).sources = {
    resolve: (q: Record<string, unknown>) => {
      calls.push({ ...q });
      return q.kind === "indexers" ? { candidates: [], indexers: LISTED } : { candidates: [] };
    },
  };
  return { host, calls };
}

describe("indexers left out of this plugin's searches", () => {
  it("are read as saved: a list or one comma-separated string", async () => {
    assert.deepEqual(await skippedIndexers(setUp({ [SKIP_INDEXERS_SETTING]: ["idx-1", " idx-1 ", ""] }).host), ["idx-1"]);
    assert.deepEqual(await skippedIndexers(setUp({ [SKIP_INDEXERS_SETTING]: "idx-1, site-2" }).host), ["idx-1", "site-2"]);
    assert.deepEqual(await skippedIndexers(setUp().host), []);
  });

  it("are chosen from Ether's enabled indexers, by id, named and with their kind", async () => {
    const { host } = setUp({ [SKIP_INDEXERS_SETTING]: ["gone-3"] });
    assert.deepEqual(await indexerOptions(host), [
      { value: "idx-1", label: "Usenet One", hint: "Usenet (Newznab)" },
      { value: "site-2", label: "Torrent Two", hint: "Built-in site" },
      { value: "gone-3", label: "gone-3", hint: "Not among Ether's enabled indexers now" },
    ]);
  });

  it("are listed whole on the settings' options route", async () => {
    const { host } = setUp();
    const r = await handle({ method: "GET", path: `/ether/options/${SKIP_INDEXERS_SETTING}`, query: {} } as never, host);
    assert.equal(r.status, 200);
    const body = typeof r.body === "string" ? JSON.parse(r.body) : r.body;
    assert.equal((body as unknown[]).length, 2);
  });

  it("are skipped by Play's searches", async () => {
    const { host, calls } = setUp({ [SKIP_INDEXERS_SETTING]: ["idx-1"] });
    await findReleases(host, factsFromItem(sceneToItem(realScene, false)), new Set());
    const searches = calls.filter((c) => c.kind === "indexer_search");
    assert.ok(searches.length > 0);
    for (const c of searches) assert.deepEqual(c.skipIndexers, ["idx-1"], String(c.query));
  });

  it("are skipped by the recent-release feed", async () => {
    const { host } = setUp({ [SKIP_INDEXERS_SETTING]: ["site-2"] });
    assert.deepEqual(await withSkipped(host, { kind: "indexer_search", query: "" }), { kind: "indexer_search", query: "", skipIndexers: ["site-2"] });
    assert.deepEqual(await withSkipped(setUp().host, { kind: "indexer_search", query: "" }), { kind: "indexer_search", query: "" }, "nothing added when none is left out");
  });

  it("ask a pack search again when they change, not reusing the day's answer", async () => {
    const settings: Record<string, unknown> = {};
    const { host, calls } = setUp(settings);
    await packSearch(host, "Someone MegaPack");
    await packSearch(host, "Someone MegaPack");
    assert.equal(calls.length, 1, "the day's answer reused");
    settings[SKIP_INDEXERS_SETTING] = ["idx-1"];
    await packSearch(host, "Someone MegaPack");
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1]!.skipIndexers, ["idx-1"]);
  });
});
