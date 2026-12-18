// ThePornDB Scenes Merged into StashDB's (`merge.ts`), by id: the redirect every read and write of
// a Merged `tpdb-` id follows to its StashDB twin (StashFlow's requests, the stream route, Play), and
// the list a keep and a pHash lookup check so a Merged Scene never comes back as a Scene of its own.
// A small module of its own, so the keep, the scan and the adapter read it without the Merge's
// imports. Kept by the UUID's first two hex digits (`theporndb/merge/into/3e`), never dropped: a
// Merge is not undone, and the hidden item and Ether's state of it stay.

import { THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import type { KvService } from "../host.ts";
import { putMakingRoom } from "../playback/store.ts";

const intoKey = (id: string) => `theporndb/merge/into/${id.slice(THEPORNDB_PREFIX.length, THEPORNDB_PREFIX.length + 2)}`;
const isThePornDB = (id: string) => id.startsWith(THEPORNDB_PREFIX);

async function readGroup(kv: KvService, key: string): Promise<Record<string, string>> {
  try {
    const raw = await kv.get(key);
    const value = raw ? (JSON.parse(raw) as unknown) : null;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** The StashDB Scene each of these ids was Merged into, for those that were (ids lower-cased). */
export async function mergedInto(kv: KvService, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const groups = new Map<string, Record<string, string>>();
  for (const given of ids) {
    const id = given.toLowerCase();
    if (!isThePornDB(id)) continue;
    const key = intoKey(id);
    if (!groups.has(key)) groups.set(key, await readGroup(kv, key));
    const to = groups.get(key)![id];
    if (to) out.set(id, to);
  }
  return out;
}

/** The id a read or write of `id` acts on: a Merged ThePornDB Scene's StashDB twin, else `id` itself. */
export async function redirected(kv: KvService, id: string): Promise<string> {
  if (!isThePornDB(id.toLowerCase())) return id;
  return (await mergedInto(kv, [id])).get(id.toLowerCase()) ?? id;
}

/** Note that `from` was Merged into `to`. */
export async function noteMergedInto(kv: KvService, from: string, to: string): Promise<void> {
  const id = from.toLowerCase();
  const key = intoKey(id);
  await putMakingRoom(kv, key, JSON.stringify({ ...(await readGroup(kv, key)), [id]: to }));
}
