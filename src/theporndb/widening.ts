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
// - **With a StashDB key too,** only the Scenes StashDB holds no Match for are kept
//   (`gap-fill.ts`, through the keep), as the other ThePornDB imports.
// - **The picker asks ThePornDB at once** (`getNow`): the pool's next turn is taken, so the
//   background work after it waits a gap longer.

import { THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import { MAX_OPTIONS, ranked, type Option } from "../catalogue/scope-options.ts";
import type { Host } from "../host.ts";
import { n } from "../numbers.ts";
import { readJSON } from "../storage.ts";
import { QUEUE } from "../work/chooser.ts";
import { QUEUE_PERIOD_MS, stopped, type Task, type TaskStep } from "../work/task.ts";
import { PER_PAGE, REQUEST_GAP_MS, ThePornDBError, type TpdbSite } from "./client.ts";
import { unwantHistory, wantHistory } from "./history.ts";
import { stashDbRefused } from "./gap-fill.ts";
import { keepThePornDBScenes } from "./keep.ts";
import { THEPORNDB_KEY_PLACE, readThePornDBKey, thePornDBFor } from "./key.ts";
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

/** The days of new releases the Owner asked for, 0 when off. */
export async function readNewReleaseDays(host: Host): Promise<number> {
  const days = Number((await readSettings(host))?.[NEW_RELEASE_DAYS_SETTING]);
  return Number.isFinite(days) && days >= 1 ? Math.min(Math.floor(days), MOST_DAYS) : 0;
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

/** One step: the next page of the newest day not walked yet, its Scenes kept. */
export async function windowStep(host: Host, now: number): Promise<TaskStep> {
  const token = await readThePornDBKey(host);
  const { due, days, state } = await daysToWalk(host, now);
  if (!token || due.length === 0) return { done: true, progress: "No new releases to import from ThePornDB." };
  const day = state.day && due.includes(state.day) ? state.day : due[0]!;
  const lists = await listsKept(host);
  // The day's lists in turn: its Scenes, then its JAV titles and movies while kept (`jav-movies.ts`).
  const list = day === state.day && state.list && lists.includes(state.list) ? state.list : "scenes";
  const page = day === state.day && list === (state.list ?? "scenes") ? (state.page ?? 1) : 1;
  let got;
  try {
    got = await thePornDBFor(host, token).scenesOn(list, day, page);
  } catch (caught) {
    if (caught instanceof ThePornDBError && (caught.failure === "paced" || caught.failure === "cooling_down")) {
      const waiting = caught.failure === "cooling_down" ? "ThePornDB refused too many requests; waiting before asking again" : "waiting for ThePornDB's pace";
      return { done: false, progress: `Importing ThePornDB's releases of ${day}: ${waiting}.`, continueInMs: Math.max(REQUEST_GAP_MS, caught.retryInMs) };
    }
    if (caught instanceof ThePornDBError && caught.failure === "key_rejected") {
      return { done: true, failed: true, progress: `ThePornDB rejected the API token; check it on ${THEPORNDB_KEY_PLACE}.` };
    }
    throw caught;
  }
  let kept;
  try {
    kept = await keepThePornDBScenes(host, got.items.map(sceneFromThePornDB), now);
  } catch (caught) {
    // StashDB could not say which of them it holds: nothing kept, asked again later.
    const later = stashDbRefused(caught, `Importing ThePornDB's releases of ${day}`);
    if (later) return later;
    throw caught;
  }
  const next: Window = { v: 1, walked: state.walked.filter((d) => days.includes(d)), kept: (day === state.day ? state.kept : 0) + kept.written.length };
  const listEnded = !got.more || got.items.length < PER_PAGE;
  const nextList = listEnded ? lists[lists.indexOf(list) + 1] : list;
  const ended = nextList === undefined;
  if (ended) next.walked.push(day);
  else Object.assign(next, { day, page: listEnded ? 1 : page + 1, ...(nextList !== "scenes" ? { list: nextList } : {}) });
  await host.kv.put(WINDOW_KEY, JSON.stringify(next));
  const said = `Kept ${n(next.kept)} of ThePornDB's releases of ${day}`;
  const left = due.length - (ended ? 1 : 0);
  if (left === 0) return { done: true, progress: `${said}; done.` };
  return { done: false, progress: `${said}; ${n(left)} ${left === 1 ? "day" : "days"} to import.`, continueInMs: REQUEST_GAP_MS };
}

async function windowWanted(host: Host, now: number): Promise<boolean> {
  if (!(await readThePornDBKey(host))) return false;
  return (await daysToWalk(host, now)).due.length > 0;
}

/**
 * The window as a task of Background work (a long queue, level 3). Its want also takes up the
 * Studios to always import, so it sits before the history walks in `TASKS`.
 */
export const thePornDBWideningTask: Task = {
  id: "theporndb-new-releases",
  name: "New Scenes from ThePornDB",
  periodMs: QUEUE_PERIOD_MS,
  wanted: async (host, now) => {
    await followAlwaysImport(host, now).catch(() => undefined);
    return (await windowWanted(host, now)) ? QUEUE : null;
  },
  step: (host, now) => windowStep(host, now).catch(stopped("Importing new Scenes from ThePornDB")),
  runNow: windowWanted,
};
