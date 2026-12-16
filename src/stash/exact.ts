// Ether's exact Scene counts of field values, remembered (plan §7, "Counts"; 2026-11-22).
//
// **Why.** While the tally (`counts.ts`) is an estimate (one begun partway through a walk, as the
// live one has been since 2026-11-21: coverage 0.908), a Tag or Studio row must show what its
// Scene list reports, which for a list Ether answers is Ether's exact total. Asking Ether costs a
// `COUNT(*)` over every matching Scene, and host calls are synchronous, so a page's rows add up:
// measured live 2026-11-22, a Tags page 2.3–3.9 s, Kodi's 200 rows 9.5 s, a Tag looked up by name
// 2.3–7 s (three rows of 3,464, 15,667 and 18,318 Scenes took 7.0 s cold). Before this, the counts
// were remembered per host object, and Ether's host is a new object every request
// (`etherHost`), so nothing was remembered from one answer to the next.
//
// **What is kept.** For each viewer (Ether applies the viewer's access to every count), the count
// of each query's facets, as `exactCount` asked it or as a Scene list Ether answered reported it,
// in this instance's memory and in one KV key per viewer, so every instance and every restart
// shares them. A count holds while the library is unchanged: its stamp is Ether's library size
// and the catalogue job's last finished run. A count from an older stamp is kept as the best
// guess for a row not counted again yet (closer than the tally's estimate), never as exact.

import type { Host, KindBrowseQuery } from "../host.ts";
import { instanceMemory } from "../instance-memory.ts";

/** One KV key per viewer. */
const KEY_PREFIX = "stash/exact/";
/** Counts kept per viewer, at most (about 40 bytes each). */
export const MAX_EXACT = 8000;
/** How long an instance trusts what it read before reading the KV key again (other instances add to it). */
const RELOAD_MS = 60_000;

interface Stored {
  version: 1;
  stamp: string;
  /** Counts taken under `stamp`. */
  n: Record<string, number>;
  /** Counts from earlier stamps: a guess, not exact. */
  old: Record<string, number>;
}

interface Held {
  stamp: string;
  n: Map<string, number>;
  old: Map<string, number>;
  /** Learned here and not yet written. */
  fresh: Map<string, number>;
  at: number;
}

/** What an instance holds, per viewer. */
const heldOf = instanceMemory(() => new Map<string, Held>());
/** The viewer each request's host answers for (the host object is per request). */
const viewers = new WeakMap<object, string>();

/** Names the viewer a host answers for (`graphql.ts`, per request); counts are kept per viewer. */
export function setExactViewer(host: Host, viewer: string | null | undefined) {
  viewers.set(host, viewer ?? "");
}

const scopeOf = (host: Host) => viewers.get(host) || "anyone";
/** The viewer a request's host answers for ("anyone" when unnamed): what Ether's Rules narrow lists by. */
export const viewerScope = scopeOf;
const keyOf = (host: Host) => KEY_PREFIX + scopeOf(host);

/**
 * The key a query's count is kept under: its facets, in the three modes, then whatever else
 * narrows it (any-of groups, fields asked empty or set, text left out, the ages asked), only
 * when asked. The ages are carried apart from the facets (`KindBrowseQuery.ages`), so a list with
 * an age and the same list without one would otherwise share a count.
 */
export const exactKey = (q: KindBrowseQuery): string => {
  const more = { anyGroups: q.anyGroups, anyOf: q.anyOf, empty: q.empty, excludeQuery: q.excludeQuery, ages: q.ages };
  const extra = Object.fromEntries(Object.entries(more).filter(([, v]) => v !== undefined && (typeof v === "string" ? v !== "" : Object.keys(v).length > 0)));
  return JSON.stringify([q.facets ?? {}, q.allFacets ?? {}, q.excludeFacets ?? {}, ...(Object.keys(extra).length > 0 ? [extra] : [])]);
};

/** Forgets what this instance holds (tests). */

function parse(raw: string | null | undefined): Stored | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Stored;
    return s.version === 1 && typeof s.stamp === "string" ? s : null;
  } catch {
    return null;
  }
}

/** Counts of an older stamp become guesses. */
function age(into: Map<string, number>, from: Iterable<[string, number]>) {
  for (const [k, v] of from) {
    into.delete(k);
    into.set(k, v);
  }
}

async function load(host: Host, stamp: string): Promise<Held> {
  const byScope = heldOf(host);
  const scope = scopeOf(host);
  const mine = byScope.get(scope);
  if (mine && mine.stamp === stamp && Date.now() - mine.at < RELOAD_MS) return mine;
  const stored = parse(await Promise.resolve().then(() => host.kv.get(keyOf(host))).catch(() => null));
  const h: Held = { stamp, n: new Map(), old: new Map(), fresh: new Map(), at: Date.now() };
  if (stored) {
    age(h.old, Object.entries(stored.old ?? {}));
    if (stored.stamp === stamp) age(h.n, Object.entries(stored.n ?? {}));
    else age(h.old, Object.entries(stored.n ?? {}));
  }
  if (mine) {
    if (mine.stamp === stamp) {
      age(h.n, mine.n);
      age(h.fresh, mine.fresh);
    } else age(h.old, mine.n);
  }
  for (const k of h.n.keys()) h.old.delete(k);
  byScope.set(scope, h);
  return h;
}

/** A query's count under this stamp (`n`), else one from an earlier stamp (`guess`). */
export async function knownCount(host: Host, stamp: string, key: string): Promise<{ n?: number; guess?: number }> {
  const h = await load(host, stamp);
  return { n: h.n.get(key), guess: h.old.get(key) };
}

/** Keeps a count taken under this stamp; `saveExact` writes what was learned. */
export async function rememberCount(host: Host, stamp: string, key: string, n: number): Promise<void> {
  const h = await load(host, stamp);
  if (h.n.get(key) === n) return;
  h.n.delete(key);
  h.n.set(key, n);
  h.old.delete(key);
  h.fresh.set(key, n);
}

/** Keeps only the newest `max` (the maps are in insertion order, oldest first). */
function newest(map: Map<string, number>, max: number): Record<string, number> {
  const entries = [...map];
  return Object.fromEntries(entries.slice(Math.max(0, entries.length - max)));
}

/**
 * Writes the counts this instance learned to the viewer's KV key, merged with what other
 * instances wrote meanwhile. One write per answer that learned something; a failed write only
 * costs counting again.
 */
export async function saveExact(host: Host): Promise<void> {
  const h = heldOf(host).get(scopeOf(host));
  if (!h || h.fresh.size === 0) return;
  try {
    const stored = parse(await host.kv.get(keyOf(host)));
    const n = new Map<string, number>();
    const old = new Map<string, number>();
    if (stored) {
      age(old, Object.entries(stored.old ?? {}));
      if (stored.stamp === h.stamp) age(n, Object.entries(stored.n ?? {}));
      else age(old, Object.entries(stored.n ?? {}));
    }
    age(n, h.fresh);
    for (const k of n.keys()) old.delete(k);
    const keepN = newest(n, MAX_EXACT);
    const keepOld = newest(old, Math.max(0, MAX_EXACT - Object.keys(keepN).length));
    const out: Stored = { version: 1, stamp: h.stamp, n: keepN, old: keepOld };
    await host.kv.put(keyOf(host), JSON.stringify(out));
    h.fresh.clear();
    age(h.n, n);
  } catch {
    // Counted again next time.
  }
}
