// The long lists a scan works through, parked (#130): the files waiting to be claimed, and the Local
// Scenes waiting for ThePornDB on the slow relook. A scan is called every 2 s while a file's hash
// job runs, and each call saves the scan's state, so the state holds the next `FRONT` entries alone.
// The rest wait in keys of `FRONT` each, written once.
//
// **Stopped at any point, nothing is lost:** a list is parked before the state that names its keys is
// saved, and its keys stay until the next run starts (`clearParked`): the page's buttons write back a
// state they read a moment before (`ignored.ts`, `missing.ts`), which may name a key taken since. Its
// entries are then worked through again, as they were when the state held them all.

import type { KvService } from "../host.ts";

/** The most entries of a parked list the state holds, and a key. */
export const FRONT = 50;
const PREFIX = "local/scan-parked/";

/** What the state keeps of a parked list: its keys not taken yet (`next` up to `end`), and their entries. */
export interface Parked {
  next: number;
  end: number;
  entries: number;
}

const keyOf = (list: string, n: number) => `${PREFIX}${list}/${n}`;

/** Writes all but the list's first `FRONT` entries to their own keys; answers those first ones, and what was parked. */
export async function park<T>(kv: KvService, list: string, all: T[]): Promise<{ front: T[]; parked: Parked }> {
  let end = 0;
  for (let i = FRONT; i < all.length; i += FRONT) await kv.put(keyOf(list, end++), JSON.stringify(all.slice(i, i + FRONT)));
  return { front: all.slice(0, FRONT), parked: { next: 0, end, entries: all.length - FRONT } };
}

/**
 * The next key's entries, and what is parked after them. A read that fails throws, so the scan's next
 * call tries again; a key not there or unreadable holds none.
 */
export async function takeParked<T>(kv: KvService, list: string, parked: Parked): Promise<{ front: T[]; parked?: Parked }> {
  const raw = await kv.get(keyOf(list, parked.next));
  const next = parked.next + 1;
  return {
    front: entriesOf<T>(raw),
    ...(next < parked.end ? { parked: { next, end: parked.end, entries: Math.max(0, parked.entries - FRONT) } } : {}),
  };
}

function entriesOf<T>(raw: string | null): T[] {
  try {
    const list: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(list) ? (list as T[]) : [];
  } catch {
    return [];
  }
}

/** Forgets the last run's keys. */
export async function clearParked(kv: KvService): Promise<void> {
  for (const key of (await kv.list(PREFIX)) ?? []) await kv.delete(key);
}
