/**
 * Where a whole build's time went: the Catalogue's walk of every Scene (an import or a full sync)
 * and the Performers import, summed over every call and kept once the walk ends, for Diagnostics.
 * It answers whether building the Catalogue once, elsewhere, and downloading it would save much
 * (2026-12-11): only what is spent asking StashDB and making items could be saved; Ether's writes
 * happen on every install.
 */

import { n } from "../numbers.ts";

/** A build's phases in ms, summed over its calls. Between calls is the rest of the time it took. */
export interface BuildTiming {
  /** ms since the epoch: when the build's first call began, and when its last ended. */
  startedAt: number;
  finishedAt?: number;
  /** Items written. */
  items: number;
  calls: number;
  /** Asking StashDB. */
  fetchMs: number;
  /** Turning StashDB's answers into items (with the Scenes' Releases, for Available). */
  buildMs: number;
  /** Ether's `kinds.upsert` calls. */
  writeMs: number;
  /** The rest of each call: counting, queueing new Scenes to prepare, saving the run. */
  otherMs: number;
}

/** One call's phases. */
export interface CallTiming {
  fetchMs: number;
  buildMs: number;
  writeMs: number;
  /** The whole call, from its start to its end. */
  totalMs: number;
  items: number;
}

/** `timing` with one more call added: a new build's first when `timing` is absent. */
export function addCall(timing: BuildTiming | undefined, call: CallTiming, startedAt: number): BuildTiming {
  const t = timing ?? { startedAt, items: 0, calls: 0, fetchMs: 0, buildMs: 0, writeMs: 0, otherMs: 0 };
  const other = Math.max(0, call.totalMs - call.fetchMs - call.buildMs - call.writeMs);
  return {
    ...t,
    items: t.items + call.items,
    calls: t.calls + 1,
    fetchMs: t.fetchMs + call.fetchMs,
    buildMs: t.buildMs + call.buildMs,
    writeMs: t.writeMs + call.writeMs,
    otherMs: t.otherMs + other,
  };
}

/** "8 h 5 min", "12 min", "40 s". */
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

/**
 * "8 h 5 min for 992,813 Scenes in 6,620 calls: StashDB 31 min, items 12 min, Ether's writes
 * 6 h 2 min, other 10 min, between calls 1 h 10 min".
 */
export function timingLine(t: BuildTiming, what: string): string {
  const end = t.finishedAt ?? t.startedAt;
  const wall = Math.max(0, end - t.startedAt);
  const between = Math.max(0, wall - t.fetchMs - t.buildMs - t.writeMs - t.otherMs);
  const parts = [`StashDB ${duration(t.fetchMs)}`, `items ${duration(t.buildMs)}`, `Ether's writes ${duration(t.writeMs)}`, `other ${duration(t.otherMs)}`, `between calls ${duration(between)}`];
  return `${duration(wall)} for ${n(t.items)} ${what} in ${n(t.calls)} call${t.calls === 1 ? "" : "s"}: ${parts.join(", ")}`;
}
