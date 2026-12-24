// Both keys: how long a Viewer's search takes, how many requests it sends StashDB, and what the next
// ask and Background work do with the ThePornDB Scenes it could not check in time (#176). Driven as
// Ether drives it, through `handle`; each round of requests takes `ROUND_MS` on the mocked clock,
// six at once, Ether's cap a site (`FETCH_PER_ORIGIN`).

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { ASK_PREFIX, openAsks, type AskRecord } from "../src/lookups/lookups.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { TAG_LIST_KEY } from "../src/theporndb/tags.ts";
import { CHECKS_AN_ANSWER, thePornDBLookups, thePornDBStep } from "../src/theporndb/on-demand.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const ROUND_MS = 450;
const SCENES = "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count scenes { id title tags { id } } } }";
const LISTED = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id title } } }";
const OUTDOOR = "8c0c2b1e-0000-4000-8000-000000000070";
const isTpdb = (id: string) => id.startsWith("tpdb-");
const n = (i: number) => String(i).padStart(2, "0");
const day = (i: number) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10);

/** One Scene on both sources, as ThePornDB has it, and as StashDB would. */
interface Both {
  tpdb: TpdbScene;
  stash: StashScene;
}

/** Scene `i` of the search `word`: of Studio `studio` that day, with a Performer of its own who has a birthday. */
function both(word: string, i: number, studio: number, date: string): Both {
  const name = `${word} Person ${n(i)}`;
  const who: TpdbPerformer = { id: tpdbUuid(4000 + i, 2), _id: 4000 + i, name, disambiguation: null, aliases: [], extras: { gender: "Female", birthday: "1995-01-02" } };
  const site: TpdbSite = { uuid: tpdbUuid(900 + studio, 1), id: 900 + studio, parent_id: null, network_id: null, name: `Plot ${n(studio)}`, url: `https://plot${n(studio)}.com` };
  return {
    tpdb: { ...tpdbScene(i, date), title: `${word} ${n(i)}`, site, performers: [{ id: tpdbUuid(5000 + i, 3), _id: 5000 + i, name, parent: who }], duration: 1800 },
    stash: {
      ...FakeStashDB.scene(i, T0), title: `${word} ${n(i)}`, release_date: date, duration: 1800, tags: [],
      studio: { id: `6a0c2b1e-0000-4000-8000-0000000001${n(studio)}`, name: `Plot ${n(studio)}`, parent: null },
      performers: [{ as: null, performer: { id: `6a0c2b1e-0000-4000-8000-0000000002${n(i)}`, name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }],
    },
  };
}

/**
 * Both keys and nothing kept yet, StashDB's Scope the Recent days alone, so a search asks StashDB
 * first. ThePornDB has every one of `scenes`; StashDB every fifth, whose title its own search does
 * not find, and `more` besides.
 */
function install(scenes: Both[], more: StashScene[] = []) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = scenes.map((s) => s.tpdb);
  tpdb.sites = [...new Map(scenes.map((s) => [s.tpdb.site!.uuid, s.tpdb.site!])).values()];
  const db = new FakeStashDB();
  db.scenes = [...scenes.filter((_, i) => i % 5 === 0).map((s) => s.stash), ...more];
  // Every Studio is on StashDB, by a Scene from long ago where it holds none asked about.
  for (const s of scenes) if (!db.scenes.some((x) => x.studio!.id === s.stash.studio!.id)) db.scenes.push({ ...s.stash, id: s.stash.id.replace(/^.{8}/, "ffffffff"), title: "Shed", release_date: "2020-01-01" });
  db.details.studio = (s) => ({ urls: [{ url: `https://${s.name.toLowerCase().replace(" ", "")}.com/` }] });
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "recent", recentDays: 0, theporndbRecentDays: 0 }) };
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  const wire = stashdbFetch(db);
  const w = {
    h, tpdb, db,
    /** How long a round of StashDB's takes, and whether it refuses them. */
    stashdbMs: ROUND_MS,
    down: false,
    /** A query of StashDB's that never answers, by name. */
    hangs: "",
    /** StashDB's requests by the query's name, and ThePornDB's. */
    asked: {} as Record<string, number>,
    /** The Studios' days asked of StashDB so far. */
    daysAsked: [] as string[],
  };
  const ofStashDB = (r: HostFetchRequest) => !r.url.startsWith("https://api.theporndb.net/");
  /** A round's requests, answered once its time has passed; one whose own time ends first fails then. */
  const round = (rs: HostFetchRequest[]) => {
    const takes = (r: HostFetchRequest) => (w.hangs !== "" && r.body?.includes(`query ${w.hangs}(`) ? 60_000 : ofStashDB(r) ? w.stashdbMs : ROUND_MS);
    const given = (r: HostFetchRequest) => r.timeoutMs ?? 30_000;
    mock.timers.setTime(Date.now() + Math.max(...rs.map((r) => Math.min(takes(r), given(r)))));
    return new Set(rs.filter((r) => takes(r) > given(r)));
  };
  const answer = (late: Set<HostFetchRequest>) => async (r: HostFetchRequest) => {
    const what = ofStashDB(r) ? (/^query (\w+)/.exec((JSON.parse(r.body!) as { query: string }).query)?.[1] ?? "?") : "ThePornDB";
    w.asked[what] = (w.asked[what] ?? 0) + 1;
    if (what === "StudioScenesOn") for (const input of Object.values((JSON.parse(r.body!) as { variables: Record<string, { date: { value: string }; studios: { value: string[] } }> }).variables)) w.daysAsked.push(`${input.studios.value[0]} ${input.date.value}`);
    if (late.has(r)) throw new Error("context deadline exceeded");
    if (!ofStashDB(r)) return tpdb.fetch(r);
    return w.down ? { status: 503, headers: {}, body: "" } : wire(r);
  };
  (h as unknown as { http: unknown }).http = {
    fetch: (r: HostFetchRequest) => answer(round([r]))(r),
    fetchMany: async (rs: HostFetchRequest[]) => {
      const out = [];
      for (let i = 0; i < rs.length; i += 6) out.push(...(await httpOf(answer(round(rs.slice(i, i + 6)))).fetchMany(rs.slice(i, i + 6))));
      return out;
    },
  };
  return w;
}
type World = ReturnType<typeof install>;

/** 50 Scenes, each of its own Studio and on one day. */
const garden = () => install(Array.from({ length: 50 }, (_, i) => both("Garden", i + 1, i + 1, "2026-12-10")));
/** 50 Scenes of one Studio, a month apart; StashDB has a Scene of it every day. */
const harbour = () => install(
  Array.from({ length: 50 }, (_, i) => both("Harbour", i + 1, 1, day(i * 14))),
  Array.from({ length: 700 }, (_, i) => ({ ...both("Daily", 1, 1, day(i)).stash, id: `7b0c2b1e-0000-4000-8000-${String(i).padStart(12, "0")}`, title: "Daily", performers: [] })),
);

/** One of StashFlow's searches (`SEARCH_TIMES=1` prints each): its Scenes, how long it took, and what it asked of each source. */
async function search(w: World, q: string, page = 1) {
  w.asked = {};
  const start = Date.now();
  const found = (await stashGraphQL(w, "FindScenes", SCENES, { filter: { q, page, per_page: 40 } })).findScenes as { count: number; scenes: { id: string; title: string; tags: { id: string }[] }[] };
  const { ThePornDB: theporndb = 0, ...stashdb } = w.asked;
  const got = { took: Date.now() - start, count: found.count, scenes: found.scenes, tpdb: found.scenes.filter((s) => isTpdb(s.id)).length, theporndb, stashdb: Object.values(stashdb).reduce((a, b) => a + b, 0) };
  if (process.env.SEARCH_TIMES) console.log(`${q} p${page}: ${got.took} ms, ${got.scenes.length} Scenes (${got.tpdb} ThePornDB's), ThePornDB ${theporndb}, StashDB ${got.stashdb} ${JSON.stringify(stashdb)}`);
  return got;
}

/** The Scenes of `scenes` each listed once, and none of ThePornDB's that StashDB has (every fifth, from the first). */
function listedOnce(scenes: { id: string; title: string }[]) {
  const titles = scenes.map((s) => s.title);
  assert.equal(new Set(titles).size, titles.length, "no Scene twice");
  assert.deepEqual(scenes.filter((s) => isTpdb(s.id) && (Number(s.title.slice(-2)) - 1) % 5 === 0), [], "none StashDB has too");
}
/** The word's Scenes the Catalogue holds, by title, and that each is there once, from the right source. */
function held(w: World, word: string): string[] {
  const items = w.h.storedItems(KIND).filter((i) => i.title.startsWith(word));
  listedOnce(items);
  return items.map((i) => i.title).sort();
}
const later = (ms: number) => mock.timers.setTime(Date.now() + ms);

describe("both keys: a new search answers in time, with what is checked", () => {
  it("answers within 8 s when every Studio and Performer is new, and holds back what is not checked", withClock(T0, async () => {
    const w = garden();
    const first = await search(w, "Garden");
    assert.ok(first.took <= 8_000, `${first.took} ms`);
    assert.ok(first.stashdb <= 40, `${first.stashdb} StashDB requests`);
    assert.ok(first.tpdb >= 20, `${first.tpdb} of ThePornDB's Scenes`);
    listedOnce(first.scenes);
  }));

  it("reads one Studio's days together, however far apart: a search on a Studio's name", withClock(T0, async () => {
    const w = harbour();
    const first = await search(w, "Harbour");
    assert.ok(first.took <= 8_000, `${first.took} ms`);
    assert.equal(first.scenes.length, 40, "the page is full");
    assert.equal(first.tpdb, 30, "ThePornDB's, beside the ten StashDB has");
    listedOnce(first.scenes);
  }));

  it("sends StashDB no more than its limit in one answer, however fast it answers", withClock(T0, async () => {
    const w = garden();
    w.stashdbMs = 10;
    const first = await search(w, "Garden");
    // The search, its words, the Studios' logos and Tags beside the checks.
    assert.ok(first.stashdb <= CHECKS_AN_ANSWER + 4, `${first.stashdb} StashDB requests`);
    assert.ok(first.scenes.length < 40, "the rest is held back");
    listedOnce(first.scenes);
  }));

  it("asks nothing for the same search at once, and only about the rest a little later", withClock(T0, async () => {
    const w = garden();
    w.stashdbMs = 1_000;
    const first = await search(w, "Garden");
    const again = await search(w, "Garden");
    assert.deepEqual([again.theporndb, again.stashdb, again.scenes.length], [0, 0, first.scenes.length]);
    later(11_000);
    const third = await search(w, "Garden");
    assert.ok(third.scenes.length > first.scenes.length, "the rest shows");
    assert.equal(new Set(w.daysAsked).size, w.daysAsked.length, "no Studio's day read twice");
    listedOnce(third.scenes);
  }));

  it("goes on with each ask while StashDB is slow", withClock(T0, async () => {
    for (const make of [garden, harbour]) {
      const w = make();
      w.stashdbMs = 1_500;
      const word = make === garden ? "Garden" : "Harbour";
      let shown = 0;
      for (let ask = 0; ask < 3 && shown < 40; ask++) {
        const got = await search(w, word);
        assert.ok(got.took <= 10_000, `${got.took} ms`);
        assert.ok(got.scenes.length > shown, `${word}, ask ${ask + 1}: ${got.scenes.length} after ${shown}`);
        listedOnce(got.scenes);
        shown = got.scenes.length;
        later(11_000);
      }
    }
  }));

  it("takes a Tag list older than a week as it is, rather than have the Viewer wait for a new one", withClock(T0, async () => {
    const w = harbour();
    for (const s of w.tpdb.scenes) s.tags = [{ id: 70, uuid: tpdbUuid(70, 4), name: "outdoor" }];
    await w.h.kv.put(TAG_LIST_KEY, JSON.stringify({ at: T0 - 8 * 24 * 60 * 60_000 }));
    const first = await search(w, "Harbour");
    assert.equal(first.scenes.length, 40);
    assert.equal(w.asked.Tags, undefined);
  }));

  it("answers without the Studios' logos when StashDB does not give them in time, and with the Tags' ids", withClock(T0, async () => {
    const w = harbour();
    for (const s of w.db.scenes) s.tags = [{ id: OUTDOOR, name: "outdoor" }];
    w.hangs = "StudioImages";
    const first = await search(w, "Harbour");
    assert.ok(first.took <= 8_000, `${first.took} ms`);
    assert.equal(first.scenes.length, 40);
    assert.deepEqual([...new Set(first.scenes.flatMap((s) => s.tags.map((t) => t.id)))], [OUTDOOR]);
  }));

  it("shares StashDB's limit between a search and the Studios its filter names", withClock(T0, async () => {
    const w = garden();
    w.stashdbMs = 10;
    const named = w.tpdb.scenes.slice(0, 20).map((s) => `tpdb-${s.site!.uuid}`);
    await stashGraphQL(w, "FindScenes", LISTED, { filter: { q: "Garden", page: 1, per_page: 40 }, scene_filter: { studios: { value: named, modifier: "INCLUDES" } } });
    const checks = ["StudiosLike", "StudioScenesOn", "PerformersByName"].map((what) => w.asked[what] ?? 0);
    const sent = checks.reduce((a, b) => a + b, 0);
    assert.ok(sent <= CHECKS_AN_ANSWER, `${sent} checks: ${checks.join(", ")}`);
  }));
});

describe("both keys: Background work checks what a search held back", () => {
  it("keeps the rest as far as the Viewer asked, so the search then asks neither source", withClock(T0, async () => {
    const w = garden();
    w.stashdbMs = 1_500;
    await search(w, "Garden");
    const before = held(w, "Garden").length;
    await onlyLookups(w);
    assert.ok(before < 50);
    assert.equal(held(w, "Garden").length, 50, "both pages of ThePornDB's the Viewer's page reaches");
    const after = await search(w, "Garden");
    assert.deepEqual([after.theporndb, after.scenes.length], [0, 40]);
    listedOnce(after.scenes);
  }));

  it("lists none of ThePornDB's while StashDB is down, and loses none once it is back", withClock(T0, async () => {
    const w = garden();
    w.down = true;
    const first = await search(w, "Garden");
    assert.equal(first.scenes.length, 0);
    await onlyLookups(w);
    assert.deepEqual(held(w, "Garden"), []);
    w.down = false;
    later(6 * 60_000);
    await onlyLookups(w);
    assert.equal(held(w, "Garden").length, 50);
  }));

  it("takes up a search done before when a later page could not be checked whole", withClock(T0, async () => {
    const w = install(Array.from({ length: 100 }, (_, i) => both("Garden", i + 1, (i % 50) + 1, "2026-12-10")));
    await search(w, "Garden");
    await onlyLookups(w);
    w.down = true;
    later(60_000);
    await search(w, "Garden", 2);
    assert.equal((await asks(w))[0]!.doneAt, undefined, "Background work's again");
    w.down = false;
    later(6 * 60_000);
    await onlyLookups(w);
    const [ask] = await asks(w);
    assert.ok(ask!.doneAt !== undefined && ask!.underWay === undefined && ask!.fetched! >= 4, JSON.stringify(ask));
  }));

  /** 100 Scenes StashDB has none of, 17 of ThePornDB's second page dated ahead, so a page of 40 takes its third; the first page kept in part. */
  async function partKept() {
    const w = install(Array.from({ length: 100 }, (_, i) => both("Garden", i + 1, i + 1, i >= 25 && i < 42 ? "2027-06-01" : "2026-12-10")));
    w.db.scenes = w.db.scenes.filter((s) => s.title === "Shed");
    w.stashdbMs = 1_500;
    await search(w, "Garden");
    const [ask] = await asks(w);
    assert.equal(ask!.underWay?.page, 1, JSON.stringify(ask));
    later(11_000);
    return w;
  }
  /** Runs `meanwhile` once, before the `nth` call of several requests from now. */
  function duringCall(w: World, nth: number, meanwhile: () => Promise<unknown>) {
    const http = w.h.http as unknown as { fetchMany: (rs: HostFetchRequest[]) => Promise<unknown> };
    const send = http.fetchMany;
    let calls = 0;
    http.fetchMany = async (rs) => {
      if (++calls === nth) await meanwhile();
      return send(rs);
    };
  }
  /** Once all is fetched: the first page counted each Scene once, and the Viewer's page is full. */
  async function countedOnce(w: World) {
    w.stashdbMs = 100;
    await onlyLookups(w);
    later(11_000);
    const after = await search(w, "Garden");
    const [ask] = await asks(w);
    assert.equal(after.scenes.length, 40);
    assert.deepEqual([ask!.fetched, ask!.covered, ask!.kept], [3, 25 + 8 + 25, 25 + 8 + 25]);
    assert.equal(new Set(after.scenes.map((s) => s.id)).size, 40);
  }

  it("counts a Scene once when a Viewer repeats the search during its step", withClock(T0, async () => {
    const w = await partKept();
    duringCall(w, 1, () => search(w, "Garden"));
    await thePornDBStep(w.h, Date.now());
    await countedOnce(w);
  }));

  it("counts a Scene once when its step ends during a Viewer's search", withClock(T0, async () => {
    const w = await partKept();
    // The step begins first and stands at its first requests until the Viewer's search is at its own.
    let goOn = () => {};
    const held = new Promise<void>((resolve) => (goOn = resolve));
    let atFirst = () => {};
    const begun = new Promise<void>((resolve) => (atFirst = resolve));
    duringCall(w, 1, () => (atFirst(), held));
    const step = thePornDBStep(w.h, Date.now());
    await begun;
    duringCall(w, 1, () => (goOn(), step));
    await search(w, "Garden");
    await countedOnce(w);
  }));

  it("pairs the Performers a search had no time to ask about, whose Scenes it lists meanwhile", withClock(T0, async () => {
    const w = garden();
    w.db.details.performer = () => ({ birth_date: "1995-01-02" });
    const unpaired = () => w.h.storedItems(KIND).filter((i) => i.title.startsWith("Garden") && (i.fields!.performerIds as string[]).some(isTpdb)).length;
    w.stashdbMs = 700;
    const first = await search(w, "Garden");
    assert.ok(unpaired() > 0, "some were not asked about");
    assert.equal(first.scenes.length, held(w, "Garden").length, "listed all the same");
    w.stashdbMs = 100;
    await onlyLookups(w);
    assert.equal(held(w, "Garden").length, 50);
    assert.equal(unpaired(), 0);
  }));

  it("counts a Studio's whole list though its first page's Performers are still to be asked about", withClock(T0, async () => {
    const w = install(Array.from({ length: 60 }, (_, i) => both("Harbour", i + 1, 1, day(i))));
    w.hangs = "PerformersByName";
    const list = { filter: { page: 1, per_page: 24 }, scene_filter: { studios: { value: [`tpdb-${w.tpdb.scenes[0]!.site!.uuid}`], modifier: "INCLUDES" } } };
    const first = (await stashGraphQL(w, "FindScenes", LISTED, list)).findScenes as { count: number; scenes: unknown[] };
    assert.deepEqual([first.count, first.scenes.length], [60, 24]);
  }));

  /** StashDB answers 503 when asked for a Performer by the name `person`, or, with none given, for any. */
  function refusesPerformers(w: World, person = "") {
    const http = w.h.http as unknown as { fetchMany: (rs: HostFetchRequest[]) => Promise<unknown[]>; fetch: (r: HostFetchRequest) => Promise<unknown> };
    const { fetchMany, fetch } = http;
    const refused = (r: HostFetchRequest) => r.body?.includes("query PerformersByName(") && r.body.includes(person);
    const answer = { status: 503, headers: {}, body: "" };
    http.fetch = async (r) => (refused(r) ? answer : fetch(r));
    http.fetchMany = async (rs) => {
      const sent = rs.filter((r) => !refused(r));
      const got = sent.length > 0 ? await fetchMany(sent) : [];
      return rs.map((r) => (refused(r) ? answer : got.shift()!));
    };
  }
  for (const [who, person] of [["one Performer", "Garden Person 03"], ["any Performer", ""]] as const) {
    it(`keeps every Scene though StashDB never answers about ${who}, and stops asking after a few tries`, withClock(T0, async () => {
      const w = garden();
      w.stashdbMs = 100;
      refusesPerformers(w, person);
      await search(w, "Garden");
      later(11_000);
      const again = await search(w, "Garden");
      assert.equal(again.scenes.length, 40, "the page is full");
      const said: string[] = [];
      let step = await thePornDBStep(w.h, Date.now());
      for (let i = 0; i < 20 && !step.done; i++) {
        said.push(step.progress!);
        later(Math.max(3_000, step.continueInMs ?? 0));
        step = await thePornDBStep(w.h, Date.now());
      }
      assert.ok(step.done, step.progress);
      assert.equal(held(w, "Garden").length, 50);
      assert.deepEqual(await openAsks(w.h, thePornDBLookups, Date.now()), []);
      assert.ok(said.some((s) => s.includes("Performers")), said.join("\n"));
      assert.ok(!said.some((s) => s.includes("holds")), said.join("\n"));
    }));
  }

  it("gives an ask behind one StashDB fails on its turn", withClock(T0, async () => {
    const w = install([...Array.from({ length: 5 }, (_, i) => both("Garden", i + 1, i + 1, "2026-12-10")), ...Array.from({ length: 5 }, (_, i) => both("Harbour", i + 6, i + 6, "2026-12-11"))]);
    w.down = true;
    await search(w, "Garden");
    later(11_000);
    await search(w, "Harbour");
    w.down = false;
    // StashDB fails on the days of the first search's Studios alone.
    const http = w.h.http as unknown as { fetchMany: (rs: HostFetchRequest[]) => Promise<unknown[]>; fetch: (r: HostFetchRequest) => Promise<unknown> };
    const { fetchMany, fetch } = http;
    const failing = (r: HostFetchRequest) => r.body?.includes("query StudioScenesOn(") && r.body.includes("2026-12-10");
    http.fetch = async (r) => (failing(r) ? { status: 503, headers: {}, body: "" } : fetch(r));
    http.fetchMany = async (rs) => (rs.some(failing) ? rs.map(() => ({ status: 503, headers: {}, body: "" })) : fetchMany(rs));
    for (let i = 0; i < 3; i++) {
      later(6 * 60_000);
      await thePornDBStep(w.h, Date.now());
    }
    assert.equal(held(w, "Harbour").length, 5);
    assert.deepEqual(held(w, "Garden"), [], "not known to be StashDB's or not");
  }));

  it("finishes a page of a Studio's list past those it fetches itself", withClock(T0, async () => {
    const w = install(Array.from({ length: 300 }, (_, i) => both("Harbour", i + 1, 1, day(i))));
    const list = (page: number) => stashGraphQL(w, "FindScenes", LISTED, { filter: { page, per_page: 40 }, scene_filter: { studios: { value: [`tpdb-${w.tpdb.scenes[0]!.site!.uuid}`], modifier: "INCLUDES" } } });
    w.stashdbMs = 10;
    await list(1);
    await onlyLookups(w);
    assert.equal((await asks(w))[0]!.fetched, 10);
    w.down = true;
    later(60_000);
    await list(7);
    w.down = false;
    later(6 * 60_000);
    await onlyLookups(w);
    const [ask] = await asks(w);
    assert.deepEqual([ask!.fetched, ask!.underWay, ask!.doneAt !== undefined], [11, undefined, true]);
  }));

  it("leaves alone a search a Viewer's request is fetching now", withClock(T0, async () => {
    const w = garden();
    w.stashdbMs = 1_500;
    await search(w, "Garden");
    const key = (await w.h.kv.list(`${ASK_PREFIX}theporndb/`))[0]!;
    const ask = JSON.parse((await w.h.kv.get(key))!) as AskRecord;
    assert.equal(ask.doneAt, undefined);
    await w.h.kv.put(key, JSON.stringify({ ...ask, fetching: { by: "another", until: Date.now() + 5_000 } }));
    assert.deepEqual(await openAsks(w.h, thePornDBLookups, Date.now()), []);
    assert.equal((await openAsks(w.h, thePornDBLookups, Date.now() + 5_001)).length, 1);
  }));
});

/** ThePornDB's asks as they are kept. */
const asks = async (w: World) => Promise.all((await w.h.kv.list(`${ASK_PREFIX}theporndb/`)).map(async (k) => JSON.parse((await w.h.kv.get(k))!) as AskRecord));

/** Background work's lookups of ThePornDB alone, stepped until done or put off for longer than its pace. */
async function onlyLookups(w: World) {
  for (let i = 0; i < 50; i++) {
    const step = await thePornDBStep(w.h, Date.now());
    if (step.done || (step.continueInMs ?? 0) > 60_000) return;
    later(Math.max(3_000, step.continueInMs ?? 0));
  }
  assert.fail("the lookups never ended");
}
