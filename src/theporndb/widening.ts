// Widening the ThePornDB Catalogue when the Owner asks (ADR-0008, "Optional, off by default"; spec
// user story 5): two settings in What to import, empty and off until the Owner sets them.
//
// - **Studios to always import** (`alwaysImportStudios`): a search picker over ThePornDB's sites
//   (`alwaysImportOptions`, each value the picker's JSON `{id, name}`, which Ether shows by the
//   name). Each Studio on the list has its whole history walked (`history.ts`, wanted for
//   `"always"`); one taken off is no longer wanted for it, and its kept Scenes stay. The list is read
//   with the task's want, so a change is taken up at the next read of Background work's wants.
// - **Days of new ThePornDB Scenes** (`newReleaseDays`, 0 = off): every Scene ThePornDB dates on each of
//   the last N days is kept, creator sites' and what What to import leaves out aside
//   (`keepThePornDBScenes`). A day is walked once it is over (UTC), the newest first, 25 a page, a
//   request a step: the window runs up to yesterday and rolls forward a day each day. A day that
//   leaves the window keeps what it kept; a day's JAV titles and movies are read after its Scenes
//   while the Owner keeps them (`jav-movies.ts`; a day walked before one was switched on is not
//   walked again); new Scenes of a day already walked come through
//   `/changes` only when they are held, so a late addition to a day walked is not seen.
// - **Left empty, it is 7** (`DEFAULT_NEW_RELEASE_DAYS`), with StashDB's key too (the Owner's
//   decisions, 2026-12-19, #45 and after): a fresh install has the last week to browse at once, and
//   with both keys StashDB's lag on its newest days is filled from ThePornDB. The schema declares no
//   default for it, since Ether stores declared defaults with the settings (`NonSecretSettings`,
//   `internal/plugins/settings_public.go`, v0.4.1), which would hide an empty field; an Owner's 0
//   stops it.
// - **Build the Catalogue** on a ThePornDB-only install (`catalogue/sync-now.ts`) is Run now on
//   this task, so the week's first Scenes are kept within a minute. Until the window is walked back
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
import { refused } from "./refusals.ts";
import { keepThePornDBScenes } from "./keep.ts";
import { readThePornDBKey, thePornDBFor } from "./key.ts";
import { listsKept, type ThePornDBList } from "./jav-movies.ts";
import { sceneFromThePornDB } from "./source.ts";

/** The What to import setting listing ThePornDB Studios whose whole history is imported. */
export const ALWAYS_IMPORT_SETTING = "alwaysImportStudios";
/** The What to import setting: how many days of new releases to import (0: none). */
export const NEW_RELEASE_DAYS_SETTING = "newReleaseDays";
/** Why an always-imported Studio's whole history is wanted (`wantHistory`). */
export const ALWAYS_REASON = "always";
/** The Studios wanted for `"always"` so far, by `tpdb-` id: those taken off the list are unwanted. */
export const ALWAYS_KEY = "theporndb/always";
/** The window's walk: the days walked and the one under way. */
export const WINDOW_KEY = "theporndb/window";
/** At most this many days: a day is about 155 requests (ADR-0008: 3,860 Scenes on 2026-12-01). */
export const MOST_DAYS = 365;
/** The days of new ThePornDB Scenes while the Owner has left the setting empty. */
export const DEFAULT_NEW_RELEASE_DAYS = 7;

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

/** The days of new ThePornDB Scenes: the Owner's number, 0 when off; left empty, 7. */
export async function readNewReleaseDays(host: Host): Promise<number> {
  const set = (await readSettings(host))?.[NEW_RELEASE_DAYS_SETTING];
  if (set === undefined || set === null || set === "") return DEFAULT_NEW_RELEASE_DAYS;
  const days = Number(set);
  return Number.isFinite(days) && days >= 1 ? Math.min(Math.floor(days), MOST_DAYS) : 0;
}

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
  /** Scenes kept by every day's walk (absent: none yet). */
  total?: number;
}

const readWindow = async (host: Host): Promise<Window> => (await readJSON<Window>(host.kv, WINDOW_KEY, (v) => v?.v === 1 && Array.isArray(v.walked))) ?? { v: 1, walked: [], kept: 0 };

/** The window's days, newest first: the `days` before today (UTC). */
function windowDays(days: number, now: number): string[] {
  return Array.from({ length: days }, (_, i) => new Date(now - (i + 1) * DAY_MS).toISOString().slice(0, 10));
}

/** The window's days not yet walked, newest first. */
async function daysToWalk(host: Host, now: number): Promise<{ due: string[]; days: string[]; state: Window }> {
  const days = windowDays(await readNewReleaseDays(host), now);
  const state = await readWindow(host);
  return { due: days.filter((d) => !state.walked.includes(d)), days, state };
}

/** Where a day's walk is: the list under way (`/scenes`, then JAV titles and movies while kept) and its page. */
export interface DayPlace {
  list: ThePornDBList;
  page: number;
}

/**
 * One page of a day's walk, its Scenes kept as new ones (`keepThePornDBScenes`, so What to import,
 * creator sites, JAV titles and movies decide): how many were written and where the day's walk goes
 * next, null at its end; or the step a refusal answers (`refused`, opened by `doing`). The window
 * and the quick start (`quick-start.ts`) walk their days with it.
 */
export async function walkDayPage(host: Host, token: string, day: string, at: DayPlace, lists: readonly ThePornDBList[], now: number, doing: string): Promise<{ kept: number; next: DayPlace | null } | { refused: TaskStep }> {
  let got;
  try {
    got = await thePornDBFor(host, token).scenesOn(at.list, day, at.page);
  } catch (caught) {
    const later = refused(caught, doing);
    if (later) return { refused: later };
    throw caught;
  }
  let kept;
  try {
    kept = await keepThePornDBScenes(host, got.items.map(sceneFromThePornDB), now, { newScenes: true });
  } catch (caught) {
    // StashDB could not say which of them it holds: nothing kept, asked again later.
    const later = refused(caught, doing);
    if (later) return { refused: later };
    throw caught;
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

/** One step: the next page of the newest day not walked yet, its Scenes kept. */
export async function windowStep(host: Host, now: number): Promise<TaskStep> {
  const token = await readThePornDBKey(host);
  const { due, days, state } = await daysToWalk(host, now);
  if (!token || due.length === 0) return { done: true, progress: "No new releases to import from ThePornDB." };
  if (await stashDbKeyRemoved(host)) return { done: true, progress: `Importing ThePornDB's new releases waits: ${KEY_REMOVED_TEXT}.` };
  const lists = await listsKept(host);
  const { day, at } = resumeAt(state, due, lists);
  const walked = await walkDayPage(host, token, day, at, lists, now, `Importing ThePornDB's releases of ${day}`);
  if ("refused" in walked) return walked.refused;
  const total = (state.total ?? 0) + walked.kept;
  const next: Window = { v: 1, walked: state.walked.filter((d) => days.includes(d)), kept: (day === state.day ? state.kept : 0) + walked.kept, ...(total ? { total } : {}) };
  const ended = walked.next === null;
  if (ended) next.walked.push(day);
  else Object.assign(next, { day, page: walked.next!.page, ...(walked.next!.list !== "scenes" ? { list: walked.next!.list } : {}) });
  await host.kv.put(WINDOW_KEY, JSON.stringify(next));
  if (total > 0) await noteSetup(host, "newScenesKept", now);
  const said = `Kept ${n(next.kept)} of ThePornDB's releases of ${day}`;
  const left = due.length - (ended ? 1 : 0);
  if (left === 0) return { done: true, progress: `${said}; done.` };
  return { done: false, progress: `${said}; ${n(left)} ${left === 1 ? "day" : "days"} to import.`, continueInMs: REQUEST_GAP_MS };
}

/**
 * The window's progress as the Status page and the set-up wizard show it, "3 of 7 days, 1,234
 * Scenes kept"; null while it is off. The days counted are those in the window now.
 */
export async function windowProgress(host: Host, now: number): Promise<string | null> {
  const { days, state } = await daysToWalk(host, now);
  if (days.length === 0) return null;
  const walked = days.filter((d) => state.walked.includes(d)).length;
  const kept = state.total ?? 0;
  return `${n(walked)} of ${n(days.length)} ${days.length === 1 ? "day" : "days"}, ${n(kept)} ${kept === 1 ? "Scene" : "Scenes"} kept`;
}

/**
 * The window's level while a day is due: on a ThePornDB-only install, level 1 while it is not yet
 * walked back to its oldest day (the week Build the Catalogue starts, or the days the Owner added),
 * as the first StashDB build is; level 3 for a day added as it ends, the oldest walked, and always
 * with StashDB's key too, whose build is the first build there.
 */
async function windowLevel(host: Host, now: number): Promise<Level | null> {
  if (!(await readThePornDBKey(host)) || (await stashDbKeyRemoved(host))) return null;
  const { due, days } = await daysToWalk(host, now);
  if (due.length === 0) return null;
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
