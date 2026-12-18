// A ThePornDB Studio's or Performer's whole history walked into the Catalogue (ADR-0008, "Import"):
// every Scene ThePornDB lists for them, newest first, a request a step at ThePornDB's pace, each page
// kept as it comes (`keepThePornDBScenes`). New days come later through `/changes` (#11).
//
// - **Who wants a walk:** each walk keeps the reasons it is wanted for (`"favourite"`, and an
//   automatic Studio's, #9). `wantHistory` adds one, `unwantHistory` takes one away, and a walk no
//   reason wants is forgotten at once: its next step finds nothing and asks ThePornDB nothing. The
//   Scenes it kept stay. A finished walk is kept as finished while any reason wants it, so wanting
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
// - **One walk at a time,** the one wanted longest first, as a task of Background work (level 3, a
//   long queue). One key per walk (`theporndb/history/<studio|performer>/<uuid>`).
// - **Only while ThePornDB is the install's one Catalogue source:** with a StashDB key too,
//   ThePornDB fills only what StashDB lacks (#14). A walk wanted meanwhile waits.

import { THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import { n } from "../numbers.ts";
import { noteSetup } from "../status/setup.ts";
import { QUEUE } from "../work/chooser.ts";
import { QUEUE_PERIOD_MS, stopped, type Task, type TaskStep } from "../work/task.ts";
import { PER_PAGE, REQUEST_GAP_MS, RESULT_CAP, ThePornDBError } from "./client.ts";
import { THEPORNDB_KEY_PLACE, thePornDBFor } from "./key.ts";
import { keepThePornDBScenes, thePornDBNames } from "./keep.ts";
import { thePornDBOnlyKey } from "./on-demand.ts";
import { listsKept, type ThePornDBList } from "./jav-movies.ts";
import { kvIds, thePornDBLists, TPDB_QUERY } from "./source.ts";

export const HISTORY_PREFIX = "theporndb/history/";

/** A ThePornDB Studio (a site, its child sites with it) or a shared Performer, by its `tpdb-` id. */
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

const keyOf = (of: HistoryOf) => `${HISTORY_PREFIX}${of.kind}/${of.id.slice(THEPORNDB_PREFIX.length).toLowerCase()}`;

async function readWalk(host: Host, key: string): Promise<Walk | null> {
  try {
    const raw = await host.kv.get(key);
    const parsed = raw ? (JSON.parse(raw) as Walk) : null;
    return parsed?.v === 1 && parsed.of && Array.isArray(parsed.for) ? parsed : null;
  } catch {
    return null;
  }
}

/** Wants this ThePornDB Studio's or Performer's whole history walked, for `reason`. */
export async function wantHistory(host: Host, of: HistoryOf, reason: string, now = Date.now()): Promise<void> {
  if (!of.id.toLowerCase().startsWith(THEPORNDB_PREFIX)) return;
  const key = keyOf(of);
  const known = await readWalk(host, key);
  if (known?.for.includes(reason)) return;
  const walk: Walk = known ? { ...known, for: [...known.for, reason] } : { v: 1, of: { kind: of.kind, id: of.id.toLowerCase() }, for: [reason], since: now, page: 1, kept: 0 };
  await host.kv.put(key, JSON.stringify(walk));
  if (of.kind === "studio") await noteSetup(host, "studioImported", now);
}

/** No longer wants it walked for `reason`; with no reason left, the walk stops and is forgotten (its Scenes stay). */
export async function unwantHistory(host: Host, of: HistoryOf, reason: string): Promise<void> {
  const key = keyOf(of);
  const known = await readWalk(host, key);
  if (!known?.for.includes(reason)) return;
  const rest = known.for.filter((r) => r !== reason);
  if (rest.length === 0) await host.kv.delete(key);
  else await host.kv.put(key, JSON.stringify({ ...known, for: rest }));
}

/** The walks with a list kept still to walk, the longest wanted first. */
async function openWalks(host: Host, kept: readonly ThePornDBList[]): Promise<{ key: string; walk: Walk }[]> {
  let keys: string[];
  try {
    keys = await host.kv.list(HISTORY_PREFIX);
  } catch {
    return [];
  }
  const out: { key: string; walk: Walk }[] = [];
  for (const key of keys) {
    const walk = await readWalk(host, key);
    if (walk && walk.for.length > 0 && listUnderWay(walk, kept) !== null) out.push({ key, walk });
  }
  return out.sort((a, b) => a.walk.since - b.walk.since);
}

/**
 * The Studios and Performers whose history is wanted and has been read from its newest page on:
 * the sync (`sync.ts`) reads each one's newest page every hour, so their new Scenes come in.
 */
export async function wantedHistories(host: Host): Promise<HistoryOf[]> {
  let keys: string[];
  try {
    keys = await host.kv.list(HISTORY_PREFIX);
  } catch {
    return [];
  }
  const out: HistoryOf[] = [];
  for (const key of keys) {
    const walk = await readWalk(host, key);
    if (walk && walk.for.length > 0 && (walk.doneAt !== undefined || walk.page > 1 || walk.upTo !== undefined || walkedOf(walk).length > 0)) out.push(walk.of);
  }
  return out;
}

const count = (k: number, one: string) => `${n(k)} ${one}${k === 1 ? "" : "s"}`;

async function nameOf(host: Host, of: HistoryOf): Promise<string> {
  const name = (await thePornDBNames(host, of.kind, [of.id])).get(of.id);
  const kind = of.kind === "studio" ? "Studio" : "Performer";
  return name ? `${name}'s` : `a ${kind}'s`;
}

/** One step: the longest-wanted walk's next page, its Scenes kept. */
export async function historyStep(host: Host, now: number): Promise<TaskStep> {
  const token = await thePornDBOnlyKey(host);
  const kept = await listsKept(host);
  const walks = await openWalks(host, kept);
  const head = walks[0];
  if (!token || !head) return { done: true, progress: "No ThePornDB history to walk." };
  const list = listUnderWay(head.walk, kept)!;
  // A list not under way yet starts its own pass from its newest page.
  const walk: Walk = list === (head.walk.list ?? "scenes") ? head.walk : { ...head.walk, list, page: 1 };
  if (walk !== head.walk) {
    delete walk.upTo;
    delete walk.oldest;
  }
  const lists = thePornDBLists(thePornDBFor(host, token), kvIds(host.kv));
  const whose = await nameOf(host, walk.of);
  let page;
  try {
    const n = await lists.numberOf(walk.of.kind === "studio" ? "sites" : "performers", walk.of.id);
    const filter = n === null ? null : walk.of.kind === "studio" ? TPDB_QUERY.site(n) : TPDB_QUERY.performer(n);
    page = filter === null
      ? { count: 0, scenes: [] }
      : await lists.scenes({ ...filter, ...TPDB_QUERY.newestReleased, ...(walk.upTo ? TPDB_QUERY.releasedUpTo(walk.upTo.date, walk.upTo.operation) : {}) }, walk.page, PER_PAGE, list);
  } catch (caught) {
    if (caught instanceof ThePornDBError && (caught.failure === "paced" || caught.failure === "cooling_down")) {
      const waiting = caught.failure === "cooling_down" ? "ThePornDB refused too many requests; waiting before asking again" : "waiting for ThePornDB's pace";
      return { done: false, progress: `Walking ${whose} history on ThePornDB: ${waiting}.`, continueInMs: Math.max(REQUEST_GAP_MS, caught.retryInMs) };
    }
    if (caught instanceof ThePornDBError && caught.failure === "key_rejected") {
      return { done: true, failed: true, progress: `ThePornDB rejected the API token; check it on ${THEPORNDB_KEY_PLACE}.` };
    }
    throw caught;
  }
  const written = (await keepThePornDBScenes(host, page.scenes, now)).written.length;
  // Unwanted while the page was asked for: not written back, so it stays forgotten.
  const still = await readWalk(host, head.key);
  if (!still) return { done: walks.length <= 1, progress: `Stopped walking ${whose} history on ThePornDB.`, continueInMs: REQUEST_GAP_MS };

  const days = page.scenes.map((s) => s.release_date).filter((d): d is string => typeof d === "string");
  const oldest = [walk.oldest, ...days].filter((d): d is string => d !== undefined).sort()[0];
  // This pass's own bound and oldest day (`still` may hold a finished walk's, reopened for a list switched on).
  const next: Walk = { ...still, list, walked: walkedOf(still), kept: still.kept + written, page: walk.page + 1 };
  delete next.doneAt;
  delete next.upTo;
  delete next.oldest;
  if (walk.upTo) next.upTo = walk.upTo;
  if (oldest) next.oldest = oldest;
  const passEnded = page.scenes.length < PER_PAGE || walk.page * PER_PAGE >= page.count;
  if (passEnded) {
    if (page.count >= RESULT_CAP && oldest) {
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
  return { done: false, progress: `${said}; ${n(left)} ${left === 1 ? "history" : "histories"} to walk.`, continueInMs: REQUEST_GAP_MS };
}

async function historyWanted(host: Host): Promise<boolean> {
  if (!(await thePornDBOnlyKey(host))) return false;
  return (await openWalks(host, await listsKept(host))).length > 0;
}

/** The walks as a task of Background work: a long queue (level 3). */
export const thePornDBHistoryTask: Task = {
  id: "theporndb-history",
  name: "Whole histories from ThePornDB",
  periodMs: QUEUE_PERIOD_MS,
  wanted: async (host) => ((await historyWanted(host)) ? QUEUE : null),
  step: (host, now) => historyStep(host, now).catch(stopped("Walking histories on ThePornDB")),
  runNow: historyWanted,
};
