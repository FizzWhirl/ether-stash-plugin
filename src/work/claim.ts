// The claim between Background work and the Run now job (background-work spec, "Run now"). Each
// job writes only its own keys, so neither loses the other's writes:
//
// - `work/state` (`job.ts`): Background work's, written at the end of each of its calls.
// - `work/run-now-state` (`RUN_NOW_STATE_KEY`): the Run now job's: its queue of pressed tasks, in
//   press order, and what it did to each task (its last step, its last run's end).
// - `work/stepping` (`STEPPING_KEY`): Background work's mark while a step is under way.
//
// The claim is the Run now job's queue while the job is alive. Background work skips every task in
// it, and before a step writes its mark, then reads the queue again; the Run now job writes its
// queue, then reads the mark, and waits while Background work is mid-step on its task; its claim
// lasts through its own step as long as the mark would. Each writes before it reads the other's, so
// at most one of them steps the task. A Run now job Ether dropped (a restart, an install) stops
// being alive `RUN_NOW_GRACE_MS` after its next call was due, or its step's time ran out: its claim
// is released, and Background work takes the presses it left, as the Owner's.

import type { Host } from "../host.ts";
import { readJSON } from "../storage.ts";
import type { Level } from "./chooser.ts";

export const RUN_NOW_STATE_KEY = "work/run-now-state";
export const STEPPING_KEY = "work/stepping";
/** A Run now job whose next call is this late is gone: its claim is released. Also how long a press is the Run now job's alone. */
export const RUN_NOW_GRACE_MS = 2 * 60_000;
/** Background work's mark older than this is a step Ether dropped, not one under way. */
export const STEP_STALE_MS = 10 * 60_000;

/** A pressed task in the Run now job's queue. */
export interface Queued {
  id: string;
  /** The press. */
  at: number;
  /** When the job took it in hand: a level-3 want's run lasts one slice from then. */
  since?: number;
  level?: Level;
  /** It is not stepped before this (its step's own wait). */
  notBefore?: number;
}

/** What the Run now job did to a task. */
export interface RunNowTaskRecord {
  /** When the Run now job last stepped it. */
  steppedAt: number;
  /** When its step last answered done there. */
  lastRanAt?: number;
  /** That step failed. */
  failed?: true;
  /** Its last step there has not answered done: its run goes on, there or in Background work. */
  underWay?: true;
}

export interface RunNowState {
  v: 1;
  queue: Queued[];
  /** The job is alive until then: its next call is due before. Absent once its run ended. */
  aliveUntil?: number;
  tasks: Record<string, RunNowTaskRecord>;
  /** Each task's last press the Run now job is done with (run, given its slice, or dropped). */
  handled: Record<string, number>;
}

export async function readRunNowState(host: Host): Promise<RunNowState> {
  const s = await readJSON<RunNowState>(host.kv, RUN_NOW_STATE_KEY, (r) => r?.v === 1 && Array.isArray(r.queue) && typeof r.tasks === "object" && typeof r.handled === "object");
  return s ?? { v: 1, queue: [], tasks: {}, handled: {} };
}

export const writeRunNowState = (host: Host, s: RunNowState) => host.kv.put(RUN_NOW_STATE_KEY, JSON.stringify(s));

/** The Run now job's claim, written: alive until `RUN_NOW_GRACE_MS` after its next call is due (or its step under way may end). */
export async function holdClaim(host: Host, s: RunNowState, nextCallBy: number): Promise<void> {
  s.aliveUntil = nextCallBy + RUN_NOW_GRACE_MS;
  await writeRunNowState(host, s);
}

/** The Run now job is alive: a run with tasks left, its next call not overdue. */
export const runNowAlive = (s: RunNowState, now: number): boolean => s.queue.length > 0 && (s.aliveUntil ?? -Infinity) > now;

/** The tasks the Run now job holds: its queue, while it is alive. */
export const claimedBy = (s: RunNowState, now: number): Set<string> => new Set(runNowAlive(s, now) ? s.queue.map((q) => q.id) : []);

/** Background work's step under way: its task, when it began. */
export interface Stepping {
  task: string;
  at: number;
}

/** Background work's mark, before its step of `task`. */
export const markStepping = (host: Host, task: string, now: number) => host.kv.put(STEPPING_KEY, JSON.stringify({ task, at: now } satisfies Stepping));

/** Background work's step has ended. */
export const clearStepping = (host: Host) => host.kv.delete(STEPPING_KEY);

export async function readStepping(host: Host, now: number): Promise<string | undefined> {
  const s = await readJSON<Stepping>(host.kv, STEPPING_KEY, (r) => typeof r?.task === "string" && typeof r.at === "number");
  return s && now - s.at < STEP_STALE_MS ? s.task : undefined;
}
