// The Scene index filled and kept, as a task of Background work (ADR-0010, docs/scene-index/spec.md "Filling it"):
//
// 1. **Every Scene held in Ether** is put in once, read back from Ether by id (`kinds.items`), before
//    anything else (level 2: a list needs them, and it takes a step a thousand Scenes). One written
//    meanwhile is in the index already, from its Scene, and is passed over; one a sync put there as StashDB's gets its item's marks.
// 2. **StashDB's walk:** every Scene of StashDB, newest released first, a page of about 1,500 a step (level 3, so
//    anything due goes first, and a second between pages, which other tasks step in). Nothing of it is written
//    to Ether. It resumes from the page it was at, after a restart, an outage or a key removed for a while.
// 3. **What changed on StashDB while it ran** is brought in by the sync, by its own streams from the walk's
//    start on (`job.ts`, `Run.indexSince`), which then keeps the index in step.
// 4. **Upkeep** (`SceneIndex.upkeep`): before each page of the walk, and once an hour after.
//
// **No page is missed as the list moves under the walk.** StashDB pages by offset. A Scene added or dated
// anew moves the others down: some are read twice. One deleted, or dated older, moves them up, and the
// next page would begin past a Scene never read. So each page begins a little before the end of the
// one before (`overlapping`; StashDB takes a page number, so by its size) and must hold one of that
// page's last Scenes; one that does not, after a long pause, begins the walk again, once.
//
// **It stops at its share of the plugin's durable storage:** what Ether's quota leaves after `KEPT_FOR_OTHERS`.
// Lists are then answered as without the index, until there is room.

import { reasonOf } from "../ether-error.ts";
import type { Host } from "../host.ts";
import { sceneIndex } from "../index/scene-index.ts";
import { n } from "../numbers.ts";
import { noteKeyAnswer } from "../status/setup.ts";
import { StashDBError, type StashDB } from "../stashdb/client.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { startWalk, walkStep, type WalkCursor } from "../stashdb/sync.ts";
import { QUEUE, UPKEEP, type Level } from "../work/chooser.ts";
import { QUEUE_PERIOD_MS, stopped, type Task, type TaskStep } from "../work/task.ts";
import { INDEX_STATE_KEY, indexStates, readIndexState, type IndexState, type StashDbWalk } from "./index-state.ts";
import { markedHeld } from "./index-held.ts";
import { anyMissed, indexHeld, indexStashDbScenes, takeMissed } from "./index-writes.ts";
import { stashdbOn } from "./integration.ts";
import { SCENE_LEVEL } from "./item.ts";
import { KIND } from "./kind.ts";
import { changedSince, everWritten } from "./scene-writes.ts";

/** Held Scenes read a step: `kinds.items`' most. */
const HELD_PAGE = 1_000;
/** Scenes a failure left out of step put right a step, each a read of its own. */
const MISSED_A_STEP = 100;
/** Pause between StashDB requests, as the sync's. */
const REQUEST_GAP_MS = 1_000;
const UPKEEP_EVERY_MS = 60 * 60_000;
/** Of the durable quota, what Packs and the rest keep (docs/scene-index/spec.md, "Its size"). */
export const KEPT_FOR_OTHERS = 256 * 1024 * 1024;
/** A page's last Scenes, one of which the next must hold: more than one, as one may be deleted meanwhile. */
const TAIL = 5;

export const NO_ROOM = "Ether's storage for the plugin has no room for more";

const change = (host: Host, to: (state: IndexState) => IndexState) => indexStates.change(host.kv, INDEX_STATE_KEY, to);

/** Whether the index is within its share of the durable quota. */
export async function hasRoom(host: Host): Promise<boolean> {
  if (!host.cache) return true;
  const { quotaBytes } = await host.cache.usage({ durable: true });
  return (await sceneIndex(host).status()).bytes < quotaBytes - KEPT_FOR_OTHERS;
}

/** StashDB can be walked, and is not walked yet. */
const walkLeft = async (host: Host, { stashdb }: IndexState): Promise<boolean> => stashdb?.cursor !== null && (await readApiKey(host)) !== null && (await stashdbOn(host));

/** StashDB's walk is getting on: there is more of it, and it does not stand still (its key rejected, no answer, no room). ThePornDB's waits for it (`theporndb/index-task.ts`). */
export async function stashDbWalking(host: Host): Promise<boolean> {
  const state = await readIndexState(host);
  return state.waits === undefined && (await walkLeft(host, state));
}

/** The index had Scenes as far as this state knows. */
const hadRows = ({ upkept, stashdb }: IndexState): boolean => (upkept?.rows ?? 0) > 0 || (stashdb?.walked ?? 0) > 0;

/** An hour since the last upkeep, unless the index was empty then and no Scene was written since. */
const upkeepDue = async (host: Host, state: IndexState, now: number): Promise<boolean> =>
  now - (state.upkept?.at ?? 0) >= UPKEEP_EVERY_MS && (hadRows(state) || (state.upkept ? await changedSince(host, state.upkept.at) : await everWritten(host)));

async function indexWanted(host: Host, now: number): Promise<Level | null> {
  if (!host.kinds) return null;
  const state = await readIndexState(host);
  // On an install with no Scene yet there is nothing to take in: a walk's first step says so.
  if (state.held === "in" ? await anyMissed(host) : await everWritten(host)) return UPKEEP;
  if ((await walkLeft(host, state)) && (await hasRoom(host))) return QUEUE;
  return (await upkeepDue(host, state, now)) ? UPKEEP : null;
}

async function heldStep(host: Host, after: string): Promise<TaskStep> {
  const page = await host.kinds!.items(KIND, after, HELD_PAGE);
  const marked = await markedHeld(host, page.items.map((i) => i.id));
  const missing = page.items.filter((i) => (i.level ?? SCENE_LEVEL) === SCENE_LEVEL && !marked.has(i.id));
  if (missing.length > 0) await indexHeld(host, missing);
  const last = page.items.at(-1)?.id;
  await change(host, (state) => ({ ...state, held: page.nextCursor && last !== undefined ? { after: last } : "in" }));
  return { done: false, progress: "Putting the Catalogue's Scenes in the Scene index", continueInMs: 0 };
}

/** The same place, by a page size that begins a little before it: a twentieth of a page or more, and as little more as a size near the asked one gives. */
export function overlapping(cursor: WalkCursor): WalkCursor {
  if (cursor.offset === 0) return cursor;
  const size = cursor.pageSize;
  const least = Math.max(1, Math.ceil(size / 20));
  let best = { pageSize: size, over: Infinity };
  for (let pageSize = size; pageSize > size * 0.8; pageSize--) {
    const over = cursor.offset % pageSize;
    if (over >= least && over < best.over) best = { pageSize, over };
  }
  return { ...cursor, pageSize: best.pageSize };
}

const fromTheTop = (pageSize?: number): WalkCursor => ({ ...startWalk("scenes", null, pageSize), byDate: true });

/** One page of StashDB's walk. */
async function walkPage(host: Host, db: StashDB, walk: StashDbWalk): Promise<TaskStep> {
  const cursor = walk.cursor!;
  const save = (next: StashDbWalk) => change(host, ({ waits: _, ...state }) => ({ ...state, stashdb: next }));
  const step = await walkStep(db, overlapping(cursor));
  const { upserts } = step.changes;
  // The size to ask for is the walk's own, unless Ether or StashDB made this page smaller.
  const pageSize = step.next && step.next.pageSize < overlapping(cursor).pageSize ? step.next.pageSize : cursor.pageSize;
  if (step.total === null) {
    await save({ ...walk, cursor: { ...cursor, pageSize } });
    return { done: false, progress: walkLine(walk), continueInMs: REQUEST_GAP_MS };
  }
  if (walk.tail.length > 0 && !walk.again && !upserts.some((s) => walk.tail.includes(s.id))) {
    await save({ ...walk, cursor: fromTheTop(pageSize), tail: [], walked: 0, again: true });
    return { done: false, progress: "StashDB's Scenes moved while the walk stood still: walking them again", continueInMs: REQUEST_GAP_MS };
  }
  await indexStashDbScenes(host, upserts);
  const next: StashDbWalk = {
    ...walk,
    cursor: step.next && { ...step.next, pageSize },
    tail: upserts.slice(-TAIL).map((s) => s.id),
    walked: step.next ? step.next.offset : step.total,
    total: step.total,
  };
  await save(next);
  if (next.cursor) return { done: false, progress: walkLine(next), continueInMs: REQUEST_GAP_MS };
  return { done: true, progress: `Read all ${n(step.total)} StashDB Scenes into the Scene index; the next sync brings in what changed meanwhile.` };
}

const walkLine = ({ walked, total }: StashDbWalk) => `Reading StashDB into the Scene index: ${n(walked)}${total === null ? "" : ` of ${n(total)}`} Scenes`;

/** The walk stands still, and why: the Status page says it. */
async function stand(host: Host, waits: string): Promise<void> {
  await change(host, (state) => ({ ...state, waits }));
}

export async function indexStep(host: Host, now: number, options: { stashdb?: StashDB } = {}): Promise<TaskStep> {
  const state = await readIndexState(host);
  if (!host.kinds) return { done: true, progress: "Nothing to index." };
  if (state.held !== "in") return heldStep(host, state.held.after);
  if (await anyMissed(host)) {
    await takeMissed(host, MISSED_A_STEP);
    return { done: false, progress: "Putting right Scenes the Scene index missed", continueInMs: 0 };
  }
  const index = sceneIndex(host);
  if (await index.upkeep()) return { done: false, progress: "Tidying the Scene index", continueInMs: 0 };
  const rows = Object.values((await index.status()).rows).reduce((a, b) => a + b, 0);
  if (rows === 0 && hadRows(state)) {
    // Lost from Ether's storage: built again from its sources.
    await change(host, () => ({ v: 1, held: { after: "" } }));
    return { done: false, progress: "The Scene index is gone from Ether's storage: building it again", continueInMs: 0 };
  }
  if (await upkeepDue(host, state, now)) await change(host, (had) => ({ ...had, upkept: { at: now, rows } }));
  if (!(await walkLeft(host, state))) return { done: true, progress: "The Scene index is up to date." };
  if (!(await hasRoom(host))) {
    await stand(host, NO_ROOM);
    return { done: true, progress: `StashDB's walk stands still: ${NO_ROOM}.` };
  }
  const db = options.stashdb ?? stashdbFor(host, (await readApiKey(host))!);
  // The sync brings in what changed from here on once the last page is in.
  const walk = state.stashdb ?? { since: new Date(now).toISOString(), cursor: fromTheTop(), tail: [], walked: 0, total: null };
  try {
    const step = await walkPage(host, db, walk);
    await noteKeyAnswer(host, true);
    return step;
  } catch (caught) {
    if (!(caught instanceof StashDBError)) throw caught;
    const refused = caught.failure === "key_rejected";
    if (refused) await noteKeyAnswer(host, false);
    await stand(host, refused ? "StashDB rejected the API key" : "StashDB did not answer; it is asked again every 15 minutes");
    return { done: true, failed: true, progress: `StashDB's walk stopped, and carries on from here: ${reasonOf(caught)}` };
  }
}

export const sceneIndexTask: Task = {
  id: "scene-index",
  name: "Scene index",
  does: "Keeps the record of every Scene that lists and searches are answered from",
  periodMs: QUEUE_PERIOD_MS,
  wanted: indexWanted,
  nextDueAt: async (host) => {
    const state = await readIndexState(host);
    return state.upkept && hadRows(state) ? state.upkept.at + UPKEEP_EVERY_MS : null;
  },
  step: (host, now) => indexStep(host, now).catch(stopped("Filling the Scene index")),
  runNow: async (host, now) => {
    if (!host.kinds) return false;
    await change(host, ({ upkept: _, ...state }) => state);
    return (await indexWanted(host, now)) !== null;
  },
};
