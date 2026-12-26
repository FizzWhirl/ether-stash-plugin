// Both keys (#16): a ThePornDB Performer is the StashDB Performer only on a name or alias they share
// plus one more fact: the same birthday, a shared link, or a Scene both sources hold. Otherwise
// they stay two Performers (a duplicate is better than a wrong merge). Driven as Ether drives it,
// through `handle`, with both fakes answering over the host's HTTP and the clock mocked; the rule's
// near misses are asked of the rule itself.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { NO_FILTERS } from "../src/catalogue/filters.ts";
import { ITEM_SHAPE, sceneToItem } from "../src/catalogue/item.ts";
import { STATE_KEY } from "../src/catalogue/job.ts";
import { emptyState } from "../src/catalogue/state.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, STASH_GRAPHQL, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { performerTwins, stashDbPerformerOf, writePair } from "../src/theporndb/performer-pair-store.ts";
import { FAVOURITE } from "../src/theporndb/favourites.ts";
import { wantHistory } from "../src/theporndb/history.ts";
import { handle } from "../src/plugin.ts";
import { samePerformerAcrossSources, stashDbPerformersOf, type StashDbPerformerFacts, type ThePornDBPerformerFacts } from "../src/theporndb/performer-pairs.ts";
import { ViewerState } from "../src/stash/viewer-state.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");

const site = (n: number, name: string, url: string | null): TpdbSite => ({ uuid: tpdbUuid(n, 1), id: n, parent_id: null, network_id: null, name, url });
/** A site StashDB holds too (name and address). */
const onlyBBC = site(30247, "Only BBC", "https://onlybbc.com");
/** A site StashDB does not hold. */
const solo = site(30300, "Solo Lounge", "https://sololounge.com");

const SISI = "5b0c2b1e-0000-4000-8000-00000000515e";
const BBC = "5b0c2b1e-0000-4000-8000-0000000000bb";
const stashStudio = { id: BBC, name: "Only BBC", parent: null };

/** ThePornDB's Sisi Rose; `links` as ThePornDB gives them, a site's label to an address (measured 2026-12-19). */
function sisiOnThePornDB(extras: TpdbPerformer["extras"] = {}, name = "Sisi Rose"): TpdbPerformer {
  return { id: tpdbUuid(7, 2), _id: 7, name, disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null, birthday_type: null, links: {}, ...extras } };
}

let next = 1;
function scene(title: string, date: string, on: TpdbSite, who: TpdbPerformer): TpdbScene {
  const n = next++;
  return { ...tpdbScene(n, date, T0 - 86_400_000), title, created: `${date}T12:00:00.000000Z`, site: on, performers: [{ id: tpdbUuid(1000 + n, 3), _id: 1000 + n, name: who.name, parent: who }], duration: 1800 };
}

function stashScene(n: number, title: string, date: string): StashScene {
  return {
    ...FakeStashDB.scene(n, T0 - 5 * 86_400_000),
    title,
    release_date: date,
    duration: 1800,
    studio: stashStudio,
    performers: [{ as: null, performer: { id: SISI, name: "Sisi Rose", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }],
  };
}

/**
 * Both keys: StashDB's Sisi Rose (born 1999-04-02, on X as `sisirose`) in two Only BBC Scenes, which
 * the Catalogue holds; ThePornDB's Sisi Rose (`who`) in two Solo Lounge Scenes StashDB lacks, and,
 * when `shared`, in an Only BBC Scene StashDB holds too.
 */
async function bothKeys(who: TpdbPerformer, shared = false) {
  const tpdb = new FakeThePornDB(() => Date.now());
  const soloScenes = [scene("Morning Light", "2026-12-11", solo, who), scene("Noon Light", "2026-12-13", solo, who)];
  tpdb.scenes = [...soloScenes, ...(shared ? [scene("Behind The Booty", "2026-12-10", onlyBBC, who), scene("Late Checkout", "2026-12-14", onlyBBC, who)] : [])];
  tpdb.sites = [onlyBBC, solo];
  tpdb.performers = [who];
  const db = new FakeStashDB();
  db.scenes = [stashScene(1, "Behind The Booty", "2026-12-10"), stashScene(2, "Pool Party", "2026-12-12")];
  db.details.studio = (s) => (s.id === BBC ? { urls: [{ url: "https://www.onlybbc.com/" }] } : {});
  db.details.performer = (p) => (p.id === SISI ? { birth_date: "1999-04-02", urls: [{ url: "https://x.com/SisiRose" }] } : {});
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false }) };
  const stashdb = stashdbFetch(db);
  /** The queries StashDB was sent, by operation name. */
  const asked: string[] = [];
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => {
    if (request.url.startsWith("https://api.theporndb.net/")) return tpdb.fetch(request);
    asked.push(/^query (\w+)/.exec(JSON.parse(request.body ?? "{}").query ?? "")?.[1] ?? "");
    return stashdb(request);
  });
  (h as unknown as { sources: unknown }).sources = { resolve: () => ({ candidates: [] }) };
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  await h.kinds!.upsert(KIND, db.scenes.map((sc) => sceneToItem(sc, false, NO_FILTERS)));
  // StashDB's Catalogue is built, so a Performer's Scenes are listed by id.
  await h.kv.put(STATE_KEY, JSON.stringify({ ...emptyState(), itemShape: ITEM_SHAPE }));
  return { h, tpdb, db, asked };
}

/** A Viewer favours a ThePornDB Studio, and Background work walks its history. */
async function favouriteAndWalk(w: { h: MemoryHost }, studio: TpdbSite) {
  await stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: `tpdb-${studio.uuid}`, favorite: true });
  await runBackgroundWork(w);
}

/** A Performer's page in StashFlow: their Scenes, each with the Performers it names. */
async function performerPage(w: { h: MemoryHost }, id: string) {
  const data = await stashGraphQL(w, "FindScenes", "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id title performers { id name } } } }", {
    filter: { page: 1, per_page: 40, sort: "title", direction: "ASC" },
    scene_filter: { performers: { value: [id], modifier: "INCLUDES" } },
  });
  const scenes = (data.findScenes as { scenes: { title: string; performers: { id: string }[] }[] }).scenes;
  return { titles: scenes.map((s) => s.title).sort(), performers: new Set(scenes.flatMap((s) => s.performers.map((p) => p.id))) };
}

const tpdbSisi = `tpdb-${tpdbUuid(7, 2)}`;

const STAR = "mutation UpdatePerformerFavorite($id: ID!, $favorite: Boolean!) { performerUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }";
/** A Viewer stars or unstars a Performer in StashFlow. */
const star = (w: { h: MemoryHost }, id: string, on: boolean) => stashGraphQL(w, "UpdatePerformerFavorite", STAR, { id, favorite: on });

describe("both keys: a ThePornDB Performer is the StashDB one only when surely the same person", () => {
  it("same name, nothing else: two Performers", withClock(T0, async () => {
    const w = await bothKeys(sisiOnThePornDB());
    await favouriteAndWalk(w, solo);
    const stashPage = await performerPage(w, SISI);
    assert.deepEqual(stashPage.titles, ["Behind The Booty", "Pool Party"], "StashDB's Sisi Rose has only StashDB's Scenes");
    const tpdbPage = await performerPage(w, tpdbSisi);
    assert.deepEqual(tpdbPage.titles, ["Morning Light", "Noon Light"]);
    assert.deepEqual([...tpdbPage.performers], [tpdbSisi], "ThePornDB's Sisi Rose stays their own");
  }));

  it("same name and birthday: one, with both sources' Scenes on their page", withClock(T0, async () => {
    const w = await bothKeys(sisiOnThePornDB({ birthday: "1999-04-02" }));
    await favouriteAndWalk(w, solo);
    const page = await performerPage(w, SISI);
    assert.deepEqual(page.titles, ["Behind The Booty", "Morning Light", "Noon Light", "Pool Party"]);
    assert.deepEqual([...page.performers], [SISI], "ThePornDB's Scenes name StashDB's Sisi Rose");
    assert.deepEqual((await performerPage(w, tpdbSisi)).titles, ["Behind The Booty", "Morning Light", "Noon Light", "Pool Party"], "ThePornDB's id opens the same page");
    const opened = await stashGraphQL(w, "FindPerformer", "query FindPerformer($id: ID!) { findPerformer(id: $id) { id name } }", { id: tpdbSisi });
    assert.equal((opened.findPerformer as { id: string }).id, SISI, "ThePornDB's id opens StashDB's Performer");
  }));

  it("same name and a shared link: one", withClock(T0, async () => {
    const w = await bothKeys(sisiOnThePornDB({ links: { IAFD: "https://www.iafd.com/person.rme/id=1", Twitter: "https://x.com/sisirose/" } }));
    await favouriteAndWalk(w, solo);
    assert.deepEqual((await performerPage(w, SISI)).titles, ["Behind The Booty", "Morning Light", "Noon Light", "Pool Party"]);
  }));

  it("same name and a Scene both sources hold: one", withClock(T0, async () => {
    const w = await bothKeys(sisiOnThePornDB(), true);
    await favouriteAndWalk(w, onlyBBC);
    await favouriteAndWalk(w, solo);
    const page = await performerPage(w, SISI);
    assert.deepEqual(page.titles, ["Behind The Booty", "Late Checkout", "Morning Light", "Noon Light", "Pool Party"], "Behind The Booty once: StashDB's");
    assert.deepEqual([...page.performers], [SISI]);
  }));

  it("a StashDB link names the StashDB Performer: one, whatever ThePornDB calls them, with no search", withClock(T0, async () => {
    const w = await bothKeys(sisiOnThePornDB({ links: { StashDB: `https://stashdb.org/performers/${SISI}` } }, "Sisi R."));
    await favouriteAndWalk(w, solo);
    const page = await performerPage(w, SISI);
    assert.deepEqual(page.titles, ["Behind The Booty", "Morning Light", "Noon Light", "Pool Party"]);
    assert.deepEqual([...page.performers], [SISI]);
    assert.ok(!w.asked.includes("PerformersByName"), "StashDB not searched by name");
  }));

  it("a StashDB link to a deleted Performer pairs nobody", withClock(T0, async () => {
    const GONE = "5b0c2b1e-0000-4000-8000-00000000900e";
    const w = await bothKeys(sisiOnThePornDB({ links: { StashDB: `https://stashdb.org/performers/${GONE}` } }));
    const gone = stashScene(3, "Old Times", "2020-01-01");
    gone.performers = [{ as: null, performer: { ...gone.performers[0]!.performer, id: GONE, deleted: true } }];
    w.db.scenes.push(gone);
    await favouriteAndWalk(w, solo);
    assert.deepEqual((await performerPage(w, SISI)).titles, ["Behind The Booty", "Pool Party"]);
    assert.deepEqual([...(await performerPage(w, tpdbSisi)).performers], [tpdbSisi]);
  }));

  it("a birthday ThePornDB marks as not exact is no birthday", withClock(T0, async () => {
    const w = await bothKeys(sisiOnThePornDB({ birthday: "1999-04-02", birthday_type: "estimated" }));
    await favouriteAndWalk(w, solo);
    assert.deepEqual((await performerPage(w, SISI)).titles, ["Behind The Booty", "Pool Party"]);
  }));

  it("a Favourite ThePornDB Performer follows to the StashDB one once paired, and still brings ThePornDB's Scenes", withClock(T0, async () => {
    const who = sisiOnThePornDB({ birthday: "1999-04-02" });
    const w = await bothKeys(who);
    const star = (id: string, on: boolean) => stashGraphQL(w, "UpdatePerformerFavorite", "mutation UpdatePerformerFavorite($id: ID!, $favorite: Boolean!) { performerUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id, favorite: on });
    const favourite = async (id: string) => ((await stashGraphQL(w, "FindPerformer", "query FindPerformer($id: ID!) { findPerformer(id: $id) { id favorite } }", { id })).findPerformer as { favorite: boolean }).favorite;
    await star(tpdbSisi, true);
    await runBackgroundWork(w);
    assert.deepEqual((await performerPage(w, SISI)).titles, ["Behind The Booty", "Morning Light", "Noon Light", "Pool Party"]);
    assert.equal(await favourite(SISI), true, "the Favourite is StashDB's Sisi Rose now");

    // Still favoured: a new ThePornDB Scene of theirs comes with the sync.
    w.tpdb.scenes.push(scene("Late Light", "2026-12-17", solo, who));
    mock.timers.setTime(Date.now() + 2 * 3_600_000);
    await runBackgroundWork(w);
    assert.ok((await performerPage(w, SISI)).titles.includes("Late Light"));

    // Unfavoured as StashDB's: ThePornDB's walk stops too.
    await star(SISI, false);
    w.tpdb.scenes.push(scene("Later Light", "2026-12-18", solo, who));
    mock.timers.setTime(Date.now() + 2 * 3_600_000);
    await runBackgroundWork(w);
    assert.ok(!(await performerPage(w, SISI)).titles.includes("Later Light"));
  }));

  it("a Viewer's Favourite and rating of ThePornDB's id read as StashDB's, StashDB's rating winning, and no job rewrites them", withClock(T0, async () => {
    const w = await bothKeys(sisiOnThePornDB({ birthday: "1999-04-02" }));
    const rate = (id: string, rating100: number) => stashGraphQL(w, "PerformerUpdate", "mutation PerformerUpdate($input: PerformerUpdateInput!) { performerUpdate(input: $input) { id rating100 } }", { input: { id, rating100 } });
    await stashGraphQL(w, "UpdatePerformerFavorite", "mutation UpdatePerformerFavorite($id: ID!, $favorite: Boolean!) { performerUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: tpdbSisi, favorite: true });
    await rate(tpdbSisi, 80);
    await rate(SISI, 60);
    await stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: `tpdb-${solo.uuid}`, favorite: true });
    // A job's write to a Viewer's key would race the Viewer's own: a star given meanwhile is lost.
    const written: string[] = [];
    const put = w.h.kv.put.bind(w.h.kv);
    w.h.kv.put = async (key: string, value: string) => {
      written.push(key);
      // The Viewer stars someone else while the job pairs Sisi Rose.
      if (key.startsWith("theporndb/pair/performer/")) await new ViewerState(w.h.kv, "12").setFavourite("performer", "someone-else", true);
      return put(key, value);
    };
    await runBackgroundWork(w);
    w.h.kv.put = put;
    assert.deepEqual(written.filter((k) => k.startsWith("favourites/")), ["favourites/12"], "only the Viewer's own star wrote their key");
    const opened = (await stashGraphQL(w, "FindPerformer", "query FindPerformer($id: ID!) { findPerformer(id: $id) { id favorite rating100 } }", { id: SISI })).findPerformer as { favorite: boolean; rating100: number };
    assert.equal(opened.favorite, true);
    assert.equal(opened.rating100, 60, "StashDB's own rating wins");
    assert.deepEqual((await new ViewerState(w.h.kv, "12").favourites()).performer.sort(), [SISI, "someone-else"].sort());
  }));

  it("two ThePornDB Performers paired with one StashDB Performer both list on their page", withClock(T0, async () => {
    const twin: TpdbPerformer = { ...sisiOnThePornDB({ birthday: "1999-04-02" }), id: tpdbUuid(8, 2), _id: 8 };
    const w = await bothKeys(sisiOnThePornDB({ birthday: "1999-04-02" }));
    w.tpdb.performers.push(twin);
    w.tpdb.scenes.push(scene("Dusk Light", "2026-12-15", solo, twin));
    await favouriteAndWalk(w, solo);
    assert.deepEqual((await performerPage(w, SISI)).titles, ["Behind The Booty", "Dusk Light", "Morning Light", "Noon Light", "Pool Party"]);
    assert.deepEqual((await performerTwins(w.h.kv, [SISI])).sort(), [SISI, tpdbSisi, `tpdb-${twin.id}`].sort());
  }));

  it("a pairing's StashDB side lost to a write at the same time is written again when the pairing is next used", withClock(T0, async () => {
    const h = new MemoryHost({ sources: {} });
    const ref = { id: SISI, name: "Sisi Rose", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] };
    const [a, b] = [`tpdb-${tpdbUuid(21, 2)}`, `tpdb-${tpdbUuid(22, 2)}`];
    // Both read the StashDB side before either writes it: one is lost.
    await Promise.all([writePair(h.kv, a, ref, T0), writePair(h.kv, b, ref, T0)]);
    const naming = (id: string): StashScene => ({ ...FakeStashDB.scene(1, T0), id: "tpdb-scene", performers: [{ as: null, performer: { ...ref, id, name: "Sisi Rose" } }] });
    for (const id of [a, b]) await stashDbPerformersOf(h, {}, [naming(id)], new Map(), T0);
    assert.deepEqual((await performerTwins(h.kv, [SISI])).sort(), [SISI, a, b].sort());
  }));

  it("the exact name is found among many whose name holds it", withClock(T0, async () => {
    const w = await bothKeys(sisiOnThePornDB({ birthday: "1999-04-02" }));
    // Thirty Performers named "A… Sisi Rose" sort before Sisi Rose herself.
    for (let k = 0; k < 30; k++) w.db.scenes.push({ ...stashScene(100 + k, `Other ${k}`, "2020-01-01"), performers: [{ as: null, performer: { id: `other-${k}`, name: `A${String(k).padStart(2, "0")} Sisi Rose`, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }] });
    await favouriteAndWalk(w, solo);
    assert.deepEqual((await performerPage(w, SISI)).titles, ["Behind The Booty", "Morning Light", "Noon Light", "Pool Party"]);
  }));

  it("a StashDB merge of a paired Performer is followed: the survivor's page lists ThePornDB's Scenes", withClock(T0, async () => {
    const w = await bothKeys(sisiOnThePornDB({ birthday: "1999-04-02" }));
    await favouriteAndWalk(w, solo);
    const SURVIVOR = "5b0c2b1e-0000-4000-8000-0000000051e2";
    const theirs = { ...stashScene(9, "Merged Day", "2026-12-01"), performers: [{ as: null, performer: { id: SURVIVOR, name: "Sisi Rose", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }] };
    w.db.scenes.push(theirs);
    await w.h.kinds!.upsert(KIND, [sceneToItem(theirs, false, NO_FILTERS)]);
    w.db.mergedPerformers[SISI] = SURVIVOR;
    mock.timers.setTime(Date.now() + 8 * 24 * 3_600_000);
    await runBackgroundWork(w);
    assert.deepEqual((await performerPage(w, SURVIVOR)).titles, ["Behind The Booty", "Merged Day", "Morning Light", "Noon Light", "Pool Party"]);
    const opened = await stashGraphQL(w, "FindPerformer", "query FindPerformer($id: ID!) { findPerformer(id: $id) { id } }", { id: tpdbSisi });
    assert.equal((opened.findPerformer as { id: string }).id, SURVIVOR);
  }));

  it("a StashDB alias found by StashDB's search pairs, with a second fact", withClock(T0, async () => {
    const w = await bothKeys(sisiOnThePornDB({ birthday: "1999-04-02" }));
    const prev = w.db.details.performer!;
    w.db.details.performer = (p) => (p.id === SISI ? { ...prev(p), name: "Sisi R. Belle", aliases: ["Sisi Rose"] } : prev(p));
    await favouriteAndWalk(w, solo);
    assert.deepEqual((await performerPage(w, SISI)).titles, ["Behind The Booty", "Morning Light", "Noon Light", "Pool Party"]);
  }));

  it("reading a Viewer's Favourites writes nothing; their next star keeps the fold", withClock(T0, async () => {
    const w = await bothKeys(sisiOnThePornDB({ birthday: "1999-04-02" }));
    await star(w, tpdbSisi, true);
    await favouriteAndWalk(w, solo);
    const written: string[] = [];
    const put = w.h.kv.put.bind(w.h.kv);
    w.h.kv.put = async (key: string, value: string) => void (written.push(key), await put(key, value));
    await stashGraphQL(w, "FindPerformer", "query FindPerformer($id: ID!) { findPerformer(id: $id) { id favorite } }", { id: SISI });
    await performerPage(w, SISI);
    assert.deepEqual(written.filter((k) => k.startsWith("favourites/")), [], "a read writes no Viewer's key");
    await new ViewerState(w.h.kv, "12").setFavourite("performer", "someone-else", true);
    w.h.kv.put = put;
    const raw = JSON.parse((await w.h.kv.get("favourites/12"))!) as { performer: string[] };
    assert.deepEqual(raw.performer.sort(), [SISI, "someone-else"].sort(), "the star kept the fold");
  }));

  it("an unstar fails when the pairing cannot be read, and the Favourite stays", withClock(T0, async () => {
    const w = await bothKeys(sisiOnThePornDB({ birthday: "1999-04-02" }));
    await star(w, tpdbSisi, true);
    await favouriteAndWalk(w, solo);
    const get = w.h.kv.get.bind(w.h.kv);
    w.h.kv.get = (key: string) => (key.startsWith("theporndb/pair/") ? Promise.reject(new Error("storage busy")) : get(key));
    const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12" }, body: JSON.stringify({ operationName: "UpdatePerformerFavorite", query: STAR, variables: { id: SISI, favorite: false } }) }, w.h);
    const body = (typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { errors?: unknown[] };
    assert.ok(body.errors?.length, "the unstar is refused");
    w.h.kv.get = get;
    assert.equal(((await stashGraphQL(w, "FindPerformer", "query FindPerformer($id: ID!) { findPerformer(id: $id) { id favorite } }", { id: SISI })).findPerformer as { favorite: boolean }).favorite, true);
  }));

  it("after StashDB merges a paired Performer, unstarring the merged id stops ThePornDB's walk", withClock(T0, async () => {
    const who = sisiOnThePornDB({ birthday: "1999-04-02" });
    const w = await bothKeys(who);
    await favouriteAndWalk(w, solo);
    await star(w, SISI, true);
    const SURVIVOR = "5b0c2b1e-0000-4000-8000-0000000051e2";
    w.db.scenes.push({ ...stashScene(9, "Merged Day", "2026-12-01"), performers: [{ as: null, performer: { id: SURVIVOR, name: "Sisi Rose", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }] });
    w.db.mergedPerformers[SISI] = SURVIVOR;
    mock.timers.setTime(Date.now() + 8 * 24 * 3_600_000);
    await runBackgroundWork(w);
    assert.equal(await stashDbPerformerOf(w.h.kv, tpdbSisi), SURVIVOR, "re-pointed");
    await stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: `tpdb-${solo.uuid}`, favorite: false });
    await star(w, SISI, false);
    w.tpdb.scenes.push(scene("Late Light", "2026-12-17", { ...solo, uuid: tpdbUuid(30400, 1), id: 30400, name: "Elsewhere", url: "https://elsewhere.example" }, who));
    mock.timers.setTime(Date.now() + 2 * 3_600_000);
    await runBackgroundWork(w);
    assert.ok(!(await performerPage(w, SURVIVOR)).titles.includes("Late Light"), "ThePornDB's walk stopped");
  }));

  it("a Performer's walk wanted for a Favourite that is gone stops at the next sync", withClock(T0, async () => {
    const who = sisiOnThePornDB({ birthday: "1999-04-02" });
    const w = await bothKeys(who);
    await favouriteAndWalk(w, solo);
    // A run wanted the walk just as the Viewer took the star back.
    await wantHistory(w.h, { kind: "performer", id: tpdbSisi }, FAVOURITE, Date.now());
    mock.timers.setTime(Date.now() + 2 * 3_600_000);
    await runBackgroundWork(w);
    const elsewhere = { ...solo, uuid: tpdbUuid(30400, 1), id: 30400, name: "Elsewhere", url: "https://elsewhere.example" };
    w.tpdb.scenes.push(scene("Late Light", "2026-12-17", elsewhere, who));
    mock.timers.setTime(Date.now() + 2 * 3_600_000);
    await runBackgroundWork(w);
    assert.ok(!(await performerPage(w, SISI)).titles.includes("Late Light"));
  }));

  it("a birthday that differs keeps them apart, a shared link notwithstanding", withClock(T0, async () => {
    const w = await bothKeys(sisiOnThePornDB({ birthday: "1998-04-02", links: { Twitter: "https://x.com/sisirose" } }));
    await favouriteAndWalk(w, solo);
    assert.deepEqual((await performerPage(w, SISI)).titles, ["Behind The Booty", "Pool Party"]);
  }));
});

describe("the same Performer across sources: near misses", () => {
  const ada = (more: Partial<ThePornDBPerformerFacts> = {}): ThePornDBPerformerFacts => ({ name: "Ada Lane", aliases: [], birthday: null, links: [], ...more });
  const stash = (id: string, more: Partial<StashDbPerformerFacts> = {}): StashDbPerformerFacts => ({ id, name: "Ada Lane", disambiguation: null, aliases: [], birth_date: null, urls: [], deleted: false, ...more });

  it("the same name and nothing else is refused", () => {
    assert.equal(samePerformerAcrossSources(ada(), [stash("a", { birth_date: "1990-01-01" })]), null);
  });

  it("the same name and another person's birthday is refused", () => {
    assert.equal(samePerformerAcrossSources(ada({ birthday: "1990-01-02" }), [stash("a", { birth_date: "1990-01-01" })]), null);
  });

  it("a birth year or month alone is no birthday", () => {
    assert.equal(samePerformerAcrossSources(ada({ birthday: "1990-01-01" }), [stash("a", { birth_date: "1990" })]), null);
    assert.equal(samePerformerAcrossSources(ada({ birthday: "1990-01-01" }), [stash("a", { birth_date: "1990-01" })]), null);
  });

  it("a StashDB alias without a second fact is refused; with one it pairs", () => {
    const other = stash("b", { name: "Ada Lanelle", aliases: ["Ada Lane"], birth_date: "1990-01-01" });
    assert.equal(samePerformerAcrossSources(ada(), [other]), null);
    assert.equal(samePerformerAcrossSources(ada({ birthday: "1990-01-01" }), [other])?.id, "b");
  });

  it("a ThePornDB alias pairs with a StashDB name only with a second fact", () => {
    const them = ada({ name: "Ada L", aliases: ["Ada Lane"] });
    assert.equal(samePerformerAcrossSources(them, [stash("a", { birth_date: "1990-01-01" })]), null);
    assert.equal(samePerformerAcrossSources({ ...them, birthday: "1990-01-01" }, [stash("a", { birth_date: "1990-01-01" })])?.id, "a");
  });

  it("a different name with the same birthday and link is refused", () => {
    assert.equal(samePerformerAcrossSources(ada({ name: "Ada Lake", birthday: "1990-01-01", links: ["https://ada.example"] }), [stash("a", { birth_date: "1990-01-01", urls: [{ url: "https://ada.example" }] })]), null);
  });

  it("two StashDB Performers of the name, told apart by disambiguation: the one the fact fits, or none", () => {
    const czech = stash("cz", { disambiguation: "Czech", birth_date: "1990-01-01" });
    const us = stash("us", { disambiguation: "US", birth_date: "1995-05-05" });
    assert.equal(samePerformerAcrossSources(ada({ birthday: "1995-05-05" }), [czech, us])?.id, "us");
    assert.equal(samePerformerAcrossSources(ada(), [czech, us]), null);
    assert.equal(samePerformerAcrossSources(ada({ birthday: "1980-05-05" }), [czech, us]), null);
  });

  it("a fact that fits two StashDB Performers is refused", () => {
    const one = stash("1", { urls: [{ url: "https://agency.example/ada" }] });
    const two = stash("2", { disambiguation: "II", urls: [{ url: "https://agency.example/ada" }] });
    assert.equal(samePerformerAcrossSources(ada({ links: ["https://agency.example/ada"] }), [one, two]), null);
  });

  it("a bare site is no link, and a link's query counts", () => {
    assert.equal(samePerformerAcrossSources(ada({ links: ["https://adalane.example/"] }), [stash("a", { urls: [{ url: "https://adalane.example" }] })]), null);
    assert.equal(samePerformerAcrossSources(ada({ links: ["https://www.adultfilmdatabase.com/actor.cfm?actorid=111"] }), [stash("a", { urls: [{ url: "https://www.adultfilmdatabase.com/actor.cfm?actorid=222" }] })]), null);
    assert.equal(samePerformerAcrossSources(ada({ links: ["https://www.adultfilmdatabase.com/actor.cfm?actorid=111"] }), [stash("a", { urls: [{ url: "https://adultfilmdatabase.com/actor.cfm?actorid=111" }] })])?.id, "a");
  });

  it("names fold letters Unicode does not split, and an apostrophe or dot inside a word", () => {
    const pairs = (ours: string, theirs: string) => samePerformerAcrossSources(ada({ name: ours, birthday: "1990-01-01" }), [stash("a", { name: theirs, birth_date: "1990-01-01" })])?.id;
    assert.equal(pairs("Łucja Wójcik", "Lucja Wojcik"), "a");
    assert.equal(pairs("Bjørk Ærø", "Bjork Aero"), "a");
    assert.equal(pairs("Kelly O'Neil", "Kelly ONeil"), "a");
    assert.equal(pairs("J.Lo", "JLo"), "a");
    assert.equal(pairs("Kelly O Neil", "Kelly ONeil"), undefined, "a space is a word break");
  });

  it("names keep their word breaks: Ann Abel is not Anna Bel", () => {
    assert.equal(samePerformerAcrossSources(ada({ name: "Ann Abel", birthday: "1990-01-01" }), [stash("a", { name: "Anna Bel", birth_date: "1990-01-01" })]), null);
    assert.equal(samePerformerAcrossSources(ada({ name: "Ann-Abel", birthday: "1990-01-01" }), [stash("a", { name: "Ann Abel", birth_date: "1990-01-01" })])?.id, "a", "punctuation is a word break");
  });

  it("a link is the whole address, not its site", () => {
    assert.equal(samePerformerAcrossSources(ada({ links: ["https://x.com/adalane"] }), [stash("a", { urls: [{ url: "https://x.com/someoneelse" }] })]), null);
    assert.equal(samePerformerAcrossSources(ada({ links: ["http://www.x.com/AdaLane/"] }), [stash("a", { urls: [{ url: "https://x.com/adalane" }] })])?.id, "a");
  });

  it("a deleted StashDB Performer is never paired", () => {
    assert.equal(samePerformerAcrossSources(ada({ birthday: "1990-01-01" }), [stash("a", { birth_date: "1990-01-01", deleted: true })]), null);
  });

  it("a Scene both hold pairs only one StashDB Performer of the name in it", () => {
    assert.equal(samePerformerAcrossSources(ada(), [stash("a")], true)?.id, "a");
    assert.equal(samePerformerAcrossSources(ada(), [stash("a"), stash("b", { disambiguation: "II" })], true), null);
    assert.equal(samePerformerAcrossSources(ada({ birthday: "1990-01-02" }), [stash("a", { birth_date: "1990-01-01" })], true), null, "a birthday that differs still refuses");
  });
});
