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
// **A page's Scenes** go together into one key, `scope/seen/page/<2 hex>` by its first Scene's hash, as
// Ether runs a plugin's calls one after another: a page of 40 would take 40 reads and 40 writes. So a
// Scene's last day is the latest of its own key's and any page's: the removal task reads them all.
//
// **Cost:** a Scene already noted today is read and not written again, so a Viewer's many Range
// requests of one stream or a list's screenshots write a key once a day at most. A key holds at most
// `SEEN_A_KEY` Scenes (~50 bytes each); a full one drops its oldest record first (a Touched Scene
// needs none, and an untouched one so old is past most Rolling windows).

import type { Host } from "../host.ts";
import { sourceOfId } from "../catalogue/scene-id.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import { fnvBucket } from "../local/store.ts";

const DAY_MS = 86_400_000;
/** Records one key holds at most. */
export const SEEN_A_KEY = 1_000;

/** The UTC day number of a time. */
export const dayOf = (ms: number): number => Math.floor(ms / DAY_MS);

/** One of 256 keys by an FNV-1a hash of the whole id, never its first digits (UUIDv7 ids share them). */
const seenKey = (id: string) => `scope/seen/${fnvBucket(id.toLowerCase())}`;
const PAGES = "scope/seen/page/";
/** Scenes noted at once that go in their own keys, at most: more are a page's, this many a key's write. */
const FEW = 4;
const A_PAGE = 500;

type Seen = Record<string, number>;
const seenKept = kvRecords<Seen>(isKeyed, () => ({}));
/** The same, as a Viewer's lookup writes them. */
const lookedUp = kvRecords<Seen>(isKeyed, () => ({}), { takesNoRoom: true });

/** A key's records, its oldest dropped past `SEEN_A_KEY`. */
const newestOf = (seen: Seen): Seen => Object.fromEntries(Object.entries(seen).sort((a, b) => b[1] - a[1]).slice(0, SEEN_A_KEY));

/** Notes these Scenes looked up or opened on the day of `now`. A storage failure is skipped: a record is a hint, never a Viewer's answer. */
export async function noteLookedUp(host: Pick<Host, "kv" | "settings">, ids: string[], now = Date.now()): Promise<void> {
  const day = dayOf(now);
  const byKey = new Map<string, string[]>();
  const noted = [...new Set(ids)].filter((id) => sourceOfId(id) === "theporndb" || sourceOfId(id) === "stashdb");
  const into = (key: string, some: string[]) => byKey.set(key, [...(byKey.get(key) ?? []), ...some]);
  if (noted.length <= FEW) for (const id of noted) into(seenKey(id), [id]);
  else for (let i = 0; i < noted.length; i += A_PAGE) into(PAGES + fnvBucket(noted[i]!.toLowerCase()), noted.slice(i, i + A_PAGE));
  for (const [key, group] of byKey) {
    try {
      await lookedUp.change(host.kv, key, (seen) => (group.every((id) => seen[id] === day) ? null : newestOf({ ...seen, ...Object.fromEntries(group.map((id) => [id, day])) })));
    } catch {
      // Storage full or failing: the Scene keeps its older record, or none, and the key's others
      // theirs. Never room made for it at the Releases' cost (`takesNoRoom`).
    }
  }
}

/**
 * A ThePornDB Scene Merged into a StashDB Scene (`theporndb/merge.ts`): the StashDB Scene's lookup
 * record becomes the later of the two. Throws when storage fails, unlike `noteLookedUp`, so the Merge
 * stops before the ThePornDB Scene is hidden and is tried again. The ThePornDB Scene's own record stays,
 * and a page's, not read here, counts too: the removal task asks it of every Scene Merged into another.
 */
export async function carryLookedUp(kv: Host["kv"], from: string, to: string): Promise<void> {
  const [had, has] = [(await seenKept.read(kv, seenKey(from)))[from], (await seenKept.read(kv, seenKey(to)))[to]];
  if (typeof had !== "number" || (has !== undefined && has >= had)) return;
  await seenKept.change(kv, seenKey(to), (seen) => newestOf({ ...seen, [to]: had }));
}

/** The day this Scene was last looked up or opened, or null. Throws when storage fails. */
export const lookedUpOn = (host: Pick<Host, "kv">, id: string): Promise<number | null> => lookupRecords(host.kv)(id);

/**
 * Each Scene's last day looked up or opened, or null, each key read once however many Scenes share
 * it, and the pages' keys once in all: the removal task asks it for a page of 1,000. A key that
 * cannot be read throws, so nothing is removed for want of its records.
 */
export function lookupRecords(kv: Pick<Host["kv"], "get" | "list">): (id: string) => Promise<number | null> {
  const keys = new Map<string, Promise<Seen>>();
  let pages: Promise<Map<string, number>> | undefined;
  const readPages = async () => {
    const latest = new Map<string, number>();
    for (const key of (await kv.list(PAGES)) ?? []) for (const [id, day] of Object.entries(await seenKept.read(kv, key))) if (typeof day === "number" && day > (latest.get(id) ?? -Infinity)) latest.set(id, day);
    return latest;
  };
  return async (id) => {
    const key = seenKey(id);
    if (!keys.has(key)) keys.set(key, seenKept.read(kv, key));
    const own = (await keys.get(key)!)[id];
    const inPage = (await (pages ??= readPages())).get(id);
    const days = [own, inPage].filter((day) => typeof day === "number");
    return days.length > 0 ? Math.max(...days) : null;
  };
}
