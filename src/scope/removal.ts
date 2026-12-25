// The Rolling window and removal (ADR-0009; spec docs/stashdb-scopes/spec.md, "The Rolling window
// and removal"): Background work's daily pass "Removing untouched Scenes".
//
// - **The setting** "Keep untouched Scenes for (days)" (`keepUntouchedDays`, the What to import tab): 1 to
//   365, 30 as installed (unset or 0 reads as 30: Ether's drawer cannot leave a number empty).
// - **What is kept**, of each held Scene: a Local Scene and a Merged ThePornDB Scene always; a
//   Touched one (`touched.ts`: by what Touched a ThePornDB Scene Merged into it, too); one in the Scope (StashDB's whole, or from its year on); one dated within the Rolling window or
//   the Recent days, whichever is longer (a shorter window would remove what the next walk brings
//   back); one with a lookup record, or a Merged ThePornDB Scene's, within the Rolling window (`seen.ts`). An unchosen Scope keeps
//   every StashDB Scene. The rest is removed (`kinds.delete`, with its Releases' records; images'
//   records are keyed by image id, shared with Studios and Performers, and drop their oldest
//   themselves).
// - **Not seen at all**, and so not kept for it (the Owner's decision, 2026-12-20): a Scene starred,
//   rated or put in a playlist in Ether's own apps by a Viewer who never uses StashFlow or Kodi, and
//   one opened there. Ether's own apps show the Scenes only when the Owner publishes the library to
//   them (the manifest declares it adapter-only); the removal runs whether or not they did, and the
//   setting's help says so. Plays there are seen, by Ether's watch events.
// - **The pass:** once a UTC day, level 3, the add-on's items walked by id (`kinds.items`, a page of
//   1,000 a step). Untouched Scenes whose last day kept is tomorrow or earlier are written to the
//   pass's due list as it walks (`due.ts`: pages of 500, at most 50,000 Scenes), published at its
//   end, so each Viewer's sweeps read their Ether state of them before they go (`ether-touches.ts`:
//   Ether's state of a removed item never comes back). A Scene past its last day is removed only
//   when the list published on an earlier day named it; one past the list's most, or never listed
//   (a first pass, a dropped Favourite, a narrowing), is listed now and waits a day. Skipped while
//   StashDB's Scenes are all kept (the whole, or no Scope chosen) and ThePornDB holds nothing. No
//   Catalogue source is asked.
// - **Narrowing the Scope** (#68): a Scope narrower than the one the last pass started with
//   (`scopeNarrowed`) makes the task wanted whatever the day; the configure route starts no job,
//   so the pass starts on the next schedule. A pass under way reads the settings each step, so the rest
//   of its walk applies the new Scope, and the next pass starts as it ends. The Scope's date removes
//   nothing through the catalogue's walk (`filters.ts` `onlyScopeDateNarrowed`).
// - **A Tag or Studio left out, on Recent days** (#167): the catalogue's walk asks StashDB for the days
//   only, so a held StashDB Scene outside them that has one is this pass's to remove. Neither its
//   date nor a lookup record keeps it; what Touched it does. It goes 24 hours after a published list
//   first named it for that (`due.ts`), and after the last save that left a name out, however it was
//   listed before and whatever the UTC day, so each Viewer's sweep, and an Owner who puts the name
//   back, have a day. More names left out than the last pass started with make the task wanted at once.
//   (From a year on, or with the whole, that walk checks every Scene.)
// - **A read that fails removes nothing:** most readers answer a key they cannot read as empty, which
//   would make a Touched Scene look untouched, so the pass watches its own reads (`watchedReads`)
//   and a page with a failed read throws before anything is deleted; the step is tried again.
// - **`scope/state`**: the pass under way (its cursor, tally, due list being written and the Scope
//   it started with), the Scope the last pass started with, and the
//   last pass's figures, for the Status page.

import { deleteScenes } from "../catalogue/scene-writes.ts";
import type { Host, KindItemInput, KvService } from "../host.ts";
import { KIND } from "../catalogue/kind.ts";
import { forgetLate } from "../catalogue/late-scenes.ts";
import { SCENE_LEVEL } from "../catalogue/item.ts";
import { sourceOfId } from "../catalogue/scene-id.ts";
import { hasNameLeftOut, NO_FILTERS, filtersIn, readFilters, scopeKeepsAllOf, type CatalogueFilters } from "../catalogue/filters.ts";
import { inScopeByDate, readSettings, rollingWindowIn, scopeHoldsAll, scopeIn, scopeNarrowed, stashDbAllKept, stashDbKeptByDateDays, thePornDBKeptByDateDays, thePornDBRecentDaysIn, type StashDbScope } from "../catalogue/scope.ts";
import { kvRecords } from "../kv-records.ts";
import { isHiddenFromLists } from "../local/file-marks.ts";
import { count, n } from "../numbers.ts";
import { ReleaseStore } from "../playback/store.ts";
import { holdsThePornDBScenes } from "../theporndb/keep.ts";
import { goneFromCatalogue } from "../theporndb/left-out.ts";
import { mendRedirects, mergedInto, mergedIntoScene } from "../theporndb/merged.ts";
import { forgetOutdated } from "../theporndb/outdated.ts";
import { endTurn, takeTurn, TURN_WAIT_MS } from "../theporndb/turns.ts";
import { QUEUE } from "../work/chooser.ts";
import { stopped, type Task, type TaskStep } from "../work/task.ts";
import { addDue, dropPassed, dueListed, dueIdsUpTo, newDraft, openDue, publishDue, type DueDraft, type LeftOutSince } from "./due.ts";
import { pagesSweptByAll } from "./ether-touches.ts";
import { dayOf, lookupRecords } from "./seen.ts";
import { heldSceneOf, touchedCheck } from "./touched.ts";

export const STATE_KEY = "scope/state";
/** When a save last left out more Tags or Studios on Recent days (a time in ms). Its own key: a pass under way writes the state. */
const LEFT_OUT_AT_KEY = "scope/left-out-at";
/** Items read a step: `kinds.items`' most. */
const PAGE = 1_000;
/** Ids a `kinds.delete`. */
const DELETE_BATCH = 500;
const DAY_MS = 86_400_000;

/** What a pass counts for the Status page (`status.ts`). */
export interface PassFigures {
  read: number;
  removed: number;
  /** StashDB Scenes in its Scope: from its year on, or dated within the Recent days. */
  inScope?: number;
  /** Scenes of either source outside their Scope, kept, with a lookup record. */
  lookedUp?: number;
  /** Untouched Scenes at or past their last day kept (listed or waiting for a later list). */
  due?: number;
  /** Of those, the ones in the published due list (`due.ts`: at most 50,000). */
  listed?: number;
  /** Of those listed, the ones past their last day by the next pass: what it removes, once each recent Viewer's sweep has read them. */
  next?: number;
}

interface Pass extends Omit<PassFigures, "due" | "listed" | "next"> {
  /** The last item id read. */
  cursor: string;
  /** The due list this pass writes (`due.ts`), and the Scenes due so far, listed or not. */
  due: DueDraft;
  dueCount?: number;
  /** Of the Scenes listed so far, those the next pass removes (`PassFigures.next`). */
  nextCount?: number;
  /** The first page of the published due list the walk is not yet past. */
  duePage: number;
  startedAt: number;
  /** StashDB's Scope as the pass found it at its start (`scopeIn`; null: none chosen). */
  scope?: StashDbScope | null;
  /** The Tags and Studios left out at its start. */
  leftOut?: NamesLeftOut;
}

export interface ScopeState {
  v: 1;
  pass?: Pass;
  /** The last pass ended: its UTC day, when, and its figures. */
  last?: PassFigures & { day: number; endedAt: number };
  /** StashDB's Scope the last pass started with: one narrower now starts a pass at once. */
  applied?: StashDbScope | null;
  /** The Tags and Studios left out as the last pass started. */
  leftOut?: NamesLeftOut;
}

type NamesLeftOut = Pick<CatalogueFilters, "noTags" | "noStudios">;
const namesLeftOut = async (host: Host): Promise<NamesLeftOut> => {
  const { noTags = [], noStudios = [] } = await readFilters(host);
  return { noTags, noStudios };
};

const freshPass = (now: number, scope: StashDbScope | null, leftOut: NamesLeftOut): Pass => ({ cursor: "", read: 0, removed: 0, due: newDraft(now), duePage: 0, startedAt: now, scope, leftOut });

/** Whether the Scope was narrowed since the last pass started. */
const narrowedSince = (state: ScopeState, settings: Record<string, unknown>) => state.applied !== undefined && scopeNarrowed(state.applied, scopeIn(settings));
/** Whether, on Recent days, a Tag or Studio was left out since the last pass started. */
const moreLeftOutSince = async (host: Host, state: ScopeState, settings: Record<string, unknown>) =>
  state.leftOut !== undefined && scopeIn(settings)?.kind === "recent" && !scopeKeepsAllOf({ ...NO_FILTERS, ...state.leftOut }, { ...NO_FILTERS, ...(await namesLeftOut(host)) });
const states = kvRecords<ScopeState>((v) => v.v === 1, () => ({ v: 1 }));
export const readScopeState = (host: Host): Promise<ScopeState> => states.read(host.kv, STATE_KEY);
const saveScopeState = (host: Host, state: ScopeState) => host.kv.put(STATE_KEY, JSON.stringify(state));

/**
 * A settings save, before Ether stores it (`/ether/configure` gets the new values while
 * `settings.get` still answers the old): while the old settings kept every StashDB Scene, no pass
 * recorded the Scope (none runs on the whole with no ThePornDB Scenes), so the old Scope is recorded
 * as `applied` here, and a narrowing from the whole starts its pass at once and says so. A Scope
 * that removes is recorded by its passes. A Tag or Studio newly left out on Recent days is timed
 * (`LEFT_OUT_AT_KEY`): put back and left out again between two passes, the due list's mark is from
 * before, and its Scenes wait 24 hours from this save. Never throws: a save never fails for it.
 */
export async function noteScopeBeforeSave(host: Host, incoming: Record<string, unknown>): Promise<void> {
  try {
    const before = await readSettings(host);
    if (scopeIn(incoming)?.kind === "recent" && (scopeIn(before)?.kind !== "recent" || !scopeKeepsAllOf(filtersIn(before), filtersIn(incoming)))) await host.kv.put(LEFT_OUT_AT_KEY, String(Date.now()));
    if (!stashDbAllKept(before) || !scopeNarrowed(scopeIn(before), scopeIn(incoming))) return;
    const state = await readScopeState(host);
    if (state.pass) return;
    await saveScopeState(host, { ...state, applied: scopeIn(before) });
  } catch {
    // Storage failing: the pass starts on its day, saying "Under way".
  }
}

/** Whether a pass has anything it could remove. */
async function passCouldRemove(host: Host): Promise<boolean> {
  const settings = await readSettings(host);
  return !stashDbAllKept(settings) || (await holdsThePornDBScenes(host));
}

/** The UTC day of a Scene's date (`hints.date`, else `released`), or null when undated. */
function dateDayOf(item: KindItemInput): number | null {
  const date = (item.hints as { date?: unknown } | undefined)?.date;
  const ms = typeof date === "string" ? Date.parse(date.slice(0, 10)) : typeof item.released === "number" ? item.released * 1000 : NaN;
  return Number.isFinite(ms) ? dayOf(ms) : null;
}

/**
 * The host with its storage watched: a read that fails is remembered (and still thrown, which
 * most readers swallow, answering as if the key were empty). `failed()` says whether one did, so the
 * step removes nothing on a reading that may have missed a touch.
 */
function watchedReads(host: Host): { host: Host; failed: () => unknown } {
  let failure: unknown = null;
  const kv = host.kv;
  const watched: KvService = {
    ...kv,
    get: async (key) => {
      try {
        return await kv.get(key);
      } catch (caught) {
        failure ??= caught;
        throw caught;
      }
    },
    list: async (prefix) => {
      try {
        return await kv.list(prefix);
      } catch (caught) {
        failure ??= caught;
        throw caught;
      }
    },
    put: (key, value) => kv.put(key, value),
    delete: (key) => kv.delete(key),
    usage: () => kv.usage(),
  };
  return { host: Object.create(host, { kv: { value: watched } }) as Host, failed: () => failure };
}

/** What a page's reading decided: the Scenes to remove, and those for the next due list, in the walk's order. */
interface Verdicts {
  remove: string[];
  due: string[];
  /** Of `due`, those past their last day by the next pass's day. */
  dueNext: Set<string>;
  /** Of `due`, those with a Tag or Studio left out, and since when they are listed for it (null: from now). */
  leftOut: LeftOutSince;
  /** The page's StashDB Scenes in the Scope, and its Scenes kept outside it with a lookup record. */
  inScope: number;
  lookedUp: number;
}

/** What the published list says of the page's Scenes (`dueIdsUpTo`). */
type Listed = Pick<Awaited<ReturnType<typeof dueIdsUpTo>>, "ids" | "leftOut">;

/**
 * The page's Scenes judged by the rule above. A Scene past its last day goes only when the due list
 * published on an earlier day named it, so a Viewer's sweep could read their Ether state of it first;
 * one it did not name (past the list's most, or never due) is due now and waits. One with a Tag or
 * Studio left out goes whatever its last day, 24 hours after it was first listed for that.
 */
async function judge(host: Host, items: KindItemInput[], settings: Record<string, unknown>, listed: Listed, now: number): Promise<Verdicts> {
  const today = dayOf(now);
  const windowDays = rollingWindowIn(settings);
  const stashByDate = stashDbKeptByDateDays(settings);
  const tpdbRecentDays = thePornDBRecentDaysIn(settings);
  const tpdbByDate = thePornDBKeptByDateDays(settings);
  const scope = scopeIn(settings);
  const scenes = items.filter((i) => (i.level ?? SCENE_LEVEL) === SCENE_LEVEL && sourceOfId(i.id) !== "local");
  const merged = await mergedInto(host.kv, scenes.filter((i) => sourceOfId(i.id) === "theporndb").map((i) => i.id));
  const seenOn = lookupRecords(host.kv);
  const mergedFrom = mergedIntoScene(host.kv);
  const touched = await touchedCheck(host, mergedFrom);
  const names = await namesLeftOut(host);
  const leftOutAt = Number((await host.kv.get(LEFT_OUT_AT_KEY)) ?? 0);
  const out: Verdicts = { remove: [], due: [], dueNext: new Set(), leftOut: {}, inScope: 0, lookedUp: 0 };
  for (const item of scenes) {
    // A Merged ThePornDB Scene, by its redirect or, that lost to a damaged key, by its hidden item,
    // which only a Merge hides. A StashDB Scene is hidden only while its history moves (`local/deleted.ts`).
    if (merged.has(item.id.toLowerCase()) || (sourceOfId(item.id) === "theporndb" && isHiddenFromLists(item))) continue;
    const held = heldSceneOf(item);
    const dated = dateDayOf(item);
    // In the Scope by its date: StashDB's (from its year on, or its Recent days), or ThePornDB's Recent days.
    let byItsDate: boolean;
    let byDate: number;
    let leftOut = false;
    if (sourceOfId(item.id) === "stashdb") {
      if (scopeHoldsAll(scope)) continue;
      const inScope = inScopeByDate(scope, dated, today);
      if (inScope) out.inScope++;
      if (inScope && scope.kind === "fromYear") continue;
      leftOut = scope.kind === "recent" && !inScope && hasNameLeftOut(item, names);
      byItsDate = inScope;
      byDate = stashByDate;
    } else {
      byItsDate = dated !== null && dated >= today - tpdbRecentDays;
      byDate = tpdbByDate;
    }
    let seen = await seenOn(item.id);
    // The last day it is kept, by its date and by its lookup record.
    const lastDayKept = () => Math.max(dated === null ? -Infinity : dated + byDate, seen === null ? -Infinity : seen + windowDays);
    // The lookup records of the ThePornDB Scenes Merged into it are its own too, however it was
    // Merged: read here, no Merge made before the records were carried needs a repair.
    if (sourceOfId(item.id) === "stashdb" && lastDayKept() <= today + 1) {
      for (const from of await mergedFrom(item.id)) {
        const day = await seenOn(from);
        if (day !== null && (seen === null || day > seen)) seen = day;
      }
    }
    const lastDay = lastDayKept();
    const keptLookedUp = !byItsDate && seen !== null;
    if (lastDay > today + 1 && !leftOut) {
      if (keptLookedUp) out.lookedUp++;
      continue;
    }
    if (await touched(held)) {
      if (keptLookedUp) out.lookedUp++;
      continue;
    }
    const listedFor = leftOut ? listed.leftOut.get(item.id) : undefined;
    const since = listedFor === undefined ? undefined : Math.max(listedFor, leftOutAt);
    const goesBy = (day: number, at: number) => lastDay < day || (since !== undefined && at - since >= DAY_MS);
    if (goesBy(today, now) && listed.ids.has(item.id)) out.remove.push(item.id);
    else {
      out.due.push(item.id);
      if (leftOut) out.leftOut[item.id] = since ?? null;
      if (goesBy(today + 1, (today + 1) * DAY_MS)) out.dueNext.add(item.id);
    }
  }
  return out;
}

/** Removes these Scenes from Ether, with their Releases' records. */
async function removeScenes(host: Host, ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += DELETE_BATCH) await deleteScenes(host, ids.slice(i, i + DELETE_BATCH));
  await new ReleaseStore(host).forget(ids);
  await goneFromCatalogue(host.kv, ids);
  await forgetOutdated(host.kv, ids);
  await forgetLate(host.kv, ids);
}

/** One step of the pass, never beside a step of the Merge task (`turns.ts`): a Scene judged untouched could be Merged into before it is removed. */
export async function removalStep(host: Host, now: number): Promise<TaskStep> {
  if (!(await takeTurn(host, "removal", now))) return { done: false, progress: "Removing untouched Scenes: waiting for ThePornDB Scenes to be Merged into StashDB's.", continueInMs: TURN_WAIT_MS };
  try {
    return await passStep(host, now);
  } finally {
    await endTurn(host, "removal");
  }
}

/** A page of items read, its untouched Scenes past the window removed. */
async function passStep(host: Host, now: number): Promise<TaskStep> {
  const settings = await readSettings(host);
  const state = await readScopeState(host);
  if (!host.kinds || !(await passCouldRemove(host))) {
    if (state.pass) {
      delete state.pass;
      await saveScopeState(host, state);
    }
    return { done: true, progress: "No untouched Scenes to remove." };
  }
  const pass = state.pass ?? freshPass(now, scopeIn(settings), await namesLeftOut(host));
  // As a pass starts, with a StashDB key or none: the Merge task, which mends them too, needs one.
  if (pass.cursor === "") await mendRedirects(host);
  const page = await host.kinds.items(KIND, pass.cursor, PAGE);
  const reads = watchedReads(host);
  // The published due list, read in step with the walk; its pages a recent Viewer has not swept name nothing.
  const cursor = await openDue(host.kv, pass.duePage, dayOf(now), (list) => pagesSweptByAll(reads.host.kv, list, dayOf(now)));
  const swept = cursor ? await dueIdsUpTo(host.kv, cursor, page.nextCursor ? (page.items.at(-1)?.id ?? null) : null) : null;
  const verdicts = await judge(reads.host, page.items, settings, swept ?? { ids: new Set(), leftOut: new Map() }, now);
  // A read that failed may have missed a touch: nothing is removed, and the step is tried again.
  const failure = reads.failed();
  if (failure) throw failure instanceof Error ? failure : new Error(String(failure));
  if (verdicts.remove.length > 0) await removeScenes(host, verdicts.remove);
  const due = await addDue(host.kv, pass.due, verdicts.due, verdicts.leftOut);
  // The list takes the page's due Scenes in order, until it is full.
  const listedNow = verdicts.due.slice(0, dueListed(due) - dueListed(pass.due));
  const next: Pass = {
    ...pass,
    cursor: page.items.at(-1)?.id ?? pass.cursor,
    read: pass.read + page.items.length,
    removed: pass.removed + verdicts.remove.length,
    inScope: (pass.inScope ?? 0) + verdicts.inScope,
    lookedUp: (pass.lookedUp ?? 0) + verdicts.lookedUp,
    dueCount: (pass.dueCount ?? 0) + verdicts.due.length,
    nextCount: (pass.nextCount ?? 0) + listedNow.filter((id) => verdicts.dueNext.has(id)).length,
    due,
    duePage: swept?.next.page ?? pass.duePage,
  };
  if (page.nextCursor) {
    await saveScopeState(host, { ...state, pass: next });
    // The published pages the walk is past: their Scenes are removed or listed again.
    if (cursor && swept) await dropPassed(host.kv, cursor, swept.next);
    return { done: false, progress: `Removing untouched Scenes: ${count(next.removed, "Scene")} removed of ${n(next.read)} read.`, continueInMs: 0 };
  }
  await publishDue(host.kv, next.due, dayOf(now), now);
  const { pass: _done, ...rest } = state;
  const last = { day: dayOf(now), endedAt: now, read: next.read, removed: next.removed, inScope: next.inScope ?? 0, lookedUp: next.lookedUp ?? 0, due: next.dueCount ?? 0, listed: dueListed(next.due), next: next.nextCount ?? 0 };
  await saveScopeState(host, { ...rest, applied: next.scope ?? null, ...(next.leftOut ? { leftOut: next.leftOut } : {}), last });
  return { done: true, progress: next.removed > 0 ? `Removed ${count(next.removed, "Scene")} left untouched past the Rolling window, of ${n(next.read)} read.` : `No untouched Scenes to remove (${n(next.read)} checked).` };
}

/**
 * Wanted while a pass is under way, once a UTC day while one could remove anything, and at once
 * when the Scope was narrowed since the last pass started (the configure route starts no job, so
 * the next schedule reads it).
 */
async function removalWanted(host: Host, now: number): Promise<boolean> {
  const state = await readScopeState(host);
  if (state.pass) return true;
  const settings = await readSettings(host);
  const narrowed = narrowedSince(state, settings) || (await moreLeftOutSince(host, state, settings));
  if (!narrowed && state.last && state.last.day >= dayOf(now)) return false;
  return passCouldRemove(host);
}

/** The pass as a task of Background work: a long queue (level 3), once a day. */
export const removalTask: Task = {
  id: "scope-removal",
  name: "Removing untouched Scenes",
  does: "Removes Scenes outside the Scope nobody touched for the days you set",
  periodMs: DAY_MS,
  wanted: async (host, now) => ((await removalWanted(host, now)) ? QUEUE : null),
  nextDueAt: async (host) => {
    const last = (await readScopeState(host)).last;
    return last ? (last.day + 1) * DAY_MS : null;
  },
  step: (host, now) => removalStep(host, now).catch(stopped("Removing untouched Scenes")),
  runNow: async (host, now) => {
    if (!(await passCouldRemove(host))) return false;
    const state = await readScopeState(host);
    if (!state.pass) await saveScopeState(host, { ...state, pass: freshPass(now, scopeIn(await readSettings(host)), await namesLeftOut(host)) });
    return true;
  },
};
