// ThePornDB Scenes Merged into StashDB's (`merge.ts`), by id: the redirect every read and write of
// a Merged `tpdb-` id follows to its StashDB twin (StashFlow's requests, the stream route, Play), and
// the list a keep and a pHash lookup check so a Merged Scene never comes back as a Scene of its own.
// A small module of its own, so the keep, the scan and the adapter read it without the Merge's
// imports. Kept by the UUID's first two hex digits (`theporndb/merge/into/3e`), never dropped: a
// Merge is not undone, and the hidden item and Ether's state of it stay.

import { THEPORNDB_PREFIX, thePornDBUuidOf } from "../catalogue/scene-id.ts";
import type { KvService } from "../host.ts";
import { putMakingRoom } from "../playback/store.ts";

const INTO_PREFIX = "theporndb/merge/into/";
const intoKey = (id: string) => `${INTO_PREFIX}${thePornDBUuidOf(id).slice(0, 2)}`;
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

/** A key's redirects, throwing when they cannot be read. */
async function readWhole(kv: Pick<KvService, "get">, key: string): Promise<Record<string, string>> {
  const raw = await kv.get(key);
  const group = raw ? (JSON.parse(raw) as unknown) : {};
  if (!group || typeof group !== "object" || Array.isArray(group)) throw new Error("the Merged Scenes' record cannot be read");
  return group as Record<string, string>;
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

/**
 * The redirects the other way: the ThePornDB Scenes Merged into a StashDB Scene (ids lower-cased),
 * which the removal task reads to judge the StashDB Scene (`scope/touched.ts`). Every redirect is
 * read, once, when the first Scene is asked about: one listing where nothing was ever Merged, at most
 * 256 keys where something was. A redirect that cannot be read throws, each time it is asked:
 * answered as none, it would have a Touched Scene removed.
 */
export function mergedIntoScene(kv: Pick<KvService, "get" | "list">): (id: string) => Promise<string[]> {
  let all: Promise<Map<string, string[]>> | undefined;
  const readAll = async () => {
    const out = new Map<string, string[]>();
    for (const key of (await kv.list(INTO_PREFIX)) ?? []) {
      for (const [from, to] of Object.entries(await readWhole(kv, key))) out.set(to.toLowerCase(), [...(out.get(to.toLowerCase()) ?? []), from]);
    }
    return out;
  };
  return async (id) => (await (all ??= readAll())).get(id.toLowerCase()) ?? [];
}

/** Note that `from` was Merged into `to`. Throws when the key's other redirects cannot be read: written back without them, they would be lost for good. */
export async function noteMergedInto(kv: KvService, from: string, to: string): Promise<void> {
  const id = from.toLowerCase();
  const key = intoKey(id);
  await putMakingRoom(kv, key, JSON.stringify({ ...(await readWhole(kv, key)), [id]: to }));
}
