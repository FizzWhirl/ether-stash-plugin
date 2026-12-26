// A task: one kind of background work the Background work job steps (background-work spec,
// "A task"). Its want says whether it has work, its step does one call's worth. Its state is in
// its own KV keys, so a run dropped mid-task loses nothing; the job keeps only when it is wanted,
// when it ran, and its per-run tally.

import type { CatalogueSourceName } from "../catalogue/source.ts";
import type { Host } from "../host.ts";
import type { Level } from "./chooser.ts";

export interface TaskStep {
  done: boolean;
  /** The task's own progress; on done, its closing sentence for the Owner. */
  progress: string;
  /** How long until a call can usefully step it again. */
  continueInMs?: number;
  /**
   * ThePornDB's pace put its next request off: it waits for its turn (`theporndb/refusals.ts`).
   * `hadTurn`: a request before that one was answered.
   */
  refused?: { hadTurn: boolean };
  /** Its per-run tally, handed back to its next step until it answers done. */
  carry?: unknown;
  /** Done because the step failed: it is not tried again for a while. */
  failed?: boolean;
}

export interface Task {
  /** Stable: the job's state and the Run now action name the task by it. */
  id: string;
  /** As the Owner reads it: the progress line, the Status page, its closing log line. */
  name: string;
  /** What it does, in one short line beside its name on the Status page. */
  does: string;
  /** How often it is meant to run. */
  periodMs: number;
  /**
   * The Catalogue sources whose keys it needs: with one not saved it has nothing to do, and the
   * Status page leaves it out until it has run once (`work/status.ts`).
   */
  sources?: readonly CatalogueSourceName[];
  /** The Catalogue source whose own sync does this work: with its key saved the Status page leaves the task out until it has run once. */
  unlessSaved?: CatalogueSourceName;
  /** How often the Owner set it to run, read with its want, in place of `periodMs` (the folder scan's interval). */
  ownerPeriodMs?(host: Host): Promise<number>;
  /**
   * When it next falls due (ms), read with its want while it is not wanted; null when it does not
   * know. A run with nothing to step waits for it, when it is within 15 minutes, instead of ending.
   */
  nextDueAt?(host: Host, now: number): Promise<number | null>;
  /** Its level when it has work to do now, else null. May queue work, so read at most once a minute. */
  wanted(host: Host, now: number): Promise<Level | null>;
  /** One call's work. `carried` is what its last step answered as `carry` this run, if anything. */
  step(host: Host, now: number, carried: unknown): Promise<TaskStep>;
  /** Run now: make `wanted` true at once through the task's own state; false when it has nothing to do. */
  runNow(host: Host, now: number): Promise<boolean>;
}

/** A task's `wanted` from a yes-or-no want: `level` when it says yes. */
export const wantedAs =
  (level: Level, want: (host: Host, now: number) => Promise<boolean>) =>
  async (host: Host, now: number): Promise<Level | null> =>
    (await want(host, now)) ? level : null;

/** A long queue's want is read this often (Favourites searches, Prepared ahead, Favourites' Packs, Learned words). */
export const QUEUE_PERIOD_MS = 15 * 60_000;

/**
 * A step that answers in a job's words (the catalogue's, the Favourites searches', the Packs',
 * Learned words'): its run's tally in `continuation`, `failed` when it ended on a failure.
 */
export interface JobShapedStep {
  done?: boolean;
  progress?: string;
  continueInMs?: number;
  refused?: TaskStep["refused"];
  continuation?: unknown;
  failed?: unknown;
}

/** A job-shaped step as a task's: its `continuation` carried while the run goes on. */
export function fromJobStep(step: JobShapedStep): TaskStep {
  const done = step.done === true;
  return {
    done,
    progress: step.progress ?? "",
    ...(step.failed !== undefined && step.failed !== false ? { failed: true } : {}),
    ...(step.continueInMs !== undefined ? { continueInMs: step.continueInMs } : {}),
    ...(step.refused ? { refused: step.refused } : {}),
    ...(!done && step.continuation !== undefined ? { carry: step.continuation } : {}),
  };
}

/** A step that threw: its run ends as failed, saying why, "<what> stopped: <why>". */
export const stopped =
  (what: string) =>
  (caught: unknown): TaskStep => ({ done: true, failed: true, progress: `${what} stopped: ${caught instanceof Error ? caught.message : String(caught)}` });
