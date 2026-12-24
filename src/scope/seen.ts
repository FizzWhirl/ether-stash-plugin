// Lookup records (spec docs/stashdb-scopes/spec.md, "Touched, opened and looked up"): each Scene's
// last day looked up (kept by a lookup, `theporndb/on-demand.ts` `keepFetched`, `stashdb/lookups.ts`
// `keepLookedUp`), opened
// (FindScene, its stream or screenshot route, `stash/graphql.ts`, `stash/routes.ts`), or found by
// StashDB's daily trending fetch (`catalogue/trending.ts`). Not Touched:
// a record only restarts the Rolling window, which the removal task reads.
//
// **Where:** `scope/seen/<2 hex>`, 256 keys by an FNV-1a hash of the whole id, as the Release
// store's (`bucketOf`, `playback/store.ts`): StashDB's ids are time-ordered (UUIDv7) and all begin
// `01`, so their first digits would crowd every record into one key. Each key is `{id: day}`, the
// day a UTC day number. A Local Scene is never removed, so it has none. A StashDB Scene has one on
// the whole of StashDB too, where nothing is removed for it, so a narrowing keeps what was opened
// within the Rolling window before it (#68).
//
// **Cost:** a Scene already noted today is read and not written again, so a Viewer's many Range
// requests of one stream or a list's screenshots write a key once a day at most. A key holds at most
// `SEEN_A_KEY` Scenes (~50 bytes each); a full one drops its oldest record first (a Touched Scene
// needs none, and an untouched one so old is past most Rolling windows).

import type { Host } from "../host.ts";
import { sourceOfId } from "../catalogue/scene-id.ts";
import { fnvBucket } from "../local/store.ts";
import { putMakingRoom } from "../playback/store.ts";
import { readJSON } from "../storage.ts";

const DAY_MS = 86_400_000;
/** Records one key holds at most. */
export const SEEN_A_KEY = 1_000;

/** The UTC day number of a time. */
export const dayOf = (ms: number): number => Math.floor(ms / DAY_MS);

/** One of 256 keys by an FNV-1a hash of the whole id, never its first digits (UUIDv7 ids share them). */
const seenKey = (id: string) => `scope/seen/${fnvBucket(id.toLowerCase())}`;

type Seen = Record<string, number>;

/** A key's records, its oldest dropped past `SEEN_A_KEY`. */
const newestOf = (seen: Seen): Seen => Object.fromEntries(Object.entries(seen).sort((a, b) => b[1] - a[1]).slice(0, SEEN_A_KEY));

/** Notes these Scenes looked up or opened on the day of `now`. A storage failure is skipped: a record is a hint, never a Viewer's answer. */
export async function noteLookedUp(host: Pick<Host, "kv" | "settings">, ids: string[], now = Date.now()): Promise<void> {
  const day = dayOf(now);
  const byKey = new Map<string, string[]>();
  for (const id of ids) if (sourceOfId(id) === "theporndb" || sourceOfId(id) === "stashdb") byKey.set(seenKey(id), [...(byKey.get(seenKey(id)) ?? []), id]);
  for (const [key, group] of byKey) {
    try {
      const seen = (await readJSON<Seen>(host.kv, key, (v) => typeof v === "object" && !Array.isArray(v))) ?? {};
      if (group.every((id) => seen[id] === day)) continue;
      for (const id of group) seen[id] = day;
      await host.kv.put(key, JSON.stringify(newestOf(seen)));
    } catch {
      // Storage full or failing: the Scene keeps its older record, or none. Never room made for it
      // at the Releases' cost (`putMakingRoom`).
    }
  }
}

/**
 * A ThePornDB Scene Merged into a StashDB Scene (`theporndb/merge.ts`): the StashDB Scene's lookup
 * record becomes the later of the two. Throws when storage fails, unlike `noteLookedUp`, so the Merge
 * stops before the ThePornDB Scene is hidden and is tried again. The ThePornDB Scene's own record stays.
 */
export async function carryLookedUp(kv: Host["kv"], from: string, to: string): Promise<void> {
  const seenOn = lookupRecords(kv);
  const [had, has] = [await seenOn(from), await seenOn(to)];
  if (had === null || (has !== null && has >= had)) return;
  const raw = await kv.get(seenKey(to));
  await putMakingRoom(kv, seenKey(to), JSON.stringify(newestOf({ ...(raw ? (JSON.parse(raw) as Seen) : {}), [to]: had })));
}

/** The day this Scene was last looked up or opened, or null. */
export async function lookedUpOn(host: Pick<Host, "kv">, id: string): Promise<number | null> {
  const seen = await readJSON<Seen>(host.kv, seenKey(id), (v) => typeof v === "object" && !Array.isArray(v));
  return seen?.[id] ?? null;
}

/**
 * Each Scene's last day looked up or opened, or null, each key read once however many Scenes share
 * it: the removal task asks it for a page of 1,000. A key that cannot be read throws, so nothing is
 * removed for want of its records.
 */
export function lookupRecords(kv: Pick<Host["kv"], "get">): (id: string) => Promise<number | null> {
  const keys = new Map<string, Promise<Seen>>();
  const read = async (key: string): Promise<Seen> => {
    const raw = await kv.get(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Seen) : {};
  };
  return async (id) => {
    const key = seenKey(id);
    if (!keys.has(key)) keys.set(key, read(key));
    const day = (await keys.get(key)!)[id];
    return typeof day === "number" ? day : null;
  };
}
