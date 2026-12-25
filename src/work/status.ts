// Background work as the Owner sees it on the Status page (background-work spec, "The Status page"
// and "Run now"): each task's last run and, while it is wanted, for how long; its Run now button
// (`run-task`); and a task wanted for more than twice its period without a step, a Needs attention
// reason (`status/attention.ts`). Every task in the registry (`tasks.ts`) that can run on the
// install is listed, so a task moved in is on the page without a change here; one needing a source
// with no key is left out until it has run (`Task.sources`).

import { FIRST } from "./chooser.ts";
import type { Toast } from "../actions.ts";
import type { CatalogueSourceName } from "../catalogue/source.ts";
import type { Host } from "../host.ts";
import { span } from "../numbers.ts";
import { relative, row, type Row } from "../status/view.ts";
import { readRunNowState, runNowAlive } from "./claim.ts";
import { periodOf, readWorkFacts, runTaskNow, type TaskRecord, type WorkState } from "./job.ts";
import { pressRunNow, RUN_NOW_JOB } from "./routes.ts";
import type { Task } from "./task.ts";
import { TASKS } from "./tasks.ts";

/** The Status page's Run now (`/ether/action/run-task`, `{params: {task: <id>}}`). */
export const RUN_TASK_ACTION = "run-task";

/** A task wanted this many of its periods without a step is overdue. */
export const OVERDUE_AFTER_PERIODS = 2;

export interface Overdue {
  id: string;
  name: string;
  /** How long it has waited, as "2 hours". */
  waited: string;
}

/** Since when it has been wanted; undefined when it is not. */
const wantedSince = (rec: TaskRecord) => (isWanted(rec) ? rec.wantedSince : undefined);

/** The task was wanted when the job last read its want. */
export const isWanted = (rec: TaskRecord | undefined): boolean => rec?.level !== undefined;

/**
 * The tasks wanted more than `OVERDUE_AFTER_PERIODS` of their periods without a step, counted from
 * the later of its want and its last step, so a long queue that keeps stepping is not overdue; one
 * whose every step ThePornDB's pace refuses is, counted from the first refused.
 * None while a level-1 run is under way: a task waiting behind one waits by design (the first
 * Catalogue build keeps the job for hours, issue #76).
 */
export function overdueTasks(s: WorkState, now: number, tasks: readonly Task[] = TASKS): Overdue[] {
  if (tasks.some((t) => s.tasks[t.id]?.level === FIRST && s.tasks[t.id]?.underWay === true)) return [];
  return tasks.flatMap((t) => {
    const rec = s.tasks[t.id] ?? {};
    const since = wantedSince(rec);
    if (since === undefined) return [];
    const waited = now - Math.max(since, rec.refusedSince ?? rec.steppedAt ?? -Infinity);
    return waited > OVERDUE_AFTER_PERIODS * periodOf(t, rec) ? [{ id: t.id, name: t.name, waited: span(waited) }] : [];
  });
}

export interface WorkRow extends Row {
  /** `Task.does`. */
  does: string;
}

/**
 * One row per task that can run on this install, keyed by its id (the Run now button's `task`). A
 * task needing a source whose key is not `saved` is left out until it has run, so a StashDB-only
 * install lists no ThePornDB task, and a task that ran keeps its last run on the page. So is one a
 * saved source's own sync does the work of (`Task.unlessSaved`).
 */
export function workRows(s: WorkState, now: number, saved: Record<CatalogueSourceName, boolean>, tasks: readonly Task[] = TASKS): WorkRow[] {
  const late = new Set(overdueTasks(s, now, tasks).map((o) => o.id));
  const listed = tasks.filter((t) => s.tasks[t.id]?.lastRanAt !== undefined || ((t.sources ?? []).every((source) => saved[source]) && !(t.unlessSaved && saved[t.unlessSaved])));
  return listed.map((t) => {
    const rec = s.tasks[t.id] ?? {};
    const never = rec.underWay ? "First run not finished yet" : "Not run yet";
    const last = rec.lastRanAt === undefined ? never : `Last run ${relative(rec.lastRanAt, now)}`;
    const since = wantedSince(rec);
    const wanted = since === undefined ? "" : `; waiting ${span(now - since)}`;
    return { ...row(t.id, t.name, `${last}${wanted}`, late.has(t.id) ? "warning" : "default"), does: t.does };
  });
}

/** The task's run is under way, in either job: stepped, and its step has not answered done since. */
export const taskUnderWay = async (host: Host, id: string): Promise<boolean> => (await readWorkFacts(host)).tasks[id]?.underWay === true;

/** What a Run now answers: the job to start (or hand back), the toast, and the page's refresh. */
export interface RunNowAnswer {
  job?: string;
  toast: Toast;
  refresh?: true;
}

/**
 * Run now on a task, answering the Run now job (`run-now.ts`; Ether starts it, or hands back the
 * one running, which takes the press at its next call: `startResolverJob`,
 * `internal/plugins/action_jobs.go:479-481`, v0.3.29): "<task> runs next"; "<task> is already running"
 * while the Run now job has it in hand, or while its run is under way in Background work (pressed
 * without the task's own Run now, which would owe a second run: the Run now job carries this one
 * on, between two of Background work's steps); "<task> has nothing to do now", starting nothing, when it
 * has no work. The Status page's button, and the catalogue button once it has asked for the build.
 */
export async function runTaskAnswer(host: Host, task: Task, now = Date.now(), tasks: readonly Task[] = TASKS): Promise<RunNowAnswer> {
  const running = { job: RUN_NOW_JOB, toast: { text: `${task.name} is already running`, kind: "info" as const } };
  const next = { job: RUN_NOW_JOB, toast: { text: `${task.name} runs next`, kind: "info" as const }, refresh: true as const };
  const rn = await readRunNowState(host);
  const queued = runNowAlive(rn, now) ? rn.queue.find((q) => q.id === task.id) : undefined;
  if (queued) return queued.since === undefined ? next : running;
  if (await taskUnderWay(host, task.id)) {
    await pressRunNow(host, task.id, now);
    return running;
  }
  if (!(await runTaskNow(host, task.id, now, tasks))) return { toast: { text: `${task.name} has nothing to do now`, kind: "info" } };
  return next;
}

/** The Status page's Run now (`{params: {task: <id>}}`): `runTaskAnswer`; an unknown task is refused. */
export async function runTaskAction(host: Host, body: unknown, now = Date.now(), tasks: readonly Task[] = TASKS): Promise<RunNowAnswer> {
  const id = (body as { params?: { task?: unknown } } | null)?.params?.task;
  const task = tasks.find((t) => t.id === id);
  if (!task) return { toast: { text: `No background task is named ${JSON.stringify(String(id ?? ""))}.`, kind: "error" } };
  return runTaskAnswer(host, task, now, tasks);
}
