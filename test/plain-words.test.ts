// What a failure reads as: plain words with how long ago and what happens next, on Status, in
// health, in Test, in set-up, in a toast and in an app; the whole error on Diagnostics and in the
// plugin's log. Through the plugin's own routes, with the errors as Ether and the sources word them.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { STATE_KEY } from "../src/catalogue/job.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { ADAPTER_PREFIX, handle } from "../src/plugin.ts";
import { DIAGNOSTICS_PAGE } from "../src/status/diagnostics.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";
import { StorageFull } from "../src/storage.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { HOUR, MIN, put } from "./status-helpers.ts";

const T0 = Date.parse("2026-12-24T21:02:46Z");
const GO_ERROR = 'StashDB unreachable: Post "https://stashdb.org/graphql": dial tcp 104.21.1.1:443: connect: connection refused';
const TPDB_ERROR = 'ThePornDB unreachable: Get "https://api.theporndb.net/scenes?page=1": context deadline exceeded';
/** An address, a Go error, an ISO time, an HTTP status: what no Owner or Viewer should read. */
const RAW = /https?:|dial tcp|context deadline|connection refused|plugins:|HTTP \d|\d{4}-\d{2}-\d{2}T/;

const realNow = Date.now;
afterEach(() => (Date.now = realNow));

const FINISHED = { v: 1, key: "accepted", buildStarted: 1, buildFinished: 1, indexerAnswered: 1, stashflowServed: 1, scenePlayed: 1, finished: 1 };

function install(options: { stashdb?: string; theporndb?: string; failure?: string } = {}) {
  Date.now = () => T0;
  const h = new MemoryHost();
  h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole" }) };
  put(h, "setup/progress", FINISHED);
  put(h, STATE_KEY, {
    version: 1,
    scenesSince: "2026-12-24T10:00:00Z",
    editsSince: "2026-12-24T10:00:00Z",
    run: null,
    lastFinished: new Date(T0 - 2 * HOUR).toISOString(),
    lastError: options.stashdb ? { failure: options.failure ?? "unreachable", message: options.stashdb, at: new Date(T0 - 12 * MIN).toISOString() } : null,
  });
  if (options.theporndb) {
    h.secrets.set(THEPORNDB_KEY_SECRET, "token");
    put(h, "theporndb/sync", { v: 1, lastFinished: T0 - 2 * HOUR, lastError: options.theporndb, failedAt: T0 - 40 * MIN });
    put(h, "theporndb/held", { v: 1, held: true });
  }
  return { h, logged: h.logs };
}

const status = async (h: MemoryHost) => (await handle({ method: "GET", path: STATUS_PAGE }, h)).body as unknown as StatusPage;
const diagnostics = async (h: MemoryHost) => (await handle({ method: "GET", path: DIAGNOSTICS_PAGE }, h)).body as unknown as { data: { catalogue: { key: string; label: string; value: string }[] } };
const health = async (h: MemoryHost) => ((await handle({ method: "GET", path: "/ether/health" }, h)).body as { reason: string }).reason;
const post = async (h: MemoryHost, path: string, body: unknown = {}, headers = {}) => {
  const answer = (await handle({ method: "POST", path, headers, body }, h)).body;
  return (typeof answer === "string" ? JSON.parse(answer) : answer) as Record<string, any>;
};
const reason = async (h: MemoryHost, key: string) => (await status(h)).data.attention.find((r) => r.key === key)?.value ?? "";

describe("a sync that failed", () => {
  it("says on Status that StashDB did not answer, how long ago, and that nothing is to be done", async () => {
    const { h } = install({ stashdb: GO_ERROR });
    assert.equal(await reason(h, "sync-failed"), "StashDB did not answer 12 minutes ago. Nothing to do: the sync is tried again within the hour, and your Scenes still browse and play.");
  });

  it("says what failed when it was not the network", async () => {
    for (const [message, failure, words] of [
      ["StashDB: field queryScenes: bad cursor", "bad_response", "StashDB sent an answer the plugin could not read"],
      ["plugins: storage quota exceeded", "ether", "The plugin's storage is full"],
      ["ERROR: canceling statement due to statement timeout (SQLSTATE 57014)", "ether", "Ether took too long to answer"],
      ["host call kinds.upsert exceeded its 30 s deadline", "ether", "Ether took too long to answer"],
      ["call exceeded its 6 h deadline for /ether/v1/jobs/work", "ether", "Ether took too long to answer"],
      ["interrupted (9)", "ether", "Ether took too long to answer"],
      ["database is locked (waited 10s for this process's other writer)", "ether", "Ether took too long to answer"],
      ["TypeError: cannot read property 'x' of undefined", "ether", "Something went wrong in the plugin"],
    ] as const) {
      const { h } = install({ stashdb: message, failure });
      assert.equal(await reason(h, "sync-failed"), `The last StashDB sync failed 12 minutes ago: ${words}. It is tried again within the hour; Diagnostics has the whole error.`);
    }
  });

  it("says the same of ThePornDB, in Needs attention and in its Catalogue row", async () => {
    const { h } = install({ theporndb: TPDB_ERROR });
    assert.equal(await reason(h, "theporndb-sync-failed"), "ThePornDB did not answer 40 minutes ago. Nothing to do: the sync is tried again within the hour, and your Scenes still browse and play.");
    assert.doesNotMatch(JSON.stringify((await status(h)).data), RAW);
  });

  it("keeps health's reason the same from one check to the next, so Ether does not store it anew each minute", async () => {
    const { h } = install({ stashdb: GO_ERROR, theporndb: TPDB_ERROR });
    const first = await health(h);
    assert.match(first, /StashDB did not answer at its last sync\. .*ThePornDB did not answer at its last sync\./);
    assert.doesNotMatch(first, RAW);
    Date.now = () => T0 + 5 * MIN;
    assert.equal(await health(h), first);
  });

  it("is on Diagnostics in full, for either source", async () => {
    const { h } = install({ stashdb: GO_ERROR, theporndb: TPDB_ERROR });
    const rows = (await diagnostics(h)).data.catalogue;
    assert.match(rows.find((r) => r.key === "error")!.value, /^12 minutes ago .*: StashDB unreachable: Post "https:\/\/stashdb\.org\/graphql"/);
    assert.match(rows.find((r) => r.key === "theporndb-error")!.value, /^40 minutes ago .*: ThePornDB unreachable: Get /);
  });

  it("leaves ThePornDB's row off Diagnostics on an install without it", async () => {
    const { h } = install();
    assert.deepEqual((await diagnostics(h)).data.catalogue.filter((r) => r.key.startsWith("theporndb")), []);
  });
});

/** StashDB down, as Ether's own HTTP says it. */
const down = (h: MemoryHost) =>
  ((h as unknown as { http: unknown }).http = httpOf(() => {
    throw new Error('Post "https://stashdb.org/graphql": dial tcp 104.21.1.1:443: connect: connection refused');
  }));

describe("StashDB not answering when a key is tested", () => {
  it("says so in Test, on the card and in set-up, and logs the whole error", async () => {
    const { h, logged } = install();
    down(h);
    assert.deepEqual(await post(h, "/ether/test"), { ok: false, message: "StashDB did not answer, so the key was not checked. Press Test again in a few minutes." });
    const step = await post(h, "/ether/v1/setup/catalogue", { step: "stashdb", fields: {} });
    assert.equal(step.detail, "StashDB did not answer, so its key was not checked. Check the keys again in a few minutes.");
    assert.ok(logged.some((l) => l.includes("connection refused")), "the whole error is in the log");
  });
});

describe("a button that could not do its work", () => {
  const full = (h: MemoryHost) =>
    (h.kv.put = () => {
      throw new Error("plugins: storage quota exceeded");
    });
  const toast = async (h: MemoryHost, action: string, body: unknown = {}) => (await post(h, `/ether/action/${action}`, body)).toast as { text: string; kind: string };

  it("says it could not start, and why, where it starts work", async () => {
    const { h, logged } = install();
    full(h);
    assert.deepEqual(await toast(h, "catalogue"), { text: "Could not start: the plugin's storage is full.", kind: "error" });
    assert.deepEqual(await toast(h, "run-task", { params: { task: "catalogue" } }), { text: "Could not start: the plugin's storage is full.", kind: "error" });
    assert.ok(logged.some((l) => l.includes("plugins: storage quota exceeded")));
  });

  it("says it could not count, where it counts", async () => {
    const { h } = install();
    h.kv.list = () => {
      throw new Error("ERROR: canceling statement due to statement timeout (SQLSTATE 57014)");
    };
    assert.deepEqual(await toast(h, "status-count"), { text: "Could not count: Ether took too long to answer.", kind: "error" });
  });
});

describe("an error an app shows", () => {
  const app = async (h: MemoryHost, operationName: string, variables: Record<string, unknown> = {}) =>
    ((await post(h, `${ADAPTER_PREFIX}/graphql`, { operationName, query: `query ${operationName} { x }`, variables }, { "X-Ether-Viewer": "7" })).errors as { message: string }[] | undefined)?.[0]?.message ?? "";

  it("is plain when StashDB does not answer, refuses the key or is not set up", async () => {
    const { h, logged } = install();
    down(h);
    assert.equal(await app(h, "FindPerformers", { filter: { page: 1, per_page: 25 } }), "StashDB is not answering right now, so this cannot be shown. Scenes still browse and play.");
    assert.ok(logged.some((l) => l.includes("connection refused")));
    (h as unknown as { http: unknown }).http = httpOf(() => ({ status: 401, headers: {}, body: "" }));
    assert.equal(await app(h, "FindPerformers", { filter: { page: 2, per_page: 25 } }), "StashDB refused this server's key. Ask the person who runs it to check it.");
    h.secrets.delete(API_KEY_SECRET);
    assert.equal(await app(h, "FindPerformers", { filter: { page: 3, per_page: 25 } }), "Performers, Studios and Tags cannot be listed: this server has no StashDB key and no ThePornDB token. Ask the person who runs it to add one.");
  });

  it("is plain when the plugin itself fails", async () => {
    const { h, logged } = install();
    (h.kinds as { browse?: unknown }).browse = () => {
      throw new Error("pq: relation plugin_items does not exist");
    };
    assert.equal(await app(h, "FindScene", { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }), "Something went wrong on this server. If it happens again, ask the person who runs it to check the plugin's log.");
    assert.ok(logged.some((l) => l.includes("plugin_items")));
  });

  it("says a change was not saved when the storage is full, not that something went wrong", async () => {
    const { h } = install();
    (h.kinds as { browse?: unknown }).browse = () => {
      throw new StorageFull();
    };
    assert.match(await app(h, "FindScene", { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }), /storage is full, so the change was not saved/);
  });

  it("says what the server does not do, in words that hold with either source", async () => {
    const { h } = install();
    for (const op of ["SceneDestroy", "ScenesDestroy"]) assert.equal(await app(h, op), "This server is read-only: the Catalogue cannot be changed from an app.");
    assert.equal(await app(h, "FindWeather"), "This server does not support FindWeather.");
  });
});

describe("a Play that finds nothing", () => {
  const SCENE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const reasons = async (record: { searchedAgo: number; failed?: true }) => {
    const { h } = install();
    await new ReleaseStore(h).searched(SCENE, { releases: [], checkedAt: T0, searchedAt: T0 - record.searchedAgo, ...(record.failed ? { failed: true } : {}) });
    return (await post(h, "/ether/v1/kinds/scene/resolve", { item: { id: SCENE, level: "scene", title: "A Scene", fields: { stashId: SCENE } } })).reasons as string[];
  };

  it("says when it is searched again: an hour after a search that found nothing, 2 minutes after one that failed", async () => {
    assert.deepEqual(await reasons({ searchedAgo: 0 }), ["Nothing to play for this Scene yet: no matching Release that plays was found. Try again in 60 minutes."]);
    assert.deepEqual(await reasons({ searchedAgo: 45 * MIN }), ["Nothing to play for this Scene yet: no matching Release that plays was found. Try again in 15 minutes."]);
    assert.deepEqual(await reasons({ searchedAgo: 0, failed: true }), ["The indexers could not be searched. Try again in 2 minutes."]);
    assert.deepEqual(await reasons({ searchedAgo: 100_000, failed: true }), ["The indexers could not be searched. Try again in 1 minute."]);
  });
});
