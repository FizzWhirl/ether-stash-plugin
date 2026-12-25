// Both keys: a list scrolled as StashFlow scrolls it goes to its end, in order, each Scene once (#208).
// StashFlow takes a page that is not full for the last, and keeps its place when one is an error.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { openAsks } from "../src/lookups/lookups.ts";
import { handle } from "../src/plugin.ts";
import { stashDbLookups } from "../src/stashdb/lookups.ts";
import { groupWorld, later, leftOutSearchWorld, mixedSearchWorld, ROOFTOP, searchWorld, studioId, T0, tagWorld, type World } from "../src/testing/both-sources.ts";
import { runBackgroundWork, STASH_GRAPHQL, withClock } from "../src/testing/theporndb-install.ts";

const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id title date } } }";
interface Row { id: string; title: string; date: string }
interface Page { count: number; scenes: Row[]; code?: string; took: number; stashdb: number; theporndb: number }

const SIZE = 40;
async function ask(w: World, page: number, filter: object, criteria: object = {}): Promise<Page> {
  w.asked = {};
  const start = Date.now();
  const variables = { filter: { page, per_page: SIZE, sort: "date", direction: "DESC", ...filter }, scene_filter: criteria };
  const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12" }, body: JSON.stringify({ operationName: "FindScenes", query: SCENES, variables }) }, w.h);
  const body = (typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { data?: { findScenes: Page }; errors?: { extensions?: { code: string } }[] };
  const { ThePornDB: theporndb = 0, ...stashdb } = w.asked;
  const got = { count: 0, scenes: [], ...body.data?.findScenes, ...(body.errors ? { code: body.errors[0]!.extensions?.code ?? "?" } : {}), took: Date.now() - start, theporndb, stashdb: Object.values(stashdb).reduce((a, b) => a + b, 0) };
  if (process.env.SEARCH_TIMES) console.log(`p${page}: ${got.took} ms, ${got.scenes.length} of ${got.count} ${got.code ?? ""}, ${got.scenes.filter((s) => s.id.startsWith("tpdb-")).length} ThePornDB's, ThePornDB ${theporndb}, StashDB ${got.stashdb} ${JSON.stringify(stashdb)} ${got.scenes[0]?.date} ${got.scenes.at(-1)?.date}`);
  return got;
}

/** Scrolls as StashFlow does: a page that says it is not found yet is asked again as the Viewer scrolls on. */
async function scroll(w: World, filter: object, criteria: object = {}, most = 60) {
  const pages: Page[] = [];
  let notYet = 0;
  for (let page = 1; page <= most; ) {
    const got = await ask(w, page, filter, criteria);
    assert.ok(got.took <= 13_000, `page ${page}: ${got.took} ms`);
    later(3_000);
    if (got.code) {
      assert.equal(got.code, "PAGE_NOT_FOUND_YET");
      assert.ok(page > 1 && ++notYet < 40, `page ${page} never comes`);
      continue;
    }
    pages.push(got);
    if (got.scenes.length < SIZE) break;
    page++;
  }
  return { pages, rows: pages.flatMap((p) => p.scenes), notYet };
}

function inOrder(rows: Row[]) {
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, "each Scene once");
  assert.deepEqual(rows.map((r) => r.date), rows.map((r) => r.date).sort().reverse(), "newest first");
}
const titles = (rows: { title?: string | null }[]) => rows.map((r) => r.title).sort();

describe("both keys: a list scrolled to its end", () => {
  it("lists a Studio's sub-Studios' Scenes in their places, as StashDB counts them", withClock(T0, async () => {
    const w = groupWorld();
    const { pages, rows, notYet } = await scroll(w, {}, { studios: { value: [studioId(1)], modifier: "INCLUDES", depth: null } });
    inOrder(rows);
    assert.deepEqual(titles(rows), titles(w.db.scenes));
    assert.deepEqual([pages[0]!.count, pages.at(-1)!.count, notYet], [400, 400, 0]);
  }));

  const rooftop = { tags: { value: [ROOFTOP.id], modifier: "INCLUDES_ALL", depth: 0 } };
  it("lists ThePornDB's Scenes of a Tag on every page, where their day puts them, and the same when a page is asked again", withClock(T0, async () => {
    const w = tagWorld();
    const { pages, rows, notYet } = await scroll(w, {}, rooftop, 8);
    inOrder(rows);
    assert.equal(pages.length, 8);
    assert.equal(notYet, 0);
    const last = rows.at(-1)!.date;
    const newer = [...w.db.scenes, ...w.tpdb.scenes].filter((s) => ("release_date" in s ? s.release_date! : s.date!) > last);
    const listed = new Set(rows.map((r) => r.title));
    assert.deepEqual(newer.map((s) => s.title).filter((title) => !listed.has(title!)), [], "none of the days passed left out");
    for (const page of [2, 3, 4]) assert.deepEqual((await ask(w, page, {}, rooftop)).scenes, pages[page - 1]!.scenes, `page ${page} again`);
  }));

  it("goes on with a search while either source finds Scenes that answer it", withClock(T0, async () => {
    const w = searchWorld();
    const { rows, pages } = await scroll(w, { q: "Harbour Light" });
    assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, "each Scene once");
    assert.deepEqual(new Set(titles(rows)), new Set(titles([...w.db.scenes, ...w.tpdb.scenes].filter((s) => s.title!.startsWith("Harbour Light") && !s.title!.includes("Again")))));
    assert.equal(pages.at(-1)!.count, rows.length);
  }));

  it("goes on with the words as typed where the Scenes of the Tag they name run out, on whichever page that is", withClock(T0, async () => {
    const w = searchWorld(120, 0, 60);
    // As "office desk" is the Tag Desk: more of its Scenes than a page, fewer than two.
    w.db.tagAliases = { Lamplit: ["Harbour Light"] };
    for (const s of w.db.scenes.filter((s) => s.title!.startsWith("Harbour Light")).slice(0, 50)) s.tags = [{ id: ROOFTOP.id.replace(/71$/, "72"), name: "Lamplit" }];
    const { rows, notYet } = await scroll(w, { q: "Harbour Light" });
    assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, "each Scene once");
    assert.equal(rows.length, 180);
    assert.ok(notYet <= 1, `${notYet} pages not found yet`);
  }));

  it("ends a search that is a Performer's name where their Scenes do, though the sources find more by the words", withClock(T0, async () => {
    const w = searchWorld(50, 0, 0);
    const jane = { id: "5b0c2b1e-0000-4000-8000-000000000001", name: "Harbour Light", disambiguation: null, gender: "FEMALE" };
    for (const s of w.db.scenes.filter((s) => s.title!.startsWith("Harbour Light"))) Object.assign(s, { performers: [{ as: null, performer: jane }], title: s.title!.replace("Harbour Light", "Quay") });
    const { rows, notYet } = await scroll(w, { q: "Harbour Light" });
    assert.ok(rows.length >= 50 && rows.length <= 100, `${rows.length}`);
    assert.ok(notYet <= 1, `${notYet} pages not found yet`);
  }));

  it("goes on with a search Background work read the start of", withClock(T0, async () => {
    const w = searchWorld();
    await ask(w, 1, { q: "Harbour Light" });
    await runBackgroundWork(w);
    const { rows } = await scroll(w, { q: "Harbour Light" });
    assert.equal(rows.length, 110);
  }));

  it("says a page is not found yet when its source does not answer, and goes on when it does", withClock(T0, async () => {
    const w = searchWorld();
    const first = await ask(w, 1, { q: "Harbour Light" });
    assert.equal(first.scenes.length, SIZE);
    later(3_000);
    w.down = true;
    w.tpdb.down = "no answer";
    const codes: (string | undefined)[] = [];
    for (let page = 2; page <= 4 && codes.at(-1) === undefined; page++) codes.push((await ask(w, page, { q: "Harbour Light" })).code);
    assert.equal(codes.at(-1), "PAGE_NOT_FOUND_YET", "never a short page");
    w.down = false;
    w.tpdb.down = null;
    later(20_000);
    const { rows } = await scroll(w, { q: "Harbour Light" });
    assert.equal(rows.length, 110);
  }));

  it("lists a search newest first from its first page to its last, counted from the first", withClock(T0, async () => {
    const w = mixedSearchWorld();
    const { pages, rows, notYet } = await scroll(w, { q: "Harbour Light" });
    inOrder(rows);
    assert.deepEqual(titles(rows), titles([...w.db.scenes, ...w.tpdb.scenes].filter((s) => s.title!.startsWith("Harbour Light"))));
    assert.equal(rows.filter((r) => r.id.startsWith("tpdb-")).length, 3, "ThePornDB's in their places");
    assert.equal(notYet, 0);
    // Of ThePornDB's 700 the first page read a few, which say how many of the rest to count.
    assert.ok(pages.every((p, i) => p.count >= 690 && p.count <= (i === 0 ? 730 : 693)), `counts ${pages.map((p) => p.count)}`);
    assert.ok(pages[0]!.took <= 10_000, `page 1: ${pages[0]!.took} ms`);
  }));

  it("finds each page of a big search at once though What to import leaves most of ThePornDB's Scenes out, and counts it alike when opened again", withClock(T0, async () => {
    const w = leftOutSearchWorld();
    const { pages, rows, notYet } = await scroll(w, { q: "Harbour Light" }, {}, 8);
    inOrder(rows);
    assert.deepEqual([pages.length, notYet], [8, 0]);
    const again = await ask(w, 1, { q: "Harbour Light" });
    // 220 of StashDB's and 774 of ThePornDB's.
    for (const count of [...pages.map((p) => p.count), again.count]) assert.ok(count >= 990 && count <= 1_000, `${count}`);
  }));

  it("has Background work read a search's pages as the Viewer's request does: of the same Scenes, newest first", withClock(T0, async () => {
    const w = leftOutSearchWorld();
    // Its Performers are not asked about in the request, so Background work reads those pages once more.
    w.hangs = "PerformersByName";
    await ask(w, 1, { q: "Harbour Light" });
    w.hangs = "";
    const urls: string[] = [];
    const fetch = w.tpdb.fetch.bind(w.tpdb);
    w.tpdb.fetch = (r) => {
      urls.push(decodeURIComponent(r.url));
      return fetch(r);
    };
    await runBackgroundWork(w);
    const read = urls.filter((url) => /\/scenes(\/|\?q=)/.test(url));
    assert.ok(read.length > 0, "some were left");
    assert.deepEqual(read.filter((url) => !url.includes("performer_genders[Female]=1") || !url.includes("orderBy=recently_released")), []);
  }));

  it("reads on past a page of ThePornDB's without a Scene that answers the words", withClock(T0, async () => {
    const w = mixedSearchWorld();
    // ThePornDB's best 25 have one of the words only; those with both come next.
    const found = [...w.tpdb.scenes.slice(3, 33), ...w.tpdb.scenes.slice(0, 3)];
    const fetch = w.tpdb.fetch.bind(w.tpdb);
    w.tpdb.anyWord = false;
    w.tpdb.fetch = (r) => {
      const url = new URL(r.url);
      if (!url.searchParams.get("q")) return fetch(r);
      const page = Number(url.searchParams.get("page") ?? 1);
      return Promise.resolve({ status: 200, headers: {}, body: JSON.stringify({ data: found.slice((page - 1) * 25, page * 25), meta: { total: found.length, last_page: 2 } }) });
    };
    const { rows } = await scroll(w, { q: "Harbour Light" });
    assert.equal(rows.filter((r) => r.id.startsWith("tpdb-")).length, 3);
    assert.equal(new Set(rows.map((r) => r.id)).size, 693);
  }));

  it("reads the rest of StashDB's answer on the next page when a part of it did not come", withClock(T0, async () => {
    const w = mixedSearchWorld();
    const whole = w.db.searchScenePage!;
    let fails = true;
    w.db.searchScenePage = async (term, page, size) => (fails && page > 4 ? Promise.reject(new Error("busy")) : whole(term, page, size));
    const first = await ask(w, 1, { q: "Harbour Light" });
    assert.equal(first.scenes.length, SIZE);
    fails = false;
    later(11_000);
    const { rows } = await scroll(w, { q: "Harbour Light" });
    inOrder(rows);
    assert.equal(rows.length, 693);
  }));

  it("lists a search narrowed by a filter newest first", withClock(T0, async () => {
    const w = mixedSearchWorld();
    const { rows } = await scroll(w, { q: "Harbour Light" }, rooftop);
    inOrder(rows);
    assert.equal(rows.length, 345 + 3);
  }));

  it("asks StashDB six times at most for a page of a Tag of many Studios, after its first", withClock(T0, async () => {
    const { pages } = await scroll(tagWorld(), {}, rooftop, 8);
    const asked = pages.slice(1).map((p) => p.stashdb);
    assert.ok(Math.max(...asked) <= 6, `${asked}`);
  }));

  it("shows ThePornDB's Scenes though StashDB never answers a request about many, and asks about fewer at once for a day", withClock(T0, async () => {
    const w = tagWorld();
    w.hangsOver = { StudioScenesOn: 24, PerformersByName: 12 };
    const first = await ask(w, 1, {}, rooftop);
    assert.ok(first.scenes.some((s) => s.id.startsWith("tpdb-")), "in the first answer");
    assert.ok(first.took <= 13_000, `${first.took} ms`);
    later(60_000);
    const second = await ask(w, 2, {}, rooftop);
    assert.ok(second.scenes.length === SIZE && second.took < 6_000, `${second.scenes.length} in ${second.took} ms: no large request tried`);
  }));

  it("has Background work go on first with the list a Viewer scrolls now", withClock(T0, async () => {
    const w = mixedSearchWorld();
    const open = async () => (await openAsks(w.h, stashDbLookups, Date.now())).map(({ record: { ask } }) => (ask.kind === "search" ? ask.term : ask.kind));
    await ask(w, 1, {}, rooftop);
    later(3_000);
    await ask(w, 1, { q: "Harbour Light" });
    assert.deepEqual(await open(), ["Harbour Light", "tag"]);
    later(60_000);
    await ask(w, 2, {}, rooftop);
    await ask(w, 3, {}, rooftop);
    await ask(w, 4, {}, rooftop);
    assert.deepEqual(await open(), ["tag", "Harbour Light"]);
  }));
});
