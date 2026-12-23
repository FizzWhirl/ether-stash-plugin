// Pack searches remembered for a day (2026-11-23).
//
// A pack search names a performer or a Studio (`Riley Reid pack`, `Wicked siterip`), so every
// Scene of that performer or Studio asks the same thing. Each one waits on the slowest indexer: a
// built-in site with a `requestDelay` paces every search to it (XXXClub: 3 s), so the same pack
// search for the next Scene cost as much again. Answers are kept per query for `PACK_SEARCH_TTL_MS`
// (an empty answer for `EMPTY_TTL_MS`: Ether answers nothing when an indexer was down), in
// `pack-search/<hex>` (16 keys, at most `PACK_SEARCH_BUCKET_BYTES` each, oldest dropped first).
// A write that fails is skipped: it is a cache. Background work's searches read these answers but
// keep none: Ether answers them from its own saved results and asks no indexer (`SearchState.savedOnly`),
// so one kept would stand in for a Play's real search.

import { skippedIndexers } from "./indexers.ts";
import type { Host } from "../host.ts";
import { candidatesOf, FIRST_RESULTS, noIndexerAnswered, type Candidate } from "./search.ts";
import { noteIndexerAnswer } from "../status/setup.ts";

export const PACK_SEARCH_PREFIX = "pack-search/";
export const PACK_SEARCH_TTL_MS = 24 * 60 * 60 * 1000;
export const EMPTY_TTL_MS = 60 * 60 * 1000;
/** 16 keys of this: 1 MiB in all. */
export const PACK_SEARCH_BUCKET_BYTES = 64 * 1024;
/** Candidates kept per query: pack searches are ranked, the first are the ones listed. */
export const MAX_KEPT = 40;

interface Entry {
  at: number;
  c: Candidate[];
  /** Some indexers had not answered yet: kept `EMPTY_TTL_MS`, as an empty answer is. */
  partial?: boolean;
}
type Bucket = Record<string, Entry>;

/** FNV-1a of the query, as searched (lowercase, spaces collapsed): one of 16 keys. */
export function packSearchKey(query: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < query.length; i++) {
    h ^= query.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return PACK_SEARCH_PREFIX + (h % 16).toString(16);
}

const normal = (query: string) => query.trim().toLowerCase().replace(/\s+/g, " ");
const fresh = (e: Entry | undefined, now: number): e is Entry =>
  !!e && now - e.at < (e.c.length > 0 && !e.partial ? PACK_SEARCH_TTL_MS : EMPTY_TTL_MS) && now >= e.at;

async function read(host: Host, key: string): Promise<Bucket> {
  try {
    const raw = await host.kv.get(key);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Bucket) : {};
  } catch {
    return {};
  }
}

/** The bucket without stale answers, then without the oldest until it fits. */
export function fitBucket(bucket: Bucket, now: number, maxBytes = PACK_SEARCH_BUCKET_BYTES): Bucket {
  const kept = Object.entries(bucket)
    .filter(([, e]) => fresh(e, now))
    .sort((a, b) => b[1].at - a[1].at);
  while (kept.length > 0 && JSON.stringify(Object.fromEntries(kept)).length > maxBytes) kept.pop();
  return Object.fromEntries(kept);
}

/**
 * `indexer_search` for a pack query, answered from the last day's when it was asked before.
 * Answers `{candidates}` as Ether does. Search errors propagate and are not kept.
 */
export async function packSearch(host: Host, query: string, now = Date.now(), options: { complete?: boolean; savedOnly?: boolean } = {}): Promise<{ candidates: Candidate[] }> {
  // The indexers left out are part of what was asked: a change of them asks again (`indexers.ts`).
  const skip = await skippedIndexers(host);
  const q = normal(query) + (skip.length > 0 ? ` -${[...skip].sort().join(",")}` : "");
  const key = packSearchKey(q);
  const kept = (await read(host, key))[q];
  if (fresh(kept, now)) return { candidates: kept.c };
  // A Play's search answers with the fastest indexers (`FIRST_RESULTS`); nobody waits on
  // the favourites' job, which takes the whole answer (`complete`).
  const answer = await host.sources!.resolve({ kind: "indexer_search", query, category: "adult", ...(options.complete ? {} : FIRST_RESULTS), ...(skip.length > 0 ? { skipIndexers: skip } : {}) });
  const candidates = candidatesOf(answer);
  if (options.savedOnly) return { candidates };
  await noteIndexerAnswer(host, answer);
  // No indexer answered (#7, `noIndexerAnswered`): used, not kept, so the next Scene asks again.
  if (noIndexerAnswered(answer)) return { candidates };
  // Indexers still answering (Ether v0.3.19 lists them in `pending`): kept only an hour, as an
  // empty answer is, so a later search hears from them.
  const pending = Array.isArray((answer as { pending?: unknown } | null)?.pending) && ((answer as { pending: unknown[] }).pending.length > 0);
  try {
    // Read again: another Scene's job may have written this key meanwhile.
    const bucket = await read(host, key);
    bucket[q] = { at: now, c: candidates.slice(0, MAX_KEPT), ...(pending ? { partial: true } : {}) };
    await host.kv.put(key, JSON.stringify(fitBucket(bucket, now)));
  } catch {
    // Storage full: the answer is still used, just not kept.
  }
  return { candidates };
}
