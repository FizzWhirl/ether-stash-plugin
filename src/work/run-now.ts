// The Run now job (background-work spec, "Run now"; grilling notes item 4). Ether v0.3.30 runs a
// job an action starts as interactive: `handleAction` calls `startJob(…, interactive=true)`
// (`internal/plugins/http.go`), whose calls skip `WaitBackground` and are foreground
// (`action_jobs.go`, `busy()`), and answering the job of a route already running promotes that run.
// So every button that starts work answers this job, not Background work's: Background work is
// started by its schedule alone and always yields to playback.
//
// - **It steps only the pressed tasks**, in press order, each to the end of its run, and ends when
//   none is left. A press while it runs joins its queue (it is taken at the job's next call).
// - **A long queue** (a level-3 want: a catalogue rewrite, the Favourites searches) gets one slice
//   (`SLICE_MS`) from when the job takes it, its pauses included, then is left to Background work at
//   its level: else a press would run hours of work through playback.
// - **The claim** with Background work, and what each job writes: `claim.ts`.
// - **A task's closing line** is its step's, written when its step answers done, by whichever job
//   stepped it: one job steps a task at a time, and Background work takes in the Run now job's steps
//   (`absorbRunNow`) before it steps the task again. A run's tally is each job's own, so a run that
//   passes between them counts in its closing line only what was done since it last passed.

import type { Host } from "../host.ts";
import { QUEUE, SLICE_MS, UPKEEP } from "./chooser.ts";
import { holdClaim, readRunNowState, readStepping, STEP_STALE_MS, writeRunNowState, type Queued, type RunNowState } from "./claim.ts";
import { absorbRunNow, carriedOf, progressLine, readWorkState, wantOf, type Carried, type WorkState, type WorkStep } from "./job.ts";
import { readPress } from "./routes.ts";
import type { Task } from "./task.ts";
import { TASKS } from "./tasks.ts";

/** How long the job waits for Background work's step on its task to end before it looks again. */
export const CLAIM_WAIT_MS = 5_000;

/** The presses not yet taken by either job, joined to the queue in press order. */
async function queuePresses(host: Host, rn: RunNowState, background: WorkState, tasks: readonly Task[]): Promise<void> {
  for (const task of tasks) {
    const at = await readPress(host, task.id);
    const queued = rn.queue.find((q) => q.id === task.id);
    if (at === undefined || at <= Math.max(rn.handled[task.id] ?? -Infinity, queued?.at ?? -Infinity, background.tasks[task.id]?.pressedAt ?? -Infinity)) continue;
    // Pressed again while queued: the one press.
    if (queued) queued.at = at;
    else rn.queue.push({ id: task.id, at });
  }
  rn.queue.sort((a, b) => a.at - b.at);
}

/** Done with the head's press: run, given its slice, or dropped. */
function dropHead(rn: RunNowState): void {
  const head = rn.queue.shift();
  if (head) rn.handled[head.id] = head.at;
}

/**
 * The queue's first task, taken in hand: its want read once, when it reaches the head. A task with
 * no want is dropped, unless its run is under way in either job (`facts`: Background work's record
 * with this job's steps taken in), since its want can go before its last step.
 */
async function headOf(host: Host, rn: RunNowState, facts: WorkState, tasks: readonly Task[], now: number): Promise<{ q: Queued; task: Task } | undefined> {
  for (;;) {
    const q = rn.queue[0];
    if (!q) return undefined;
    const task = tasks.find((t) => t.id === q.id);
    if (task && q.since !== undefined) return { q, task };
    const rec = facts.tasks[q.id];
    const level = task ? ((await wantOf(host, task, now)) ?? (rec?.underWay ? (rec.level ?? UPKEEP) : null)) : null;
    if (!task || level === null) {
      dropHead(rn);
      continue;
    }
    q.since = now;
    q.level = level;
    return { q, task };
  }
}

const nameIn = (tasks: readonly Task[], id: string) => tasks.find((t) => t.id === id)?.name ?? id;

/** The run's end: the claim given up. */
async function endRun(host: Host, rn: RunNowState, progress: string): Promise<WorkStep> {
  delete rn.aliveUntil;
  await writeRunNowState(host, rn);
  return { done: true, progress };
}

/** One call of the Run now job. `clock` is read again after the step, which takes time. */
export async function runNowStep(host: Host, body: unknown, clock: () => number = Date.now, tasks: readonly Task[] = TASKS): Promise<WorkStep> {
  const now = clock();
  const carried = carriedOf(body);
  const run: Carried = carried ?? { tallies: {} };
  const [rn, background] = await Promise.all([readRunNowState(host), readWorkState(host)]);
  // A new run takes up what a dropped one left, less what Background work has taken since, afresh.
  if (carried === null) rn.queue = rn.queue.filter((q) => q.at > (background.tasks[q.id]?.pressedAt ?? -Infinity)).map(({ id, at }) => ({ id, at }));
  await queuePresses(host, rn, background, tasks);
  const facts: WorkState = JSON.parse(JSON.stringify(background));
  absorbRunNow(facts, rn);
  const head = await headOf(host, rn, facts, tasks, now);
  if (!head) return endRun(host, rn, run.last ?? "Nothing to do now.");
  const { q, task } = head;
  const nextName = () => {
    const other = rn.queue.find((x) => x.id !== task.id);
    return other ? nameIn(tasks, other.id) : undefined;
  };
  const waitMs = Math.max(0, (q.notBefore ?? now) - now);
  if (waitMs > 0) {
    await holdClaim(host, rn, now + waitMs);
    return { done: false, progress: progressLine(task.name, "waiting", nextName()), continueInMs: waitMs, continuation: run };
  }
  // The claim, held for as long as Background work's mark would be, before its mark is read.
  await holdClaim(host, rn, now + STEP_STALE_MS);
  if ((await readStepping(host, now)) === task.id) {
    await holdClaim(host, rn, now + CLAIM_WAIT_MS);
    return { done: false, progress: progressLine(task.name, "waiting for Background work's step", nextName()), continueInMs: CLAIM_WAIT_MS, continuation: run };
  }

  const step = await task.step(host, now, run.tallies[task.id]);
  const later = clock();
  const rec = (rn.tasks[task.id] = { ...rn.tasks[task.id], steppedAt: later });
  const line = progressLine(task.name, step.progress);
  if (step.done) {
    rec.lastRanAt = later;
    if (step.failed) rec.failed = true;
    else delete rec.failed;
    delete rec.underWay;
    delete run.tallies[task.id];
    run.last = line;
    dropHead(rn);
  } else {
    rec.underWay = true;
    q.notBefore = later + Math.max(0, step.continueInMs ?? 0);
    if (step.carry !== undefined) run.tallies[task.id] = step.carry;
    else delete run.tallies[task.id];
    // A long queue's slice is spent: Background work carries it on at its level.
    if (q.level === QUEUE && later - q.since! >= SLICE_MS) {
      delete run.tallies[task.id];
      dropHead(rn);
    }
  }
  // A press landing as the run ends is still taken.
  if (rn.queue.length === 0) await queuePresses(host, rn, background, tasks);
  const next = rn.queue[0];
  if (!next) return endRun(host, rn, run.last ?? line);
  const continueInMs = next.id === task.id ? Math.max(0, (next.notBefore ?? later) - later) : 0;
  await holdClaim(host, rn, later + continueInMs);
  return { done: false, progress: progressLine(task.name, step.progress, next.id === task.id ? nextName() : nameIn(tasks, next.id)), continueInMs, continuation: run };
}
