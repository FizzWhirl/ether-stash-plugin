// The prewarm queue: new Scenes from Viewers' favourite Performers and Studios, and new Scenes a
// Viewer's own saved filter lists (`prewarm-filters.ts`), waiting to have their Releases found
// before anyone presses Play (`prewarm.ts` does the finding). Groups' Scenes join it too
// (`queueItemsForPrewarm`).
//
// **Filled by the catalogue job** (`catalogue/job.ts`), and for ThePornDB by its keep when a sync,
// ThePornDB's Recent days or the feed bring Scenes (`theporndb/keep.ts`, `newScenes`),
// each of which already holds each Scene it writes:
// its StashDB Performer and Studio ids, its release date and its Available flag. So queueing costs
// one small read per sync call, plus the Viewers' favourites and saved filters only when a page
// brings a new Scene released lately. Favourites' Scenes go first, then the filters', in the room
// the sync has left (`PREWARM_PER_SYNC`); the prewarm job's daily limit covers both.
//
// **Three keys, each with one writer**, because the catalogue job and the prewarm job run at the
// same time on different instances and a read-change-write of a shared key would lose entries:
//
// | Key | Written by | What |
// |---|---|---|
// | `prewarm/queue` | catalogue job | the queued Scene ids, oldest first (at most `PREWARM_QUEUE_MAX`) |
// | `prewarm/items/<scene id>` | catalogue job (adds, refreshes), prewarm job (deletes when done) | the Scene's item as last written to Ether, which the prepare machinery needs (Ether has no get-by-id) |
// | `prewarm/state` | prewarm job | the ids it finished (the catalogue drops them from the queue), counts, the Scene in hand, the retry schedule |
//
// **Retries.** A Scene that finished with nothing to play yet (its releases reach the indexers days
// after StashDB adds it) is tried again `PREWARM_RETRY_AFTER_MS` after its first try, then dropped.
// The schedule lives in `prewarm/state` (`retries`), and the Scene's `prewarm/items/<id>` is kept
// until its last try, since a try writes the whole item back to Ether.

import type { KindItemInput, KvService } from "../host.ts";
import type { StashScene } from "../stashdb/client.ts";
import { allFavourites } from "../stash/viewer-state.ts";
import type { SavedFilterCheck } from "./prewarm-filters.ts";

/** Only Scenes released this recently are prewarmed: new Scenes are the ones people go looking for. */
export const PREWARM_RELEASED_WITHIN_MS = 90 * 24 * 60 * 60 * 1000;
/** A release date this far ahead still counts (StashDB dates are days; time zones differ). */
const RELEASE_DATE_SLACK_MS = 24 * 60 * 60 * 1000;
/** At most this many Scenes queued by one catalogue run (one hourly sync). */
export const PREWARM_PER_SYNC = 30;
/** At most this many Scenes waiting; past it the oldest are dropped. */
export const PREWARM_QUEUE_MAX = 200;
/**
 * Scenes the prewarm job starts on in one UTC day. Its searches ask no indexer
 * (`prewarm.ts`); each may spend Usenet and debrid checks, which 40 keeps to a share of the day's,
 * whatever a busy day brings. The rest wait for the next day.
 */
export const PREWARM_PER_DAY = 40;

/** The UTC day of `now`, `YYYY-MM-DD`. */
export const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

/** The owner's setting for Scenes a day (`prewarmPerDay`), `PREWARM_PER_DAY` when unset; 0 means no limit. */
export const PREWARM_DAY_SETTING = "prewarmPerDay";

export async function prewarmPerDay(host: { settings?: { get(): Record<string, unknown> | Promise<Record<string, unknown>> } }): Promise<number> {
  let raw: unknown;
  try {
    raw = (await host.settings?.get())?.[PREWARM_DAY_SETTING];
  } catch {
    raw = undefined;
  }
  const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : PREWARM_PER_DAY;
}

/** Whether today's Scenes (`limit` a day; 0 means no limit) have been started. */
export function dayIsFull(state: PrewarmState, now: number, limit: number = PREWARM_PER_DAY): boolean {
  return limit > 0 && state.today?.day === utcDay(now) && state.today.started >= limit;
}
/** A Scene with nothing to play yet is tried again this long after its first try (each once), then dropped. */
export const PREWARM_RETRY_AFTER_MS: readonly number[] = [12, 24, 72].map((h) => h * 60 * 60 * 1000);
/** At most this many Scenes wait for a retry; past it the oldest first tries are dropped, with their items. */
export const PREWARM_RETRIES_MAX = 200;
/** Finished ids the prewarm job remembers (more than the queue holds, so none is queued twice). */
export const PREWARM_DONE_MAX = 2 * PREWARM_QUEUE_MAX;

export const QUEUE_KEY = "prewarm/queue";
export const STATE_KEY = "prewarm/state";
export const ITEM_PREFIX = "prewarm/items/";

export interface PrewarmQueue {
  version: 1;
  /** Oldest first. */
  ids: string[];
}

/** What the prewarm job keeps between calls. */
export interface PrewarmState {
  version: 1;
  /** Ids finished (prepared, skipped or given up), newest last, at most `PREWARM_DONE_MAX`. */
  done: string[];
  /** Scenes the job left with a Release that plays now, since the add-on was installed. */
  prewarmed: number;
  /** Scenes searched with nothing that plays now. */
  nothing: number;
  /** Scenes skipped: already prepared, searched lately, gone, or given up on. */
  skipped: number;
  /** The Scene in hand. */
  current?: PreparedCurrent;
  /** The Scene in hand when a Viewer opened another, taken up again once that one is done. */
  aside?: PreparedCurrent;
  /** Scenes with nothing to play yet, to be tried again (`PREWARM_RETRY_AFTER_MS`), at most `PREWARM_RETRIES_MAX`. */
  retries?: PrewarmRetry[];
  /** Scenes a Viewer opened (`asked.ts`) with nothing found, and when (ms): not looked for again within the hour. */
  askedNothing?: Record<string, number>;
  /** Scenes started today (UTC day `YYYY-MM-DD`), against `PREWARM_PER_DAY`. */
  today?: { day: string; started: number };
}

/** The Scene in hand and when Prepared ahead started on it (ms); `retry` when it is a retry (1-based). */
export interface PreparedCurrent {
  id: string;
  startedAt: number;
  retry?: number;
  asked?: boolean;
  /** Set aside for a Scene a Viewer opened, at this time (ms). */
  asideAt?: number;
}

/** A Scene waiting to be tried again. */
export interface PrewarmRetry {
  id: string;
  /** When it was first tried (ms): its retries count from here. */
  firstAt: number;
  /** Retries made so far (0 after the first try). */
  retried: number;
  /** When the next retry is due (ms). */
  dueAt: number;
}

/** A queued Scene: its item, and when it was queued (ms). */
export interface QueuedItem {
  queuedAt: number;
  item: KindItemInput;
}

async function readJSON<T>(kv: KvService, key: string): Promise<T | null> {
  try {
    const raw = await kv.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export async function readQueue(kv: KvService): Promise<PrewarmQueue> {
  const q = await readJSON<PrewarmQueue>(kv, QUEUE_KEY);
  return q?.version === 1 && Array.isArray(q.ids) ? q : { version: 1, ids: [] };
}

export function emptyPrewarmState(): PrewarmState {
  return { version: 1, done: [], prewarmed: 0, nothing: 0, skipped: 0 };
}

export async function readPrewarmState(kv: KvService): Promise<PrewarmState> {
  const s = await readJSON<PrewarmState>(kv, STATE_KEY);
  return s?.version === 1 && Array.isArray(s.done) ? s : emptyPrewarmState();
}

export async function readQueued(kv: KvService, id: string): Promise<QueuedItem | null> {
  const q = await readJSON<QueuedItem>(kv, ITEM_PREFIX + id);
  return q && q.item?.id === id ? q : null;
}

/** The queued ids the prewarm job has not finished, oldest first. */
export function waiting(queue: PrewarmQueue, state: PrewarmState): string[] {
  const done = new Set(state.done);
  return queue.ids.filter((id) => !done.has(id));
}

/** The retries due at `now`, earliest first. */
export function dueRetries(state: PrewarmState, now: number): PrewarmRetry[] {
  return (state.retries ?? []).filter((r) => r.dueAt <= now).sort((a, b) => a.dueAt - b.dueAt);
}

/** How many Scenes wait to be prewarmed, and how many wait for a retry (for the owner's Test message). */
export async function waitingCount(kv: KvService): Promise<{ waiting: number; retries: number }> {
  const state = await readPrewarmState(kv);
  return { waiting: waiting(await readQueue(kv), state).length, retries: state.retries?.length ?? 0 };
}

/** Whether a Scene released at `released` (Unix seconds) counts as new at `now` (ms). */
export function releasedLately(released: number | undefined, now: number): boolean {
  if (released === undefined) return false;
  const at = released * 1000;
  return at <= now + RELEASE_DATE_SLACK_MS && now - at <= PREWARM_RELEASED_WITHIN_MS;
}

/** Whether a Scene's own Studio (not its parent, #151) or one of its Performers is a favourite. */
export function fromFavourites(scene: StashScene, favourites: { performer: Set<string>; studio: Set<string> }): boolean {
  if (scene.studio && favourites.studio.has(scene.studio.id)) return true;
  return scene.performers.some(({ performer }) => favourites.performer.has(performer.id));
}

/** A Scene the catalogue just wrote: StashDB's record and the item as Ether now holds it. */
export interface WrittenScene {
  scene: StashScene;
  item: KindItemInput;
  /** StashDB created it since the last sync: new to the library, not an update. */
  isNew: boolean;
}

/** At most this many of one Group page's Scenes are queued at once. */
export const PREWARM_PER_GROUP_PAGE = 10;

/**
 * Queue Scenes a Group shows (2026-11-23): StashFlow listed them, so someone is likely to press
 * Play on one. Those not Available, not queued, not finished and not given up on join the end of
 * the queue, at most `room` (new Scenes from favourites, queued by the sync, still go first in
 * the order they came). Answers how many were queued. Never throws: prewarming is extra.
 */
export async function queueItemsForPrewarm(kv: KvService, items: KindItemInput[], now: number, room = PREWARM_PER_GROUP_PAGE): Promise<number> {
  try {
    const candidates = items.filter((i) => (i.fields as { availability?: string } | undefined)?.availability !== "yes");
    if (candidates.length === 0) return 0;
    const [queue, state] = await Promise.all([readQueue(kv), readPrewarmState(kv)]);
    const skip = new Set([...queue.ids, ...state.done, ...(state.retries ?? []).map((r) => r.id)]);
    const fresh = candidates.filter((i) => !skip.has(i.id)).slice(0, room);
    if (fresh.length === 0) return 0;
    if (queue.ids.length + fresh.length > PREWARM_QUEUE_MAX) return 0;
    for (const item of fresh) await kv.put(ITEM_PREFIX + item.id, JSON.stringify({ queuedAt: now, item } satisfies QueuedItem));
    await kv.put(QUEUE_KEY, JSON.stringify({ version: 1, ids: [...queue.ids, ...fresh.map((i) => i.id)] } satisfies PrewarmQueue));
    return fresh.length;
  } catch {
    return 0;
  }
}

/**
 * The catalogue's part, once per page of a sync: queue new Scenes released lately from favourite
 * Performers and Studios, then those `savedFilters` says a Viewer's saved filter lists (at most
 * `room` in all), and refresh the stored item of any queued Scene the page
 * wrote again (Ether replaces every field on a write, so the prewarm job must write back the item
 * as it is now). Returns how many were queued. Never throws: prewarming is extra.
 */
export async function queueForPrewarm(kv: KvService, written: WrittenScene[], room: number, now: number, savedFilters?: SavedFilterCheck): Promise<number> {
  try {
    const candidates = room > 0
      ? written.filter((w) => w.isNew && w.item.fields?.availability !== "yes" && releasedLately(w.item.released, now))
      : [];
    const queue = await readQueue(kv);
    const queued = new Set(queue.ids);
    // The state (finished ids, retries) is read only for a page with a Scene released lately: only
    // those can be queued or waiting for a retry, and most sync pages bring none.
    const recent = written.some((w) => releasedLately(w.item.released, now));
    const state = recent ? await readPrewarmState(kv) : emptyPrewarmState();
    const retrying = new Set((state.retries ?? []).map((r) => r.id));
    // Ids already queued or waiting for a retry, written again by this page: keep their stored item current.
    for (const w of written) {
      if ((queued.has(w.item.id) || retrying.has(w.item.id)) && (await kv.get(ITEM_PREFIX + w.item.id)) !== null) {
        await kv.put(ITEM_PREFIX + w.item.id, JSON.stringify({ queuedAt: now, item: w.item } satisfies QueuedItem));
      }
    }
    if (candidates.length === 0) return 0;
    const done = new Set(state.done);
    const open = candidates.filter((w) => !queued.has(w.item.id) && !done.has(w.item.id));
    if (open.length === 0) return 0;
    const favourites = await allFavourites(kv);
    const fresh = open.filter((w) => fromFavourites(w.scene, favourites)).slice(0, room);
    // Then what a Viewer's saved filter lists (`prewarm-filters.ts`), in the room left.
    const rest = open.filter((w) => !fresh.includes(w));
    if (savedFilters && fresh.length < room && rest.length > 0) {
      const listed = await savedFilters(rest).catch(() => new Set<string>());
      fresh.push(...rest.filter((w) => listed.has(w.item.id)).slice(0, room - fresh.length));
    }
    if (fresh.length === 0) return 0;
    for (const w of fresh) await kv.put(ITEM_PREFIX + w.item.id, JSON.stringify({ queuedAt: now, item: w.item } satisfies QueuedItem));
    // Finished ids leave the queue here, where it is written; the oldest go past the cap.
    const ids = [...queue.ids.filter((id) => !done.has(id)), ...fresh.map((w) => w.item.id)];
    const dropped = ids.length > PREWARM_QUEUE_MAX ? ids.splice(0, ids.length - PREWARM_QUEUE_MAX) : [];
    for (const id of dropped) await kv.delete(ITEM_PREFIX + id);
    await kv.put(QUEUE_KEY, JSON.stringify({ version: 1, ids } satisfies PrewarmQueue));
    return fresh.length - dropped.filter((id) => fresh.some((w) => w.item.id === id)).length;
  } catch {
    // Storage full or unreadable: these Scenes are found at Play instead.
    return 0;
  }
}
