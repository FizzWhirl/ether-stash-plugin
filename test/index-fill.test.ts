// The Scene index filled and kept in step (#228; docs/scene-index/spec.md, "Filling it"): what is
// held in Ether, StashDB's walk, and the sync after it. Driven as Ether drives it, a step a call, over
// the StashDB fake, whose list moves under the walk as StashDB's does.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { readFilters } from "../src/catalogue/filters.ts";
import { markedHeld } from "../src/catalogue/index-held.ts";
import { INDEX_STATE_KEY, indexAnswersLists, readIndexState } from "../src/catalogue/index-state.ts";
import { indexStep, KEPT_FOR_OTHERS, sceneIndexTask } from "../src/catalogue/index-task.ts";
import { catalogueStep, catalogueWanted } from "../src/catalogue/job.ts";
import { keepStashDbScenes, withoutScopeDate } from "../src/catalogue/keep-stashdb.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { deleteScenes, upsertScenes } from "../src/catalogue/scene-writes.ts";
import { rewriteHeld, writeScene } from "../src/catalogue/write-scenes.ts";
import type { KindBrowseQuery } from "../src/host.ts";
import { sceneIndex } from "../src/index/scene-index.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";
import { localSceneItem } from "../src/local/scenes.ts";
import { LocalFileStore, type LocalFileRecord } from "../src/local/store.ts";
import { statusPage } from "../src/status/page.ts";
import { StashDBError, type StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { FakeStashDB, iso } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { QUEUE, UPKEEP } from "../src/work/chooser.ts";

const T0 = Date.parse("2026-12-26T10:00:00Z");
const DAY = 86_400_000;
const HOUR = 3_600_000;
const uuid = (n: number) => `5b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`;
const localId = `local-${"a".repeat(32)}`;

/** Scene `n`, released `n` days before T0. */
const scene = (n: number, more: Partial<StashScene> = {}): StashScene => ({
  ...FakeStashDB.scene(n, T0 - 4000 * DAY), id: uuid(n), release_date: new Date(T0 - n * DAY).toISOString().slice(0, 10), duration: 1800, ...more,
});
const many = (n: number) => Array.from({ length: n }, (_, i) => scene(i + 1));
const ids = (scenes: StashScene[]) => scenes.map((s) => s.id);
const credit = (id: string, gender: string, name = `Person ${id}`) =>
  ({ as: null, performer: { id, name, disambiguation: null, gender, deleted: false, merged_into_id: null, aliases: [], birth_date: "1990-01-01" } }) as unknown as StashScene["performers"][number];

/** An install with a StashDB of these Scenes, of which Ether takes pages of `pageMost` at most. */
function install(scenes: StashScene[], { settings = { stashdbScope: "recent", recentDays: 5 }, pageMost }: { settings?: Record<string, unknown>; pageMost?: number } = {}) {
  const db = new FakeStashDB();
  db.scenes = scenes;
  db.tooLargeOver = pageMost;
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => settings };
  let now = T0;
  const step = () => indexStep(h, (now += 1000), { stashdb: db });
  const ended = async <S extends { done?: boolean }>(once: () => Promise<S>, until = () => false): Promise<S> => {
    for (let i = 0; i < 500; i++) {
      const s = await once();
      if (s.done || until()) return s;
    }
    throw new Error("never ended");
  };
  return {
    db, h, step,
    /** The index's task until its run ends, or `until`. */
    fill: (until?: () => boolean) => ended(step, until),
    sync: () => ended(() => catalogueStep(h, { stashdb: db, now: () => iso((now += 1000)) })),
    list: async (query: KindBrowseQuery = {}) => (await (await sceneIndex(h).at()).page({ query: { sort: "released:desc", ...query }, offset: 0, limit: 5000 })).ids,
    rows: async () => (await sceneIndex(h).status()).rows,
    statusSays: async () => (await statusPage(h, now)).data.catalogue.find((r) => r.key === "index")?.value,
    now: () => now,
    later: (ms: number) => void (now += ms),
    /** StashDB closes this edit now. */
    edit: (stream: keyof FakeStashDB["editsBy"], id: string, details: unknown = null) => void db.editsBy[stream].unshift({ id: `e${now}`, closed: iso(now), target: { id }, merge_sources: [], details } as never),
    held: () => h.storedItems(KIND).map((i) => i.id).sort(),
  };
}

describe("StashDB's walk into the Scene index", () => {
  it("reads every Scene, newest first, and writes none to Ether", async () => {
    const t = install(many(420), { pageMost: 100 });
    await t.fill(() => t.db.askedByDate.some(([page]) => page === 2));
    const part = await t.list();
    assert.ok(part.length > 50 && part.length < 420);
    assert.deepEqual(part, ids(many(part.length)), "the newest first");
    assert.match((await t.statusSays())!, /^StashDB: \d+ of 420 Scenes, \d+ to go$/);
    await t.fill();
    assert.deepEqual(await t.list(), ids(many(420)));
    assert.deepEqual(t.held(), []);
  });

  it("misses no Scene when others are deleted, dated anew or added under it", async () => {
    const t = install(many(700), { pageMost: 100 });
    await t.sync(); // the Catalogue's first import
    let n = 0;
    t.db.afterPage = () => {
      n++;
      const id = uuid(n * 3);
      if (n % 3 === 0) {
        t.db.scenes = t.db.scenes.filter((s) => s.id !== id);
        t.edit("scene-destroys", id);
      } else if (n % 3 === 1) t.db.scenes = t.db.scenes.map((s) => (s.id === id ? { ...s, release_date: "2001-01-01", updated: iso(t.now()) } : s));
      else t.db.scenes.push(scene(0, { id: uuid(10_000 + n), created: iso(t.now()), updated: iso(t.now()) }));
    };
    await t.fill();
    t.db.afterPage = undefined;
    assert.ok(n > 6, "the list moved");
    const read = new Set(await t.list());
    assert.deepEqual(ids(t.db.scenes.filter((s) => !read.has(s.id) && s.created < iso(T0))), [], "none skipped");
    assert.equal(await indexAnswersLists(t.h), false);
    await t.sync();
    assert.deepEqual((await t.list()).sort(), ids(t.db.scenes).sort(), "and what changed brought in");
    assert.equal(await indexAnswersLists(t.h), true);
  });

  it("begins again, once, when the list moved further than a page begins early", async () => {
    const t = install(many(600), { pageMost: 100 });
    await t.fill(() => t.db.askedByDate.some(([page]) => page === 3));
    t.db.scenes = t.db.scenes.slice(80);
    await t.fill();
    const read = new Set(await t.list());
    assert.deepEqual(ids(t.db.scenes.filter((s) => !read.has(s.id))), []);
    assert.equal((await readIndexState(t.h)).stashdb?.again, true);
  });

  it("resumes after a restart, an outage and a removed key, from where it was", async () => {
    const t = install(many(400), { pageMost: 100 });
    await t.fill(() => t.db.askedByDate.some(([page]) => page === 2));
    restartInstanceForTest(t.h);
    t.db.scenesByDate = async () => { throw new StashDBError("unreachable", "no answer"); };
    assert.equal((await t.fill()).failed, true);
    assert.match((await t.statusSays())!, /to go\. StashDB did not answer/);
    delete (t.db as { scenesByDate?: unknown }).scenesByDate;
    t.h.secrets.delete(API_KEY_SECRET);
    await t.fill();
    assert.notEqual(await sceneIndexTask.wanted(t.h, t.now()), QUEUE);
    t.h.secrets.set(API_KEY_SECRET, "key");
    assert.equal(await sceneIndexTask.wanted(t.h, t.now()), QUEUE);
    const asked = t.db.askedByDate.length;
    await t.fill();
    assert.ok(t.db.askedByDate.slice(asked).every(([page]) => page > 1), "not from the top");
    assert.equal((await t.list()).length, 400);
    assert.equal(await t.statusSays(), "All 400 StashDB Scenes, but for changes the next sync brings in");
  });

  it("stops at its share of the durable quota, and goes on when there is room", async () => {
    const t = install(many(10));
    const quota = t.h.durableQuotaBytes;
    t.h.durableQuotaBytes = KEPT_FOR_OTHERS;
    await t.fill();
    assert.deepEqual(await t.list(), []);
    assert.match((await t.statusSays())!, /no room for more/);
    assert.notEqual(await sceneIndexTask.wanted(t.h, t.now()), QUEUE);
    assert.equal(await indexAnswersLists(t.h), false);
    t.h.durableQuotaBytes = quota;
    assert.equal(await sceneIndexTask.wanted(t.h, t.now()), QUEUE);
    await t.fill();
    assert.equal((await t.list()).length, 10);
  });

  it("goes after everything that is due, and tidies the index once an hour when done", async () => {
    const t = install(many(3));
    await upsertScenes(t.h, [localSceneItem({ sceneId: localId, path: "/v/a.mp4", seenAt: T0 } as unknown as LocalFileRecord)]);
    assert.equal(await sceneIndexTask.wanted(t.h, T0), UPKEEP, "what is held first");
    await t.step();
    assert.equal(await sceneIndexTask.wanted(t.h, T0), QUEUE);
    await t.fill();
    await t.fill();
    assert.equal(await sceneIndexTask.wanted(t.h, t.now()), null);
    t.later(HOUR);
    assert.equal(await sceneIndexTask.wanted(t.h, t.now()), UPKEEP);
  });
});

describe("the sync keeps the Scene index in step", () => {
  it("is owed as soon as the walk ends, and then lists may be answered", async () => {
    const t = install(many(8));
    await t.sync();
    assert.notEqual(await catalogueWanted(t.h, t.now()), "sync");
    await t.fill();
    assert.equal(await catalogueWanted(t.h, t.now()), "sync");
    await t.sync();
    assert.notEqual(await catalogueWanted(t.h, t.now()), "sync");
    assert.equal(await indexAnswersLists(t.h), true);
    assert.equal(await t.statusSays(), "All 8 StashDB Scenes");
  });

  it("brings in a change, a new Scene, a rename and a deletion of Scenes the Scope leaves out", async () => {
    const t = install([...many(8), scene(50, { performers: [credit("p1", "FEMALE")] })]);
    await t.sync();
    await t.fill();
    await t.sync();
    t.later(HOUR);
    t.db.scenes = t.db.scenes.filter((s) => s.id !== uuid(8));
    t.db.scenes = t.db.scenes.map((s) => (s.id === uuid(7) ? { ...s, title: "Now this", updated: iso(t.now()) } : s.id === uuid(50) ? { ...s, performers: [credit("p1", "FEMALE", "New Name")] } : s));
    t.db.scenes.push(scene(60, { created: iso(t.now()), updated: iso(t.now()) }));
    t.edit("scene-destroys", uuid(8));
    t.edit("performer-renames", "p1", { name: "New Name" });
    await t.sync();
    const all = await t.list();
    assert.ok(!all.includes(uuid(8)), "deleted");
    assert.ok(all.includes(uuid(60)), "new");
    assert.deepEqual(await t.list({ query: "now this" }), [uuid(7)]);
    assert.deepEqual(await t.list({ facets: { performers: ["New Name"] } }), [uuid(50)]);
    assert.ok(!t.held().some((id) => id === uuid(50) || id === uuid(60)), "nothing outside the Scope is written to Ether");
  });

  it("brings in what changed since the walk began, though the Catalogue is synced past it, with no days to import", async () => {
    const t = install(many(8), { settings: { stashdbScope: "recent", recentDays: 0 } });
    await t.sync();
    await t.fill();
    t.later(HOUR);
    t.db.scenes = t.db.scenes.map((s) => (s.id === uuid(3) ? { ...s, title: "Changed early", updated: iso(t.now()) } : s));
    t.later(5 * DAY);
    const state = JSON.parse((await t.h.kv.get("catalogue/state")) as string);
    await t.h.kv.put("catalogue/state", JSON.stringify({ ...state, scenesSince: iso(t.now()), editsSince: iso(t.now()), lastFinished: iso(t.now()) }));
    assert.equal(await catalogueWanted(t.h, t.now()), "sync");
    await t.sync();
    assert.deepEqual(await t.list({ query: "changed early" }), [uuid(3)]);
    assert.deepEqual(t.held(), []);
  });
});

describe("the Scenes held in Ether, in the Scene index", () => {
  const local = () => localSceneItem({ sceneId: localId, path: "/v/Red Night.mp4", seenAt: T0, probe: { durationSec: 90 } } as unknown as LocalFileRecord);
  const ofThePornDB = (n: number): StashScene => scene(n, { id: `tpdb-${uuid(n)}` });
  const movie = { id: `tpdb-${uuid(1)}`, level: "scene", playable: true, title: "A movie", fields: { stashId: `tpdb-${uuid(1)}`, sceneType: "Movie" } };

  it("are put in once on an install whose index is empty, whatever they are", async () => {
    const t = install([]);
    t.h.secrets.delete(API_KEY_SECRET);
    await t.h.kinds!.upsert(KIND, [local(), movie]);
    assert.equal(await indexAnswersLists(t.h), false);
    await t.fill();
    assert.deepEqual((await t.list()).sort(), [localId, movie.id]);
    assert.deepEqual(await t.rows(), { stashdb: 0, theporndb: 0, held: 2 });
    assert.equal(await indexAnswersLists(t.h), true, "with no StashDB to walk");
  });

  it("come and go with their items, and StashDB's stay", async () => {
    const t = install([]);
    const filters = await readFilters(t.h);
    await upsertScenes(t.h, [local()]);
    await writeScene(t.h, ofThePornDB(1), { filters });
    await keepStashDbScenes(t.h, [scene(2)], withoutScopeDate(filters), T0);
    assert.deepEqual(await t.rows(), { stashdb: 1, theporndb: 0, held: 2 });
    await deleteScenes(t.h, [localId, ofThePornDB(1).id, uuid(2)]);
    assert.deepEqual(await t.list(), [uuid(2)]);
  });

  it("keep their marks through a change of Available, a removal and the walk", async () => {
    const mine = scene(2, { performers: [credit("a", "FEMALE"), credit("b", "MALE")] });
    const t = install([mine, scene(3)]);
    const marked = (key: string, value = "yes") => t.list({ facets: { [key]: [value] } });
    await writeScene(t.h, mine, { filters: await readFilters(t.h), local: new Set([mine.id]) });
    assert.deepEqual(await marked("localFile"), [mine.id]);
    await rewriteHeld(t.h, mine.id, { available: true, local: false });
    assert.deepEqual(await marked("localFile"), []);
    assert.deepEqual(await marked("availability"), [mine.id]);
    const featuringMen = await (await sceneIndex(t.h).at()).page({ query: { facets: { featured: ["Person b"] } }, listed: ["FEMALE"], offset: 0, limit: 9 });
    assert.equal(featuringMen.count, 0, "its looks still by gender, as its Scene gave them");
    await deleteScenes(t.h, [mine.id]);
    assert.deepEqual(await marked("availability"), []);
    await new LocalFileStore(t.h.kv).put({ root: "/v", path: "a.mp4", size: 1, state: "identified", sceneId: mine.id, seenAt: T0 });
    await t.fill();
    assert.deepEqual(await marked("localFile"), [mine.id], "the walk asks the plugin's stores");
    assert.deepEqual(await marked("availability"), [mine.id]);
    assert.deepEqual(await marked("availability", "no"), [uuid(3)]);
  });

  it("are told from the Scenes StashDB alone has, through the walk, a sync, a change of Available and a removal", async () => {
    const t = install(many(12));
    const marked = async () => [...(await markedHeld(t.h, [...ids(many(12)), localId]))].sort();
    await t.sync();
    // Held before the index was, one of them put in by a sync as StashDB has it.
    await upsertScenes(t.h, [local()]);
    const lost = scene(1);
    await sceneIndex(t.h).remove([localId, ...ids(many(12))]);
    await sceneIndex(t.h).put("stashdb", [lost]);
    assert.deepEqual(await marked(), []);
    await t.fill();
    assert.deepEqual(await marked(), t.held(), "the walk's rows say it too");
    assert.ok(t.held().length > 3 && t.held().length < 12);
    t.db.scenes = t.db.scenes.map((s) => (s.id === uuid(2) || s.id === uuid(11) ? { ...s, title: "Now this", updated: iso(t.now()) } : s));
    t.later(HOUR);
    await t.sync();
    await rewriteHeld(t.h, uuid(3), { available: true });
    await keepStashDbScenes(t.h, [scene(12)], withoutScopeDate(await readFilters(t.h)), T0);
    await deleteScenes(t.h, [uuid(1)]);
    assert.deepEqual(await marked(), t.held());
    assert.ok(!t.held().includes(uuid(1)) && t.held().includes(uuid(12)));
  });

  it("are put right by the task when the index missed their write", async () => {
    const t = install([]);
    await t.fill();
    await t.h.kinds!.upsert(KIND, [local()]);
    await t.h.kv.put("scene-index/missed", JSON.stringify([localId, `tpdb-${uuid(9)}`]));
    assert.equal(await sceneIndexTask.wanted(t.h, t.now()), UPKEEP);
    await t.fill();
    assert.deepEqual(await t.list(), [localId]);
    assert.ok(!(await t.h.kv.get("scene-index/missed")));
  });

  it("are put in again when the index is gone from Ether's storage", async () => {
    const t = install(many(4));
    await t.fill();
    await t.fill();
    await sceneIndex(t.h).remove(ids(many(4)));
    t.later(HOUR);
    await t.fill();
    assert.equal((await t.list()).length, 4);
    assert.equal((await readIndexState(t.h)).held, "in", INDEX_STATE_KEY);
  });
});
