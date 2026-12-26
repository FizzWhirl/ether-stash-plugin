// A ThePornDB Studio's or Performer's whole history walked into the Catalogue (ADR-0008, "Import"):
// every Scene ThePornDB lists for them, newest first, a request a step at ThePornDB's pace, each page
// kept as it comes (`keepThePornDBScenes`). Scenes added since come through `/changes` (#11).
//
// - **Who wants a walk:** each walk keeps the reasons it is wanted for (`"favourite"`, a StashDB
//   Studio's twin). `wantHistory` adds one, `unwantHistory` takes one away, and a walk no
//   reason wants is forgotten at once: its next step finds nothing and asks ThePornDB nothing. The
//   Scenes it kept are never removed while a walk of theirs is wanted (they are Touched,
//   `thePornDBHistoryWalks`); once none is they are ordinary, and those untouched leave with the Rolling window (`scope/removal.ts`). A finished walk is kept as finished while any reason wants it, so wanting
//   it again does not walk it again. The first Studio wanted is set-up's first Studio imported
//   (`studioImported`, `status/setup.ts`): a ThePornDB-only install's steps 2 and 3.
// - **Newest first, past the 10,000-result cap:** the list is asked newest release date first
//   (`TPDB_QUERY.newestReleased`), 25 a page. A list ThePornDB cuts at 10,000 (a big network) is
//   walked again from its oldest day reached (`date <=` that day; `<` when a whole pass stayed on
//   one day), until a pass ends inside the cap. The Scenes of that day are read twice; keeping is
//   idempotent.
// - **ThePornDB's Scenes, then its JAV titles and movies** when the Owner keeps those
//   (`jav-movies.ts`), each list a pass of its own. A walk done before a list was switched on walks
//   that list then; one switched off is not walked further.
// - **A Favourite StashDB Studio** (with both keys, `gap-fill.ts`): its walk's one step finds the
//   same Studio on ThePornDB (`thePornDBStudioOf`) and wants that one's walked for
//   `stashdb:<its id>`, kept as its `twin`; once no reason wants the StashDB Studio, that reason
//   goes from the twin. Looked up once while wanted: a Studio StashDB or ThePornDB adds later is
//   found when it is favoured again.
// - **One walk at a time,** the one wanted longest first, as a task of Background work (level 3, a
//   long queue). One key per walk (`theporndb/history/<studio|performer>/<uuid>`).
// - **With a StashDB key too,** a page keeps only the Scenes StashDB holds no Match for
//   (`gap-fill.ts`, through the keep): ThePornDB fills only what StashDB lacks. With StashDB's key
//   removed from such an install, no walk steps until it is back (`key-removed.ts`).
// - **What to import widened** (a Tag, a Studio, a gender, creator sites wanted again): a walk remembers
//   what it was made with (`Walk.with`) and begins again at the newest page once that may keep a
//   Scene it left out. A type switched off is forgotten as walked, so it is walked anew when on.
// - **What ThePornDB fails on every time** (`left-out.ts`): a page is left out while the page after
//   it answers, and read a day later by its days (`retryPage`), as new Scenes move the pages; a walk
//   that fails there too rests a day, and the others go on.
// - **Only with a ThePornDB token** is a walk wanted: an install of StashDB alone writes none of
//   these keys; the sync's upkeep wants a Favourite's walk once a token is saved (`favourites.ts`).

import { filterKey, filtersOfKey, mayKeepMore, readFilters } from "../catalogue/filters.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { sourceOfId, THEPORNDB_PREFIX, thePornDBUuidOf } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import { count, n } from "../numbers.ts";
import { noteSetup } from "../status/setup.ts";
import { QUEUE } from "../work/chooser.ts";
import { QUEUE_PERIOD_MS, stopped, type Task, type TaskStep } from "../work/task.ts";
import { PER_PAGE, untilNextTurn, RESULT_CAP } from "./client.ts";
import { readThePornDBKey, thePornDBFor } from "./key.ts";
import { KEY_REMOVED_TEXT, stashDbKeyRemoved } from "./key-removed.ts";
import { refused } from "./refusals.ts";
import { thePornDBStudioOf } from "./studio-pairs.ts";
import { noteStudioTwin } from "./stashdb-lists.ts";
import { keepThePornDBScenes, readCreatorSites, type CreatorSites } from "./keep.ts";
import { answersList, besides, dueAgain, leaveOut, leaveOutPage, leftOut, noLongerLeftOut, resting, tryFurther, type LeftOut } from "./left-out.ts";
import { thePornDBNames } from "./names.ts";
import { listsKept, type ThePornDBList } from "./jav-movies.ts";
import { thePornDBListsFor, TPDB_QUERY, type ThePornDBLists } from "./source.ts";

export const HISTORY_PREFIX = "theporndb/history/";

/**
 * A ThePornDB Studio (its child Studios with it) or a shared Performer, by its `tpdb-` id;
 * or a StashDB Studio, whose walk is the same Studio's on ThePornDB.
 */
export interface HistoryOf {
  kind: "studio" | "performer";
  id: string;
}

interface Walk {
  v: 1;
  of: HistoryOf;
  /** Why it is walked; none left, it is forgotten. */
  for: string[];
  /** When it was first wanted: the longest wanted is walked first. */
  since: number;
  /** The page of this pass to ask next. */
  page: number;
  /** This pass's bound: Scenes released up to this day (absent: the whole list). */
  upTo?: { date: string; operation: "<=" | "<" };
  /** The oldest release day this pass has read. */
  oldest?: string;
  kept: number;
  /** The list this pass reads (absent: ThePornDB's Scenes, `/scenes`). */
  list?: ThePornDBList;
  /** The lists walked to their end (absent: none, or `/scenes` alone once done). */
  walked?: ThePornDBList[];
  /** When every list kept then was walked; a list switched on later opens it again. */
  doneAt?: number;
  /** What to import (`filterKey`, without the Recent days) and creator sites as it was walked; absent: not noted yet. */
  with?: { filters: string; creatorSites: CreatorSites };
  /** A StashDB Studio's: the same Studio on ThePornDB once looked up (null: none). */
  twin?: string | null;
}

const walkedOf = (w: Walk): ThePornDBList[] => w.walked ?? (w.doneAt !== undefined ? ["scenes"] : []);

/**
 * The list a walk reads next: the one under way while it is kept and not walked, else the first
 * list kept it has not walked (`/scenes`, then `/jav` and `/movies` when switched on,
 * `jav-movies.ts`); null when it has walked every list kept.
 */
function listUnderWay(w: Walk, kept: readonly ThePornDBList[]): ThePornDBList | null {
  const walked = walkedOf(w);
  const current = w.list ?? "scenes";
  if (kept.includes(current) && !walked.includes(current)) return current;
  return kept.find((l) => !walked.includes(l)) ?? null;
}

const ofStashDB = (of: HistoryOf) => of.kind === "studio" && sourceOfId(of.id) === "stashdb";
const keyOf = (of: HistoryOf) => `${HISTORY_PREFIX}${of.kind}/${ofStashDB(of) ? `stashdb-${of.id.toLowerCase()}` : thePornDBUuidOf(of.id)}`;
/** Why a StashDB Studio's twin on ThePornDB is walked. */
const twinReason = (stashId: string) => `stashdb:${stashId.toLowerCase()}`;

/** Strict: a walk that could not be read is not one never wanted, which would begin again at its first page. */
const walks = kvRecords<Walk | null>((v) => v?.v === 1 && isKeyed(v.of) && Array.isArray(v.for), () => null);
const readWalk = (host: Host, key: string): Promise<Walk | null> => walks.read(host.kv, key);

/** The walks of this kind wanted for `reason`: one storage list, and a read a walk. */
export async function walksWantedFor(host: Host, kind: HistoryOf["kind"], reason: string): Promise<HistoryOf[]> {
  const out: HistoryOf[] = [];
  for (const key of await host.kv.list(`${HISTORY_PREFIX}${kind}/`)) {
    const walk = await readWalk(host, key);
    if (walk?.for.includes(reason)) out.push(walk.of);
  }
  return out;
}

/**
 * Every ThePornDB Studio and Performer whose history is wanted (a Favourite, a Favourite StashDB
 * Studio's twin), by `tpdb-` id lower-cased: Touched reads them (`scope/touched.ts`, with
 * `ofWalkedHistory`). Storage that cannot be read throws, so nothing is removed for want of it.
 */
export async function thePornDBHistoryWalks(host: Host): Promise<{ studios: Set<string>; performers: Set<string> }> {
  const out = { studios: new Set<string>(), performers: new Set<string>() };
  for (const key of await host.kv.list(HISTORY_PREFIX)) {
    const walk = await readWalk(host, key);
    if (!walk || walk.for.length === 0 || ofStashDB(walk.of)) continue;
    (walk.of.kind === "studio" ? out.studios : out.performers).add(walk.of.id.toLowerCase());
  }
  return out;
}

/**
 * Wants this ThePornDB Studio's or Performer's whole history walked, or a StashDB Studio's ThePornDB
 * gaps, for `reason`. Nothing while no ThePornDB token is saved, so an install of StashDB alone
 * writes no key of ThePornDB's: a Favourite made before the token is wanted by the sync's upkeep
 * once it is saved (`favourites.ts`).
 */
export async function wantHistory(host: Host, of: HistoryOf, reason: string, now = Date.now()): Promise<void> {
  if (!of.id.toLowerCase().startsWith(THEPORNDB_PREFIX) && !ofStashDB(of)) return;
  if (!(await readThePornDBKey(host))) return;
  const key = keyOf(of);
  let wantedBefore = false;
  await walks.change(host.kv, key, (known) => {
    wantedBefore = known?.for.includes(reason) ?? false;
    if (known) return wantedBefore ? null : { ...known, for: [...known.for, reason] };
    return { v: 1, of: { kind: of.kind, id: of.id.toLowerCase() }, for: [reason], since: now, page: 1, kept: 0 };
  });
  if (wantedBefore) return;
  // A StashDB Studio's walk notes it when its twin on ThePornDB is wanted.
  if (of.kind === "studio" && !ofStashDB(of)) await noteSetup(host, "studioImported", now);
}

/** No longer wants it walked for `reason`; with no reason left, the walk stops and is forgotten (its Scenes stay). */
export async function unwantHistory(host: Host, of: HistoryOf, reason: string): Promise<void> {
  const key = keyOf(of);
  const known = await readWalk(host, key);
  if (!known?.for.includes(reason)) return;
  const rest = known.for.filter((r) => r !== reason);
  if (rest.length === 0) {
    await host.kv.delete(key);
    await noLongerLeftOut(host.kv, "history", (id) => id === restId(key) || id.startsWith(`${key}/`));
    if (known.twin) await unwantHistory(host, { kind: "studio", id: known.twin }, twinReason(known.of.id));
  } else await host.kv.put(key, JSON.stringify({ ...known, for: rest }));
}

/** A walk's id while it rests (`left-out.ts`); its pages' begin with its key and a slash. */
const restId = (key: string) => `walk:${key}`;

/** This walk under What to import and the lists kept as they are now: from its newest page again when it may keep a Scene it left out. */
async function withChoicesNow(host: Host, key: string, walk: Walk, kept: readonly ThePornDBList[], now: NonNullable<Walk["with"]>): Promise<Walk> {
  const walked = walkedOf(walk).filter((l) => kept.includes(l));
  const before = walk.with;
  if (before && before.filters === now.filters && before.creatorSites === now.creatorSites && walked.length === walkedOf(walk).length) return walk;
  const again = before !== undefined && (mayKeepMore(filtersOfKey(before.filters), filtersOfKey(now.filters)) || (before.creatorSites === "off" && now.creatorSites !== "off"));
  let next = walk;
  await walks.change(host.kv, key, (w) => {
    if (!w) return null;
    return (next = again ? { v: 1, of: w.of, for: w.for, since: w.since, page: 1, kept: 0, with: now } : { ...w, walked, with: now });
  });
  return next;
}

/**
 * The walks with a list kept still to walk, the longest wanted first; a StashDB Studio's (one
 * step, finding its twin) only with StashDB's key, until that step is done.
 */
async function openWalks(host: Host, kept: readonly ThePornDBList[], stashdbToo: boolean): Promise<{ key: string; walk: Walk }[]> {
  const keys = await host.kv.list(HISTORY_PREFIX);
  const out: { key: string; walk: Walk }[] = [];
  const choices = keys.length === 0 ? null : { filters: filterKey({ ...(await readFilters(host)), recentDays: undefined }), creatorSites: await readCreatorSites(host) };
  for (const key of keys) {
    let walk = await readWalk(host, key);
    if (!walk || walk.for.length === 0) continue;
    if (!ofStashDB(walk.of)) walk = await withChoicesNow(host, key, walk, kept, choices!);
    if (ofStashDB(walk.of) ? stashdbToo && walk.doneAt === undefined : listUnderWay(walk, kept) !== null) out.push({ key, walk });
  }
  return out.sort((a, b) => a.walk.since - b.walk.since);
}

/**
 * The Studios and Performers whose history is wanted and has been read from its newest page on:
 * the sync (`sync.ts`) reads each one's newest page every hour, so their new Scenes come in.
 */
export async function wantedHistories(host: Host): Promise<HistoryOf[]> {
  const keys = await host.kv.list(HISTORY_PREFIX);
  const out: HistoryOf[] = [];
  for (const key of keys) {
    const walk = await readWalk(host, key);
    if (walk && !ofStashDB(walk.of) && walk.for.length > 0 && (walk.doneAt !== undefined || walk.page > 1 || walk.upTo !== undefined || walkedOf(walk).length > 0)) out.push(walk.of);
  }
  return out;
}

async function nameOf(host: Host, of: HistoryOf): Promise<string> {
  const name = (await thePornDBNames(host, of.kind, [of.id])).get(of.id);
  const kind = of.kind === "studio" ? "Studio" : "Performer";
  return name ? `${name}'s` : `a ${kind}'s`;
}

/** A Favourite StashDB Studio's one step: the same Studio found on ThePornDB, and its walk wanted. */
async function twinStep(host: Host, token: string, stashKey: string, head: { key: string; walk: Walk }, left: number, now: number): Promise<TaskStep> {
  let name = "a StashDB Studio";
  let twin: string | null;
  try {
    const studio = await stashdbFor(host, stashKey).studio(head.walk.of.id);
    if (studio) name = studio.name;
    twin = studio ? await thePornDBStudioOf(thePornDBFor(host, token), studio) : null;
  } catch (caught) {
    const later = refused(caught, `Finding ${name} on ThePornDB`) ?? (await leaveOut(host, "history", { id: restId(head.key), what: `finding ${name}` }, caught, now, () => answersList(thePornDBFor(host, token), "/sites")));
    if (later === null) throw caught;
    return later === "out" ? { done: false, progress: `ThePornDB fails on finding ${name}: tried again in a day.`, continueInMs: await untilNextTurn(host.kv) } : later;
  }
  await noLongerLeftOut(host.kv, "history", restId(head.key));
  const still = await readWalk(host, head.key);
  if (still) {
    await host.kv.put(head.key, JSON.stringify({ ...still, twin, doneAt: now } satisfies Walk));
    if (twin) await wantHistory(host, { kind: "studio", id: twin }, twinReason(head.walk.of.id), now);
  }
  // Its list may fetch the twin's Scenes too (`stashdb-lists.ts`).
  if (twin) await noteStudioTwin(host.kv, head.walk.of.id, twin);
  const said = twin ? `Found ${name} on ThePornDB; its Scenes StashDB lacks are walked next` : `${name} is not on ThePornDB`;
  // The twin's own walk, if any, is one more to go.
  const more = left - 1 + (still && twin ? 1 : 0);
  return more <= 0 ? { done: true, progress: `${said}.` } : { done: false, progress: `${said}.`, continueInMs: await untilNextTurn(host.kv) };
}

/** A page of a walk left out: the walk, the list, the days it is of and the pages of those still to read. */
interface PageAgain {
  key: string;
  list: ThePornDBList;
  upTo?: Walk["upTo"];
  page: number;
  to: number;
}

/** One page of a Studio's or shared Performer's Scenes on this list, the newest release first. */
async function historyPage(lists: ThePornDBLists, of: HistoryOf, list: ThePornDBList, page: number, upTo?: Walk["upTo"]) {
  const n = await lists.numberOf(of.kind === "studio" ? "sites" : "performers", of.id);
  if (n === null) return { count: 0, scenes: [] };
  const filter = of.kind === "studio" ? TPDB_QUERY.site(n) : TPDB_QUERY.performer(n);
  return lists.scenes({ ...filter, ...TPDB_QUERY.newestReleased, ...(upTo ? TPDB_QUERY.releasedUpTo(upTo.date, upTo.operation) : {}) }, page, PER_PAGE, list);
}

/** A page left out a day ago or more, asked for again: the first pages released up to the last day read before it. */
async function retryPage(host: Host, token: string, entry: LeftOut, now: number): Promise<TaskStep> {
  const at = entry.again as unknown as PageAgain;
  const walk = await readWalk(host, at.key);
  const doing = `Asking ThePornDB again for ${entry.what}`;
  const said = async (): Promise<TaskStep> => ({ done: false, progress: `${doing}.`, continueInMs: await untilNextTurn(host.kv) });
  if (!walk) {
    await noLongerLeftOut(host.kv, "history", entry.id);
    return said();
  }
  const tpdb = thePornDBFor(host, token);
  let got;
  try {
    got = await historyPage(thePornDBListsFor(host, tpdb), walk.of, at.list, at.page, at.upTo);
  } catch (caught) {
    const later = refused(caught, doing) ?? (await leaveOut(host, "history", entry, caught, now, () => answersList(tpdb, `/${at.list}`)));
    if (later === null) throw caught;
    return later === "out" ? said() : later;
  }
  try {
    await keepThePornDBScenes(host, got.scenes, now);
  } catch (caught) {
    const later = refused(caught, doing);
    if (later) return later;
    throw caught;
  }
  if (at.page < at.to && got.scenes.length === PER_PAGE) await tryFurther(host.kv, "history", entry.id, { ...at, page: at.page + 1 });
  else await noLongerLeftOut(host.kv, "history", entry.id);
  return said();
}

/** The pages left out to ask for again, and the walks open but those resting. */
async function toWalk(host: Host, kept: readonly ThePornDBList[], stashdbToo: boolean, now: number): Promise<{ again: LeftOut | undefined; walks: { key: string; walk: Walk }[] }> {
  const open = await openWalks(host, kept, stashdbToo);
  const left = await leftOut(host.kv, "history");
  const rest = resting(left, now);
  return { again: dueAgain(left, now).find((e) => e.again), walks: open.filter((w) => !rest.has(restId(w.key))) };
}

/** One step: the longest-wanted walk's next page, its Scenes kept. */
export async function historyStep(host: Host, now: number): Promise<TaskStep> {
  const token = await readThePornDBKey(host);
  const stashKey = await readApiKey(host);
  const kept = await listsKept(host);
  const { again, walks } = await toWalk(host, kept, stashKey !== null, now);
  const head = walks[0];
  if (!token || (!head && !again)) return { done: true, progress: "No ThePornDB history to walk." };
  if (await stashDbKeyRemoved(host)) return { done: true, progress: `Walking histories on ThePornDB waits: ${KEY_REMOVED_TEXT}.` };
  if (again) return retryPage(host, token, again, now);
  if (!head) return { done: true, progress: "No ThePornDB history to walk." };
  if (ofStashDB(head.walk.of)) return twinStep(host, token, stashKey!, head, walks.length, now);
  const list = listUnderWay(head.walk, kept)!;
  // A list not under way yet starts its own pass from its newest page.
  const walk: Walk = list === (head.walk.list ?? "scenes") ? head.walk : { ...head.walk, list, page: 1 };
  if (walk !== head.walk) {
    delete walk.upTo;
    delete walk.oldest;
  }
  const tpdb = thePornDBFor(host, token);
  const whose = await nameOf(host, walk.of);
  let page;
  try {
    page = await historyPage(thePornDBListsFor(host, tpdb), walk.of, list, walk.page, walk.upTo);
  } catch (caught) {
    const later = refused(caught, `Walking ${whose} history on ThePornDB`);
    if (later) return later;
    const upTo = walk.oldest ? { date: walk.oldest, operation: "<=" as const } : walk.upTo;
    const again: PageAgain = { key: head.key, list, ...(upTo ? { upTo } : {}), page: 1, to: 2 };
    const out = await leaveOutPage(
      host,
      "history",
      {
        page: { id: `${head.key}/${list}/${walk.upTo ? `${walk.upTo.operation}${walk.upTo.date}/` : ""}${walk.page}`, what: `page ${walk.page} of ${whose} history`, again: { ...again } },
        whole: { id: restId(head.key), what: `${whose} history` },
      },
      caught,
      now,
      async () => (await historyPage(thePornDBListsFor(host, besides(tpdb)), walk.of, list, walk.page + 1, walk.upTo)) !== null,
      () => answersList(tpdb, `/${list}`),
    );
    if (out === null) throw caught;
    if (out === "whole") return { done: false, progress: `ThePornDB fails on ${whose} history: tried again in a day.`, continueInMs: await untilNextTurn(host.kv) };
    if (out !== "page") return out;
    page = null;
  }
  if (page) await noLongerLeftOut(host.kv, "history", restId(head.key));
  let written;
  try {
    written = page ? (await keepThePornDBScenes(host, page.scenes, now)).written.length : 0;
  } catch (caught) {
    // StashDB could not say which of them it holds: nothing kept, asked again later.
    const later = refused(caught, `Walking ${whose} history on ThePornDB`);
    if (later) return later;
    throw caught;
  }
  // Unwanted while the page was asked for: not written back, so it stays forgotten.
  const still = await readWalk(host, head.key);
  if (!still) return { done: walks.length <= 1, progress: `Stopped walking ${whose} history on ThePornDB.`, continueInMs: await untilNextTurn(host.kv) };

  const days = (page?.scenes ?? []).map((s) => s.release_date).filter((d): d is string => typeof d === "string");
  const oldest = [walk.oldest, ...days].filter((d): d is string => d !== undefined).sort()[0];
  // This pass's own bound and oldest day (`still` may hold a finished walk's, reopened for a list switched on).
  const next: Walk = { ...still, list, walked: walkedOf(still), kept: still.kept + written, page: walk.page + 1 };
  delete next.doneAt;
  delete next.upTo;
  delete next.oldest;
  if (walk.upTo) next.upTo = walk.upTo;
  if (oldest) next.oldest = oldest;
  // A page left out says nothing of the list's end, but for the last ThePornDB lists.
  const listed = page?.count ?? RESULT_CAP;
  const passEnded = (page !== null && page.scenes.length < PER_PAGE) || walk.page * PER_PAGE >= listed;
  if (passEnded) {
    if (listed >= RESULT_CAP && oldest) {
      // ThePornDB cut the list at 10,000: the next pass starts from the oldest day reached.
      const stuck = walk.upTo?.date === oldest;
      next.upTo = { date: oldest, operation: stuck ? "<" : "<=" };
      next.page = 1;
      delete next.oldest;
    } else {
      // This list is walked: the next one kept, from its newest page, or done.
      next.walked = [...next.walked!, list];
      next.page = 1;
      delete next.upTo;
      delete next.oldest;
      const after = listUnderWay(next, kept);
      if (after === null) next.doneAt = now;
      else next.list = after;
    }
  }
  await host.kv.put(head.key, JSON.stringify(next));
  const left = walks.length - (next.doneAt === undefined ? 0 : 1);
  const said = `Kept ${count(next.kept, "Scene")} of ${whose} history from ThePornDB`;
  if (left === 0) return { done: true, progress: `${said}; done.` };
  return { done: false, progress: `${said}; ${n(left)} ${left === 1 ? "history" : "histories"} to walk.`, continueInMs: await untilNextTurn(host.kv) };
}

async function historyWanted(host: Host, now: number): Promise<boolean> {
  if (!(await readThePornDBKey(host)) || (await stashDbKeyRemoved(host))) return false;
  const { again, walks } = await toWalk(host, await listsKept(host), (await readApiKey(host)) !== null, now);
  return again !== undefined || walks.length > 0;
}

/** The walks as a task of Background work: a long queue (level 3). */
export const thePornDBHistoryTask: Task = {
  id: "theporndb-history",
  name: "Whole histories from ThePornDB",
  does: "Brings in every Scene of each Favourite Studio and Performer",
  sources: ["theporndb"],
  periodMs: QUEUE_PERIOD_MS,
  wanted: async (host, now) => ((await historyWanted(host, now)) ? QUEUE : null),
  step: (host, now) => historyStep(host, now).catch(stopped("Walking histories on ThePornDB")),
  runNow: historyWanted,
};
