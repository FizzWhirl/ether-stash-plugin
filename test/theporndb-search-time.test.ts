// Both keys: how long a Viewer's search takes, how many requests it sends StashDB, and what the next
// ask and Background work do with the ThePornDB Scenes it could not check in time (#176). Driven as
// Ether drives it, through `handle`; each round of requests, six at once (Ether's cap a site,
// `FETCH_PER_ORIGIN`), and each write takes what it does on a real Ether (`REAL_COSTS`), on the mocked clock.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { ASK_PREFIX, openAsks, type AskRecord } from "../src/lookups/lookups.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { stashDbLookupStep } from "../src/stashdb/lookups.ts";
import { both, bothSources as install, later, n, T0, type World } from "../src/testing/both-sources.ts";
import { tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { TAG_LIST_KEY } from "../src/theporndb/tags.ts";
import { CHECKS_AN_ANSWER, thePornDBLookups, thePornDBStep } from "../src/theporndb/on-demand.ts";

const SCENES = "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count scenes { id title tags { id } } } }";
const LISTED = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id title } } }";
const OUTDOOR = "8c0c2b1e-0000-4000-8000-000000000070";
const isTpdb = (id: string) => id.startsWith("tpdb-");
const day = (i: number) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10);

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

describe("both keys: a new search answers in time, with what is checked", () => {
  it("fills its page within 9 s when every Studio and Performer is new", withClock(T0, async () => {
    const w = garden();
    const first = await search(w, "Garden");
    assert.ok(first.took <= 9_000, `${first.took} ms`);
    assert.ok(first.stashdb <= 40, `${first.stashdb} StashDB requests`);
    assert.deepEqual([first.scenes.length, first.tpdb], [40, 30]);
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
    for (const s of w.tpdb.scenes) s.performers.push(...[1, 2, 3, 4, 5].map((k) => ({ id: tpdbUuid(7000 + s._id * 10 + k, 3), _id: 7000 + s._id * 10 + k, name: `Guest ${s._id} ${k}`, parent: { id: tpdbUuid(7000 + s._id * 10 + k, 2), _id: 7000 + s._id * 10 + k, name: `Guest ${s._id} ${k}`, disambiguation: null, aliases: [], extras: { gender: "Female", birthday: "1995-01-02" } } })));
    const first = await search(w, "Garden");
    // The search, its words, the Studios' logos and Tags beside the checks.
    assert.ok(first.stashdb > CHECKS_AN_ANSWER && first.stashdb <= CHECKS_AN_ANSWER + 4, `${first.stashdb} StashDB requests`);
    listedOnce(first.scenes);
  }));

  it("asks nothing for the same search at once, and only about the rest a little later", withClock(T0, async () => {
    const w = garden();
    w.stashdbMs = 2_000;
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
        assert.ok(got.took <= 13_000, `${got.took} ms`);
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
    assert.ok(first.took <= 9_500, `${first.took} ms`);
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

/**
 * A search of two words. Both sources find Scenes with either word: StashDB 120 with the first alone, and
 * `titled` with both, on ThePornDB alone; ThePornDB then `more` with one of them.
 */
function walnut(titled: number, more: number, held = 0) {
  const w = install(
    [...Array.from({ length: titled }, (_, i) => both("Walnut Library", i + 1, i + 1, "2026-12-10")), ...Array.from({ length: more }, (_, i) => both("Library", i + 1 + titled, i + 1, "2026-12-11"))],
    [...Array.from({ length: held }, (_, i) => ({ ...both("Walnut Library Late", i + 1, 98, day(i)).stash, id: `7d0c2b1e-0000-4000-8000-${String(i).padStart(12, "0")}` })),
      ...Array.from({ length: 120 }, (_, i) => ({ ...both("Walnut", 1, 99, day(i)).stash, id: `7c0c2b1e-0000-4000-8000-${String(i).padStart(12, "0")}`, title: `Walnut ${n(i)}` }))],
  );
  // StashDB has none of ThePornDB's.
  w.db.scenes = w.db.scenes.filter((s) => s.id.startsWith("7") || s.title === "Shed").map((s) => (s.title === "Shed" ? { ...s, performers: [] } : s));
  w.tpdb.anyWord = true;
  return w;
}

describe("both keys: a new search whose sources find Scenes with one of its words", () => {
  it("answers none at once, asking StashDB about no Scene that has not every word, and writing none", withClock(T0, async () => {
    const w = walnut(0, 50);
    const got = await search(w, "Walnut Library");
    assert.equal(got.scenes.length, 0);
    assert.deepEqual([got.stashdb, got.theporndb, w.written.length], [2, 1, 0], JSON.stringify(w.asked));
    assert.ok(got.took <= 3_000, `${got.took} ms`);
  }));

  it("lists every Scene with both words, those first that have one as a Tag, though the library had none with it before", withClock(T0, async () => {
    // StashDB has 11 titled so and none of the Tag; ThePornDB's eight have the Tag and the other word.
    const w = walnut(8, 0, 11);
    w.db.extraTags = ["Walnut"];
    for (const s of w.tpdb.scenes) Object.assign(s, { title: s.title.replace("Walnut ", "Oak "), tags: [{ id: 72, uuid: tpdbUuid(72, 4), name: "Walnut" }] });
    const first = await search(w, "Walnut Library");
    assert.deepEqual([first.scenes.length, first.tpdb, first.count], [19, 8, 19]);
    later(11_000);
    const again = await search(w, "Walnut Library");
    assert.deepEqual([again.count, again.scenes.map((s) => s.id)], [19, first.scenes.map((s) => s.id)]);
  }));

  it("writes the Scenes the page shows, and the next ones when the next page is asked for", withClock(T0, async () => {
    const w = walnut(0, 0);
    w.db.scenes = w.db.scenes.filter((s) => s.title!.startsWith("Walnut")).slice(0, 90);
    const seen: string[] = [];
    for (const [page, rows, written] of [[1, 40, 40], [2, 40, 80], [3, 10, 90]] as const) {
      const got = await search(w, "Walnut", page);
      assert.deepEqual([got.scenes.length, w.written.length], [rows, written], `page ${page}`);
      assert.ok(page === 3 ? got.count === 90 : got.count > page * 40, `page ${page}: ${got.count}`);
      seen.push(...got.scenes.map((s) => s.id));
    }
    assert.equal(new Set(seen).size, 90);
    const again = await search(w, "Walnut");
    assert.deepEqual([again.stashdb, again.theporndb], [0, 0]);
  }));

  /** StashDB alone finds 100 Scenes, every other one `right`, the others found by a word near the search's. */
  function near(right: Partial<StashScene>, wrong: Partial<StashScene>) {
    const scenes = Array.from({ length: 100 }, (_, i) => {
      const of = i % 2 ? right : wrong;
      return { ...both("x", 1, 1 + (i % 9), day(i)).stash, performers: [], ...of, id: `7b0c2b1e-0000-4000-8000-${String(i).padStart(12, "0")}`, title: `${of.title} ${i}` };
    });
    const w = install([], scenes);
    w.db.scenes = scenes;
    w.db.searchScenePage = async (_term, page, size) => ({ count: 100, scenes: scenes.slice((page - 1) * size, page * size) });
    return w;
  }
  const named = (id: string, name: string, aliases: string[] = []) => ({ as: null, performer: { id, name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases } });
  for (const [q, right, wrong] of [
    ["red dress", { title: "Red Dress" }, { title: "Reddish Dress" }],
    ["red dress", { title: "Red Dress" }, { title: "Dress", tags: [{ id: OUTDOOR, name: "Redhead" }] }],
    ["hot tub", { title: "Hot Tub" }, { title: "Hotel Tub" }],
    ["car wash", { title: "Car Wash" }, { title: "Cartoon Wash" }],
    ["jane doe", { title: "One", performers: [named("6a0c2b1e-0000-4000-8000-00000000aaaa", "Jane Doe")] }, { title: "Two", performers: [named("6a0c2b1e-0000-4000-8000-00000000aaab", "Zoe Lake", ["Jane Doe"])] }],
  ] as [string, Partial<StashScene>, Partial<StashScene>][]) {
    it(`fills the page of "${q}" though ${wrong.performers ? "another Performer has the name as an alias" : `half found say ${wrong.tags?.[0]!.name ?? wrong.title}`}`, withClock(T0, async () => {
      const w = near(right, wrong);
      const first = await search(w, q);
      assert.equal(first.scenes.length, 40);
      assert.ok(first.count > 40);
      later(11_000);
      const second = await search(w, q, 2);
      assert.deepEqual([second.scenes.length, second.count], [10, 50]);
    }));
  }

  it("has Background work read on when a Viewer scrolled past what it had done and the source failed", withClock(T0, async () => {
    const w = install(Array.from({ length: 100 }, (_, i) => both("Garden", i + 1, (i % 5) + 1, "2026-12-10")));
    await search(w, "Garden");
    await onlyLookups(w);
    assert.equal(held(w, "Garden").length, 60);
    const fetch = w.tpdb.fetch.bind(w.tpdb);
    w.tpdb.fetch = async (r) => (r.url.includes("page=4") ? { status: 503, headers: {}, body: "" } : fetch(r));
    later(60_000);
    await search(w, "Garden", 2);
    await assert.rejects(search(w, "Garden", 3), /PAGE_NOT_FOUND_YET/);
    w.tpdb.fetch = fetch;
    later(6 * 60_000);
    await onlyLookups(w);
    assert.equal(held(w, "Garden").length, 100);
  }));

  it("says a page of a Studio's list its source failed on is not found yet, then shows what is held as its last", withClock(T0, async () => {
    const w = install([], Array.from({ length: 230 }, (_, i) => ({ ...both("Harbour", 1, 1, day(300 - i)).stash, id: `7b0c2b1e-0000-4000-8000-${String(i).padStart(12, "0")}`, title: `Harbour ${i}` })));
    w.h.secrets.delete(THEPORNDB_KEY_SECRET);
    const fetch = w.h.http.fetch;
    (w.h.http as { fetch: unknown }).fetch = (r: HostFetchRequest) => (r.body?.includes('"page":2') ? Promise.resolve({ status: 503, headers: {}, body: "" }) : fetch(r));
    const got: number[][] = [];
    const ask = async (page: number) =>
      (await stashGraphQL(w, "FindScenes", LISTED, { filter: { page, per_page: 40, sort: "date", direction: "DESC" }, scene_filter: { studios: { value: [w.db.scenes[0]!.studio!.id], modifier: "INCLUDES" } } })).findScenes as { count: number; scenes: unknown[] };
    for (let page = 1; page <= 2; page++) {
      const list = await ask(page);
      got.push([list.scenes.length, list.count]);
      later(1_000);
    }
    assert.deepEqual(got, [[40, 230], [40, 230]]);
    for (let tries = 0; tries < 2; tries++, later(1_000)) await assert.rejects(ask(3), /PAGE_NOT_FOUND_YET/);
    const last = await ask(3);
    assert.deepEqual([last.scenes.length, last.count], [20, 100]);
  }));

  it("goes on writing for the same words under a filter the page's Scenes do not meet", withClock(T0, async () => {
    const w = near({ title: "Red Dress" }, { title: "Red Dress", performers: [named("6a0c2b1e-0000-4000-8000-00000000aaaa", "Jane Doe")] });
    assert.equal((await search(w, "red dress")).scenes.length, 40);
    later(11_000);
    const filtered = (await stashGraphQL(w, "FindScenes", LISTED, { filter: { q: "red dress", page: 1, per_page: 40 }, scene_filter: { performers: { value: ["6a0c2b1e-0000-4000-8000-00000000aaaa"], modifier: "INCLUDES" } } })).findScenes as { scenes: unknown[] };
    assert.equal(filtered.scenes.length, 40);
  }));

  it("has Background work keep what the page had no room for, each once", withClock(T0, async () => {
    const w = walnut(0, 0);
    await search(w, "Walnut");
    assert.equal(w.written.length, 40);
    for (let i = 0; i < 10; i++) if ((await stashDbLookupStep(w.h, Date.now())).done) break;
    const [ask] = await asksOf(w, "stashdb");
    assert.deepEqual([ask!.fetched, ask!.kept, ask!.underWay, held(w, "Walnut").length], [1, 100, undefined, 100]);
  }));

  it("counts what a short page has, though ThePornDB finds more", withClock(T0, async () => {
    const w = walnut(15, 300, 3);
    w.hangs = "StudiosLike";
    for (let ask = 0; ask < 2; ask++) {
      const got = await search(w, "Walnut Library");
      assert.deepEqual([got.scenes.length, got.count], [3, 3]);
      later(11_000);
    }
  }));

  it("asks StashDB about a page of new Studios in a few requests", withClock(T0, async () => {
    const w = walnut(25, 0, 3);
    const got = await search(w, "Walnut Library");
    assert.deepEqual([got.scenes.length, got.tpdb], [28, 25]);
    assert.equal(w.asked.StudiosLike, 5);
    assert.ok(got.took <= 8_000, `${got.took} ms`);
  }));

  it("asks ThePornDB, and StashDB what the words name, in the call that asks StashDB's search", withClock(T0, async () => {
    const w = walnut(3, 50);
    const together: number[] = [];
    const http = w.h.http as unknown as { fetchMany: (rs: HostFetchRequest[]) => Promise<unknown> };
    const send = http.fetchMany;
    http.fetchMany = (rs) => (together.push(rs.filter((r) => r.url.includes("theporndb") || /query (SearchScenePage|Phrases)\(/.test(r.body ?? "")).length), send(rs));
    await search(w, "Walnut Library");
    assert.equal(together[0], 3);
  }));

  it("answers with StashDB's when ThePornDB fails, asking it once", withClock(T0, async () => {
    const w = walnut(3, 0, 3);
    w.tpdb.fetch = async () => ({ status: 503, headers: {}, body: "" });
    const got = await search(w, "Walnut Library");
    assert.deepEqual([got.scenes.length, got.count, got.theporndb], [3, 3, 1]);
  }));

  it("shows ThePornDB's in the first answer beside StashDB's few", withClock(T0, async () => {
    const w = walnut(15, 50, 3);
    w.searchMs = 4_700;
    const got = await search(w, "Walnut Library");
    assert.deepEqual([got.scenes.length, got.tpdb], [18, 15]);
    assert.ok(got.took <= 13_000, `${got.took} ms`);
  }));

  it("fills a page though most of what ThePornDB finds does not answer, and ends the list with the last that does", withClock(T0, async () => {
    // Of its first 120, one in two; all of four Studios.
    const w = install(Array.from({ length: 125 }, (_, i) => both(i % 2 === 0 || i >= 120 ? "Walnut Library" : "Library", i + 1, (i % 4) + 1, "2026-12-10")));
    w.db.scenes = w.db.scenes.filter((s) => s.title === "Shed");
    const answer = w.tpdb.fetch.bind(w.tpdb);
    w.tpdb.fetch = (r) => answer({ ...r, url: r.url.replace(/([?&])q=[^&]*/, "$1q=Library") });
    const seen: string[] = [];
    let page = 1;
    // As StashFlow scrolls: on while a page is full.
    for (let full = true; full && page < 6; page++) {
      const got = await search(w, "Walnut Library", page);
      full = got.scenes.length === 40;
      seen.push(...got.scenes.map((s) => s.title));
      if (page === 1) assert.equal(got.scenes.length, 40, `page ${page}`);
      later(11_000);
    }
    assert.equal(new Set(seen).size, seen.length);
    assert.equal(seen.length, 65);
  }));

  it("has Background work keep the Scenes it left, each once", withClock(T0, async () => {
    const w = walnut(3, 22);
    await search(w, "Walnut Library");
    assert.equal(w.written.length, 3);
    for (let i = 0; i < 10; i++) if ((await stashDbLookupStep(w.h, Date.now())).done) break;
    await onlyLookups(w);
    const kept = w.h.storedItems(KIND).map((i) => i.title);
    assert.equal(kept.filter((t) => t.startsWith("Library")).length, 22, "the rest of ThePornDB's page");
    assert.equal(kept.filter((t) => /^Walnut \d/.test(t)).length, 100, "StashDB's page");
    assert.equal(new Set(w.written).size, w.written.length);
    const asked = await search(w, "Walnut Library");
    assert.deepEqual([asked.stashdb, asked.theporndb, asked.scenes.length], [0, 0, 3]);
  }));

  it("shows both sources' Scenes whose titles join the words with a dot or an apostrophe", withClock(T0, async () => {
    const w = walnut(0, 0);
    w.db.scenes.push({ ...both("x", 1, 99, day(1)).stash, id: "7d0c2b1e-0000-4000-8000-000000000001", title: "St.Patrick's Vol.3" });
    w.tpdb.scenes = [{ ...both("x", 2, 2, day(2)).tpdb, title: "O'Patrick Vol.3" }];
    const fetch = w.tpdb.fetch.bind(w.tpdb);
    w.tpdb.fetch = (r) => fetch({ ...r, url: r.url.replace(/([?&])q=[^&]*/, "$1q=vol.3") });
    w.db.searchScenePage = async () => ({ count: 1, scenes: w.db.scenes.filter((s) => s.title!.includes("Vol")) });
    // The fake's Ether finds a word anywhere in a title.
    assert.deepEqual((await search(w, "patrick vol 3")).scenes.map((s) => s.title).sort(), ["O'Patrick Vol.3", "St.Patrick's Vol.3"]);
  }));

  /** Nine Scenes of a Performer on StashDB; ThePornDB finds 1,500 with one of the words, or a tenth of them with both. */
  function jane(title: (i: number) => string) {
    const w = install(Array.from({ length: 1_500 }, (_, i) => both("x", i + 1, (i % 60) + 1, "2026-12-10")));
    w.tpdb.scenes.forEach((s, i) => (s.title = title(i)));
    const who = { as: null, performer: { id: JANE, name: "Jane Doe", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } };
    w.db.scenes = [
      ...w.db.scenes.filter((s) => s.title === "Shed").map((s) => ({ ...s, performers: [] })),
      ...Array.from({ length: 9 }, (_, i) => ({ ...both("x", 1, 1, "2026-12-10").stash, id: `7e0c2b1e-0000-4000-8000-${String(i).padStart(12, "0")}`, title: `Night Walk ${i}`, performers: [who] })),
    ];
    w.tpdb.anyWord = true;
    return w;
  }
  const JANE = "6a0c2b1e-0000-4000-8000-00000000aaaa";

  for (const [what, q, filter, title] of [
    ["a name", "Jane Doe", undefined, (i: number) => `Jane Tale ${i}`],
    ["a word beside a Performer's filter", "Night", { performers: { value: [JANE], modifier: "INCLUDES" } }, (i: number) => `Night Tale ${i}`],
    ["two words few Scenes have", "Night Tale", undefined, (i: number) => (i % 10 === 0 ? `Night Tale ${i}` : `Night Walks ${i}`)],
  ] as const) {
    it(`asks nothing for the rest of the day once a short page of ${what} is settled`, withClock(T0, async () => {
      const w = jane(title);
      const fetch = w.tpdb.fetch.bind(w.tpdb);
      // It finds those with the first word, those with both not first.
      w.tpdb.fetch = (r) => fetch({ ...r, url: r.url.replace("q=Night%20Tale", "q=Night").replace("q=Night+Tale", "q=Night") });
      const sent: number[] = [];
      const rows: number[] = [];
      let count = 0;
      for (let ask = 0; ask < 15; ask++) {
        w.asked = {};
        const found = (await stashGraphQL(w, "FindScenes", LISTED, { filter: { q, page: 1, per_page: 40 }, ...(filter ? { scene_filter: filter } : {}) })).findScenes as { count: number; scenes: unknown[] };
        sent.push(Object.values(w.asked).reduce((a, b) => a + b, 0));
        rows.push(found.scenes.length);
        count = found.count;
        later(3_600_000);
      }
      assert.deepEqual(sent.slice(4), Array(11).fill(0), `requests by ask: ${sent}`);
      assert.ok(sent.reduce((a, b) => a + b) <= 75, `${sent}`);
      if (what === "two words few Scenes have") assert.equal(rows.at(-1), 40, "read on until the page is full, as ThePornDB has more");
      else assert.deepEqual(sent.slice(2, 4), [0, 0], `requests by ask: ${sent}`);
      if (rows.at(-1)! < 40) assert.equal(count, rows.at(-1), "no Scene promised that is not listed");
    }));
  }

  it("answers as soon as before when StashDB hangs on the checks", withClock(T0, async () => {
    const w = walnut(15, 50, 3);
    w.hangs = "StudiosLike";
    const got = await search(w, "Walnut Library");
    assert.equal(got.scenes.length, 3);
    assert.ok(got.took <= 8_000, `${got.took} ms`);
  }));

  it("has Background work keep a Scene that left its page, and go on after a stop midway", withClock(T0, async () => {
    const w = walnut(3, 22);
    await search(w, "Walnut Library");
    // Both sources find other Scenes first by now.
    const ofStashDB = w.db.scenes.filter((s) => s.title!.startsWith("Walnut "));
    const left = (await asksOf(w, "stashdb"))[0]!.unpaired![0]!.ids;
    w.db.searchScenePage = async () => ({ count: 120, scenes: ofStashDB.filter((s) => !left.slice(0, 7).includes(s.id)) });
    const fetch = w.tpdb.fetch.bind(w.tpdb);
    w.tpdb.fetch = (r) => (r.url.includes("q=") ? Promise.resolve({ status: 200, headers: {}, body: JSON.stringify({ data: [], meta: { total: 0, last_page: 1 } }) }) : fetch(r));
    // Stopped once each after the Scenes are written, before the ask says so.
    for (const step of [() => stashDbLookupStep(w.h, Date.now()), () => thePornDBStep(w.h, Date.now())]) {
      const put = w.h.kv.put.bind(w.h.kv);
      (w.h.kv as { put: unknown }).put = async (k: string, v: string) => (k.startsWith(ASK_PREFIX) ? Promise.reject(new Error("stopped")) : put(k, v));
      await step().catch(() => undefined);
      (w.h.kv as { put: unknown }).put = put;
    }
    for (let i = 0; i < 10; i++) if ((await stashDbLookupStep(w.h, Date.now())).done) break;
    await onlyLookups(w);
    const kept = w.h.storedItems(KIND).map((i) => i.title);
    assert.equal(kept.filter((t) => /^Walnut \d/.test(t)).length, 100, "every one StashDB's page had, the seven that left it too");
    assert.equal(kept.filter((t) => t.startsWith("Library")).length, 22, "ThePornDB's, asked for by their ids");
    assert.equal((await asksOf(w, "stashdb"))[0]!.unpaired, undefined);
    assert.equal((await asksOf(w, "theporndb"))[0]!.unpaired, undefined);
  }));

  it("shows a Scene whose words name its Tag, though no Scene held had one before", withClock(T0, async () => {
    const w = walnut(2, 0);
    w.db.extraTags = ["Reading"];
    w.db.tagAliases = { Reading: ["bookish"] };
    for (const s of w.tpdb.scenes) s.tags = [{ id: 71, uuid: tpdbUuid(71, 4), name: "Reading" }];
    const answer = w.tpdb.fetch.bind(w.tpdb);
    w.tpdb.fetch = (r) => answer({ ...r, url: r.url.replace("bookish", "library") });
    assert.equal((await search(w, "Walnut bookish")).scenes.length, 2);
  }));
});

it("StashDB alone: a Tag's first page asks for no name its own Scenes state", withClock(T0, async () => {
  const w = install([], Array.from({ length: 801 }, (_, i) => ({ ...both("Tagged", 1, 1, "2026-12-10").stash, id: `7b0c2b1e-0000-4000-8000-${String(i).padStart(12, "0")}`, title: `Tagged ${n((i * 77) % 801)}`, tags: [{ id: OUTDOOR, name: "Outdoor" }] })));
  w.h.secrets.delete(THEPORNDB_KEY_SECRET);
  w.stashdbMs = 1_500;
  const start = Date.now();
  const page = (await stashGraphQL(w, "FindScenes", LISTED, { filter: { page: 1, per_page: 40, sort: "title", direction: "ASC" }, scene_filter: { tags: { value: [OUTDOOR], modifier: "INCLUDES_ALL", depth: 0 } } })).findScenes as { count: number; scenes: { tags: { id: string }[] }[] };
  if (process.env.SEARCH_TIMES) console.log(`Tag by title: ${Date.now() - start} ms, ${page.scenes.length} of ${page.count}, ${JSON.stringify(w.asked)}`);
  assert.deepEqual([page.scenes.length, page.count], [40, 801]);
  assert.equal(page.scenes[0]!.tags[0]!.id, OUTDOOR);
  assert.deepEqual(w.asked, { QueryScenes: 1, StudioImages: 1 });
}));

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
    await assert.rejects(search(w, "Garden", 2), /PAGE_NOT_FOUND_YET/);
    assert.equal((await asks(w))[0]!.doneAt, undefined, "Background work's again");
    w.down = false;
    later(6 * 60_000);
    await onlyLookups(w);
    const [ask] = await asks(w);
    assert.ok(ask!.doneAt !== undefined && ask!.underWay === undefined && ask!.fetched! >= 4, JSON.stringify(ask));
  }));

  /** StashDB answers 503 to these requests until this is called. */
  function refusing(w: World, refused: (r: HostFetchRequest) => boolean | undefined): () => void {
    const http = w.h.http as unknown as { fetchMany: (rs: HostFetchRequest[]) => Promise<unknown[]>; fetch: (r: HostFetchRequest) => Promise<unknown> };
    const { fetchMany, fetch } = http;
    const answer = { status: 503, headers: {}, body: "" };
    http.fetch = async (r) => (refused(r) ? answer : fetch(r));
    http.fetchMany = async (rs) => {
      const sent = rs.filter((r) => !refused(r));
      const got = sent.length > 0 ? await fetchMany(sent) : [];
      return rs.map((r) => (refused(r) ? answer : got.shift()!));
    };
    return () => Object.assign(http, { fetchMany, fetch });
  }

  /** 100 Scenes StashDB has none of, 17 of ThePornDB's second page dated ahead, so a page of 40 takes its third; the first page kept in part. */
  async function partKept() {
    const w = install(Array.from({ length: 100 }, (_, i) => both("Garden", i + 1, i + 1, i >= 25 && i < 42 ? "2027-06-01" : "2026-12-10")));
    w.db.scenes = w.db.scenes.filter((s) => s.title === "Shed");
    const mend = refusing(w, (r) => r.body?.includes("query StudiosLike(") && /plot%(1[1-9]|2)/.test(r.body));
    await search(w, "Garden");
    mend();
    w.stashdbMs = 1_500;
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
    w.hangs = "PerformersByName";
    const first = await search(w, "Garden");
    assert.ok(unpaired() > 0, "some were not asked about");
    assert.equal(first.scenes.length, held(w, "Garden").length, "listed all the same");
    w.hangs = "";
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
  const refusesPerformers = (w: World, person = "") => void refusing(w, (r) => r.body?.includes("query PerformersByName(") && r.body.includes(person));
  for (const [who, person] of [["one Performer", "Person 03"], ["any Performer", ""]] as const) {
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

/** A source's asks as they are kept, and ThePornDB's. */
const asksOf = async (w: World, source: string) => Promise.all((await w.h.kv.list(`${ASK_PREFIX}${source}/`)).map(async (k) => JSON.parse((await w.h.kv.get(k))!) as AskRecord));
const asks = (w: World) => asksOf(w, "theporndb");

/** Background work's lookups of ThePornDB alone, stepped until done or put off for longer than its pace. */
async function onlyLookups(w: World) {
  for (let i = 0; i < 50; i++) {
    const step = await thePornDBStep(w.h, Date.now());
    if (step.done || (step.continueInMs ?? 0) > 60_000) return;
    later(Math.max(3_000, step.continueInMs ?? 0));
  }
  assert.fail("the lookups never ended");
}
