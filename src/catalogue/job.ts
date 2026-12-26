// The catalogue: the first import, then every sync, stepped as a task of Background work.
//
// **One StashDB request per call.** The catalogue is a task of Background work (`work-task.ts`,
// `work/job.ts`), whose job calls it again after `continueInMs`, so every call is short, progress
// moves, and other tasks step between pages. Once a day one call fetches StashDB's trending list instead
// (`trending.ts`). The next page cannot be fetched while this one is written: Ether's host calls
// are synchronous (plan §4.1).
//
// **State lives in plugin storage, not in the continuation token.** A job ends at the plugin's
// deadline, on a restart or on cancel; the task's next step picks up the same run
// from `catalogue/state`.
//
// **A run is a list of tasks.** An import is one task: walk every Scene. A sync walks Scenes
// changed since the last run, then each edit stream (`sync.ts`), and appends a re-fetch task for
// whatever merges and renames named, batched.
//
// **StashDB trouble never fails the job.** Ether disables a plugin after repeated failures,
// which would take the library down with it (plan §4.1). A rejected key stops the run and says
// so; an unreachable StashDB retries with growing pauses, then stops and leaves the run for the
// task's next try (`work-task.ts`: `FAILED_PAUSE_MS` on, `work/job.ts`).

import { deleteScenes, upsertScenes } from "./scene-writes.ts";
import { KEY_PLACE, OFF_TEXT, publishStatus, settleWhileOff, stashdbOn } from "./integration.ts";
import { isTimeout } from "../ether-error.ts";
import type { Host, KindItemInput, KindsService } from "../host.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { StashDBError, type SceneFilter, type SceneScope, type StashDB, type StashScene } from "../stashdb/client.ts";
import {
  batchRefetches,
  isoMs,
  startRefetch,
  startWalk,
  walkStep,
  type Changes,
  type Stream,
  type WalkCursor,
} from "../stashdb/sync.ts";
import { deletedScenesLeave } from "../local/deleted.ts";
import { LocalFileStore } from "../local/store.ts";
import { putMakingRoom } from "../making-room.ts";
import { ReleaseStore } from "../playback/store.ts";
import { preparesAhead, PREWARM_PER_SYNC, queueForPrewarm } from "../playback/prewarm-queue.ts";
import { filterKey, filtersOfKey, hasScope, keepScene, keepsAllOf, MIXED_FILTER_KEY, onlyScopeDateNarrowed, readFilters, scopeKeepsAllOf, withoutScopeDate, type CatalogueFilters } from "./filters.ts";
import { heldSceneIds } from "./held-item.ts";
import { ITEM_SHAPE, PERFORMER_IDS_SHAPE } from "./item.ts";
import { KIND, kindsOf } from "./kind.ts";
import { isItemRejection, sceneItem, scenesById } from "./write-scenes.ts";
import { maybeStored } from "./index-held.ts";
import { indexStashDbScenes } from "./index-writes.ts";
import { sceneIndex } from "../index/scene-index.ts";
import { indexFollowedFrom, indexWaitsForSync, noteIndexFollowed } from "./index-state.ts";
import { refreshTrending } from "./trending.ts";
import { noteKeyAnswer, noteSetup } from "../status/setup.ts";
import { dropOrphanTally, emptyTally, flushRecounted, flushTally, promoteTally, readMeta, recountCursor, recountDue, recountStep, startTally, tallyItems, type CountsMeta, type RecountResult } from "../stash/counts.ts";
import { addCall } from "./build-timing.ts";
import { n } from "../numbers.ts";
import { readShowUpcoming, splitUpcoming, todayOf, type UpcomingRule } from "./upcoming.ts";

import { asJobHost } from "../job-host.ts";
import { STATE_KEY } from "./state-key.ts";
import { readState, type CatalogueState, type Run, type Task } from "./state.ts";
import { readSettings, recentFrom, stashDbScopeUnchosen } from "./scope.ts";

export { STATE_KEY };

/** Pause between StashDB requests: one a second at most, to be a light client. */
export const REQUEST_GAP_MS = 1000;
/**
 * Items per `kinds.upsert`. Ether allows 1,000 (`MaxKindUpsertItems`), but each call holds
 * Ether's only write slot for its whole transaction, and on v0.3.16 any other write that waits
 * over 10 s fails, including the one a Viewer's token check makes about every 30 s, so the
 * request answers 401. Measured 2026-11-21 during the full import at ~470,000 items: with 100,
 * StashFlow had 0 of 57 requests refused (owner calls 3 of 57) at ~550–650 Scenes a minute; with
 * 1,000 and the needless removals, ~60% were refused at ~850 a minute.
 */
export const UPSERT_BATCH = 100;

/** Ether refuses a `kinds.delete` of more than 1,000 ids (`MaxKindUpsertItems`, v0.4.1); a page of
 * StashDB Scenes can hold up to 4,000, all of them left out by a tighter filter. */
const DELETE_BATCH = 1000;

async function deleteAll(host: Host, ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += DELETE_BATCH) await deleteScenes(host, ids.slice(i, i + DELETE_BATCH));
}

/**
 * How long one write may hold Ether's write slot. Every other write in Ether (a Viewer's token
 * check, a Play's prepare job, Ether's own housekeeping) fails after waiting 10 s for the slot.
 * Measured 2026-11-21 on v0.3.17 just after a restart: one 100-item write held it for 4 m 40 s
 * while SQLite read cold pages, and every other write failed meanwhile. So the batch shrinks when
 * a write runs long and grows back when writes are quick (`nextBatch`), between 1 and
 * `UPSERT_BATCH`, and the size is kept in the run for the next call.
 */
export const WRITE_TARGET_MS = 4000;

/** The next batch size after a write of `size` items took `ms`. */
export function nextBatch(size: number, ms: number): number {
  if (ms > WRITE_TARGET_MS * 1.5) return Math.max(1, Math.floor((size * WRITE_TARGET_MS) / ms));
  if (ms < WRITE_TARGET_MS / 2) return Math.min(UPSERT_BATCH, Math.max(size + 1, Math.ceil(size * 1.25)));
  return size;
}

/**
 * Retries for an unreachable StashDB, or one that answered badly (a page that is not JSON, seen
 * once in 273,000 Scenes on 2026-11-21), within one job, before leaving it to the schedule.
 */
export const MAX_RETRIES = 5;

const EDIT_STREAMS: Stream[] = [
  "scene-destroys",
  "performer-merges",
  "tag-merges",
  "studio-merges",
  "performer-renames",
  "tag-renames",
  "studio-renames",
];

/** What one call answers Ether with (`runActionJob`). */
export interface JobStep {
  progress: string;
  done?: boolean;
  continueInMs?: number;
}

async function writeState(host: Host, state: CatalogueState): Promise<void> {
  // Under 2 KB, but losing it would repeat the run: old Release records make room if needed.
  await putMakingRoom(host.kv, STATE_KEY, JSON.stringify(state));
}

/**
 * The first build waits for the owner's word (2026-11-24): saving the StashDB key (needed to try
 * it with Test, and to look StashDB's names up) must not start a build of 1.1 million Scenes before
 * What to import is chosen. The Status page's "Build the Catalogue" asks for it (`askForBuild`);
 * until then the catalogue's task is not wanted (`catalogueWanted`). A catalogue that exists, or
 * a run under way, syncs as before.
 */
export const BUILD_KEY = "catalogue/build";

export async function buildWanted(host: Host, state?: CatalogueState): Promise<boolean> {
  const s = state ?? (await readState(host));
  if (s.lastFinished !== null || s.run !== null) return true;
  try {
    return (await host.kv.get(BUILD_KEY)) === "yes";
  } catch {
    return false;
  }
}

/** A sync is started when the last finished this long ago (a little under the hour, so a want read just early still starts it). */
export const SYNC_DUE_MS = 55 * 60 * 1000;

/**
 * Whether the catalogue has a run due (`catalogueWanted`): a run to carry on, a first
 * build, a catalogue to rewrite (an older item shape, What to import changed), or the hour nearly
 * up since the last sync finished.
 */
export function syncDue(state: CatalogueState, filters: CatalogueFilters, now: number): boolean {
  if (state.run !== null || state.lastFinished === null) return true;
  if ((state.itemShape ?? 1) < ITEM_SHAPE || filtersChanged(state.filterKey, filters)) return true;
  const finished = Date.parse(state.lastFinished);
  return !Number.isFinite(finished) || now - finished >= SYNC_DUE_MS;
}

/** When the next sync falls due; null without the key or a Scope, before the first build is asked for, or before it finished. */
export async function syncDueAt(host: Host): Promise<number | null> {
  if ((await readApiKey(host)) === null || (await stashDbScopeUnchosen(host))) return null;
  const state = await readState(host);
  if (!(await buildWanted(host, state)) || state.lastFinished === null) return null;
  const finished = Date.parse(state.lastFinished);
  return Number.isFinite(finished) ? finished + SYNC_DUE_MS : null;
}

/** How long StashDB's syncs may fail before the Scene counts stop waiting for one: two missed. */
const COUNTS_WAIT_MS = 2 * 60 * 60_000 + SYNC_DUE_MS;

/**
 * Whether StashDB's sync has the Scene counts in hand: it recounts them between its runs
 * (`catalogueStep`). Not without its key, card, Scope or build, nor while its syncs keep failing;
 * the Scene counts task recounts them then (`stash/recount-task.ts`), and a build's own tally is dropped:
 * carried on, the build begins another.
 */
export async function stashDbCounts(host: Host, now: number): Promise<boolean> {
  if (!(await stashDbSyncs(host))) return false;
  const { lastError, lastFinished } = await readState(host);
  return lastError === null || now - Date.parse(lastError.since ?? lastFinished ?? lastError.at) <= COUNTS_WAIT_MS;
}

/** StashDB syncs here: its key saved, its card on, its build asked for and its Scope chosen. */
export async function stashDbSyncs(host: Host): Promise<boolean> {
  return (await readApiKey(host)) !== null && (await stashdbOn(host)) && (await buildWanted(host)) && !(await stashDbScopeUnchosen(host));
}

export async function askForBuild(host: Host): Promise<void> {
  await host.kv.put(BUILD_KEY, "yes");
}

/** A sync the Owner asked for (Sync now, Run now), `{at}`; cleared when a run finishes. */
export const SYNC_ASKED_KEY = "catalogue/sync-asked";

/** The Owner asked for a sync: one is owed, due or not. */
export async function askForSync(host: Host, now: number): Promise<void> {
  await host.kv.put(SYNC_ASKED_KEY, JSON.stringify({ at: now }));
}

/** A sync is due, the Owner asked for one, or StashDB's walk into the Scene index has finished and wants what changed meanwhile. */
const syncOwed = async (host: Host, state: CatalogueState, filters: CatalogueFilters, now: number): Promise<boolean> =>
  syncDue(state, filters, now) || (await host.kv.get(SYNC_ASKED_KEY)) !== null || (await indexWaitsForSync(host));

async function forgetAskedSync(host: Host): Promise<void> {
  try {
    await host.kv.delete(SYNC_ASKED_KEY);
  } catch {
    // Owed still: one more sync than asked for.
  }
}

/**
 * What the catalogue has to do now (background-work spec, "A task"): a sync ("sync": due, owed, or
 * a sync's run to carry on), the first build ("first": no build has finished yet, so nothing else
 * has a Catalogue to work on; issue #76), a walk of every Scene ("rebuild": a rewrite of a built
 * Catalogue, or such a run to carry on), the Scene counts to count again with no sync owed ("recount",
 * `stash/counts.ts`), or nothing (no key, StashDB's card turned off, the first build not asked for,
 * synced within the hour). While the card is off or no Scope is chosen it also settles a status left at "loading"
 * (`settleWhileOff`): nothing else runs then to write it.
 */
export async function catalogueWanted(host: Host, now: number): Promise<"sync" | "first" | "rebuild" | "recount" | null> {
  if ((await readApiKey(host)) === null) return null;
  const state = await readState(host);
  if (!(await stashdbOn(host))) {
    await settleWhileOff(host, state.lastFinished);
    return null;
  }
  if (!(await buildWanted(host, state))) return null;
  // No Scope chosen (`scope.ts`): nothing is built or synced until the Owner chooses one.
  if (await stashDbScopeUnchosen(host)) {
    await settleWhileOff(host, state.lastFinished);
    return null;
  }
  const filters = await readFilters(host);
  if (!(await syncOwed(host, state, filters, now))) {
    // No sync due, but the Scene counts are: `catalogueStep` recounts them and no more.
    return recountDue(await readMeta(host.kv).catch(() => null), now, state.scenesInEther) ? "recount" : null;
  }
  if (state.lastFinished === null) return "first";
  if (state.run) return state.run.kind === "import" || state.run.full === true ? "rebuild" : "sync";
  if (state.scenesSince === null) return "rebuild";
  const meta = await readMeta(host.kv).catch(() => null);
  return walksEveryScene(state, filters, await readImportLimit(host), Boolean(meta?.live || meta?.next)) ? "rebuild" : "sync";
}

/**
 * A cap on the first import, newest Scenes first; 0 or absent means everything. Not in the settings
 * form since 2026-11-24 (a development setting: small test imports); the owner narrows the
 * catalogue with What to import instead (`filters.ts`).
 */
export async function readImportLimit(host: Host): Promise<number> {
  const value = (await readSettings(host)).importLimit;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** Whether the owner raised the import limit since the last full walk (0 is no limit). */
export function limitRaised(walkedWith: number | undefined, now: number): boolean {
  if (walkedWith === undefined || walkedWith === 0) return false;
  return now === 0 || now > walkedWith;
}

/**
 * Whether a sync of the built catalogue walks every Scene: an older item shape, What to import
 * changed, the import limit raised, or a catalogue whose Scene counts are missing (lost from
 * storage), walked whole once to count it. Never with 0 Recent days: there is no Scene to walk.
 */
function walksEveryScene(state: CatalogueState, filters: CatalogueFilters, limit: number, counted: boolean): boolean {
  if (filters.recentDays === 0) return false;
  return (state.itemShape ?? 1) < ITEM_SHAPE || filtersChanged(state.filterKey, filters) || limitRaised(state.importLimit, limit) || !counted;
}

/**
 * Whether What to import changed since the Catalogue was written with `key` in a way a walk of
 * every Scene must apply: any change but a narrower Scope date (`onlyScopeDateNarrowed`), which the
 * removal task applies (#68). A widening walks, as any filter change does.
 */
function filtersChanged(key: string | undefined, filters: CatalogueFilters): boolean {
  if ((key ?? "") === filterKey(filters)) return false;
  return key === MIXED_FILTER_KEY || !onlyScopeDateNarrowed(filtersOfKey(key), filters);
}

/** `indexSince`: from when the Scene index follows this sync (`index-state.ts`); null while StashDB's walk is not finished. */
function newRun(state: CatalogueState, now: string, filters: CatalogueFilters, limit: number, counted = true, indexSince: string | null = null): Run {
  const kind = state.scenesSince === null ? "import" : "sync";
  const full = kind === "sync" && walksEveryScene(state, filters, limit, counted);
  // A walk of every Scene asks within the Scope, so it is no sync of the index's.
  const forIndex = kind === "sync" && !full && indexSince !== null;
  // Recent days only with 0 days (`scope.ts`): no Scene is walked; a sync still walks the edits, for the Scenes held,
  // and the changed Scenes for the Scene index, which has them all.
  const scenes: Task[] = filters.recentDays === 0 && !forIndex ? [] : [{ walk: "scenes" }];
  const tasks: Task[] = kind === "import" ? scenes : [...scenes, ...EDIT_STREAMS.map((walk) => ({ walk }))];
  return {
    kind,
    ...(full ? { full } : {}),
    ...(forIndex ? { indexSince } : {}),
    startedAt: now,
    tasks,
    cursor: null,
    newestScene: null,
    sceneTotal: null,
    counts: { upserted: 0, deleted: 0, performerMoves: 0, refetches: 0 },
    retries: 0,
    writtenWith: filterKey(filters),
    shape: ITEM_SHAPE,
  };
}

/** An import, or a sync made full: it walks every Scene StashDB has, not only the changed ones. */
const isFullRun = (run: Run): boolean => run.kind === "import" || run.full === true;

/** A run that walks every Scene, now on its Scene walk. */
function onWalkOfEveryScene(run: Run): boolean {
  const head = run.tasks[0];
  return isFullRun(run) && head !== undefined && "walk" in head && head.walk === "scenes";
}

/**
 * A run still walking every Scene with an older item shape starts its walk again with this one,
 * once, instead of finishing the old shape and then walking everything again: the same Scenes
 * are written, a quarter of a walk sooner when the run was 75% through (as on 2026-11-21). Scenes
 * already written are written again (upserts), so none is lost. A run past its Scene walk (or a
 * sync of changed Scenes) finishes as it is, and its older shape makes the next run a full one.
 */
export function restartForShape(run: Run): boolean {
  if (run.shape >= ITEM_SHAPE) return false;
  if (!onWalkOfEveryScene(run)) return false;
  run.shape = ITEM_SHAPE;
  run.cursor = null;
  run.counts.upserted = 0;
  delete run.counts.skipped;
  delete run.counts.rejected;
  delete run.counts.tooSlow;
  delete run.tooSlow;
  return true;
}

/**
 * Whether this page's skipped Scenes must be removed from Ether. A sync always does (a Scene's
 * cast can change). A walk of every Scene does only if the catalogue before the run, or this
 * run's own earlier pages, were written with filters that kept more. Removing is costly on
 * Ether v0.3.16 even for items that don't exist: each `kinds.delete` scans the whole item table
 * while holding Ether's only write slot (30 s at 467,000 items, measured 2026-11-21), so every
 * other write, Viewers' sign-ins included, timed out during the import.
 */
export function mustPrune(state: CatalogueState, run: Run, filters: CatalogueFilters): boolean {
  if (!isFullRun(run)) return true;
  const catalogueBefore = state.lastFinished != null && !keepsAllOf(filtersOfKey(state.filterKey), filters);
  const thisRun = !keepsAllOf(filtersOfKey(run.writtenWith ?? state.filterKey), filters);
  return catalogueBefore || thisRun;
}

/**
 * Whether this run's Scene walk may ask StashDB to leave out the import scope (#54): only a walk
 * of every Scene, and only when no earlier write may have kept a Scene the scope leaves out, as
 * StashDB would then never answer with the Scenes to remove. A sync's walk of changed Scenes asks
 * without one, so a listed Scene edited into a Tag or Studio left out is removed; the check on
 * each Scene (`keepScene`) applies the scope either way.
 */
function scopeSafe(state: CatalogueState, run: Run, filters: CatalogueFilters): boolean {
  if (!isFullRun(run)) return false;
  if (state.lastFinished != null && !scopeKeepsAllOf(filtersOfKey(state.filterKey), filters)) return false;
  return scopeKeepsAllOf(filtersOfKey(run.writtenWith ?? state.filterKey), filters);
}

function cursorFor(task: Task, run: Run, state: CatalogueState): WalkCursor {
  if ("refetch" in task) return startRefetch(task.refetch);
  if (task.walk === "scenes") {
    const everyScene = isFullRun(run);
    // Every Scene newest released first (`byDate`): the next run's `scenesSince` is then this
    // run's start (`finish`), as the walk reports no newest `updated`.
    const cursor: WalkCursor = everyScene ? { ...startWalk("scenes", null), byDate: true } : startWalk("scenes", earlier(state.scenesSince, run.indexSince));
    return run.scope ? { ...cursor, scope: run.scope } : cursor;
  }
  return startWalk(task.walk, earlier(state.editsSince ?? run.startedAt, run.indexSince));
}

/** The earlier of the time the Catalogue is synced to and the one the Scene index is, when the run is for both. */
function earlier(since: string | null, indexSince: string | undefined): string | null {
  return since !== null && indexSince !== undefined && isoMs(indexSince) < isoMs(since) ? indexSince : since;
}

/**
 * The owner's year, Tag and Studio filters as StashDB's own (`SceneScope`): released after the
 * last day of the year before, and the Tags and Studios by id. A name StashDB does not know, or a
 * lookup that fails, is left to the check on each Scene (`keepScene`), as the length always is.
 */
export async function scopeFor(db: StashDB, f: CatalogueFilters, nowMs = Date.now()): Promise<SceneScope> {
  const scope: SceneScope = {};
  if (f.fromYear) scope.from = `${f.fromYear - 1}-12-31`;
  if (f.recentDays !== undefined) scope.from = recentFrom(f.recentDays, nowMs);
  const ids = (list: ({ id: string } | null)[]) => list.flatMap((x) => (x?.id ? [x.id] : []));
  if (f.noTags?.length) {
    const tags = ids(await db.tagsNamed(f.noTags).catch(() => []));
    if (tags.length) scope.noTags = tags;
  }
  if (f.noStudios?.length) {
    const studios = ids(await db.studiosNamed(f.noStudios).catch(() => []));
    if (studios.length) scope.noStudios = studios;
  }
  return scope;
}

/** Queue re-fetches after the walks, folded with any already queued. */
function queueRefetches(run: Run, found: SceneFilter[]): void {
  if (found.length === 0) return;
  const [head, ...rest] = run.tasks;
  const walks = rest.filter((t) => "walk" in t);
  const queued = rest.flatMap((t) => ("refetch" in t ? [t.refetch] : []));
  const refetches = batchRefetches([...queued, ...found]).map((refetch) => ({ refetch }));
  run.tasks = [...(head ? [head] : []), ...walks, ...refetches];
}

/** What one step's changes are written with (`apply`). */
interface ApplyContext {
  host: Host;
  run: Run;
  changes: Changes;
  /** Scenes the import limit still has room for. */
  room: number;
  filters: CatalogueFilters;
  /** Whether a Scene the filters leave out is removed (`mustPrune`). */
  prune: boolean;
  db: StashDB;
  nowMs: number;
  /** Scenes dated after today (`upcoming.ts`). */
  upcoming: Omit<UpcomingRule, "today" | "leftKept">;
}

/** What a step's write did: where its time went, what it wrote, and the kept list still to store. */
interface Applied {
  availabilityMs: number;
  buildMs: number;
  writeMs: number;
  writes: number;
  written: KindItemInput[];
  upserts: StashScene[];
  /**
   * Stores the list of Scenes kept back for their release date as this step leaves it
   * (`upcoming.ts`), and answers those whose date has come that it could not write.
   */
  storeKept: () => Promise<string[]>;
}

async function apply({ host, run, changes, room, filters, prune, db, nowMs, upcoming }: ApplyContext): Promise<Applied> {
  const spent: Omit<Applied, "storeKept"> = { availabilityMs: 0, buildMs: 0, writeMs: 0, writes: 0, written: [], upserts: [] };
  const kinds = kindsOf(host);
  let at = Date.now();
  // A Scene with a Local file is in the library whatever the owner's filters (it leaves when its
  // last Local file goes, `local/leave.ts`, or when StashDB deletes it, `local/deleted.ts`), and is
  // Available whatever its Releases (local library, tickets 03, 15 and 25). One whose file is Missing is kept so too until the
  // wait is over, though not Available through the file (spec story 62).
  const files = new LocalFileStore(host.kv);
  const ids = [...changes.upserts.map((s) => s.id), ...changes.deletes];
  const stored = await maybeStored(host, ids);
  const local = await files.scenesWithFiles(stored);
  const held = new Set([...local, ...(await files.scenesWithMissing(stored))]);
  // Scenes dated after today wait for their date; those whose date has come join this write
  // (`upcoming.ts`). One kept back is removed in case an earlier write listed it: never on the
  // first import, which has nothing to remove. The kept list itself is stored when the step is
  // done (`storeKept`).
  const split = await splitUpcoming(host.kv, changes.upserts, changes.deletes, held, { today: todayOf(nowMs), leftKept: run.leftKept ?? [], ...upcoming });
  if (split.keptBack.length > 0 && run.kind !== "import") await deleteAll(host, split.keptBack);
  // A Scope that is not whole (docs/stashdb-scopes/spec.md, "The sync when StashDB is not whole"):
  // a Scene dated outside the Scope's date is written only when the Catalogue holds it (a lookup's,
  // a Favourite's history's, a trending one, or one the Recent days left behind), and never removed
  // for its date (#68: the removal task removes what a narrower Scope leaves out, keeping Touched
  // Scenes). Each such id not held for a Local file is read from Ether (`held-item.ts`): a sync's
  // changed Scenes, an edit's re-fetch, and a walk of every Scene a Tag or Studio left out makes ask
  // without the date (`scopeSafe`); one held is written and judged without the date, one not held is
  // neither written nor removed.
  const inDate = scopeDateOf(filters, nowMs);
  const heldDecides = inDate !== null;
  const outsideIds = inDate === null ? [] : split.write.filter((s) => !held.has(s.id) && !inDate(s)).map((s) => s.id);
  const inEther = heldDecides && outsideIds.length > 0 ? await heldSceneIds(host, outsideIds) : new Set<string>();
  const upserts = inDate !== null ? split.write.filter((s) => held.has(s.id) || inEther.has(s.id) || inDate(s)) : split.write;
  const outside = split.write.length - upserts.length;
  if (outside > 0) run.counts.skipped = (run.counts.skipped ?? 0) + outside;
  spent.upserts = upserts;
  // The owner's filters: a Scene that fails is not written, and is removed if it was before.
  const keepBy = heldDecides ? withoutScopeDate(filters) : filters;
  const wanted = upserts.filter((s) => held.has(s.id) || keepScene(s, keepBy));
  const unwanted = upserts.filter((s) => !held.has(s.id) && !keepScene(s, keepBy)).map((s) => s.id);
  if (unwanted.length > 0) {
    if (prune) await deleteAll(host, unwanted);
    run.counts.skipped = (run.counts.skipped ?? 0) + unwanted.length;
  }
  const scenes = wanted.slice(0, room);
  // Ether replaces every field on a write, so each Scene's Available state goes with it.
  const mayHave = new Set(stored);
  const available = await new ReleaseStore(host).availability(scenes.map((s) => s.id).filter((id) => mayHave.has(id)));
  spent.availabilityMs = Date.now() - at;
  at = Date.now();
  const items: KindItemInput[] = scenes.map((s) => sceneItem(s, { available, local }, filters));
  spent.buildMs = Date.now() - at;
  const from = scenesById(scenes);
  let size = Math.max(1, Math.min(UPSERT_BATCH, run.batch ?? UPSERT_BATCH));
  // The Scenes Ether does not take, for the kept list: one kept back among them stays kept.
  const notTaken: string[] = [];
  for (let i = 0; i < items.length; ) {
    const batch = items.slice(i, i + size);
    i += batch.length;
    const started = Date.now();
    try {
      await upsertScenes(host, batch, from);
      spent.writeMs += Date.now() - started;
      spent.writes++;
      const ms = Date.now() - started;
      // A short last batch says little when it was quick: keep the size it was cut from.
      size = ms > WRITE_TARGET_MS * 1.5 ? nextBatch(batch.length, ms) : nextBatch(size, ms);
      if (run.batchCap !== undefined) size = Math.min(size, run.batchCap);
      run.batch = size;
    } catch (caught) {
      // A single Scene Ether cannot write within its 30 s host-call deadline (2026-11-24, on
      // PostgreSQL: each of its Tag categories' newest-Scene lookups took 0.1–0.4 s inside the
      // write) is skipped, its id kept, so the walk goes on; Ether keeps the version it had.
      if (batch.length === 1 && isTimeout(caught)) {
        run.counts.tooSlow = (run.counts.tooSlow ?? 0) + 1;
        run.tooSlow = [...(run.tooSlow ?? []), batch[0]!.id].slice(-100);
        notTaken.push(batch[0]!.id);
        continue;
      }
      // One item Ether refuses fails its whole batch (seen 2026-11-20: hints over 16 KiB stopped
      // the first full import at 29,000 Scenes). Write that batch one by one and skip the refused.
      if (!isItemRejection(caught)) throw caught;
      for (const item of batch) {
        try {
          await upsertScenes(host, [item], from);
        } catch (each) {
          if (!isItemRejection(each)) throw each;
          run.counts.rejected = (run.counts.rejected ?? 0) + 1;
          notTaken.push(item.id);
        }
      }
    }
  }
  run.counts.upserted += items.length;
  spent.written = items;
  // A Scene StashDB destroys with a Local file (or a Missing one) is not kept for it: its files
  // become Local Scenes with its details, and its Viewers' history moves to them (`local/deleted.ts`).
  // Ignored files of any deleted Scene point at Local Scenes of their own, for a restore.
  const leftHidden = await deletedScenesLeave(host, db, changes.deletes, filters, nowMs);
  const deletes = changes.deletes.filter((id) => !leftHidden.has(id));
  if (deletes.length > 0) {
    await deleteAll(host, deletes);
    run.counts.deleted += deletes.length;
  }
  // Favourites do not exist yet (Phase 4); when they do, they follow these moves.
  run.counts.performerMoves += changes.performerMerges.length;
  queueRefetches(run, changes.refetch);
  // A kept Scene the import limit left no room for stays kept, as does one Ether did not take.
  const cut = wanted.slice(room).map((s) => s.id);
  return { ...spent, storeKept: () => split.store([...cut, ...notTaken]) };
}

/**
 * Whether StashDB dates a Scene within the Scope: from its year on, or after the Recent days' date
 * (`SceneScope.from`; none with 0 days). An undated Scene is within neither. Null on the whole.
 */
function scopeDateOf(filters: CatalogueFilters, nowMs: number): ((scene: StashScene) => boolean) | null {
  const dateOf = (scene: StashScene) => scene.release_date ?? scene.production_date;
  if (filters.recentDays !== undefined) {
    const from = recentFrom(filters.recentDays, nowMs);
    const days = filters.recentDays;
    return (scene) => days > 0 && (dateOf(scene) ?? "") > from;
  }
  const year = filters.fromYear;
  if (year) return (scene) => Number((dateOf(scene) ?? "").slice(0, 4)) >= year;
  return null;
}

function describe(run: Run, limit: number): string {
  const c = run.counts;
  if (run.kind === "import" || (run.full && "walk" in (run.tasks[0] ?? {}) && (run.tasks[0] as { walk: string }).walk === "scenes")) {
    const of = limit > 0 ? Math.min(limit, run.sceneTotal ?? limit) : run.sceneTotal;
    const verb = run.kind === "import" ? "Importing StashDB" : "Checking every StashDB Scene again";
    const slow = c.tooSlow ? ` (${n(c.tooSlow)} Ether could not write in time, kept as they were)` : "";
    return `${verb}: ${n(c.upserted)}${of !== null ? ` of ${n(of)}` : ""} Scenes${slow}`;
  }
  const head = run.tasks[0];
  const doing = !head ? "finishing" : "refetch" in head ? "re-fetching merged and renamed" : head.walk === "scenes" ? "changed Scenes" : head.walk;
  return `Syncing StashDB (${doing}): ${n(c.upserted)} Scenes updated, ${n(c.deleted)} removed`;
}

function finish(state: CatalogueState, run: Run, now: string, filters: CatalogueFilters, setting: number): JobStep {
  state.scenesSince = run.newestScene ?? state.scenesSince ?? run.startedAt;
  state.editsSince = run.startedAt;
  state.itemShape = run.shape;
  state.filterKey = run.mixed ? MIXED_FILTER_KEY : filterKey(filters);
  if (isFullRun(run) || state.importLimit === undefined) state.importLimit = setting;
  state.lastFinished = now;
  if (isFullRun(run)) {
    state.fullFinished = now;
    state.fullFilterKey = state.filterKey;
  }
  if (isFullRun(run) && run.spent) state.lastBuild = { ...run.spent, finishedAt: Date.now() };
  state.lastError = null;
  state.run = null;
  const c = run.counts;
  const what = run.kind === "import" ? `Imported ${n(c.upserted)} Scenes from StashDB` : `Synced StashDB: ${n(c.upserted)} Scenes updated, ${n(c.deleted)} removed`;
  const queued = c.queued ? `; ${n(c.queued)} new from favourites and saved filters queued to prepare` : "";
  return { progress: what + queued, done: true };
}

/**
 * How many Scenes Ether holds for the plugin, by its own tally: the `total` of a `kinds.items`
 * page of one item (`KindItems`, `internal/pluginitems/store.go`; a sum over `plugin_item_tally`,
 * `countKindItems`, `sync.go`, v0.4.1). Local Scenes are among them, and a Scene removed is not.
 * Null when Ether does not say.
 *
 * The Scene counts cannot give this number (`stash/counts.ts`): a sync adds its new Scenes to them,
 * but the size they report stays the last walk's, and a Scene removed, or made by the folder scan,
 * is not followed until the next walk of every Scene or recount. On live 2026-12-16 the Status page read
 * 41,577, counted 16 hours before, beside Ether's 41,675.
 */
async function countInEther(host: Host): Promise<number | null> {
  try {
    const page = await host.kinds!.items(KIND, "", 1);
    return typeof page.total === "number" ? page.total : null;
  } catch {
    return null;
  }
}

/** The run is over: its state is saved, and a finished build noted for set-up step 3 (`status/setup.ts`). */
async function finishAndSave(host: Host, state: CatalogueState, run: Run, now: string, filters: CatalogueFilters, setting: number): Promise<JobStep> {
  const step = finish(state, run, now, filters, setting);
  // Kept as it was when Ether does not answer: the page then shows the count of the sync before.
  const scenes = await countInEther(host);
  if (scenes !== null) state.scenesInEther = scenes;
  await writeState(host, state);
  if (run.indexSince !== undefined) await noteIndexFollowed(host, run.indexSince, run.startedAt);
  // A sync the Owner asked for is done, the run it found under way included.
  await forgetAskedSync(host);
  await noteSetup(host, "buildFinished");
  await publishStatus(host, "ok", now);
  return step;
}

export interface JobOptions {
  now?: () => string;
  /** Inject a StashDB (tests); otherwise built from the host and the saved key. */
  stashdb?: StashDB;
}

/** One call of the catalogue job. Always answers; never throws for StashDB trouble. */
export async function catalogueStep(given: Host, options: JobOptions = {}): Promise<JobStep> {
  const host = asJobHost(given);
  const now = options.now ?? (() => new Date().toISOString());
  const state = await readState(host);

  const failingSince = state.lastError ? (state.lastError.since ?? state.lastError.at) : now();

  let db = options.stashdb;
  if (!db) {
    const key = await readApiKey(host);
    if (!key) {
      return { progress: `Add your StashDB API key on ${KEY_PLACE} to import the Catalogue.`, done: true };
    }
    db = stashdbFor(host, key);
  }
  if (!(await stashdbOn(host))) return { progress: OFF_TEXT, done: true };

  // Once a day, one call fetches StashDB's trending list instead of a page (`trending.ts`).
  const trending = await refreshTrending(host, db, Date.parse(now()));
  if (trending !== null) {
    const what = trending > 0 ? `Fetched StashDB's ${n(trending)} trending Scenes` : "StashDB's trending Scenes could not be fetched; trying again within the hour";
    return { progress: what, continueInMs: REQUEST_GAP_MS };
  }

  const indexSince = await indexFollowedFrom(host);
  const filters = await readFilters(host);
  const showUpcoming = await readShowUpcoming(host);
  const setting = await readImportLimit(host);
  // Read with the rest, before anything is written: a step that stops here has done nothing.
  const ahead = await preparesAhead(host);
  if (!state.run) await dropOrphanTally(host).catch(() => false);
  const countsMeta = await readMeta(host.kv).catch(() => null);
  const counted = Boolean(countsMeta?.live || countsMeta?.next);
  // Between runs, a Scene-count tally that is only an estimate, or no longer stands for every Scene
  // in Ether, is counted again from the plugin's own items there (`counts.ts`, "A recount from
  // Ether"), unless the run due is a walk of every Scene (which counts afresh anyway). The sync owed
  // waits for an estimate's recount (about half an hour on a million Scenes) except while that waits
  // to retry after a failure; the other kind begins after the sync. With no sync owed the task ends here.
  const owed = await syncOwed(host, state, filters, Date.parse(now()));
  const inEther = owed ? undefined : state.scenesInEther;
  if (!state.run && recountDue(countsMeta, Date.parse(now()), inEther)) {
    const due = newRun(state, now(), filters, setting, counted, indexSince);
    if (due.kind === "sync" && !due.full) {
      const kinds = host.kinds!;
      const list = async (cursor: string, limit: number) => kinds.items(KIND, cursor, limit);
      const recount = await recountStep(host, list, now(), { inEther }).catch((caught) => ({ counted: 0, total: null, done: false, error: String(caught), retryInMs: null }));
      if (recount) {
        // The integration card shows the counts' size.
        if (recount.done) await publishStatus(host, "ok", state.lastFinished);
        return !owed && (recount.done || recount.error !== undefined) ? { progress: recountProgress(recount), done: true } : { progress: recountProgress(recount), continueInMs: REQUEST_GAP_MS };
      }
    }
  }
  const run = state.run ?? newRun(state, now(), filters, setting, counted, indexSince);
  if (!state.run) await publishStatus(host, "loading", state.lastFinished);
  state.run = run;
  if (filtersChanged(run.writtenWith ?? state.filterKey, filters)) run.mixed = true;
  // Set-up progress is noted as this job reaches it (`status/setup.ts`): a build under way here,
  // StashDB's answer about the key below, a finished build in `finishAndSave`.
  await noteSetup(host, "buildStarted");
  // The item shape changed under a run still walking every Scene: walk again from the start.
  const restarted = restartForShape(run);
  const limit = isFullRun(run) ? setting : 0;
  const walkingAll = onWalkOfEveryScene(run);
  if (restarted) delete run.spent;
  const counting = countsMeta?.next;
  // Another's tally stands there when the Scene counts task took over meanwhile (`stashDbCounts`).
  const anothers = counting?.recount !== undefined || (run.tally?.next !== undefined && run.tally.next !== counting?.at);
  if (walkingAll && (restarted || run.tally?.gen !== "next" || !counting || anothers)) {
    // Count this walk's Scenes afresh; from partway when the plugin was updated during it.
    const at = now();
    await startTally(host.kv, run.cursor === null && run.counts.upserted === 0, expectedScenes(run, limit), at).catch(() => undefined);
    run.tally = { gen: "next", delta: emptyTally(expectedScenes(run, limit)), calls: 0, next: at };
  }

  const head = run.tasks[0];
  if (!head) {
    return finishAndSave(host, state, run, now(), filters, setting);
  }
  // The import scope StashDB filters: its Tag and Studio names as ids, once a run (`scopeSafe`).
  // On Recent days only, a walk of every Scene asks with the Scope's date of the run's day
  // (`recentFrom`): the date never removes a Scene through a walk, so it is always safe to ask with.
  // A sync's changed Scenes are asked without it, so an edit to a held Scene the days left behind
  // is applied (`apply` writes one outside the date only when held).
  if (!run.cursor && "walk" in head && head.walk === "scenes" && run.scope === undefined) {
    if (hasScope(filters) && scopeSafe(state, run, filters)) run.scope = await scopeFor(db, filters, Date.parse(now()));
    else if (filters.recentDays !== undefined && isFullRun(run)) run.scope = { from: recentFrom(filters.recentDays, Date.parse(now())) };
  }
  const cursor = run.cursor ?? cursorFor(head, run, state);

  let step;
  const t0 = Date.now();
  try {
    step = await walkStep(db, cursor);
  } catch (caught) {
    if (!(caught instanceof StashDBError)) throw caught;
    state.lastError = { failure: caught.failure, message: caught.message, at: now(), since: failingSince };
    if (caught.failure === "key_rejected") await noteKeyAnswer(host, false);
    run.cursor = cursor;
    if ((caught.failure === "unreachable" || caught.failure === "bad_response") && run.retries < MAX_RETRIES) {
      run.retries += 1;
      await writeState(host, state);
      const wait = Math.min(300_000, 15_000 * 2 ** (run.retries - 1));
      const what = caught.failure === "unreachable" ? "StashDB unreachable" : "StashDB answered badly";
      return { progress: `${what}; trying again in ${Math.round(wait / 1000)} s (${caught.message})`, continueInMs: wait };
    }
    run.retries = 0;
    await writeState(host, state);
    await publishStatus(host, "error", state.lastFinished);
    const why = caught.failure === "key_rejected" ? `StashDB rejected the API key; check it on ${KEY_PLACE}.` : `Stopped: ${caught.message}. The next scheduled sync carries on from here.`;
    return { progress: why, done: true };
  }
  run.retries = 0;
  // StashDB answered: health stops reporting the last failure (`health` in plugin.ts).
  state.lastError = null;
  await noteKeyAnswer(host, true);

  const isSceneWalk = "walk" in head && head.walk === "scenes";
  if (isSceneWalk) {
    if (step.total !== null) run.sceneTotal = step.total;
    if (run.newestScene === null && step.newest !== null) run.newestScene = step.newest;
  }
  const room = isFullRun(run) && limit > 0 ? Math.max(0, limit - run.counts.upserted) : Infinity;
  const t1 = Date.now();
  // A write Ether refuses (2026-11-24: on PostgreSQL about once an hour, the job ended with HTTP
  // 500 and waited for the next hourly sync) is tried again from the same page, the run as it was
  // before the call, so nothing is counted twice; after `MAX_RETRIES` the scheduled sync carries on.
  const before = JSON.parse(JSON.stringify(run)) as Run;
  let applied;
  try {
    // The Scene index has every Scene of StashDB, whatever the Catalogue keeps: what a sync reads of
    // them goes in, and out what StashDB deleted, before `apply` writes one of those hidden. A walk of
    // every Scene reads the Scope's; the index's own walk has those.
    if (step.changes.deletes.length > 0) await sceneIndex(host).remove(step.changes.deletes);
    if (!isFullRun(run)) await indexStashDbScenes(host, step.changes.upserts);
    applied = await apply({ host, run, changes: step.changes, room, filters, prune: mustPrune(state, run, filters), db, nowMs: Date.parse(now()), upcoming: { showAll: showUpcoming, releaseDue: isSceneWalk } });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    // A write that ran out of Ether's 30 s for one host call is tried again smaller (a quarter,
    // down to one item): the same 100 items timed out 44 times in a row on PostgreSQL
    // (2026-11-24), each retry resending them unchanged.
    const timedOut = isTimeout(caught);
    const batch = timedOut ? Math.max(1, Math.floor((before.batch ?? UPSERT_BATCH) / 4)) : before.batch;
    const again: Run = { ...before, cursor, retries: before.retries + 1, ...(batch !== undefined ? { batch } : {}), ...(timedOut ? { batchCap: batch } : {}) };
    state.run = again;
    state.lastError = { failure: "ether", message, at: now(), since: failingSince };
    await writeState(host, state);
    if (again.retries <= MAX_RETRIES) {
      const wait = Math.min(300_000, 15_000 * 2 ** (again.retries - 1));
      return { progress: `Ether refused a write; trying again in ${Math.round(wait / 1000)} s (${message})`, continueInMs: wait };
    }
    again.retries = 0;
    await writeState(host, state);
    await publishStatus(host, "error", state.lastFinished);
    return { progress: `Stopped: Ether refused a write (${message}). The next scheduled sync carries on from here.`, done: true };
  }
  const { written, upserts, storeKept, ...spent } = applied;
  // Where the call's time went, shown in the job's progress (measuring the import's speed).
  run.timing = { fetchMs: t1 - t0, ...spent, applyMs: Date.now() - t1 };

  const capped = isFullRun(run) && isSceneWalk && limit > 0 && run.counts.upserted >= limit;
  const walkEnds = !(step.next && !capped);
  if (isSceneWalk) await countScenes(host, state, run, walkingAll, written, upserts, walkEnds, expectedScenes(run, limit), now(), countsMeta);
  // New Scenes from favourite Performers and Studios wait for the prewarm job (`prewarm-queue.ts`).
  // Not on the first import: every Scene is "new" then.
  const since = state.scenesSince;
  if (since !== null && written.length > 0) {
    const byId = new Map(upserts.map((s) => [s.id, s]));
    const scenes = written.flatMap((item) => {
      const scene = byId.get(item.id);
      return scene ? [{ scene, item, isNew: scene.created > since }] : [];
    });
    // Then those a Viewer's saved filter lists (`prewarm-filters.ts`), checked against the items
    // just written, which carry this build's shape. Imported here, not at the top: it reads Scene
    // queries (`stash/`), whose modules import this one.
    const { savedFilterCheck } = await import("../playback/prewarm-filters.ts");
    const savedFilters = savedFilterCheck(host, db, { performerIds: ITEM_SHAPE >= PERFORMER_IDS_SHAPE, featured: filters.list });
    const queued = await queueForPrewarm(host.kv, scenes, ahead ? PREWARM_PER_SYNC - (run.counts.queued ?? 0) : 0, Date.parse(now()), savedFilters);
    if (queued > 0) run.counts.queued = (run.counts.queued ?? 0) + queued;
  }
  if (walkingAll) {
    const phases = { fetchMs: t1 - t0, buildMs: spent.availabilityMs + spent.buildMs, writeMs: spent.writeMs };
    run.spent = addCall(run.spent, { ...phases, totalMs: Date.now() - t0, items: written.length }, t0);
  }
  // The page that timed out is written: the batch may grow again.
  delete run.batchCap;
  if (!walkEnds) {
    run.cursor = step.next;
  } else {
    run.tasks = run.tasks.slice(1);
    run.cursor = null;
  }

  // The kept list is stored last, just before the run moves past this page: a step stopped
  // anywhere before is done again whole, its due Scenes still kept (written twice at worst, never
  // lost). Stored after the run instead, a stop between the two would lose the page's kept Scenes.
  const leftKept = await storeKept();
  if (leftKept.length > 0) run.leftKept = [...new Set([...(run.leftKept ?? []), ...leftKept])];
  if (run.tasks.length === 0) {
    return finishAndSave(host, state, run, now(), filters, setting);
  }
  await writeState(host, state);
  return { progress: describe(run, limit), continueInMs: REQUEST_GAP_MS };
}

/** Calls between stores of the Scene counts' pending delta (`Run.tally`). */
export const TALLY_FLUSH_CALLS = 10;

/** The Scenes a walk of every Scene writes: StashDB's count, or the import limit when lower. */
function expectedScenes(run: Run, limit: number): number | null {
  if (run.sceneTotal === null) return limit > 0 ? limit : null;
  return limit > 0 ? Math.min(limit, run.sceneTotal) : run.sceneTotal;
}

/**
 * Counts the Scenes a page wrote (`src/stash/counts.ts`): every one while the run walks every
 * Scene, else only those StashDB created since the last run (new to the library). Stored every
 * few calls; when a walk of every Scene ends, its tally becomes the one in use. Counting never
 * fails the job: a count lost is corrected by the next full walk.
 */
async function countScenes(
  host: Host,
  state: CatalogueState,
  run: Run,
  walkingAll: boolean,
  written: KindItemInput[],
  scenes: { id: string; created: string }[],
  walkEnds: boolean,
  expected: number | null,
  now: string,
  meta: CountsMeta | null = null,
): Promise<void> {
  try {
    let items = written;
    if (!walkingAll) {
      const since = state.scenesSince;
      const fresh = new Set(scenes.filter((s) => since !== null && s.created > since).map((s) => s.id));
      items = written.filter((i) => fresh.has(i.id));
      const tallies = { ...(meta?.live ? { live: meta.live.at } : {}), ...(meta?.next ? { next: meta.next.at } : {}) };
      // Counted anew since this run's last page, its Scenes so far among them: only those from here on are added.
      if (run.tally?.gen !== "live" || (run.tally.live !== undefined && run.tally.live !== tallies.live)) run.tally = { gen: "live", delta: emptyTally(), calls: 0 };
      else if (run.tally.next !== tallies.next) delete run.tally.behind;
      delete run.tally.next;
      Object.assign(run.tally, tallies);
      const behindCursor = recountCursor(meta);
      // A recount between runs has read past these ids: it would miss them (`counts.ts`).
      if (behindCursor !== null) tallyItems(items.filter((i) => i.id <= behindCursor), (run.tally.behind ??= emptyTally(null)));
    }
    const tally = run.tally;
    if (!tally) return;
    tallyItems(items, tally.delta);
    tally.calls++;
    if (walkingAll && walkEnds) {
      await promoteTally(host, run.counts.upserted, now, undefined, tally.delta);
      delete run.tally;
    } else if (tally.calls >= TALLY_FLUSH_CALLS || walkEnds) {
      await flushTally(host, tally.gen, tally.delta, tally.gen === "next" ? expected : undefined, undefined, Date.parse(now));
      tally.delta = tally.gen === "next" ? emptyTally(expected) : emptyTally();
      if (tally.behind) await flushRecounted(host, tally.behind);
      delete tally.behind;
      tally.calls = 0;
    }
  } catch {
    // Storage full or unavailable: the counts wait for the next walk.
  }
}

/** What a call of a recount says in the job's progress. */
export function recountProgress(r: RecountResult): string {
  const of = r.total !== null ? ` of ${n(r.total)}` : "";
  if (r.error) {
    const next = r.retryInMs ? `trying again in ${Math.round(r.retryInMs / 60_000)} min` : "trying again in a day; the counts stay as they are until then";
    return `Recounting the Catalogue's Scenes from Ether failed at ${n(r.counted)}${of}: ${r.error}; ${next}`;
  }
  return r.done ? `Counted the Catalogue's ${n(r.counted)} Scenes again from Ether` : `Counting the Catalogue's Scenes again from Ether: ${n(r.counted)}${of}`;
}

/** "StashDB 8.1 s, availability 0.4 s, items 1.2 s, writes 17.3 s in 14": the phases of the run's last call, for Diagnostics; null before one. */
export function lastCallTiming({ run }: Pick<CatalogueState, "run">): string | null {
  const t = run?.timing;
  if (!t) return null;
  const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  return `StashDB ${s(t.fetchMs)}, availability ${s(t.availabilityMs)}, items ${s(t.buildMs)}, writes ${s(t.writeMs)} in ${t.writes}`;
}
