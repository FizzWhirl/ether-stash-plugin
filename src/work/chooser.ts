// Which task the Background work job steps next (background-work spec, "Choosing the next step";
// docs/research/job-scheduling.md, option E). A pure function of the tasks' wants and the time, so
// every rule is tested directly and the job only reads and writes what it is given.
//
// The rules, in order:
// 1. Ready: wanted, and past its `notBefore` (the wait its last step answered).
// 2. Lowest level first; a level-3 task wanted for more than `PROMOTE_AFTER_PERIODS` of its periods
//    counts as level 2, so a long queue is never starved by upkeep. A task that has waited longer than
//    `SLICE_MS` for its turn of a source's pace (`refusedSince`) counts as level 1, so two level-1
//    tasks taking every turn between them do not starve the rest.
// 3. Within a level, a task a source's pace refused (`refusedSince`) first, the one refused longest
//    ago before the others, so the tasks that ask one source take turns of its pace; then the most
//    overdue: time since `wantedSince` over its period.
// 4. The task in hand keeps the job until its slice (`SLICE_MS` since it was picked) is spent while
//    another ready task waits at its level or above; then it goes behind the others at its level,
//    and its wait starts again (`yielded`: the job restarts its `wantedSince`), so a promoted queue
//    whose steps never pause is back at level 3 and does not outrank a just-due upkeep task with
//    an overdue ratio built up over hours. A task the Owner ran (Run now) goes ahead of
//    everything, the slice in hand too.
// 5. Nothing ready: wait for the earliest `notBefore` when it is within `WAIT_LIMIT_MS`, or for the
//    earliest `dueAt` of a task not wanted yet when it is within `DUE_WAIT_MS`, in calls at most
//    `IDLE_CALL_MS` apart (so a Run now pressed meanwhile is taken within 30 s); otherwise end the
//    run, and the schedule starts it again. Waiting for a due time keeps an upkeep task from waiting
//    for the schedule's next tick, up to 15 minutes past its period, once the queues are empty.

/** 1: the catalogue sync and Scenes a Viewer opened; 2: regular upkeep; 3: the long queues. */
export type Level = 1 | 2 | 3;
export const FIRST: Level = 1;
export const UPKEEP: Level = 2;
export const QUEUE: Level = 3;

/** A task as the chooser sees it. */
export interface TaskView {
  id: string;
  /** Its level while wanted; null when it has nothing to do. */
  level: Level | null;
  /** How often it is meant to run. */
  periodMs: number;
  /** Since when it has been wanted (ms). */
  wantedSince?: number;
  /** It is not stepped before this (ms). */
  notBefore?: number;
  /** Since when it has waited for its turn of a source's pace (ms). */
  refusedSince?: number;
  /** The Owner asked for it (Run now) and its step has not answered done since. */
  ownerRun?: boolean;
  /** Not wanted: when it next falls due (ms), if it knows. */
  dueAt?: number;
}

/** The task that holds the job, and when it was picked: the last one stepped that its source's pace did not refuse. */
export interface InHand {
  task: string;
  since: number;
}

/**
 * Step this task, wait this long and choose again, or end the run. `yielded`: the task in hand
 * whose slice was spent, passed over for `step`; its wait starts again now (rule 4).
 */
export type Choice = { step: string; yielded?: string } | { waitMs: number } | { end: true };

/** How long the task in hand keeps the job while another waits. */
export const SLICE_MS = 2 * 60_000;
/** A level-3 task wanted longer than this many of its periods counts as level 2. */
export const PROMOTE_AFTER_PERIODS = 2;
/** The longest wait for a task's `notBefore` before the run ends instead. */
export const WAIT_LIMIT_MS = 5 * 60_000;
/** The longest wait for a task not wanted yet to fall due before the run ends instead: the schedule's tick. */
export const DUE_WAIT_MS = 15 * 60_000;
/** The longest wait between two calls of an idle run. */
export const IDLE_CALL_MS = 30_000;

const waited = (t: TaskView, now: number) => Math.max(0, now - (t.wantedSince ?? now));

/** Rule 2: its level now, after promotion. */
function levelOf(t: TaskView, now: number): number {
  if (t.level !== null && t.refusedSince !== undefined && now - t.refusedSince > SLICE_MS) return FIRST;
  const level = t.level ?? Infinity;
  return level === QUEUE && waited(t, now) > PROMOTE_AFTER_PERIODS * t.periodMs ? UPKEEP : level;
}

/** Rule 3: how overdue, in periods. */
const overdue = (t: TaskView, now: number) => waited(t, now) / t.periodMs;

/** Rule 3: refused by a source's pace before not, the longest ago first. */
const byRefusal = (a: TaskView, b: TaskView) =>
  Number(b.refusedSince !== undefined) - Number(a.refusedSince !== undefined) || (a.refusedSince ?? 0) - (b.refusedSince ?? 0);

const isReady = (t: TaskView, now: number) => t.level !== null && now >= (t.notBefore ?? -Infinity);

/** Rules 2-3, the Owner's first; `last` goes behind the others at its level (rule 4). */
const byTurn = (now: number, last?: string) => (a: TaskView, b: TaskView) =>
  Number(b.ownerRun === true) - Number(a.ownerRun === true) ||
  levelOf(a, now) - levelOf(b, now) ||
  Number(a.id === last) - Number(b.id === last) ||
  byRefusal(a, b) ||
  overdue(b, now) - overdue(a, now);

/** The ready tasks, the one to step first first. */
const ranked = (tasks: readonly TaskView[], now: number, last?: string): TaskView[] => tasks.filter((t) => isReady(t, now)).sort(byTurn(now, last));

export function chooseNext(tasks: readonly TaskView[], inHand: InHand | undefined, now: number): Choice {
  const ready = ranked(tasks, now);
  const held = inHand ? ready.find((t) => t.id === inHand.task) : undefined;
  if (held && inHand && !ready[0]?.ownerRun) {
    // Rule 4: kept within its slice, or while nothing at its level or above waits.
    const rivals = ready.some((t) => t !== held && levelOf(t, now) <= levelOf(held, now));
    if (now - inHand.since < SLICE_MS || !rivals) return { step: held.id };
    return { step: ranked(tasks, now, held.id)[0]!.id, yielded: held.id };
  }
  if (ready[0]) return { step: ready[0].id };
  const soonest = Math.min(...tasks.filter((t) => t.level !== null && t.notBefore !== undefined).map((t) => t.notBefore!));
  if (soonest - now <= WAIT_LIMIT_MS) return { waitMs: Math.min(soonest - now, IDLE_CALL_MS) };
  const due = Math.min(...tasks.filter((t) => t.level === null && t.dueAt !== undefined && t.dueAt > now).map((t) => t.dueAt!));
  if (due - now <= DUE_WAIT_MS) return { waitMs: Math.min(due - now, IDLE_CALL_MS) };
  return { end: true };
}

/**
 * The wanted tasks other than `current` in the order they come: the ready ones as `chooseNext`
 * ranks them, then the rest by when they are ready. For the progress line's "next".
 */
export function queueOrder(tasks: readonly TaskView[], now: number, current?: string): string[] {
  const others = tasks.filter((t) => t.id !== current && t.level !== null);
  const waiting = others.filter((t) => !isReady(t, now)).sort((a, b) => (a.notBefore ?? 0) - (b.notBefore ?? 0) || byTurn(now)(a, b));
  return [...ranked(others, now), ...waiting].map((t) => t.id);
}
