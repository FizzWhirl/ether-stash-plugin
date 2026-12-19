// StashDB's lookups (docs/stashdb-scopes/spec.md, "Lookups: one module, two adapters"; ticket #61):
// on every StashDB Scope but the whole, a Viewer's search and a StashDB Studio's or Performer's page
// reach StashDB's Scenes outside the Scope within the request, kept as the Catalogue keeps a StashDB
// Scene. Driven as Ether drives it: the Catalogue built by its own job over the StashDB fake, then
// StashFlow's requests through `handle`, StashDB answering over the host's HTTP.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { catalogueStep } from "../src/catalogue/job.ts";
import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, iso, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { handle } from "../src/plugin.ts";
import { dayOf, lookedUpOn } from "../src/scope/seen.ts";
import { runBackgroundWork, STASH_GRAPHQL, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const HARBOUR = "5b0c2b1e-0000-4000-8000-0000000000a1";
const harbour = { id: HARBOUR, name: "Harbour Pictures", parent: null };
const uuid = (n: number) => `5b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Harbour's Scene `n`, dated `daysAgo` before T0. */
const scene = (n: number, daysAgo: number, title = `Harbour ${String(n).padStart(3, "0")}`): StashScene => ({
  ...FakeStashDB.scene(n, T0 - 400 * DAY),
  id: uuid(n),
  title,
  release_date: dateOf(T0 - daysAgo * DAY),
  duration: 1800,
  studio: harbour,
});

/** Harbour: 3 Scenes within the Recent days, then 130 older, a week apart. */
const harbourScenes = () => [...Array.from({ length: 3 }, (_, i) => scene(1 + i, 2 + i * 5)), ...Array.from({ length: 130 }, (_, i) => scene(4 + i, 40 + i * 7))];

/** Harbour's Scenes, and one older Scene of another Studio. */
const world = (): StashScene[] => [...harbourScenes(), { ...scene(500, 900, "Lighthouse Keepers"), studio: { id: uuid(9000), name: "Lighthouse Films", parent: null } }];

/** An install on `settings`, its Catalogue built by its own job. */
async function install(settings: Record<string, unknown>) {
  const db = new FakeStashDB();
  db.scenes = world();
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, ...settings }) };
  const wire = stashdbFetch(db);
  const asked: string[] = [];
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => {
    const { query } = JSON.parse(request.body ?? "{}") as { query: string };
    if (/searchScenes|queryScenes/.test(query)) asked.push(query);
    return wire(request);
  });
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  let t = Date.now();
  for (let i = 0; i < 200; i++) {
    const step = await catalogueStep(h, { stashdb: db, now: () => iso((t += 1000)) });
    if (step.done || step.continueInMs === undefined) break;
  }
  return { w: { h }, db, asked, held: () => h.storedItems(KIND).map((i) => i.id) };
}

const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id title } } }";
type Found = { count: number; scenes: { id: string; title: string }[] };
const findScenes = async (w: { h: MemoryHost }, filter: Record<string, unknown>, sceneFilter: Record<string, unknown> = {}) =>
  (await stashGraphQL(w, "FindScenes", SCENES, { filter, scene_filter: sceneFilter })).findScenes as Found;
const studioPage = (w: { h: MemoryHost }, page: number, sceneFilter: Record<string, unknown> = {}) =>
  findScenes(w, { page, per_page: 30, sort: "date", direction: "DESC" }, { studios: { value: [HARBOUR], modifier: "INCLUDES", depth: 0 }, ...sceneFilter });
const titles = (found: Found) => found.scenes.map((s) => s.title);

describe("StashDB's lookups on Recent days only", () => {
  it("finds an older Scene by a search, keeps it, and it opens and plays", withClock(T0, async () => {
    const t = await install({ stashdbScope: "recent" });
    assert.equal(t.held().length, 3, "the Recent days built");
    const found = await findScenes(t.w, { q: "Lighthouse Keepers" });
    assert.deepEqual(titles(found), ["Lighthouse Keepers"]);
    const id = found.scenes[0]!.id;
    assert.ok(t.held().includes(id), "kept in the Catalogue");

    const opened = (await stashGraphQL(t.w, "FindScene", "query FindScene($id: ID!) { findScene(id: $id) { id title sceneStreams { url } } }", { id })).findScene as { id: string; sceneStreams: { url: string }[] } | null;
    assert.equal(opened?.id, id, "the Scene page opens");
    assert.match(opened!.sceneStreams[0]!.url, /^\/stash\/\.ether-media\//, "with its stream, Ether's ticket for the kept item");

    const searches = t.asked.filter((q) => q.includes("searchScenes")).length;
    await runBackgroundWork(t.w);
    assert.equal(t.asked.filter((q) => q.includes("searchScenes")).length, searches, "Background work does not search it again");
  }));

  it("scrolls a Studio's list past what is held, newest first, counted as StashDB's total", withClock(T0, async () => {
    const t = await install({ stashdbScope: "recent" });
    const shown: string[] = [];
    for (let page = 1; page <= 5; page++) {
      const found = await studioPage(t.w, page);
      assert.equal(found.count, 133, `page ${page}: StashDB's count of Harbour's Scenes`);
      shown.push(...titles(found));
      mock.timers.setTime(Date.now() + 3_000);
    }
    const harbourNewestFirst = harbourScenes().map((s) => s.title);
    assert.deepEqual(shown, harbourNewestFirst, "newest first, none twice, none skipped");
    assert.equal(t.asked.filter((q) => q.includes("queryScenes")).length, 2, "two pages of 100 asked of StashDB");
  }));

  it("counts what is held when the list has another filter", withClock(T0, async () => {
    const t = await install({ stashdbScope: "recent" });
    const found = await studioPage(t.w, 1, { rating100: { value: 0, modifier: "GREATER_THAN" } });
    assert.ok(found.count < 133, `the held count (${found.count}), not StashDB's`);
  }));

  it("keeps what What to import leaves in, the Scope's date aside", withClock(T0, async () => {
    const t = await install({ stashdbScope: "recent", minMinutes: 40 });
    assert.equal((await findScenes(t.w, { q: "Lighthouse Keepers" })).count, 0, "a Scene shorter than What to import's length is not kept");
  }));
});

describe("StashDB's lookup records", () => {
  it("notes each Scene a lookup keeps as looked up that day, in the request and by Background work", withClock(T0, async () => {
    const t = await install({ stashdbScope: "recent" });
    const found = await findScenes(t.w, { q: "Lighthouse Keepers" });
    assert.equal(await lookedUpOn(t.w.h, found.scenes[0]!.id), dayOf(T0), "kept within the request");

    // A Studio's page out of time: Background work keeps its Scenes, and notes them.
    const late = new Date(Math.floor((Date.now() - 12_000 + 30_000) / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const body = JSON.stringify({ operationName: "FindScenes", query: SCENES, variables: { filter: { page: 1, per_page: 30, sort: "date", direction: "DESC" }, scene_filter: { studios: { value: [HARBOUR], modifier: "INCLUDES" } } } });
    await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12", "X-Ether-Deadline": late }, body }, t.w.h);
    assert.ok(!t.held().includes(uuid(100)), "not kept within the request");
    await runBackgroundWork(t.w);
    assert.ok(t.held().includes(uuid(100)), "kept by Background work");
    assert.equal(await lookedUpOn(t.w.h, uuid(100)), dayOf(Date.now()));
  }));
});

describe("StashDB's lookups on From a year on", () => {
  it("finds a Scene before the year", withClock(T0, async () => {
    const t = await install({ stashdbScope: "fromYear", importFromYear: 2026 });
    assert.deepEqual(titles(await findScenes(t.w, { q: "Lighthouse Keepers" })), ["Lighthouse Keepers"]);
  }));
});

describe("The whole of StashDB", () => {
  it("asks StashDB nothing on a search or a page", withClock(T0, async () => {
    const t = await install({ stashdbScope: "whole" });
    const asked = t.asked.length;
    await findScenes(t.w, { q: "Lighthouse Keepers" });
    await studioPage(t.w, 1);
    await studioPage(t.w, 2);
    assert.equal(t.asked.length, asked, "no search and no list asked");
  }));
});
