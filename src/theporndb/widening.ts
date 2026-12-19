// Widening the ThePornDB Catalogue when the Owner asks (ADR-0008, "Optional, off by default"; spec
// user story 5): two settings in What to import, empty and off until the Owner sets them.
//
// - **Studios to always import** (`alwaysImportStudios`): a search picker over ThePornDB's sites
//   (`alwaysImportOptions`, each value the picker's JSON `{id, name}`, which Ether shows by the
//   name). Each Studio on the list has its whole history walked (`history.ts`, wanted for
//   `"always"`); one taken off is no longer wanted for it, and its kept Scenes are ordinary: those
//   untouched leave with the Rolling window (`scope/removal.ts`). The list is read
//   with the task's want, so a change is taken up at the next read of Background work's wants.
// - **Days of recent Scenes** (`recentDays`, `catalogue/scope.ts`, one number for both Catalogue
//   sources; 0 = off): ThePornDB's Recent days, whatever StashDB's Scope. Every Scene ThePornDB dates
//   on each of the last N days is kept, creator sites' and what What to import leaves out aside
//   (`keepThePornDBScenes`). A day is walked once it is over (UTC), the newest first, 25 a page, a
//   request a step: the window runs up to yesterday and rolls forward a day each day. A day that
//   leaves the window no longer keeps what it kept: its untouched Scenes leave with the Rolling
//   window after their date (`scope/removal.ts`); a day's JAV titles and movies are read after its Scenes
//   while the Owner keeps them (`jav-movies.ts`).
// - **Each day walked is walked again** when it is 7 and when it is 30 days old (`AGAIN_AT`; the
//   Owner's decision, 2026-12-19): ThePornDB fills a day in over weeks, and `/changes` keeps only
//   held Scenes current, so a day walked once misses what is added to it later. A re-walk keeps the
//   Scenes not held yet through the same keep (filters, gap-fill), writing none it holds again; it
//   is level 3, after every day of the window, newest first, about 155 requests each. The re-walk at
//   30 days runs only while an untouched Scene that old is still kept by its date (the Rolling window
//   or the Recent days longer than 30 days, `keptByDateDays`), else the Rolling window's pass would
//   remove what it brought as it came (#67). A day first
//   walked at 30 days old or more (the days raised) has no re-walk; one more than `LATE_DAYS` late
//   is dropped.
// - **Left empty, it is 30** (`DEFAULT_RECENT_DAYS`), with StashDB's key too (the Owner's
//   decisions, 2026-12-19, #45, and docs/stashdb-scopes Q3): a fresh install has the last month to
//   browse, the newest first so the newest show at once (about 4,650 requests, 4 hours at the pace,
//   on a ThePornDB-only install), and with both keys StashDB's lag on its newest days is filled from ThePornDB. The schema declares no
//   default for it, since Ether stores declared defaults with the settings (`NonSecretSettings`,
//   `internal/plugins/settings_public.go`, v0.4.1), which would hide an empty field; an Owner's 0
//   stops it.
// - **Build the Catalogue** on a ThePornDB-only install (`catalogue/sync-now.ts`) is Run now on
//   this task, so the newest day's first Scenes are kept within a minute. Until the window is walked back
//   to its oldest day the task is level 1, so Run now carries the press to its end and Background
//   work puts it ahead of upkeep (`windowLevel`); a day added as it ends is level 3. With StashDB's
//   key too it is always level 3: StashDB's build is the first build there.
//   ThePornDB's `/scenes` cannot leave creator sites out in the request (`site_operation` only
//   includes: Network, Parent, Site and their joins), so they are left out after the fetch.
//   Set-up's steps 2 and 3 note the press (`newScenesAsked`) and the first Scene kept
//   (`newScenesKept`, `status/setup.ts`).
// - **With a StashDB key too,** only the Scenes StashDB holds no Match for are kept
//   (`gap-fill.ts`, through the keep), as the other ThePornDB imports; with StashDB's key removed
//   from such an install, no day is walked until it is back (`key-removed.ts`).
// - **The picker asks ThePornDB at once** (`getNow`): the pool's next turn is taken, so the
//   background work after it waits a gap longer.

import { THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import { catalogueHoldsStashDbScenes } from "../catalogue/state-key.ts";
import { readApiKey } from "../stashdb/key.ts";
import { readKeptByDateDays, readRecentDays } from "../catalogue/scope.ts";
import { noteSetup } from "../status/setup.ts";
import { MAX_OPTIONS, ranked, type Option } from "../catalogue/scope-options.ts";
import type { Host } from "../host.ts";
import { n } from "../numbers.ts";
import { readJSON } from "../storage.ts";
import { FIRST, QUEUE, type Level } from "../work/chooser.ts";
import { QUEUE_PERIOD_MS, stopped, type Task, type TaskStep } from "../work/task.ts";
import { PER_PAGE, REQUEST_GAP_MS, type TpdbSite } from "./client.ts";
import { unwantHistory, wantHistory } from "./history.ts";
import { KEY_REMOVED_TEXT, stashDbKeyRemoved } from "./key-removed.ts";
import { refused, thePornDBRefused } from "./refusals.ts";
import { keepThePornDBScenes, keptThePornDBItem, readCreatorSites, type CreatorSites } from "./keep.ts";
import { readThePornDBKey, thePornDBFor } from "./key.ts";
import { listsKept, type ThePornDBList } from "./jav-movies.ts";
import { forgetStudioReads, queueStudioReads, readNextStudio } from "./single-creator.ts";
import { sceneFromThePornDB } from "./source.ts";

/** The What to import setting listing ThePornDB Studios whose whole history is imported. */
export const ALWAYS_IMPORT_SETTING = "alwaysImportStudios";
/** Why an always-imported Studio's whole history is wanted (`wantHistory`). */
export const ALWAYS_REASON = "always";
/** The Studios wanted for `"always"` so far, by `tpdb-` id: those taken off the list are unwanted. */
export const ALWAYS_KEY = "theporndb/always";
/** The window's walk: the days walked and the one under way. */
export const WINDOW_KEY = "theporndb/window";

const DAY_MS = 86_400_000;

async function readSettings(host: Host): Promise<Record<string, unknown> | null> {
  try {
    return ((await host.settings?.get()) ?? {}) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The `tpdb-` ids a picker's saved values name (JSON `{id, name}`); anything else is passed over. */
function pickedIds(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const ids: string[] = [];
  for (const raw of v) {
    try {
      const id: unknown = typeof raw === "string" ? (JSON.parse(raw) as { id?: unknown })?.id : null;
      if (typeof id === "string" && id.toLowerCase().startsWith(THEPORNDB_PREFIX) && !ids.includes(id.toLowerCase())) ids.push(id.toLowerCase());
    } catch {
      // Not a picker's value.
    }
  }
  return ids;
}

/** The ThePornDB Studios on the Owner's always list, by `tpdb-` id: their Scenes are ThePornDB's Scope (`scope/removal.ts`). */
export const alwaysImportedStudios = (settings: Record<string, unknown>): string[] => pickedIds(settings[ALWAYS_IMPORT_SETTING]);

/** No StashDB key saved and none of StashDB's Scenes held: ThePornDB is the install's one source. */
export async function thePornDBAlone(host: Host): Promise<boolean> {
  return (await readApiKey(host)) === null && !(await catalogueHoldsStashDbScenes(host.kv).catch(() => true));
}

/**
 * Brings the walks wanted for `"always"` in line with the list: a Studio added is wanted, one
 * taken off no longer. Unread settings change nothing.
 */
export async function followAlwaysImport(host: Host, now: number): Promise<void> {
  const settings = await readSettings(host);
  if (!settings) return;
  const listed = pickedIds(settings[ALWAYS_IMPORT_SETTING]);
  const before = (await readJSON<string[]>(host.kv, ALWAYS_KEY, Array.isArray)) ?? [];
  if (listed.length === before.length && listed.every((id) => before.includes(id))) return;
  for (const id of listed.filter((id) => !before.includes(id))) await wantHistory(host, { kind: "studio", id }, ALWAYS_REASON, now);
  for (const id of before.filter((id) => !listed.includes(id))) await unwantHistory(host, { kind: "studio", id }, ALWAYS_REASON);
  if (listed.length === 0) await host.kv.delete(ALWAYS_KEY);
  else await host.kv.put(ALWAYS_KEY, JSON.stringify(listed));
}

/** The choices for Studios to always import: ThePornDB's sites by name, or null for another field. */
export async function alwaysImportOptions(host: Host, key: string, q: string): Promise<Option[] | null> {
  if (key !== ALWAYS_IMPORT_SETTING) return null;
  const text = q.trim();
  if (!text) return [];
  const token = await readThePornDBKey(host);
  if (!token) return [];
  try {
    const answer = await thePornDBFor(host, token).getNow<{ data?: TpdbSite[] }>("/sites", { q: text, page: 1, per_page: MAX_OPTIONS });
    const sites = (answer?.data ?? []).filter((s) => typeof s?.uuid === "string" && typeof s.name === "string");
    return ranked(
      text,
      sites.map((s) => {
        const above = [s.parent, s.network].find((p) => p?.uuid && p.uuid !== s.uuid);
        const id = `${THEPORNDB_PREFIX}${s.uuid.toLowerCase()}`;
        return { value: JSON.stringify({ id, name: s.name }), label: s.name, hint: above ? `Part of ${above.name}` : "Its own sites are imported too" };
      }),
    ).slice(0, MAX_OPTIONS);
  } catch {
    // ThePornDB busy, cooling down or unreachable: no choices this time (those picked stay).
    return [];
  }
}

interface Window {
  v: 1;
  /** Days walked to their end, within the window. */
  walked: string[];
  /** The day under way, the list of it under way (absent: `/scenes`) and its next page. */
  day?: string;
  list?: ThePornDBList;
  page?: number;
  /** Scenes kept by the walk under way. */
  kept: number;
  /** Scenes kept by every day's walk, re-walks too (absent: none yet). */
  total?: number;
  /** Each day walked within `AGAIN_AT`'s last age (and `LATE_DAYS` after): when it is due again, and how often it was. */
  again?: Record<string, Again>;
  /** The re-walk under way, kept apart so a day that ends meanwhile does not lose its place. */
  rewalk?: { day: string; list?: ThePornDBList; page: number; kept: number };
}

/** A day's re-walks: the age in days at which it is walked next (absent: none left), and how many it had. */
interface Again {
  next?: number;
  times?: number;
}

/**
 * The ages in days at which a day walked is walked again: ThePornDB fills a day in over weeks
 * (2026-12-18 listed 539 Scenes a day after it ended, 274 not creator sites'; 2026-11-18 listed
 * 3,610 a month on, 440), so a day walked once as it ends misses about 40% of its studio Scenes.
 */
export const AGAIN_AT = [7, 30] as const;
/** A re-walk this many days late (the window was off, or the token gone) is dropped. */
const LATE_DAYS = 7;
const LAST_AGE = AGAIN_AT.at(-1)!;

const readWindow = async (host: Host): Promise<Window> => (await readJSON<Window>(host.kv, WINDOW_KEY, (v) => v?.v === 1 && Array.isArray(v.walked))) ?? { v: 1, walked: [], kept: 0 };

/** The window's days, newest first: the `days` before today (UTC). */
function windowDays(days: number, now: number): string[] {
  return Array.from({ length: days }, (_, i) => new Date(now - (i + 1) * DAY_MS).toISOString().slice(0, 10));
}

/** A day's age in whole days (UTC): yesterday is 1. */
const ageOf = (day: string, now: number): number => Math.floor((Date.parse(new Date(now).toISOString().slice(0, 10)) - Date.parse(day)) / DAY_MS);

/** The next age a day walked at `age` is walked again at, if any. */
const nextAgain = (age: number): number | undefined => AGAIN_AT.find((a) => a > age);

/** The re-walks kept still: none older than the last age and `LATE_DAYS`. */
function againKept(again: Window["again"], now: number): Record<string, Again> {
  return Object.fromEntries(Object.entries(again ?? {}).filter(([d]) => ageOf(d, now) <= LAST_AGE + LATE_DAYS));
}

/** The window's days not yet walked, and the days due a re-walk, each newest first; none while it is off. */
async function daysToWalk(host: Host, now: number): Promise<{ due: string[]; dueAgain: string[]; days: string[]; state: Window }> {
  const days = windowDays(await readRecentDays(host), now);
  const state = await readWindow(host);
  const due = days.filter((d) => !state.walked.includes(d));
  const again = againKept(state.again, now);
  // A later re-walk only while a Scene that old is still kept by its date (#67): else the Rolling
  // window's pass would remove what it brought as it came.
  const keptDays = await readKeptByDateDays(host);
  const walksAt = (age: number) => age === AGAIN_AT[0] || age < keptDays;
  const dueAgain = days.length === 0 ? [] : Object.keys(again).filter((d) => again[d]!.next !== undefined && walksAt(again[d]!.next!) && ageOf(d, now) >= again[d]!.next! && !due.includes(d)).sort().reverse();
  return { due, dueAgain, days, state };
}

/** Where a day's walk is: the list under way (`/scenes`, then JAV titles and movies while kept) and its page. */
export interface DayPlace {
  list: ThePornDBList;
  page: number;
}

/**
 * One page of a day's walk, its Scenes kept as new ones (`keepThePornDBScenes`, so What to import,
 * creator sites, JAV titles and movies decide): how many were written and where the day's walk goes
 * next, null at its end; or the step a refusal answers (`refused`, opened by `doing`). `skipHeld`
 * (a re-walk): a Scene the Catalogue holds already is not written again, nor asked of StashDB.
 */
export async function walkDayPage(host: Host, token: string, day: string, at: DayPlace, lists: readonly ThePornDBList[], now: number, doing: string, skipHeld = false, creatorSites?: CreatorSites): Promise<{ kept: number; next: DayPlace | null } | { refused: TaskStep }> {
  let got;
  try {
    got = await thePornDBFor(host, token).scenesOn(at.list, day, at.page);
  } catch (caught) {
    const later = refused(caught, doing);
    if (later) return { refused: later };
    throw caught;
  }
  let scenes = got.items.map(sceneFromThePornDB);
  if (skipHeld) {
    const held = new Set<string>();
    for (const s of scenes) if (await keptThePornDBItem(host, s.id.toLowerCase())) held.add(s.id);
    scenes = scenes.filter((s) => !held.has(s.id));
  }
  creatorSites ??= await readCreatorSites(host);
  let kept;
  try {
    kept = scenes.length === 0 ? { written: [] } : await keepThePornDBScenes(host, scenes, now, { newScenes: true, recentDaysWalk: true, creatorSites });
  } catch (caught) {
    // StashDB could not say which of them it holds: nothing kept, asked again later.
    const later = refused(caught, doing);
    if (later) return { refused: later };
    throw caught;
  }
  // Rule B: the parentless sites kept here unread are read by the next steps (`single-creator.ts`).
  if (kept.written.length > 0 && creatorSites !== "on") {
    const written = new Set(kept.written.map((i) => i.id));
    await queueStudioReads(host, scenes.filter((s) => written.has(s.id)), got.items.flatMap((s) => (s.site ? [s.site] : [])), now);
  }
  const listEnded = !got.more || got.items.length < PER_PAGE;
  const nextList = listEnded ? lists[lists.indexOf(at.list) + 1] : at.list;
  return { kept: kept.written.length, next: nextList === undefined ? null : { list: nextList, page: listEnded ? 1 : at.page + 1 } };
}

/** Where a walk of days takes up: the day under way while still due, else the first due, at its list and page. */
export function resumeAt(state: { day?: string; list?: ThePornDBList; page?: number }, due: readonly string[], lists: readonly ThePornDBList[]): { day: string; at: DayPlace } {
  const day = state.day && due.includes(state.day) ? state.day : due[0]!;
  const list = day === state.day && state.list && lists.includes(state.list) ? state.list : "scenes";
  return { day, at: { list, page: day === state.day && list === (state.list ?? "scenes") ? (state.page ?? 1) : 1 } };
}

/**
 * One step: the next page of the newest day not walked yet, its Scenes kept; with every day walked,
 * the next page of the newest day due again (`AGAIN_AT`), only the Scenes not held yet kept.
 */
export async function windowStep(host: Host, now: number): Promise<TaskStep> {
  const token = await readThePornDBKey(host);
  const { due, dueAgain, days, state } = await daysToWalk(host, now);
  if (!token || due.length + dueAgain.length === 0) return { done: true, progress: "No new releases to import from ThePornDB." };
  if (await stashDbKeyRemoved(host)) return { done: true, progress: `Importing ThePornDB's new releases waits: ${KEY_REMOVED_TEXT}.` };
  // A Studio the walk met unread is read before the next page (rule B, `single-creator.ts`), one a
  // step; with creator sites kept everywhere none needs reading. One ThePornDB will not answer is
  // left for the walk to meet again, and the walk goes on.
  const creatorSites = await readCreatorSites(host);
  if (creatorSites === "on") await forgetStudioReads(host);
  else {
    const doing = "Reading a ThePornDB Studio's newest Scenes, to tell whether it is a single creator's own";
    try {
      if (await readNextStudio(host, thePornDBFor(host, token), now, (caught) => thePornDBRefused(caught, doing) !== null)) return { done: false, progress: `${doing}.`, continueInMs: REQUEST_GAP_MS };
    } catch (caught) {
      const later = thePornDBRefused(caught, doing);
      if (later) return later;
      // Taken off the list: on to the walk.
    }
  }
  const lists = await listsKept(host);
  const first = due.length > 0;
  const under = first ? state : (state.rewalk ?? {});
  const { day, at } = resumeAt(under, first ? due : dueAgain, lists);
  const doing = first ? `Importing ThePornDB's releases of ${day}` : `Importing ThePornDB's releases of ${day} again`;
  const walked = await walkDayPage(host, token, day, at, lists, now, doing, !first, creatorSites);
  if ("refused" in walked) return walked.refused;
  const total = (state.total ?? 0) + walked.kept;
  const again = againKept(state.again, now);
  const next: Window = { v: 1, walked: state.walked.filter((d) => days.includes(d)), kept: state.kept, ...(total ? { total } : {}) };
  if (first) {
    next.kept = (day === state.day ? state.kept : 0) + walked.kept;
    if (state.rewalk) next.rewalk = state.rewalk;
  }
  const ended = walked.next === null;
  const dayKept = first ? next.kept : (day === state.rewalk?.day ? state.rewalk.kept : 0) + walked.kept;
  if (ended) {
    const age = ageOf(day, now);
    const at = nextAgain(age);
    if (first) {
      next.walked.push(day);
      if (age < LAST_AGE) again[day] = { ...(at !== undefined ? { next: at } : {}) };
    } else {
      const times = (again[day]?.times ?? 0) + 1;
      again[day] = { ...(at !== undefined ? { next: at } : {}), times };
      delete next.rewalk;
    }
  } else if (first) Object.assign(next, { day, page: walked.next!.page, ...(walked.next!.list !== "scenes" ? { list: walked.next!.list } : {}) });
  else next.rewalk = { day, page: walked.next!.page, kept: dayKept, ...(walked.next!.list !== "scenes" ? { list: walked.next!.list } : {}) };
  if (Object.keys(again).length > 0) next.again = again;
  await host.kv.put(WINDOW_KEY, JSON.stringify(next));
  if (total > 0) await noteSetup(host, "newScenesKept", now);
  const said = first ? `Kept ${n(dayKept)} of ThePornDB's releases of ${day}` : `Kept ${n(dayKept)} more of ThePornDB's releases of ${day}, walked again`;
  const left = due.length + dueAgain.length - (ended ? 1 : 0);
  if (left === 0) return { done: true, progress: `${said}; done.` };
  return { done: false, progress: `${said}; ${n(left)} ${left === 1 ? "day" : "days"} to import.`, continueInMs: REQUEST_GAP_MS };
}

/**
 * The window's progress as the Status page and the set-up wizard show it, "3 of 7 days, 1,234
 * Scenes kept", and ", 2 days walked again" once any day of the last `LAST_AGE` was; null while it
 * is off. The days counted are those in the window now.
 */
export async function windowProgress(host: Host, now: number): Promise<string | null> {
  const { days, state } = await daysToWalk(host, now);
  if (days.length === 0) return null;
  const walked = days.filter((d) => state.walked.includes(d)).length;
  const kept = state.total ?? 0;
  const again = Object.entries(state.again ?? {}).filter(([d, a]) => (a.times ?? 0) > 0 && ageOf(d, now) <= LAST_AGE).length;
  const said = `${n(walked)} of ${n(days.length)} ${days.length === 1 ? "day" : "days"}, ${n(kept)} ${kept === 1 ? "Scene" : "Scenes"} kept`;
  return again > 0 ? `${said}, ${n(again)} ${again === 1 ? "day" : "days"} walked again` : said;
}

/**
 * The window's level while a day is due: on a ThePornDB-only install, level 1 while it is not yet
 * walked back to its oldest day (the week Build the Catalogue starts, or the days the Owner added),
 * as the first StashDB build is; level 3 for a day added as it ends, the oldest walked, and always
 * with StashDB's key too, whose build is the first build there.
 */
async function windowLevel(host: Host, now: number): Promise<Level | null> {
  if (!(await readThePornDBKey(host)) || (await stashDbKeyRemoved(host))) return null;
  const { due, dueAgain, days } = await daysToWalk(host, now);
  if (due.length === 0) return dueAgain.length > 0 ? QUEUE : null;
  return due.includes(days.at(-1)!) && (await thePornDBAlone(host)) ? FIRST : QUEUE;
}

const windowWanted = async (host: Host, now: number): Promise<boolean> => (await windowLevel(host, now)) !== null;

/**
 * The window as a task of Background work: with ThePornDB alone, level 1 until it is walked back to
 * its oldest day, so Run now carries the press to the week's end and upkeep waits for it; then, and
 * with StashDB's key too, a long queue (level 3).
 * Its want also takes up the Studios to always import, so it sits before the history walks in `TASKS`.
 */
export const thePornDBWideningTask: Task = {
  id: "theporndb-new-releases",
  name: "New Scenes from ThePornDB",
  sources: ["theporndb"],
  periodMs: QUEUE_PERIOD_MS,
  wanted: async (host, now) => {
    await followAlwaysImport(host, now).catch(() => undefined);
    return windowLevel(host, now);
  },
  step: (host, now) => windowStep(host, now).catch(stopped("Importing new Scenes from ThePornDB")),
  runNow: windowWanted,
};
