// Both keys, a StashDB Studio's or Performer's Scene list in StashFlow (the Owner's decision of
// 2026-12-19, "Cheaper"): its paired ThePornDB twin's Scenes are fetched within the Viewer's request,
// as a ThePornDB Studio's list is, but only where ThePornDB clearly has more Scenes of it than
// StashDB. That is asked once (a ThePornDB page of 1 for its total, and StashDB's count) and
// remembered for a month. Driven as Ether drives it, through `handle`, with both fakes answering
// over the host's HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { NO_FILTERS } from "../src/catalogue/filters.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { handle } from "../src/plugin.ts";
import type { StashPerformerRef, StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { STASH_GRAPHQL, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { writePair } from "../src/theporndb/performer-pair-store.ts";
import { clearlyMore, VERDICT_AGAIN_MS } from "../src/theporndb/stashdb-lists.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;

/** ThePornDB spells the Studio without the space; StashDB with it. The same site address pairs them. */
const site: TpdbSite = { uuid: tpdbUuid(30247, 1), id: 30247, parent_id: null, network_id: null, name: "OnlyBBC", url: "https://onlybbc.com" };
const sisi: TpdbPerformer = { id: tpdbUuid(7, 2), _id: 7, name: "Sisi Rose", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };
const BBC = "5b0c2b1e-0000-4000-8000-0000000000bb";
const SISI = "5b0c2b1e-0000-4000-8000-00000000515a";
const stashStudio = { id: BBC, name: "Only BBC", parent: null };
const sisiRef: StashPerformerRef = { id: SISI, name: "Sisi Rose", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] };

/** Day `d` of 2026, `YYYY-MM-DD`: day 1 is 2026-01-01. */
const day = (d: number) => new Date(Date.UTC(2026, 0, d)).toISOString().slice(0, 10);
const title = (d: number) => `Day ${String(d).padStart(3, "0")}`;

function tpdb(d: number): TpdbScene {
  return {
    ...tpdbScene(d, day(d), T0 - DAY),
    title: title(d),
    created: `${day(d)}T12:00:00.000000Z`,
    site,
    performers: [{ id: tpdbUuid(1000 + d, 3), _id: 1000 + d, name: "Sisi Rose", parent: sisi }],
    duration: 1800,
  };
}

function stash(d: number): StashScene {
  return { ...FakeStashDB.scene(d, T0 - 5 * DAY), title: title(d), release_date: day(d), duration: 1800, studio: stashStudio, performers: [{ as: null, performer: sisiRef }] };
}

/**
 * Both keys, StashDB's Scenes of Only BBC (`held` days) in the Catalogue as its sync imports them,
 * and ThePornDB's (`listed` days), the Studio paired by a Viewer's search that kept one of them.
 */
async function install(held: number[], listed: number[], settings: Record<string, unknown> = {}) {
  const tp = new FakeThePornDB(() => Date.now());
  tp.scenes = listed.map(tpdb);
  tp.sites = [site];
  tp.performers = [sisi];
  const db = new FakeStashDB();
  db.scenes = held.map(stash);
  db.details.studio = (s) => (s.id === BBC ? { urls: [{ url: "https://www.onlybbc.com/" }] } : {});
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, theporndbRecentDays: 0, ...settings }) };
  const stashdb = stashdbFetch(db);
  const stashdbAsked: HostFetchRequest[] = [];
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => {
    if (request.url.startsWith("https://api.theporndb.net/")) return tp.fetch(request);
    stashdbAsked.push(request);
    return stashdb(request);
  });
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  await h.kinds!.upsert(KIND, db.scenes.map((sc) => sceneToItem(sc, false, NO_FILTERS)));
  return { h, tpdb: tp, db, stashdbAsked };
}
type Install = Awaited<ReturnType<typeof install>>;

const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id title date } } }";
type Found = { count: number; scenes: { id: string; title: string; date: string }[] };
async function findScenes(w: Install, filter: Record<string, unknown>, sceneFilter: Record<string, unknown> = {}): Promise<Found> {
  return (await stashGraphQL(w, "FindScenes", SCENES, { filter, scene_filter: sceneFilter })).findScenes as Found;
}
/** StashFlow's Studio page: 30 a page, newest first. */
const studioPage = (w: Install, page = 1, id = BBC) => findScenes(w, { page, per_page: 30, sort: "date", direction: "DESC" }, { studios: { value: [id], modifier: "INCLUDES", depth: 0 } });
const performerPage = (w: Install, page = 1) => findScenes(w, { page, per_page: 30, sort: "date", direction: "DESC" }, { performers: { value: [SISI], modifier: "INCLUDES" } });

/** A Viewer's search that keeps the Studio's newest ThePornDB Scene, pairing the two Studios; the clock then moves on. */
async function pairBySearch(w: Install, d: number) {
  await findScenes(w, { q: title(d) });
  mock.timers.setTime(Date.now() + 60_000);
}

const totalsAsked = (w: Install) => w.tpdb.received.filter((r) => /[?&]per_page=1(&|$)/.test(r.url)).length;
const pagesAsked = (w: Install) => w.tpdb.received.filter((r) => r.url.includes("/scenes?") && /[?&]per_page=25(&|$)/.test(r.url) && r.url.includes("site_id=")).length;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const days = (found: Found) => found.scenes.map((s) => s.title);

describe("both keys: a StashDB Studio's page with its ThePornDB twin's extra Scenes", () => {
  it("shows the Scenes ThePornDB has and StashDB lacks among StashDB's, newest first, each once", withClock(T0, async () => {
    // Days 1–60 on ThePornDB; StashDB lacks every third day (20 of them).
    const w = await install(range(1, 60).filter((d) => d % 3 !== 0), range(1, 60));
    await pairBySearch(w, 59);
    const first = await studioPage(w);
    assert.deepEqual(days(first), range(31, 60).reverse().map(title), "the newest 30 of both, in date order");
    assert.equal(new Set(first.scenes.map((s) => s.id)).size, 30, "no Scene twice");
    assert.ok(first.scenes.filter((s) => s.title === title(59)).every((s) => !s.id.startsWith("tpdb-")), "a Scene StashDB holds is StashDB's");
    assert.ok(first.scenes.find((s) => s.title === title(60))!.id.startsWith("tpdb-"), "one it lacks is ThePornDB's");
    // StashDB's 40, and ThePornDB's extras among its newest 50 kept for the page (days 12, 15, … 60).
    assert.equal(first.count, 40 + 17, "StashDB's held count and the extras kept, never ThePornDB's total");
    mock.timers.setTime(Date.now() + 3_000);
    const second = await studioPage(w, 2);
    assert.deepEqual(days(second), range(1, 30).reverse().map(title), "the next page in order, with its extras");
  }));

  it("asks whether ThePornDB has more once, and remembers it for a month", withClock(T0, async () => {
    const w = await install(range(1, 60).filter((d) => d % 3 !== 0), range(1, 60));
    await pairBySearch(w, 59);
    await studioPage(w);
    assert.equal(totalsAsked(w), 1, "ThePornDB's total, a page of 1");
    const counted = w.stashdbAsked.filter((r) => String(r.body).includes('"parentStudio"')).length;
    assert.equal(counted, 1, "StashDB's count, a page of 1");
    // Opened again ten days on: the pages are fetched again (a day passed), the verdict is not asked.
    mock.timers.setTime(Date.now() + 10 * DAY);
    await studioPage(w);
    assert.equal(totalsAsked(w), 1);
    assert.equal(w.stashdbAsked.filter((r) => String(r.body).includes('"parentStudio"')).length, counted);
    // A month on, asked again.
    mock.timers.setTime(Date.now() + VERDICT_AGAIN_MS);
    await studioPage(w);
    assert.equal(totalsAsked(w), 2);
  }));

  it("fetches nothing more for a Studio ThePornDB has no more of than StashDB", withClock(T0, async () => {
    // StashDB lacks 19 of 200: under the floor of 20 Scenes.
    const w = await install(range(1, 200).filter((d) => d % 10 !== 0 || d > 190), range(1, 200));
    await pairBySearch(w, 199);
    const before = w.tpdb.received.length;
    const first = await studioPage(w);
    assert.equal(w.tpdb.received.length, before + 1, "the total alone");
    assert.equal(pagesAsked(w), 0, "no page of the Studio's Scenes");
    assert.ok(first.scenes.every((s) => !s.id.startsWith("tpdb-")), "StashDB's Scenes alone");
    assert.equal(first.count, 181);
    mock.timers.setTime(Date.now() + 3_000);
    await studioPage(w, 2);
    assert.equal(w.tpdb.received.length, before + 1, "nothing on the next page either");
  }));

  it("fetches nothing for a twin whose ThePornDB total is at the 10,000 cap", withClock(T0, async () => {
    const w = await install(range(1, 40), range(1, 10_050));
    await pairBySearch(w, 40);
    const before = w.tpdb.received.length;
    const first = await studioPage(w);
    assert.equal(w.tpdb.received.length, before + 1, "the total alone");
    assert.equal(pagesAsked(w), 0);
    assert.equal(w.stashdbAsked.filter((r) => String(r.body).includes('"parentStudio"')).length, 0, "StashDB is not asked to count");
    assert.deepEqual(days(first), range(11, 40).reverse().map(title), "StashDB's Scenes as before");
    mock.timers.setTime(Date.now() + 10 * DAY);
    await studioPage(w);
    assert.equal(totalsAsked(w), 1, "remembered as not known, and not asked again for a month");
  }));

  it("asks ThePornDB nothing for a StashDB Studio paired with none", withClock(T0, async () => {
    const w = await install(range(1, 40), range(1, 60));
    const OTHER = "5b0c2b1e-0000-4000-8000-0000000000cc";
    w.db.scenes.push({ ...stash(61), id: "s-other", title: "Elsewhere", studio: { id: OTHER, name: "Elsewhere Studio", parent: null } });
    await w.h.kinds!.upsert(KIND, [sceneToItem(w.db.scenes.at(-1)!, false, NO_FILTERS)]);
    // Only BBC is not paired: no keep has met it.
    assert.equal((await studioPage(w)).scenes.length, 30);
    assert.deepEqual(days(await studioPage(w, 1, OTHER)), ["Elsewhere"]);
    assert.equal(w.tpdb.received.length, 0);
  }));

  // Live, 2026-12-24 (#149): What to import left out most of a Tag's Scenes, so filling a page of 30 with the others read six pages, 13 to 16 s.
  it("reads ThePornDB's list no further back than the page shown reaches, whatever What to import leaves out of it", withClock(T0, async () => {
    const extras = range(1, 250).filter((d) => d % 4 === 0);
    const w = await install(range(1, 250).filter((d) => d % 4 !== 0), range(1, 250), { minMinutes: 10 });
    w.tpdb.scenes = w.tpdb.scenes.map((s, i) => (extras.includes(i + 1) ? s : { ...s, duration: 60 }));
    await pairBySearch(w, 248);
    assert.deepEqual(days(await studioPage(w)), range(221, 250).reverse().map(title));
    assert.equal(pagesAsked(w), 2, "to day 201: the 30th held was day 211");
    mock.timers.setTime(Date.now() + 60_000);
    await studioPage(w);
    assert.equal(pagesAsked(w), 2, "the same page again asks nothing");
    assert.deepEqual(days(await studioPage(w, 2)), range(191, 220).reverse().map(title));
  }));

  it("reads on past Scenes What to import leaves out while too few are held to fill the page", withClock(T0, async () => {
    const w = await install(range(1, 10), range(1, 120), { minMinutes: 10 });
    w.tpdb.scenes = w.tpdb.scenes.map((s, i) => (i + 1 > 70 ? { ...s, duration: 60 } : s));
    await pairBySearch(w, 70);
    assert.deepEqual(days(await studioPage(w)), range(41, 70).reverse().map(title));
  }));

  it("answers within StashFlow's 15 s with StashDB's Scenes when ThePornDB is slow, and tries again later", withClock(T0, async () => {
    const w = await install(range(1, 60).filter((d) => d % 3 !== 0), range(1, 60));
    await pairBySearch(w, 59);
    w.tpdb.slowMs = 10_000;
    const start = Date.now();
    const slow = await studioPage(w);
    assert.ok(Date.now() - start <= 8_000, "well within the answer's time");
    assert.ok(w.tpdb.received.at(-1)!.timeoutMs! <= 4_000, "each ThePornDB request 4 s at most");
    assert.ok(slow.scenes.every((s) => !s.id.startsWith("tpdb-")) && slow.scenes.length === 30, "StashDB's Scenes");
    // Ether took the next request 12 s ago: no time to ask ThePornDB.
    w.tpdb.slowMs = 0;
    mock.timers.setTime(Date.now() + 60_000);
    const asked = w.tpdb.received.length;
    const late = await studioPageArrived(w, 12_000);
    assert.equal(w.tpdb.received.length, asked, "ThePornDB is not asked");
    assert.equal(late.scenes.length, 30);
    // In time, the verdict is asked and the extras shown.
    mock.timers.setTime(Date.now() + 60_000);
    assert.equal((await studioPage(w)).scenes[0]!.title, title(60));
  }));
});

describe("both keys: a StashDB Performer's page with their ThePornDB twin's extra Scenes", () => {
  it("shows all of StashDB's while ThePornDB answers nothing from the second page on", withClock(T0, async () => {
    const w = await install(range(1, 200).filter((d) => d % 3 !== 0), range(1, 200));
    await pairBySearch(w, 199);
    const shown = days(await performerPage(w));
    assert.ok(shown.includes(title(198)), "ThePornDB's among them");
    w.tpdb.broken = () => 503;
    for (let page = 2, asks = 0; shown.length === (page - 1) * 30 && asks < 20; asks++) {
      mock.timers.setTime(Date.now() + 3_000);
      const got = await performerPage(w, page).catch(() => null);
      if (!got) continue;
      shown.push(...days(got));
      page++;
    }
    assert.deepEqual(range(1, 200).filter((d) => d % 3 !== 0 && !shown.includes(title(d))), []);
    assert.equal(new Set(shown).size, shown.length, "none twice");
  }));

  it("shows the Scenes ThePornDB has of them and StashDB lacks, newest first, each once", withClock(T0, async () => {
    const w = await install(range(1, 60).filter((d) => d % 3 !== 0), range(1, 60));
    await writePair(w.h.kv, `tpdb-${sisi.id}`, sisiRef, Date.now());
    const first = await performerPage(w);
    assert.deepEqual(days(first), range(31, 60).reverse().map(title));
    assert.equal(new Set(first.scenes.map((s) => s.id)).size, 30);
    assert.equal(totalsAsked(w), 1);
  }));
});

describe("ThePornDB clearly has more", () => {
  it("by 20 Scenes and a tenth of StashDB's count, both", () => {
    assert.equal(clearlyMore(60, 40), true);
    assert.equal(clearlyMore(59, 40), false, "19 more");
    assert.equal(clearlyMore(2_200, 2_000), true);
    assert.equal(clearlyMore(2_199, 2_000), false, "under a tenth more");
    assert.equal(clearlyMore(20, 0), true, "a Studio StashDB holds nothing of");
    assert.equal(clearlyMore(71, 71), false, "Vixen's 2026, equal on both");
  });
});

/** The Studio page sent with Ether's deadline header: the request reached Ether `agoMs` before now. */
async function studioPageArrived(w: Install, agoMs: number): Promise<Found> {
  const deadline = new Date(Math.floor((Date.now() - agoMs + 30_000) / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const variables = { filter: { page: 1, per_page: 30, sort: "date", direction: "DESC" }, scene_filter: { studios: { value: [BBC], modifier: "INCLUDES", depth: 0 } } };
  const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12", "X-Ether-Deadline": deadline }, body: JSON.stringify({ operationName: "FindScenes", query: SCENES, variables }) }, w.h);
  return ((typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { data: { findScenes: Found } }).data.findScenes;
}
