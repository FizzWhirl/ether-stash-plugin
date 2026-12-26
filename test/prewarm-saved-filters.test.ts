// Prewarming what Viewers' saved filters list (saved filters 01): a Viewer saves a filter with
// StashFlow's Save filter, and when the catalogue sync brings a new Scene released lately that the
// filter would list, it is queued for prewarming beside the favourites' Scenes, in the same queue.
// On the memory host with a fake StashDB, through the catalogue job and the GraphQL seam.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { catalogueStep, type JobStep } from "../src/catalogue/job.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import type { Host } from "../src/host.ts";
import { PREWARM_FILTERS_BUDGET_MS, PREWARM_FILTERS_PER_PAGE, savedFilterCheck } from "../src/playback/prewarm-filters.ts";
import { preparedAheadWanted, prewarmStep } from "../src/playback/prewarm.ts";
import { PREWARM_PER_DAY, PREWARM_PER_SYNC, STATE_KEY, utcDay, readPrewarmState, readQueue, waiting } from "../src/playback/prewarm-queue.ts";
import { answer } from "../src/stash/graphql.ts";
import { ViewerState } from "../src/stash/viewer-state.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB, fakeWith, iso, MIN, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const performer = (id: string, name: string) => ({ as: null, performer: { id, name, disambiguation: null, gender: null, deleted: false, merged_into_id: null } });
const tag = (id: string, name: string) => ({ id, name });

function newScene(id: string, at: number, extra: Partial<StashScene> = {}): StashScene {
  return { ...FakeStashDB.scene(0, at), id, title: `Scene ${id}`, release_date: "2026-11-15", ...extra };
}

function libraryHost(): MemoryHost {
  const host = new MemoryHost();
  host.secrets.set(API_KEY_SECRET, "key");
  return host;
}

async function runCatalogue(host: Host, db: FakeStashDB, clock: { t: number }): Promise<JobStep[]> {
  const steps: JobStep[] = [];
  for (let i = 0; i < 1000; i++) {
    const step = await catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });
    steps.push(step);
    if (step.done || step.continueInMs === undefined) return steps;
  }
  throw new Error("catalogue job did not finish");
}

/** Import a small catalogue at T0 (holding `known`), then add `fresh` Scenes and sync. */
async function importThenSync(host: Host, fresh: (at: number) => StashScene[], known: StashScene[] = []) {
  const db = fakeWith(3);
  db.scenes.push(...known);
  const clock = { t: T0 };
  await runCatalogue(host, db, clock);
  const at = clock.t + 10 * MIN;
  db.scenes.push(...fresh(at));
  clock.t = at + MIN;
  return { db, steps: await runCatalogue(host, db, clock) };
}

/** A Viewer saves a Scene filter as StashFlow does. */
async function saveFilter(host: Host, viewer: string, name: string, objectFilter: Record<string, unknown>, findFilter: Record<string, unknown> = { sort: "date", direction: "DESC" }) {
  const r = await answer(host, {
    operationName: "SaveSceneSavedFilter",
    query: "mutation SaveSceneSavedFilter($input: SaveFilterInput!) { saveFilter(input: $input) { id } }",
    variables: { input: { mode: "SCENES", name, find_filter: findFilter, object_filter: objectFilter, ui_options: {} } },
  }, { viewer });
  assert.equal(r.errors, undefined, JSON.stringify(r.errors));
}

/** A Tag the old catalogue has, so StashDB knows its name. */
const anal = tag("t-anal", "Anal");
const knownScene = { ...FakeStashDB.scene(90, T0 - 90 * MIN), tags: [anal] };

describe("StashFlow's saved filters", () => {
  it("are the built-ins and the Viewer's own", async () => {
    const host = libraryHost();
    await saveFilter(host, "1", "Anal", { tags: { value: [anal.id], modifier: "INCLUDES" } });
    const r = await answer(host, { operationName: "FindSceneSavedFilters", query: "query FindSceneSavedFilters { findSavedFilters(mode: SCENES) { id name } }" }, { viewer: "1" });
    const listed = (r.data as { findSavedFilters: { id: string; name: string }[] }).findSavedFilters;
    assert.deepEqual(listed.map((p) => p.name), ["Available to play", "Everything", "Trending on StashDB", "Anal"]);
  });
});

describe("the catalogue sync queues new Scenes a Viewer's saved filter lists", () => {
  it("queues a new Scene released lately that a saved filter lists, not one nothing lists", async () => {
    const host = libraryHost();
    // "Available to play" is left out: a new Scene is not Available yet.
    await saveFilter(host, "1", "Anal", { tags: { value: [anal.id], modifier: "INCLUDES" }, organized: { value: "true", modifier: "EQUALS" } });
    await importThenSync(host, (at) => [
      newScene("a-anal", at, { tags: [anal] }),
      newScene("b-other", at, { performers: [performer("p-x", "Someone")] }),
      newScene("c-old-anal", at, { release_date: "2025-01-01", tags: [anal] }),
    ], [knownScene]);
    assert.deepEqual((await readQueue(host.kv)).ids, ["a-anal"]);
  });

  it("skips a filter the query refuses, and still checks the others", async () => {
    const host = libraryHost();
    await saveFilter(host, "1", "By URL", { url: { value: "example", modifier: "INCLUDES" } });
    await saveFilter(host, "2", "Golden", {}, { q: "golden", sort: "date", direction: "DESC" });
    await importThenSync(host, (at) => [
      newScene("a-golden", at, { title: "Golden Hour" }),
      newScene("b-silver", at, { title: "Silver Lining" }),
    ]);
    assert.deepEqual((await readQueue(host.kv)).ids, ["a-golden"]);
  });

  it("takes a filter that narrows nothing (only Available, or only an order) as no choice", async () => {
    const host = libraryHost();
    await saveFilter(host, "1", "Available", { organized: { value: "true", modifier: "EQUALS" } });
    await saveFilter(host, "1", "Newest", {});
    await importThenSync(host, (at) => [newScene("a-any", at)]);
    assert.deepEqual((await readQueue(host.kv)).ids, []);
  });

  it("queues favourites' Scenes first, then the filters', in the same queue", async () => {
    const host = libraryHost();
    await new ViewerState(host.kv, "2").setFavourite("performer", "p-nomi", true);
    await saveFilter(host, "1", "Anal", { tags: { value: [anal.id], modifier: "INCLUDES" } });
    await importThenSync(host, (at) => [
      newScene("a-anal", at, { tags: [anal] }),
      newScene("b-nomi", at + 1, { performers: [performer("p-nomi", "Nomi Carter")] }),
    ], [knownScene]);
    assert.deepEqual((await readQueue(host.kv)).ids, ["b-nomi", "a-anal"]);
  });

  it(`checks at most ${PREWARM_FILTERS_PER_PAGE} filters a page, going on from there at the next`, async () => {
    const host = libraryHost();
    const count = PREWARM_FILTERS_PER_PAGE + 2;
    for (let i = 0; i < count; i++) await saveFilter(host, "1", `Word ${i}`, {}, { q: `w${i}x` });
    const db = fakeWith(3);
    const clock = { t: T0 };
    await runCatalogue(host, db, clock);
    const sync = async (prefix: string) => {
      const at = (clock.t += 10 * MIN);
      db.scenes.push(...Array.from({ length: count }, (_, i) => newScene(`${prefix}${String(i).padStart(2, "0")}`, at + i, { title: `Title w${i}x` })));
      clock.t = at + MIN;
      await runCatalogue(host, db, clock);
    };
    await sync("a");
    const first = (await readQueue(host.kv)).ids;
    assert.equal(first.length, PREWARM_FILTERS_PER_PAGE, "one page, so one filter's worth each");
    await sync("b");
    const second = (await readQueue(host.kv)).ids.filter((id) => id.startsWith("b"));
    assert.ok(second.includes(`b${String(count - 1).padStart(2, "0")}`), "the filters left out the first time are checked next");
  });
  it("keeps its place when the time budget stops a page early, with few filters", async () => {
    const host = libraryHost();
    const count = 3;
    for (let i = 0; i < count; i++) await saveFilter(host, "1", `Word ${i}`, {}, { q: `w${i}x` });
    const db = fakeWith(3);
    // Each look at the clock finds the budget spent: one filter a page.
    let t = 0;
    const check = savedFilterCheck(host, db, { performerIds: true, clock: () => (t += PREWARM_FILTERS_BUDGET_MS) });
    const candidates = Array.from({ length: count }, (_, i) => {
      const scene = newScene(`s${i}`, T0);
      return { scene, isNew: true, item: { id: `s${i}`, level: "scene", title: `Title w${i}x`, fields: { stashId: `s${i}` } } };
    });
    const pages: string[][] = [];
    for (let page = 0; page < count + 1; page++) pages.push([...(await check(candidates))]);
    assert.deepEqual(pages, [["s0"], ["s1"], ["s2"], ["s0"]], "each page goes on from the last, and starts over after a full pass");
  });
});

describe("Scenes a saved filter queues share the prewarm limits with favourites'", () => {
  it(`take only the per-sync room (${PREWARM_PER_SYNC}) the favourites' Scenes leave`, async () => {
    const host = libraryHost();
    await new ViewerState(host.kv, "2").setFavourite("performer", "p-nomi", true);
    await saveFilter(host, "1", "Anal", { tags: { value: [anal.id], modifier: "INCLUDES" } });
    const favs = Array.from({ length: PREWARM_PER_SYNC - 1 }, (_, i) => `f${String(i).padStart(2, "0")}`);
    await importThenSync(host, (at) => [
      ...favs.map((id, i) => newScene(id, at + i, { performers: [performer("p-nomi", "Nomi Carter")] })),
      newScene("x-anal-1", at + 100, { tags: [anal] }),
      newScene("x-anal-2", at + 101, { tags: [anal] }),
    ], [knownScene]);
    const ids = (await readQueue(host.kv)).ids;
    assert.equal(ids.length, PREWARM_PER_SYNC);
    assert.deepEqual(ids.filter((id) => id.startsWith("f")).sort(), favs, "every favourite's Scene is queued");
    assert.equal(ids.filter((id) => id.startsWith("x-anal")).length, 1, "one filter Scene in the room left");
  });

  it("count toward the prewarm job's daily limit", async () => {
    const host = libraryHost();
    await saveFilter(host, "1", "Anal", { tags: { value: [anal.id], modifier: "INCLUDES" } });
    await importThenSync(host, (at) => [newScene("a-anal", at, { tags: [anal] }), newScene("b-anal", at + 1, { tags: [anal] })], [knownScene]);
    assert.deepEqual((await readQueue(host.kv)).ids.sort(), ["a-anal", "b-anal"]);
    const now = T0 + 60 * MIN;
    await host.kv.put(STATE_KEY, JSON.stringify({ ...(await readPrewarmState(host.kv)), today: { day: utcDay(now), started: PREWARM_PER_DAY - 1 } }));
    let t = now;
    for (let i = 0; i < 100; i++) {
      const step = await prewarmStep(host, now, () => (t += 4000));
      if (step.done) break;
    }
    const state = await readPrewarmState(host.kv);
    assert.equal(state.today?.started, PREWARM_PER_DAY, "one more Scene started today");
    assert.equal(waiting(await readQueue(host.kv), state).length, 1, "the other waits for tomorrow");
    assert.equal(await preparedAheadWanted(host, now), null, "the schedule stays quiet until tomorrow");
  });
});
