// Performers with no Scene in the library are hidden from the Performers screen (2026-11-27).
//
// The `performer` kind holds every StashDB Performer of the genders the lists show, and StashDB's
// `scene_count` counts all its Scenes, not those the catalogue keeps. On live, 9,657 of 70,528 had
// no Scene in the library (9,506 none on StashDB at all, 151 whose Scenes the filters leave out),
// so their page opened empty. Each Performer item now carries `inLibrary`: "no" when no library
// Scene names them, "yes" (or absent) otherwise. The screen leaves out "no"
// (`stash/performer-catalogue.ts`); a Performer's own page still opens.
//
// **Kept in step with the Scenes** (the owner's choice, 2026-11-27):
// - The hidden Performers' ids are kept (`performers/hidden`, about 360 KB). Each Scene write of
//   the catalogue job looks its Performers up there and queues any hidden one (`performers/unhide`);
//   the Performers update shows them again on its next run, read from StashDB, a few a call.
// - A Performer written by an import or sync is hidden when StashDB counts no Scenes for them or
//   they are hidden already; anyone else is shown.
// - Losing a last Scene is not followed: that needs every Performer's count kept on every
//   catalogue call. **The full check** finds them: it walks the library's own Scene items with
//   `kinds.items` (1,000 a page; about 30 minutes for 992,000 on live), collecting their
//   `performerIds`, then the Performer items, rewriting only those whose mark changed, as read back
//   (no StashDB requests). It runs first, after every walk of all Scenes (an import, a filter
//   change, a rewrite), and otherwise every `FULL_CHECK_DAYS`.

import type { Host, KindItemInput } from "../host.ts";
import type { StashDB, StashPerformer } from "../stashdb/client.ts";
import { instanceMemory } from "../instance-memory.ts";
import { n } from "../numbers.ts";

const SCENE_KIND = "scene";
export const PRESENCE_FIELD = "inLibrary";
export const HIDDEN_KEY = "performers/hidden";
export const UNHIDE_KEY = "performers/unhide";
const PRESENT_KEY = "performers/present";
const PRESENT_NEXT_KEY = "performers/present-next";
const HIDDEN_NEXT_KEY = "performers/hidden-next";
/** The full check runs at least this often. */
export const FULL_CHECK_DAYS = 30;
/** Time one call spends walking, well within the 30 s a call has. */
export const PRESENCE_BUDGET_MS = 12_000;
/** Items per `kinds.items` page (Ether's most). */
export const PRESENCE_PAGE = 1000;
/** Performers rewritten a call by the full check, at most, and a write's size (see `WRITE_CHUNK`, performers.ts). */
export const PRESENCE_WRITES_PER_CALL = 200;
export const PRESENCE_CHUNK = 10;
/** Hidden Performers shown again a call (one StashDB request each). */
export const UNHIDE_PER_CALL = 5;
/** Performers waiting to be shown again, at most. */
export const UNHIDE_MAX = 5000;

export interface PresenceState {
  stage: "scenes" | "performers";
  cursor: string;
  /** Items of the page at `cursor` already handled (the performer stage stops within a page). */
  skip?: number;
  startedAt: number;
  /** Performers whose mark changed so far. */
  marked: number;
}

const cacheOf = instanceMemory(() => new Map<string, { raw: string; set: Set<string> }>());

async function readSet(host: Host, key: string): Promise<Set<string> | null> {
  const raw = await Promise.resolve(host.kv.get(key)).catch(() => null);
  if (!raw) return null;
  const cache = cacheOf(host);
  const kept = cache.get(key);
  if (kept && kept.raw === raw) return kept.set;
  try {
    const set = new Set(JSON.parse(raw) as string[]);
    cache.set(key, { raw, set });
    return set;
  } catch {
    return null;
  }
}

async function writeSet(host: Host, key: string, set: Iterable<string>): Promise<void> {
  await host.kv.put(key, JSON.stringify([...set]));
}

/** The hidden Performers; null before the first full check (or the first one StashDB counts no Scenes for). */
export const readHidden = (host: Host) => readSet(host, HIDDEN_KEY);

/** A Performer's mark as written by an import or sync: hidden with no Scenes on StashDB, or hidden already. */
export function presenceOf(id: string, sceneCount: number | null | undefined, hidden: Set<string> | null): "no" | undefined {
  return sceneCount === 0 || hidden?.has(id) ? "no" : undefined;
}

/** Adds Performers written as hidden by an import or sync to the hidden list. */
export async function noteHidden(host: Host, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const hidden = new Set((await readHidden(host)) ?? []);
  const before = hidden.size;
  for (const id of ids) hidden.add(id);
  if (hidden.size !== before) await writeSet(host, HIDDEN_KEY, hidden);
}

/** The catalogue job wrote these Scenes: queue their hidden Performers to be shown again. */
export async function noteScenePerformers(host: Host, items: KindItemInput[]): Promise<void> {
  const hidden = await readHidden(host);
  if (!hidden || hidden.size === 0) return;
  const found = new Set<string>();
  for (const item of items) {
    const ids = (item.fields as Record<string, unknown> | undefined)?.performerIds;
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string" && hidden.has(id)) found.add(id);
  }
  if (found.size === 0) return;
  const queue = new Set((await readSet(host, UNHIDE_KEY)) ?? []);
  const before = queue.size;
  for (const id of found) if (queue.size < UNHIDE_MAX) queue.add(id);
  if (queue.size !== before) await writeSet(host, UNHIDE_KEY, queue);
}

/** Whether any hidden Performer waits to be shown again. */
export async function unhideWaiting(host: Host): Promise<boolean> {
  return ((await readSet(host, UNHIDE_KEY))?.size ?? 0) > 0;
}

/** A Performer to show again whose read or write keeps failing is tried this often, then left hidden. */
export const UNHIDE_TRIES = 5;
const UNHIDE_TRIES_KEY = "performers/unhide-tries";

/** A thrown value's text. */
export const errorText = (caught: unknown): string => (caught instanceof Error ? caught.message : String(caught));
/** Whether a host call or request ran out of time (Ether's deadline, a fetch's timeout). */
export const ranOutOfTime = (caught: unknown): boolean => /deadline|timed? ?out/i.test(errorText(caught));

/** A Performer left hidden, and why. */
export interface PassedOver {
  id: string;
  why: string;
}

/**
 * Shows queued Performers again, up to `UNHIDE_PER_CALL` a call: each read from StashDB, then all
 * written in one `kinds.upsert` with the import's own item (`build`), marked in the library. One
 * Performer never holds the rest (live, 2026-12-06: every read of one timed out):
 * - a read that runs out of time ends the reading for this call, and that Performer goes to the
 *   back of the queue; any other read error throws (StashDB itself is failing: the run ends);
 * - a write that fails is made again one Performer at a time, so the failure is that Performer's;
 * - a Performer whose read or write has failed `UNHIDE_TRIES` times is left hidden and returned in
 *   `passedOver`. A write that ran out of time may still have landed; the full check
 *   (`presenceStep`) puts its mark and the hidden list back in step.
 */
export async function unhideStep(host: Host, db: StashDB, kind: string, build: (p: StashPerformer) => KindItemInput): Promise<{ shown: number; left: number; passedOver: PassedOver[] }> {
  const queue = [...((await readSet(host, UNHIDE_KEY)) ?? [])];
  if (queue.length === 0) return { shown: 0, left: 0, passedOver: [] };
  const tries = await readTries(host);
  const triesBefore = JSON.stringify(tries);
  /** Off the queue: shown, gone from StashDB, or passed over. */
  const settled = new Set<string>();
  const passedOver: PassedOver[] = [];
  const retry: string[] = [];
  const failed = (id: string, caught: unknown) => {
    const n = (tries[id] ?? 0) + 1;
    delete tries[id];
    settled.add(id);
    if (n >= UNHIDE_TRIES) passedOver.push({ id, why: errorText(caught) });
    else {
      tries[id] = n;
      settled.delete(id);
      retry.push(id);
    }
  };
  const read: { id: string; item: KindItemInput }[] = [];
  for (const id of queue.slice(0, UNHIDE_PER_CALL)) {
    let p: StashPerformer | null;
    try {
      p = await db.performer(id);
    } catch (caught) {
      if (!ranOutOfTime(caught)) throw caught;
      failed(id, caught);
      break;
    }
    if (!p) {
      settled.add(id);
      delete tries[id];
      continue;
    }
    const item = build(p);
    read.push({ id, item: { ...item, fields: { ...(item.fields ?? {}), [PRESENCE_FIELD]: "yes" } } });
  }
  const shownIds: string[] = [];
  const kinds = host.kinds;
  if (kinds && read.length > 0) {
    try {
      await kinds.upsert(kind, read.map((r) => r.item));
      shownIds.push(...read.map((r) => r.id));
    } catch {
      for (const r of read) {
        try {
          await kinds.upsert(kind, [r.item]);
          shownIds.push(r.id);
        } catch (caught) {
          failed(r.id, caught);
        }
      }
    }
  }
  for (const id of shownIds) {
    settled.add(id);
    delete tries[id];
  }
  if (shownIds.length > 0) {
    const hidden = new Set((await readHidden(host)) ?? []);
    for (const id of shownIds) hidden.delete(id);
    await writeSet(host, HIDDEN_KEY, hidden);
  }
  const left = [...queue.filter((id) => !settled.has(id) && !retry.includes(id)), ...retry];
  if (left.length > 0) await writeSet(host, UNHIDE_KEY, left);
  else await Promise.resolve(host.kv.delete(UNHIDE_KEY)).catch(() => undefined);
  if (left.length === 0 || Object.keys(tries).length === 0) await Promise.resolve(host.kv.delete(UNHIDE_TRIES_KEY)).catch(() => undefined);
  else if (JSON.stringify(tries) !== triesBefore) await host.kv.put(UNHIDE_TRIES_KEY, JSON.stringify(tries));
  return { shown: shownIds.length, left: left.length, passedOver };
}

async function readTries(host: Host): Promise<Record<string, number>> {
  try {
    const raw = await host.kv.get(UNHIDE_TRIES_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** Whether the full check is due: under way, never run, after a walk of every Scene, or `FULL_CHECK_DAYS` old. */
export function fullCheckDue(presence: PresenceState | undefined, presenceAt: number | undefined, fullFinished: string | undefined, now: number): boolean {
  if (presence) return true;
  if (!presenceAt) return true;
  const full = fullFinished ? Date.parse(fullFinished) : NaN;
  if (Number.isFinite(full) && full > presenceAt) return true;
  return now - presenceAt >= FULL_CHECK_DAYS * 86_400_000;
}

const marked = (item: KindItemInput) => (item.fields as Record<string, unknown> | undefined)?.[PRESENCE_FIELD];

/** The item as read back, with its mark set; Ether's own read-only parts left out. */
function remarked(item: KindItemInput & { unavailable?: unknown; etag?: unknown }, mark: "yes" | "no"): KindItemInput {
  const { unavailable: _u, etag: _e, ...rest } = item;
  return { ...rest, fields: { ...(item.fields ?? {}), [PRESENCE_FIELD]: mark } };
}

export interface PresenceStep {
  state: PresenceState | null;
  progress: string;
  /** With a check that finished: how many Performers it showed or hid. */
  marked?: number;
}

/**
 * One call of the full check. Returns the state to keep (null when it finished) and what it did.
 * `clock` and `budgetMs` for tests.
 */
export async function presenceStep(host: Host, kind: string, state: PresenceState | null, now: number, clock: () => number = Date.now, budgetMs = PRESENCE_BUDGET_MS): Promise<PresenceStep> {
  const kinds = host.kinds;
  if (!kinds) return { state: null, progress: "Checking Performers against the Catalogue needs the kinds service." };
  let s: PresenceState = state ?? { stage: "scenes", cursor: "", startedAt: now, marked: 0 };
  const t0 = clock();

  if (s.stage === "scenes") {
    const found = new Set<string>(s.cursor ? ((await readSet(host, PRESENT_NEXT_KEY)) ?? []) : []);
    let done = false;
    let cursor = s.cursor;
    do {
      const page = await kinds.items(SCENE_KIND, cursor, PRESENCE_PAGE);
      for (const item of page.items) {
        const ids = (item.fields as Record<string, unknown> | undefined)?.performerIds;
        if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string" && id) found.add(id);
      }
      if (!page.nextCursor || page.items.length === 0) done = true;
      else cursor = page.nextCursor;
    } while (!done && clock() - t0 < budgetMs);
    if (!done) {
      await writeSet(host, PRESENT_NEXT_KEY, found);
      return { state: { ...s, cursor }, progress: `Finding the Performers in the Catalogue: ${n(found.size)} so far.` };
    }
    await writeSet(host, PRESENT_KEY, found);
    await Promise.resolve(host.kv.delete(PRESENT_NEXT_KEY)).catch(() => undefined);
    await Promise.resolve(host.kv.delete(HIDDEN_NEXT_KEY)).catch(() => undefined);
    s = { ...s, stage: "performers", cursor: "", skip: 0 };
    return { state: s, progress: `${n(found.size)} Performers have Scenes in the Catalogue; marking the rest.` };
  }

  const present = await readSet(host, PRESENT_KEY);
  if (!present) return { state: null, progress: "The Performers in the Catalogue were not found; checking again next time." };
  const hiddenNext = new Set(s.cursor || s.skip ? ((await readSet(host, HIDDEN_NEXT_KEY)) ?? []) : []);
  let cursor = s.cursor;
  let skip = s.skip ?? 0;
  let writes = 0;
  let pending: KindItemInput[] = [];
  const flush = async () => {
    if (pending.length === 0) return;
    await kinds.upsert(kind, pending);
    writes += pending.length;
    s.marked += pending.length;
    pending = [];
  };
  const pause = async (next: PresenceState) => {
    await writeSet(host, HIDDEN_NEXT_KEY, hiddenNext);
    return { state: next, progress: `Hiding Performers with no Scene in the Catalogue: ${n(s.marked)} changed so far.` };
  };
  for (;;) {
    const page = await kinds.items(kind, cursor, PRESENCE_PAGE);
    let i = skip;
    for (; i < page.items.length; i++) {
      if (writes + pending.length >= PRESENCE_WRITES_PER_CALL || clock() - t0 >= budgetMs) break;
      const item = page.items[i]!;
      // The library decides: StashDB's count can be stale (9 on live counted none but had Scenes here).
      const want = present.has(item.id) ? "yes" : "no";
      if (want === "no") hiddenNext.add(item.id);
      const has = marked(item);
      // Absent reads as in the library, so the 60,000 who are need no write.
      if (want === "no" ? has !== "no" : has === "no") pending.push(remarked(item, want));
      if (pending.length >= PRESENCE_CHUNK) await flush();
    }
    await flush();
    if (i < page.items.length) return pause({ ...s, cursor, skip: i });
    if (!page.nextCursor || page.items.length === 0) {
      await writeSet(host, HIDDEN_KEY, hiddenNext);
      for (const key of [PRESENT_KEY, HIDDEN_NEXT_KEY]) await Promise.resolve(host.kv.delete(key)).catch(() => undefined);
      return { state: null, progress: `Performers checked against the Catalogue: ${n(s.marked)} changed; ${n(hiddenNext.size)} hidden.`, marked: s.marked };
    }
    cursor = page.nextCursor;
    skip = 0;
    if (clock() - t0 >= budgetMs) return pause({ ...s, cursor, skip: 0 });
  }
}

/** Forget the parsed sets (tests). */
