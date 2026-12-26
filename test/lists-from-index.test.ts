// Scene lists answered from the Scene index (docs/scene-index/spec.md, "A list"; ticket #229): every
// Scene of StashDB is in the index, few are held in Ether, and a list shows them all, fetched as its
// pages are asked. Driven as an app does: StashFlow's and Kodi's requests through `handle`, StashDB
// answering over the host's HTTP, Ether's browse over what is held.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { markedHeld } from "../src/catalogue/index-held.ts";
import { INDEX_STATE_KEY } from "../src/catalogue/index-state.ts";
import { indexStashDbScenes } from "../src/catalogue/index-writes.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { noteLate } from "../src/catalogue/late-scenes.ts";
import { upsertScenes } from "../src/catalogue/scene-writes.ts";
import type { HostFetchRequest, KindItemInput } from "../src/host.ts";
import { sceneIndex } from "../src/index/scene-index.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";
import { withLocalFile } from "../src/local/scenes.ts";
import { LocalFileStore } from "../src/local/store.ts";
import { handle } from "../src/plugin.ts";
import { dayOf, lookedUpOn } from "../src/scope/seen.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { THEPORNDB_ENABLED_SETTING, THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { runBackgroundWork, STASH_GRAPHQL, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";

const T0 = Date.parse("2026-12-26T10:00:00Z");
const DAY = 86_400_000;
const uuid = (n: number) => `5b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HARBOUR = uuid(9001);
const WOMAN = uuid(9002);

/** Scene `n` of Harbour, `n` weeks before T0. */
const scene = (n: number, over: Partial<StashScene> = {}): StashScene => ({
  ...FakeStashDB.scene(n, T0 - n * 7 * DAY),
  id: uuid(n),
  title: `Harbour ${String(n).padStart(3, "0")}`,
  release_date: new Date(T0 - n * 7 * DAY).toISOString().slice(0, 10),
  duration: 600 + n,
  studio: { id: HARBOUR, name: "Harbour Pictures", parent: null },
  ...over,
});
const harbour = (n: number, over: (i: number) => Partial<StashScene> = () => ({})) => Array.from({ length: n }, (_, i) => scene(i + 1, over(i + 1)));
const woman = (n: number, age: number) => [{ as: null, performer: { id: uuid(9100 + n), name: `Woman ${n}`, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [], birth_date: `${2026 - age}-01-01` } }] as unknown as StashScene["performers"];

interface World {
  settings?: Record<string, unknown>;
  held?: StashScene[];
  /** Whether the walk has finished. */
  filled?: boolean;
}

/** An install whose index holds all of `scenes`, StashDB's, and whose Ether holds a few. */
async function install(scenes: StashScene[], { settings = {}, held = [], filled = true }: World = {}) {
  const db = new FakeStashDB();
  db.scenes = scenes;
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(API_KEY_SECRET, "key");
  const set: Record<string, unknown> = { hintProviders: false, recentDays: 0, ...settings };
  (h as unknown as { settings: unknown }).settings = { get: () => set };
  const wire = stashdbFetch(db);
  const world = {
    w: { h },
    db,
    set,
    /** Requests for Scenes by id, and every other but a list's details. */
    byId: [] as string[][],
    others: [] as string[],
    /** StashDB fails, or takes this long to answer. */
    down: false,
    slowMs: 0,
    rule: undefined as ((item: KindItemInput) => boolean) | undefined,
    held: () => h.storedItems(KIND).map((i) => i.id),
    put: (...more: StashScene[]) => {
      db.scenes.push(...more);
      return sceneIndex(h).put("stashdb", more);
    },
  };
  (h as unknown as { http: unknown }).http = httpOf(async (request: HostFetchRequest) => {
    const { query, variables } = JSON.parse(request.body ?? "{}") as { query: string; variables: Record<string, string> };
    if (query.startsWith("query ScenesById(")) world.byId.push(Object.values(variables));
    else if (/searchScenes|queryScenes/.test(query)) world.others.push(query);
    if (world.down) throw new Error("connection refused");
    if (world.slowMs > 0) {
      mock.timers.setTime(Date.now() + Math.min(world.slowMs, request.timeoutMs ?? Infinity));
      if (world.slowMs > (request.timeoutMs ?? Infinity)) throw new Error("timed out");
    }
    return wire(request);
  });
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => {
    const ether = etherBrowse(h.storedItems(KIND));
    if (world.rule) ether.rule = world.rule;
    return ether.browse(kind, q);
  };
  await sceneIndex(h).put("stashdb", scenes);
  if (held.length > 0) await upsertScenes(h, held.map((s) => sceneToItem(s, false, { keep: [], drop: [], list: [] })));
  if (filled) await h.kv.put(INDEX_STATE_KEY, JSON.stringify({ v: 1, held: "in", stashdb: { since: new Date(T0).toISOString(), cursor: null, tail: [], walked: scenes.length, total: scenes.length, caughtUp: true } }));
  return world;
}
type Install = Awaited<ReturnType<typeof install>>;

const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id title } } }";
type Found = { count: number; scenes: { id: string; title: string }[] };
const NEWEST = { sort: "date", direction: "DESC" };
const find = async (t: Install, filter: Record<string, unknown>, sceneFilter: Record<string, unknown> = {}) =>
  (await stashGraphQL(t.w, "FindScenes", SCENES, { filter: { per_page: 40, ...filter }, scene_filter: sceneFilter })).findScenes as Found;
const studio = (t: Install, page: number, filter: Record<string, unknown> = {}) => find(t, { page, ...NEWEST, ...filter }, { studios: { value: [HARBOUR], modifier: "INCLUDES", depth: 0 } });
const all = (t: Install, page: number) => find(t, { page, ...NEWEST });
/** One request as sent, errors and all. */
const ask = async (t: Install, body: Record<string, unknown>) => {
  const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12" }, body: JSON.stringify(body) }, t.w.h);
  return (typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { data?: Record<string, any>; errors?: { message: string; extensions?: { code?: string } }[] };
};
const numbers = (found: Found) => found.scenes.map((s) => Number(s.id.slice(-12)));
const upTo = (n: number, from = 1) => Array.from({ length: n - from + 1 }, (_, i) => from + i);
/** The list scrolled as StashFlow does: to its first page that is not full. */
async function scroll(t: Install, pageOf: (page: number) => Promise<Found>, between: (page: number) => Promise<void> | void = () => {}) {
  const shown: number[] = [];
  const counts = new Set<number>();
  for (let page = 1; page < 100; page++) {
    const found = await pageOf(page);
    shown.push(...numbers(found));
    counts.add(found.count);
    if (found.scenes.length < 40) return { shown, counts: [...counts] };
    await between(page);
    mock.timers.setTime(Date.now() + 2_000);
  }
  throw new Error("the list never ends");
}

describe("a page of the Scene index's Scenes", () => {
  it("fetches those not held in one request, keeps them and shows them", withClock(T0, async () => {
    const scenes = harbour(100);
    const t = await install(scenes, { held: scenes.slice(0, 5) });
    const found = await studio(t, 1);
    assert.deepEqual(numbers(found), upTo(40));
    assert.equal(found.count, 100, "every Scene, held or not");
    assert.deepEqual(t.byId.map((ids) => ids.length), [35], "one request, for those not held");
    assert.deepEqual(t.others, [], "no list or search asked of StashDB");
    assert.ok(t.held().includes(uuid(40)), "kept");
    assert.equal(await lookedUpOn(t.w.h, uuid(40)), dayOf(T0), "as looked up today");

    restartInstanceForTest(t.w.h);
    assert.deepEqual(numbers(await studio(t, 1)), upTo(40), "asked again");
    assert.equal(t.byId.length, 1, "from what is held");
  }));

  it("is as before until StashDB's walk has finished", withClock(T0, async () => {
    const scenes = harbour(50);
    const t = await install(scenes, { settings: { stashdbScope: "recent" }, held: scenes.slice(0, 5), filled: false });
    assert.equal((await studio(t, 1)).count, 50);
    assert.ok(t.others.length > 0, "StashDB asked for the Studio's Scenes");
  }));

  it("is as before while ThePornDB is on, whose Scenes the index has not", withClock(T0, async () => {
    const t = await install(harbour(60), { held: harbour(3) });
    t.w.h.secrets.set(THEPORNDB_KEY_SECRET, "token");
    assert.equal((await all(t, 1)).count, 3);
    t.set[THEPORNDB_ENABLED_SETTING] = false;
    assert.equal((await all(t, 1)).count, 60, "its card turned off");
  }));

  it("passes over what a Rule hides and what StashDB no longer has, and is full to the list's end", withClock(T0, async () => {
    const scenes = harbour(100, (n) => (n % 3 === 0 ? { title: "Hidden" } : {}));
    const t = await install(scenes);
    t.rule = (i) => i.title !== "Hidden";
    t.db.scenes = scenes.filter((_, i) => i % 10 !== 1);
    const { shown } = await scroll(t, (page) => studio(t, page));
    assert.deepEqual(shown, upTo(100).filter((n) => n % 3 !== 0 && n % 10 !== 2), "each once, in order");
    const asked = t.byId.flat();
    // Those StashDB no longer has are not kept, so nothing says they were asked for.
    const twice = asked.filter((id, i) => asked.indexOf(id) !== i && t.db.scenes.some((s) => s.id === id));
    assert.deepEqual(twice, [], "a hidden Scene is not fetched again");
    assert.deepEqual(numbers(await studio(t, 2)), shown.slice(40, 80), "a page asked again is the same");
  }));

  it("keeps its count and its Scenes through a scroll, whatever comes meanwhile", withClock(T0, async () => {
    const t = await install(harbour(130));
    let n = 500;
    const { shown, counts } = await scroll(t, (page) => studio(t, page), async () => {
      await t.put(scene(++n, { release_date: "2026-12-25" }));
      await sceneIndex(t.w.h).remove([uuid(100 + (n % 10))]);
    });
    assert.deepEqual(shown, upTo(130));
    assert.deepEqual(counts, [130]);
    assert.equal(numbers(await studio(t, 1))[0], 501, "opened again, it has what came");
  }));

  it("goes on in the scroll it began when page 1 is asked again meanwhile", withClock(T0, async () => {
    const t = await install(harbour(130));
    await studio(t, 1);
    await studio(t, 2);
    await t.put(scene(500, { release_date: "2026-12-25" }));
    await studio(t, 1);
    assert.deepEqual(numbers(await studio(t, 3)), upTo(120, 81));
    assert.equal(numbers(await studio(t, 2))[0], 40, "the new scroll's second page");
  }));
});

/** Counts an install's calls to Ether from here on, by service and name. */
function countCalls(t: Install): Record<string, number> {
  const calls: Record<string, number> = {};
  for (const service of ["kv", "kinds", "http"] as const) {
    const o = t.w.h[service] as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const name of Object.keys(o)) {
      const f = o[name];
      if (typeof f !== "function") continue;
      o[name] = (...a) => {
        calls[`${service}.${name}`] = (calls[`${service}.${name}`] ?? 0) + 1;
        return f.apply(o, a);
      };
    }
  }
  return calls;
}

describe("what a page costs, as Ether runs its calls one after another", () => {
  it("is a few calls, though none of its 40 Scenes is held", withClock(T0, async () => {
    const t = await install(harbour(300));
    await studio(t, 1);
    const calls = countCalls(t);
    assert.equal((await studio(t, 2)).scenes.length, 40);
    const { "kv.get": reads = 0, "kv.put": writes = 0, ...rest } = calls;
    assert.deepEqual(rest, { "kinds.browse": 2, "http.fetch": 1, "kinds.upsert": 1 });
    assert.ok(reads <= 16 && writes <= 5, `${reads} reads and ${writes} writes of the plugin's storage`);
  }));

  it("does not show in what is kept: a Scene Available or with a Local file though not held is written so", withClock(T0, async () => {
    const t = await install(harbour(60));
    await new LocalFileStore(t.w.h.kv).put({ root: "/v", path: "a.mp4", size: 1, state: "identified", sceneId: uuid(3), seenAt: T0 });
    await indexStashDbScenes(t.w.h, [scene(3)]);
    // One Ether did not take in time, whose file the index was not told of.
    await new LocalFileStore(t.w.h.kv).put({ root: "/v", path: "b.mp4", size: 1, state: "identified", sceneId: uuid(4), seenAt: T0 });
    await noteLate(t.w.h.kv, { written: [], late: [{ id: uuid(4) }], untried: [] }, T0);
    await studio(t, 1);
    const files = t.w.h.storedItems(KIND).filter((i) => i.fields?.localFile === "yes").map((i) => i.id);
    assert.deepEqual(files.sort(), [uuid(3), uuid(4)]);
  }));

  it("shows a Scene the index wrongly has as held, and puts that right", withClock(T0, async () => {
    const t = await install(harbour(60), { held: harbour(5) });
    await t.w.h.kinds!.delete(KIND, [uuid(2)]);
    assert.ok((await studio(t, 1)).scenes.some((s) => s.id === uuid(2)));
    assert.ok(t.held().includes(uuid(2)));
    assert.deepEqual([...(await markedHeld(t.w.h, [uuid(2), uuid(50)]))], [uuid(2)]);
  }));
});

describe("What to import on a list from the index", () => {
  it("applies as the list is asked, but for a Scene touched or with a Local file", withClock(T0, async () => {
    const scenes = harbour(30);
    const t = await install(scenes, { held: scenes });
    await sceneIndex(t.w.h).put("held", [{ scene: scenes[2]!, fields: withLocalFile(sceneToItem(scenes[2]!, true, { keep: [], drop: [], list: [] })).fields! }]);
    assert.equal((await studio(t, 1)).count, 30);
    await ask(t, { operationName: "SceneAddPlay", query: "mutation SceneAddPlay($id: ID!) { sceneAddPlay(id: $id) { count } }", variables: { id: uuid(5) } });
    // Each is 10 minutes and some seconds long.
    t.set.minMinutes = 11;
    const longer = await studio(t, 1);
    assert.deepEqual(numbers(longer), [3, 5]);
    assert.equal(longer.count, 2);
  }));

  it("leaves out Scenes dated after today unless the Owner lists them", withClock(T0, async () => {
    const t = await install([scene(1), scene(2, { release_date: "2026-12-26" }), scene(3, { release_date: "2027-01-05" })]);
    assert.deepEqual(numbers(await studio(t, 1)), [2, 1]);
    t.set.showUpcoming = true;
    assert.deepEqual(numbers(await studio(t, 1)), [3, 2, 1]);
  }));
});

describe("a list from the index while StashDB does not answer", () => {
  it("shows the held Scenes when it is down, and the others first on the next page once it is back", withClock(T0, async () => {
    const scenes = harbour(200);
    const t = await install(scenes, { held: scenes.filter((_, i) => i % 2 === 1) });
    t.down = true;
    const first = await all(t, 1);
    assert.deepEqual(numbers(first), upTo(80).filter((n) => n % 2 === 0), "a full page of held ones");
    assert.equal(first.count, 200);
    t.down = false;
    assert.deepEqual(numbers(await all(t, 2)), upTo(80).filter((n) => n % 2 === 1), "those owed");
    assert.deepEqual(numbers(await all(t, 3)), upTo(120, 81), "and on from there");
  }));

  it("answers in time when it is slow", withClock(T0, async () => {
    const scenes = harbour(60);
    const t = await install(scenes, { held: scenes.slice(10, 20) });
    t.slowMs = 60_000;
    const found = await all(t, 1);
    assert.deepEqual(numbers(found), upTo(20, 11));
    assert.ok(Date.now() - T0 <= 13_000, `answered after ${Date.now() - T0} ms`);
  }));

  it("shows the held Scenes when nothing is left of the time", withClock(T0, async () => {
    const scenes = harbour(60);
    const t = await install(scenes, { held: scenes.slice(10, 20) });
    const due = new Date(T0 - 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const body = JSON.stringify({ operationName: "FindScenes", query: SCENES, variables: { filter: { page: 1, per_page: 40, ...NEWEST }, scene_filter: {} } });
    const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12", "X-Ether-Deadline": due }, body }, t.w.h);
    const { data } = (typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { data: { findScenes: Found } };
    assert.deepEqual(numbers(data.findScenes), upTo(20, 11));
    assert.deepEqual(t.byId, [], "nothing asked of StashDB");
  }));

  it("does not end StashFlow's scroll: a later page is not found yet, then goes on", withClock(T0, async () => {
    const t = await install(harbour(100));
    await all(t, 1);
    t.down = true;
    const body = { operationName: "FindScenes", query: SCENES, variables: { filter: { page: 2, per_page: 40, ...NEWEST }, scene_filter: {} } };
    assert.equal((await ask(t, body)).errors?.[0]?.extensions?.code, "PAGE_NOT_FOUND_YET");
    t.down = false;
    assert.deepEqual(numbers(await all(t, 2)), upTo(80, 41));
  }));
});

describe("the page after", () => {
  it("is fetched ahead by Background work, once a page past the first was asked", withClock(T0, async () => {
    const t = await install(harbour(300));
    await studio(t, 1);
    await runBackgroundWork(t.w, 5);
    assert.equal(t.byId.length, 1, "nothing ahead of page 1");
    await studio(t, 2);
    mock.timers.setTime(Date.now() + 60_000);
    await runBackgroundWork(t.w, 10);
    assert.ok(t.held().includes(uuid(120)), "page 3 kept");
    assert.ok(!t.held().includes(uuid(121)), "and no more");
    const before = t.byId.length;
    assert.deepEqual(numbers(await studio(t, 3)), upTo(120, 81));
    assert.equal(t.byId.length, before, "page 3 asks StashDB nothing");
  }));
});

describe("every kind of list from the index", () => {
  it("sorts and filters over Scenes not held", withClock(T0, async () => {
    const t = await install(harbour(60, (n) => (n === 7 ? { duration: null } : { performers: n % 2 ? woman(n, 20 + (n % 30)) : [] })));
    assert.deepEqual(numbers(await find(t, { sort: "date", direction: "ASC", per_page: 3 })), [60, 59, 58]);
    assert.deepEqual(numbers(await find(t, { sort: "title", direction: "ASC", per_page: 3 })), [1, 2, 3]);
    assert.deepEqual(numbers(await find(t, { sort: "duration", direction: "DESC", per_page: 3 })), [60, 59, 58]);
    assert.deepEqual(numbers(await find(t, { sort: "duration", direction: "ASC", per_page: 60 })), [...upTo(60).filter((n) => n !== 7), 7], "of unknown length last");
    const ages = numbers(await find(t, { sort: "performer_age", direction: "ASC", per_page: 60 }));
    assert.deepEqual(ages.slice(0, 2).sort((a, b) => a - b), [1, 31], "aged 21");
    assert.equal(ages.slice(29).every((n) => n % 2 === 0 || n === 7), true, "of unknown age last");
    assert.deepEqual(numbers(await find(t, NEWEST, { duration: { value: 610, modifier: "LESS_THAN" } })), [1, 2, 3, 4, 5, 6, 8, 9]);
  }));

  it("lists a network's Studios' Scenes and a Performer's, none held", withClock(T0, async () => {
    const NETWORK = uuid(9003);
    const child = { id: uuid(9004), name: "Harbour Nights", parent: { id: NETWORK, name: "Harbour Group" } };
    const t = await install(harbour(20, (n) => ({ ...(n > 10 ? { studio: child as StashScene["studio"] } : {}), ...(n % 5 === 0 ? { performers: woman(1, 30) } : {}) })));
    t.db.studio = async (id) => (id === NETWORK ? ({ id, name: "Harbour Group" } as never) : null);
    t.db.names = async (_kind, ids) => ids.map(() => "Harbour Group");
    assert.deepEqual(numbers(await find(t, NEWEST, { studios: { value: [NETWORK], modifier: "INCLUDES", depth: 0 } })), upTo(20, 11));
    assert.deepEqual(numbers(await find(t, NEWEST, { performers: { value: [uuid(9101)], modifier: "INCLUDES" } })), [5, 10, 15, 20]);
  }));

  it("in random order shows each Scene once, page by page", withClock(T0, async () => {
    const t = await install(harbour(130));
    const { shown } = await scroll(t, (page) => find(t, { page, sort: "random_42", direction: "ASC" }));
    assert.deepEqual([...shown].sort((a, b) => a - b), upTo(130));
    assert.notDeepEqual(shown, upTo(130));
  }));

  it("sorted by the Viewer's rating shows the rated ones first, then the rest", withClock(T0, async () => {
    const t = await install(harbour(60));
    await studio(t, 1);
    for (const [n, rating100] of [[9, 60], [20, 100]] as const) await ask(t, { operationName: "UpdateSceneRating", query: "mutation UpdateSceneRating($id: ID!, $rating: Int) { sceneUpdate(input: {id: $id, rating100: $rating}) { id } }", variables: { id: uuid(n), rating: rating100 } });
    const { shown, counts } = await scroll(t, (page) => find(t, { page, sort: "rating", direction: "DESC" }));
    assert.deepEqual(shown, [20, 9, ...upTo(60).filter((n) => n !== 9 && n !== 20)]);
    assert.deepEqual(counts, [60]);
  }));

  it("puts the Scene whose title is typed first, though not held, and finds words over all", withClock(T0, async () => {
    const scenes = [...harbour(50), scene(60, { title: "Lighthouse Keepers of the Harbour" }), scene(61, { title: "Keepers" })];
    const t = await install(scenes);
    assert.equal((await find(t, { q: "Lighthouse Keepers of the Harbour" })).scenes[0]?.title, "Lighthouse Keepers of the Harbour");
    assert.deepEqual(numbers(await find(t, { q: "keepers", ...NEWEST })), [60, 61]);
    assert.deepEqual(t.others.filter((q) => q.includes("searchScenes(")), [], "no search of StashDB");
  }));

  it("answers Kodi's add-on", withClock(T0, async () => {
    const t = await install(harbour(60));
    const kodi = async (page: number) =>
      (await ask(t, { query: "query findScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id title } } }", variables: { filter: { page, per_page: 40, ...NEWEST }, scene_filter: {} } })).data!.findScenes as Found;
    assert.deepEqual(numbers(await kodi(1)), upTo(40));
    t.down = true;
    const short = await kodi(2);
    assert.deepEqual([numbers(short), short.count], [[], 60], "a page StashDB does not answer is short, not an error");
    t.down = false;
    assert.deepEqual(numbers(await kodi(2)), upTo(60, 41));
  }));

  it("leaves Available to Ether", withClock(T0, async () => {
    const scenes = harbour(60);
    const t = await install(scenes);
    await t.w.h.kinds!.upsert(KIND, [sceneToItem(scenes[3]!, true, { keep: [], drop: [], list: [] })]);
    assert.deepEqual(numbers(await find(t, NEWEST, { organized: true })), [4]);
  }));
});
