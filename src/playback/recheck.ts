// Available Scenes rechecked in the background (2026-11-25).
//
// A Scene is Available while a stored Release starts at once (`startsNow`: a debrid-cached
// torrent, or an NZB Ether found complete). Nothing looked again until a Play failed: a torrent the debrid service had since dropped,
// or a file of the wrong length (Ether refuses one outside the Scene's running time), failed once in
// front of the Viewer before the Scene left StashFlow's Organized list. Measured on live: 3 of 60
// Available Scenes had no playable source on the first Play.
//
// **Each Available Scene once a week, on its own date** (2026-11-25, the owner's choice over a
// daily sweep): a Scene is due `RECHECK_EVERY_MS` after its last recheck (`recheckedAt`), or,
// before its first, after its Releases were found (a new search's record starts without a date).
// Scenes Available before the recheck began are spread over the week after its first call by their
// id, so they do not fall due together. Every 15 minutes one step of the recheck (a task of
// Background work, `work-tasks.ts`):
// - takes the Scenes made Available since the last call first (`prepared/recent`), then those a
//   Favourite's Pack made Available (`PACK_RECHECK_KEY`, `FRESH_PER_CALL` each), then the due
//   Scenes in the next `BUCKETS_PER_CALL` of the release store's 256 keys (all read every 21 h, so
//   a Scene is rechecked within a day of falling due), `DUE_PER_CALL` at most: those whose
//   Releases start at once, and those it rechecked before (`recheckedAt`) that no longer do, so a
//   Scene left marked Available with nothing that starts is corrected (play-tiers decision 30);
// - asks the debrid services which of their torrents they still hold, **one** `debrid_check` for
//   all of them (as a Play's revisit does, `refreshCached`), and stamps each Scene rechecked, each
//   key written once (`updateMany`);
// - checks a Scene's first ready torrent for its running time once per Release (`checkLength`,
//   `media.probe`: the file's headers, 10 s at most), `PROBES_PER_CALL` a call; the rest wait in
//   `probe` for the next calls;
// - and writes a Scene left with nothing that starts at once as not Available, `UNMARK_PER_CALL` a
//   call (a Pack Release whose Pack's blob is gone is dropped when read, so its Scene is one), and
//   drops its `recheckedAt`, so it is settled once. A read or write that fails for one Scene is
//   tried again next call, behind the others.
//
// **No Catalogue source is asked.** A Scene's running time and the item to write come from the item
// Ether holds (`heldSceneItem`), so a StashDB and a ThePornDB Scene are rechecked alike, whichever
// key is saved, and Recheck neither waits for ThePornDB's pace nor takes a turn of it. The item is
// written back as it is but for `availability`: a ThePornDB Scene's keeps the StashDB Tags and
// Performers it was paired with, a Merged one stays hidden, and a Scene the Catalogue no longer
// holds is not brought back.
//
// Usenet Releases are not rechecked: their articles and running time are checked when stored
// (`usenet.ts`), and checking again costs Ether's 20 checks a minute that Plays share. No search runs here: a Scene
// no longer Available is searched again when next played or prewarmed.

import { plural } from "../actions.ts";
import { countsSentence, endJobRun } from "../job-reply.ts";
import { kvRecords } from "../kv-records.ts";
import { readApiKey } from "../stashdb/key.ts";
import { readThePornDBKey } from "../theporndb/key.ts";
import { heldSceneItem } from "../catalogue/held-item.ts";
import type { Host } from "../host.ts";
import { settle } from "./availability.ts";
import { checkLength, lengthDone } from "./length-check.ts";
import { readPackQueue, readPrepared, RECHECK_KEY } from "./prepared.ts";

export { RECHECK_KEY } from "./prepared.ts";
import { checkDescriptors, debridTorrent, descriptorOnly, rank, refreshCached } from "./search.ts";
import { playsNow } from "./readiness.ts";
import { ReleaseStore, startsNow, type SceneReleases } from "./store.ts";

/** An Available Scene is rechecked this long after its last recheck. */
export const RECHECK_EVERY_MS = 7 * 24 * 3600_000;
/** Release-store keys read a call for due Scenes: all 256 in about 21 hours at a call every 15 minutes. */
export const BUCKETS_PER_CALL = 3;
/** Due Scenes rechecked a call, at most; the rest stay due for the key's next reading. */
export const DUE_PER_CALL = 60;
/** Running-time checks a call, at most (each up to 10 s). */
export const PROBES_PER_CALL = 6;
/**
 * Torrents known by Ether's descriptor alone asked about per call (`checkDescriptors`): each is a
 * torrent fetch through its indexer; the rest keep what they were last found until their next recheck.
 */
export const RECHECK_DESCRIPTORS = 6;
/** Newly Available Scenes taken a call, at most. */
export const FRESH_PER_CALL = 20;
/** Scenes waiting for a running-time check, at most. */
export const PROBE_QUEUE_MAX = 2000;
/** Scenes waiting to be written as not Available, at most. */
export const UNMARK_MAX = 1000;
/** Scenes settled as not Available a call, at most (a read of Ether's item and a write each); the rest wait. */
export const UNMARK_PER_CALL = 50;
/** How often the recheck is meant to run. */
export const RECHECK_PERIOD_MS = 15 * 60_000;
/** Wanted this long after the last call: a minute short of its period, so a want read late still keeps it. */
export const RECHECK_GAP_MS = RECHECK_PERIOD_MS - 60_000;

export interface RecheckCounts {
  /** Available Scenes looked at. */
  checked: number;
  /** Torrents the debrid services no longer hold. */
  dropped: number;
  /** Releases checked for their running time, and of those the wrong length. */
  probed: number;
  wrong: number;
  /** Scenes written as not Available. */
  unmarked: number;
}

export interface RecheckState {
  v: 1;
  /** The first call (ms): Scenes Available before it fall due over the week after it. */
  since?: number;
  /** The next release-store key to read (0–255). */
  next: number;
  /** The newest `prepared/recent` entry already taken (ms). */
  freshSeen: number;
  /** The last Pack-Matched Scene taken from their queue (`PackRecheckQueue.entries[].n`). */
  packSeen?: number;
  /** Scenes to write as not Available (a write failed, or the call ran out of room). */
  unmark: string[];
  /** Scenes whose first ready torrent waits for its running-time check, in turn. */
  probe?: string[];
  lastAt: number;
  /** This week's counts, and the last full week's. */
  cycle: RecheckCounts & { startedAt: number };
  last?: RecheckCounts & { startedAt: number; endedAt: number };
}

const zero = (): RecheckCounts => ({ checked: 0, dropped: 0, probed: 0, wrong: 0, unmarked: 0 });
const startState = (now: number): RecheckState => ({ v: 1, since: now, next: 0, freshSeen: now, unmark: [], lastAt: 0, cycle: { ...zero(), startedAt: now } });

/** Where in the week a Scene with no recheck yet falls due: a fraction of it from its id. */
export function spreadOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

/**
 * When an Available Scene is next due: a week after its last recheck; else a week after its
 * Releases were found (a search, or the Hint provider), which a new search's record starts
 * without a recheck date; else, for a Scene Available before the first call, its place in the
 * first week.
 */
export function dueAt(id: string, r: SceneReleases, since: number): number {
  if (r.recheckedAt !== undefined) return r.recheckedAt + RECHECK_EVERY_MS;
  const found = Math.max(r.checkedAt ?? 0, r.hintedAt ?? 0);
  if (found >= since) return found + RECHECK_EVERY_MS;
  return since + Math.round(spreadOf(id) * RECHECK_EVERY_MS);
}

const states = kvRecords<RecheckState | null>((s) => s?.v === 1, () => null);
/** Where Recheck is. Throws when storage fails: begun again, the Scenes to unmark and the place in the week would be lost. */
export async function readRecheck(host: Host, now = Date.now()): Promise<RecheckState> {
  const s = await states.read(host.kv, RECHECK_KEY);
  return s ? { ...s, since: s.since ?? now } : startState(now);
}

/** Whether either source's key is saved: with neither, Ether hides the add-on's Scenes, and there is nothing to recheck for. */
const anyKey = async (host: Host): Promise<boolean> => (await readApiKey(host)) !== null || (await readThePornDBKey(host)) !== null;

/** Wanted once the last call is `RECHECK_GAP_MS` old. */
export async function recheckWanted(host: Host, now = Date.now()): Promise<boolean> {
  if (!(await anyKey(host))) return false;
  const state = await readRecheck(host, now);
  return now - state.lastAt >= RECHECK_GAP_MS;
}

/** When the recheck next falls due; null with no key saved. */
export async function recheckDueAt(host: Host, now = Date.now()): Promise<number | null> {
  if (!(await anyKey(host))) return null;
  return (await readRecheck(host, now)).lastAt + RECHECK_GAP_MS;
}

/** Run now: the last call forgotten, so the recheck is due at once; false with no key saved. */
export async function runRecheckNow(host: Host, now = Date.now()): Promise<boolean> {
  if (!(await anyKey(host))) return false;
  const state = await readRecheck(host, now);
  await host.kv.put(RECHECK_KEY, JSON.stringify({ ...state, lastAt: 0 }));
  return true;
}

export interface RecheckStep {
  done: boolean;
  progress: string;
}

/** One call: the newly Available Scenes, then the next keys' due Scenes. */
export async function recheckStep(host: Host, now = Date.now()): Promise<RecheckStep> {
  const state = await readRecheck(host, now);
  const since = state.since ?? now;
  const store = new ReleaseStore(host);
  const counts = zero();

  // Newly Available first, then the next keys' due Scenes with something that plays now.
  const prepared = await readPrepared(host.kv).catch(() => ({ entries: [] as { id: string; at: number }[] }));
  const newer = prepared.entries.filter((e) => e.at > state.freshSeen).slice(-FRESH_PER_CALL);
  // Then the Scenes a Favourite's Pack made Available, in turn, ahead of the weekly due ones.
  const packs = (await readPackQueue(host)).entries.filter((e) => e.n > (state.packSeen ?? 0)).slice(0, FRESH_PER_CALL);
  const ids = new Map<string, boolean>([...newer, ...packs].map((e) => [e.id, true]));
  const taken = ids.size;
  const keys = Array.from({ length: BUCKETS_PER_CALL }, (_, i) => (state.next + i) % 256);
  for (const k of keys) {
    const raw = await Promise.resolve()
      .then(() => host.kv.get(`releases/${k.toString(16).padStart(2, "0")}`))
      .catch(() => null);
    if (!raw) continue;
    let bucket: Record<string, SceneReleases>;
    try {
      bucket = JSON.parse(raw) as Record<string, SceneReleases>;
    } catch {
      continue;
    }
    for (const [id, r] of Object.entries(bucket)) {
      if (ids.size - taken >= DUE_PER_CALL) break;
      // A record Recheck stamped was Available then (it stamps only those that start at once): one
      // that no longer starts is settled once, so a stale flag is corrected (play-tiers decision 30).
      if ((startsNow(r) || r.recheckedAt !== undefined) && !ids.has(id) && now >= dueAt(id, r, since)) ids.set(id, false);
    }
  }
  const records = new Map<string, SceneReleases>();
  /** Scenes whose Releases, opened, no longer start at once (a Pack's blob gone since): not Available any more. */
  const opened: string[] = [];
  for (const id of ids.keys()) {
    const r = await store.get(id).catch(() => null);
    if (r && startsNow(r)) records.set(id, r);
    else if (r) opened.push(id);
  }
  counts.checked = records.size;

  // One debrid check for every torrent (`refreshCached` sets each one's `cached`), and one
  // `release_files` for each known by Ether's descriptor alone (`checkDescriptors`), a few a call.
  const torrents = [...records.values()].flatMap((r) => r.releases.filter((c) => c.infoHash));
  const described = [...records.values()].flatMap((r) => r.releases.filter(descriptorOnly));
  const before = new Map([...torrents, ...described].map((c) => [c, c.cached === true]));
  const asked = torrents.length === 0 || (await refreshCached(host, torrents));
  await checkDescriptors(host, described, RECHECK_DESCRIPTORS);
  if (asked) {
    // Each Scene stamped rechecked (its next date a week on), every key written once.
    const stamped = new Map<string, (latest: SceneReleases) => SceneReleases>();
    for (const [id, r] of records) {
      const changed = r.releases.filter((c) => debridTorrent(c) && before.get(c) !== (c.cached === true));
      counts.dropped += changed.filter((c) => !c.cached).length;
      const asked = changed.length > 0 ? { releases: rank(r.releases), cacheCheckedAt: now } : {};
      stamped.set(id, (latest) => ({ ...latest, ...asked, recheckedAt: now }));
      records.set(id, { ...r, ...asked, recheckedAt: now });
    }
    await store.updateMany(stamped);
  }

  // The running time, once per Release, newly Available Scenes first; then who is left with nothing.
  const unmark = new Set(state.unmark);
  const unprobed = (r: SceneReleases) => {
    const first = r.releases.find((c) => playsNow(c) && debridTorrent(c));
    return !!first && !lengthDone(r.lengthChecked, first);
  };
  // Waiting for a running-time check: newly Available first, then those carried from earlier
  // calls, then this call's (StashDB's newer ids share a prefix, so one key holds hundreds).
  const queue = [...new Set([...newer.map((e) => e.id), ...packs.map((e) => e.id), ...(state.probe ?? []), ...records.keys()])];
  const stillUnprobed: string[] = [];
  const probeFailed: string[] = [];
  let probes = 0;
  for (const [id, r] of records) if (!startsNow(r)) unmark.add(id);
  for (const id of opened) unmark.add(id);
  for (const id of queue) {
    const r = records.get(id) ?? (await store.get(id).catch(() => null));
    if (!r || !startsNow(r) || !unprobed(r)) continue;
    if (probes >= PROBES_PER_CALL) {
      stillUnprobed.push(id);
      continue;
    }
    // Counted before the read, so a failing Ether is not asked about the whole queue.
    probes++;
    try {
      const item = await heldSceneItem(host, id);
      if (!item) continue;
      const { verdict } = await checkLength(host, item);
      if (verdict !== "unknown") counts.probed++;
      if (verdict === "wrong") counts.wrong++;
      // `checkLength` writes the Scene as not Available itself when nothing is left.
      if (verdict === "wrong" && !startsNow(await store.get(id))) counts.unmarked++;
    } catch {
      probeFailed.push(id);
    }
  }

  // Not Available any more: Ether's item with the flag off. Those past this call's `UNMARK_PER_CALL`
  // wait, and one whose read or write failed waits behind them, so it never takes their place.
  const waiting: string[] = [];
  const failed: string[] = [];
  let settled = 0;
  for (const id of unmark) {
    if (settled >= UNMARK_PER_CALL) {
      waiting.push(id);
      continue;
    }
    settled++;
    try {
      // Not Available once nothing starts at once (a Local file keeps it).
      const item = await heldSceneItem(host, id);
      if (item && (await settle(host, id, "recheck", { item, justRead: true })) === "no") counts.unmarked++;
      await forgetRechecked(store, id);
    } catch {
      failed.push(id);
    }
  }

  const next = (state.next + BUCKETS_PER_CALL) % 256;
  const cycle = add(state.cycle, counts);
  const wrapped = now - state.cycle.startedAt >= RECHECK_EVERY_MS;
  const out: RecheckState = {
    v: 1,
    since,
    next,
    freshSeen: Math.max(state.freshSeen, ...newer.map((e) => e.at)),
    packSeen: Math.max(state.packSeen ?? 0, ...packs.map((e) => e.n)),
    unmark: [...waiting, ...failed].slice(0, UNMARK_MAX),
    probe: [...stillUnprobed, ...probeFailed].slice(0, PROBE_QUEUE_MAX),
    lastAt: now,
    cycle: wrapped ? { ...zero(), startedAt: now } : cycle,
    ...(wrapped ? { last: { ...cycle, endedAt: now } } : state.last ? { last: state.last } : {}),
  };
  await host.kv.put(RECHECK_KEY, JSON.stringify(out));
  return endJobRun(host, "Recheck", sentenceOf(counts), summary(counts, out));
}

/**
 * A Scene settled as no longer starting at once loses its recheck date, so the weekly scan does not
 * settle it again (it takes records with one: those it saw Available). A search gives it a new record.
 */
async function forgetRechecked(store: ReleaseStore, id: string): Promise<void> {
  await store.update(id, (r) => (!startsNow(r) && r.recheckedAt !== undefined ? { ...r, recheckedAt: undefined } : null));
}

function add(a: RecheckCounts & { startedAt: number }, b: RecheckCounts): RecheckCounts & { startedAt: number } {
  return { startedAt: a.startedAt, checked: a.checked + b.checked, dropped: a.dropped + b.dropped, probed: a.probed + b.probed, wrong: a.wrong + b.wrong, unmarked: a.unmarked + b.unmarked };
}

/** The Owner's sentence for a run: its counts that are not 0, or "Nothing new." */
function sentenceOf(c: RecheckCounts): string {
  return countsSentence([
    [c.checked, `${plural(c.checked, "Available Scene", "Available Scenes")} rechecked`],
    [c.dropped, `${plural(c.dropped, "torrent", "torrents")} no longer held by a debrid service`],
    [c.wrong, `${plural(c.wrong, "Release", "Releases")} of the wrong length put aside`],
    [c.unmarked, `${plural(c.unmarked, "Scene", "Scenes")} no longer Available`],
  ]);
}

/** The run's detail, for the add-on's log. */
function summary(c: RecheckCounts, s: RecheckState): string {
  const parts = [`Rechecked ${c.checked} Available ${c.checked === 1 ? "Scene" : "Scenes"}`];
  if (c.dropped) parts.push(`${c.dropped} ${c.dropped === 1 ? "torrent is" : "torrents are"} no longer held by the debrid service`);
  if (c.probed) parts.push(`${c.probed} checked for running time, ${c.wrong} the wrong length`);
  parts.push(`${c.unmarked} no longer Available`);
  const waiting = (s.unmark.length ? ` ${s.unmark.length} waiting to be written as not Available.` : "") + (s.probe?.length ? ` ${s.probe.length} waiting for a running-time check.` : "");
  return `${parts.join("; ")}.${waiting}`;
}
