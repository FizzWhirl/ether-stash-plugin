// Scene lists answered from the Scene index with ThePornDB's Scenes in it (docs/scene-index/spec.md,
// "A list"; ticket #230): with both keys, with either alone, and as one comes and goes. Driven as an
// app does: StashFlow's requests through `handle`, both sources answering over the host's HTTP, Ether's
// browse over what is held.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it, mock } from "node:test";

import { ENABLED_SETTING } from "../src/catalogue/integration.ts";
import { INDEX_STATE_KEY } from "../src/catalogue/index-state.ts";
import { indexHeld } from "../src/catalogue/index-writes.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { thePornDbId } from "../src/catalogue/scene-id.ts";
import type { HostFetchRequest, KindItemInput } from "../src/host.ts";
import { sceneIndex } from "../src/index/scene-index.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";
import { thePornDBIndexFilled } from "../src/testing/work.ts";
import { createThePornDB, type TpdbPerformer, type TpdbScene, type TpdbSite } from "../src/theporndb/client.ts";
import { writePair } from "../src/theporndb/performer-pair-store.ts";
import { learnSite } from "../src/theporndb/index-studios.ts";
import { indexThePornDBScenes } from "../src/theporndb/index-walk.ts";
import { THEPORNDB_ENABLED_SETTING, THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { sceneFromThePornDB } from "../src/theporndb/source.ts";

const T0 = Date.parse("2026-12-26T10:00:00Z");
const DAY = 86_400_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const uuid = (n: number) => `5b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`;
const n3 = (n: number) => String(n).padStart(3, "0");

const HARBOUR = uuid(9001);
/** StashDB's Scene `n`, released 2n days before T0. */
const ours = (n: number, over: Partial<StashScene> = {}): StashScene => ({
  ...FakeStashDB.scene(n, T0 - n * 2 * DAY), id: uuid(n), title: `Harbour ${n3(n)}`, release_date: dayOf(T0 - n * 2 * DAY), duration: 600 + n, tags: [],
  studio: { id: HARBOUR, name: "Harbour Pictures", parent: null }, ...over,
});

const site = (n: number, name: string, parent?: TpdbSite): TpdbSite => ({ uuid: tpdbUuid(n, 1), id: n, parent_id: parent?.id ?? null, network_id: parent?.id ?? null, name, url: `https://${name.toLowerCase().replace(/\W/g, "")}.com`, ...(parent ? { parent, network: parent } : {}) });
const performer = (n: number, name: string): TpdbPerformer => ({ id: tpdbUuid(n, 2), _id: n, name, disambiguation: null, aliases: [], extras: { gender: "Female", birthday: "1995-01-02" } });
const lantern = site(20, "Lantern Group");
const pier = site(21, "Pier Films", lantern);
const wren = performer(7, "Wren Alder");
/** ThePornDB's Scene `n`, released 2n + 1 days before T0: between two of StashDB's. */
const theirs = (n: number, over: Partial<TpdbScene> = {}): TpdbScene => ({
  ...tpdbScene(n, dayOf(T0 - (2 * n + 1) * DAY), T0 - 40 * DAY), title: `Pier ${n3(n)}`, site: pier, duration: 1200 + n,
  performers: [{ id: tpdbUuid(5000 + n, 3), _id: 5000 + n, name: wren.name, parent: wren }], ...over,
});
const many = <T>(count: number, make: (n: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i + 1));

interface World {
  stashdb?: StashScene[];
  theporndb?: TpdbScene[];
  /** Those of ThePornDB's the walk put in the index (all). */
  indexed?: TpdbScene[];
  /** Whether ThePornDB's walk has finished. */
  walked?: boolean;
  settings?: Record<string, unknown>;
}

/** An install with both keys, whose index both walks filled and whose Ether holds nothing. */
async function install({ stashdb = [], theporndb = [], indexed = theporndb, walked = true, settings = {} }: World) {
  const db = new FakeStashDB();
  db.scenes = stashdb;
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = theporndb;
  const sites = theporndb.flatMap((s) => [s.site, s.site?.parent, s.site?.network].filter((x) => !!x));
  tpdb.sites = [...new Map(sites.map((s) => [s.uuid, s])).values()];
  tpdb.performers = [...new Map(theporndb.flatMap((s) => s.performers.map((p) => p.parent!)).map((p) => [p.id, p])).values()];
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(API_KEY_SECRET, "key");
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  const set: Record<string, unknown> = { hintProviders: false, recentDays: 0, theporndbRecentDays: 0, creatorSites: "false", ...settings };
  (h as unknown as { settings: unknown }).settings = { get: () => set };
  const wire = stashdbFetch(db);
  const w = {
    h, db, tpdb, set,
    stashdbDown: false,
    /** How many requests went together, round by round. */
    rounds: [] as number[],
    item: (id: string): KindItemInput | undefined => h.storedItems(KIND).find((i) => i.id === id),
    held: () => h.storedItems(KIND).map((i) => i.id),
    /** What ThePornDB was asked for: how many Scenes by GraphQL, or a path. */
    asked: () => tpdb.received.map((r) => (r.url.endsWith("/graphql") ? `graphql ${[...String(r.body).matchAll(/findScene\(/g)].length}` : new URL(r.url).pathname)),
  };
  const send = async (request: HostFetchRequest) => {
    if (/theporndb\.net/.test(request.url)) return tpdb.fetch(request);
    if (w.stashdbDown) throw new Error("connection refused");
    return wire(request);
  };
  const http = httpOf(send);
  (h as unknown as { http: unknown }).http = {
    ...http,
    fetch: (r: HostFetchRequest) => (w.rounds.push(1), http.fetch(r)),
    fetchMany: (rs: HostFetchRequest[]) => (w.rounds.push(rs.length), http.fetchMany(rs)),
  };
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  // The directory of sites, as the walk's list of them leaves it.
  const directly = createThePornDB({ kv: new MemoryHost({ sources: {} }).kv, apiKey: FakeThePornDB.TOKEN, fetch: async (r) => tpdb.fetch(r), wait: () => {} });
  for (const s of tpdb.sites) {
    mock.timers.setTime(Date.now() + 60_000);
    await learnSite(h, directly, s.uuid, {}, Date.now());
  }
  mock.timers.setTime(T0);
  await sceneIndex(h).put("stashdb", stashdb);
  await indexThePornDBScenes(h, indexed.map(sceneFromThePornDB), T0);
  await h.kv.put(INDEX_STATE_KEY, JSON.stringify({ v: 1, held: "in", stashdb: { since: new Date(T0).toISOString(), cursor: null, tail: [], walked: stashdb.length, total: stashdb.length, caughtUp: true } }));
  if (walked) await thePornDBIndexFilled(h);
  tpdb.received.length = 0;
  return w;
}
type Install = Awaited<ReturnType<typeof install>>;

const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id title } } }";
type Found = { count: number; scenes: { id: string; title: string }[] };
const find = async (w: Install, filter: Record<string, unknown> = {}, sceneFilter: Record<string, unknown> = {}) =>
  (await stashGraphQL(w, "FindScenes", SCENES, { filter: { per_page: 40, sort: "date", direction: "DESC", ...filter }, scene_filter: sceneFilter })).findScenes as Found;
const titles = (found: Found) => found.scenes.map((s) => s.title);

/** The first `count` Scenes of each source, newest first. */
const newest = (count: number) => many(count, (n) => [`Pier ${n3(n)}`, n]).flatMap(([title, n]) => [`Harbour ${n3(n as number)}`, title as string]);
/** The list scrolled as StashFlow does: to its first page that is not full. */
async function scroll(w: Install, sceneFilter: Record<string, unknown> = {}, filter: Record<string, unknown> = {}) {
  const shown: string[] = [];
  const counts = new Set<number>();
  for (let page = 1; page < 50; page++) {
    const found = await find(w, { page, ...filter }, sceneFilter);
    shown.push(...titles(found));
    counts.add(found.count);
    if (found.scenes.length < 40) return { shown, counts: [...counts] };
    mock.timers.setTime(Date.now() + 5_000);
  }
  throw new Error("the list never ends");
}

describe("a ThePornDB Scene the index lists and Ether does not hold", () => {
  it("is kept from GraphQL as its REST API gives it, but for the site's own picture", withClock(T0, async () => {
    // Three real Scenes read both ways on 2026-12-26.
    const real = JSON.parse(readFileSync(new URL("./fixtures/theporndb-scenes-2026-12-26.json", import.meta.url), "utf8")) as { rest: TpdbScene[]; graphql: { id: string }[] };
    const w = await install({ theporndb: real.rest });
    for (const s of real.graphql) w.tpdb.graphqlSays.set(s.id, s);
    assert.equal((await find(w)).count, 3);
    assert.deepEqual(w.asked(), ["graphql 3"], "one request");
    for (const s of real.rest) {
      const rest = sceneToItem(sceneFromThePornDB(s), false, { keep: [], drop: [], list: [] });
      // GraphQL does not give that picture (`TpdbScene.image`).
      const art = (rest.art ?? []).filter((a) => a.role !== "backdrop");
      assert.deepEqual(w.item(thePornDbId(s.id)), { ...rest, art }, s.title);
    }
  }));

  it("is fetched beside StashDB's, one request to each", withClock(T0, async () => {
    const w = await install({ stashdb: many(60, ours), theporndb: many(60, theirs) });
    const found = await find(w);
    assert.equal(found.count, 120);
    assert.deepEqual(titles(found), newest(60).slice(0, 40), "both sources' by date, each once");
    assert.deepEqual(w.asked(), ["graphql 20"]);
    assert.equal(w.rounds[0], 2, "sent in one round");
    w.rounds.length = 0;
    assert.deepEqual(titles(await find(w)), newest(60).slice(0, 40));
    assert.deepEqual(w.rounds, [], "asked again: from what is held");
  }));

  it("carries the Tags known to be StashDB's as those", withClock(T0, async () => {
    const w = await install({ theporndb: [theirs(1, { tags: [{ id: 1, uuid: tpdbUuid(1, 4), name: "Outdoor" }] })] });
    await w.h.kv.put("theporndb/pair/tags", JSON.stringify({ at: T0 }));
    for (let b = 0; b < 16; b++) await w.h.kv.put(`theporndb/pair/tags/${b.toString(16)}`, JSON.stringify({ outdoor: [uuid(77), "Outdoors"] }));
    restartInstanceForTest(w.h);
    await find(w);
    assert.deepEqual(w.item(thePornDbId(tpdbUuid(1)))?.fields?.tags, ["Outdoors"]);
  }));
});

describe("lists over both sources", () => {
  const world = () => install({ stashdb: many(60, ours), theporndb: many(60, theirs) });

  it("are whole, in order and exactly counted through a scroll", withClock(T0, async () => {
    const w = await world();
    const { shown, counts } = await scroll(w);
    assert.deepEqual(shown, newest(60));
    assert.deepEqual(counts, [120]);
  }));

  for (const [source, key, card, left] of [
    ["ThePornDB", THEPORNDB_KEY_SECRET, THEPORNDB_ENABLED_SETTING, "Harbour"],
    ["StashDB", API_KEY_SECRET, ENABLED_SETTING, "Pier"],
  ] as const) {
    it(`have the other source's Scenes and those held while ${source}'s key is removed, and all again once it is back`, withClock(T0, async () => {
      const w = await world();
      await find(w);
      const value = w.h.secrets.get(key)!;
      w.h.secrets.delete(key);
      const { shown, counts } = await scroll(w);
      assert.deepEqual(shown, newest(60).filter((t, i) => i < 40 || t.startsWith(left)));
      assert.deepEqual(counts, [80], "20 of its own are held");
      w.h.secrets.set(key, value);
      assert.deepEqual((await scroll(w)).shown, newest(60));
    }));

    it(`go on where a Viewer scrolled to when ${source}'s key is removed`, withClock(T0, async () => {
      const w = await world();
      await find(w);
      w.h.secrets.delete(key);
      const rest = [...titles(await find(w, { page: 2 })), ...titles(await find(w, { page: 3 }))];
      assert.deepEqual(rest, newest(60).slice(40).filter((t) => t.startsWith(left)));
    }));

    it(`have the other source's alone with ${source}'s card off`, withClock(T0, async () => {
      const w = await world();
      w.set[card] = false;
      const { shown, counts } = await scroll(w);
      assert.deepEqual(shown, newest(60).filter((t) => t.startsWith(left)));
      assert.deepEqual(counts, [60]);
    }));
  }

  it("are Ether's until a StashDB key added later has its Scenes walked, then whole", withClock(T0, async () => {
    const w = await world();
    const walked = await w.h.kv.get(INDEX_STATE_KEY);
    await w.h.kv.put(INDEX_STATE_KEY, JSON.stringify({ v: 1, held: "in", stashdb: { since: new Date(T0).toISOString(), cursor: null, tail: [], walked: 40, total: 60, caughtUp: false } }));
    assert.ok((await find(w)).count < 120);
    await w.h.kv.put(INDEX_STATE_KEY, walked!);
    restartInstanceForTest(w.h);
    assert.deepEqual((await scroll(w)).shown, newest(60));
  }));

  it("show the one source's while the other is down, and the other's once it is back", withClock(T0, async () => {
    const w = await world();
    w.stashdbDown = true;
    assert.deepEqual(titles(await find(w)), many(40, (n) => `Pier ${n3(n)}`));
    w.stashdbDown = false;
    w.tpdb.down = "refused";
    const w2 = await find(w, { page: 2 });
    assert.ok(titles(w2).slice(0, 40).every((t) => t.startsWith("Harbour")), titles(w2).join());
  }));
});

describe("what the index lacks of a list, asked of ThePornDB", () => {
  const clips = site(30, "ClipHub");
  const wrensPage = site(31, "ClipHub: Wren Alder", clips);
  /** Scene `n` of Wren's own page, two days after Pier's `n`: the walk leaves it out. */
  const clip = (n: number): TpdbScene => theirs(1000 + n, { title: `Clip ${n3(n)}`, site: wrensPage, date: dayOf(T0 - (2 * n + 1) * DAY + DAY / 2) });
  const wrens = { performers: { value: [thePornDbId(wren.id)], modifier: "INCLUDES" } };
  const lookups = { creatorSites: "lookups" };
  const wrensWorld = (pier: number, clips: number, more: World = {}) => {
    const indexed = many(pier, theirs);
    return install({ theporndb: [...indexed, ...many(clips, clip)], indexed, settings: lookups, ...more });
  };
  /** ThePornDB asked for a list, not for Scenes by id. */
  const lists = (w: Install) => w.asked().filter((a) => !a.startsWith("graphql"));

  it("is left to Background work by a page the index fills, and there when the list is opened again", withClock(T0, async () => {
    const w = await wrensWorld(60, 3);
    assert.deepEqual(titles(await find(w, {}, wrens)), many(40, (n) => `Pier ${n3(n)}`));
    assert.deepEqual(lists(w), [], "nothing waited for");
    await runBackgroundWork(w);
    const again = await find(w, {}, wrens);
    assert.equal(again.count, 63);
    assert.deepEqual(titles(again).filter((t) => t.startsWith("Clip")), ["Clip 001", "Clip 002", "Clip 003"]);
    assert.ok(!w.held().includes(thePornDbId(tpdbUuid(55))), "a Scene the index lists is not kept for it");
  }));

  it("is waited for by a page the index does not fill", withClock(T0, async () => {
    const w = await wrensWorld(10, 3);
    const found = await find(w, {}, wrens);
    assert.equal(found.count, 13);
    assert.deepEqual(titles(found).filter((t) => t.startsWith("Clip")), ["Clip 001", "Clip 002", "Clip 003"]);
    w.tpdb.received.length = 0;
    assert.equal((await find(w, {}, wrens)).count, 13);
    assert.deepEqual(w.asked(), [], "asked for once a day");
  }));

  it("comes at the end of a list scrolled there, each Scene once", withClock(T0, async () => {
    const w = await wrensWorld(50, 45);
    const { shown } = await scroll(w, wrens);
    assert.deepEqual(shown.slice(0, 50), many(50, (n) => `Pier ${n3(n)}`), "no Scene moves");
    assert.deepEqual([...shown].sort(), [...many(50, (n) => `Pier ${n3(n)}`), ...many(45, (n) => `Clip ${n3(n)}`)].sort());
  }));

  it("is found by a search", withClock(T0, async () => {
    const w = await wrensWorld(3, 2);
    assert.deepEqual(titles(await find(w, { q: "clip" })), ["Clip 001", "Clip 002"]);
  }));

  it("is not asked for where the walk has everything: creator sites kept nowhere, or a studio's own page", withClock(T0, async () => {
    const off = await wrensWorld(10, 3, { settings: { creatorSites: "false" } });
    // A Viewer comes to them from a Scene, which names them.
    await find(off);
    assert.equal((await find(off, {}, wrens)).count, 10);
    assert.deepEqual(lists(off), []);
    const w = await wrensWorld(10, 3);
    await find(w);
    w.tpdb.received.length = 0;
    assert.equal((await find(w, {}, { studios: { value: [thePornDbId(pier.uuid)], modifier: "INCLUDES" } })).count, 10);
    assert.deepEqual(lists(w), []);
  }));

  it("is looked for by Background work beside a StashDB Performer's full page, when ThePornDB has more of them", withClock(T0, async () => {
    const stashWren = { id: uuid(7001), name: wren.name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] };
    const page = { performers: { value: [stashWren.id], modifier: "INCLUDES" } };
    const credited = (count: number) => many(count, (n) => ours(n, { performers: [{ as: null, performer: stashWren }] }));
    const w = await wrensWorld(0, 70, { stashdb: credited(45) });
    await writePair(w.h.kv, thePornDbId(wren.id), stashWren, T0);
    assert.equal((await find(w, {}, page)).count, 45);
    assert.deepEqual(lists(w), [], "nothing waited for");
    await runBackgroundWork(w);
    assert.equal((await find(w, {}, page)).count, 115);

    const fewer = await wrensWorld(0, 3, { stashdb: credited(45) });
    await writePair(fewer.h.kv, thePornDbId(wren.id), stashWren, T0);
    await find(fewer, {}, page);
    await runBackgroundWork(fewer);
    assert.equal((await find(fewer, {}, page)).count, 45, "about as many as StashDB: not fetched");
  }));

  it("is any Scene until ThePornDB's walk has finished", withClock(T0, async () => {
    const theporndb = many(100, theirs);
    const w = await install({ stashdb: many(5, ours), theporndb, indexed: theporndb.slice(0, 45), walked: false });
    const { shown } = await scroll(w, { studios: { value: [thePornDbId(pier.uuid)], modifier: "INCLUDES" } });
    assert.deepEqual(shown, many(100, (n) => `Pier ${n3(n)}`));
  }));

  it("fetches ahead the page after the one scrolled to, with ThePornDB's key alone", withClock(T0, async () => {
    const w = await install({ theporndb: many(130, theirs) });
    w.h.secrets.delete(API_KEY_SECRET);
    await find(w);
    await find(w, { page: 2 });
    await runBackgroundWork(w);
    w.tpdb.received.length = 0;
    assert.deepEqual(titles(await find(w, { page: 3 })), many(40, (n) => `Pier ${n3(80 + n)}`));
    assert.deepEqual(w.asked(), []);
  }));

  it("does not keep a list from ending while ThePornDB is down", withClock(T0, async () => {
    const w = await wrensWorld(50, 45);
    // The Scenes themselves are held.
    await scroll(w, {}, { q: "pier" });
    w.tpdb.down = "ThePornDB does not answer";
    await find(w, {}, wrens);
    const last = await find(w, { page: 2 }, wrens);
    assert.deepEqual(titles(last), many(10, (n) => `Pier ${n3(40 + n)}`));
    assert.equal(last.count, 50);
  }));
});

describe("a held ThePornDB Scene Merged into StashDB's", () => {
  it("leaves the lists, and stays out when the index is filled anew from Ether", withClock(T0, async () => {
    // StashDB names the Studio otherwise, so only the Merge can tell that they are one Scene.
    const twin = ours(1, { title: "Pier 001", release_date: dayOf(T0 - 3 * DAY), duration: 1201, studio: { id: uuid(9002), name: "Pier Pictures", parent: null },
      performers: [{ as: null, performer: { id: uuid(7001), name: wren.name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }] });
    const w = await install({ stashdb: [twin], theporndb: [theirs(1)] });
    w.db.details.studio = (s) => (s.id === uuid(9002) ? { aliases: ["Pier Films"], urls: [{ url: "https://pierfilms.com" }] } : {});
    assert.equal((await find(w)).count, 2, "one Scene of each source");
    await runBackgroundWork(w);
    assert.deepEqual((await find(w)).scenes.map((s) => s.id), [twin.id]);
    assert.equal(w.item(thePornDbId(tpdbUuid(1)))?.hidden, true, "Merged, not removed");
    await indexHeld(w.h, w.h.storedItems(KIND));
    assert.equal((await find(w)).count, 1);
  }));
});

describe("with ThePornDB alone", () => {
  const outdoor = { id: 11, uuid: tpdbUuid(11, 4), name: "Outdoor" };
  const world = async () => {
    const w = await install({ theporndb: many(100, (n) => theirs(n, { tags: n % 2 ? [outdoor] : [] })) });
    w.tpdb.tags = [outdoor];
    w.h.secrets.delete(API_KEY_SECRET);
    return w;
  };
  const named = async (w: Install, operation: string, field: string, id: string) => ((await stashGraphQL(w, operation, `query ${operation}($id: ID!) { ${field}(id: $id) { id name } }`, { id }))[field] as { name: string } | null)?.name;

  it("opens a Studio, the Studio above it, a Performer and a Tag, each with its Scenes", withClock(T0, async () => {
    const w = await world();
    const [studio, above, who, tag] = [pier.uuid, lantern.uuid, wren.id, outdoor.uuid].map(thePornDbId) as [string, string, string, string];
    assert.equal(await named(w, "FindStudio", "findStudio", studio), "Pier Films");
    assert.equal(await named(w, "FindStudio", "findStudio", above), "Lantern Group");
    assert.equal(await named(w, "FindPerformer", "findPerformer", who), "Wren Alder");
    assert.equal(await named(w, "FindTag", "findTag", tag), "Outdoor");
    const all = many(100, (n) => `Pier ${n3(n)}`);
    const includes = (id: string, depth?: number) => ({ value: [id], modifier: "INCLUDES", ...(depth === undefined ? {} : { depth }) });
    mock.timers.setTime(Date.now() + 60_000);
    assert.deepEqual((await scroll(w, { studios: includes(studio, 0) })).shown, all);
    assert.deepEqual((await scroll(w, { studios: includes(above, -1) })).shown, all);
    assert.deepEqual((await scroll(w, { performers: includes(who) })).shown, all);
    assert.deepEqual((await scroll(w, { tags: includes(tag) })).shown, all.filter((_, i) => i % 2 === 0));
  }));

  it("lists its Studios, Performers and Tags", withClock(T0, async () => {
    const w = await world();
    const names = async (operation: string, field: string, rows: string) => {
      mock.timers.setTime(Date.now() + 60_000);
      const found = (await stashGraphQL(w, operation, `query ${operation}($filter: FindFilterType) { ${field}(filter: $filter) { count ${rows} { id name } } }`, { filter: { per_page: 25 } }))[field] as Record<string, { name: string }[]>;
      return found[rows]!.map((r) => r.name).sort();
    };
    assert.deepEqual(await names("FindStudios", "findStudios", "studios"), ["Lantern Group", "Pier Films"]);
    assert.deepEqual(await names("FindPerformers", "findPerformers", "performers"), ["Wren Alder"]);
    assert.deepEqual(await names("FindTags", "findTags", "tags"), ["Outdoor"]);
  }));
});
