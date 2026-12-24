// Records kept for good, as JSON under a kv key: Merges, pairings, touches, positions, Viewers' own.
//
// Storage answers a read three ways, and only one of them is "nothing there":
//
// - **Absent:** the record is empty.
// - **It failed** (busy, timed out): `read` and `change` throw, and nothing is written. Taken as
//   empty, the caller would write its own change back over everything the key held. A task's step
//   that throws is tried again; a Viewer's request decides what it can answer without the record.
// - **Damaged** (not JSON, or not of the record's shape): it reads as empty, because it will be no
//   better the next time and a task must not stop on it for good. The first change over it keeps
//   what was there under `damaged/<key>`, one copy a key, so that nothing is lost unseen.
//
// `readJSON` (`storage.ts`) is the lenient one, for caches and hints alone.

import type { KvService } from "./host.ts";
import { putMakingRoom } from "./playback/store.ts";
import { isQuotaError } from "./storage.ts";

type Reads = Pick<KvService, "get">;

export interface KvRecords<T> {
  /** The record, or an empty one when absent or damaged. Throws when storage fails. */
  read(kv: Reads, key: string): Promise<T>;
  /** The record and what its key held, for a caller that can rebuild a damaged one. Throws when storage fails. */
  look(kv: Reads, key: string): Promise<{ value: T; held: "nothing" | "record" | "damaged" }>;
  /**
   * Read the record, change it, write it. `to` answers the record to write, or null to leave it as
   * it is (`dropEmpty`: an empty one's key is deleted). Throws, with nothing written, when the read fails.
   */
  change(kv: KvService, key: string, to: (had: T) => T | null): Promise<void>;
}

/** Records of one shape: `fits` tells a damaged one, `empty` is what an absent one reads as; `dropEmpty`: a list or group with nothing in it keeps no key. */
export function kvRecords<T>(fits: (v: T) => boolean, empty: () => T, options: { dropEmpty?: true } = {}): KvRecords<T> {
  const open = async (kv: Reads, key: string) => {
    const raw = (await kv.get(key)) || null;
    if (raw === null) return { value: empty(), held: "nothing" as const, raw };
    try {
      const value = JSON.parse(raw) as T | null;
      if (value !== null && fits(value)) return { value, held: "record" as const, raw };
    } catch {
      // Not JSON: damaged, as one of another shape is.
    }
    return { value: empty(), held: "damaged" as const, raw };
  };
  return {
    read: async (kv, key) => (await open(kv, key)).value,
    look: async (kv, key) => {
      const { value, held } = await open(kv, key);
      return { value, held };
    },
    async change(kv, key, to) {
      const had = await open(kv, key);
      const next = to(had.value);
      if (next === null) return;
      if (had.held === "damaged") await keepDamaged(kv, key, had.raw);
      if (options.dropEmpty && Object.keys(next as object).length === 0) await kv.delete(key);
      else await putMakingRoom(kv, key, JSON.stringify(next));
    },
  };
}

/** A damaged value's copy. Full storage goes without one: the change matters more. */
async function keepDamaged(kv: KvService, key: string, raw: string): Promise<void> {
  try {
    await kv.put(`damaged/${key}`, raw);
  } catch (caught) {
    if (!isQuotaError(caught)) throw caught;
  }
}

/** An object keyed by id, never a list. */
export const isKeyed = (v: unknown): boolean => typeof v === "object" && v !== null && !Array.isArray(v);
