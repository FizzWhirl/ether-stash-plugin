// What a ThePornDB task's step answers when a source would not answer it: ThePornDB's pace or a
// cooldown (come back later), its token rejected (the step fails), or StashDB unable to say which
// Scenes it holds (`gap-fill.ts`). One wording for every task (history, on demand, sync, the
// widening, the Merge) and for the token's Test.

import { KEY_PLACE, THEPORNDB_KEY_PLACE } from "../catalogue/integration.ts";
import { StashDBError } from "../stashdb/client.ts";
import type { TaskStep } from "../work/task.ts";
import { ThePornDBError } from "./client.ts";

/** How long a step that needed StashDB waits before asking again. */
export const STASHDB_RETRY_MS = 5 * 60_000;

/** What a step ThePornDB's pace put off answers: when to come back, and that it was refused (`TaskStep.refused`). */
export type PaceWait = Required<Pick<TaskStep, "continueInMs" | "refused">>;

/**
 * ThePornDB's pace or cooldown, in words, and how long until it may be asked, with what a job's
 * step answers then (`wait`); null for any other error. A job comes back after exactly `retryInMs`, when the turn comes: the task that took the
 * last turn comes back a second after the next one while others are refused (`untilNextTurn`), so one
 * refused that waited any longer would come after it at every turn.
 */
export function thePornDBWaiting(caught: unknown): { words: string; retryInMs: number; wait: PaceWait } | null {
  if (!(caught instanceof ThePornDBError) || (caught.failure !== "paced" && caught.failure !== "cooling_down")) return null;
  const words = caught.failure === "cooling_down" ? "ThePornDB refused too many requests; waiting before asking again" : "waiting for ThePornDB, which allows a request every 3 seconds";
  return { words, retryInMs: caught.retryInMs, wait: { continueInMs: caught.retryInMs, refused: { hadTurn: caught.hadTurn } } };
}

/** Whether ThePornDB rejected the saved token. */
export const thePornDBKeyRejected = (caught: unknown): boolean => caught instanceof ThePornDBError && caught.failure === "key_rejected";

/** The sentence a step that ThePornDB's rejected token stopped ends with. */
export const THEPORNDB_KEY_REJECTED = `ThePornDB rejected the API token; check it on ${THEPORNDB_KEY_PLACE}`;

/**
 * A step ThePornDB's pace or cooldown put off (`continueInMs`), or its rejected token failed; null
 * for any other error. `doing` opens the progress line ("Walking … history on ThePornDB").
 */
export function thePornDBRefused(caught: unknown, doing: string): TaskStep | null {
  const waiting = thePornDBWaiting(caught);
  if (waiting) return { done: false, progress: `${doing}: ${waiting.words}.`, ...waiting.wait };
  if (thePornDBKeyRejected(caught)) return { done: true, failed: true, progress: `${doing} stopped: ${THEPORNDB_KEY_REJECTED}.` };
  return null;
}

/**
 * A step that StashDB could not answer while it asked which ThePornDB Scenes StashDB holds, which
 * then keeps nothing: tried again in `STASHDB_RETRY_MS` when StashDB was unreachable (no answer, a
 * 5xx, a 429); failed with the reason when the failure lasts (the key rejected, a page too large,
 * an answer it cannot read), as the catalogue's own steps fail. Null for any other error.
 */
export function stashDbRefused(caught: unknown, doing: string): TaskStep | null {
  if (!(caught instanceof StashDBError)) return null;
  if (caught.failure === "unreachable") {
    return { done: false, progress: `${doing}: StashDB could not be asked whether it holds these Scenes (${caught.message.slice(0, 200)}); trying again later.`, continueInMs: STASHDB_RETRY_MS };
  }
  const why = caught.failure === "key_rejected" ? `StashDB rejected the API key; check it on ${KEY_PLACE}` : caught.message.slice(0, 200);
  return { done: true, failed: true, progress: `${doing}: nothing kept, since StashDB could not say which of these Scenes it holds. ${why}.` };
}

/** `thePornDBRefused`, else `stashDbRefused`: what most steps ask of an error. */
export const refused = (caught: unknown, doing: string): TaskStep | null => thePornDBRefused(caught, doing) ?? stashDbRefused(caught, doing);
