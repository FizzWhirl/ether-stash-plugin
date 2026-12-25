// Lookups (`src/lookups/`): the shared cases (`src/testing/lookup-cases.ts`) run against each
// adapter, ThePornDB's over the ThePornDB fake; and the asks' storage, at most `MAX_ASKS`.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { ASK_PREFIX, MAX_ASKS, openAsks } from "../src/lookups/lookups.ts";
import type { StashPerformerRef, StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { latestFirst, LOOKUP_T0, LOOKUP_WORLD, lookupCases, scrolled, type LookupScene } from "../src/testing/lookup-cases.ts";
import { tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { runBackgroundWork, STASH_GRAPHQL, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import { handle } from "../src/plugin.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { keepThePornDBScenes } from "../src/theporndb/keep.ts";
import { sceneFromThePornDB } from "../src/theporndb/source.ts";
import { askThePornDB, thePornDBLookups } from "../src/theporndb/on-demand.ts";

const site = (n: number, name: string): TpdbSite => ({ uuid: tpdbUuid(n, 1), id: n, parent_id: null, network_id: null, name, url: null });
const harbour = site(41, "Harbour Pictures");
const dawn = site(42, "Dawn Studio");
const rooftop = { id: 70, uuid: tpdbUuid(70, 4), name: "Rooftop" };
const performer = { id: tpdbUuid(9, 2), _id: 9, name: "Ava Lune", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };

function tpdbOf(s: LookupScene): TpdbScene {
  return {
    ...tpdbScene(s.n, s.date, LOOKUP_T0 - 86_400_000),
    title: s.title,
    created: `${s.date}T12:00:00.000000Z`,
    site: s.studio === "harbour" ? harbour : dawn,
    performers: s.withPerformer ? [{ id: tpdbUuid(500 + s.n, 3), _id: 500 + s.n, name: "Ava Lune", parent: performer }] : [],
    tags: s.withTag ? [rooftop] : [],
    duration: 1800,
  };
}

lookupCases("ThePornDB", (world) => {
  const w = thePornDBInstall();
  w.tpdb.scenes = world.map(tpdbOf);
  w.tpdb.sites = [harbour, dawn];
  w.tpdb.performers = [performer];
  w.tpdb.tags = [rooftop];
  return {
    w,
    ids: { harbour: `tpdb-${harbour.uuid}`, dawn: `tpdb-${dawn.uuid}`, performer: `tpdb-${performer.id}`, tag: `tpdb-${rooftop.uuid}` },
    requests: () => w.tpdb.received.length,
    pagesAsked: () => w.tpdb.received.map((r) => new URL(r.url)).filter((u) => u.pathname === "/scenes" && !u.searchParams.has("q")).map((u) => Number(u.searchParams.get("page"))),
    slow: (on) => void (w.tpdb.slowMs = on ? 60_000 : 0),
  };
});

const HARBOUR = "5b0c2b1e-0000-4000-8000-0000000000a1";
const DAWN = "5b0c2b1e-0000-4000-8000-0000000000a2";
const AVA = "5b0c2b1e-0000-4000-8000-0000000000a3";
const ROOFTOP = "5b0c2b1e-0000-4000-8000-0000000000a4";
const ava: StashPerformerRef = { id: AVA, name: "Ava Lune", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] };

function stashOf(s: LookupScene): StashScene {
  return {
    ...FakeStashDB.scene(s.n, LOOKUP_T0 - 86_400_000),
    id: `5b0c2b1e-0000-4000-8000-${String(s.n).padStart(12, "0")}`,
    title: s.title,
    release_date: s.date,
    duration: 1800,
    studio: s.studio === "harbour" ? { id: HARBOUR, name: "Harbour Pictures", parent: null } : { id: DAWN, name: "Dawn Studio", parent: null },
    performers: s.withPerformer ? [{ as: null, performer: ava }] : [],
    tags: s.withTag ? [{ id: ROOFTOP, name: "Rooftop" }] : [],
  };
}

/** StashDB's Scope Recent days only (0 days, so a test sees only what it drives), over the StashDB fake. */
lookupCases("StashDB", (world) => {
  const db = new FakeStashDB();
  db.scenes = world.map(stashOf);
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "recent", recentDays: 0 }) };
  const wire = stashdbFetch(db);
  const scenesAsked: HostFetchRequest[] = [];
  let slowMs = 0;
  (h as unknown as { http: unknown }).http = httpOf(async (request: HostFetchRequest) => {
    const body = request.body ?? "";
    if (/searchScenes|queryScenes/.test(body)) scenesAsked.push(request);
    if (slowMs > 0 && request.timeoutMs !== undefined && slowMs > request.timeoutMs) throw new Error("context deadline exceeded");
    return wire(request);
  });
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  const lists = () => scenesAsked.map((r) => JSON.parse(r.body ?? "{}") as { query: string; variables: { input?: { page: number } } }).filter((b) => b.query.includes("queryScenes"));
  return {
    w: { h },
    ids: { harbour: HARBOUR, dawn: DAWN, performer: AVA, tag: ROOFTOP },
    requests: () => scenesAsked.length,
    pagesAsked: () => lists().map((b) => b.variables.input!.page),
    slow: (on) => void (slowMs = on ? 60_000 : 0),
  };
});

describe("A list in another order than its source's, scrolled while its Scenes are fetched", () => {
  const SCENES = "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count scenes { title } } }";
  type Page = { count: number; scenes: { title: string }[] };
  const roofs = Array.from({ length: 130 }, (_, i): LookupScene => ({ n: 301 + i, title: `Rooftop ${String(i + 1).padStart(3, "0")}`, date: new Date(Date.UTC(2026, 10, 30 - i)).toISOString().slice(0, 10), studio: "harbour", withPerformer: false, withTag: true }));
  const oldestFirst = roofs.map((s) => s.title).reverse();
  const find = async (w: { h: MemoryHost }, page: number) => (await stashGraphQL(w, "FindScenes", SCENES, { filter: { q: "rooftop", page, per_page: 20, sort: "date", direction: "ASC" } })).findScenes as Page;
  const install = (sources: "ThePornDB alone" | "StashDB alone" | "both keys") => {
    const db = new FakeStashDB();
    let sent = 0;
    const w = { ...thePornDBInstall(), db, requests: () => sent };
    latestFirst(w.h);
    // The sources find the newest first and the app lists the oldest first: every page fetched sorts ahead.
    w.tpdb.scenes = roofs.map(tpdbOf);
    w.tpdb.sites = [harbour, dawn];
    w.tpdb.tags = [rooftop];
    const [ours, wire] = [w.h.http!, stashdbFetch(db)];
    (w.h as unknown as { http: unknown }).http = httpOf((r: HostFetchRequest) => {
      sent++;
      return r.url.includes("theporndb") ? (ours.fetch(r) as never) : wire(r);
    });
    if (sources === "ThePornDB alone") return w;
    // Beside ThePornDB, StashDB has a third of them, and is the record for those.
    db.scenes = roofs.filter((_, i) => sources === "StashDB alone" || i % 3 === 0).map(stashOf);
    if (sources === "StashDB alone") w.h.secrets.delete(THEPORNDB_KEY_SECRET);
    w.h.secrets.set(API_KEY_SECRET, "key");
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "recent", recentDays: 0, theporndbRecentDays: 0 }) };
    return w;
  };

  for (const sources of ["ThePornDB alone", "StashDB alone", "both keys"] as const) {
    it(`shows each Scene once and leaves none out, with ${sources}`, withClock(LOOKUP_T0, async () => {
      const w = install(sources);
      const shown = await scrolled(async (page) => (await find(w, page)).scenes.map((s) => s.title), 20);
      assert.deepEqual([...shown].sort(), [...oldestFirst].sort(), "every Scene, each once");
      assert.deepEqual((await find(w, 1)).scenes.map((s) => s.title), oldestFirst.slice(0, 20), "opened again, the whole list in the app's order");
    }));

    it(`shows each Scene of a search once in random order, every page full, with ${sources}`, withClock(LOOKUP_T0, async () => {
      const w = install(sources);
      const shown: string[] = [];
      for (let page = 1; page <= 7; page++) {
        const { scenes } = (await stashGraphQL(w, "FindScenes", SCENES, { filter: { q: "rooftop", page, per_page: 20, sort: "random_7" } })).findScenes as Page;
        assert.equal(scenes.length, page < 7 ? 20 : 10, `page ${page}`);
        shown.push(...scenes.map((s) => s.title));
        mock.timers.setTime(Date.now() + 3_000);
      }
      assert.deepEqual([...shown].sort(), [...oldestFirst].sort());
    }));

    it(`counts more than it has shown until the source has no more, with ${sources}`, withClock(LOOKUP_T0, async () => {
      const w = install(sources);
      let shown = 0;
      for (let page = 1; page <= 7; page++) {
        const { count, scenes } = await find(w, page);
        shown += scenes.length;
        assert.ok(shown === roofs.length ? count === shown : count > shown, `page ${page}: ${shown} shown, count ${count}`);
        mock.timers.setTime(Date.now() + 3_000);
      }
    }));
  }

  for (const sources of ["ThePornDB alone", "StashDB alone"] as const) {
    for (const [sort, direction] of [["title", "ASC"], ["date", "ASC"], ["title", "DESC"], ["random_7", "ASC"], ["random", "DESC"]] as const) {
      for (const list of ["studios", "performers", "tags"] as const) {
        it(`scrolls a page of ${list} by ${sort} ${direction}, each page full and each Scene once, with ${sources}`, withClock(LOOKUP_T0, async () => {
          // In a title order that is not the source's, by date; the Performer in every one.
          const titled = roofs.map((s, i) => ({ ...s, title: `Rooftop ${String((i * 77) % roofs.length).padStart(3, "0")}`, withPerformer: true }));
          const ids = sources === "StashDB alone" ? { studios: HARBOUR, performers: AVA, tags: ROOFTOP } : { studios: `tpdb-${harbour.uuid}`, performers: `tpdb-${performer.id}`, tags: `tpdb-${rooftop.uuid}` };
          const LISTED = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { title } } }";
          /** Every page of the list, and the requests they sent. */
          const scroll = async (order: { sort: string; direction: string }) => {
            const w = install(sources);
            w.tpdb.scenes = titled.map(tpdbOf);
            w.tpdb.performers = [performer];
            w.db.scenes = titled.map(stashOf);
            // The Viewer reaches a Tag from a Scene of it.
            if (list === "tags") await find(w, 1);
            mock.timers.setTime(Date.now() + 3_000);
            const page = async (n: number) => (await stashGraphQL(w, "FindScenes", LISTED, { filter: { page: n, per_page: 20, ...order }, scene_filter: { [list]: { value: [ids[list]], modifier: list === "tags" ? "INCLUDES_ALL" : "INCLUDES", depth: 0 } } })).findScenes as Page;
            const before = w.requests();
            const pages: string[][] = [];
            for (let n = 1; n <= 7; n++) {
              const { count, scenes } = await page(n);
              assert.deepEqual([count, scenes.length], [130, n < 7 ? 20 : 10], `page ${n}`);
              pages.push(scenes.map((s) => s.title));
              mock.timers.setTime(Date.now() + 3_000);
            }
            const requests = w.requests() - before;
            assert.deepEqual((await page(3)).scenes.map((s) => s.title), pages[2], "a page asked again");
            assert.equal(w.requests() - before, requests, "asks nothing");
            return { shown: pages.flat(), requests };
          };
          const { shown, requests } = await scroll({ sort, direction });
          assert.deepEqual([...shown].sort(), titled.map((s) => s.title).sort(), "every Scene, each once");
          assert.equal(requests, (await scroll({ sort: "date", direction: "DESC" })).requests, "as many requests as newest first");
        }));
      }
    }
  }
});

describe("A Studio's page, scrolled while the Catalogue is importing", () => {
  const LISTED = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { title } } }";
  for (const [sort, imported] of [["title", 2_300], ["title", 30_000], ["random_7", 2_300], ["random_7", 30_000]] as const) {
    it(`by ${sort} shows every Scene, each page full, with ${imported} Scenes of other Studios added after each page`, withClock(LOOKUP_T0, async () => {
      const w = thePornDBInstall();
      const nights = Array.from({ length: 200 }, (_, i): LookupScene => ({ n: 301 + i, title: `Night ${String((i * 77) % 200).padStart(3, "0")}`, date: new Date(Date.UTC(2026, 10, 30 - i)).toISOString().slice(0, 10), studio: "harbour", withPerformer: false, withTag: false }));
      w.tpdb.scenes = nights.map(tpdbOf);
      w.tpdb.sites = [harbour, dawn];
      const shown: string[] = [];
      for (let page = 1; page <= 5; page++) {
        const { scenes } = (await stashGraphQL(w, "FindScenes", LISTED, { filter: { page, per_page: 40, sort, direction: "ASC" }, scene_filter: { studios: { value: [`tpdb-${harbour.uuid}`], modifier: "INCLUDES", depth: 0 } } })).findScenes as { scenes: { title: string }[] };
        assert.equal(scenes.length, 40, `page ${page}`);
        shown.push(...scenes.map((s) => s.title));
        const held = w.h.storedItems(KIND)[0]!;
        if (page <= 2) {
          await w.h.kinds.upsert(KIND, Array.from({ length: imported }, (_, i) => {
            const id = `tpdb-5b0c2b1e-0000-4000-8000-${String(page * 100_000 + i).padStart(12, "0")}`;
            return { ...held, id, title: `Other ${i}`, fields: { ...held.fields, stashId: id, studio: "Dawn Studio", studioId: `tpdb-${dawn.uuid}`, network: "Dawn Studio" } };
          }));
        }
        mock.timers.setTime(Date.now() + 60_000);
      }
      assert.deepEqual(shown.sort(), nights.map((s) => s.title).sort());
    }));
  }
});

describe("A Studio of more Scenes than a random order holds", () => {
  it("is shown whole in random order, each Scene once, though only its last pages are still fetched", withClock(LOOKUP_T0, async () => {
    const LISTED = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { title } } }";
    const w = thePornDBInstall();
    const nights = Array.from({ length: 3_600 }, (_, i): LookupScene => ({ n: 1_001 + i, title: `Night ${i}`, date: new Date(Date.UTC(2026, 10, 30 - i)).toISOString().slice(0, 10), studio: "harbour", withPerformer: false, withTag: false }));
    w.tpdb.scenes = nights.map(tpdbOf);
    w.tpdb.sites = [harbour, dawn];
    await keepThePornDBScenes(w.h, nights.slice(0, 3_400).map((s) => sceneFromThePornDB(tpdbOf(s))), Date.now());
    mock.timers.setTime(Date.now() + 60_000);
    const shown: string[] = [];
    for (let page = 1; page <= 36; page++) {
      const { scenes } = (await stashGraphQL(w, "FindScenes", LISTED, { filter: { page, per_page: 100, sort: "random_7" }, scene_filter: { studios: { value: [`tpdb-${harbour.uuid}`], modifier: "INCLUDES", depth: 0 } } })).findScenes as { scenes: { title: string }[] };
      assert.equal(scenes.length, 100, `page ${page}`);
      shown.push(...scenes.map((s) => s.title));
      mock.timers.setTime(Date.now() + 60_000);
    }
    assert.equal(new Set(shown).size, 3_600);
  }));
});

describe("ThePornDB's Background work after a Viewer's request", () => {
  it("fetches a Studio's list on from the pages the request kept, newest first, and walks it not again", withClock(LOOKUP_T0, async () => {
    const w = thePornDBInstall();
    w.tpdb.scenes = LOOKUP_WORLD.map(tpdbOf);
    w.tpdb.sites = [harbour, dawn];
    w.tpdb.performers = [performer];
    const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count } }";
    await stashGraphQL(w, "FindScenes", SCENES, { filter: { page: 1, per_page: 30, sort: "date", direction: "DESC" }, scene_filter: { studios: { value: [`tpdb-${harbour.uuid}`], modifier: "INCLUDES" } } });
    const lists = () => w.tpdb.received.map((r) => new URL(r.url)).filter((u) => u.pathname === "/scenes" && u.searchParams.get("site_id") === String(harbour.id) && u.searchParams.has("page"));
    assert.deepEqual(lists().map((u) => u.searchParams.get("page")), ["1", "2"], "the request kept the newest two pages");
    await runBackgroundWork(w);
    await runBackgroundWork(w);
    const asked = lists().map((u) => `${u.searchParams.get("orderBy")} ${u.searchParams.get("page")}`);
    assert.deepEqual(asked, ["recently_released 1", "recently_released 2", "recently_released 3"], "only the page after them, newest first, once");
    assert.equal(w.h.storedItems(KIND).filter((i) => i.title.startsWith("Harbour")).length, 70, "the whole list kept");
  }));
});

describe("A ThePornDB Tag's page", () => {
  const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { title } } }";
  type Found = { count: number; scenes: { title: string }[] };
  /** A FindScenes Ether took `agoMs` before now (its deadline header). */
  const arrived = async (w: { h: MemoryHost }, agoMs: number, filter: Record<string, unknown>, sceneFilter: Record<string, unknown> = {}) => {
    const deadline = new Date(Math.floor((Date.now() - agoMs + 30_000) / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const body = JSON.stringify({ operationName: "FindScenes", query: SCENES, variables: { filter, scene_filter: sceneFilter } });
    const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12", "X-Ether-Deadline": deadline }, body }, w.h);
    return ((typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { data: { findScenes: Found } }).data.findScenes;
  };
  const world = () => {
    const w = thePornDBInstall();
    w.tpdb.scenes = LOOKUP_WORLD.map(tpdbOf);
    w.tpdb.sites = [harbour, dawn];
    w.tpdb.tags = [rooftop];
    return w;
  };
  const tag = { tags: { value: [`tpdb-${rooftop.uuid}`], modifier: "INCLUDES_ALL", depth: 0 } };

  it("looks the Tag's number up once when no Scene a request fetched named it", withClock(LOOKUP_T0, async () => {
    const w = world();
    // The Scene that names the Tag kept by Background work, not by a Viewer's request.
    await arrived(w, 12_000, { q: "Harbour Nights 70" });
    await runBackgroundWork(w);
    mock.timers.setTime(Date.now() + 60_000);
    const found = await arrived(w, 0, { page: 1, per_page: 30, sort: "date", direction: "DESC" }, tag);
    assert.equal(found.count, 35);
    const lookUps = w.tpdb.received.map((r) => new URL(r.url)).filter((u) => u.pathname === "/tags");
    assert.deepEqual(lookUps.map((u) => u.searchParams.get("q")), ["Rooftop"], "one look-up, by the name its Scene gave it");
  }));

  it("is fetched by Background work when the request was out of time", withClock(LOOKUP_T0, async () => {
    const w = world();
    await arrived(w, 0, { q: "Harbour Nights 70" });
    mock.timers.setTime(Date.now() + 60_000);
    const late = await arrived(w, 12_000, { page: 1, per_page: 30, sort: "date", direction: "DESC" }, tag);
    assert.equal(late.count, 1, "what is held");
    await runBackgroundWork(w);
    mock.timers.setTime(Date.now() + 60_000);
    assert.equal(w.h.storedItems(KIND).filter((i) => i.title.startsWith("Harbour")).length, 35, "the Tag's Scenes kept, newest first");
  }));
});

describe("Lookups' asks in storage", () => {
  it(`keeps at most ${MAX_ASKS} asks, the oldest done one forgotten first`, withClock(LOOKUP_T0, async () => {
    const w = thePornDBInstall();
    // A thousand asks fetched in the last days, the oldest first, and some new ones left after them.
    for (let i = 0; i < MAX_ASKS; i++) {
      const at = Date.now() - 3 * 86_400_000 + i * 60_000;
      await w.h.kv.put(`${ASK_PREFIX}theporndb/search/done${i}`, JSON.stringify({ v: 1, ask: { kind: "search", term: `done ${i}` }, askedAt: at, doneAt: at }));
    }
    for (const term of ["first new", "second new", "third new"]) assert.ok(await askThePornDB(w.h, { kind: "search", term }, Date.now()));
    await runBackgroundWork(w);
    const keys = w.h.kv.list(ASK_PREFIX) as string[];
    assert.ok(keys.length <= MAX_ASKS, `${keys.length} asks kept`);
    for (const i of [0, 1, 2]) assert.ok(!keys.includes(`${ASK_PREFIX}theporndb/search/done${i}`), `the oldest done ask ${i} forgotten`);
    assert.ok(keys.includes(`${ASK_PREFIX}theporndb/search/done3`), "the next oldest kept");
    assert.equal(keys.filter((k) => !k.includes("/done")).length, 3, "the new asks kept, and fetched");
  }));

  it("forgets a done ask with Scenes still to keep after those with nothing left", withClock(LOOKUP_T0, async () => {
    const w = thePornDBInstall();
    for (let i = 0; i <= MAX_ASKS; i++) {
      const at = Date.now() - 3 * 86_400_000 + i * 60_000;
      await w.h.kv.put(`${ASK_PREFIX}theporndb/search/done${i}`, JSON.stringify({ v: 1, ask: { kind: "search", term: `done ${i}` }, askedAt: at, doneAt: at, ...(i === 0 ? { unpaired: [{ page: 1, ids: ["tpdb-x"], tries: 0 }] } : {}) }));
    }
    const open = await openAsks(w.h, thePornDBLookups, Date.now());
    assert.deepEqual(open.map(({ key }) => key), [`${ASK_PREFIX}theporndb/search/done0`]);
  }));
});

describe("What to import changed after a search", () => {
  const SCENES = "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count scenes { title } } }";
  const search = async (w: { h: MemoryHost }, q: string) => ((await stashGraphQL(w, "FindScenes", SCENES, { filter: { q, page: 1, per_page: 100 } })).findScenes as { scenes: { title: string }[] }).scenes.map((s) => s.title);
  /** The Owner saves settings: Ether hands them over, then stores them. */
  const world = () => {
    const w = thePornDBInstall();
    w.tpdb.scenes = LOOKUP_WORLD.slice(0, 20).map(tpdbOf);
    w.tpdb.sites = [harbour, dawn];
    w.tpdb.performers = [performer];
    w.tpdb.tags = [rooftop];
    let settings: Record<string, unknown> = { hintProviders: false, theporndbRecentDays: 0 };
    (w.h as unknown as { settings: unknown }).settings = { get: () => settings };
    const save = async (change: Record<string, unknown>) => {
      const next = { ...settings, ...change };
      await handle({ method: "POST", path: "/ether/configure", body: next }, w.h);
      settings = next;
      mock.timers.setTime(Date.now() + 20_000);
    };
    return { w, save };
  };

  it("stands when only the Scope's dates change, as a lookup keeps Scenes of any date", withClock(LOOKUP_T0, async () => {
    const { w, save } = world();
    await save({ stashdbScope: "fromYear", importFromYear: 2020 });
    await save({ stashdbScope: "recent", recentDays: 30 });
    assert.equal(await w.h.kv.get("lookups/widened-at"), null);
  }));

  it("finds a Tag's Scenes again at once when the Tag is put back, though the search was made while it was left out", withClock(LOOKUP_T0, async () => {
    const { w, save } = world();
    await save({ excludeTags: ["Rooftop"] });
    assert.equal((await search(w, "Harbour Nights")).length, 10, "the Tag's Scenes left out");
    await save({ excludeTags: [] });
    assert.equal((await search(w, "Harbour Nights")).length, 20, "all of them, the same day");
  }));

  it("asks the source nothing more when the choice lets no more in", withClock(LOOKUP_T0, async () => {
    const { w, save } = world();
    await search(w, "Harbour Nights");
    const asked = w.tpdb.received.length;
    await save({ excludeTags: ["Rooftop"], prepareAhead: false });
    await search(w, "Harbour Nights");
    assert.equal(w.tpdb.received.length, asked);
  }));
});

describe("A list's name sent as a search", () => {
  const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { title } } }";
  /** ThePornDB, and StashDB beside it when asked, with no trending list kept; and what each was asked, in words. */
  const world = (stashdb: boolean) => {
    const w = thePornDBInstall();
    w.tpdb.scenes = LOOKUP_WORLD.slice(0, 5).map(tpdbOf);
    w.tpdb.sites = [harbour, dawn];
    w.tpdb.performers = [performer];
    const sent: string[] = [];
    const [ours, wire] = [w.h.http!, stashdbFetch(new FakeStashDB())];
    if (stashdb) w.h.secrets.set(API_KEY_SECRET, "key");
    (w.h as unknown as { http: unknown }).http = httpOf((r: HostFetchRequest) => {
      sent.push(decodeURIComponent(r.url) + (r.body ?? ""));
      return r.url.includes("theporndb") ? (ours.fetch(r) as never) : wire(r);
    });
    return { w, sent };
  };

  for (const [name, stashdb] of [["ThePornDB alone", false], ["both keys", true]] as const) {
    it(`alone is never looked up as a word, with ${name}`, withClock(LOOKUP_T0, async () => {
      const { w, sent } = world(stashdb);
      const find = (filter: Record<string, unknown>, scene_filter = {}) => stashGraphQL(w, "FindScenes", SCENES, { filter: { page: 1, per_page: 25, ...filter }, scene_filter });
      await find({ q: "trending", sort: "trending" });
      await find({ q: " Trending " });
      await find({}, { groups: { value: ["trending"], modifier: "INCLUDES" } });
      assert.equal(sent.length, 0, "nothing asked");
      w.tpdb.scenes.push({ ...tpdbOf(LOOKUP_WORLD[0]!), id: tpdbUuid(999, 9), _id: 999, title: "Trending Now" });
      const { scenes } = (await find({ q: "Trending Now" })).findScenes as { scenes: { title: string }[] };
      assert.ok(sent.some((s) => /trending[ +]now/i.test(s)), "among other words it is one: a title may have it");
      assert.deepEqual(scenes.map((s) => s.title), ["Trending Now"]);
    }));
  }
});
