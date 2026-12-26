// ThePornDB's Recent days (ADR-0008, "Optional, off by default"; spec user story 5). A Studio's
// whole history comes from a Viewer's Favourite (`favourites.ts`, `history.ts`): there is no list of
// Studios to always import (#88), since a Favourite does the same and its Scenes are Touched.
//
// - **ThePornDB's days to import** (`theporndbRecentDays`, `catalogue/scope.ts`; 0 = off):
//   ThePornDB's Recent days, whatever StashDB's Scope. Every Scene ThePornDB dates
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
//   is level 3, after every day of the window, newest first, up to about 155 requests each. The re-walk at
//   30 days runs only while an untouched Scene that old is still kept by its date (the Rolling window
//   or the Recent days longer than 30 days, `thePornDBKeptByDateDays`), else the Rolling window's pass would
//   remove what it brought as it came (#67). A day first
//   walked at 30 days old or more (the days raised) has no re-walk; one more than `LATE_DAYS` late
//   is dropped.
// - **What to import widened** (a Tag, a Studio, a gender, creator sites "On", JAV titles or movies
//   wanted again): the window remembers what its days were walked with (`Window.with`), and once
//   that may keep a Scene left out, the days walked are walked again (`Window.widened`; for a type
//   alone, its list only), as a re-walk is: level 3, after every day not walked yet.
// - **What ThePornDB fails on every time** (`left-out.ts`): a page of a day is left out while the
//   page after it answers, and asked for again a day later; a day that fails there too rests a day,
//   and the others go on.
// - **30 as installed** (`DEFAULT_RECENT_DAYS`, the schema's default too), with StashDB's key too
//   (the Owner's decisions, 2026-12-19, #45, and docs/stashdb-scopes Q3): a fresh install has the
//   last month to browse, the newest first so the newest show at once (up to 4,650 requests, 4 hours
//   at the pace, on a ThePornDB-only install), and with both keys StashDB's lag on its newest days is
//   filled from ThePornDB. An Owner's 0 stops it.
// - **Build the Catalogue** on a ThePornDB-only install (`catalogue/sync-now.ts`) is Run now on
//   this task, so the newest day's first Scenes are kept within a minute. Until the window is walked back
//   to its oldest day the task is level 1, so Run now carries the press to its end and Background
//   work puts it ahead of upkeep (`windowLevel`), though upkeep that asks ThePornDB too alternates
//   with it at the pace (`work/job.ts`); a day added as it ends is level 3. With StashDB's
//   key too it is always level 3: StashDB's build is the first build there.
//   ThePornDB's `/scenes` cannot leave creator sites out in the request (`site_operation` only
//   includes: Network, Parent, Site and their joins), so they are left out after the fetch.
//   Set-up's steps 2 and 3 note the press (`newScenesAsked`) and the first Scene kept
//   (`newScenesKept`, `status/setup.ts`).
// - **With a StashDB key too,** only the Scenes StashDB holds no Match for are kept
//   (`gap-fill.ts`, through the keep), as the other ThePornDB imports; with StashDB's key removed
//   from such an install, no day is walked until it is back (`key-removed.ts`).

import { filterKey, filtersOfKey, mayKeepMore, readFilters } from "../catalogue/filters.ts";
import { catalogueHoldsStashDbScenes } from "../catalogue/state-key.ts";
import { kvRecords } from "../kv-records.ts";
import { readApiKey } from "../stashdb/key.ts";
import { readThePornDBKeptByDateDays, readThePornDBRecentDays } from "../catalogue/scope.ts";
import { noteSetup } from "../status/setup.ts";
import type { Host } from "../host.ts";
import { n } from "../numbers.ts";
import { FIRST, QUEUE, type Level } from "../work/chooser.ts";
import { QUEUE_PERIOD_MS, stopped, type Task, type TaskStep } from "../work/task.ts";
import { PER_PAGE, untilNextTurn } from "./client.ts";
import { KEY_REMOVED_TEXT, stashDbKeyRemoved } from "./key-removed.ts";
import { refused, thePornDBRefused } from "./refusals.ts";
import { keepThePornDBScenes, keptThePornDBItem, readCreatorSites, type CreatorSites } from "./keep.ts";
import { readThePornDBKey, thePornDBFor } from "./key.ts";
import { answersList, dueAgain as dueLeftOut, leaveOut, leaveOutPage, leftOut, noLongerLeftOut, resting, type LeftOut } from "./left-out.ts";
import { listsKept, type ThePornDBList } from "./jav-movies.ts";
import { forgetStudioReads, queueStudioReads, readNextStudio } from "./single-creator.ts";
import { noteOutdated } from "./outdated.ts";
import { sceneFromThePornDB } from "./source.ts";

/** The window's walk: the days walked and the one under way. */
export const WINDOW_KEY = "theporndb/window";

const DAY_MS = 86_400_000;

/** No StashDB key saved and none of StashDB's Scenes held: ThePornDB is the install's one source. */
export async function thePornDBAlone(host: Host): Promise<boolean> {
  return (await readApiKey(host)) === null && !(await catalogueHoldsStashDbScenes(host.kv));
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
  /** What the days were walked with: What to import (`filterKey`, without StashDB's Recent days), creator sites and the lists kept; absent: not noted yet. */
  with?: { filters: string; creatorSites: CreatorSites; lists: ThePornDBList[] };
  /** Days to walk again, and the lists of each: walked before What to import was widened, or before changes were passed over (`walkDaysAgain`). */
  widened?: Record<string, ThePornDBList[]>;
  /** Of those, the ones whose held Scenes are kept again too. */
  heldToo?: string[];
  /** How often the days were asked to be walked again: a step sees a request made since it began. */
  asks?: number;
  /** The re-walk under way (of a widened day too), kept apart so a day that ends meanwhile does not lose its place. */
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

const windowKept = kvRecords<Window>((v) => v.v === 1 && Array.isArray(v.walked), () => ({ v: 1, walked: [], kept: 0 }));
const readWindow = (host: Host): Promise<Window> => windowKept.read(host.kv, WINDOW_KEY);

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

/** The window under What to import as it is now: the days walked are to walk again when it may keep a Scene they left out. */
async function withChoicesNow(host: Host): Promise<void> {
  const now = { filters: filterKey({ ...(await readFilters(host)), recentDays: undefined }), creatorSites: await readCreatorSites(host), lists: await listsKept(host) };
  await windowKept.change(host.kv, WINDOW_KEY, (state) => {
    const before = state.with;
    if (before && JSON.stringify(before) === JSON.stringify(now)) return null;
    if (!before) return { ...state, with: now };
    const more = mayKeepMore(filtersOfKey(before.filters), filtersOfKey(now.filters)) || (before.creatorSites !== "on" && now.creatorSites === "on");
    const lists = more ? now.lists : now.lists.filter((l) => !before.lists.includes(l));
    // A list switched off meanwhile is no longer walked again.
    const had = Object.fromEntries(Object.entries(state.widened ?? {}).map(([d, of]) => [d, of.filter((l) => now.lists.includes(l))] as const).filter(([, of]) => of.length > 0));
    if (lists.length === 0) return { ...state, with: now, widened: had };
    // The day under way begins again, as does the re-walk.
    const { day: _day, list: _list, page: _page, ...rest } = state;
    return { ...rest, kept: 0, with: now, ...toWalkAgain({ ...state, widened: had }, lists) };
  });
}

/** Every day walked, to walk these lists of again; the re-walk under way begins again. */
const toWalkAgain = (state: Window, lists: readonly ThePornDBList[]): Pick<Window, "widened" | "rewalk" | "asks"> => ({
  asks: (state.asks ?? 0) + 1,
  widened: Object.fromEntries(state.walked.map((d) => [d, [...new Set([...(state.widened?.[d] ?? []), ...lists])]])),
  rewalk: undefined,
});

/**
 * The days walked are walked again, the Scenes held kept again too: changes of these lists were
 * passed over (`sync.ts`), and a day's list has each of its Scenes as it is now.
 */
export async function walkDaysAgain(host: Host, lists: readonly ThePornDBList[]): Promise<void> {
  await windowKept.change(host.kv, WINDOW_KEY, (state) => (state.walked.length === 0 ? null : { ...state, ...toWalkAgain(state, lists), heldToo: state.walked }));
}

/** A day's id while it rests, and a page's (`left-out.ts`). */
const restId = (day: string) => `day/${day}`;
const pageId = (day: string, at: DayPlace) => `page/${day}/${at.list}/${at.page}`;

/**
 * The window's days not yet walked, those to walk again since What to import was widened, and those
 * due a re-walk, each newest first; none while it is off, and none that rests.
 */
async function daysToWalk(host: Host, now: number): Promise<{ due: string[]; widened: string[]; dueAgain: string[]; days: string[]; state: Window; left: LeftOut[] }> {
  const days = windowDays(await readThePornDBRecentDays(host), now);
  const state = await readWindow(host);
  const left = await leftOut(host.kv, "window");
  const rest = resting(left, now);
  const rests = (d: string) => rest.has(restId(d));
  const due = days.filter((d) => !state.walked.includes(d) && !rests(d));
  const widened = days.filter((d) => state.walked.includes(d) && state.widened?.[d] && !rests(d));
  const again = againKept(state.again, now);
  // A later re-walk only while a Scene that old is still kept by its date (#67): else the Rolling
  // window's pass would remove what it brought as it came.
  const keptDays = await readThePornDBKeptByDateDays(host);
  const walksAt = (age: number) => age === AGAIN_AT[0] || age < keptDays;
  const dueAgain = days.length === 0 ? [] : Object.keys(again).filter((d) => again[d]!.next !== undefined && walksAt(again[d]!.next!) && ageOf(d, now) >= again[d]!.next! && !due.includes(d) && !widened.includes(d) && !rests(d)).sort().reverse();
  return { due, widened, dueAgain, days, state, left };
}

/** Whether a day of ThePornDB's days to import is not walked yet. */
export const daysLeftToImport = async (host: Host, now: number): Promise<boolean> => (await daysToWalk(host, now)).due.length > 0;

/** Where a day's walk is: the list under way (`/scenes`, then JAV titles and movies while kept) and its page. */
export interface DayPlace {
  list: ThePornDBList;
  page: number;
}

/**
 * One page of a day's walk, its Scenes kept as new ones (`keepThePornDBScenes`, so What to import,
 * creator sites, JAV titles and movies decide): how many were written and where the day's walk goes
 * next, null at its end; or the step a refusal answers (`refused`, opened by `doing`). A failure
 * that is no refusal is `failed`'s to answer (`left-out.ts`): on without the page, the day to rest,
 * a step, or null to throw it on. `skipHeld`
 * (a re-walk): a Scene the Catalogue holds already is not written again, nor asked of StashDB.
 */
export async function walkDayPage(host: Host, token: string, day: string, at: DayPlace, lists: readonly ThePornDBList[], now: number, doing: string, failed: (caught: unknown) => Promise<"page" | "whole" | TaskStep | null>, skipHeld = false, creatorSites?: CreatorSites): Promise<{ kept: number; next: DayPlace | null } | { refused: TaskStep } | "rests"> {
  let got;
  try {
    got = await thePornDBFor(host, token).scenesOn(at.list, day, at.page);
  } catch (caught) {
    const later = refused(caught, doing);
    if (later) return { refused: later };
    const out = await failed(caught);
    if (out === null) throw caught;
    if (out === "whole") return "rests";
    return out === "page" ? { kept: 0, next: { ...at, page: at.page + 1 } } : { refused: out };
  }
  const listed = got.items.map(sceneFromThePornDB);
  let scenes = listed;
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
  // One held and not written again may be under another Studio now: the Merge asks about it.
  await noteOutdated(host, listed, kept.written);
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
  const under = day === state.day ? (state.list ?? "scenes") : null;
  const list = under !== null && lists.includes(under) ? under : (lists[0] ?? "scenes");
  return { day, at: { list, page: list === under ? (state.page ?? 1) : 1 } };
}

/** A page of a day left out a day ago or more, asked for again; one of a day no longer imported is forgotten. */
async function retryPage(host: Host, token: string, entry: LeftOut, now: number): Promise<TaskStep> {
  const { day, list, page } = entry.again as unknown as DayPlace & { day: string };
  const doing = `Asking ThePornDB again for ${entry.what}`;
  const tpdb = thePornDBFor(host, token);
  const got = await walkDayPage(host, token, day, { list, page }, [list], now, doing, async (caught) => {
    const out = await leaveOut(host, "window", entry, caught, now, () => answersList(tpdb, `/${list}`, { date: otherDay(day) }));
    return out === "out" ? "whole" : out;
  }, true);
  if (got !== "rests" && "refused" in got) return got.refused;
  if (got !== "rests") {
    await noLongerLeftOut(host.kv, "window", entry.id);
    if (got.kept > 0) await windowKept.change(host.kv, WINDOW_KEY, (state) => ({ ...state, total: (state.total ?? 0) + got.kept }));
  }
  return { done: false, progress: `${doing}.`, continueInMs: await untilNextTurn(host.kv) };
}

/** A day four weeks before, whose list ThePornDB is asked for when it fails on this one's. */
const otherDay = (day: string) => new Date(Date.parse(day) - 28 * DAY_MS).toISOString().slice(0, 10);

/**
 * One step: the next page of the newest day not walked yet, its Scenes kept; with every day walked,
 * the next page of the newest day due again (`AGAIN_AT`), only the Scenes not held yet kept.
 */
export async function windowStep(host: Host, now: number): Promise<TaskStep> {
  const token = await readThePornDBKey(host);
  if (token) await withChoicesNow(host);
  const { due, widened, dueAgain, days, state, left: leftOutPages } = await daysToWalk(host, now);
  const retries = dueLeftOut(leftOutPages, now);
  if (!token || due.length + widened.length + dueAgain.length + retries.length === 0) return { done: true, progress: "No new releases to import from ThePornDB." };
  if (await stashDbKeyRemoved(host)) return { done: true, progress: `Importing ThePornDB's new releases waits: ${KEY_REMOVED_TEXT}.` };
  // A Studio the walk met unread is read before the next page (rule B, `single-creator.ts`), one a
  // step; with creator sites kept everywhere none needs reading. One ThePornDB will not answer is
  // left for the walk to meet again, and the walk goes on.
  const creatorSites = await readCreatorSites(host);
  if (creatorSites === "on") await forgetStudioReads(host);
  else {
    const doing = "Reading a ThePornDB Studio's newest Scenes, to tell whether it is a single creator's own";
    try {
      if (await readNextStudio(host, thePornDBFor(host, token), now, (caught) => thePornDBRefused(caught, doing) !== null)) return { done: false, progress: `${doing}.`, continueInMs: await untilNextTurn(host.kv) };
    } catch (caught) {
      const later = thePornDBRefused(caught, doing);
      if (later) return later;
      // Taken off the list: on to the walk.
    }
  }
  // What was left out of days no longer imported is forgotten.
  const imported = (id: string) => days.length > 0 && (days.includes(id.split("/")[1]!) || id.split("/")[1]! in (state.again ?? {}));
  if (leftOutPages.some((e) => !imported(e.id))) await noLongerLeftOut(host.kv, "window", (id) => !imported(id));
  const retry = retries.find((e) => e.again && imported(e.id));
  if (retry) return retryPage(host, token, retry, now);
  if (due.length + widened.length + dueAgain.length === 0) return { done: true, progress: "No new releases to import from ThePornDB." };
  const first = due.length > 0;
  const widening = !first && widened.length > 0;
  const under: Pick<Window, "day" | "list" | "page"> = first ? state : (state.rewalk ?? {});
  const ofDays = first ? due : widening ? widened : dueAgain;
  const kept = await listsKept(host);
  const dayNext = under.day && ofDays.includes(under.day) ? under.day : ofDays[0]!;
  const toWiden = widening ? kept.filter((l) => state.widened![dayNext]!.includes(l)) : [];
  const lists = toWiden.length > 0 ? toWiden : kept;
  const { day, at } = resumeAt(under, ofDays, lists);
  const doing = first ? `Importing ThePornDB's releases of ${day}` : `Importing ThePornDB's releases of ${day} again`;
  const walked = await walkDayPage(host, token, day, at, lists, now, doing, (caught) => {
    const tpdb = thePornDBFor(host, token);
    const what = `ThePornDB's releases of ${day}`;
    return leaveOutPage(
      host,
      "window",
      { page: { id: pageId(day, at), what: `page ${at.page} of ${what}`, again: { day, ...at } }, whole: { id: restId(day), what } },
      caught,
      now,
      () => answersList(tpdb, `/${at.list}`, { date: day, page: at.page + 1, per_page: PER_PAGE }),
      () => answersList(tpdb, `/${at.list}`, { date: otherDay(day) }),
    );
  }, !first && !(widening && state.heldToo?.includes(day)), creatorSites);
  if (walked === "rests") return { done: false, progress: `ThePornDB fails on its releases of ${day}: tried again in a day.`, continueInMs: await untilNextTurn(host.kv) };
  if ("refused" in walked) return walked.refused;
  if (leftOutPages.some((e) => e.id === restId(day))) await noLongerLeftOut(host.kv, "window", restId(day));
  const total = (state.total ?? 0) + walked.kept;
  const again = againKept(state.again, now);
  const next: Window = { v: 1, walked: state.walked.filter((d) => days.includes(d)), kept: state.kept, ...(total ? { total } : {}), ...(state.with ? { with: state.with } : {}), ...(state.asks ? { asks: state.asks } : {}) };
  const stillWidened = Object.fromEntries(Object.entries(state.widened ?? {}).filter(([d]) => days.includes(d) && !(widening && d === day && walked.next === null)));
  if (Object.keys(stillWidened).length > 0) next.widened = stillWidened;
  const heldToo = (state.heldToo ?? []).filter((d) => d in stillWidened);
  if (heldToo.length > 0) next.heldToo = heldToo;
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
    } else if (!widening) {
      const times = (again[day]?.times ?? 0) + 1;
      again[day] = { ...(at !== undefined ? { next: at } : {}), times };
    }
  } else if (first) Object.assign(next, { day, page: walked.next!.page, ...(walked.next!.list !== "scenes" ? { list: walked.next!.list } : {}) });
  else next.rewalk = { day, page: walked.next!.page, kept: dayKept, ...(walked.next!.list !== "scenes" ? { list: walked.next!.list } : {}) };
  if (Object.keys(again).length > 0) next.again = again;
  await windowKept.change(host.kv, WINDOW_KEY, (had) => {
    if (had.asks === state.asks) return next;
    // Run now steps beside the sync: asked meanwhile to walk the days again, this step's day too.
    const { day: _day, list: _list, page: _page, rewalk: _rewalk, ...rest } = next;
    const walkedNow = first && ended;
    const { with: choices, asks } = had;
    return {
      ...rest,
      kept: walkedNow ? next.kept : 0,
      with: choices,
      asks,
      widened: { ...had.widened, ...(walkedNow ? { [day]: kept } : {}) },
      heldToo: [...(had.heldToo ?? []), ...(walkedNow ? [day] : [])],
    };
  });
  if (total > 0) await noteSetup(host, "newScenesKept", now);
  const said = first ? `Kept ${n(dayKept)} of ThePornDB's releases of ${day}` : `Kept ${n(dayKept)} more of ThePornDB's releases of ${day}, walked again`;
  const left = due.length + widened.length + dueAgain.length - (ended ? 1 : 0);
  if (left === 0) return { done: true, progress: `${said}; done.` };
  return { done: false, progress: `${said}; ${n(left)} ${left === 1 ? "day" : "days"} to import.`, continueInMs: await untilNextTurn(host.kv) };
}

/**
 * The window's progress as set-up's facts take it (`SetupFacts`): `newScenes` as the Status page and
 * the set-up wizard show it, "3 of 7 days, 1,234 Scenes kept", and "; 2 days checked again" once any
 * day of the last `LAST_AGE` was, null while it is off; `newScenesDone` once every day was walked.
 * The days counted are those in the window now.
 */
export async function windowProgress(host: Host, now: number): Promise<{ newScenes: string | null; newScenesDone?: boolean }> {
  const { days, state } = await daysToWalk(host, now);
  if (days.length === 0) return { newScenes: null };
  const walked = days.filter((d) => state.walked.includes(d)).length;
  const kept = state.total ?? 0;
  const again = Object.entries(state.again ?? {}).filter(([d, a]) => (a.times ?? 0) > 0 && ageOf(d, now) <= LAST_AGE).length;
  const said = `${n(walked)} of ${n(days.length)} ${days.length === 1 ? "day" : "days"}, ${n(kept)} ${kept === 1 ? "Scene" : "Scenes"} kept`;
  return { newScenes: again > 0 ? `${said}; ${n(again)} ${again === 1 ? "day" : "days"} checked again` : said, newScenesDone: walked === days.length };
}

/**
 * The window's level while a day is due: on a ThePornDB-only install, level 1 while it is not yet
 * walked back to its oldest day (the week Build the Catalogue starts, or the days the Owner added),
 * as the first StashDB build is; level 3 for a day added as it ends, the oldest walked, and always
 * with StashDB's key too, whose build is the first build there.
 */
async function windowLevel(host: Host, now: number): Promise<Level | null> {
  if (!(await readThePornDBKey(host)) || (await stashDbKeyRemoved(host))) return null;
  await withChoicesNow(host);
  const { due, widened, dueAgain, days, left } = await daysToWalk(host, now);
  if (due.length === 0) return widened.length + dueAgain.length + dueLeftOut(left, now).length > 0 ? QUEUE : null;
  return due.includes(days.at(-1)!) && (await thePornDBAlone(host)) ? FIRST : QUEUE;
}

const windowWanted = async (host: Host, now: number): Promise<boolean> => (await windowLevel(host, now)) !== null;

/**
 * The window as a task of Background work: with ThePornDB alone, level 1 until it is walked back to
 * its oldest day, so Run now carries the press to the week's end and it goes ahead of upkeep; then, and
 * with StashDB's key too, a long queue (level 3).
 */
export const thePornDBWideningTask: Task = {
  id: "theporndb-new-releases",
  name: "New Scenes from ThePornDB",
  does: "Imports ThePornDB's days to import, then each new day",
  sources: ["theporndb"],
  periodMs: QUEUE_PERIOD_MS,
  wanted: windowLevel,
  step: (host, now) => windowStep(host, now).catch(stopped("Importing new Scenes from ThePornDB")),
  runNow: windowWanted,
};
