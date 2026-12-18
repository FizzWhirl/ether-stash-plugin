// A StashDB key added later (#17, spec "Merge across sources", story 11): each ThePornDB Scene the
// Catalogue holds that a StashDB Scene Matches (`stashDbHolds`, `gap-fill.ts`) is Merged into that
// StashDB Scene, as a folded Local Scene is (`local/fold.ts`), so nothing a Viewer did with it is lost:
//
// - **At once** (`mergeIntoStashDB`): its Local files (and Missing ones still waiting) become the
//   StashDB Scene's; its stored Releases join the StashDB Scene's; the StashDB Scene is written to
//   the Catalogue (Available, with its Local file mark); and the ThePornDB Scene's item is kept but
//   hidden from every list (`localFile` "no", as a folded Local Scene's), so Ether keeps each
//   Viewer's plays, rating, favourite and playlist entries of it until they are moved.
// - **On each Viewer's next StashFlow request** (`mergeThePornDBFor`, before it is answered; Ether's
//   stores are read and written only for the Viewer of a request): their Watch history and rating
//   are merged as a fold's are (`mergeWatched`, `withEther`), their pick of version moves, an Ether
//   favourite moves to the StashDB Scene, and each playlist holding the ThePornDB Scene holds the
//   StashDB Scene instead (at its end: Ether adds to a playlist only at the end).
// - **After `FOLD_MERGE_DAYS`** (`expireMerges`, by this task): Viewers who did not come back have the
//   add-on's record merged alone, the ThePornDB Scene's item goes, and once no ThePornDB Scene is
//   left the Catalogue no longer holds any (`HELD_KEY` cleared), so ThePornDB's sync stops.
//
// **When.** The task "ThePornDB Scenes into StashDB" walks every held ThePornDB Scene once after a
// StashDB key is saved, while a ThePornDB token is too: each is fetched again from ThePornDB (one
// paced request), and StashDB asked whether it holds it. A key removed and saved again walks them
// again. ThePornDB's hourly sync Merges a held Scene it fetches that StashDB now holds
// (`mergeIfStashDBHolds`). A ThePornDB Scene StashDB lacks is left as it is.
//
// **Scale.** A ThePornDB-only Catalogue may hold tens of thousands of Scenes StashDB holds too, so
// the Merges are a log in chunks of `CHUNK` (`theporndb/merge/log/<n>`), and each Viewer keeps only
// how far into it they are (`theporndb/merge/viewer/<id>`); a request moves at most `PER_REQUEST`
// of them (one `kinds.state` call, one `kinds.playlists` call). The fold's own list (`fold-merges.ts`),
// one key read whole by each request, is kept for the few folds it was made for.

import { readFilters } from "../catalogue/filters.ts";
import { SCENE_TYPE_FIELD, sceneToItem } from "../catalogue/item.ts";
import { readApiKey } from "../catalogue/job.ts";
import { KIND } from "../catalogue/kind.ts";
import { THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import type { Host, KindItemInput, KindItemState, KvService } from "../host.ts";
import { FOLD_MERGE_DAYS } from "../local/fold-merges.ts";
import { mergeWatched, viewers, withEther } from "../local/fold.ts";
import { markHidden } from "../local/hidden.ts";
import { kindsOf, LOCAL_FILE_FIELD, withLocalFile } from "../local/scenes.ts";
import { LocalFileStore, matchedScene, type LocalFileRecord } from "../local/store.ts";
import { n } from "../numbers.ts";
import type { Candidate } from "../playback/search.ts";
import { ReleaseStore, putMakingRoom } from "../playback/store.ts";
import type { StashScene } from "../stashdb/client.ts";
import { moveVersion } from "../stash/versions.ts";
import { etherStateOf, ViewerState, type Watched } from "../stash/viewer-state.ts";
import { readJSON } from "../storage.ts";
import { UPKEEP } from "../work/chooser.ts";
import { stopped, type Task, type TaskStep } from "../work/task.ts";
import { REQUEST_GAP_MS, ThePornDBError } from "./client.ts";
import { stashDbBeside, stashDbHolds, stashDbRefused } from "./gap-fill.ts";
import { LIST_OF_TYPE, type ThePornDBList } from "./jav-movies.ts";
import { HELD_KEY, holdsThePornDBScenes, keptThePornDBItem } from "./keep.ts";
import { readThePornDBKey, thePornDBFor, THEPORNDB_KEY_PLACE } from "./key.ts";
import { thePornDBSceneIn } from "./source.ts";
import { thePornDBOn } from "./sync.ts";

const DAY_MS = 86_400_000;
const PASS_KEY = "theporndb/merge/pass";
const LOG_KEY = "theporndb/merge/log";
const chunkKey = (k: number) => `${LOG_KEY}/${k}`;
const viewerKey = (viewer: string) => `theporndb/merge/viewer/${viewer}`;
/** Merges a log chunk holds (~120 bytes each). */
export const CHUNK = 200;
/** Merges one Viewer's request moves at most: two ids each in one `kinds.state` call (500 at most). */
export const PER_REQUEST = 100;
/** Held items read in one step before it answers (those already Merged cost no request). */
const READS_A_STEP = 50;

/** One ThePornDB Scene Merged into a StashDB Scene. */
interface Merge {
  from: string;
  to: string;
  at: number;
}

interface Log {
  v: 1;
  /** The first Merge not yet expired, and the next Merge's number. */
  first: number;
  next: number;
  /** The time of each live chunk's newest Merge, by chunk number. */
  newest: Record<string, number>;
}

interface Pass {
  v: 1;
  /** The last held ThePornDB Scene walked. */
  cursor?: string;
  merged: number;
  done?: true;
}

const emptyLog = (): Log => ({ v: 1, first: 0, next: 0, newest: {} });
const readLog = async (kv: KvService): Promise<Log> => (await readJSON<Log>(kv, LOG_KEY, (v) => v?.v === 1 && typeof v.next === "number")) ?? emptyLog();
const readChunk = async (kv: KvService, k: number): Promise<Merge[]> => (await readJSON<Merge[]>(kv, chunkKey(k), Array.isArray)) ?? [];
const readPass = async (host: Host): Promise<Pass | null> => readJSON<Pass>(host.kv, PASS_KEY, (v) => v?.v === 1);

async function readViewer(kv: KvService, viewer: string): Promise<number> {
  try {
    return Number((await kv.get(viewerKey(viewer))) ?? 0) || 0;
  } catch {
    return 0;
  }
}

/** The Merges numbered from `from` up to `to` (not included). */
async function mergesBetween(kv: KvService, from: number, to: number): Promise<Merge[]> {
  const out: Merge[] = [];
  for (let k = Math.floor(from / CHUNK); k * CHUNK < to; k++) {
    const chunk = await readChunk(kv, k);
    chunk.forEach((m, i) => {
      const seq = k * CHUNK + i;
      if (seq >= from && seq < to) out.push(m);
    });
  }
  return out;
}

async function appendMerge(kv: KvService, merge: Merge): Promise<void> {
  const log = await readLog(kv);
  const k = Math.floor(log.next / CHUNK);
  const chunk = log.next % CHUNK === 0 ? [] : await readChunk(kv, k);
  await putMakingRoom(kv, chunkKey(k), JSON.stringify([...chunk, merge]));
  await putMakingRoom(kv, LOG_KEY, JSON.stringify({ ...log, next: log.next + 1, newest: { ...log.newest, [k]: merge.at } } satisfies Log));
}

/**
 * The stamp the adapter's hiding flag counts while ThePornDB Scenes Merged are kept hidden for their
 * Viewers (`local/missing.ts`): it changes whenever a Merge is added or expires. None while none is kept.
 */
export async function mergedThePornDBHidden(kv: KvService): Promise<string[]> {
  const log = await readLog(kv);
  return log.next > log.first ? [`${THEPORNDB_PREFIX}merged:${log.first}-${log.next}`] : [];
}

/** Two Release lists as one, the StashDB Scene's first, each Release once. */
function joined(kept: Candidate[], moved: Candidate[]): Candidate[] {
  const key = (c: Candidate) => c.infoHash?.toLowerCase() ?? c.nzbRef ?? c.torrentRef ?? c.magnet ?? c.title;
  const seen = new Set(kept.map(key));
  return [...kept, ...moved.filter((c) => !seen.has(key(c)))];
}

/** A record of the ThePornDB Scene `from` as the StashDB Scene `to`'s; any other is left as it is. */
function movedRecord(r: LocalFileRecord, from: string, to: StashScene): LocalFileRecord {
  return r.sceneId === from ? { ...r, sceneId: to.id, matched: matchedScene(to) } : r;
}

/**
 * Merge the held ThePornDB Scene `from` into the StashDB Scene `to` (a StashDB Scene Matches it):
 * its Local files and Releases move now, its item is kept hidden, and each Viewer's history moves
 * on their next request (above). A ThePornDB Scene already Merged is left as it is.
 */
export async function mergeIntoStashDB(host: Host, from: StashScene, to: StashScene, now: number): Promise<boolean> {
  const held = await keptThePornDBItem(host, from.id);
  if (!held || held.fields?.[LOCAL_FILE_FIELD] === "no") return false;
  const filters = await readFilters(host);
  const files = new LocalFileStore(host.kv);
  for (const r of await files.inLibraryFor(from.id)) {
    const next = movedRecord(r, from.id, to);
    if (r.pairedWith) next.pairedWith = movedRecord(r.pairedWith, from.id, to);
    await files.put(next);
  }
  const releases = new ReleaseStore(host);
  const moving = await releases.get(from.id);
  if (moving && moving.releases.length > 0) {
    await releases.update(to.id, (kept) => (kept.releases.length === 0 ? moving : { ...kept, releases: joined(kept.releases, moving.releases) }));
  }
  const withFile = (await files.scenesWithFiles([to.id])).size > 0;
  const available = withFile || (await releases.availability([to.id])).has(to.id);
  const stashItem = sceneToItem(to, available, filters);
  const hidden = sceneToItem(from, false, filters);
  const items: KindItemInput[] = [withFile ? withLocalFile(stashItem) : stashItem, { ...hidden, fields: { ...(hidden.fields ?? {}), availability: "no", [LOCAL_FILE_FIELD]: "no" } }];
  await kindsOf(host).upsert(KIND, items);
  await appendMerge(host.kv, { from: from.id, to: to.id, at: now });
  await markHidden(host.kv, from.id);
  return true;
}

/**
 * Merge the held ThePornDB Scene `scene` when StashDB holds it; true when it was. Throws when StashDB
 * cannot be asked (`stashDbRefused` tells the caller what to do).
 */
export async function mergeIfStashDBHolds(host: Host, scene: StashScene, now: number, stashdb?: CatalogueSource | null): Promise<boolean> {
  const twin = (await stashDbHolds(host, [scene], now, stashdb)).twins.get(scene.id);
  return twin ? mergeIntoStashDB(host, scene, twin, now) : false;
}

/** Whether a Viewer's or the expiry's merge moved anything worth keeping. */
const isEmpty = (w: Watched) => Object.keys(w).length === 0;

/**
 * Move this Viewer's history of the Merges after where they are, `PER_REQUEST` at most, with
 * Ether's plays, ratings, favourites and playlists when `ether` is given (their request). False
 * when Ether could not answer: tried again on their next request.
 */
async function moveFor(host: Host, viewer: string, merges: Merge[], withEtherStores: boolean): Promise<boolean> {
  const kinds = host.kinds;
  const ether = withEtherStores ? etherStateOf(host) : undefined;
  const shared = new Map<string, KindItemState>();
  if (ether) {
    try {
      for (const st of await ether.state([...new Set(merges.flatMap((m) => [m.from, m.to]))])) shared.set(st.id, st);
    } catch {
      return false;
    }
  }
  const state = new ViewerState(host.kv, viewer);
  const records = await state.records(merges.flatMap((m) => [m.from, m.to]));
  const changed = new Map<string, Watched>();
  const rate: [string, number][] = [];
  for (const m of merges) {
    const moved = withEther(records[m.from] ?? {}, shared.get(m.from));
    if (isEmpty(moved)) continue;
    const kept = withEther(records[m.to] ?? {}, changed.has(m.to) ? undefined : shared.get(m.to));
    const next = mergeWatched(kept, moved);
    if (ether && kept.rating === undefined && next.rating !== undefined) rate.push([m.to, next.rating / 10]);
    records[m.to] = next;
    records[m.from] = {};
    changed.set(m.to, next);
    changed.set(m.from, {});
  }
  await state.replace(changed);
  for (const m of merges) await moveVersion(host.kv, viewer, m.from, m.to);
  if (!ether || !kinds) return true;
  // Ether's own: best-effort, as the fold's rating is; the add-on's record above stands either way.
  for (const [id, rating] of rate) await ether.rate(id, rating).catch(() => undefined);
  const starred = merges.filter((m) => shared.get(m.from)?.favorite);
  if (starred.length > 0 && kinds.favorite) {
    await Promise.resolve(kinds.favorite(KIND, [...new Set(starred.map((m) => m.to))], true)).catch(() => undefined);
    await Promise.resolve(kinds.favorite(KIND, starred.map((m) => m.from), false)).catch(() => undefined);
  }
  if (kinds.playlists && kinds.playlistUpdate) {
    const into = new Map(merges.map((m) => [m.from, m.to]));
    const lists = await Promise.resolve(kinds.playlists(KIND)).catch(() => []);
    for (const list of lists) {
      const items = list.items ?? [];
      const at = items.flatMap((id, i) => (into.has(id) ? [i] : []));
      if (at.length === 0 || list.smart) continue;
      const add = [...new Set(at.map((i) => into.get(items[i]!)!))].filter((id) => !items.includes(id));
      const remove = at.map((i) => list.indexes?.[i] ?? i);
      await Promise.resolve(kinds.playlistUpdate(KIND, list.id, { remove, add })).catch(() => undefined);
    }
  }
  return true;
}

/** Requests of one Viewer at once (StashFlow sends several) move once: the later ones wait for the first. */
const moving = new WeakMap<KvService, Map<string, Promise<void>>>();

/**
 * Move this Viewer's history of the ThePornDB Scenes Merged since their last request, at most
 * `PER_REQUEST` (the rest on their next ones). Called before answering each of their StashFlow
 * requests: one KV read when nothing was ever Merged.
 */
export function mergeThePornDBFor(host: Host, viewer: string): Promise<void> {
  let running = moving.get(host.kv);
  if (!running) moving.set(host.kv, (running = new Map()));
  const already = running.get(viewer);
  if (already) return already;
  const work = (async () => {
    const log = await readLog(host.kv);
    if (log.next === 0) return;
    const at = Math.max(await readViewer(host.kv, viewer), log.first);
    if (at >= log.next) return;
    const to = Math.min(log.next, at + PER_REQUEST);
    if (await moveFor(host, viewer, await mergesBetween(host.kv, at, to), true)) await putMakingRoom(host.kv, viewerKey(viewer), String(to));
  })().finally(() => running!.delete(viewer));
  running.set(viewer, work);
  return work;
}

/** When the oldest live chunk falls due to expire, or null when none is kept. */
function expiryAt(log: Log): number | null {
  if (log.next <= log.first) return null;
  const newest = log.newest[String(Math.floor(log.first / CHUNK))];
  return newest === undefined ? 0 : newest + FOLD_MERGE_DAYS * DAY_MS;
}

/** Whether any ThePornDB Scene is left in the Catalogue: one keyset read. */
async function anyThePornDBScene(host: Host): Promise<boolean> {
  const first = (await kindsOf(host).items(KIND, THEPORNDB_PREFIX, 1)).items[0];
  return !!first?.id.startsWith(THEPORNDB_PREFIX);
}

/**
 * The oldest chunk of Merges, all older than `FOLD_MERGE_DAYS`: Viewers who have not moved them have
 * the add-on's record merged alone (a job cannot reach Ether's stores), and the ThePornDB Scenes'
 * items go, unless one holds a Local file again. With the last ThePornDB Scene gone, `HELD_KEY` goes.
 */
async function expireOldest(host: Host, log: Log): Promise<number> {
  const k = Math.floor(log.first / CHUNK);
  const end = (k + 1) * CHUNK;
  const merges = await mergesBetween(host.kv, log.first, Math.min(end, log.next));
  for (const viewer of await viewers(host.kv)) {
    const at = Math.max(await readViewer(host.kv, viewer), log.first);
    if (at >= end || at >= log.next) continue;
    await moveFor(host, viewer, merges.slice(at - log.first), false);
    await putMakingRoom(host.kv, viewerKey(viewer), String(Math.min(end, log.next)));
  }
  const files = new LocalFileStore(host.kv);
  const going: string[] = [];
  for (const m of merges) if ((await files.inLibraryFor(m.from)).length === 0) going.push(m.from);
  if (going.length > 0) await kindsOf(host).delete(KIND, going);
  const first = Math.min(end, log.next);
  const { [String(k)]: _gone, ...newest } = log.newest;
  // A chunk still being filled stays: the next Merge is appended to it.
  if (first === end) await host.kv.delete(chunkKey(k));
  await putMakingRoom(host.kv, LOG_KEY, JSON.stringify({ ...log, first, newest: first === end ? newest : log.newest } satisfies Log));
  if (!(await anyThePornDBScene(host))) await host.kv.delete(HELD_KEY);
  return merges.length;
}

/** The token and StashDB when the walk may run: both keys, ThePornDB's card on, and a ThePornDB Scene held. */
async function bothKeysHolding(host: Host): Promise<{ key: string; stashdb: CatalogueSource } | null> {
  const key = await readThePornDBKey(host);
  if (!key || !(await thePornDBOn(host)) || !(await holdsThePornDBScenes(host))) return null;
  const stashdb = await stashDbBeside(host);
  return stashdb ? { key, stashdb } : null;
}

const scenes = (k: number) => `${n(k)} ThePornDB Scene${k === 1 ? "" : "s"}`;

/** One step of the walk: held items read until one is fetched from ThePornDB. */
async function walkStep(host: Host, now: number, pass: Pass, keys: { key: string; stashdb: CatalogueSource }): Promise<TaskStep> {
  const tpdb = thePornDBFor(host, keys.key);
  for (let i = 0; i < READS_A_STEP; i++) {
    const held = (await kindsOf(host).items(KIND, pass.cursor ?? THEPORNDB_PREFIX, 1)).items[0];
    if (!held?.id.startsWith(THEPORNDB_PREFIX)) {
      await host.kv.put(PASS_KEY, JSON.stringify({ ...pass, done: true } satisfies Pass));
      return { done: true, progress: `Walked the ThePornDB Scenes held: ${scenes(pass.merged)} Merged into StashDB's.` };
    }
    // Merged already: kept hidden for its Viewers.
    if (held.fields?.[LOCAL_FILE_FIELD] === "no") {
      pass = { ...pass, cursor: held.id };
      continue;
    }
    const type = held.fields?.[SCENE_TYPE_FIELD];
    const list: ThePornDBList = typeof type === "string" && type in LIST_OF_TYPE ? LIST_OF_TYPE[type as keyof typeof LIST_OF_TYPE] : "scenes";
    const scene = await thePornDBSceneIn(tpdb, list, held.id.slice(THEPORNDB_PREFIX.length));
    const merged = scene ? await mergeIfStashDBHolds(host, scene, now, keys.stashdb) : false;
    pass = { ...pass, cursor: held.id, merged: pass.merged + (merged ? 1 : 0) };
    await host.kv.put(PASS_KEY, JSON.stringify(pass));
    return { done: false, progress: `Merging ThePornDB Scenes StashDB holds: ${scenes(pass.merged)} so far.`, continueInMs: REQUEST_GAP_MS };
  }
  await host.kv.put(PASS_KEY, JSON.stringify(pass));
  return { done: false, progress: `Merging ThePornDB Scenes StashDB holds: ${scenes(pass.merged)} so far.` };
}

/** One step of the task: an expiry due first, else the walk. */
export async function thePornDBMergeStep(host: Host, now: number): Promise<TaskStep> {
  const log = await readLog(host.kv);
  const due = expiryAt(log);
  if (due !== null && due <= now) {
    const gone = await expireOldest(host, log);
    return { done: false, progress: `Merged ThePornDB Scenes kept for their Viewers: ${scenes(gone)} removed after ${FOLD_MERGE_DAYS} days.` };
  }
  const keys = await bothKeysHolding(host);
  const pass = (await readPass(host)) ?? { v: 1, merged: 0 };
  if (!keys || pass.done) return { done: true, progress: "Nothing to Merge into StashDB's Scenes." };
  try {
    return await walkStep(host, now, pass, keys);
  } catch (caught) {
    if (caught instanceof ThePornDBError && (caught.failure === "paced" || caught.failure === "cooling_down")) {
      return { done: false, progress: "Merging ThePornDB Scenes StashDB holds: waiting for ThePornDB's pace.", continueInMs: Math.max(REQUEST_GAP_MS, caught.retryInMs) };
    }
    const later = stashDbRefused(caught, "Merging ThePornDB Scenes StashDB holds");
    if (later) return later;
    if (caught instanceof ThePornDBError && caught.failure === "key_rejected") return { done: true, failed: true, progress: `Merging ThePornDB Scenes StashDB holds stopped: ThePornDB rejected the API token; check it on ${THEPORNDB_KEY_PLACE}.` };
    throw caught;
  }
}

async function wanted(host: Host, now: number) {
  const due = expiryAt(await readLog(host.kv));
  if (due !== null && due <= now) return UPKEEP;
  // A StashDB key removed: the walk runs again when one is saved.
  if (!(await readApiKey(host))) {
    if (await readPass(host)) await host.kv.delete(PASS_KEY);
    return null;
  }
  if (!(await bothKeysHolding(host))) return null;
  return (await readPass(host))?.done ? null : UPKEEP;
}

/** The walk and the expiry as a task of Background work. */
export const thePornDBMergeTask: Task = {
  id: "theporndb-merge",
  name: "ThePornDB Scenes into StashDB",
  periodMs: DAY_MS,
  wanted,
  nextDueAt: async (host) => expiryAt(await readLog(host.kv)),
  step: (host, now) => thePornDBMergeStep(host, now).catch(stopped("Merging ThePornDB Scenes into StashDB")),
  runNow: async (host, now) => {
    if (await bothKeysHolding(host)) await host.kv.delete(PASS_KEY);
    return (await wanted(host, now)) !== null;
  },
};
