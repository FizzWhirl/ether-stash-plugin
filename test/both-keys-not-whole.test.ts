// Both keys, StashDB not whole (docs/stashdb-scopes/spec.md, "Both keys, StashDB not whole"; ticket
// #63): a search, and a StashDB Studio's page, ask StashDB first and ThePornDB in the time left,
// within the Viewer's request. ThePornDB's results StashDB holds show as StashDB's Scene; a Studio's
// ThePornDB twin adds only its extras, and only where ThePornDB clearly has more. Out of time after
// StashDB, ThePornDB's ask is Background work's. Driven as Ether drives it, through `handle`, with
// both fakes answering over the host's HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import type { StashPerformerRef, StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;

/** ThePornDB spells the Studio without the space; StashDB with it. The same site address pairs them. */
const site: TpdbSite = { uuid: tpdbUuid(30247, 1), id: 30247, parent_id: null, network_id: null, name: "OnlyBBC", url: "https://onlybbc.com" };
const sisi: TpdbPerformer = { id: tpdbUuid(7, 2), _id: 7, name: "Sisi Rose", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };
const BBC = "5b0c2b1e-0000-4000-8000-0000000000bb";
const stashStudio = { id: BBC, name: "Only BBC", parent: null };
const sisiRef: StashPerformerRef = { id: "5b0c2b1e-0000-4000-8000-00000000515a", name: "Sisi Rose", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] };

/** Day `d` of 2026, `YYYY-MM-DD`: day 1 is 2026-01-01. */
const day = (d: number) => new Date(Date.UTC(2026, 0, d)).toISOString().slice(0, 10);
/** Days 290 to 299 are "Moonlit", for a search; the rest plain. */
const title = (d: number) => `${d >= 290 && d <= 299 ? "Moonlit " : ""}Day ${String(d).padStart(3, "0")}`;

function tpdb(d: number): TpdbScene {
  return {
    ...tpdbScene(d, day(d), T0 - DAY),
    title: title(d),
    created: `${day(d)}T12:00:00.000000Z`,
    site,
    performers: [{ id: tpdbUuid(1000 + d, 3), _id: 1000 + d, name: "Sisi Rose", parent: sisi }],
    tags: d % 3 === 0 ? [outdoor, rare] : [outdoor],
    duration: 1800,
  };
}

function stash(d: number): StashScene {
  return { ...FakeStashDB.scene(d, T0 - 5 * DAY), title: title(d), release_date: day(d), duration: 1800, studio: stashStudio, performers: [{ as: null, performer: sisiRef }], tags: [{ id: OUTDOOR, name: "Outdoor" }] };
}

/** A Tag both sources have, ThePornDB spelling it lower-case; and one only ThePornDB has, on what StashDB lacks. */
const OUTDOOR = "5b0c2b1e-0000-4000-8000-00000000d00d";
const outdoor = { id: 70, uuid: tpdbUuid(70, 4), name: "outdoor" };
const rare = { id: 71, uuid: tpdbUuid(71, 4), name: "Rare Thing" };

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
/** ThePornDB has days 1–300; StashDB lacks every third of them (200 of 300). */
const STASHDB_DAYS = range(1, 300).filter((d) => d % 3 !== 0);

/**
 * Both keys, StashDB's Scope Recent days only with no days (nothing held: every Scene is looked up),
 * the two fakes answering over the host's HTTP in one log. StashDB's lookup pages take
 * `stashdbSlowMs` on the mocked clock, and fail past a request's `timeoutMs`, as Ether's fetch does.
 */
async function install() {
  const tp = new FakeThePornDB(() => Date.now());
  tp.scenes = range(1, 300).map(tpdb);
  tp.sites = [site];
  tp.performers = [sisi];
  tp.tags = [outdoor, rare];
  const db = new FakeStashDB();
  db.scenes = STASHDB_DAYS.map(stash);
  db.details.studio = (s) => (s.id === BBC ? { urls: [{ url: "https://www.onlybbc.com/" }] } : {});
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "recent", recentDays: 0 }) };
  const wire = stashdbFetch(db);
  const log: string[] = [];
  const w = { h, tpdb: tp, db, log, stashdbSlowMs: 0 };
  (h as unknown as { http: unknown }).http = httpOf(async (request: HostFetchRequest) => {
    if (request.url.startsWith("https://api.theporndb.net/")) {
      log.push(`theporndb ${request.url}`);
      return tp.fetch(request);
    }
    const { query, variables } = JSON.parse(request.body ?? "{}") as { query: string; variables?: { page?: number } };
    const operation = /^query (\w+)/.exec(query)?.[1] ?? "";
    log.push(`stashdb ${operation}`);
    // The lookup's own pages: a Studio's, and a search's, of which those asked together take as long as one.
    if (((operation === "SearchedScenes" && variables?.page === 1) || operation === "QueryScenes") && w.stashdbSlowMs > 0) {
      mock.timers.setTime(Date.now() + w.stashdbSlowMs);
      if (request.timeoutMs !== undefined && w.stashdbSlowMs > request.timeoutMs) throw new Error("context deadline exceeded");
    }
    return wire(request);
  });
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  return w;
}
type Install = Awaited<ReturnType<typeof install>>;

const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id title date } } }";
type Found = { count: number; scenes: { id: string; title: string; date: string }[] };
const findScenes = async (w: Install, filter: Record<string, unknown>, sceneFilter: Record<string, unknown> = {}) =>
  (await stashGraphQL(w, "FindScenes", SCENES, { filter, scene_filter: sceneFilter })).findScenes as Found;
const search = (w: Install, q: string) => findScenes(w, { q, page: 1, per_page: 40 });
/** StashFlow's Studio page: 30 a page, newest first. */
const studioPage = (w: Install, page = 1) => findScenes(w, { page, per_page: 30, sort: "date", direction: "DESC" }, { studios: { value: [BBC], modifier: "INCLUDES", depth: 0 } });
const fromThePornDB = (s: { id: string }) => s.id.startsWith("tpdb-");
const titles = (found: Found) => found.scenes.map((s) => s.title);

describe("both keys, StashDB not whole: a search", () => {
  it("shows each Scene once, StashDB's Scene where StashDB has it, StashDB asked first", withClock(T0, async () => {
    const w = await install();
    const found = await search(w, "Moonlit");
    assert.deepEqual([...titles(found)].sort(), range(290, 299).map(title), "the ten Moonlit Scenes, each once");
    for (const s of found.scenes) {
      const d = Number(s.title.slice(-3));
      assert.equal(fromThePornDB(s), d % 3 === 0, `${s.title}: ${d % 3 === 0 ? "ThePornDB's, StashDB lacks it" : "StashDB's"}`);
    }
    const stashdbAt = w.log.findIndex((l) => l === "stashdb SearchedScenes");
    const tpdbAt = w.log.findIndex((l) => l.startsWith("theporndb") && l.includes("q=Moonlit"));
    assert.ok(stashdbAt >= 0 && tpdbAt > stashdbAt, "StashDB searched, then ThePornDB");
  }));

  it("holds ThePornDB's Scenes back for Background work when StashDB answers too slowly to check them, and still answers in time", withClock(T0, async () => {
    const w = await install();
    w.stashdbSlowMs = 10_500;
    const start = Date.now();
    const found = await search(w, "Moonlit");
    assert.ok(Date.now() - start <= 13_000, `answered in ${Date.now() - start} ms, within StashFlow's 15 s`);
    assert.equal(found.scenes.length, 7, "StashDB's Scenes");
    assert.ok(found.scenes.every((s) => !fromThePornDB(s)));
    assert.equal(w.log.filter((l) => l.startsWith("theporndb") && l.includes("q=Moonlit")).length, 1, "ThePornDB asked once, beside StashDB");

    w.stashdbSlowMs = 0;
    await runBackgroundWork(w);
    mock.timers.setTime(Date.now() + 60_000);
    const later = await search(w, "Moonlit");
    assert.deepEqual([...titles(later)].sort(), range(290, 299).map(title), "Background work kept ThePornDB's three");
  }));

  /** ThePornDB alone has the two "Crimson Velvet"; StashDB's search answers, as stash-box's does, with Scenes that have one of the words. */
  const crimson = async () => {
    const w = await install();
    w.tpdb.scenes.push(...[301, 302].map((d) => ({ ...tpdb(d), title: `Crimson Velvet ${d}` })));
    w.db.scenes.push(...range(303, 340).map((d) => ({ ...stash(d), title: `Crimson Day ${d}` })));
    return w;
  };
  const CRIMSON = ["Crimson Velvet 301", "Crimson Velvet 302"];

  it("asks ThePornDB in the first answer too when StashDB's took long and nothing held answers the search", withClock(T0, async () => {
    const w = await crimson();
    w.stashdbSlowMs = 4_700;
    const start = Date.now();
    const first = await search(w, "Crimson Velvet");
    assert.deepEqual([...titles(first)].sort(), CRIMSON);
    assert.ok(Date.now() - start <= 13_000, `answered in ${Date.now() - start} ms, within StashFlow's 15 s`);
  }));

  it("writes each Scene of a new search once, and asks StashDB for the search once", withClock(T0, async () => {
    const w = await crimson();
    w.stashdbSlowMs = 4_700;
    const written: string[] = [];
    const upsert = w.h.kinds.upsert.bind(w.h.kinds);
    (w.h.kinds as { upsert: typeof upsert }).upsert = (kind, items) => (written.push(...items.map((i) => i.id)), upsert(kind, items));
    await search(w, "Crimson Velvet");
    assert.equal(written.length, 2, "ThePornDB's two, and none of StashDB's 38 with one of the words");
    assert.equal(new Set(written).size, written.length);
    assert.equal(w.log.filter((l) => l === "stashdb SearchedScenes").length, 4, "its first four pages, each once");
  }));

  it("still answers in time when StashDB took so long that ThePornDB's Scenes cannot be checked, and shows its Scenes when asked again", withClock(T0, async () => {
    const w = await crimson();
    w.stashdbSlowMs = 10_800;
    const start = Date.now();
    assert.deepEqual(titles(await search(w, "Crimson Velvet")), []);
    assert.ok(Date.now() - start <= 13_000);
    w.stashdbSlowMs = 0;
    mock.timers.setTime(Date.now() + 1_000);
    assert.deepEqual([...titles(await search(w, "Crimson Velvet"))].sort(), CRIMSON, "the empty answer is not kept as the search's");
  }));

  it("asks ThePornDB in the first answer too when StashDB's took long and only a few Scenes answer the search", withClock(T0, async () => {
    const w = await install();
    w.stashdbSlowMs = 4_700;
    assert.deepEqual([...titles(await search(w, "Moonlit"))].sort(), range(290, 299).map(title), "StashDB's seven and ThePornDB's three");
  }));

  it("asks ThePornDB in the first answer too when ten of StashDB's Scenes answer, short of a page", withClock(T0, async () => {
    const w = await crimson();
    w.db.scenes = w.db.scenes.filter((s) => !s.title!.startsWith("Crimson") || Number(s.title!.slice(-3)) <= 312);
    w.stashdbSlowMs = 4_700;
    const start = Date.now();
    assert.equal((await search(w, "Crimson Day")).scenes.length, 10, "StashDB's Scenes");
    assert.ok(Date.now() - start <= 8_000);
    assert.equal(w.log.filter((l) => l.startsWith("theporndb") && l.includes("q=Crimson")).length, 1);
  }));
});

describe("both keys, StashDB not whole: a StashDB Studio's page", () => {
  it("shows the extras of a twin ThePornDB clearly has more of in date order among StashDB's, counted with StashDB's total", withClock(T0, async () => {
    const w = await install();
    // A search that keeps one of the Studio's Scenes from both pairs the two Studios.
    await search(w, "Moonlit");
    mock.timers.setTime(Date.now() + 60_000);

    const first = await studioPage(w);
    assert.deepEqual(titles(first), range(271, 300).reverse().map(title), "the newest 30 of both, in date order");
    assert.equal(new Set(first.scenes.map((s) => s.id)).size, 30, "no Scene twice");
    for (const s of first.scenes) assert.equal(fromThePornDB(s), Number(s.title.slice(-3)) % 3 === 0, `${s.title}: only what StashDB lacks is ThePornDB's`);
    // StashDB's 200, and the 17 extras kept from ThePornDB's newest 50 (days 252, 255, … 300).
    assert.equal(first.count, 200 + 17, "StashDB's total plus the ThePornDB extras kept");

    mock.timers.setTime(Date.now() + 3_000);
    const second = await studioPage(w, 2);
    assert.deepEqual(titles(second), range(241, 270).reverse().map(title), "the next page in order, with its extras");
  }));
});

/** StashFlow's Tag page: 30 a page, newest first. */
const tagPage = (w: Install, tag: string, page = 1) => findScenes(w, { page, per_page: 30, sort: "date", direction: "DESC" }, { tags: { value: [tag], modifier: "INCLUDES_ALL", depth: 0 } });

describe("both keys, StashDB not whole: a Tag's page", () => {
  it("shows a paired Tag's Scenes of both sources in date order, each once, counted with StashDB's total", withClock(T0, async () => {
    const w = await install();
    const first = await tagPage(w, OUTDOOR);
    assert.deepEqual(titles(first), range(271, 300).reverse().map(title), "the newest 30 of both, in date order");
    assert.equal(new Set(first.scenes.map((s) => s.id)).size, 30, "no Scene twice");
    for (const s of first.scenes) assert.equal(fromThePornDB(s), Number(s.title.slice(-3)) % 3 === 0, `${s.title}: only what StashDB lacks is ThePornDB's`);
    // StashDB's 200, and the 17 extras kept from ThePornDB's newest 50 (days 252, 255, … 300).
    assert.equal(first.count, 200 + 17, "StashDB's total plus the ThePornDB extras kept");
    const stashdbAt = w.log.findIndex((l) => l === "stashdb QueryScenes");
    const tpdbAt = w.log.findIndex((l) => l.startsWith("theporndb") && l.includes("/scenes?") && l.includes(encodeURIComponent("tags[70]")));
    assert.ok(stashdbAt >= 0 && tpdbAt > stashdbAt, "StashDB asked, then ThePornDB by its paired Tag");

    mock.timers.setTime(Date.now() + 3_000);
    const second = await tagPage(w, OUTDOOR, 2);
    assert.deepEqual(titles(second), range(241, 270).reverse().map(title), "the next page in order, with its extras");
    const lookUps = w.log.filter((l) => l.startsWith("theporndb https://api.theporndb.net/tags?"));
    assert.deepEqual(lookUps, ["theporndb https://api.theporndb.net/tags?q=Outdoor"], "ThePornDB's Tag looked up by StashDB's name once, its number kept");
  }));

  it("asks ThePornDB alone for a Tag only ThePornDB has", withClock(T0, async () => {
    const w = await install();
    // A search keeps Scenes of the Tag (days 291, 294, 297: what StashDB lacks), so a Viewer can open it.
    await search(w, "Moonlit");
    mock.timers.setTime(Date.now() + 60_000);
    const asked = w.log.length;
    const found = await tagPage(w, `tpdb-${rare.uuid}`);
    assert.deepEqual(titles(found), range(1, 100).map((i) => 303 - 3 * i).slice(0, 30).map(title), "ThePornDB's newest 30 of the Tag");
    assert.equal(found.count, 100, "ThePornDB's count of the Tag's Scenes");
    assert.ok(!w.log.slice(asked).includes("stashdb QueryScenes"), "StashDB not asked for the Tag's Scenes");
  }));
});
