// A Favourite StashDB Studio's or Performer's whole StashDB history walked into the Catalogue
// (ADR-0009; docs/stashdb-scopes/spec.md, "Favourites' histories on StashDB"). On every Scope but
// the whole, the Scope holds only recent Scenes (or those from a year on): a Favourite is made
// complete by walking every Scene StashDB lists for it, whatever its date.
//
// - **Who wants a walk:** as `theporndb/history.ts`: each walk keeps the reasons it is wanted for
//   (`"favourite"`), `wantStashDbHistory` adds one, `unwantStashDbHistory` takes one away, and a
//   walk no reason wants is forgotten at once (its next page is not asked, and a page asked
//   meanwhile is not written back). The Scenes it kept stay; they are ordinary once the Favourite
//   goes (the removal task, #67, decides). A finished walk is kept as finished while wanted, so
//   favouring it again does not walk it again.
// - **The Favourites' upkeep** is the task's own: each step first wants the walk of every Favourite
//   StashDB Studio and Performer (`allFavourites`: a paired ThePornDB Performer reads as StashDB's)
//   and unwants those no Viewer favours any more, so a Favourite made on the whole of StashDB, or
//   before the key was saved, is walked once the Scope is not whole. A star or unstar does the same
//   at once (`stashDbFavouriteChanged`, from StashFlow's mutation; on the whole of StashDB it writes
//   nothing).
// - **The walk:** `stashdbSource`'s `studioScenes` (its child Studios too) or `performerScenes`,
//   oldest created first (an order an edit does not change), pages of 100, no pace: StashDB has no
//   measured limit. One walk at a time, the one wanted longest first, as a task of Background work
//   (level 3, a long queue). One key per walk (`stashdb/history/<studio|performer>/<uuid>`).
// - **The keep** is the Catalogue's write of a StashDB Scene (`catalogue/job.ts`, `apply`): What to
//   import's filters apply (`keepScene`) but not the Scope's date (the year or the Recent days); a
//   Scene with a Local file is written with its mark whatever the filters; its Available state goes
//   with it; a Scene dated after today waits unless the Owner lists those.
// - **On the whole of StashDB** nothing is walked: the Catalogue holds every Scene already. No walk
//   steps while the Scope is unchosen, the key is missing or StashDB's card is off.
// - **Touched** (#66, #67): `stashDbHistoryWalks` and `ofWalkedHistory` say whether a Scene is a
//   Favourite's walked history.

import { isItemRejection, isTimeout } from "../catalogue/job.ts";
import { keepScene, readFilters, type CatalogueFilters } from "../catalogue/filters.ts";
import { stashdbOn } from "../catalogue/integration.ts";
import { sceneToItem } from "../catalogue/item.ts";
import { KIND } from "../catalogue/kind.ts";
import { noteScenePerformers } from "../catalogue/performer-presence.ts";
import { isStashDbId } from "../catalogue/scene-id.ts";
import { scopeIn, stashDbScopeUnchosen } from "../catalogue/scope.ts";
import { isUpcoming, readShowUpcoming, todayOf } from "../catalogue/upcoming.ts";
import type { Host, KindItemInput } from "../host.ts";
import { withLocalFile } from "../local/file-marks.ts";
import { LocalFileStore } from "../local/store.ts";
import { n } from "../numbers.ts";
import { ReleaseStore } from "../playback/store.ts";
import { allFavourites } from "../stash/viewer-state.ts";
import { QUEUE } from "../work/chooser.ts";
import { QUEUE_PERIOD_MS, stopped, type Task, type TaskStep } from "../work/task.ts";
import { StashDBError, type StashScene } from "./client.ts";
import { readApiKey, stashdbFor } from "./key.ts";
import { stashdbSource } from "./source.ts";

export const STASHDB_HISTORY_PREFIX = "stashdb/history/";
/** A walk's reason while a Viewer favours it. */
export const FAVOURITE = "favourite";
/** Scenes a page: one StashDB request. */
export const HISTORY_PER_PAGE = 100;
/** StashDB unreachable: asked again after this long. */
const RETRY_MS = 5 * 60_000;

/** A StashDB Studio (its child Studios with it) or Performer, by its id. */
export interface StashDbHistoryOf {
  kind: "studio" | "performer";
  id: string;
}

interface Walk {
  v: 1;
  of: StashDbHistoryOf;
  /** Why it is walked; none left, it is forgotten. */
  for: string[];
  /** When it was first wanted: the longest wanted is walked first. */
  since: number;
  /** The page to ask next. */
  page: number;
  kept: number;
  /** When its last page was read. */
  doneAt?: number;
}

const keyOf = (of: StashDbHistoryOf) => `${STASHDB_HISTORY_PREFIX}${of.kind}/${of.id.toLowerCase()}`;

async function readWalk(host: Host, key: string): Promise<Walk | null> {
  try {
    const raw = await host.kv.get(key);
    const parsed = raw ? (JSON.parse(raw) as Walk) : null;
    return parsed?.v === 1 && parsed.of && Array.isArray(parsed.for) ? parsed : null;
  } catch {
    return null;
  }
}

async function allWalks(host: Host): Promise<{ key: string; walk: Walk }[]> {
  let keys: string[];
  try {
    keys = await host.kv.list(STASHDB_HISTORY_PREFIX);
  } catch {
    return [];
  }
  const out: { key: string; walk: Walk }[] = [];
  for (const key of keys) {
    const walk = await readWalk(host, key);
    if (walk && walk.for.length > 0) out.push({ key, walk });
  }
  return out;
}

/** Wants this StashDB Studio's or Performer's whole history walked for `reason`. */
export async function wantStashDbHistory(host: Host, of: StashDbHistoryOf, reason: string, now = Date.now()): Promise<void> {
  if (!isStashDbId(of.id)) return;
  const key = keyOf(of);
  const known = await readWalk(host, key);
  if (known?.for.includes(reason)) return;
  const walk: Walk = known ? { ...known, for: [...known.for, reason] } : { v: 1, of: { kind: of.kind, id: of.id.toLowerCase() }, for: [reason], since: now, page: 1, kept: 0 };
  await host.kv.put(key, JSON.stringify(walk));
}

/** No longer wants it walked for `reason`; with no reason left, the walk stops and is forgotten (its Scenes stay). */
export async function unwantStashDbHistory(host: Host, of: StashDbHistoryOf, reason: string): Promise<void> {
  const key = keyOf(of);
  const known = await readWalk(host, key);
  if (!known?.for.includes(reason)) return;
  const rest = known.for.filter((r) => r !== reason);
  if (rest.length === 0) await host.kv.delete(key);
  else await host.kv.put(key, JSON.stringify({ ...known, for: rest }));
}

/** Whether any Viewer favours this StashDB Studio or Performer. */
const favouredIn = (favourites: Set<string>, id: string) => [...favourites].some((f) => f.toLowerCase() === id.toLowerCase());

/**
 * After a star or unstar of a StashDB Studio or Performer: its walk wanted while any Viewer favours
 * it. Wanted only while walks may step (`walksMayStep`), so an install on the whole of StashDB writes
 * none of these keys: the task's upkeep wants it once the Scope is not whole.
 */
export async function stashDbFavouriteChanged(host: Host, kind: StashDbHistoryOf["kind"], id: string, now = Date.now()): Promise<void> {
  if (!isStashDbId(id)) return;
  if (!(await walksMayStep(host))) return unwantStashDbHistory(host, { kind, id }, FAVOURITE);
  if (favouredIn((await allFavourites(host.kv))[kind], id)) await wantStashDbHistory(host, { kind, id }, FAVOURITE, now);
  else await unwantStashDbHistory(host, { kind, id }, FAVOURITE);
}

/** Every Favourite StashDB Studio and Performer walked, and the walks of Favourites gone stopped. */
async function upkeepFavourites(host: Host, now: number): Promise<void> {
  const favourites = await allFavourites(host.kv);
  for (const kind of ["studio", "performer"] as const) for (const id of favourites[kind]) if (isStashDbId(id)) await wantStashDbHistory(host, { kind, id }, FAVOURITE, now);
  for (const { walk } of await allWalks(host)) if (walk.for.includes(FAVOURITE) && !favouredIn(favourites[walk.of.kind], walk.of.id)) await unwantStashDbHistory(host, walk.of, FAVOURITE);
}

/** Whether a Favourite is not walked yet, or a walk's Favourite is gone. */
async function upkeepDue(host: Host): Promise<boolean> {
  const favourites = await allFavourites(host.kv);
  const walks = await allWalks(host);
  const wanted = new Set(walks.filter((w) => w.walk.for.includes(FAVOURITE)).map((w) => `${w.walk.of.kind}/${w.walk.of.id}`));
  for (const kind of ["studio", "performer"] as const) for (const id of favourites[kind]) if (isStashDbId(id) && !wanted.has(`${kind}/${id.toLowerCase()}`)) return true;
  return walks.some((w) => w.walk.for.includes(FAVOURITE) && !favouredIn(favourites[w.walk.of.kind], w.walk.of.id));
}

/**
 * The walks wanted now, a Studio's and a Performer's ids apart, for Touched (#66, #67): their
 * Scenes are a Favourite's while the walk is wanted.
 */
export async function stashDbHistoryWalks(host: Host): Promise<{ studios: Set<string>; performers: Set<string> }> {
  const out = { studios: new Set<string>(), performers: new Set<string>() };
  for (const { walk } of await allWalks(host)) (walk.of.kind === "studio" ? out.studios : out.performers).add(walk.of.id.toLowerCase());
  return out;
}

/** Whether a Scene is of a walk wanted (`stashDbHistoryWalks`): its Studio, the Studio's parent, or one of its Performers. */
export function ofWalkedHistory(scene: Pick<StashScene, "studio" | "performers">, walks: { studios: Set<string>; performers: Set<string> }): boolean {
  const studios = [scene.studio?.id, scene.studio?.parent?.id].filter((id): id is string => !!id);
  if (studios.some((id) => walks.studios.has(id.toLowerCase()))) return true;
  return scene.performers.some(({ performer }) => walks.performers.has(performer.id.toLowerCase()));
}

/** Whether walks may step: a StashDB key, its card on, and a Scope chosen that is not the whole. */
async function walksMayStep(host: Host): Promise<boolean> {
  if ((await readApiKey(host)) === null || !(await stashdbOn(host)) || (await stashDbScopeUnchosen(host))) return false;
  let settings: Record<string, unknown>;
  try {
    settings = ((await host.settings?.get()) ?? {}) as Record<string, unknown>;
  } catch {
    return false;
  }
  const scope = scopeIn(settings);
  return scope !== null && scope.kind !== "whole";
}

const openWalks = async (host: Host) => (await allWalks(host)).filter((w) => w.walk.doneAt === undefined).sort((a, b) => a.walk.since - b.walk.since);

/** What to import without the Scope's date: a Favourite's history is kept whatever its year. */
const withoutScopeDate = (f: CatalogueFilters): CatalogueFilters => {
  const out = { ...f };
  delete out.fromYear;
  delete out.recentDays;
  return out;
};

/** Writes a page of a Favourite's history as the Catalogue writes a StashDB Scene; answers how many were written. */
async function keepHistoryScenes(host: Host, scenes: StashScene[], nowMs: number): Promise<number> {
  const kinds = host.kinds;
  if (!kinds) throw new Error("kinds service missing: the manifest must declare the scene kind");
  const filters = withoutScopeDate(await readFilters(host));
  const showUpcoming = await readShowUpcoming(host);
  const today = todayOf(nowMs);
  const files = new LocalFileStore(host.kv);
  const ids = scenes.map((s) => s.id);
  const local = await files.scenesWithFiles(ids);
  const held = new Set([...local, ...(await files.scenesWithMissing(ids))]);
  const wanted = scenes.filter((s) => !s.deleted && (held.has(s.id) || (keepScene(s, filters) && (showUpcoming || !isUpcoming(s, today)))));
  if (wanted.length === 0) return 0;
  const available = await new ReleaseStore(host).availability(wanted.map((s) => s.id));
  const items: KindItemInput[] = wanted.map((s) => (local.has(s.id) ? withLocalFile(sceneToItem(s, true, filters)) : sceneToItem(s, available.has(s.id), filters)));
  let written = items.length;
  try {
    await kinds.upsert(KIND, items);
  } catch (caught) {
    // One item Ether refuses (or cannot write in time) fails the whole write: one by one, the rest kept.
    if (!isItemRejection(caught) && !isTimeout(caught)) throw caught;
    written = 0;
    for (const item of items) {
      try {
        await kinds.upsert(KIND, [item]);
        written++;
      } catch (each) {
        if (!isItemRejection(each) && !isTimeout(each)) throw each;
      }
    }
  }
  await noteScenePerformers(host, items).catch(() => undefined);
  return written;
}

const count = (k: number, one: string) => `${n(k)} ${one}${k === 1 ? "" : "s"}`;

/** One step: the Favourites' upkeep, then the longest-wanted walk's next page, its Scenes kept. */
export async function stashDbHistoryStep(host: Host, now: number): Promise<TaskStep> {
  const key = await readApiKey(host);
  if (!key || !(await walksMayStep(host))) return { done: true, progress: "No StashDB history to walk." };
  await upkeepFavourites(host, now);
  const walks = await openWalks(host);
  const head = walks[0];
  if (!head) return { done: true, progress: "No StashDB history to walk." };
  const db = stashdbFor(host, key);
  const source = stashdbSource(db);
  const { of } = head.walk;
  let whose = `a ${of.kind === "studio" ? "Studio" : "Performer"}'s`;
  let page;
  try {
    if (head.walk.page === 1) {
      const named = of.kind === "studio" ? await db.studio(of.id) : await db.performer(of.id);
      if (named?.name) whose = `${named.name}'s`;
    }
    page = await (of.kind === "studio" ? source.studioScenes(of.id, head.walk.page, HISTORY_PER_PAGE) : source.performerScenes(of.id, head.walk.page, HISTORY_PER_PAGE));
  } catch (caught) {
    if (caught instanceof StashDBError && caught.failure === "unreachable") return { done: false, progress: `Walking ${whose} history on StashDB: StashDB did not answer; trying again later.`, continueInMs: RETRY_MS };
    throw caught;
  }
  // Unwanted while the page was asked for: nothing written, so it stays forgotten.
  if (!(await readWalk(host, head.key))) return { done: walks.length <= 1, progress: `Stopped walking ${whose} history on StashDB.` };
  const written = await keepHistoryScenes(host, page.scenes, now);
  const still = await readWalk(host, head.key);
  if (!still) return { done: walks.length <= 1, progress: `Stopped walking ${whose} history on StashDB.` };
  const next: Walk = { ...still, page: head.walk.page + 1, kept: still.kept + written };
  if (page.scenes.length < HISTORY_PER_PAGE || head.walk.page * HISTORY_PER_PAGE >= page.count) next.doneAt = now;
  await host.kv.put(head.key, JSON.stringify(next));
  const left = walks.length - (next.doneAt === undefined ? 0 : 1);
  const said = `Kept ${count(next.kept, "Scene")} of ${whose} history from StashDB`;
  if (left === 0) return { done: true, progress: `${said}; done.` };
  return { done: false, progress: `${said}; ${n(left)} ${left === 1 ? "history" : "histories"} to walk.`, continueInMs: 0 };
}

async function historyWanted(host: Host): Promise<boolean> {
  if (!(await walksMayStep(host))) return false;
  return (await upkeepDue(host)) || (await openWalks(host)).length > 0;
}

/** The walks as a task of Background work: a long queue (level 3). */
export const stashDbHistoryTask: Task = {
  id: "stashdb-history",
  name: "Whole histories from StashDB",
  sources: ["stashdb"],
  periodMs: QUEUE_PERIOD_MS,
  wanted: async (host) => ((await historyWanted(host)) ? QUEUE : null),
  step: (host, now) => stashDbHistoryStep(host, now).catch(stopped("Walking histories on StashDB")),
  runNow: historyWanted,
};
