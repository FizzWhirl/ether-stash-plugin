// Background work in tests: a run with nothing to step waits for the next task to fall due
// (`work/chooser.ts`, rule 5) rather than ending, so a test that runs the job "until it is done"
// stops where the run has nothing to step for a while: no task wanted, or each wanted one held
// back past `WAIT_LIMIT_MS` (a failed step's pause).

import type { Host } from "../host.ts";
import { WAIT_LIMIT_MS } from "../work/chooser.ts";
import { readWorkState } from "../work/job.ts";

/** Nothing to step within `WAIT_LIMIT_MS`: the job's run only waits for a task to fall due. */
export async function workIdle(host: Host, now = Date.now()): Promise<boolean> {
  return Object.values((await readWorkState(host)).tasks).every((r) => r.level === undefined || (r.notBefore ?? -Infinity) > now + WAIT_LIMIT_MS);
}
