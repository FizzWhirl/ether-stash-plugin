// How a Viewer's request waits on a Catalogue source (spec docs/stashdb-scopes/spec.md, "Lookups:
// one module, two adapters"): the guest has no timers and no host call that waits, so a wait is a
// spin on the clock. Used by a source's client waiting for its turn (`theporndb/client.ts`) and by
// Lookups waiting on another request's pages (`lookups.ts`, `waitForFetch`); tests replace both
// waits with the mocked clock (`testing/theporndb-install.ts`, `withClock`).

/** The least time left for a request after waiting for its turn. */
export const LEAST_FETCH_MS = 1_000;

/**
 * How a request waits for a turn it took, or for another request's pages: the guest has no timers and no host call waits, so it
 * spins on the clock (the real one when `Date` is held still, as tests hold it). Only a Viewer's
 * request (`deadline`) waits, and at most a turn or two.
 */
export const pause = {
  until(at: number): void {
    const perf = (globalThis as { performance?: { now(): number } }).performance;
    const real = perf ? () => perf.now() : Date.now;
    const begun = real();
    const ms = at - Date.now();
    while (Date.now() < at && real() - begun < ms) {
      // Spinning: nothing else to do until the turn comes.
    }
  },
  /** Waits this long for another request's work (`lookups/lookups.ts`, `waitForFetch`): a spin here; tests let the other request run. */
  async idle(ms: number): Promise<void> {
    pause.until(Date.now() + ms);
  },
};
