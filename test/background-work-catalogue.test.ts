// Background work, ticket 04: the catalogue moves in, and the waiting marks go. The catalogue sync is
// a task of the one job: level 1 when a sync is due or the first build is asked for, level 3 for a rewrite. Driven
// as Ether drives it, through `handle`, the clock mocked. Replaces `catalogue-priority.test.ts`: the
// sync still goes first, now by the job's order instead of a mark that silenced every other job.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it, mock } from "node:test";

import { filterKey, readFilters } from "../src/catalogue/filters.ts";
import { ITEM_SHAPE } from "../src/catalogue/item.ts";
import { STATE_KEY } from "../src/catalogue/job.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { handle } from "../src/plugin.ts";
import { TALLY_VERSION } from "../src/stash/counts.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { backgroundJob, httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { workIdle } from "../src/testing/work.ts";
import { SLICE_MS } from "../src/work/chooser.ts";
import { WANTS_READ_EVERY_MS, WORK_JOB, WORK_SCHEDULE, WORK_STATE_KEY, type WorkState } from "../src/work/job.ts";
import { overdueTasks } from "../src/work/status.ts";
import { RUN_NOW_JOB } from "../src/work/routes.ts";
import { TRENDING_KEY } from "../src/catalogue/trending.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));

const S = 1000;
const MIN = 60 * S;
const HOUR = 60 * MIN;
const T0 = Date.parse("2026-12-06T00:00:00Z");

/** StashDB with `scenes` Scenes, the key saved; `built` minutes since the last sync finished (none: no catalogue yet). */
async function world(options: { built?: number; scenes?: number; extra?: Record<string, unknown> } = {}) {
  const db = new FakeStashDB();
  for (let i = 0; i < (options.scenes ?? 3); i++) db.scenes.push(FakeStashDB.scene(i + 1, T0 - 10 * HOUR + i * MIN));
  const h = new MemoryHost();
  h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole", importPerformers: true }) };
  const stashdb = stashdbFetch(db);
  (h as unknown as { http: unknown }).http = httpOf(stashdb);
  // Today's trending list already fetched: a sync's calls import (`trending.ts` spends one a day).
  await h.kv.put(TRENDING_KEY, JSON.stringify({ at: Date.now(), tried: Date.now(), ids: [] }));
  if (options.built !== undefined) {
    const since = new Date(T0 - 20 * HOUR).toISOString();
    const state = { version: 1, scenesSince: since, editsSince: since, run: null, lastError: null, lastFinished: new Date(Date.now() - options.built * MIN).toISOString(), itemShape: ITEM_SHAPE, filterKey: filterKey(await readFilters(h)), ...options.extra };
    await h.kv.put(STATE_KEY, JSON.stringify(state));
    // Its Scenes counted (without counts, a sync walks every Scene to count them).
    await h.kv.put("counts/meta", JSON.stringify({ version: 1, live: { v: TALLY_VERSION, scenes: 3, expected: 3, fromStart: true, at: new Date(Date.now() - HOUR).toISOString(), coverage: 1 } }));
  }
  return { db, stashdb, h, log: [] as { at: number; line: string }[], lines: [] as { at: number; line: string }[] };
}
type World = Awaited<ReturnType<typeof world>>;

const at = (ms: number) => mock.timers.setTime(ms);

async function post(w: World, path: string, body: unknown = {}): Promise<Record<string, unknown>> {
  const before = w.h.logs.length;
  const reply = (await handle({ method: "POST", path, body }, w.h)).body as Record<string, unknown>;
  for (const line of w.h.logs.slice(before)) w.log.push({ at: Date.now(), line });
  return reply;
}

/** The job's calls as Ether makes them, until its run ends or `until`; each call's line kept. */
async function runJob(w: World, until = Infinity, path = WORK_JOB): Promise<Record<string, unknown>> {
  let continuation: unknown;
  for (let i = 0; i < 20_000; i++) {
    const reply = await post(w, path, continuation === undefined ? {} : { continuation });
    w.lines.push({ at: Date.now(), line: String(reply.progress) });
    // Without an end time, until nothing is wanted: the run then only waits for a task to fall due.
    if (reply.done === true || (until === Infinity && path === WORK_JOB && (await workIdle(w.h)))) return reply;
    continuation = reply.continuation;
    at(Date.now() + Math.max(100, Number(reply.continueInMs ?? 0)));
    if (Date.now() >= until) return reply;
  }
  throw new Error("the job never ended");
}

const stepsOf = (w: World, name: string) => w.lines.filter((l) => l.line.startsWith(`${name}: `));
const catalogueLines = (w: World) => w.log.filter((l) => l.line.startsWith("info: Catalogue: "));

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

describe("the catalogue inside Background work", () => {
  it("leaves one schedule in the manifest, and no catalogue job", withClock(async () => {
    assert.deepEqual(manifest.ether.schedule, [{ call: WORK_SCHEDULE, every: "15m" }]);
    const w = await world({ built: 70 });
    for (const gone of ["/ether/schedule/sync", "/ether/job/catalogue"]) {
      assert.equal((await handle({ method: "POST", path: gone, body: {} }, w.h)).status, 404, gone);
    }
  }));

  it("steps a due sync first, and writes its closing line once", withClock(async () => {
    const w = await world({ built: 70 });
    assert.deepEqual(backgroundJob(await post(w, WORK_SCHEDULE)), { path: WORK_JOB, title: "Background work" });
    await runJob(w);
    assert.match(w.lines[0]!.line, /^StashDB sync: /, "the sync before upkeep");
    assert.deepEqual(catalogueLines(w).map((l) => l.line), ["info: Catalogue: Synced StashDB: 3 Scenes updated, 0 removed"]);
  }));

  it("syncs only when an hour has nearly passed, a run is unfinished, or the catalogue must be rewritten", withClock(async () => {
    const stepped = async (w: World) => {
      await runJob(w);
      return stepsOf(w, "StashDB sync").length > 0;
    };
    assert.equal(await stepped(await world({ built: 10 })), false, "synced 10 minutes ago");
    assert.equal(await stepped(await world({ built: 70 })), true, "an hour on");
    assert.equal(await stepped(await world({ built: 10, extra: { itemShape: ITEM_SHAPE - 1 } })), true, "an older item shape");
    assert.equal(await stepped(await world({ built: 10, extra: { filterKey: "keep=MALE" } })), true, "What to import changed");
    const run = { kind: "sync", startedAt: new Date().toISOString(), tasks: [], cursor: null, newestScene: null, sceneTotal: null, counts: { upserted: 0, deleted: 0, performerMoves: 0, refetches: 0 }, retries: 0, shape: ITEM_SHAPE };
    assert.equal(await stepped(await world({ built: 10, extra: { run } })), true, "a run to carry on");
    assert.equal(await stepped(await world()), false, "no build asked for: What to import comes first");
  }));

  it("lets upkeep go before a rewrite of every Scene", withClock(async () => {
    const w = await world({ built: 10, extra: { itemShape: ITEM_SHAPE - 1 } });
    await runJob(w);
    assert.doesNotMatch(w.lines[0]!.line, /^StashDB sync: /, "upkeep first");
    assert.ok(stepsOf(w, "StashDB sync").length > 0, "the rewrite after it");
  }));

  it("gives a due sync the next step within one slice", withClock(async () => {
    // The Performers update in hand first; the sync falls due at 5 minutes.
    const w = await world({ built: 50 });
    const performers = Array.from({ length: 150 }, (_, i) => `p-${i}`);
    for (const [i, id] of performers.entries()) w.db.scenes.push({ ...FakeStashDB.scene(100 + i, T0 - 30 * HOUR), performers: [{ as: null, performer: { id, name: `Star Number${i}`, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }] } as StashScene);
    await runJob(w, T0 + 15 * MIN);
    assert.ok(w.lines.some((l) => l.at < T0 + 5 * MIN && l.line.startsWith("Performers update: ")), "the Performers update in hand before the sync fell due");
    const sync = stepsOf(w, "StashDB sync")[0];
    assert.ok(sync, "the sync stepped");
    assert.ok(sync.at <= T0 + 5 * MIN + SLICE_MS + WANTS_READ_EVERY_MS, `the sync stepped at ${(sync.at - T0) / MIN} min, within a slice and the wants' minute of 5`);
  }));

  it("never ends its run or starts nothing for a mark: none is left", withClock(async () => {
    const w = await world({ built: 70 });
    await post(w, WORK_SCHEDULE);
    assert.equal(w.h.kv.get("catalogue/waiting"), null);
    const first = await post(w, WORK_JOB);
    assert.doesNotMatch(String(first.progress), /Stopped so/);
  }));
});

describe("the catalogue button", () => {
  it("asks for the first build and answers no job: Background work's schedule builds it first, ahead of upkeep", withClock(async () => {
    const w = await world();
    const pressed = await post(w, "/ether/action/catalogue");
    assert.equal(backgroundJob(pressed), null, "no job runs a build through playback");
    assert.deepEqual(pressed.toast, { text: "The StashDB build starts within a few minutes", kind: "info" });
    assert.equal((await post(w, WORK_SCHEDULE)).job, WORK_JOB);
    await runJob(w);
    assert.match(w.lines[0]!.line, /^StashDB sync: /, "the first build before upkeep: nothing else works without it");
    assert.match(stepsOf(w, "StashDB sync")[0]!.line, /^StashDB sync: Imported 3 Scenes from StashDB/);
    assert.deepEqual(catalogueLines(w).map((l) => l.line), ["info: Catalogue: Imported 3 Scenes from StashDB"]);
  }));

  it("keeps the job for the first build while upkeep never runs out of work", withClock(async () => {
    // Issue #76: as a long queue the first build got one slice every two hours beside New releases
    // and the Performers import, about 10 minutes in 12 hours.
    const w = await world({ scenes: 0 });
    for (let i = 0; i < 400; i++) w.db.scenes.push({ ...FakeStashDB.scene(i + 1, T0 - 10 * HOUR + i * MIN), performers: [{ as: null, performer: { id: `p-${i}`, name: `Star Number${i}`, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }] } as StashScene);
    await post(w, "/ether/action/catalogue");
    await runJob(w, T0 + 6 * HOUR);
    const imported = catalogueLines(w).find((l) => /Imported 400 Scenes/.test(l.line));
    assert.ok(imported, "the first build finished");
    const before = w.lines.filter((l) => l.at < imported.at && !l.line.startsWith("StashDB sync: "));
    assert.deepEqual(before.map((l) => l.line.split(":")[0]), [], "nothing else stepped before the first build finished");
  }));

  it("asks for a sync that is not due yet, which runs at the job's next call", withClock(async () => {
    const w = await world({ built: 10 });
    await runJob(w);
    assert.equal(catalogueLines(w).length, 0, "not due");
    at(T0 + 2 * MIN);
    assert.deepEqual((await post(w, "/ether/action/catalogue")).toast, { text: "StashDB sync runs next", kind: "info" });
    assert.equal((await post(w, WORK_SCHEDULE)).job, WORK_JOB);
    w.lines.length = 0;
    await runJob(w);
    assert.match(w.lines[0]!.line, /^StashDB sync: /, "the Owner's sync first");
    assert.equal(catalogueLines(w).length, 1);
    at(T0 + 10 * MIN);
    assert.deepEqual(await post(w, WORK_SCHEDULE), {}, "asked once, synced once");
  }));

  it("asked for while a stopped run waits to be tried again, finishes that run and owes no second sync", withClock(async () => {
    const w = await world({ built: 70 });
    const http = (w.h as unknown as { http: unknown }).http;
    (w.h as unknown as { http: unknown }).http = httpOf(() => {
      throw new Error("socket closed");
    });
    await runJob(w);
    assert.match(catalogueLines(w)[0]!.line, /^info: Catalogue: Stopped: /, "the sync stopped, its run kept");
    (w.h as unknown as { http: unknown }).http = http;
    assert.deepEqual((await post(w, "/ether/action/catalogue")).toast, { text: "StashDB sync runs next", kind: "info" });
    await runJob(w, Infinity, RUN_NOW_JOB);
    assert.match(catalogueLines(w)[1]!.line, /^info: Catalogue: Synced StashDB/, "the kept run finished");
    assert.equal(w.h.kv.get("catalogue/sync-asked"), null, "the sync asked for is done");
    at(Date.now() + 5 * MIN);
    await runJob(w);
    assert.equal(catalogueLines(w).length, 2, "no second sync");
  }));

  it("says the sync is running while its run is under way", withClock(async () => {
    const w = await world({ built: 70, scenes: 0 });
    // StashDB slow to answer: the sync waits to try again, its run under way.
    (w.h as unknown as { http: unknown }).http = httpOf(() => {
      throw new Error("socket closed");
    });
    const first = await post(w, WORK_JOB);
    assert.match(String(first.progress), /^StashDB sync: StashDB unreachable/);
    assert.equal(first.done, false);
    const pressed = await post(w, "/ether/action/catalogue");
    assert.deepEqual(pressed.toast, { text: "StashDB sync is running", kind: "info" });
    assert.equal(pressed.job, RUN_NOW_JOB, "the Run now job carries the run on");
  }));

  it("says what to do without the StashDB key, and starts nothing", withClock(async () => {
    const w = await world();
    w.h.secrets.delete(API_KEY_SECRET);
    const pressed = await post(w, "/ether/action/catalogue");
    assert.equal(pressed.job, undefined);
    assert.equal((pressed.toast as { kind: string }).kind, "error");
  }));
});

describe("Run now on the catalogue", () => {
  it("owes a sync at once and steps it at the job's next call, through the Status page's action", withClock(async () => {
    const w = await world({ built: 10 });
    await runJob(w);
    at(T0 + 2 * MIN);
    const pressed = await post(w, "/ether/action/run-task", { params: { task: "catalogue" } });
    assert.deepEqual(pressed.toast, { text: "StashDB sync runs next", kind: "info" });
    w.lines.length = 0;
    await runJob(w);
    assert.match(w.lines[0]!.line, /^StashDB sync: /);
  }));

  // #40: renamed from "Catalogue sync"; its id stays, so the last run kept before the rename carries over.
  it("is named StashDB sync on the Status page, under the id its history was kept by", withClock(async () => {
    const w = await world({ built: 10 });
    const before: WorkState = { v: 1, tasks: { catalogue: { lastRanAt: T0 - 20 * MIN } } };
    await w.h.kv.put(WORK_STATE_KEY, JSON.stringify(before));
    const row = ((await handle({ method: "GET", path: STATUS_PAGE }, w.h)).body as unknown as StatusPage).data.work.find((r) => r.key === "catalogue");
    assert.equal(row?.label, "StashDB sync");
    assert.equal(row?.value, "Last run 20 minutes ago");
  }));

  it("has nothing to do before the first build is asked for", withClock(async () => {
    const w = await world();
    const pressed = await post(w, "/ether/action/run-task", { params: { task: "catalogue" } });
    assert.deepEqual(pressed.toast, { text: "StashDB sync: nothing to do", kind: "info" });
    assert.equal(pressed.job, undefined);
  }));
});

describe("the Status page's next sync", () => {
  const nextSync = async (w: World) => ((await handle({ method: "GET", path: STATUS_PAGE }, w.h)).body as unknown as StatusPage).data.catalogue.find((r) => r.key === "next")!.value;

  it("reads the task's state: due an hour after the last, or now while it is wanted", withClock(async () => {
    const w = await world({ built: 70 });
    await runJob(w);
    at(T0 + 15 * MIN);
    assert.match(await nextSync(w), /^Due in 40 minutes \(.*\); it syncs every hour$/);
    at(T0 + 60 * MIN);
    await post(w, WORK_JOB); // the job reads the sync's want
    assert.ok(JSON.parse(w.h.kv.get(WORK_STATE_KEY) as string).tasks.catalogue.level !== undefined);
    // The call may have begun the sync's run: the row says so after the due time.
    assert.match(await nextSync(w), /^Due now; it syncs every hour(\. The run in progress continues first)?$/);
  }));
});

describe("Needs attention while the first build runs", () => {
  it("names no task overdue for waiting behind it, and names one again once it is done", () => {
    const now = T0 + 5 * HOUR;
    const waiting = { level: 2 as const, wantedSince: T0, underWay: true as const, steppedAt: T0 };
    const state = (catalogue: Record<string, unknown>) => ({ v: 1 as const, tasks: { catalogue, feed: { ...waiting }, performers: { ...waiting } } }) ;
    assert.deepEqual(overdueTasks(state({ level: 1, wantedSince: T0, underWay: true, steppedAt: now - MIN }), now), [], "the first build in hand");
    assert.deepEqual(overdueTasks(state({ lastRanAt: now - MIN }), now).map((o) => o.id), ["feed", "performers"], "built: waiting hours is overdue again");
  });
});
