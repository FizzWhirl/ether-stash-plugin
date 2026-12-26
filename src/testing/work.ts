// Background work in tests: a run with nothing to step waits for the next task to fall due
// (`work/chooser.ts`, rule 5) rather than ending, so a test that runs the job "until it is done"
// stops where the run has nothing to step for a while: no task wanted, or each wanted one held
// back past `WAIT_LIMIT_MS` (a failed step's pause).

import { INDEX_STATE_KEY, type IndexState } from "../catalogue/index-state.ts";
import type { Host } from "../host.ts";
import { THEPORNDB_INDEX_KEY, type ThePornDBIndex } from "../theporndb/index-state.ts";
import { WAIT_LIMIT_MS } from "../work/chooser.ts";
import { readWorkState } from "../work/job.ts";

/** Nothing to step within `WAIT_LIMIT_MS`: the job's run only waits for a task to fall due. */
export async function workIdle(host: Host, now = Date.now()): Promise<boolean> {
  return Object.values((await readWorkState(host)).tasks).every((r) => r.level === undefined || (r.notBefore ?? -Infinity) > now + WAIT_LIMIT_MS);
}

/** The Scene index filled and tidied, for a test of the other tasks: its own (`catalogue/index-task.ts`) has nothing to do for an hour from `now`, and ThePornDB's (`theporndb/index-task.ts`) none at all. */
export async function indexFilled(host: Host, now = Date.now()): Promise<void> {
  const since = new Date(now).toISOString();
  const state: IndexState = { v: 1, held: "in", stashdb: { since, cursor: null, tail: [], walked: 0, total: 0, caughtUp: true }, upkept: { at: now, rows: 0 } };
  await host.kv.put(INDEX_STATE_KEY, JSON.stringify(state));
  await thePornDBIndexFilled(host);
}

/** ThePornDB's part of the Scene index walked, its changes due in ten years: the other tasks have ThePornDB's turns to themselves. */
export async function thePornDBIndexFilled(host: Pick<Host, "kv">): Promise<void> {
  const state: ThePornDBIndex = { v: 1, walked: true, read: 0, platforms: {}, changedFrom: Date.now() + 10 * 365 * 86_400_000 };
  await host.kv.put(THEPORNDB_INDEX_KEY, JSON.stringify(state));
}
