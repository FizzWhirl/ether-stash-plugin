// The two queues a Scene newly Available joins (`settle`, `availability.ts`): "Newly prepared"
// (`prepared/recent`), and Recheck's queue of Scenes a Favourite's Pack made Available
// (`recheck/packs`).
//
// "Newly prepared": Scenes lately made Available, newest last, for StashFlow's "Newly prepared"
// Group (`src/stash/groups.ts`) and Recheck's first look. One small key with at most
// `PREPARED_MAX` ids. The Release records themselves are spread over 256 keys (`store.ts`), too
// many to read on a request. Two jobs finishing at the same
// moment on different instances may lose one entry to the other's write; the Group also reads the
// prewarm job's finished ids, and an entry lost is only missing from a convenience list.

import type { Host, KvService } from "../host.ts";
import { kvRecords } from "../kv-records.ts";
import { readJSON } from "../storage.ts";

export const PREPARED_KEY = "prepared/recent";
/** At most this many ids are kept. */
export const PREPARED_MAX = 200;

export interface PreparedList {
  /** Scene ids with when each was made Available (ms), oldest first. */
  entries: { id: string; at: number }[];
}

export async function readPrepared(kv: KvService): Promise<PreparedList> {
  try {
    const raw = await kv.get(PREPARED_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<PreparedList>) : null;
    if (parsed && Array.isArray(parsed.entries)) {
      return { entries: parsed.entries.filter((e) => e && typeof e.id === "string" && typeof e.at === "number") };
    }
  } catch {
    // An unreadable list starts again.
  }
  return { entries: [] };
}

/** Note that a Scene was just made Available. Never throws: the list is a convenience. */
export async function notePrepared(kv: KvService, id: string, now: number): Promise<void> {
  try {
    const list = await readPrepared(kv);
    const entries = [...list.entries.filter((e) => e.id !== id), { id, at: now }].slice(-PREPARED_MAX);
    await kv.put(PREPARED_KEY, JSON.stringify({ entries } satisfies PreparedList));
  } catch {
    // Storage full or unreachable: the Scene still plays.
  }
}

/**
 * Scenes a Favourite's Pack made Available (`pack-favourites.ts`), waiting for their first recheck,
 * in turn (spec "Recheck"): kept out of `prepared/recent`, which a back catalogue would flood, yet
 * probed soon, since they were made Available with no probe. Written by `settle` alone; the Recheck
 * job remembers how far it has read (`RecheckState.packSeen`), so neither overwrites the other's work.
 */
export const PACK_RECHECK_KEY = "recheck/packs";
/** Scenes waiting in the Pack queue, at most: the oldest dropped are rechecked when due weekly. */
export const PACK_RECHECK_MAX = 2000;
/** The Recheck job's state (`recheck.ts`), whose `packSeen` says how far it has read the Pack queue. */
export const RECHECK_KEY = "recheck/state";

export interface PackRecheckQueue {
  /** The last number given. */
  n: number;
  /** Oldest first, each numbered. */
  entries: { id: string; n: number }[];
}

const packQueue = kvRecords<PackRecheckQueue>((q) => typeof q.n === "number" && Array.isArray(q.entries), () => ({ n: 0, entries: [] }));
/** The queue. Throws when storage fails. */
export const readPackQueue = (host: Pick<Host, "kv">): Promise<PackRecheckQueue> => packQueue.read(host.kv, PACK_RECHECK_KEY);

/** Queue Scenes a Favourite's Pack made Available for their first recheck, dropping those already taken. */
export async function queuePackRecheck(host: Pick<Host, "kv">, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const seen = Number((await readJSON<{ packSeen?: number }>(host.kv, RECHECK_KEY))?.packSeen) || 0;
  await packQueue.change(host.kv, PACK_RECHECK_KEY, (q) => {
    // Numbered past what Recheck has read, or a queue begun again would never be.
    const last = Math.max(q.n, seen);
    return { n: last + ids.length, entries: [...q.entries.filter((e) => e.n > seen), ...ids.map((id, i) => ({ id, n: last + i + 1 }))].slice(-PACK_RECHECK_MAX) };
  });
}
