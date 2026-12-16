// A job call's own clock: when the call's work started and the slow steps it has taken, so a call
// starts a slow step (a wave of indexer searches, an NZB listing, a round of Usenet checks) only
// early on and holds its plugin instance for about one step (plan §5.3). The prepare job makes one
// for each call (`prepareCall`); its searches, its pack steps (`pack-leads.ts`) and its Usenet checks
// (`checkRound`, `usenet.ts`) take it.

/**
 * No slow step (a wave of indexer searches, an NZB listing: 5–20 s each, or Usenet checks: up to
 * 15 s) starts once a call has run this long, so a call holds its instance about 3 s plus one step.
 */
export const SLOW_STEP_BEFORE_MS = 3000;

/** A job call's own clock: when its work started, and the slow steps it has taken. */
export interface CallClock {
  startedAt: number;
  clock: () => number;
  steps?: number;
  /** The packs' `PACK_WINDOW_MS` is over: no new pack search or listing starts. */
  windowOver?: boolean;
}

/** Whether a slow step may still start in this call: always the first, then only early on. */
export const maySlowStep = (b: CallClock) => !b.steps || b.clock() - b.startedAt < SLOW_STEP_BEFORE_MS;

/** Count a slow step started in this call. */
export const tookSlowStep = (b: CallClock | undefined) => {
  if (b) b.steps = (b.steps ?? 0) + 1;
};
