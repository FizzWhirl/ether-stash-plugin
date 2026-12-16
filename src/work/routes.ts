// What a task's own module needs of Background work without importing the job, which imports every
// task: its routes (a button that asks for its task answers the Run now job) and Run now's press.

import type { Host } from "../host.ts";
import { readJSON } from "../storage.ts";

export const WORK_SCHEDULE = "/ether/schedule/work";
export const WORK_JOB = "/ether/job/work";
/**
 * The job every button that starts work answers (`run-now.ts`): it steps only the pressed tasks.
 * Ether v0.3.30 runs a job an action starts, or promotes, without yielding to playback
 * (`startJob(…, interactive=true)` in `handleAction`, `internal/plugins/http.go`), so no action
 * answers `WORK_JOB`, which stays the schedule's and yields.
 */
export const RUN_NOW_JOB = "/ether/job/run-now";

/** A task's last Run now press, `{at}`: written only by Run now, read by the job. */
export const runNowKey = (id: string) => `work/run-now/${id}`;

/**
 * Run now's press, for the job: at its next call the task goes ahead of everything, a pause after
 * its last run lifted. The caller has made the task wanted through its own state first.
 */
export const pressRunNow = (host: Host, id: string, now: number) => host.kv.put(runNowKey(id), JSON.stringify({ at: now }));

/** A task's last Run now press, if any. */
export const readPress = async (host: Host, id: string): Promise<number | undefined> => (await readJSON<{ at: number }>(host.kv, runNowKey(id), (r) => typeof r?.at === "number"))?.at;
