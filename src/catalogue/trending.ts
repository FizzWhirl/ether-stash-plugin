// StashDB's trending Scenes, as a daily list (owner's decision 2026-11-21: a list, not a field).
//
// Once a day the catalogue job spends one of its calls on `queryScenes(sort: TRENDING)`, ids only
// (500 in ~2 s, 23 KB), and keeps them in order in plugin storage (`catalogue/trending`, ~20 KB).
// StashFlow's search reads the word "trending" as "these Scenes, in this order" (`scenes.ts`), and
// a built-in preset asks for it. A field would rewrite 500 items a day and leave stale ranks on
// the ones that dropped out; a list costs nothing to replace.

import type { Host, KvService } from "../host.ts";
import type { StashDB } from "../stashdb/client.ts";
import { instanceMemory } from "../instance-memory.ts";

export const TRENDING_KEY = "catalogue/trending";
/** How many trending Scenes are kept. StashFlow sees at most 256 less the filter's other values. */
export const TRENDING_COUNT = 500;
/** Fetched again after a day. */
export const TRENDING_EVERY_MS = 24 * 3600_000;
/** After a failed fetch, tried again an hour later (the next scheduled sync), not every call. */
export const TRENDING_RETRY_MS = 3600_000;

export interface Trending {
  /** When the list was fetched (ms); 0 when never. */
  at: number;
  /** When the last fetch was tried, failed or not (ms). */
  tried: number;
  /** Scene ids, most trending first. */
  ids: string[];
}

export async function readTrending(kv: KvService): Promise<Trending> {
  try {
    const raw = await kv.get(TRENDING_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<Trending>) : null;
    if (parsed && Array.isArray(parsed.ids)) return { at: parsed.at ?? 0, tried: parsed.tried ?? 0, ids: parsed.ids.filter((id) => typeof id === "string") };
  } catch {
    // A list that cannot be read is fetched again.
  }
  return { at: 0, tried: 0, ids: [] };
}

/** Whether the list is due: over a day old, and not tried within the hour. */
export function trendingDue(t: Trending, now: number): boolean {
  return now - t.at >= TRENDING_EVERY_MS && now - t.tried >= TRENDING_RETRY_MS;
}

const tries = instanceMemory(() => ({ last: 0 }));

/**
 * Fetch and keep the list when due. Never throws: StashDB trouble or a full storage leaves the
 * old list, tried again within the hour. Returns how many ids were kept, or null when nothing
 * was asked (not due, or a StashDB without the call).
 */
export async function refreshTrending(host: Host, db: StashDB, now: number): Promise<number | null> {
  if (!db.trending) return null;
  const kv = host.kv;
  // Also kept in memory, so a storage that refuses the write cannot make every call try again.
  const tried = tries(host);
  if (now - tried.last < TRENDING_RETRY_MS) return null;
  const old = await readTrending(kv);
  if (!trendingDue(old, now)) return null;
  tried.last = now;
  let next: Trending;
  try {
    const ids = await db.trending(TRENDING_COUNT);
    next = { at: now, tried: now, ids };
  } catch {
    next = { ...old, tried: now };
  }
  try {
    await kv.put(TRENDING_KEY, JSON.stringify(next));
  } catch {
    // Storage full: the list is a convenience, never worth a Viewer's data.
  }
  return next.at === now ? next.ids.length : 0;
}
