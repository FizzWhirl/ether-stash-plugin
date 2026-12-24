// Background work, ticket 06: Run now runs the pressed task in a job of its own, "Run now", so
// Background work is started only by its schedule and always yields to playback (Ether v0.3.30 runs
// a job an action starts, or promotes, through playback: grilling notes item 4). The two jobs share
// one claim: Background work skips a task the Run now job holds, and the Run now job never steps a
// task while Background work is mid-step on it.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { handle } from "../src/plugin.ts";
import { backgroundJob, MemoryHost } from "../src/testing/memory-host.ts";
import { QUEUE, SLICE_MS, UPKEEP } from "../src/work/chooser.ts";
import { RAN_PAUSE_MS, readWorkFacts, runNowKey, runTaskNow, WORK_JOB, workStep } from "../src/work/job.ts";
import { runNowStep } from "../src/work/run-now.ts";
import { RUN_NOW_JOB } from "../src/work/routes.ts";
import { RUN_NOW_GRACE_MS } from "../src/work/claim.ts";
import { RUN_TASK_ACTION, runTaskAnswer } from "../src/work/status.ts";
import type { Task, TaskStep } from "../src/work/task.ts";

const S = 1000;
const MIN = 60 * S;
const T0 = Date.parse("2026-12-06T00:00:00Z");
const at = (ms: number) => mock.timers.setTime(ms);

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

/** A task with `steps` steps to a run, each answering `pause`; its closing line logged once per run, as a task's step does. */
function counted(id: string, level: typeof UPKEEP | typeof QUEUE, steps: number, stepped: string[], pause = 0, wantedAtFirst = true): Task & { runs: number } {
  let left = steps;
  let wanted = wantedAtFirst;
  const task = {
    id, name: id.toUpperCase(), does: "", periodMs: 15 * MIN, runs: 0,
    wanted: async () => (wanted ? level : null),
    runNow: async () => ((wanted = true), (left = left || steps), true),
    step: async (host: { log: (l: string) => void }): Promise<TaskStep> => {
      stepped.push(id);
      left--;
      if (left > 0) return { done: false, progress: `${left} left`, continueInMs: pause };
      wanted = false;
      task.runs++;
      host.log(`${id}: done`);
      return { done: true, progress: "done" };
    },
  };
  return task as Task & { runs: number };
}

/** A job's run, call after call, each after the wait it answered, until done or `limit` calls. */
async function run(step: (body: unknown) => Promise<{ done: boolean; continueInMs?: number; continuation?: unknown }>, limit = 100): Promise<number> {
  let continuation: unknown;
  for (let i = 0; i < limit; i++) {
    const r = await step(continuation === undefined ? {} : { continuation });
    if (r.done) return i + 1;
    continuation = r.continuation;
    at(Date.now() + Math.max(100, r.continueInMs ?? 0));
  }
  return limit;
}

describe("Run now's own job", () => {
  it("is what the Status page's Run now answers, named Run now; Background work is answered by no action", withClock(async () => {
    const h = new MemoryHost();
    h.secrets.set("stashdbApiKey", "k");
    const reply = (await handle({ method: "POST", path: `/ether/action/${RUN_TASK_ACTION}`, body: { params: { task: "recheck" } } }, h)).body as Record<string, unknown>;
    assert.deepEqual(backgroundJob(reply), { path: RUN_NOW_JOB, title: "Run now" });
    assert.deepEqual(reply.toast, { text: "Recheck runs next", kind: "info" });
    assert.notEqual(reply.job, WORK_JOB);
  }));

  it("steps only the pressed tasks, in press order, and ends when none is left", withClock(async () => {
    const h = new MemoryHost();
    const stepped: string[] = [];
    const tasks = [counted("a", UPKEEP, 2, stepped), counted("b", UPKEEP, 1, stepped), counted("other", UPKEEP, 1, stepped)];
    await runTaskNow(h, "b", Date.now(), tasks);
    at(Date.now() + S);
    await runTaskNow(h, "a", Date.now(), tasks);
    await run((body) => runNowStep(h, body, Date.now, tasks));
    assert.deepEqual(stepped, ["b", "a", "a"]);
  }));

  it("adds a task pressed while it runs: it runs next", withClock(async () => {
    const h = new MemoryHost();
    const stepped: string[] = [];
    const tasks = [counted("a", UPKEEP, 3, stepped, 10 * S), counted("b", UPKEEP, 1, stepped)];
    await runTaskNow(h, "a", Date.now(), tasks);
    const first = await runNowStep(h, {}, Date.now, tasks);
    assert.equal(first.done, false);
    const pressed = await runTaskAnswer(h, tasks[1]!, Date.now(), tasks);
    assert.deepEqual(pressed.toast, { text: "B runs next", kind: "info" });
    assert.equal(pressed.job, RUN_NOW_JOB);
    at(Date.now() + 10 * S);
    let continuation = first.continuation;
    for (let i = 0; i < 50; i++) {
      const r = await runNowStep(h, { continuation }, Date.now, tasks);
      if (r.done) break;
      continuation = r.continuation;
      at(Date.now() + Math.max(100, r.continueInMs ?? 0));
    }
    assert.deepEqual(stepped, ["a", "a", "a", "b"]);
  }));

  it("gives a long queue one slice, then leaves it to Background work at its level", withClock(async () => {
    const h = new MemoryHost();
    const stepped: string[] = [];
    const tasks = [counted("queue", QUEUE, 1000, stepped, 20 * S)];
    await runTaskNow(h, "queue", Date.now(), tasks);
    await run((body) => runNowStep(h, body, Date.now, tasks), 1000);
    assert.ok(Date.now() - T0 <= SLICE_MS + 30 * S, "the run ends after one slice");
    const count = stepped.length;
    assert.ok(count > 1);
    // Background work carries it on.
    await workStep(h, {}, Date.now, tasks);
    assert.equal(stepped.length, count + 1);
  }));
});

describe("one claim between the two jobs", () => {
  it("Background work skips a task the Run now job holds", withClock(async () => {
    const h = new MemoryHost();
    const stepped: string[] = [];
    const tasks = [counted("held", UPKEEP, 3, stepped, 30 * S), counted("other", QUEUE, 3, stepped)];
    await runTaskNow(h, "held", Date.now(), tasks);
    await runNowStep(h, {}, Date.now, tasks);
    at(Date.now() + 5 * S);
    await workStep(h, {}, Date.now, tasks);
    assert.deepEqual(stepped, ["held", "other"]);
  }));

  it("the Run now job never steps a task while Background work is mid-step on it", withClock(async () => {
    const h = new MemoryHost();
    const stepped: string[] = [];
    let inside: unknown;
    const tasks: Task[] = [
      { id: "x", name: "X", does: "", periodMs: 15 * MIN, wanted: async () => UPKEEP, runNow: async () => true,
        step: async (host) => {
          stepped.push("x");
          // Mid-step, the Owner presses Run now and the Run now job is called.
          if (inside === undefined) {
            await runTaskNow(host, "x", Date.now(), tasks);
            inside = await runNowStep(host, {}, Date.now, tasks);
          }
          return { done: false, progress: "working", continueInMs: 10 * S };
        } },
    ];
    await workStep(h, {}, Date.now, tasks);
    assert.deepEqual(stepped, ["x"], "one step at a time");
    assert.equal((inside as { done: boolean }).done, false, "the Run now job waits for the step to end");
    // Once it has, the Run now job takes the task, and Background work leaves it.
    at(Date.now() + 10 * S);
    await runNowStep(h, { continuation: (inside as { continuation: unknown }).continuation }, Date.now, tasks);
    await workStep(h, {}, Date.now, tasks);
    assert.deepEqual(stepped, ["x", "x"]);
  }));

  it("Background work, mid-choice when the Run now job takes the task, does not step it", withClock(async () => {
    // Background work has chosen the task and marks its step; the Run now job's claim lands between.
    const h = new MemoryHost();
    const stepped: string[] = [];
    const tasks = [counted("x", UPKEEP, 5, stepped, 10 * S)];
    const put = h.kv.put.bind(h.kv);
    let raced = false;
    (h.kv as { put: typeof put }).put = async (key: string, value: string) => {
      if (key === "work/stepping" && !raced) {
        raced = true;
        await runTaskNow(h, "x", Date.now(), tasks);
        await runNowStep(h, {}, Date.now, tasks);
      }
      return put(key, value);
    };
    await workStep(h, {}, Date.now, tasks);
    assert.ok(raced);
    assert.deepEqual(stepped, ["x"], "stepped once, by one job");
  }));

  it("neither job loses the other's writes: each task's last run stands, whichever job ran it", withClock(async () => {
    const h = new MemoryHost();
    const stepped: string[] = [];
    // Not wanted until pressed: Background work steps only `slow`.
    const quick = counted("quick", UPKEEP, 1, stepped, 0, false);
    const tasks: Task[] = [
      quick,
      { id: "slow", name: "SLOW", does: "", periodMs: 15 * MIN, wanted: async () => UPKEEP, runNow: async () => true,
        step: async (host) => {
          // While Background work steps this, the Run now job runs `quick` to its end.
          await runTaskNow(host, "quick", Date.now(), tasks);
          await runNowStep(host, {}, Date.now, tasks);
          return { done: true, progress: "slow done" };
        } },
    ];
    await workStep(h, {}, Date.now, tasks);
    const facts = await readWorkFacts(h);
    assert.equal(facts.tasks.slow?.lastRanAt, Date.now());
    assert.equal(facts.tasks.quick?.lastRanAt, Date.now());
  }));
});

describe("the claim through a long step", () => {
  it("Background work does not step a task whose Run now step lasts longer than the claim's grace", withClock(async () => {
    const h = new MemoryHost();
    const stepped: string[] = [];
    let during: string[] | undefined;
    const tasks: Task[] = [
      { id: "x", name: "X", does: "", periodMs: 15 * MIN, wanted: async () => UPKEEP, runNow: async () => true,
        step: async (host) => {
          stepped.push("x");
          if (during === undefined) {
            // A slow step: Background work's call comes, its press long past the grace.
            at(Date.now() + RUN_NOW_GRACE_MS + MIN);
            during = [];
            await workStep(host, {}, Date.now, tasks);
            during = [...stepped];
          }
          return { done: false, progress: "working", continueInMs: 10 * S };
        } },
    ];
    await runTaskNow(h, "x", Date.now(), tasks);
    await runNowStep(h, {}, Date.now, tasks);
    assert.deepEqual(during, ["x"], "one step at a time");
  }));

  it("drops a pressed task with nothing to do, though the Run now job last left its run under way", withClock(async () => {
    const h = new MemoryHost();
    const stepped: string[] = [];
    const queue = counted("queue", QUEUE, 1000, stepped, 20 * S);
    const tasks = [queue];
    await runTaskNow(h, "queue", Date.now(), tasks);
    await run((body) => runNowStep(h, body, Date.now, tasks), 1000); // one slice, left under way
    // Background work ends the run.
    const ended: Task[] = [{ ...queue, step: async () => (stepped.push("end"), { done: true, progress: "done" }) }];
    await workStep(h, {}, Date.now, ended);
    assert.equal(stepped.at(-1), "end");
    // Pressed with nothing to do (its want gone), straight to the Run now job.
    at(Date.now() + 5 * MIN);
    const none: Task[] = [{ ...queue, wanted: async () => null, step: async () => (stepped.push("again"), { done: true, progress: "done" }) }];
    await h.kv.put(runNowKey("queue"), JSON.stringify({ at: Date.now() }));
    await runNowStep(h, {}, Date.now, none);
    assert.notEqual(stepped.at(-1), "again");
  }));
});

describe("an Ether restart drops the Run now job", () => {
  it("the pressed task is still owed: Background work takes it once the claim is stale, and its closing line is written once", withClock(async () => {
    const h = new MemoryHost();
    const stepped: string[] = [];
    const task = counted("x", UPKEEP, 3, stepped, 5 * S);
    const tasks = [task, counted("other", QUEUE, 500, stepped, S)];
    await runTaskNow(h, "x", Date.now(), tasks);
    await runNowStep(h, {}, Date.now, tasks); // one step, then the job is dropped
    at(Date.now() + MIN);
    await workStep(h, {}, Date.now, tasks);
    assert.equal(stepped.at(-1), "other", "still held while the claim is fresh");
    at(Date.now() + RUN_NOW_GRACE_MS);
    await run((body) => workStep(h, body, Date.now, tasks), 100);
    assert.deepEqual(stepped.filter((s) => s === "x"), ["x", "x", "x"]);
    assert.equal(task.runs, 1);
    assert.equal(h.logs.filter((l) => l.endsWith(" x: done")).length, 1);
  }));

  it("a task the Run now job finished is not run again by Background work, its pause after the run kept", withClock(async () => {
    const h = new MemoryHost();
    const stepped: string[] = [];
    let wanted = true;
    const tasks: Task[] = [
      { id: "x", name: "X", does: "", periodMs: 15 * MIN, wanted: async () => (wanted ? UPKEEP : null), runNow: async () => true,
        step: async () => (stepped.push("x"), { done: true, progress: "done" }) },
    ];
    // Background work had seen it wanted.
    await workStep(h, {}, Date.now, [{ ...tasks[0]!, step: async () => ({ done: false, progress: "under way", continueInMs: 30 * S }) }]);
    at(Date.now() + S);
    await runTaskNow(h, "x", Date.now(), tasks);
    await runNowStep(h, {}, Date.now, tasks);
    assert.deepEqual(stepped, ["x"]);
    at(Date.now() + RAN_PAUSE_MS / 2);
    await workStep(h, {}, Date.now, tasks);
    assert.deepEqual(stepped, ["x"], "held back for the pause after its run");
    wanted = false;
  }));
});
