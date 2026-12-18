// A ThePornDB-only install (#7): with only a ThePornDB token saved, a Viewer's search in StashFlow,
// or opening a Studio or Performer, has its Scenes fetched from ThePornDB in Background work and
// kept as `tpdb-` Scenes, which StashFlow then lists and Play Matches. Driven as Ether drives it,
// through `handle`, with the ThePornDB fake answering over the host's HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { handle } from "../src/plugin.ts";
import { PREPARE_JOB } from "../src/playback/resolve.ts";
import type { Candidate } from "../src/playback/search.ts";
import { THEPORNDB_URL } from "../src/stash/stash-ids.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { workIdle } from "../src/testing/work.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { ASK_PREFIX } from "../src/theporndb/on-demand.ts";
import { WORK_JOB } from "../src/work/job.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const GRAPHQL = "/ether/v1/frontend/stash/graphql";
const VIEWER = { "X-Ether-Viewer": "12" };

const site = (n: number, name: string, network?: TpdbSite): TpdbSite => ({
  uuid: tpdbUuid(n, 1), id: n, parent_id: network?.id ?? null, network_id: network?.id ?? null, name, url: null,
  ...(network ? { network, parent: network } : {}),
});
const pervyPass = site(71731, "PervyPass");
const onlyBBC = site(30247, "Only BBC", pervyPass);
const manyvids = site(500, "ManyVids");
const creator = site(501, "Manyvids: sisirose", manyvids);
const sisi = { id: tpdbUuid(7, 2), _id: 7, name: "SiSi Rose", disambiguation: null, aliases: ["Sisi"], extras: { gender: "Female", birthday: null } };

function scene(n: number, title: string, date: string, on: TpdbSite, created: string): TpdbScene {
  return {
    ...tpdbScene(n, date, T0 - 86_400_000),
    title,
    created,
    site: on,
    performers: [{ id: tpdbUuid(100 + n, 3), _id: 100 + n, name: "Sisi Rose", parent: sisi }],
    tags: [{ id: 1, uuid: tpdbUuid(1, 4), name: "Ebony" }],
    poster: `https://thumb.theporndb.net/p${n}.jpg`,
    background: { large: `https://cdn.theporndb.net/scene/${n}/background.jpg` },
    duration: 1800,
  };
}

const booty = scene(1, "Behind The Booty", "2026-12-10", onlyBBC, "2026-12-11T00:00:00Z");
const older = scene(2, "Poolside Afternoon", "2026-11-02", onlyBBC, "2026-11-03T00:00:00Z");
const clip = scene(3, "Behind The Booty Custom Clip", "2026-12-10", creator, "2026-12-11T00:00:00Z");

/** A ThePornDB-only install: the token saved, no StashDB key; Ether's browse over what is kept; one indexer. */
function install() {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = [booty, older, clip];
  tpdb.sites = [pervyPass, onlyBBC, manyvids, creator];
  tpdb.performers = [sisi];
  const indexed: Candidate[] = [];
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false }) };
  (h as unknown as { http: unknown }).http = httpOf((request) => {
    if (request.url.startsWith("https://api.theporndb.net/")) return tpdb.fetch(request);
    return { status: 404, headers: {}, body: "" };
  });
  const kept = () => h.storedItems(KIND);
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(kept()).browse(kind, q);
  (h as unknown as { sources: unknown }).sources = {
    resolve: (q: { kind: string }) => ({ candidates: q.kind === "indexer_search" ? indexed : [] }),
  };
  return { h, tpdb, kept, indexed };
}
type Install = ReturnType<typeof install>;

async function graphql(w: Install, operationName: string, query: string, variables: Record<string, unknown> = {}) {
  const reply = await handle({ method: "POST", path: GRAPHQL, headers: VIEWER, body: JSON.stringify({ operationName, query, variables }) }, w.h);
  const body = (typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { data?: Record<string, unknown>; errors?: { message: string }[] };
  assert.equal(body.errors, undefined, JSON.stringify(body.errors));
  return body.data!;
}

const SCENE_FIELDS = "id title date paths { screenshot } studio { id name } performers { id name } stash_ids { endpoint stash_id }";
type Shown = { id: string; title: string; date: string; paths: { screenshot: string | null }; studio: { id: string; name: string } | null; performers: { id: string; name: string }[]; stash_ids: { endpoint: string; stash_id: string }[] };

async function findScenes(w: Install, filter: Record<string, unknown>, sceneFilter: Record<string, unknown> = {}): Promise<{ count: number; scenes: Shown[] }> {
  const data = await graphql(w, "FindScenes", `query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { ${SCENE_FIELDS} } } }`, { filter, scene_filter: sceneFilter });
  return data.findScenes as { count: number; scenes: Shown[] };
}

/** Background work's calls until it has nothing to step. */
async function backgroundWork(w: Install): Promise<void> {
  let continuation: unknown;
  for (let i = 0; i < 500; i++) {
    const reply = (await handle({ method: "POST", path: WORK_JOB, body: continuation === undefined ? {} : { continuation } }, w.h)).body as unknown as Record<string, unknown>;
    if (reply.done === true || (await workIdle(w.h))) return;
    continuation = reply.continuation;
    mock.timers.setTime(Date.now() + Math.max(100, Number(reply.continueInMs ?? 0)));
  }
  throw new Error("Background work never ended");
}

function withClock(test: () => Promise<void>): () => Promise<void> {
  return async () => {
    mock.timers.enable({ apis: ["Date"], now: T0 });
    try {
      await test();
    } finally {
      mock.timers.reset();
    }
  };
}

/** A row's id and name, as StashFlow shows them. */
const named = (row: unknown) => {
  const r = row as { id: string; name: string } | null;
  return r ? { id: r.id, name: r.name } : null;
};

const titles = (found: { scenes: Shown[] }) => found.scenes.map((s) => s.title).sort();

describe("a ThePornDB-only install", () => {
  it("keeps what a search finds on ThePornDB, lists it in StashFlow, and Plays it", withClock(async () => {
    const w = install();
    const asked = w.tpdb.received.length;
    const first = await findScenes(w, { q: "Behind The Booty" });
    assert.equal(first.count, 0, "nothing is kept yet");
    assert.equal(w.tpdb.received.length, asked, "the search did not wait on ThePornDB");

    await backgroundWork(w);
    assert.deepEqual(w.kept().map((i) => i.id), [`tpdb-${booty.id}`], "the creator site's Scene is left out");

    const found = await findScenes(w, { q: "Behind The Booty" });
    assert.deepEqual(titles(found), ["Behind The Booty"]);
    const shown = found.scenes[0]!;
    assert.equal(shown.id, `tpdb-${booty.id}`);
    assert.equal(shown.date, "2026-12-10");
    assert.deepEqual(named(shown.studio), { id: `tpdb-${onlyBBC.uuid}`, name: "Only BBC" });
    assert.deepEqual(shown.performers.map(named), [{ id: `tpdb-${sisi.id}`, name: "SiSi Rose" }]);
    assert.deepEqual(shown.stash_ids.map(({ endpoint, stash_id }) => ({ endpoint, stash_id })), [{ endpoint: THEPORNDB_URL, stash_id: booty.id }]);
    assert.match(shown.paths.screenshot ?? "", new RegExp(`^/stash/scene/tpdb-${booty.id}/screenshot`), "its picture through the adapter");

    // Its picture is ThePornDB's, served by Ether's image proxy from the kept item's art.
    const picture = await handle({ method: "GET", path: `/ether/v1/frontend/stash/scene/tpdb-${booty.id}/screenshot`, headers: VIEWER }, w.h);
    assert.deepEqual((picture as unknown as { art?: unknown }).art, { itemRef: `pk:community.fizzwhirl.stash-apps:scene:tpdb-${booty.id}`, role: "poster" });
    assert.equal(w.kept()[0]!.art?.[0]?.url, "https://cdn.theporndb.net/scene/1/background.jpg");

    // Play: the indexers' Release Matches it by Studio, date and Performer.
    w.indexed.push({ title: "OnlyBBC 26 12 10 Sisi Rose Behind The Booty XXX 1080p MP4-WRB", infoHash: "ab".repeat(20), seeders: 10, indexer: "x", cached: true });
    const item = w.kept()[0]!;
    const body = JSON.stringify({ libraryKey: "pk-x-scene", item });
    const pending = (await handle({ method: "POST", path: "/ether/v1/kinds/scene/resolve", body }, w.h)).body as unknown as { job?: string };
    assert.equal(pending.job, PREPARE_JOB);
    await handle({ method: "POST", path: PREPARE_JOB, body: { libraryKey: "pk-x-scene", item } }, w.h);
    const played = (await handle({ method: "POST", path: "/ether/v1/kinds/scene/resolve", body }, w.h)).body as unknown as { sources: { release: { infoHash: string } }[] };
    assert.equal(played.sources[0]?.release.infoHash, "ab".repeat(20));
  }));

  it("finds a kept Scene by its ThePornDB id at ThePornDB's endpoint", withClock(async () => {
    const w = install();
    await findScenes(w, { q: "Behind The Booty" });
    await backgroundWork(w);
    const at = (endpoint: string, modifier = "EQUALS") => findScenes(w, {}, { stash_id_endpoint: { endpoint, stash_id: booty.id, modifier } });
    assert.deepEqual(titles(await at(THEPORNDB_URL)), ["Behind The Booty"]);
    assert.deepEqual(titles(await at("https://stashdb.org/graphql")), [], "not StashDB's");
    assert.deepEqual(titles(await at(THEPORNDB_URL, "NOT_EQUALS")), []);
  }));

  it("fills a Studio a Viewer opens, and a Performer, from ThePornDB", withClock(async () => {
    const w = install();
    await findScenes(w, { q: "Behind The Booty" });
    await backgroundWork(w);

    const studio = await graphql(w, "FindStudio", "query FindStudio($id: ID!) { findStudio(id: $id) { id name } }", { id: `tpdb-${onlyBBC.uuid}` });
    assert.deepEqual(named(studio.findStudio), { id: `tpdb-${onlyBBC.uuid}`, name: "Only BBC" });
    const studioScenes = { studios: { value: [`tpdb-${onlyBBC.uuid}`], modifier: "INCLUDES", depth: 0 } };
    assert.deepEqual(titles(await findScenes(w, {}, studioScenes)), ["Behind The Booty"], "what is kept, at once");
    await backgroundWork(w);
    assert.deepEqual(titles(await findScenes(w, {}, studioScenes)), ["Behind The Booty", "Poolside Afternoon"], "the Studio's other Scenes once fetched");

    const performer = await graphql(w, "FindPerformer", "query FindPerformer($id: ID!) { findPerformer(id: $id) { id name } }", { id: `tpdb-${sisi.id}` });
    assert.deepEqual(named(performer.findPerformer), { id: `tpdb-${sisi.id}`, name: "SiSi Rose" });
    const performerScenes = { performers: { value: [`tpdb-${sisi.id}`], modifier: "INCLUDES" } };
    assert.deepEqual(titles(await findScenes(w, {}, performerScenes)), ["Behind The Booty", "Poolside Afternoon"]);
  }));

  it("answers a search at once while ThePornDB is cooling down, and fetches once it may", withClock(async () => {
    const w = install();
    w.tpdb.refuseAll = true;
    await findScenes(w, { q: "Behind The Booty" });
    await backgroundWork(w);
    assert.equal(w.kept().length, 0, "nothing while ThePornDB refuses");
    const refused = w.tpdb.received.length;
    assert.equal((await findScenes(w, { q: "Behind The Booty" })).count, 0);
    assert.equal(w.tpdb.received.length, refused, "the Viewer's search asked ThePornDB nothing");
    w.tpdb.refuseAll = false;
    mock.timers.setTime(Date.now() + 61 * 60_000);
    await backgroundWork(w);
    assert.deepEqual(titles(await findScenes(w, { q: "Behind The Booty" })), ["Behind The Booty"]);
  }));

  it("asks ThePornDB nothing when StashDB is the Catalogue too (ThePornDB then fills gaps only, #14)", withClock(async () => {
    const w = install();
    w.h.secrets.set("stashdbApiKey", "key");
    await findScenes(w, { q: "Behind The Booty" });
    assert.deepEqual(await w.h.kv.list(ASK_PREFIX), []);
    await backgroundWork(w);
    assert.equal(w.tpdb.received.length, 0);
  }));
});
