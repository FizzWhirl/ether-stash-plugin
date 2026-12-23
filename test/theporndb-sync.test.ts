// ThePornDB's sync (#11): the ThePornDB Scenes the Catalogue holds stay current through
// `/changes/{scenes,performers}?from=` (ids only, 100 a page), each held one fetched again and
// nothing else; a ThePornDB token removed (or its card turned off) stops that sync, its Scenes stay
// playable, and the Status page says they are no longer synced. Driven through `handle`, with the
// ThePornDB fake answering over the host's HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { handle } from "../src/plugin.ts";
import { PREPARE_JOB } from "../src/playback/resolve.ts";
import type { Candidate } from "../src/playback/search.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { workIdle } from "../src/testing/work.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { wantHistory } from "../src/theporndb/history.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { WORK_JOB } from "../src/work/job.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const HOUR = 60 * 60_000;
const GRAPHQL = "/ether/v1/frontend/stash/graphql";
const VIEWER = { "X-Ether-Viewer": "12" };

const onlyBBC: TpdbSite = { uuid: tpdbUuid(30247, 1), id: 30247, parent_id: null, network_id: null, name: "Only BBC", url: null };
const sisi = { id: tpdbUuid(7, 2), _id: 7, name: "SiSi Rose", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };

function scene(n: number, title: string, date: string): TpdbScene {
  return {
    ...tpdbScene(n, date, T0 - 2 * 86_400_000),
    title,
    site: onlyBBC,
    performers: [{ id: tpdbUuid(100 + n, 3), _id: 100 + n, name: "Sisi Rose", parent: sisi }],
    duration: 1800,
  };
}

/** A ThePornDB-only install holding what a search kept. */
function install() {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = [scene(1, "Behind The Booty", "2026-12-10"), scene(2, "Poolside Afternoon", "2026-11-02")];
  tpdb.sites = [onlyBBC];
  tpdb.performers = [sisi];
  const indexed: Candidate[] = [];
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  let settings: Record<string, unknown> = { hintProviders: false, theporndbRecentDays: 0 };
  (h as unknown as { settings: unknown }).settings = { get: () => settings };
  (h as unknown as { http: unknown }).http = httpOf((request) => (request.url.startsWith("https://api.theporndb.net/") ? tpdb.fetch(request) : { status: 404, headers: {}, body: "" }));
  const kept = () => h.storedItems(KIND);
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(kept()).browse(kind, q);
  (h as unknown as { sources: unknown }).sources = { resolve: (q: { kind: string }) => ({ candidates: q.kind === "indexer_search" ? indexed : [] }) };
  const set = (more: Record<string, unknown>) => void (settings = { ...settings, ...more });
  return { h, tpdb, kept, indexed, set };
}
type Install = ReturnType<typeof install>;

async function graphql(w: Install, operationName: string, query: string, variables: Record<string, unknown> = {}) {
  const reply = await handle({ method: "POST", path: GRAPHQL, headers: VIEWER, body: JSON.stringify({ operationName, query, variables }) }, w.h);
  const body = (typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { data?: Record<string, unknown>; errors?: { message: string }[] };
  assert.equal(body.errors, undefined, JSON.stringify(body.errors));
  return body.data!;
}

const titles = async (w: Install, filter: Record<string, unknown>) => {
  const data = await graphql(w, "FindScenes", "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count scenes { id title } } }", { filter });
  return (data.findScenes as { scenes: { title: string }[] }).scenes.map((s) => s.title).sort();
};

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

const stamp = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, ".000000Z");

/** ThePornDB changes a Scene now: its title, and its `last_updated`. */
function edit(w: Install, n: number, title: string): void {
  const s = w.tpdb.scenes.find((x) => x._id === n)!;
  s.title = title;
  s.last_updated = stamp(Date.now());
}

/** The search keeps "Behind The Booty" only. */
async function keepOne(w: Install): Promise<void> {
  await titles(w, { q: "Behind The Booty" });
  await backgroundWork(w);
  assert.deepEqual(w.kept().map((i) => i.title), ["Behind The Booty"]);
}

const statusRows = async (w: Install) => ((await handle({ method: "GET", path: STATUS_PAGE }, w.h)).body as unknown as StatusPage);
const thePornDBRow = async (w: Install) => (await statusRows(w)).data.catalogue.find((r) => r.key === "theporndb");

const sceneGets = (w: Install) => w.tpdb.received.map((r) => new URL(r.url).pathname).filter((p) => /^\/scenes\/[0-9a-f-]{36}$/.test(p));

describe("ThePornDB's sync", () => {
  it("fetches again a changed Scene the Catalogue holds, and ignores one it does not", withClock(async () => {
    const w = install();
    await keepOne(w);
    mock.timers.setTime(Date.now() + 10 * 60_000);
    edit(w, 1, "Behind The Booty (Director's Cut)");
    edit(w, 2, "Poolside Afternoon, renamed");
    const gotBefore = sceneGets(w).length;

    mock.timers.setTime(Date.now() + HOUR);
    await backgroundWork(w);

    assert.deepEqual(w.kept().map((i) => i.title), ["Behind The Booty (Director's Cut)"], "the held Scene is current; the other is not kept");
    assert.deepEqual(await titles(w, { q: "Director's Cut" }), ["Behind The Booty (Director's Cut)"]);
    assert.deepEqual(sceneGets(w).slice(gotBefore).map((p) => p.slice("/scenes/".length)), [tpdbUuid(1)], "only the held Scene is fetched again");
    assert.ok(w.tpdb.received.some((r) => new URL(r.url).pathname === "/changes/scenes"), "read through /changes");

    const row = await thePornDBRow(w);
    assert.match(row?.value ?? "", /^Synced .*; it syncs every hour$/);
  }));

  // A throwaway install, 2026-12-19: every run stopped "cannot read property '0' of null". Ether's
  // `kinds.items` answers `items: null`, not `[]`, when no item follows the cursor (a Go nil slice,
  // `pluginitems/store.go` `KindItems`), and a changed Scene whose id sorts after every held one is
  // just that read.
  it("syncs when a changed Scene's id sorts after every Scene held, as Ether answers that read", withClock(async () => {
    const w = install();
    await keepOne(w);
    mock.timers.setTime(Date.now() + 10 * 60_000);
    edit(w, 2, "Poolside Afternoon, renamed");
    edit(w, 1, "Behind The Booty (Director's Cut)");

    // As Ether runs the add-on: through its global host, whose keyset read answers null past the last item.
    const items = w.h.kinds.items.bind(w.h.kinds);
    (w.h.kinds as { items: unknown }).items = async (kind: string, cursor: string, limit: number) => {
      const page = await items(kind, cursor, limit);
      return page.items.length === 0 ? { ...page, items: null } : page;
    };
    const global = globalThis as { ether?: unknown };
    global.ether = w.h;
    try {
      mock.timers.setTime(Date.now() + HOUR);
      let continuation: unknown;
      for (let i = 0; i < 500; i++) {
        const reply = (await handle({ method: "POST", path: WORK_JOB, body: continuation === undefined ? {} : { continuation } })).body as unknown as Record<string, unknown>;
        if (reply.done === true || (await workIdle(w.h))) break;
        continuation = reply.continuation;
        mock.timers.setTime(Date.now() + Math.max(100, Number(reply.continueInMs ?? 0)));
      }
    } finally {
      delete global.ether;
    }

    assert.equal(JSON.parse((await w.h.kv.get("theporndb/sync"))!).lastError, undefined);
    assert.deepEqual(w.kept().map((i) => i.title), ["Behind The Booty (Director's Cut)"]);
  }));

  it("keeps the Catalogue's ThePornDB Scenes playable when the token is removed, and the Status page says they are no longer synced", withClock(async () => {
    const w = install();
    await keepOne(w);
    w.h.secrets.delete(THEPORNDB_KEY_SECRET);
    edit(w, 1, "Changed After The Token Went");
    const asked = w.tpdb.received.length;

    mock.timers.setTime(Date.now() + 3 * HOUR);
    await backgroundWork(w);

    assert.equal(w.tpdb.received.length, asked, "ThePornDB is asked nothing");
    assert.deepEqual(w.kept().map((i) => i.title), ["Behind The Booty"], "its Scene stays, as it was");
    assert.deepEqual(await titles(w, { q: "Behind The Booty" }), ["Behind The Booty"]);

    const page = await statusRows(w);
    const row = page.data.catalogue.find((r) => r.key === "theporndb");
    assert.equal(row?.tone, "warning");
    assert.match(row?.value ?? "", /not synced/i);
    assert.match(row?.value ?? "", /no ThePornDB API token is saved/);
    assert.ok(page.spec.body.some((b) => (b as { title?: string }).title === "$t:statusCataloguePanel"), "the Catalogue panel is drawn");

    // Play still Matches it.
    w.indexed.push({ title: "OnlyBBC 26 12 10 Sisi Rose Behind The Booty XXX 1080p MP4-WRB", infoHash: "ab".repeat(20), seeders: 10, indexer: "x", cached: true });
    const item = w.kept()[0]!;
    const body = JSON.stringify({ libraryKey: "pk-x-scene", item });
    await handle({ method: "POST", path: "/ether/v1/kinds/scene/resolve", body }, w.h);
    await handle({ method: "POST", path: PREPARE_JOB, body: { libraryKey: "pk-x-scene", item } }, w.h);
    const played = (await handle({ method: "POST", path: "/ether/v1/kinds/scene/resolve", body }, w.h)).body as unknown as { sources: { release: { infoHash: string } }[] };
    assert.equal(played.sources[0]?.release.infoHash, "ab".repeat(20));
  }));

  it("does not sync while ThePornDB's card is turned off", withClock(async () => {
    const w = install();
    await keepOne(w);
    w.set({ "integration.theporndb.enabled": false });
    edit(w, 1, "Changed While Off");
    const asked = w.tpdb.received.length;
    mock.timers.setTime(Date.now() + 3 * HOUR);
    await backgroundWork(w);
    assert.equal(w.tpdb.received.length, asked);
    assert.deepEqual(w.kept().map((i) => i.title), ["Behind The Booty"]);
    const row = await thePornDBRow(w);
    assert.equal(row?.tone, "warning");
    assert.match(row?.value ?? "", /turned off/);
  }));

  // #40: a failed ThePornDB sync needs the Owner, as a failed StashDB one does; a removed token does not.
  it("puts a failed sync in Needs attention, health and Test, and drops it once the token is removed", withClock(async () => {
    const w = install();
    await keepOne(w);
    w.tpdb.down = "ThePornDB: no answer";
    mock.timers.setTime(Date.now() + HOUR);
    const failedAt = Date.now();
    await backgroundWork(w);

    const page = await statusRows(w);
    const reason = page.data.attention.find((r) => r.key === "theporndb-sync-failed");
    assert.equal(reason?.label, "ThePornDB sync failed");
    assert.equal(reason?.tone, "negative");
    assert.match(reason?.value ?? "", /^The last ThePornDB sync failed \(2026-12-18T1\d:\d\d:\d\d\.\d{3}Z\): .*ThePornDB: no answer.*\. It is tried again within the hour\.$/);
    assert.ok(Date.parse(/\((.+?)\)/.exec(reason!.value)![1]!) >= failedAt);
    const health = JSON.parse((await handle({ method: "GET", path: "/ether/health" }, w.h)).body as string) as { status: string; reason: string };
    assert.equal(health.status, "attention");
    assert.ok(health.reason.includes(reason!.value), health.reason);
    const test = (await handle({ method: "POST", path: "/ether/test" }, w.h)).body as unknown as { ok: boolean; message: string };
    const verdict = typeof test === "string" ? (JSON.parse(test) as { ok: boolean; message: string }) : test;
    assert.equal(verdict.ok, false);
    assert.ok(verdict.message.includes("The last ThePornDB sync failed"), verdict.message);

    // The token removed: its own row on the Catalogue panel says so; no failure is left to fix.
    w.h.secrets.delete(THEPORNDB_KEY_SECRET);
    const after = await statusRows(w);
    assert.equal(after.data.attention.find((r) => r.key === "theporndb-sync-failed"), undefined);
    assert.ok(!JSON.parse((await handle({ method: "GET", path: "/ether/health" }, w.h)).body as string).reason.includes("ThePornDB sync failed"));
  }));

  // #39/#40 review: the reason shows only while the sync would run; the card off stops it, the token kept.
  it("drops a failed sync from Needs attention, health and Test while ThePornDB's card is turned off", withClock(async () => {
    const w = install();
    await keepOne(w);
    w.tpdb.down = "ThePornDB: no answer";
    mock.timers.setTime(Date.now() + HOUR);
    await backgroundWork(w);
    assert.ok((await statusRows(w)).data.attention.some((r) => r.key === "theporndb-sync-failed"), "failed first");

    w.set({ "integration.theporndb.enabled": false });
    assert.equal((await statusRows(w)).data.attention.find((r) => r.key === "theporndb-sync-failed"), undefined);
    assert.ok(!JSON.parse((await handle({ method: "GET", path: "/ether/health" }, w.h)).body as string).reason?.includes("ThePornDB sync failed"));
    const test = (await handle({ method: "POST", path: "/ether/test" }, w.h)).body as unknown as { ok: boolean; message: string };
    const verdict = typeof test === "string" ? (JSON.parse(test) as { ok: boolean; message: string }) : test;
    assert.ok(!verdict.message.includes("ThePornDB sync failed"), verdict.message);

    // Turned on again, the failure is the Owner's again until the next run finishes.
    w.set({ "integration.theporndb.enabled": true });
    assert.ok((await statusRows(w)).data.attention.some((r) => r.key === "theporndb-sync-failed"));
  }));

  it("names a held Performer again when ThePornDB renames them", withClock(async () => {
    const w = install();
    await keepOne(w);
    mock.timers.setTime(Date.now() + 10 * 60_000);
    Object.assign(w.tpdb.performers[0]!, { name: "Sisi Rose-Smith", last_updated: stamp(Date.now()) });
    mock.timers.setTime(Date.now() + HOUR);
    await backgroundWork(w);
    const found = await graphql(w, "FindPerformer", "query FindPerformer($id: ID!) { findPerformer(id: $id) { id name } }", { id: `tpdb-${sisi.id}` });
    assert.equal((found.findPerformer as { name: string }).name, "Sisi Rose-Smith");
  }));

  it("brings in a new Scene of a Studio whose whole history is wanted", withClock(async () => {
    const w = install();
    // A Viewer's Favourite, as their star writes it.
    await w.h.kv.put("favourites/12", JSON.stringify({ performer: [], studio: [`tpdb-${onlyBBC.uuid}`] }));
    await wantHistory(w.h, { kind: "studio", id: `tpdb-${onlyBBC.uuid}` }, "favourite");
    await backgroundWork(w);
    assert.deepEqual(w.kept().map((i) => i.title).sort(), ["Behind The Booty", "Poolside Afternoon"]);

    mock.timers.setTime(Date.now() + 10 * 60_000);
    w.tpdb.scenes.push({ ...scene(3, "Fresh Today", "2026-12-18"), created: stamp(Date.now()), last_updated: stamp(Date.now()) });
    mock.timers.setTime(Date.now() + HOUR);
    await backgroundWork(w);
    assert.deepEqual(w.kept().map((i) => i.title).sort(), ["Behind The Booty", "Fresh Today", "Poolside Afternoon"]);
  }));

  it("asks ThePornDB nothing while the Catalogue holds none of its Scenes", withClock(async () => {
    const w = install();
    mock.timers.setTime(Date.now() + 3 * HOUR);
    await backgroundWork(w);
    assert.equal(w.tpdb.received.length, 0);
    assert.equal(await thePornDBRow(w), undefined, "nothing to say about a source with nothing held");
  }));
});
