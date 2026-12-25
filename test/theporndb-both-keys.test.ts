// Both keys (#14): StashDB is the record, and ThePornDB fills only what StashDB lacks. A
// ThePornDB Scene a StashDB Scene Matches (the same Studio across sources, the same day, a shared
// Performer) is never kept, whether a Favourite's walk, the recent-release feed or a Viewer's search
// brought it; the feed keeps the Scene it Matched alone, never a Studio's history; and the What to
// import pickers search both sources, each choice naming its own. Driven as Ether drives it, through
// `handle`, with both fakes answering over the host's HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { dayOf, lookedUpOn } from "../src/scope/seen.ts";
import { NO_FILTERS } from "../src/catalogue/filters.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { handle } from "../src/plugin.ts";
import type { Candidate } from "../src/playback/search.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { stashdbSource } from "../src/stashdb/source.ts";
import { statusPage } from "../src/status/page.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";
import type { ThePornDB, TpdbPerformer, TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { stashDbHolds, stashDbSceneMatches } from "../src/theporndb/gap-fill.ts";
import { readPair, writePair } from "../src/theporndb/performer-pair-store.ts";
import { stashDbPerformersOf } from "../src/theporndb/performer-pairs.ts";
import { sameStudioAcrossSources, thePornDBStudioOf } from "../src/theporndb/studio-pairs.ts";
import { stashDbKeyRemoved } from "../src/theporndb/key-removed.ts";
import { STATE_KEY } from "../src/catalogue/state-key.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { thePornDBStep } from "../src/theporndb/on-demand.ts";
import { sceneFromThePornDB } from "../src/theporndb/source.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");

const site = (n: number, name: string, url: string | null): TpdbSite => ({ uuid: tpdbUuid(n, 1), id: n, parent_id: null, network_id: null, name, url });
/** A site StashDB holds too: the same name, the same address (StashDB keeps it with `www.` and a slash). */
const onlyBBC = site(30247, "Only BBC", "https://onlybbc.com");
/** A site StashDB does not hold. */
const solo = site(30300, "Solo Lounge", "https://sololounge.com");
const sisi: TpdbPerformer = { id: tpdbUuid(7, 2), _id: 7, name: "Sisi Rose", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };

let next = 1;
function scene(title: string, date: string, on: TpdbSite): TpdbScene {
  const n = next++;
  return {
    ...tpdbScene(n, date, T0 - 86_400_000),
    title,
    created: `${date}T12:00:00.000000Z`,
    site: on,
    performers: [{ id: tpdbUuid(1000 + n, 3), _id: 1000 + n, name: "Sisi Rose", parent: sisi }],
    duration: 1800,
  };
}

/** Only BBC on ThePornDB: two Scenes StashDB holds, one it lacks, and an old one it lacks. */
const booty = scene("Behind The Booty", "2026-12-10", onlyBBC);
const pool = scene("Pool Party", "2026-12-12", onlyBBC);
const late = scene("Late Checkout", "2026-12-14", onlyBBC);
const first = scene("First Ever", "2024-03-01", onlyBBC);
const soloScenes = [scene("Morning Light", "2026-12-11", solo), scene("Noon Light", "2026-12-13", solo), scene("Evening Light", "2026-12-15", solo), scene("Years Ago", "2023-01-01", solo)];

/** StashDB's Only BBC, and its two Scenes. */
const BBC = "5b0c2b1e-0000-4000-8000-0000000000bb";
const stashStudio = { id: BBC, name: "Only BBC", parent: null };
function stashScene(n: number, title: string, date: string): StashScene {
  return {
    ...FakeStashDB.scene(n, T0 - 5 * 86_400_000),
    title,
    release_date: date,
    duration: 1800,
    studio: stashStudio,
    performers: [{ as: null, performer: { id: "sp-sisi", name: "Sisi Rose", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }],
  };
}

/**
 * An install with both keys, on the whole of StashDB: StashDB's fake and ThePornDB's answering over the host's HTTP, and
 * StashDB's Scenes in the Catalogue already, as its own sync imports them.
 */
async function bothKeys(settings: Record<string, unknown> = {}) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = [booty, pool, late, first, ...soloScenes];
  tpdb.sites = [onlyBBC, solo];
  tpdb.performers = [sisi];
  const db = new FakeStashDB();
  db.scenes = [stashScene(1, "Behind The Booty", "2026-12-10"), stashScene(2, "Pool Party", "2026-12-12")];
  db.details.studio = (s) => (s.id === stashStudio.id ? { urls: [{ url: "https://www.onlybbc.com/" }] } : {});
  const indexed: Candidate[] = [];
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  h.secrets.set(API_KEY_SECRET, "key");
  // Days of recent Scenes 0, so a test sees only what it drives (left empty, it is 30).
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "whole", theporndbRecentDays: 0, ...settings }) };
  const stashdb = stashdbFetch(db);
  /** StashDB not answering, as Ether's fetch reports a 503. */
  const stash = { down: false, rejected: false };
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) =>
    request.url.startsWith("https://api.theporndb.net/") ? tpdb.fetch(request) : stash.down ? { status: 503, headers: {}, body: "" } : stash.rejected ? { status: 401, headers: {}, body: "" } : stashdb(request));
  (h as unknown as { sources: unknown }).sources = { resolve: (q: { kind: string }) => ({ candidates: q.kind === "indexer_search" ? indexed : [] }) };
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  await h.kinds!.upsert(KIND, db.scenes.map((sc) => sceneToItem(sc, false, NO_FILTERS)));
  const kept = () => h.storedItems(KIND).map((i) => i.title).sort();
  return { h, tpdb, db, kept, indexed, stash };
}

/** A release name as the indexers give one. */
const release = (studio: string, s: TpdbScene, k: number): Candidate => {
  const [y, m, d] = s.date!.split("-");
  return { title: `${studio} ${y!.slice(2)} ${m} ${d} Sisi Rose ${s.title} XXX 1080p MP4-WRB`, infoHash: k.toString(16).padStart(40, "0"), seeders: 10, indexer: "x", cached: true };
};

async function favourite(w: { h: MemoryHost }, id: string, on = true) {
  await stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id, favorite: on });
}

const ids = (w: { h: MemoryHost }) => w.h.storedItems(KIND).map((i) => i.id);

describe("both keys: ThePornDB fills only what StashDB lacks", () => {
  it("a Favourite ThePornDB Studio's walk keeps only the Scenes StashDB does not hold", withClock(T0, async () => {
    const w = await bothKeys();
    await favourite(w, `tpdb-${onlyBBC.uuid}`);
    await runBackgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "First Ever", "Late Checkout", "Pool Party"], "each Scene once");
    assert.ok(ids(w).includes("s1") && ids(w).includes("s2"), "the shared ones are StashDB's");
    assert.ok(ids(w).includes(`tpdb-${late.id}`) && ids(w).includes(`tpdb-${first.id}`), "the gaps are ThePornDB's");
    assert.equal(w.tpdb.tooMany, 0);
  }));

  it("a Favourite StashDB Studio brings the gaps of the same Studio on ThePornDB; unfavouriting stops it", withClock(T0, async () => {
    const w = await bothKeys();
    await favourite(w, BBC);
    await runBackgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "First Ever", "Late Checkout", "Pool Party"], "Only BBC's ThePornDB gaps");
    assert.ok(!w.kept().includes("Morning Light"), "no other Studio's");

    // Unfavoured, the walk is forgotten: a new ThePornDB Scene of it comes no more.
    await favourite(w, BBC, false);
    w.tpdb.scenes.push(scene("After All", "2026-12-17", onlyBBC));
    mock.timers.setTime(Date.now() + 2 * 3_600_000);
    await runBackgroundWork(w);
    assert.ok(!w.kept().includes("After All"));
  }));

  it("the feed Matches on StashDB first, keeps ThePornDB's gaps, and never a Studio's whole history", withClock(T0, async () => {
    const w = await bothKeys();
    // Only BBC: two Releases of Scenes StashDB holds, and three of Scenes it lacks.
    const gaps = [late, scene("Late Again", "2026-12-15", onlyBBC), scene("Late Thrice", "2026-12-16", onlyBBC)];
    w.tpdb.scenes.push(...gaps.slice(1));
    w.indexed.push(release("OnlyBBC", booty, 1), release("OnlyBBC", pool, 2), ...gaps.map((s, k) => release("OnlyBBC", s, 3 + k)));
    // Solo Lounge, which StashDB does not hold: three Releases, its three Scenes alone kept.
    w.indexed.push(...soloScenes.slice(0, 3).map((s, k) => release("SoloLounge", s, 10 + k)));
    await runBackgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "Evening Light", "Late Again", "Late Checkout", "Late Thrice", "Morning Light", "Noon Light", "Pool Party"], "Solo Lounge's Matched Scenes; Only BBC's gaps; neither's history");
    assert.ok(!ids(w).includes(`tpdb-${booty.id}`) && !ids(w).includes(`tpdb-${pool.id}`), "StashDB's Scenes are not added again");
  }));

  it("keeps the Matched Scenes of a ThePornDB Studio with no address StashDB has none of", withClock(T0, async () => {
    const w = await bothKeys();
    const garden = site(700, "Garden Girls", null);
    const gardens = [scene("Rose One", "2026-12-10", garden), scene("Rose Two", "2026-12-12", garden), scene("Rose Three", "2026-12-14", garden), scene("Rose Old", "2024-01-01", garden)];
    w.tpdb.scenes.push(...gardens);
    w.tpdb.sites.push(garden);
    w.indexed.push(...gardens.slice(0, 3).map((s, k) => release("GardenGirls", s, 20 + k)));
    await runBackgroundWork(w);
    assert.ok(["Rose One", "Rose Two", "Rose Three"].every((t) => w.kept().includes(t)), "its Matched Scenes are kept: StashDB has none of them");
    assert.ok(!w.kept().includes("Rose Old"), "not its history");
  }));

  it("a search waits while StashDB cannot be asked, and keeps its gaps once it can", withClock(T0, async () => {
    const w = await bothKeys();
    w.stash.down = true;
    await stashGraphQL(w, "FindScenes", "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count } }", { filter: { q: "Late", page: 1 } });
    await runBackgroundWork(w, 30);
    assert.deepEqual(w.kept(), ["Behind The Booty", "Pool Party"], "nothing kept that StashDB might hold");
    w.stash.down = false;
    mock.timers.setTime(Date.now() + 10 * 60_000);
    await runBackgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "Late Checkout", "Pool Party"]);
  }));

  it("a search fails, saying so, when StashDB rejects its key, and keeps nothing", withClock(T0, async () => {
    const w = await bothKeys();
    w.stash.rejected = true;
    await stashGraphQL(w, "FindScenes", "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count } }", { filter: { q: "Late", page: 1 } });
    assert.deepEqual(w.kept(), ["Behind The Booty", "Pool Party"], "the Viewer's request kept nothing");
    // Background work's turn comes after the Viewer's request.
    mock.timers.setTime(Date.now() + 3_000);
    const step = await thePornDBStep(w.h, Date.now());
    assert.equal(step.failed, true);
    assert.match(step.progress, /StashDB rejected the API key/);
    assert.deepEqual(w.kept(), ["Behind The Booty", "Pool Party"]);
  }));

  it("a Favourite StashDB Studio never walks a ThePornDB Studio of the same name that has no address", withClock(T0, async () => {
    const w = await bothKeys();
    const GIRLS = "6a0c2b1e-0000-4000-8000-0000000000aa";
    w.db.scenes.push({ ...stashScene(50, "Their Own", "2026-12-01"), studio: { id: GIRLS, name: "Girls", parent: null } });
    const prev = w.db.details.studio!;
    w.db.details.studio = (st) => (st.id === GIRLS ? { urls: [{ url: "https://girls.example/" }] } : prev(st));
    const girls = site(800, "Girls", null);
    w.tpdb.sites.push(girls);
    w.tpdb.scenes.push(scene("Unrelated One", "2025-05-01", girls), scene("Unrelated Two", "2025-06-01", girls));
    await favourite(w, GIRLS);
    await runBackgroundWork(w);
    assert.ok(!w.kept().some((t) => t.startsWith("Unrelated")), "a walk needs the name and the address to agree");
  }));

  it("the sync waits while StashDB cannot be asked, and brings the change once it can", withClock(T0, async () => {
    const w = await bothKeys();
    await stashGraphQL(w, "FindScenes", "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count } }", { filter: { q: "Late", page: 1 } });
    await runBackgroundWork(w);
    assert.ok(w.kept().includes("Late Checkout"));
    const before = { ...late };
    late.title = "Late Checkout Extended";
    late.last_updated = new Date(Date.now()).toISOString();
    try {
      w.stash.down = true;
      mock.timers.setTime(Date.now() + 2 * 3_600_000);
      await runBackgroundWork(w, 30);
      assert.ok(w.kept().includes("Late Checkout"), "not rewritten while StashDB is down");
      w.stash.down = false;
      mock.timers.setTime(Date.now() + 10 * 60_000);
      await runBackgroundWork(w);
      assert.ok(w.kept().includes("Late Checkout Extended"));
    } finally {
      Object.assign(late, before);
    }
  }));

  it("the window of new releases keeps only the days' Scenes StashDB does not hold", withClock(T0, async () => {
    const w = await bothKeys({ theporndbRecentDays: 7 });
    // Solo Lounge's earlier Scenes have others in them: a studio, not one creator's own site (#83, rule B).
    w.tpdb.scenes.push(...Array.from({ length: 10 }, (_, i) => ({ ...scene(`Solo Earlier ${i}`, `2025-0${1 + (i % 9)}-10`, solo), performers: [] })));
    await runBackgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "Evening Light", "Late Checkout", "Morning Light", "Noon Light", "Pool Party"]);
    assert.ok(!ids(w).includes(`tpdb-${pool.id}`), "Pool Party is StashDB's alone");
  }));

  it("the feed keeps a JAV title it found while StashDB was unreachable, once StashDB answers", withClock(T0, async () => {
    const w = await bothKeys({ jav: true });
    // A code of five digits is searched in one form only.
    w.tpdb.jav = [{ ...scene("SAVR-12420: Hot Spring Night", "2026-12-16", solo), type: "JAV", external_id: "savr-12420" }];
    w.indexed.push({ title: "SAVR-12420 1080p", infoHash: "c".repeat(40), seeders: 10, indexer: "x", cached: true });
    w.stash.down = true;
    await runBackgroundWork(w, 40);
    assert.ok(!w.kept().includes("SAVR-12420: Hot Spring Night"), "StashDB could not say whether it holds it");
    w.stash.down = false;
    await runBackgroundWork(w);
    assert.ok(w.kept().includes("SAVR-12420: Hot Spring Night"));
  }));

  it("the feed looks up a Release named by a JAV title's code on ThePornDB, and keeps only the titles StashDB does not hold", withClock(T0, async () => {
    const w = await bothKeys({ jav: true });
    const kmp = site(9506, "KMPVR", "https://www.kmpvr.example");
    const KMP = "6a0c2b1e-0000-4000-8000-00000000c0de";
    const title = (n: number, code: string, name: string, date: string): TpdbScene => ({ ...scene(`${code.toUpperCase()}: ${name}`, date, kmp), type: "JAV", external_id: code });
    const held = title(1, "savr-01242", "Held By StashDB", "2026-12-16");
    const gap = title(2, "savr-01243", "Not On StashDB", "2026-12-17");
    w.tpdb.jav = [held, gap];
    w.tpdb.sites.push(kmp);
    w.db.scenes.push({ ...stashScene(60, "Held By StashDB", "2026-12-16"), code: "SAVR-1242", studio: { id: KMP, name: "KMPVR", parent: null } });
    const prev = w.db.details.studio!;
    w.db.details.studio = (st) => (st.id === KMP ? { urls: [{ url: "https://kmpvr.example/" }] } : prev(st));
    const byCode = (name: string, k: number): Candidate => ({ title: name, infoHash: k.toString(16).padStart(40, "0"), seeders: 10, indexer: "x", cached: true });
    w.indexed.push(byCode("SAVR-1242 Held By StashDB 1080p", 30), byCode("SAVR-1243 Not On StashDB 1080p", 31));
    await runBackgroundWork(w);
    assert.ok(ids(w).includes(`tpdb-${gap.id}`), "the JAV title StashDB lacks");
    assert.ok(!ids(w).includes(`tpdb-${held.id}`), "not the one StashDB holds");
  }));

  it("a Viewer's search answers at once with only the results StashDB does not hold", withClock(T0, async () => {
    const w = await bothKeys();
    // On Booty's day at Only BBC, with someone else: another Scene, kept.
    const bus = { ...scene("Party Bus", "2026-12-10", onlyBBC), performers: [] };
    w.tpdb.scenes.push(bus);
    const found = (await stashGraphQL(w, "FindScenes", "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { scenes { id title } } }", { filter: { q: "Party", page: 1 } })).findScenes as { scenes: { id: string; title: string }[] };
    assert.deepEqual(found.scenes.map((s) => s.id).sort(), [`tpdb-${bus.id}`, w.db.scenes[1]!.id].sort(), "at once: ThePornDB's gap, and StashDB's own Pool Party");
    assert.deepEqual(w.kept(), ["Behind The Booty", "Party Bus", "Pool Party"]);
    await runBackgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "Party Bus", "Pool Party"]);
    assert.ok(ids(w).includes(`tpdb-${bus.id}`) && !ids(w).includes(`tpdb-${pool.id}`));
  }));
});

describe("both keys, within the Viewer's request", () => {
  const SCENES = "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { scenes { id title } } }";
  const search = async (w: { h: MemoryHost }, q: string) => ((await stashGraphQL(w, "FindScenes", SCENES, { filter: { q, page: 1 } })).findScenes as { scenes: { id: string; title: string }[] }).scenes;

  it("shows StashDB's Scene in place of a ThePornDB result StashDB holds, keeping it when the Catalogue lacks it", withClock(T0, async () => {
    const w = await bothKeys();
    // StashDB holds Pool Party, but the Catalogue does not (What to import's Studios left it out).
    await w.h.kinds!.delete(KIND, [w.db.scenes[1]!.id]);
    const found = await search(w, "Pool Party");
    assert.deepEqual(found.map((s) => s.id), [w.db.scenes[1]!.id], "StashDB's Scene, once, and not ThePornDB's");
    assert.deepEqual(w.kept(), ["Behind The Booty", "Pool Party"]);
    assert.ok(!ids(w).includes(`tpdb-${pool.id}`));
    assert.equal(await lookedUpOn(w.h, w.db.scenes[1]!.id), dayOf(T0), "looked up: kept for the Rolling window");
  }));

  it("answers within StashFlow's 15 s however slowly StashDB answers the gap fill, keeping only what StashDB was asked about", withClock(T0, async () => {
    const w = await bothKeys();
    const stashdb = stashdbFetch(w.db);
    // Each of the gap fill's StashDB requests (the Studio's pairing, its Scenes) takes 9 s, or gives up at its own timeout.
    (w.h as unknown as { http: unknown }).http = httpOf(async (request: HostFetchRequest) => {
      if (request.url.startsWith("https://api.theporndb.net/")) return w.tpdb.fetch(request);
      if (/query (StudiosLike|StudioScenesFrom)/.test(request.body ?? "")) {
        const took = Math.min(9_000, request.timeoutMs ?? 30_000);
        mock.timers.setTime(Date.now() + took);
        if (took < 9_000) throw new Error("context deadline exceeded");
      }
      return stashdb(request);
    });
    for (const q of ["Late", "Light"]) {
      const start = Date.now();
      await search(w, q);
      assert.ok(Date.now() - start <= 15_000, `“${q}” answered within 15 s (${Date.now() - start} ms)`);
    }
    assert.ok(!ids(w).includes(`tpdb-${pool.id}`) && !ids(w).includes(`tpdb-${booty.id}`), "nothing StashDB holds");
  }));

  /**
   * ThePornDB finds 25 Scenes for "Garden", of 20 Studios and with 25 Performers never looked up;
   * StashDB holds four of them. Each StashDB request takes 450 ms, six at once, as on live; `down`
   * says when it stops answering, by the StashDB requests sent so far.
   */
  async function garden(down: (sent: number) => boolean = () => false) {
    const w = await bothKeys();
    const studioId = (i: number) => `6a0c2b1e-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`;
    const found = Array.from({ length: 25 }, (_, i) => {
      const who: TpdbPerformer = { id: tpdbUuid(4000 + i, 2), _id: 4000 + i, name: `Grower ${i} Green`, disambiguation: null, aliases: [], extras: { gender: "Female", birthday: "1995-01-02" } };
      return { ...scene(`Garden ${i}`, "2026-12-10", site(900 + (i % 20), `Plot ${i % 20}`, `https://plot${i % 20}.com`)), performers: [{ id: tpdbUuid(5000 + i, 3), _id: 5000 + i, name: who.name, parent: who }] };
    });
    w.tpdb.scenes.push(...found);
    const prev = w.db.details.studio!;
    w.db.details.studio = (st) => (st.name.startsWith("Plot ") ? { urls: [{ url: `https://plot${st.name.slice(5)}.com/` }] } : prev(st));
    for (let i = 0; i < 20; i++) {
      const held = i % 5 === 0;
      w.db.scenes.push({ ...stashScene(200 + i, held ? `Garden ${i}` : `Shed ${i}`, held ? "2026-12-10" : "2026-12-01"), studio: { id: studioId(i), name: `Plot ${i}`, parent: null }, performers: [{ as: null, performer: { id: `sp-${i}`, name: `Grower ${i} Green`, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }] });
    }
    const stashdb = stashdbFetch(w.db);
    let sent = 0;
    const answer = async (request: HostFetchRequest) => {
      if (request.url.startsWith("https://api.theporndb.net/")) return w.tpdb.fetch(request);
      return down(sent++) ? { status: 503, headers: {}, body: "" } : stashdb(request);
    };
    const many = httpOf(answer).fetchMany;
    const passes = (requests: number) => mock.timers.setTime(Date.now() + Math.ceil(requests / 6) * 450);
    (w.h as unknown as { http: unknown }).http = {
      fetch: (r: HostFetchRequest) => (r.url.startsWith("https://api.theporndb.net/") || passes(1), answer(r)),
      fetchMany: (rs: HostFetchRequest[]) => (passes(rs.length), many(rs)),
    };
    const start = Date.now();
    await search(w, "Garden");
    const plots = w.h.storedItems(KIND).filter((i) => i.title.startsWith("Garden "));
    return { w, took: Date.now() - start, plots };
  }

  it("checks a whole page of never seen Studios and Performers with StashDB in one answer, several requests at once", withClock(T0, async () => {
    const { took, plots } = await garden();
    assert.equal(plots.length, 25, "the whole page, each Scene once");
    assert.equal(plots.filter((i) => i.id.startsWith("tpdb-")).length, 21, "StashDB's four in place of ThePornDB's");
    assert.ok(took < 8_000, `${took} ms; one by one its requests take longer`);
  }));

  it("loses only the Studios StashDB failed on when one request about them fails", withClock(T0, async () => {
    // Request 0 asks what the words name, 1 pairs the 20 Studios; 2 to 4 pair them again, eight a request.
    const { plots } = await garden((sent) => sent === 1 || sent === 3);
    assert.equal(plots.length, 17, "12 Studios' Scenes, five of them with two");
  }));

  it("asks about the Studios' days once more, ten a request, when a request about all of them fails", withClock(T0, async () => {
    const { plots } = await garden((sent) => sent === 2);
    assert.equal(plots.length, 25, "each Scene once");
  }));

  it("loses only the Studios whose days StashDB failed on twice", withClock(T0, async () => {
    // 2 reads the Studios' days, 3 and 4 read them again, ten Studios' each.
    const { plots } = await garden((sent) => sent === 2 || sent === 4);
    assert.equal(plots.length, 15, "the first ten Studios, five with two Scenes");
    assert.equal(plots.some((i) => i.title === "Garden 10"), false, "not known to be StashDB's or not: not kept");
  }));

  it("never writes that a Performer has no StashDB twin over a pairing another keep made meanwhile", withClock(T0, async () => {
    const { w } = await garden();
    const who = (i: number) => ({ id: `tpdb-${tpdbUuid(7000 + i, 2)}`, name: `Nobody ${i}`, disambiguation: null, gender: null, deleted: false, merged_into_id: null, aliases: [], identity: { birthday: "1990-01-01", links: [] } });
    const people = Array.from({ length: 7 }, (_, i) => who(i));
    const ref = { id: "sp-twin", name: "Nobody 0", disambiguation: null, gender: null, deleted: false, merged_into_id: null, aliases: [] };
    const stashdb = { performersByName: async (names: string[]) => (names.includes("Nobody 3") && (await writePair(w.h.kv, people[0]!.id, ref, T0)), names.map(() => [])) };
    const scenes = [{ ...stashScene(900, "Seven", "2026-12-10"), performers: people.map((performer) => ({ as: null, performer })) }] as never;
    const { twins } = await stashDbPerformersOf(w.h, stashdb as never, scenes, new Map(), T0);
    assert.equal((await readPair(w.h.kv, people[0]!.id))?.stashdb?.id, "sp-twin");
    assert.equal(twins.get(people[0]!.id)?.id, "sp-twin");
  }));

  it("asks for each linked Performer once, and for those StashDB merged them into together", withClock(T0, async () => {
    const h = new MemoryHost();
    const who = (i: number) => ({ id: `tpdb-${tpdbUuid(7000 + i, 2)}`, name: `Nobody ${i}`, disambiguation: null, gender: null, deleted: false, merged_into_id: null, aliases: [], identity: { birthday: null, links: ["https://nobody.example"], stashdb: `old-${i}` } });
    const people = [who(0), who(1)];
    const asked: string[][] = [];
    const performersById = async (ids: string[]) => {
      asked.push(ids);
      return ids.map((id) => ({ id, name: id, deleted: id.startsWith("old"), merged_into_id: id.startsWith("old") ? id.replace("old", "new") : null }));
    };
    const scenes = [{ ...stashScene(900, "Two", "2026-12-10"), performers: people.map((performer) => ({ as: null, performer })) }] as never;
    const { twins } = await stashDbPerformersOf(h, { performersById } as never, scenes, new Map(), T0);
    assert.deepEqual(people.map((p) => twins.get(p.id)?.id), ["new-0", "new-1"]);
    assert.deepEqual(asked, [["old-0", "old-1"], ["new-0", "new-1"]]);
  }));
});

describe("whether a StashDB Scene Matches a ThePornDB Scene", () => {
  const tp = (over: Partial<TpdbScene> = {}) => sceneFromThePornDB({ ...booty, ...over });
  const st = (over: Partial<StashScene> = {}) => ({ ...stashScene(1, "Behind The Booty", "2026-12-10"), ...over });
  const ada = { as: null, performer: { id: "sp-ada", name: "Ada Lane", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: ["Sisi"] } };

  it("on the paired Studio, the same day, a Performer in common", () => {
    assert.equal(stashDbSceneMatches(tp(), st(), BBC), true);
    assert.equal(stashDbSceneMatches(tp({ title: "Another Title Altogether" }), st(), BBC), true, "titles differ between sources");
  });

  it("refuses the ones that nearly fit", () => {
    assert.equal(stashDbSceneMatches(tp(), st({ release_date: "2026-12-11" }), BBC), false, "the next day");
    assert.equal(stashDbSceneMatches(tp(), st({ release_date: "2026-10-12" }), BBC), false, "the date read the other way round");
    assert.equal(stashDbSceneMatches(tp(), st({ studio: { id: "st-parent", name: "PervyPass", parent: null } }), BBC), false, "the parent Studio's Scene that day");
    assert.equal(stashDbSceneMatches(tp(), st({ performers: [ada] }), BBC), false, "another Performer that day, whose alias is only part of the name");
    assert.equal(stashDbSceneMatches(tp(), st({ deleted: true }), BBC), false, "a deleted Scene");
    assert.equal(stashDbSceneMatches(tp({ date: null }), st({ release_date: null }), BBC), false, "no date");
  });

  it("by the title when either lists no Performers", () => {
    assert.equal(stashDbSceneMatches(tp({ performers: [] }), st(), BBC), true);
    assert.equal(stashDbSceneMatches(tp({ performers: [], title: "Behind-the booty!" }), st(), BBC), true, "case and punctuation aside");
    assert.equal(stashDbSceneMatches(tp({ performers: [], title: "Behind The Booty 2" }), st(), BBC), false);
  });

  it("known limit: another Scene of the Studio that day with the same Performer is taken for StashDB's", () => {
    // StashDB holds only Part 1; ThePornDB's Part 2 of the same day and Performer is left out.
    assert.equal(stashDbSceneMatches(tp({ title: "Part 2" }), st({ title: "Part 1" }), BBC), true);
  });
});

describe("the same Studio across sources", () => {
  const stash = { name: "Only BBC", aliases: ["OnlyBBC"], urls: [{ url: "https://www.onlybbc.com/" }] };

  it("when the name and the site address agree", () => {
    assert.equal(sameStudioAcrossSources({ name: "Only BBC", url: "https://onlybbc.com" }, stash), true);
    assert.equal(sameStudioAcrossSources({ name: "onlybbc", url: "http://www.onlybbc.com/videos" }, stash), true, "an alias, case aside; the address's path aside");
  });

  it("on the name or an alias alone when ThePornDB has no address for it", () => {
    assert.equal(sameStudioAcrossSources({ name: "Only BBC", url: null }, stash), true);
    assert.equal(sameStudioAcrossSources({ name: "only-bbc", url: null }, stash), true, "an alias, case and punctuation aside");
  });

  it("refuses the ones that nearly fit", () => {
    assert.equal(sameStudioAcrossSources({ name: "Only BBC", url: "https://onlybbc.net" }, stash), false, "another address");
    assert.equal(sameStudioAcrossSources({ name: "Only BBC Selects", url: null }, stash), false, "no address, and another name");
    assert.equal(sameStudioAcrossSources({ name: "Only BBC Selects", url: "https://onlybbc.com" }, stash), false, "a Studio whose name starts the same, on the same site");
    assert.equal(sameStudioAcrossSources({ name: "PervyPass", url: "https://onlybbc.com" }, stash), false, "the network, on the site's address");
    assert.equal(sameStudioAcrossSources({ name: "Only BBC", url: "https://onlybbc.com" }, { ...stash, urls: [] }), false, "StashDB keeps no address");
    assert.equal(sameStudioAcrossSources({ name: "Only BBC", url: "https://onlybbc.com" }, { ...stash, deleted: true }), false, "a deleted Studio");
  });
});

describe("What to import's pickers with both keys", () => {
  /** The Owner typing, a pause of ThePornDB's pace (3 s) after the last. */
  async function options(w: { h: MemoryHost }, key: string, q: string) {
    mock.timers.setTime(Date.now() + 3_000);
    return (await handle({ method: "GET", path: `/ether/options/${key}?q=${encodeURIComponent(q)}` }, w.h)).body as unknown as { value: string; label: string; hint?: string }[];
  }

  it("search both sources, each choice naming its own, one choice for a name both hold", withClock(T0, async () => {
    const w = await bothKeys();
    w.tpdb.tags = [{ id: 1, uuid: tpdbUuid(1, 4), name: "Pool" }, { id: 2, uuid: tpdbUuid(2, 4), name: "Poolside" }];
    w.db.scenes[1]!.tags = [{ id: "t-pool", name: "Pool" }];
    const tags = await options(w, "excludeTags", "pool");
    assert.deepEqual(tags.map((o) => [o.value, o.hint]), [["Pool", "StashDB and ThePornDB"], ["Poolside", "ThePornDB"]]);
    const studios = await options(w, "excludeStudios", "solo");
    assert.deepEqual(studios.map((o) => [o.value, o.hint]), [["Solo Lounge", "ThePornDB"]]);
    const shared = await options(w, "excludeStudios", "only");
    assert.deepEqual(shared.map((o) => o.value), ["Only BBC"]);
    assert.match(shared[0]!.hint ?? "", /^StashDB and ThePornDB/);
  }));

  it("offer the ThePornDB names already kept while ThePornDB's pace says wait", withClock(T0, async () => {
    const w = await bothKeys();
    await favourite(w, `tpdb-${solo.uuid}`);
    await runBackgroundWork(w);
    w.tpdb.refuseAll = true;
    const studios = await options(w, "excludeStudios", "lounge");
    assert.deepEqual(studios.map((o) => [o.value, o.hint]), [["Solo Lounge", "ThePornDB"]]);
  }));
});

describe("which ThePornDB Scenes StashDB holds, read a Studio's day at a time", () => {
  /** StashDB's Only BBC with `count` Scenes a day on each of these days, the Performer `X<n>`, and the ThePornDB Scenes asked about. */
  function holds(days: Record<string, number>, extra: StashScene[] = []) {
    const db = new FakeStashDB();
    let k = 100;
    for (const [day, count] of Object.entries(days)) for (let i = 0; i < count; i++) db.scenes.push({ ...stashScene(k, `Filler ${k}`, day), performers: [{ as: null, performer: { id: `p${k}`, name: `X${k}`, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }] }), k++;
    db.scenes.push(...extra);
    db.details.studio = (st) => (st.id === BBC ? { urls: [{ url: "https://onlybbc.com/" }] } : {});
    const h = new MemoryHost();
    return { db, h, ask: (scenes: TpdbScene[]) => stashDbHolds(h, scenes.map(sceneFromThePornDB), T0, stashdbSource(db)) };
  }

  it("reads a day of more than a page of StashDB Scenes whole", async () => {
    // The fake's ids sort by number: the Scene asked about comes after 60 others that day.
    const w = holds({ "2026-12-10": 60 }, [stashScene(900, "Behind The Booty", "2026-12-10")]);
    const held = await w.ask([booty]);
    assert.deepEqual([...held.scenes], [`tpdb-${booty.id}`]);
  });

  it("reads past a day with a page of StashDB Scenes to the next day asked", async () => {
    const next = { ...booty, id: tpdbUuid(9001), date: "2026-12-11", title: "Next Day" };
    const w = holds({ "2026-12-10": 25 }, [stashScene(2, "Next Day", "2026-12-11")]);
    const held = await w.ask([{ ...booty, title: "Not On StashDB", performers: [] }, next]);
    assert.deepEqual([...held.scenes], [`tpdb-${next.id}`]);
  });

  it("finds the Scenes StashDB holds among more than a page of the Studio's in the days asked", async () => {
    const a = { ...booty, id: tpdbUuid(9002), date: "2026-12-10" };
    const b = { ...booty, id: tpdbUuid(9003), date: "2026-12-15" };
    const c = { ...booty, id: tpdbUuid(9004), date: "2026-12-13", performers: [] };
    const w = holds({ "2026-12-10": 10, "2026-12-11": 10, "2026-12-12": 10, "2026-12-13": 10, "2026-12-14": 10, "2026-12-15": 10 }, [stashScene(1, "Behind The Booty", "2026-12-10"), stashScene(2, "Behind The Booty", "2026-12-15")]);
    const held = await w.ask([a, b, c]);
    assert.deepEqual([...held.scenes].sort(), [`tpdb-${a.id}`, `tpdb-${b.id}`].sort(), "the day between, with no Scene of StashDB's that fits, is kept");
  });
});

describe("several StashDB Studios of one name, and a ThePornDB Studio with no address", () => {
  it("is held when any of them holds the Scene", async () => {
    const db = new FakeStashDB();
    const first = { id: "6a0c2b1e-0000-4000-8000-000000000001", name: "Girls", parent: null };
    const second = { id: "6a0c2b1e-0000-4000-8000-000000000002", name: "Girls", parent: null };
    db.scenes = [{ ...stashScene(1, "Elsewhere", "2026-12-01"), studio: first }, { ...stashScene(2, "Behind The Booty", "2026-12-10"), studio: second }];
    const girls = site(801, "Girls", null);
    const held = await stashDbHolds(new MemoryHost(), [sceneFromThePornDB({ ...booty, site: girls })], T0, stashdbSource(db));
    assert.deepEqual([...held.scenes], [`tpdb-${booty.id}`]);
  });
});

describe("StashDB's Studio search, and a ThePornDB Studio paired through it (stash-box's queryStudios)", () => {
  const studio = (id: string, name: string, parent: { id: string; name: string } | null = null) => ({ id, name, parent });
  const TEAM = "7a0c2b1e-0000-4000-8000-000000000001";
  const SUB = "7a0c2b1e-0000-4000-8000-000000000002";

  it("the fake answers as StashDB: `name` a substring of the name alone, `names` of the name, aliases and parent's name, `%` and `_` wildcards", async () => {
    const db = new FakeStashDB();
    db.scenes = [{ ...stashScene(1, "A", "2026-12-01"), studio: studio(TEAM, "TeamSkeet") }, { ...stashScene(2, "B", "2026-12-01"), studio: studio(SUB, "Exxxtra Small", studio(TEAM, "TeamSkeet")) }];
    db.details.studio = (s) => (s.id === SUB ? { aliases: ["XS Team"] } : {});
    const names = (list: { name: string }[]) => list.map((s) => s.name).sort();
    assert.deepEqual(names(db.studiosNameHolds("team skeet")), [], "punctuation and spaces count");
    assert.deepEqual(names(db.studiosNameHolds("team%skeet")), ["TeamSkeet"]);
    assert.deepEqual(names(db.studiosNameHolds("xs team")), [], "the name alone");
    assert.deepEqual(names(db.studiosNamesHold("xs team")), ["Exxxtra Small"], "an alias");
    assert.deepEqual(names(db.studiosNamesHold("teamskeet")), ["Exxxtra Small", "TeamSkeet"], "a parent's name");
    assert.deepEqual(names((await db.studios({ page: 1, per_page: 25, sort: "NAME", direction: "ASC", names: "xs team" })).studios), ["Exxxtra Small"]);
  });

  /** ThePornDB's `tpdbName` at `tpdbUrl` and StashDB's Only BBC renamed `stashName` (with `aliases`), its address `stashUrl`. */
  async function pairedAs(tpdbName: string, tpdbUrl: string | null, stashName: string, aliases: string[], stashUrl: string | null) {
    const db = new FakeStashDB();
    const renamed = { ...stashStudio, name: stashName };
    db.scenes = [{ ...stashScene(1, "Behind The Booty", "2026-12-10"), studio: renamed }];
    db.details.studio = (s) => (s.id === BBC ? { aliases, urls: stashUrl ? [{ url: stashUrl }] : [] } : {});
    const held = await stashDbHolds(new MemoryHost(), [sceneFromThePornDB({ ...booty, site: site(30247, tpdbName, tpdbUrl) })], T0, stashdbSource(db));
    return { held: [...held.scenes], asked: db.studiosLikeAsked };
  }

  it("pairs a Studio StashDB spells without the space or with other punctuation", async () => {
    assert.deepEqual((await pairedAs("Only BBC", "https://onlybbc.com", "OnlyBBC", [], "https://www.onlybbc.com/")).held, [`tpdb-${booty.id}`]);
    assert.deepEqual((await pairedAs("OnlyBBC", "https://onlybbc.com", "Only-BBC", [], "https://onlybbc.com/")).held, [`tpdb-${booty.id}`]);
  });

  it("pairs a Studio by a StashDB alias", async () => {
    assert.deepEqual((await pairedAs("Only Big BBC", "https://onlybbc.com", "OBBC Studio", ["Only Big BBC"], "https://onlybbc.com/")).held, [`tpdb-${booty.id}`]);
  });

  it("pairs a Studio found only by its address, when its name is an alias StashDB writes otherwise", async () => {
    assert.deepEqual((await pairedAs("O.B.B.C.", "https://onlybbc.com", "OBBC Studio", ["OBBC"], "https://www.onlybbc.com/")).held, [`tpdb-${booty.id}`]);
  });

  it("reads past a full page of other Studios the name's pattern finds, to the one that is it", async () => {
    const db = new FakeStashDB();
    const XART = "7a0c2b1e-0000-4000-8000-0000000000a7";
    // 60 Studios `x%art` finds that sort before X-Art: StashDB's first page of 50 holds none of it.
    const others = Array.from({ length: 60 }, (_, i) => ({ ...stashScene(100 + i, `Other ${i}`, "2026-12-01"), studio: studio(`7a0c2b1e-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`, `Sex Art ${String(i).padStart(2, "0")}`) }));
    db.scenes = [...others, { ...stashScene(1, "Behind The Booty", "2026-12-10"), studio: studio(XART, "X-Art") }];
    const xart = site(30500, "X-Art", null);
    const held = await stashDbHolds(new MemoryHost(), [sceneFromThePornDB({ ...booty, site: xart })], T0, stashdbSource(db));
    assert.deepEqual([...held.scenes], [`tpdb-${booty.id}`]);
  });

  it("pairs a Studio of the same name at another address, for the same Scene, and asks StashDB once a week", async () => {
    const w = await pairedAs("Only BBC", "https://pervypass.com", "OnlyBBC", [], "https://www.onlybbc.com/");
    assert.deepEqual(w.held, [`tpdb-${booty.id}`]);
    assert.deepEqual(w.asked, ["Only BBC"]);
    assert.deepEqual((await pairedAs("Only BBC", "https://pervypass.com", "OnlyBBC", [], null)).held, [`tpdb-${booty.id}`], "StashDB keeps no address");
    assert.deepEqual((await pairedAs("Only BBC", "https://pervypass.com", "OBBC Studio", ["Only BBC"], "https://onlybbc.com/")).held, [`tpdb-${booty.id}`], "by a StashDB alias");
  });

  it("refuses at another address what is not surely the same Scene, or the same name", async () => {
    /** What StashDB holds of `asked` (the Studio at its network's address), its own Scenes `stash`. */
    const heldOf = async (asked: TpdbScene, stash: StashScene[]) => {
      const db = new FakeStashDB();
      db.scenes = stash;
      db.details.studio = (s) => (s.id === BBC ? { urls: [{ url: "https://onlybbc.com/" }] } : {});
      const held = await stashDbHolds(new MemoryHost(), [sceneFromThePornDB({ ...asked, site: site(30247, asked.site!.name, "https://pervypass.com") })], T0, stashdbSource(db));
      return [...held.scenes];
    };
    const same = stashScene(1, "Behind The Booty", "2026-12-10");
    assert.deepEqual(await heldOf(booty, [same]), [`tpdb-${booty.id}`]);
    assert.deepEqual(await heldOf({ ...booty, title: "Behind The Booty 2" }, [same]), [], "another title");
    assert.deepEqual(await heldOf({ ...booty, date: "2026-12-11" }, [same]), [], "the next day");
    assert.deepEqual(await heldOf({ ...booty, performers: [] }, [same]), [], "no Performers on ThePornDB");
    assert.deepEqual(await heldOf(booty, [{ ...same, performers: [] }]), [], "no Performers on StashDB");
    assert.deepEqual(await heldOf(booty, [{ ...same, performers: [{ as: null, performer: { ...same.performers[0]!.performer, id: "other", name: "Another One", aliases: [] } }] }]), [], "another Performer");
    assert.deepEqual(await heldOf({ ...booty, site: site(30247, "Only BBC Selects", null) }, [same]), [], "a Studio whose name starts the same");
    assert.deepEqual(await heldOf({ ...booty, site: site(30247, "PervyPass", null) }, [same]), [], "the network's own name");
  });

  it("uses the Studio whose address agrees alone, when another has the same name", async () => {
    const db = new FakeStashDB();
    const other = "7a0c2b1e-0000-4000-8000-0000000000b8";
    db.scenes = [stashScene(2, "Elsewhere", "2026-12-01"), { ...stashScene(1, "Behind The Booty", "2026-12-10"), studio: studio(other, "Only BBC") }];
    db.details.studio = (s) => ({ urls: [{ url: s.id === BBC ? "https://onlybbc.com/" : "https://elsewhere.example/" }] });
    const held = await stashDbHolds(new MemoryHost(), [sceneFromThePornDB(booty)], T0, stashdbSource(db));
    assert.deepEqual([...held.scenes], []);
    assert.deepEqual([...held.studios.values()], [[BBC]]);
  });
});

describe("a Studio StashDB names with its web ending (`Garden Lane.net`) and ThePornDB without", () => {
  const PLAIN = "7a0c2b1e-0000-4000-8000-0000000000c1";
  const ENDED = "7a0c2b1e-0000-4000-8000-0000000000c2";
  const lane = (name: string, url: string | null) => ({ ...booty, site: site(30600, name, url) });
  const HELD = [`tpdb-${booty.id}`];

  /** Which of these StashDB Studios `asked`'s pairs with, and whether StashDB holds that Scene: each Studio holds it, but `lacking` holds another of the day and Performer. */
  async function paired(asked: TpdbScene, studios: { id: string; name: string; url: string | null; lacking?: true }[]) {
    const db = new FakeStashDB();
    db.scenes = studios.map((s, i) => ({ ...stashScene(i + 1, s.lacking ? "Another That Day" : "Behind The Booty", "2026-12-10"), studio: { id: s.id, name: s.name, parent: null } }));
    db.details.studio = (st) => ({ urls: studios.filter((s) => s.id === st.id && s.url).map((s) => ({ url: s.url! })) });
    const held = await stashDbHolds(new MemoryHost(), [sceneFromThePornDB(asked)], T0, stashdbSource(db));
    return { held: [...held.scenes], studios: [...held.studios.values()].flat() };
  }

  it("is one Studio, at the same address, at another or with none", async () => {
    for (const url of ["https://gardenlane.net", "https://network.example", null]) {
      assert.deepEqual(await paired(lane("Garden Lane", url), [{ id: ENDED, name: "GardenLane.net", url: "https://gardenlane.net/" }]), { held: HELD, studios: [ENDED] }, String(url));
    }
  });

  it("holds only what is surely the same Scene unless the addresses agree", async () => {
    const other = [{ id: ENDED, name: "GardenLane.net", url: "https://gardenlane.net/", lacking: true as const }];
    assert.deepEqual((await paired(lane("Garden Lane", null), other)).held, [], "ThePornDB has no address: it may be another Garden Lane");
    assert.deepEqual((await paired(lane("Garden Lane", "https://gardenlane.com"), other)).held, []);
    assert.deepEqual((await paired(lane("Garden Lane", "https://gardenlane.net"), other)).held, HELD);
  });

  it("where StashDB has both, each ThePornDB Studio is the one of its exact name", async () => {
    const both = [{ id: PLAIN, name: "Garden Lane", url: "https://gardenlane.com/" }, { id: ENDED, name: "GardenLane.net", url: "https://gardenlane.net/" }];
    for (const url of ["https://gardenlane.com", "https://network.example", null, "https://gardenlane.net"]) {
      assert.deepEqual((await paired(lane("Garden Lane", url), both)).studios, [PLAIN], String(url));
    }
    assert.deepEqual((await paired(lane("Garden Lane.net", "https://gardenlane.net"), both)).studios, [ENDED]);
  });

  it("reads on past the one with a web ending for a Studio of the exact name", async () => {
    const other = Array.from({ length: 60 }, (_, i) => ({ id: `7a0c2b1e-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`, name: `A Garden Lane ${String(i).padStart(2, "0")}`, url: null }));
    // The one with the ending is found at once, by its address; the exact name is on the name's second page.
    const both = [...other, { id: ENDED, name: "Garden Lane.net", url: "https://gardenlane.net/" }, { id: PLAIN, name: "Garden Lane", url: null }];
    assert.deepEqual((await paired(lane("Garden Lane", null), both)).studios, [PLAIN]);
  });

  it("where ThePornDB has both, a Favourite StashDB Studio's is the one of its exact name", async () => {
    const ended = site(30601, "Garden Lane.net", "https://gardenlane.net");
    const plain = site(30602, "Garden Lane", "https://gardenlane.net");
    const stash = { name: "GardenLane.net", aliases: [], urls: [{ url: "https://gardenlane.net/" }] };
    const twin = (sites: TpdbSite[]) => thePornDBStudioOf({ get: async () => ({ data: sites }) } as unknown as ThePornDB, stash);
    assert.equal(await twin([plain, ended]), `tpdb-${ended.uuid}`);
    assert.equal(await twin([plain]), `tpdb-${plain.uuid}`);
    assert.equal(await twin([plain, { ...ended, url: "https://elsewhere.example" }]), null, "its own name at another address: neither is surely it");
    assert.equal(await twin([{ ...plain, url: null }]), null, "a walk needs the address");
  });

  it("refuses the names that nearly fit", async () => {
    const refused = async (tpdb: string, stash: string) => assert.deepEqual((await paired(lane(tpdb, "https://gardenlane.net"), [{ id: ENDED, name: stash, url: "https://gardenlane.net/" }])).studios, [], `${tpdb} / ${stash}`);
    await refused("Garden Lane", "Garden Lane Net");
    await refused("Garden Lane", "Garden Lane.net Classics");
    await refused("Gardenla", "Gardenlanet");
    await refused("Pla", "Planet");
    await refused("Garden Lane", "Garden Lane Two.net");
    await refused("Garden Lane", "Garden Lane.vol");
  });
});

describe("StashDB's key removed from an install with both keys", () => {
  const search = (w: { h: MemoryHost }, q: string) => stashGraphQL(w, "FindScenes", "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count } }", { filter: { q, page: 1 } });

  /** Both keys, two searches kept (Only BBC paired with StashDB's, Solo Lounge with none), the Catalogue built; then StashDB's key removed. */
  async function removed() {
    const w = await bothKeys();
    await w.h.kv.put(STATE_KEY, JSON.stringify({ version: 1, scenesSince: new Date(T0).toISOString(), editsSince: null, run: null, lastError: null, lastFinished: T0 }));
    await search(w, "Late");
    await search(w, "Morning");
    await runBackgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "Late Checkout", "Morning Light", "Pool Party"]);
    w.h.secrets.delete(API_KEY_SECRET);
    return w;
  }

  it("keeps what Viewers look up of a Studio StashDB was found not to hold, and nothing of one it holds", withClock(T0, async () => {
    const w = await removed();
    w.tpdb.scenes.push(scene("Party Light", "2026-12-16", solo), scene("Party Fresh", "2026-12-16", onlyBBC));
    await search(w, "Party");
    await runBackgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "Late Checkout", "Morning Light", "Party Light", "Pool Party"]);
    assert.ok(!ids(w).includes(`tpdb-${pool.id}`), "StashDB's Pool Party is not kept again");
  }));

  it("walks no Favourite's history, imports no Studio by itself, and says so in Needs attention", withClock(T0, async () => {
    const w = await removed();
    await favourite(w, `tpdb-${onlyBBC.uuid}`);
    await runBackgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "Late Checkout", "Morning Light", "Pool Party"], "no walk: First Ever waits");
    const attention = (await statusPage(w.h)).data.attention.find((r) => r.key === "stashdb-key-removed");
    assert.match(String(attention?.value), /StashDB's key was removed: ThePornDB adds only what Viewers look up until it is back/);

    // The key back: the walk goes on.
    w.h.secrets.set(API_KEY_SECRET, "key");
    mock.timers.setTime(Date.now() + 2 * 3_600_000);
    await runBackgroundWork(w);
    assert.ok(w.kept().includes("First Ever"));
    assert.equal((await statusPage(w.h)).data.attention.find((r) => r.key === "stashdb-key-removed"), undefined);
  }));

  it("is told apart from an install that never had StashDB's key", withClock(T0, async () => {
    const w = await bothKeys();
    w.h.secrets.delete(API_KEY_SECRET);
    assert.equal(await stashDbKeyRemoved(w.h), false);
  }));
});

describe("both keys: a Favourite whose ThePornDB Scenes StashDB holds every one of", () => {
  it("still has its new ThePornDB Scenes brought by the sync, though nothing of ThePornDB's is held", withClock(T0, async () => {
    const w = await bothKeys();
    w.tpdb.scenes = [booty, pool, ...soloScenes];
    await favourite(w, BBC);
    await runBackgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "Pool Party"], "nothing of ThePornDB's kept");
    mock.timers.setTime(Date.now() + 10 * 60_000);
    const stamp = new Date(Date.now()).toISOString();
    w.tpdb.scenes.push({ ...scene("After All", "2026-12-17", onlyBBC), created: stamp, last_updated: stamp });
    mock.timers.setTime(Date.now() + 2 * 3_600_000);
    await runBackgroundWork(w);
    assert.deepEqual(w.kept(), ["After All", "Behind The Booty", "Pool Party"]);
  }));

  it("made before ThePornDB's token was saved, has its gaps walked once it is", withClock(T0, async () => {
    const w = await bothKeys();
    w.h.secrets.delete(THEPORNDB_KEY_SECRET);
    await favourite(w, BBC);
    w.h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
    await runBackgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "First Ever", "Late Checkout", "Pool Party"]);
  }));
});
