// An install upgraded from v1.0.0 (docs/stashdb-scopes/spec.md, "Upgrade from v1"; ticket #69): it
// keeps its Scope. One that imports from a year gets StashDB lookups and the Rolling window at once,
// and nothing it held is removed; a whole install looks nothing up and removes nothing. The data is
// what v1.0.0's own code wrote (`test/fixtures/v1-install-*.json`: its settings as Ether stored them,
// every declared default included; its KV, `catalogue/state`, Watch history, Favourites and Local
// files; its items with their hints), loaded into Ether as it stood at the upgrade, then driven as
// Ether drives the add-on, through `handle`, StashDB answering over the host's HTTP.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest, KindItemInput } from "../src/host.ts";
import { removalTask, STATE_KEY } from "../src/scope/removal.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";

interface V1Install {
  settings: Record<string, unknown>;
  kv: Record<string, string>;
  items: Record<string, KindItemInput[]>;
  stashdb: StashScene[];
}

const T0 = Date.parse("2026-12-20T10:00:00Z");
const DAY = 86_400_000;
const days = (k: number) => mock.timers.setTime(Date.now() + k * DAY);
const uuid = (k: number) => `5b0c2b1e-0000-4000-8000-${String(k).padStart(12, "0")}`;

/** Ether at the upgrade: v1's data, today's add-on. */
async function upgraded(fixture: string) {
  const v1 = JSON.parse(readFileSync(new URL(`fixtures/${fixture}`, import.meta.url), "utf8")) as V1Install;
  const db = new FakeStashDB();
  db.scenes = v1.stashdb;
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(API_KEY_SECRET, "key");
  // The name providers would ask the network; nothing here is about them.
  (h as unknown as { settings: unknown }).settings = { get: () => ({ ...v1.settings, hintProviders: false }) };
  for (const [key, value] of Object.entries(v1.kv)) await h.kv.put(key, value);
  for (const [kind, items] of Object.entries(v1.items)) await h.kinds.upsert(kind, items);
  const wire = stashdbFetch(db);
  const searches: string[] = [];
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => {
    const { query } = JSON.parse(request.body ?? "{}") as { query?: string };
    if (query && /searchScenes/.test(query)) searches.push(query);
    return wire(request);
  });
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  const held = () => h.storedItems(KIND).map((i) => i.id).sort();
  return { w: { h }, v1, db, searches, held, heldByV1: v1.items[KIND]!.map((i) => i.id).sort() };
}

const search = async (w: { h: MemoryHost }, q: string) =>
  ((await stashGraphQL(w, "FindScenes", "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count scenes { id } } }", { filter: { q } })).findScenes as { scenes: { id: string }[] }).scenes.map((s) => s.id);

const SCENE = "query FindScene($id: ID!) { findScene(id: $id) { id rating100 play_count } }";
const findScene = async (w: { h: MemoryHost }, id: string, viewer: string) =>
  (await stashGraphQL(w, "FindScene", SCENE, { id }, viewer)).findScene as { id: string; rating100: number | null; play_count: number } | null;

describe("a v1 install that imports from a year, upgraded", () => {
  it(
    "finds an older Scene by a search, and removes nothing it held, at the first removal pass or after",
    withClock(T0, async () => {
      const t = await upgraded("v1-install-from-2024.json");
      // What v1 held: the year's Scenes, two from before it held for their Local files (one Missing), a Local Scene.
      assert.deepEqual(t.heldByV1, [uuid(1), uuid(11), uuid(12), uuid(2), uuid(3), uuid(4), "local-33333333333333333333333333333333"].sort());
      assert.deepEqual(await search(t.w, "Lighthouse Keepers"), [uuid(13)], "a Scene from before the year");
      assert.equal(t.searches.length > 0, true, "looked up on StashDB");
      assert.ok(t.held().includes(uuid(13)));

      await runBackgroundWork(t.w, 400);
      days(1);
      await runBackgroundWork(t.w, 400);
      assert.equal(JSON.parse((await t.w.h.kv.get(STATE_KEY))!).last.removed, 0, "a removal pass ran, and removed nothing");
      for (const id of t.heldByV1) assert.ok(t.held().includes(id), `${id} kept`);
      const v1State = JSON.parse(t.v1.kv["catalogue/state"]!) as { filterKey: string; fullFinished: string };
      const state = JSON.parse((await t.w.h.kv.get("catalogue/state"))!) as typeof v1State;
      assert.deepEqual([state.filterKey, state.fullFinished], [v1State.filterKey, v1State.fullFinished], "the Catalogue is not walked again");

      days(400);
      await runBackgroundWork(t.w, 400);
      days(1);
      await runBackgroundWork(t.w, 400);
      for (const id of t.heldByV1) assert.ok(t.held().includes(id), `${id} still kept a year on`);
      assert.ok(!t.held().includes(uuid(13)), "the looked-up Scene, left untouched, goes after the Rolling window");
      const rated = await findScene(t.w, uuid(11), "7");
      assert.deepEqual([rated?.rating100, rated?.play_count], [80, 1], "v1's Watch history still read");
    }),
  );

  it(
    "walks a Favourite Performer's whole StashDB history, which v1's year left out",
    withClock(T0, async () => {
      const t = await upgraded("v1-install-from-2024.json");
      assert.ok(!t.heldByV1.includes(uuid(14)));
      await runBackgroundWork(t.w, 400);
      assert.ok(t.held().includes(uuid(14)), "Ada Test's Scene of 2020, from v1's Favourite");
      days(400);
      await runBackgroundWork(t.w, 400);
      days(1);
      await runBackgroundWork(t.w, 400);
      assert.ok(t.held().includes(uuid(14)), "a Favourite's history never rolls off");
    }),
  );
});

describe("a v1 install of the whole of StashDB, upgraded", () => {
  it(
    "looks nothing up and runs no removal pass",
    withClock(T0, async () => {
      const t = await upgraded("v1-install-whole.json");
      assert.equal(t.heldByV1.length, 10);
      await runBackgroundWork(t.w, 400);
      assert.equal(await removalTask.runNow(t.w.h, Date.now()), false, "nothing a pass could remove");
      assert.deepEqual(await search(t.w, "Nobody Filmed This"), []);
      assert.deepEqual(t.searches, [], "StashDB is not searched");
      days(400);
      await runBackgroundWork(t.w, 400);
      for (const id of t.heldByV1) assert.ok(t.held().includes(id), `${id} kept`);
      assert.equal(await t.w.h.kv.get(STATE_KEY), null, "no pass was made");
    }),
  );
});
