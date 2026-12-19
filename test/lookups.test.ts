// Lookups (`src/lookups/`): the shared cases (`src/testing/lookup-cases.ts`) run against each
// adapter, ThePornDB's over the ThePornDB fake; and the asks' storage, at most `MAX_ASKS`.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { ASK_PREFIX, MAX_ASKS } from "../src/lookups/lookups.ts";
import type { StashPerformerRef, StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { LOOKUP_T0, LOOKUP_WORLD, lookupCases, type LookupScene } from "../src/testing/lookup-cases.ts";
import { tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { askThePornDB } from "../src/theporndb/on-demand.ts";

const site = (n: number, name: string): TpdbSite => ({ uuid: tpdbUuid(n, 1), id: n, parent_id: null, network_id: null, name, url: null });
const harbour = site(41, "Harbour Pictures");
const dawn = site(42, "Dawn Studio");
const performer = { id: tpdbUuid(9, 2), _id: 9, name: "Ava Lune", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };

function tpdbOf(s: LookupScene): TpdbScene {
  return {
    ...tpdbScene(s.n, s.date, LOOKUP_T0 - 86_400_000),
    title: s.title,
    created: `${s.date}T12:00:00.000000Z`,
    site: s.studio === "harbour" ? harbour : dawn,
    performers: s.withPerformer ? [{ id: tpdbUuid(500 + s.n, 3), _id: 500 + s.n, name: "Ava Lune", parent: performer }] : [],
    duration: 1800,
  };
}

lookupCases("ThePornDB", (world) => {
  const w = thePornDBInstall();
  w.tpdb.scenes = world.map(tpdbOf);
  w.tpdb.sites = [harbour, dawn];
  w.tpdb.performers = [performer];
  return {
    w,
    ids: { harbour: `tpdb-${harbour.uuid}`, dawn: `tpdb-${dawn.uuid}`, performer: `tpdb-${performer.id}` },
    requests: () => w.tpdb.received.length,
    pagesAsked: () => w.tpdb.received.map((r) => new URL(r.url)).filter((u) => u.pathname === "/scenes" && !u.searchParams.has("q")).map((u) => Number(u.searchParams.get("page"))),
    slow: (on) => void (w.tpdb.slowMs = on ? 60_000 : 0),
  };
});

const HARBOUR = "5b0c2b1e-0000-4000-8000-0000000000a1";
const DAWN = "5b0c2b1e-0000-4000-8000-0000000000a2";
const AVA = "5b0c2b1e-0000-4000-8000-0000000000a3";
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
    ids: { harbour: HARBOUR, dawn: DAWN, performer: AVA },
    requests: () => scenesAsked.length,
    pagesAsked: () => lists().map((b) => b.variables.input!.page),
    slow: (on) => void (slowMs = on ? 60_000 : 0),
  };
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
});
