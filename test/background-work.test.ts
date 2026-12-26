// Background work: one job runs every task (`work/tasks.ts`). Driven as Ether drives it (the
// schedule every 15 minutes, the job's calls each after the wait it answers), through `handle`
// against the fake StashDB, the clock mocked: what the schedule answers, the plugin's log, the
// job's lines in Background jobs, the Status page's rows and Run now.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it, mock } from "node:test";

import { ITEM_SHAPE } from "../src/catalogue/item.ts";
import { STATE_KEY } from "../src/catalogue/job.ts";
import { handle } from "../src/plugin.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { JOB_TEXT_MAX_BYTES } from "../src/job-reply.ts";
import { backgroundJob, httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { workIdle } from "../src/testing/work.ts";
import { progressLine, runTaskNow, WORK_JOB, WORK_SCHEDULE, WORK_STATE_KEY, workStep } from "../src/work/job.ts";
import { RUN_NOW_JOB } from "../src/work/routes.ts";
import { runNowStep } from "../src/work/run-now.ts";
import { RUN_NOW_GRACE_MS } from "../src/work/claim.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";
import { QUEUE, SLICE_MS, UPKEEP } from "../src/work/chooser.ts";
import type { Task } from "../src/work/task.ts";
import { TASKS } from "../src/work/tasks.ts";
import { checkSpecStrings, validatePluginSpec } from "./viewspec.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));

const S = 1000;
const MIN = 60 * S;
const HOUR = 60 * MIN;
const T0 = Date.parse("2026-12-06T00:00:00Z");

/** StashDB set up (the upkeep tasks' work), with its calls counted. */
function world() {
  const db = new FakeStashDB();
  const h = new MemoryHost({ sources: {} });
  h.secrets.set("stashdbApiKey", "k");
  const stashdb = stashdbFetch(db);
  const calls = { stashdb: 0 };
  (h as unknown as { http: unknown }).http = httpOf((request) => (calls.stashdb++, stashdb(request)));
  return { db, h, calls, log: [] as { at: number; line: string }[], replies: [] as Record<string, unknown>[] };
}
type World = ReturnType<typeof world>;

const at = (ms: number) => mock.timers.setTime(ms);

/** A call through Ether's route at the mocked time, the plugin's new log lines kept with the time. */
async function post(w: World, path: string, body: unknown = {}): Promise<Record<string, unknown>> {
  const before = w.h.logs.length;
  const reply = (await handle({ method: "POST", path, body }, w.h)).body as Record<string, unknown>;
  for (const line of w.h.logs.slice(before)) w.log.push({ at: Date.now(), line });
  return reply;
}

/** The job's run, call after call, each after the wait the last answered (Ether's 100 ms at least), until done or `until`. */
async function runJob(w: World, until = Infinity): Promise<Record<string, unknown>> {
  let continuation: unknown;
  for (let i = 0; i < 5000; i++) {
    const reply = await post(w, WORK_JOB, continuation === undefined ? {} : { continuation });
    w.replies.push(reply);
    // Without an end time, until nothing is wanted: the run then only waits for a task to fall due.
    if (reply.done === true || (until === Infinity && (await workIdle(w.h)))) return reply;
    continuation = reply.continuation;
    at(Date.now() + Math.max(100, Number(reply.continueInMs ?? 0)));
    if (Date.now() >= until) return reply;
  }
  throw new Error("the job never ended");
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

describe("one schedule starts one job", () => {
  it("lists Background work in the manifest, every 15 minutes", () => {
    assert.equal(manifest.ether.schedule.find((s: { call: string }) => s.call === WORK_SCHEDULE).every, "15m");
  });

  it("answers the job, named Background work, while a task is wanted, and nothing otherwise", withClock(async () => {
    const w = world();
    assert.deepEqual(backgroundJob(await post(w, WORK_SCHEDULE)), { path: WORK_JOB, title: "Background work" });
    await runJob(w);
    assert.ok(w.log.some((l) => l.line.startsWith("info: Recent releases: ")), "New releases ran");
    at(T0 + 10 * MIN);
    assert.deepEqual(await post(w, WORK_SCHEDULE), {}, "nothing due 10 minutes on");
    const off = world();
    off.h.secrets.delete("stashdbApiKey");
    assert.deepEqual(await post(off, WORK_SCHEDULE), {}, "nothing to do without StashDB");
  }));
});

describe("a run whose queues are empty", () => {
  it("waits for an upkeep task falling due within 15 minutes, which runs within a slice of its due time", withClock(async () => {
    const h = new MemoryHost();
    const fed: number[] = [];
    let polled = T0 - 20 * MIN;
    let left = 5;
    const tasks: Task[] = [
      { id: "feed", name: "New releases", does: "", periodMs: 30 * MIN, runNow: async () => true,
        wanted: async (_host, now) => (now - polled >= 30 * MIN ? UPKEEP : null),
        nextDueAt: async () => polled + 30 * MIN,
        step: async (_host, now) => ((polled = now), fed.push(now), { done: true, progress: "read" }) },
      { id: "queue", name: "Queue", does: "", periodMs: 15 * MIN, runNow: async () => true,
        wanted: async () => (left > 0 ? QUEUE : null),
        step: async () => (at(Date.now() + 10 * S), left--, { done: left === 0, progress: `${left} left` }) },
    ];
    let carried: unknown;
    for (let i = 0; i < 1000 && Date.now() < T0 + 30 * MIN; i++) {
      const r = await workStep(h, carried === undefined ? {} : { continuation: carried }, Date.now, tasks);
      if (r.done) break;
      carried = r.continuation;
      assert.ok((r.continueInMs ?? 0) <= 30 * S, "calls at most 30 s apart");
      at(Date.now() + Math.max(100, r.continueInMs ?? 0));
    }
    assert.equal(left, 0, "the queue emptied");
    assert.equal(fed.length, 1, "the run waited for New releases");
    assert.ok(fed[0]! - (T0 + 10 * MIN) <= SLICE_MS, `New releases read ${(fed[0]! - T0 - 10 * MIN) / S} s after it fell due`);
  }));
});

describe("a task whose step fails", () => {
  it("is not called again at once while its work is still wanted: it is tried again later", withClock(async () => {
    // A task whose step fails stays wanted, and is held back before it is tried again.
    const h = new MemoryHost();
    let calls = 0;
    const failing: Task = {
      id: "failing", name: "Failing", does: "", periodMs: 30 * MIN, runNow: async () => true,
      wanted: async () => UPKEEP,
      step: async () => (calls++, { done: true, failed: true, progress: "Failing stopped: socket closed" }),
    };
    const runAll = async () => {
      let carried: unknown;
      for (let i = 0; i < 20; i++) {
        const r = await workStep(h, carried === undefined ? {} : { continuation: carried }, Date.now, [failing]);
        if (r.done) break;
        carried = r.continuation;
        at(Date.now() + Math.max(100, r.continueInMs ?? 0));
      }
    };
    await runAll();
    const tried = calls;
    assert.ok(tried > 0 && tried < 10, `a try or two, not a call every 100 ms: ${tried}`);
    at(T0 + 5 * MIN);
    await runAll();
    assert.equal(calls, tried, "not tried again within 15 minutes");
    at(T0 + 16 * MIN);
    await runAll();
    assert.ok(calls > tried, "tried again after");
  }));
});

describe("the job's line in Background jobs", () => {
  it("names the task in hand and the next", withClock(async () => {
    const w = world();
    await runJob(w);
    assert.ok(w.replies.some((r) => / · next: [A-Z]/.test(String(r.progress))), "a line names the next task");
  }));

  it("keeps both names within Ether's 1,024 bytes, cutting the task's own words", () => {
    const line = progressLine("Performers update", "長".repeat(1000), "Prepared ahead");
    assert.ok(new TextEncoder().encode(line).length <= JOB_TEXT_MAX_BYTES);
    assert.match(line, /^Performers update: 長+… · next: Prepared ahead$/);
  });
});

// The Status page's Background work section, its Run now buttons and Needs attention.

async function statusOf(w: World): Promise<StatusPage> {
  return (await handle({ method: "GET", path: STATUS_PAGE }, w.h)).body as unknown as StatusPage;
}
const workRow = (p: StatusPage, id: string) => p.data.work.find((r) => r.key === id);
const runTask = (w: World, task: string) => post(w, "/ether/action/run-task", { params: { task } });

describe("the Status page's Background work", () => {
  it("lists every task a StashDB key runs with its last run, a task not wanted with no since, and a Run now button for each", withClock(async () => {
    const w = world();
    await runJob(w);
    at(T0 + 10 * MIN);
    const p = await statusOf(w);
    const runnable = TASKS.filter((t) => !t.sources?.includes("theporndb"));
    assert.deepEqual(p.data.work.map((r) => r.key), runnable.map((t) => t.id));
    assert.deepEqual(p.data.work.map((r) => r.label), runnable.map((t) => t.name));
    assert.equal(workRow(p, "recheck")!.value, "Last run 10 minutes ago");
    assert.equal(workRow(p, "prepared-ahead")!.value, "Not run yet");
    assert.deepEqual(validatePluginSpec(JSON.parse(JSON.stringify(p.spec))), []);
    const en: Record<string, string> = manifest.ether.strings.en;
    assert.deepEqual(checkSpecStrings(p.spec, en), []);
    const spec = JSON.stringify(p.spec);
    assert.match(spec, /"widget":"ether.actionButton","props":\{"label":"\$t:statusRunNow","action":"run-task","params":\{"task":\{"\$":"key"\}\}/);
    assert.equal(en.statusWorkPanel, "Background work");
  }));

  it("says how long a wanted task has waited, and names one wanted for more than twice its period under Needs attention, until it runs", withClock(async () => {
    const w = world();
    // Recent releases wanted since the start of the run, and never stepped: seeded, as a failing run leaves it.
    const wanted = { level: 2, wantedSince: T0, underWay: true, steppedAt: T0 };
    await w.h.kv.put(WORK_STATE_KEY, JSON.stringify({ v: 1, tasks: { feed: wanted } }));
    at(T0 + 5 * MIN);
    assert.equal(workRow(await statusOf(w), "feed")!.value, "First run not finished yet; waiting 5 minutes");
    at(T0 + 30 * MIN);
    assert.equal((await statusOf(w)).data.attention.filter((r) => /Recent releases|New releases/.test(r.value)).length, 0, "not yet twice its period");
    at(T0 + HOUR + MIN);
    const reasons = (await statusOf(w)).data.attention.filter((r) => /Recent releases|New releases/.test(r.value));
    assert.equal(reasons.length, 1);
    assert.equal(reasons[0]!.label, "Background work");
    assert.match(reasons[0]!.value, /has been due for 61 minutes/);
    await w.h.kv.put(WORK_STATE_KEY, JSON.stringify({ v: 1, tasks: { feed: { lastRanAt: T0 + HOUR } } }));
    assert.deepEqual((await statusOf(w)).data.attention.filter((r) => /Recent releases|New releases/.test(r.value)), [], "the reason goes once it runs");
    // Stepped all along, ThePornDB's pace refusing each step: it waits all the same.
    await w.h.kv.put(WORK_STATE_KEY, JSON.stringify({ v: 1, tasks: { feed: { ...wanted, steppedAt: Date.now(), refusedSince: T0 } } }));
    assert.equal((await statusOf(w)).data.attention.filter((r) => /has been due for 61 minutes/.test(r.value)).length, 1);
  }));
});

describe("Run now on the Status page", () => {
  it("starts the Run now job from the action, no tick needed, and the task is stepped there", withClock(async () => {
    const w = world();
    await runJob(w);
    at(T0 + 10 * MIN);
    assert.deepEqual(await post(w, WORK_SCHEDULE), {}, "not due");
    const calls = w.calls.stashdb;
    const reply = await runTask(w, "feed");
    assert.deepEqual(backgroundJob(reply), { path: RUN_NOW_JOB, title: "Run now" });
    assert.deepEqual(reply.toast, { text: "New releases runs next", kind: "info" });
    assert.match(String((await post(w, RUN_NOW_JOB)).progress), /^New releases: /);
    assert.ok(w.log.some((l) => l.line.startsWith("info: Recent releases: ")), "New releases ran");
  }));

  it("says nothing to do for a queue with nothing waiting, and starts nothing; refuses an unknown task", withClock(async () => {
    const w = world();
    await runJob(w);
    at(T0 + 10 * MIN);
    const none = await runTask(w, "prepared-ahead");
    assert.deepEqual(none, { toast: { text: "Prepared ahead has nothing to do now", kind: "info" } });
    assert.equal(await runTaskNow(w.h, "no-such-task", Date.now()), false);
    const unknown = await runTask(w, "no-such-task");
    assert.equal(unknown.job, undefined);
    assert.equal((unknown.toast as { kind: string }).kind, "error");
  }));

  it("survives a Background work call that was under way when it was pressed: the Run now job steps the Owner's task", withClock(async () => {
    // The press lands while a call of the job is stepping another task.
    const h = new MemoryHost();
    const stepped: string[] = [];
    const tasks: Task[] = [
      { id: "long", name: "Long", does: "", periodMs: HOUR, wanted: async () => UPKEEP, runNow: async () => true,
        step: async (host, now) => {
          stepped.push("long");
          if (stepped.length === 1) await runTaskNow(host, "queue", now, tasks);
          return { done: false, progress: "working" };
        } },
      { id: "queue", name: "Queue", does: "", periodMs: HOUR, wanted: async () => QUEUE, runNow: async () => true,
        step: async () => (stepped.push("queue"), { done: true, progress: "done" }) },
    ];
    await workStep(h, {}, Date.now, tasks);
    await runNowStep(h, {}, Date.now, tasks);
    assert.deepEqual(stepped, ["long", "queue"]);
  }));

  it("keeps two presses at once: the Run now job steps each pressed task", withClock(async () => {
    const h = new MemoryHost();
    const stepped: string[] = [];
    const task = (id: string): Task => ({ id, name: id, does: "", periodMs: HOUR, wanted: async () => QUEUE, runNow: async () => true, step: async () => (stepped.push(id), { done: true, progress: "done" }) });
    const tasks = [task("a"), task("b"), { ...task("upkeep"), wanted: async () => UPKEEP }];
    await Promise.all([runTaskNow(h, "a", Date.now(), tasks), runTaskNow(h, "b", Date.now(), tasks)]);
    let carried: unknown;
    for (let i = 0; i < 2; i++) carried = (await runNowStep(h, carried === undefined ? {} : { continuation: carried }, Date.now, tasks)).continuation;
    assert.deepEqual(stepped.sort(), ["a", "b"], "neither the upkeep");
  }));

  it("puts the Owner's run of a long queue (a catalogue rewrite) first for one slice only: New releases still runs within its period", withClock(async () => {
    const h = new MemoryHost();
    const fed: number[] = [];
    let polled: number | undefined;
    const tasks: Task[] = [
      { id: "feed", name: "New releases", does: "", periodMs: 30 * MIN, runNow: async () => true,
        wanted: async (_host, now) => (polled === undefined || now - polled >= 30 * MIN ? UPKEEP : null),
        step: async (_host, now) => ((polled = now), fed.push(now), { done: true, progress: "read" }) },
      // A rewrite of every Scene: hours of steps, each 10 s of work, none pausing.
      { id: "catalogue", name: "Catalogue sync", does: "", periodMs: HOUR, wanted: async () => QUEUE, runNow: async () => true,
        step: async () => (at(Date.now() + 10 * S), { done: false, progress: "rewriting" }) },
    ];
    let carried: unknown;
    const call = async () => {
      const r = await workStep(h, carried === undefined ? {} : { continuation: carried }, Date.now, tasks);
      carried = r.continuation;
      at(Date.now() + Math.max(100, r.continueInMs ?? 0));
    };
    await call(); // New releases' first read
    assert.equal(fed.length, 1);
    await runTaskNow(h, "catalogue", Date.now(), tasks);
    while (Date.now() < T0 + 2 * HOUR) await call();
    assert.ok(fed.length >= 4, `New releases read ${fed.length} times in two hours`);
    for (let i = 1; i < fed.length; i++) assert.ok(fed[i]! - fed[i - 1]! <= 30 * MIN + SLICE_MS + MIN, `New releases ${(fed[i]! - fed[i - 1]!) / MIN} min after the last`);
  }));

  it("with no Run now job to take a press, counts the Owner's slice of a long queue from when Background work takes it, though the queue pauses between steps and another task holds the job meanwhile", withClock(async () => {
    const h = new MemoryHost();
    const searched: number[] = [];
    const tasks: Task[] = [
      // Searches 20 s apart, as the Favourites searches pace themselves.
      { id: "searches", name: "Favourites searches", does: "", periodMs: 15 * MIN, wanted: async () => QUEUE, runNow: async () => true,
        step: async (_host, now) => (searched.push(now), at(Date.now() + 5 * S), { done: false, progress: "searching", continueInMs: 20 * S }) },
      // Upkeep that never pauses: it takes the job whenever the searches wait.
      { id: "upkeep", name: "Upkeep", does: "", periodMs: HOUR, wanted: async () => UPKEEP, runNow: async () => true,
        step: async () => (at(Date.now() + 5 * S), { done: false, progress: "working" }) },
    ];
    await runTaskNow(h, "searches", Date.now(), tasks);
    // The press is the Run now job's for a while; Ether never started it.
    at(T0 + RUN_NOW_GRACE_MS);
    let carried: unknown;
    while (Date.now() < T0 + 10 * MIN) {
      const r = await workStep(h, carried === undefined ? {} : { continuation: carried }, Date.now, tasks);
      carried = r.continuation;
      at(Date.now() + Math.max(100, r.continueInMs ?? 0));
    }
    assert.ok(searched.length > 0, "the Owner's searches first");
    assert.deepEqual(searched.filter((t) => t >= T0 + RUN_NOW_GRACE_MS + SLICE_MS + MIN), [], "after their slice the searches wait at level 3 behind upkeep");
  }));

  it("drops a press of a task with nothing to do then, so it does not jump the queue when next wanted", withClock(async () => {
    const h = new MemoryHost();
    const stepped: string[] = [];
    let wanted = false;
    const tasks: Task[] = [
      { id: "late", name: "Late", does: "", periodMs: HOUR, wanted: async () => (wanted ? QUEUE : null), runNow: async () => true, step: async () => (stepped.push("late"), { done: true, progress: "done" }) },
      { id: "upkeep", name: "Upkeep", does: "", periodMs: HOUR, wanted: async () => UPKEEP, runNow: async () => true, step: async () => (stepped.push("upkeep"), { done: true, progress: "done" }) },
    ];
    await runTaskNow(h, "late", Date.now(), tasks);
    await runNowStep(h, {}, Date.now, tasks);
    stepped.length = 0;
    wanted = true;
    at(Date.now() + 2 * MIN);
    await workStep(h, {}, Date.now, tasks);
    assert.deepEqual(stepped, ["upkeep"]);
  }));
});
