// StashDB's sync on a Scope that is not whole (docs/stashdb-scopes/spec.md, "The sync when StashDB
// is not whole"; ticket #62): new Scenes inside the Scope come in, edits to held Scenes are applied
// whatever their date, edits to Scenes not held are skipped, and StashDB's trending list keeps the
// Scenes it lacks, each noted looked up. Driven as Ether drives it: the catalogue job over the
// StashDB fake, StashFlow's requests through `handle`.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { catalogueStep } from "../src/catalogue/job.ts";
import { keepStashDbScenes, withoutScopeDate } from "../src/catalogue/keep-stashdb.ts";
import { readFilters } from "../src/catalogue/filters.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { readTrending, TRENDING_COUNT } from "../src/catalogue/trending.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { dayOf, lookedUpOn } from "../src/scope/seen.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, iso } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { MAX_FACET_VALUES } from "../src/stash/scene-browse.ts";
import { stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
const HOUR = 3_600_000;
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const uuid = (n: number) => `5b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Scene `n`, dated `daysAgo` before T0, last updated long before. */
const dated = (n: number, daysAgo: number): StashScene => ({ ...FakeStashDB.scene(n, T0 - 400 * DAY), id: uuid(n), release_date: dateOf(T0 - daysAgo * DAY), duration: 1800 });

/** A StashDB that answers its trending Scenes whole, in `order`, and counts each kind of ask. */
class TrendingStashDB extends FakeStashDB {
  order: string[] = [];
  idsAsked = 0;
  scenesAsked = 0;
  async trending(limit: number) {
    this.idsAsked++;
    return this.order.slice(0, limit);
  }
  async trendingScenes(limit: number) {
    this.scenesAsked++;
    return this.order.slice(0, limit).map((id) => this.scenes.find((s) => s.id === id)!);
  }
}

function install(settings: Record<string, unknown>, db: FakeStashDB) {
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, ...settings }) };
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  const run = async (at: number) => {
    let t = at;
    for (let i = 0; i < 400; i++) {
      const step = await catalogueStep(h, { stashdb: db, now: () => iso((t += 1000)) });
      if (step.done || step.continueInMs === undefined) return step;
    }
    throw new Error("did not finish");
  };
  const held = () => h.storedItems(KIND).map((i) => i.id).sort();
  const titleOf = (id: string) => h.storedItems(KIND).find((i) => i.id === id)?.title;
  /** A Viewer's lookup keeps these Scenes, as `stashdb/lookups.ts` does. */
  const lookUp = async (scenes: StashScene[]) => keepStashDbScenes(h, scenes, withoutScopeDate(await readFilters(h)), T0);
  return { h, run, held, titleOf, lookUp };
}

/** Edits Scene `id` an hour after T0: a new title. */
const edit = (db: FakeStashDB, id: string, title: string) => {
  db.scenes = db.scenes.map((s) => (s.id === id ? { ...s, title, updated: iso(T0 + HOUR) } : s));
};

describe("StashDB's sync on From a year on", () => {
  it("applies an edit to a looked-up Scene from before the year, and writes no Scene it does not hold", async () => {
    const db = new FakeStashDB();
    db.scenes = [dated(1, 5), dated(2, 900), dated(3, 1200)];
    const t = install({ stashdbScope: "fromYear", importFromYear: 2026 }, db);
    await t.run(T0);
    assert.deepEqual(t.held(), [uuid(1)]);
    await t.lookUp([db.scenes[1]!]);
    assert.deepEqual(t.held(), [uuid(1), uuid(2)]);

    edit(db, uuid(2), "Looked Up, Renamed");
    edit(db, uuid(3), "Never Held, Renamed");
    await t.run(T0 + 2 * HOUR);
    assert.equal(t.titleOf(uuid(2)), "Looked Up, Renamed", "the held Scene's edit is applied");
    assert.deepEqual(t.held(), [uuid(1), uuid(2)], "the Scene not held is not written");
  });

  it("applies a Tag rename's re-fetch to a looked-up Scene from before the year", async () => {
    const db = new FakeStashDB();
    const tagged = (s: StashScene) => ({ ...s, tags: [{ id: "tag-1", name: "Old name" }] }) as StashScene;
    db.scenes = [tagged(dated(1, 5)), tagged(dated(2, 900)), tagged(dated(3, 1200))];
    const t = install({ stashdbScope: "fromYear", importFromYear: 2026 }, db);
    await t.run(T0);
    await t.lookUp([db.scenes[1]!]);
    db.scenes = db.scenes.map((s) => ({ ...s, tags: [{ id: "tag-1", name: "New name" }] }));
    db.editsBy["tag-renames"] = [{ id: "e1", operation: "MODIFY", closed: iso(T0 + HOUR), target: { id: "tag-1" }, merge_sources: [], details: { name: "New name" } }] as never;
    await t.run(T0 + 2 * HOUR);
    assert.deepEqual(t.held(), [uuid(1), uuid(2)]);
    for (const item of t.h.storedItems(KIND)) assert.deepEqual(item.fields!.tags, ["New name"], item.id);
  });

  it("still removes a held Scene that an edit moves out of What to import's other filters", async () => {
    const db = new FakeStashDB();
    db.scenes = [dated(1, 5), dated(2, 900)];
    const t = install({ stashdbScope: "fromYear", importFromYear: 2026, excludeTags: "Left Out" }, db);
    await t.run(T0);
    await t.lookUp([db.scenes[1]!]);
    db.scenes = db.scenes.map((s) => ({ ...s, tags: [{ id: "tag-9", name: "Left Out" }], updated: iso(T0 + HOUR) }));
    await t.run(T0 + 2 * HOUR);
    assert.deepEqual(t.held(), []);
  });
});

describe("StashDB's sync on Recent days only", () => {
  it("adds a new Scene dated within the days, not one dated before them, and applies an edit to a held Scene that aged out", async () => {
    const db = new FakeStashDB();
    db.scenes = [dated(1, 2), dated(2, 20), dated(3, 200)];
    const t = install({ stashdbScope: "recent" }, db);
    await t.run(T0);
    assert.deepEqual(t.held(), [uuid(1), uuid(2)]);
    await t.lookUp([db.scenes[2]!]);

    // Two weeks on: Scene 2 is now dated before the days; StashDB adds two Scenes and edits two.
    const later = T0 + 14 * DAY;
    db.scenes.push({ ...dated(4, -13), created: iso(later - HOUR), updated: iso(later - HOUR) });
    db.scenes.push({ ...dated(5, 60), created: iso(later - HOUR), updated: iso(later - HOUR) });
    db.scenes = db.scenes.map((s) => (s.id === uuid(2) || s.id === uuid(3) ? { ...s, title: `${s.title}, edited`, updated: iso(later - HOUR) } : s));
    const asked = db.scopesAsked.length;
    await t.run(later);
    assert.deepEqual(t.held(), [uuid(1), uuid(2), uuid(3), uuid(4)], "the new Scene within the days comes in; the one before them does not");
    assert.equal(t.titleOf(uuid(2)), "Scene 2, edited", "an edit to a Scene the days left behind is applied");
    assert.equal(t.titleOf(uuid(3)), "Scene 3, edited", "an edit to a looked-up Scene is applied");
    assert.ok(db.scopesAsked.slice(asked).every((s) => s.from === undefined), "the sync's changed Scenes are asked without the Scope's date");
  });
});

describe("StashDB's trending Scenes on a Scope that is not whole", () => {
  it("on Recent days only, keep the 500 Scenes it lacks, each noted looked up, and the trending search lists them", withClock(T0, async () => {
    const db = new TrendingStashDB();
    const old = Array.from({ length: TRENDING_COUNT }, (_, i) => dated(100 + i, 60 + i));
    db.scenes = [dated(1, 2), ...old];
    db.order = old.map((s) => s.id);
    const t = install({ stashdbScope: "recent" }, db);
    await t.run(T0);
    assert.equal(db.scenesAsked, 1, "one request of the whole Scenes");
    assert.equal(db.idsAsked, 0);
    assert.equal(t.held().length, TRENDING_COUNT + 1);
    assert.deepEqual((await readTrending(t.h.kv)).ids, db.order);
    assert.equal(await lookedUpOn(t.h, old[0]!.id), dayOf(T0));
    assert.equal(await lookedUpOn(t.h, old.at(-1)!.id), dayOf(T0));

    const SCENES = "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count scenes { id } } }";
    const found = (await stashGraphQL({ h: t.h }, "FindScenes", SCENES, { filter: { q: "trending", page: 1, per_page: 40 } })).findScenes as { count: number; scenes: { id: string }[] };
    // Ether's bound of 256 values a browse caps the search, on every Scope (`stash/scenes.ts`).
    assert.equal(found.count, MAX_FACET_VALUES, "as many as on the whole of StashDB");
    assert.deepEqual(found.scenes.map((s) => s.id), db.order.slice(0, 40), "in trending order");
  }));

  it("on the whole of StashDB, ask only the ids, as before", async () => {
    const db = new TrendingStashDB();
    db.scenes = [dated(1, 2), dated(2, 900)];
    db.order = [uuid(2)];
    const t = install({ stashdbScope: "whole" }, db);
    await t.run(T0);
    assert.equal(db.idsAsked, 1);
    assert.equal(db.scenesAsked, 0);
    assert.equal(await lookedUpOn(t.h, uuid(2)), null, "no lookup record on the whole");
  });
});
