// ThePornDB Scenes Merged into StashDB's (`merge.ts`), by id: the redirect every read and write of
// a Merged `tpdb-` id follows to its StashDB twin (StashFlow's requests, the stream route, Play), and
// the list a keep and a pHash lookup check so a Merged Scene never comes back as a Scene of its own.
// A small module of its own, so the keep, the scan and the adapter read it without the Merge's
// imports. Kept by the UUID's first two hex digits (`theporndb/merge/into/3e`), never dropped: a
// Merge is not undone, and the hidden item and Ether's state of it stay.

import { heldSceneItem } from "../catalogue/held-item.ts";
import { THEPORNDB_PREFIX, thePornDBUuidOf } from "../catalogue/scene-id.ts";
import type { Host, KvService } from "../host.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import { isHiddenFromLists } from "../local/file-marks.ts";

const INTO_PREFIX = "theporndb/merge/into/";
const intoKey = (id: string) => `${INTO_PREFIX}${thePornDBUuidOf(id).slice(0, 2)}`;
const isThePornDB = (id: string) => id.startsWith(THEPORNDB_PREFIX);

/** Proposed twins (`merge.ts`), in `TWIN_KEYS` keys by the StashDB Scene's id: each one's ThePornDB Scenes, those Merged into it kept for good. */
export const TWIN_KEYS = 64;
export const twinKey = (k: number) => `theporndb/merge/twins/${k}`;
export const twinsKept = kvRecords<Record<string, string[]>>(isKeyed, () => ({}));

const redirects = kvRecords<Record<string, string>>(isKeyed, () => ({}));

/**
 * The StashDB Scene each of these ids was Merged into, for those that were (ids lower-cased). Throws
 * when that cannot be read: taken as not Merged, a hidden Scene would be kept again beside its twin,
 * or take a Viewer's play that no list shows.
 */
export async function mergedInto(kv: KvService, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const groups = new Map<string, Record<string, string>>();
  for (const given of ids) {
    const id = given.toLowerCase();
    if (!isThePornDB(id)) continue;
    const key = intoKey(id);
    if (!groups.has(key)) groups.set(key, await redirects.read(kv, key));
    const to = groups.get(key)![id];
    if (to) out.set(id, to);
  }
  return out;
}

/**
 * The id a Viewer's request for `id` reads or plays: a Merged ThePornDB Scene's StashDB twin, else
 * `id` itself. Never throws: when storage cannot say, the Scene asked for is answered as it is, its
 * hidden item still there. A Viewer's change asks `mergedInto`, which throws.
 */
export async function redirected(kv: KvService, id: string): Promise<string> {
  if (!isThePornDB(id.toLowerCase())) return id;
  const into = await mergedInto(kv, [id]).catch(() => new Map<string, string>());
  return into.get(id.toLowerCase()) ?? id;
}

/**
 * The redirects the other way: the ThePornDB Scenes Merged into a StashDB Scene (ids lower-cased),
 * which the removal task reads to judge the StashDB Scene (`scope/touched.ts`). Every redirect is
 * read, once, when the first Scene is asked about: one listing where nothing was ever Merged, at most
 * 256 keys where something was. A redirect that cannot be read throws, each time it is asked:
 * answered as none, it would have a Touched Scene removed. A damaged key's are taken from the twins
 * proposed, which name every Merge (and some never made: a Scene kept for one of those harms nothing).
 */
export function mergedIntoScene(kv: Pick<KvService, "get" | "list">): (id: string) => Promise<string[]> {
  let all: Promise<Map<string, string[]>> | undefined;
  const readAll = async () => {
    const out = new Map<string, string[]>();
    const add = (from: string, to: string) => out.set(to.toLowerCase(), [...(out.get(to.toLowerCase()) ?? []), from]);
    const damaged = new Set<string>();
    for (const key of (await kv.list(INTO_PREFIX)) ?? []) {
      const { value, held } = await redirects.look(kv, key);
      if (held === "damaged") damaged.add(key);
      for (const [from, to] of Object.entries(value)) add(from, to);
    }
    if (damaged.size > 0) for (const [from, to] of await proposedIn(kv, damaged)) add(from, to);
    return out;
  };
  return async (id) => (await (all ??= readAll())).get(id.toLowerCase()) ?? [];
}

/**
 * Note that `from` was Merged into `to`. Throws when the key's other redirects cannot be read:
 * written back without them, they would be lost for good. A damaged key is mended first, for the same reason.
 */
export async function noteMergedInto(host: Pick<Host, "kv" | "kinds">, from: string, to: string): Promise<void> {
  const id = from.toLowerCase();
  await mendRedirects(host, [intoKey(id)]);
  await redirects.change(host.kv, intoKey(id), (had) => ({ ...had, [id]: to }));
}

/**
 * Write the damaged ones of these keys (every key, when none is named) again from the twins proposed.
 * Not every proposal was Merged, and a redirect of a Scene still listed would take its Viewers'
 * plays: only a Scene whose item is hidden was. One Merged and not hidden yet is Merged again by the run.
 */
export async function mendRedirects(host: Pick<Host, "kv" | "kinds">, keys?: string[]): Promise<void> {
  const damaged = new Map<string, Record<string, string>>();
  for (const key of keys ?? (await host.kv.list(INTO_PREFIX)) ?? []) if ((await redirects.look(host.kv, key)).held === "damaged") damaged.set(key, {});
  if (damaged.size === 0) return;
  for (const [from, to] of await proposedIn(host.kv, damaged)) {
    const mended = damaged.get(intoKey(from))!;
    if (mended[from]) continue;
    const item = await heldSceneItem(host, from);
    if (item && isHiddenFromLists(item)) mended[from] = to;
  }
  for (const [key, mended] of damaged) await redirects.change(host.kv, key, (had) => ({ ...mended, ...had }));
}

/** Each proposal of a ThePornDB Scene whose redirect these keys hold; a StashDB Scene's one proposer first, as only such a one is Merged. */
async function proposedIn(kv: Pick<KvService, "get">, keys: { has(key: string): boolean }): Promise<[from: string, to: string][]> {
  const sole: [string, string][] = [];
  const others: [string, string][] = [];
  for (let k = 0; k < TWIN_KEYS; k++) {
    for (const [to, froms] of Object.entries(await twinsKept.read(kv, twinKey(k)))) {
      for (const from of froms) if (keys.has(intoKey(from))) (froms.length === 1 ? sole : others).push([from, to]);
    }
  }
  return [...sole, ...others];
}
