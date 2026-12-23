// Background work: the one pure function that picks the task the job steps next (spec,
// "Choosing the next step"), tested rule by rule, then by a property over random task sets.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { chooseNext, DUE_WAIT_MS, IDLE_CALL_MS, PROMOTE_AFTER_PERIODS, SLICE_MS, WAIT_LIMIT_MS, type Level, type TaskView } from "../src/work/chooser.ts";

const S = 1000;
const MIN = 60 * S;
const NOW = Date.parse("2026-12-06T12:00:00Z");

const task = (id: string, over: Partial<TaskView> = {}): TaskView => ({ id, level: 2, periodMs: 30 * MIN, wantedSince: NOW - MIN, ...over });

describe("choosing the next step", () => {
  it("1. steps only a ready task: wanted, and past its notBefore", () => {
    assert.deepEqual(chooseNext([task("a", { level: null }), task("b", { notBefore: NOW + 10 * S }), task("c")], undefined, NOW), { step: "c" });
    assert.deepEqual(chooseNext([task("b", { notBefore: NOW })], undefined, NOW), { step: "b" }, "at its notBefore it is ready");
  });

  it("2. steps the lowest level first; a level-3 task wanted more than two periods counts as level 2", () => {
    assert.deepEqual(chooseNext([task("queue", { level: 3, wantedSince: NOW - 5 * 60 * MIN }), task("upkeep", { level: 2 }), task("sync", { level: 1 })], undefined, NOW), { step: "sync" });
    const queue = (waited: number) => task("queue", { level: 3, periodMs: 15 * MIN, wantedSince: NOW - waited });
    const upkeep = task("upkeep", { level: 2, periodMs: 60 * MIN, wantedSince: NOW - 59 * MIN });
    assert.deepEqual(chooseNext([upkeep, queue(PROMOTE_AFTER_PERIODS * 15 * MIN)], undefined, NOW), { step: "upkeep" }, "two periods: still level 3");
    assert.deepEqual(chooseNext([upkeep, queue(PROMOTE_AFTER_PERIODS * 15 * MIN + S)], undefined, NOW), { step: "queue" }, "past two periods: level 2, and more overdue");
  });

  it("3. within a level steps the most overdue: time wanted over its period", () => {
    const feed = task("feed", { periodMs: 30 * MIN, wantedSince: NOW - 20 * MIN });
    const harvest = task("harvest", { periodMs: 60 * MIN, wantedSince: NOW - 30 * MIN });
    assert.deepEqual(chooseNext([harvest, feed], undefined, NOW), { step: "feed" }, "2/3 of its period beats 1/2");
  });

  it("3. within a level steps a task a source's pace refused first, the one refused longest ago before the others", () => {
    const overdue = task("overdue", { wantedSince: NOW - 20 * MIN });
    const lately = task("lately", { wantedSince: NOW - 10 * MIN, refusedSince: NOW - 3 * S });
    const longest = task("longest", { refusedSince: NOW - 6 * S });
    assert.deepEqual(chooseNext([overdue, lately, longest], undefined, NOW), { step: "longest" });
    assert.deepEqual(chooseNext([overdue, lately], undefined, NOW), { step: "lately" });
    assert.deepEqual(chooseNext([longest, task("sync", { level: 1 })], undefined, NOW), { step: "sync" }, "a lower level still first");
    const starved = task("starved", { level: 3, refusedSince: NOW - SLICE_MS - S });
    assert.deepEqual(chooseNext([starved, task("sync", { level: 1 })], undefined, NOW), { step: "starved" }, "but not past two minutes' wait");
    assert.deepEqual(chooseNext([starved, task("owners", { level: 3, ownerRun: true })], undefined, NOW), { step: "owners" }, "the Owner's before it");
    assert.deepEqual(chooseNext([longest, task("held")], { task: "held", since: NOW - S }, NOW), { step: "held" }, "and the task in hand keeps its slice");
  });

  it("4. keeps the task in hand for its slice, then puts it behind the others at its level", () => {
    const inHand = task("harvest", { wantedSince: NOW - 2 * MIN });
    const other = task("feed", { wantedSince: NOW - 20 * MIN });
    const sync = task("sync", { level: 1 });
    assert.deepEqual(chooseNext([other, inHand, sync], { task: "harvest", since: NOW - SLICE_MS + S }, NOW), { step: "harvest" }, "within its slice, even with a level-1 task ready");
    assert.deepEqual(chooseNext([other, inHand], { task: "harvest", since: NOW - SLICE_MS }, NOW), { step: "feed", yielded: "harvest" }, "slice spent: behind the other at its level");
    assert.deepEqual(chooseNext([inHand, task("feed", { wantedSince: NOW })], { task: "harvest", since: NOW - SLICE_MS }, NOW), { step: "feed", yielded: "harvest" }, "behind the others, however little overdue they are");
    assert.deepEqual(chooseNext([inHand, task("words", { level: 3, wantedSince: NOW - 40 * MIN })], { task: "harvest", since: NOW - 10 * SLICE_MS }, NOW), { step: "harvest" }, "keeps it while only a lower level waits");
    assert.deepEqual(chooseNext([inHand, sync], { task: "harvest", since: NOW - SLICE_MS }, NOW), { step: "sync", yielded: "harvest" }, "slice spent, a higher level waits");
  });

  it("4. a task whose slice is spent starts its wait again, so two promoted queues stepping without a pause do not starve upkeep", () => {
    // Two queues wanted for hours (promoted to level 2, far more overdue than any upkeep task),
    // each step answering `continueInMs: 0`; the feed falls due as they run.
    const views = new Map<string, TaskView>([
      ["words", task("words", { level: 3, periodMs: 15 * MIN, wantedSince: NOW - 5 * 60 * MIN })],
      ["packs", task("packs", { level: 3, periodMs: 15 * MIN, wantedSince: NOW - 4 * 60 * MIN })],
      ["feed", task("feed", { level: 2, periodMs: 30 * MIN, wantedSince: NOW })],
    ]);
    let now = NOW;
    let inHand: { task: string; since: number } | undefined;
    for (; now < NOW + 30 * MIN; now += S) {
      const choice = chooseNext([...views.values()], inHand, now);
      assert.ok("step" in choice);
      if (choice.yielded) views.set(choice.yielded, { ...views.get(choice.yielded)!, wantedSince: now });
      if (choice.step === "feed") break;
      if (inHand?.task !== choice.step) inHand = { task: choice.step, since: now };
    }
    assert.ok(now - NOW <= 2 * SLICE_MS, `the feed stepped after ${(now - NOW) / MIN} min, within two slices`);
  });

  it("4. a task the Owner ran goes ahead of everything, the slice of the task in hand too", () => {
    const owners = task("recheck", { level: 3, ownerRun: true, wantedSince: NOW });
    assert.deepEqual(chooseNext([task("sync", { level: 1 }), task("harvest"), owners], { task: "harvest", since: NOW }, NOW), { step: "recheck" });
    assert.deepEqual(chooseNext([task("harvest"), { ...owners, notBefore: NOW + S }], { task: "harvest", since: NOW }, NOW), { step: "harvest" }, "not before it is ready");
  });

  it("5. with nothing ready, waits for the earliest notBefore within 5 minutes, in calls at most 30 s apart, else ends the run", () => {
    assert.deepEqual(chooseNext([task("a", { notBefore: NOW + 10 * S }), task("b", { notBefore: NOW + 20 * S })], undefined, NOW), { waitMs: 10 * S });
    assert.deepEqual(chooseNext([task("a", { notBefore: NOW + 3 * MIN })], undefined, NOW), { waitMs: IDLE_CALL_MS });
    assert.deepEqual(chooseNext([task("a", { notBefore: NOW + WAIT_LIMIT_MS })], undefined, NOW), { waitMs: IDLE_CALL_MS }, "5 minutes is within");
    assert.deepEqual(chooseNext([task("a", { notBefore: NOW + WAIT_LIMIT_MS + 1 })], undefined, NOW), { end: true });
    assert.deepEqual(chooseNext([task("a", { level: null })], undefined, NOW), { end: true }, "nothing wanted");
    assert.deepEqual(chooseNext([], undefined, NOW), { end: true });
  });

  it("5. with nothing ready, waits for a task falling due within 15 minutes, in calls at most 30 s apart, instead of ending the run", () => {
    const feed = (dueIn: number) => task("feed", { level: null, dueAt: NOW + dueIn });
    assert.deepEqual(chooseNext([feed(10 * MIN)], undefined, NOW), { waitMs: IDLE_CALL_MS });
    assert.deepEqual(chooseNext([feed(10 * S)], undefined, NOW), { waitMs: 10 * S });
    assert.deepEqual(chooseNext([feed(DUE_WAIT_MS)], undefined, NOW), { waitMs: IDLE_CALL_MS }, "15 minutes is within");
    assert.deepEqual(chooseNext([feed(DUE_WAIT_MS + 1)], undefined, NOW), { end: true });
    assert.deepEqual(chooseNext([feed(-MIN)], undefined, NOW), { end: true }, "a due time passed and still not wanted: nothing to wait for");
  });
});

describe("no task starves", () => {
  /** A seeded generator, so a failing set can be run again. */
  function random(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;

  interface SimTask {
    id: string;
    level: Level;
    periodMs: number;
    /** Each step's call time, and the wait it answers after. */
    steps: { callMs: number; waitMs: number }[];
    wantedFrom: number;
    at: number;
    notBefore?: number;
    readySince?: number;
  }

  it("no ready task waits longer than its period plus the promotion bound", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = random(seed);
      const tasks: SimTask[] = Array.from({ length: 2 + Math.floor(r() * 6) }, (_, i) => ({
        id: `t${i}`,
        level: pick(r, [1, 2, 2, 3, 3, 3] as const),
        periodMs: pick(r, [15, 30, 50, 60]) * MIN,
        // Up to 10 minutes of calls a run, waits up to 2 minutes between them.
        steps: Array.from({ length: 1 + Math.floor(r() * 20) }, () => ({ callMs: (1 + Math.floor(r() * 30)) * S, waitMs: Math.floor(r() * 120) * S })),
        wantedFrom: NOW + Math.floor(r() * 60) * MIN,
        at: 0,
      }));
      // Only sets the one job can keep up with: their calls fill at most 80 % of its time.
      const load = tasks.reduce((sum, t) => sum + t.steps.reduce((a, s) => a + s.callMs, 0) / t.periodMs, 0);
      if (load > 0.8) continue;
      let now = NOW;
      let inHand: { task: string; since: number } | undefined;
      const end = NOW + 24 * 60 * MIN;
      while (now < end) {
        const wanted = (t: SimTask) => now >= t.wantedFrom;
        for (const t of tasks) if (wanted(t) && now >= (t.notBefore ?? 0)) t.readySince ??= now;
        const views: TaskView[] = tasks.map((t) => ({ id: t.id, level: wanted(t) ? t.level : null, periodMs: t.periodMs, wantedSince: t.wantedFrom, ...(t.notBefore !== undefined ? { notBefore: t.notBefore } : {}) }));
        const choice = chooseNext(views, inHand, now);
        if ("step" in choice) {
          // The task passed over waits again from now (rule 4), as the job restarts its `wantedSince`.
          if (choice.yielded) tasks.find((x) => x.id === choice.yielded)!.wantedFrom = now;
          const t = tasks.find((x) => x.id === choice.step)!;
          const waited = now - t.readySince!;
          const bound = t.periodMs + PROMOTE_AFTER_PERIODS * t.periodMs;
          assert.ok(waited <= bound, `seed ${seed}: ${t.id} (level ${t.level}) ready ${waited / MIN} min, bound ${bound / MIN}`);
          if (inHand?.task !== t.id) inHand = { task: t.id, since: now };
          const step = t.steps[t.at]!;
          now += step.callMs;
          delete t.readySince;
          t.at++;
          if (t.at === t.steps.length) {
            // Done: wanted again a period after.
            t.at = 0;
            delete t.notBefore;
            t.wantedFrom = now + t.periodMs;
            inHand = undefined;
          } else t.notBefore = now + step.waitMs;
        } else if ("waitMs" in choice) now += choice.waitMs;
        else {
          // The run ends; the schedule starts it again at its next 15-minute tick. A wait for the
          // schedule's call is the schedule's, not the chooser's, so it is not counted.
          inHand = undefined;
          now = NOW + Math.ceil((now - NOW + 1) / (15 * MIN)) * 15 * MIN;
          for (const t of tasks) if (t.readySince !== undefined) t.readySince = Math.max(t.readySince, now);
        }
      }
    }
  });
});
