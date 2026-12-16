// The prepare job for tests, on a frozen call clock (2026-11-30): a call's own time (`clock`) decides
// whether another slow step may start and where the pack window opens, and on the real clock a
// test at a boundary passed or failed by a few milliseconds of machine speed. Frozen, every call
// runs as on an infinitely fast machine, which is what the tests assume; a test that wants a call
// to take time passes its own clock.

import { afterEach, beforeEach, mock } from "node:test";

import { prepare as prepareJob } from "../playback/resolve.ts";

/** A call clock that never moves. */
export const frozenClock = () => 0;

/** `prepare`, its call clock frozen unless the test passes one. */
export const prepare = (...[host, request, now = Date.now(), clock = frozenClock]: Parameters<typeof prepareJob>) => prepareJob(host, request, now, clock);

/**
 * `Date` pinned at `now` for every test of the file that calls it. For tests whose fakes and kept
 * records live at a fixed date while the adapter's routes read the real clock: without it they
 * fail once the real date has moved a few days past it (found 2026-12-07).
 */
export function pinDate(now: number): void {
  beforeEach(() => mock.timers.enable({ apis: ["Date"], now }));
  afterEach(() => mock.timers.reset());
}
