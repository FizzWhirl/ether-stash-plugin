// Background work, ticket 02: New releases, recheck, the Performers update and the folder scan run
// as tasks of the one job. Driven as Ether drives it (the schedule every 15 minutes, the job's calls
// each after the wait it answers), through `handle`, the clock mocked: when each task's closing line
// reaches the add-on's log while a long queue of Favourites' Packs waits.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it, mock } from "node:test";

import { handle } from "../src/plugin.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { backgroundJob, httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { workIdle } from "../src/testing/work.ts";
import { runTaskNow, WORK_JOB, WORK_SCHEDULE } from "../src/work/job.ts";
import { RUN_NOW_JOB } from "../src/work/routes.ts";
import { LOCAL_CONFIRM_LOSS_ACTION } from "../src/local/missing.ts";
import { askForScan, LOCAL_SCAN_ACTION, readScanState, writeScanState } from "../src/local/scan.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));

const S = 1000;
const MIN = 60 * S;
const HOUR = 60 * MIN;
const T0 = Date.parse("2026-12-06T00:00:00Z");
const ROOT = "/Volumes/media/scenes";

const scene = (id: string, date: string, performer: string): StashScene =>
  ({
    id, title: `Scene ${id}`, release_date: date, production_date: null, duration: 1800, code: null, director: null, details: null, deleted: false,
    created: "2026-11-01T00:00:00Z", updated: "2026-11-01T00:00:00Z", urls: [],
    studio: { id: "st-1", name: "Brazzers Exxtra", parent: null },
    performers: [{ as: null, performer: { id: `p-${performer}`, name: performer, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }],
    tags: [], images: [],
  }) as unknown as StashScene;

/** `favourites` Performers starred, the indexers, StashDB and one picked folder holding a picture. */
function world(favourites = 0, settings: Record<string, unknown> = {}) {
  const db = new FakeStashDB();
  const performers = Array.from({ length: favourites }, (_, i) => `Star Number${i}`);
  performers.forEach((p, i) => db.scenes.push(scene(`s${i}`, "2026-11-03", p)));
  const h = new MemoryHost({ folders: { [ROOT]: { "cover.jpg": { size: 40_000, mtime: 7 } } }, sources: {} });
  (h as unknown as { settings: unknown }).settings = { get: () => ({ importPerformers: true, ...settings }) };
  h.secrets.set("stashdbApiKey", "k");
  const stashdb = stashdbFetch(db);
  (h as unknown as { http: unknown }).http = httpOf((request) => stashdb(request));
  const star = () => h.kv.put("favourites/12", JSON.stringify({ performer: performers.map((p) => `p-${p}`), studio: [], tag: [] }));
  return { db, h, star, log: [] as { at: number; line: string }[], replies: [] as Record<string, unknown>[] };
}
type World = ReturnType<typeof world>;

const at = (ms: number) => mock.timers.setTime(ms);

async function post(w: World, path: string, body: unknown = {}): Promise<Record<string, unknown>> {
  const before = w.h.logs.length;
  const reply = (await handle({ method: "POST", path, body }, w.h)).body as Record<string, unknown>;
  for (const line of w.h.logs.slice(before)) w.log.push({ at: Date.now(), line });
  return reply;
}

async function runJob(w: World, until = Infinity, path = WORK_JOB): Promise<Record<string, unknown>> {
  let continuation: unknown;
  for (let i = 0; i < 20_000; i++) {
    const reply = await post(w, path, continuation === undefined ? {} : { continuation });
    w.replies.push(reply);
    // Without an end time, until nothing is wanted: the run then only waits for a task to fall due.
    if (reply.done === true || (until === Infinity && path === WORK_JOB && (await workIdle(w.h)))) return reply;
    continuation = reply.continuation;
    at(Date.now() + Math.max(100, Number(reply.continueInMs ?? 0)));
    if (Date.now() >= until) return reply;
  }
  throw new Error("the job never ended");
}

async function ether(w: World, from: number, to: number): Promise<void> {
  at(from);
  let due = from;
  while (Date.now() < to) {
    at(Math.max(Date.now(), due));
    const started = Date.now();
    const answer = await post(w, WORK_SCHEDULE);
    if (answer.job === WORK_JOB) await runJob(w, to);
    due = started + 15 * MIN;
    if (Date.now() >= due) due = Date.now() + 5 * S;
  }
}

const linesOf = (w: World, name: string) => w.log.filter((l) => l.line.startsWith(`info: ${name}: `)).map((l) => l.at);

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

/** Each gap between runs, and the first run's time from `from`, at most `most`. */
function everyAtMost(times: number[], from: number, most: number, what: string): void {
  assert.ok(times.length > 0, `${what} ran`);
  [from, ...times].reduce((a, b) => {
    assert.ok(b - a <= most, `${what}: ${(b - a) / MIN} min between runs, more than ${most / MIN}`);
    return b;
  });
}

describe("upkeep inside Background work", () => {
  it("lists one schedule for the four no more", () => {
    const calls = manifest.ether.schedule.map((s: { call: string }) => s.call);
    for (const gone of ["feed", "recheck", "performers", "local-scan"]) assert.ok(!calls.includes(`/ether/schedule/${gone}`), `${gone}'s schedule gone`);
    assert.ok(calls.includes(WORK_SCHEDULE));
  });

  it("runs each at its period through two hours while 150 Favourites' Packs wait", withClock(async () => {
    const w = world(150);
    await w.star();
    await ether(w, T0, T0 + 2 * HOUR);
    // Each within one slice of its period.
    const slack = 2 * MIN;
    everyAtMost(linesOf(w, "Recent releases"), T0, 30 * MIN + slack, "New releases");
    everyAtMost(linesOf(w, "Recheck"), T0, 15 * MIN + slack, "Recheck");
    everyAtMost(linesOf(w, "Local scan"), T0, 60 * MIN + slack, "The folder scan");
    everyAtMost(linesOf(w, "Performers"), T0, 50 * MIN + slack, "The Performers update");
    assert.ok(linesOf(w, "Recent releases").length >= 4, "New releases every 30 minutes");
    assert.ok(linesOf(w, "Local scan").length >= 2, "the scan hourly");
  }));
});

describe("starting the folder scan", () => {
  it("Scan now answers the Run now job, which runs the scan", withClock(async () => {
    const w = world();
    await runJob(w); // every upkeep task's first run
    at(T0 + 10 * MIN);
    const scans = linesOf(w, "Local scan").length;
    const started = await post(w, `/ether/action/${LOCAL_SCAN_ACTION}`);
    assert.deepEqual(backgroundJob(started), { path: RUN_NOW_JOB, title: "Run now" });
    assert.deepEqual(started.toast, { text: "Folder scan runs next", kind: "info" });
    await runJob(w, Infinity, RUN_NOW_JOB);
    assert.equal(linesOf(w, "Local scan").length, scans + 1, "scanned again");
  }));

  it("Scan now pressed while the scan runs says so", withClock(async () => {
    const w = world();
    w.h.fakeFolders.tree[ROOT]!["a.mp4"] = { size: 1_000_000_000, mtime: 1_732_000_000, video: { durationSec: 1800 } };
    await runTaskNow(w.h, "local-scan", Date.now());
    const first = await post(w, RUN_NOW_JOB, {});
    assert.match(String(first.progress), /^Folder scan: /, "the Owner's scan");
    assert.equal(first.done, false, "the video waits for its hash: the scan is under way");
    const pressed = await post(w, `/ether/action/${LOCAL_SCAN_ACTION}`);
    assert.deepEqual(pressed.toast, { text: "Folder scan is running", kind: "info" });
    assert.equal(pressed.job, RUN_NOW_JOB);
  }));

  it("confirming a held-back loss runs the scan in the Run now job, though a scan's run just ended", withClock(async () => {
    const w = world();
    w.h.fakeFolders.tree[ROOT]!["a.mp4"] = { size: 1_000_000_000, mtime: 1_732_000_000, video: { durationSec: 1800 } };
    await runTaskNow(w.h, "local-scan", Date.now());
    let reply = await post(w, WORK_JOB, {});
    assert.equal(reply.done, false, "the video waits for its hash: the scan is under way");
    await askForScan(w.h); // another scan asked for while it runs: it is still wanted once this run ends
    const scans = () => linesOf(w, "Local scan").length;
    for (let i = 0; i < 100 && scans() === 0; i++) {
      at(Date.now() + Math.max(100, Number(reply.continueInMs ?? 0)));
      reply = await post(w, WORK_JOB, { continuation: reply.continuation });
    }
    assert.equal(scans(), 1, "the run ended");
    await writeScanState(w.h, { ...(await readScanState(w.h)), held: { at: Date.now(), files: 2, reasons: ["2 of 9 files"], sample: [] } });
    const confirmed = await post(w, `/ether/action/${LOCAL_CONFIRM_LOSS_ACTION}`);
    assert.deepEqual(confirmed.toast, { text: "Folder scan runs next", kind: "info" });
    assert.equal(confirmed.job, RUN_NOW_JOB);
    at(Date.now() + 100);
    assert.match(String((await post(w, RUN_NOW_JOB, {})).progress), /^Folder scan: /, "the pause after its run lifted, as Run now lifts it");
  }));

  it("folders picked anew make the scan wanted at the schedule's next call", withClock(async () => {
    const w = world();
    await runJob(w);
    at(T0 + 10 * MIN);
    assert.deepEqual(await post(w, WORK_SCHEDULE), {}, "nothing due");
    w.h.fakeFolders.tree["/Volumes/other"] = { "b.jpg": { size: 1, mtime: 1 } };
    await post(w, "/ether/event", { events: [{ id: "e1", name: "plugin.folders.changed", payload: {} }] });
    assert.equal((await post(w, WORK_SCHEDULE)).job, WORK_JOB);
  }));
});

describe("the folder scan's period", () => {
  it("is the Owner's interval: scanned every 15 minutes, a scan wanted 30 minutes without a step is named under Needs attention", withClock(async () => {
    const w = world(0, { localScanMinutes: 15 });
    await runJob(w); // every upkeep task's first run
    at(T0 + 16 * MIN);
    await post(w, WORK_JOB, {}); // a run's first call reads the wants: the scan wanted again, the recheck stepped
    at(T0 + 16 * MIN + 31 * MIN);
    const page = (await handle({ method: "GET", path: STATUS_PAGE }, w.h)).body as unknown as StatusPage;
    const reasons = page.data.attention.filter((r) => /Folder scan/.test(r.value));
    assert.equal(reasons.length, 1, JSON.stringify(page.data.attention));
    assert.match(reasons[0]!.value, /^Folder scan has waited 31 minutes to run/);
  }));
});

describe("Run now on an upkeep task", () => {
  for (const [id, line] of [["feed", "Recent releases"], ["recheck", "Recheck"], ["performers", "Performers"], ["local-scan", "Local scan"]] as const) {
    it(`makes ${id} wanted at once and runs it at the job's next run`, withClock(async () => {
      const w = world();
      await runJob(w);
      at(T0 + 5 * MIN);
      assert.deepEqual(await post(w, WORK_SCHEDULE), {}, "nothing due");
      const before = linesOf(w, line).length;
      assert.equal(await runTaskNow(w.h, id, Date.now()), true);
      assert.equal((await post(w, WORK_SCHEDULE)).job, WORK_JOB);
      await runJob(w);
      assert.equal(linesOf(w, line).length, before + 1, `${line} ran again`);
    }));
  }

  it("says there is nothing to do without the StashDB key", withClock(async () => {
    const w = world();
    w.h.secrets.delete("stashdbApiKey");
    for (const id of ["feed", "recheck", "performers"]) assert.equal(await runTaskNow(w.h, id, Date.now()), false, id);
  }));
});
