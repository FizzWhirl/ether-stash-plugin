// A StashDB key added later (#17, spec "Merge across sources", story 11): a held ThePornDB Scene
// that is surely a StashDB Scene is Merged into it, as a folded Local Scene is (`local/fold.ts`), so
// nothing a Viewer did with it is lost. A Merge cannot be undone, so it is strict; anything less
// leaves the ThePornDB Scene as it is (showing a Scene twice beats Merging two Scenes wrongly).
//
// - **Surely the same** (`strictTwin`): exactly one StashDB Scene Matches it (`stashDbHolds`: the
//   paired Studio, the same day, a Performer in common), the titles agree (case and punctuation
//   aside; "Part 2" is not "Part 1"), and no other held ThePornDB Scene is known to have that same
//   twin (`theporndb/merge/twins/<n>`, every pairing proposed; two for one StashDB Scene: neither).
// - **At once** (`mergeIntoStashDB`): its Local files (and Missing ones still waiting) become the
//   StashDB Scene's; its stored Releases join the StashDB Scene's; the StashDB Scene is written to
//   the Catalogue; the Merge is logged and the redirect noted (`merged.ts`); and only then is the
//   ThePornDB Scene's item hidden from every list (`hiddenFromLists`), so a failure on the way never
//   leaves an item hidden with no Merge to account for it. The hidden item is never deleted: Ether's
//   plays, rating, favourite and playlist entries of it stay.
// - **Redirected:** every read and write of a Merged `tpdb-` id (StashFlow's requests, the stream
//   route, Play) acts on its StashDB twin (`redirected`); a keep never writes a Merged Scene again,
//   and a pHash match on it is its twin's (`local/fingerprint.ts`).
// - **On each Viewer's next StashFlow request** (`mergeThePornDBFor`; Ether's stores are read and
//   written only for the Viewer of a request): their Watch history and rating are merged as a fold's
//   are (`mergeWatched`, `withEther`), each Merge once (the StashDB Scene's record notes it,
//   `mergedFrom`, in the same write), their pick of version moves, an Ether favourite moves to the
//   StashDB Scene, and each playlist holding the ThePornDB Scene holds the StashDB Scene instead (at
//   its end: Ether adds to a playlist only there), re-read just before it is changed.
// - **After `FOLD_MERGE_DAYS`** the log key goes: Viewers who did not come back have the add-on's
//   record merged alone (`expireOldest`); their Ether state stays on the hidden item.
//
// **When.** The task "ThePornDB Scenes into StashDB" runs once after a StashDB key is saved, while a
// ThePornDB token is too (again after a key is removed and saved): it fetches every held ThePornDB
// Scene again (one paced request each) and proposes its twin, then Merges each StashDB Scene
// proposed by exactly one, then clears `HELD_KEY` when no ThePornDB Scene is left shown, which stops
// ThePornDB's sync. Once it has run, ThePornDB's hourly sync Merges a held Scene it fetches that now
// has a strict twin (`mergeIfStrictTwin`).
//
// **Scale.** A ThePornDB-only Catalogue may hold tens of thousands of Scenes StashDB holds too, so
// the log is kept in keys of `LOG_KEY_HOLDS` Merges (`theporndb/merge/log/<n>`), each Viewer keeps
// only how far into it they are (`theporndb/merge/viewer/<id>`), and a request moves at most
// `PER_REQUEST` (one `kinds.state` call, one `kinds.playlists` call). Several instances share the
// storage: nothing here is kept in memory, and a Merge moved twice is moved once (`mergedFrom`).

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
import { hiddenFromLists, kindsOf, LOCAL_FILE_FIELD, withLocalFile } from "../local/scenes.ts";
import { fnv1a, LocalFileStore, matchedScene, type LocalFileRecord } from "../local/store.ts";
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
import { sameTitle, stashDbBeside, stashDbHolds, stashDbRefused } from "./gap-fill.ts";
import { LIST_OF_TYPE, type ThePornDBList } from "./jav-movies.ts";
import { HELD_KEY, holdsThePornDBScenes, keptThePornDBItem } from "./keep.ts";
import { readThePornDBKey, thePornDBFor, thePornDBOn, THEPORNDB_KEY_PLACE } from "./key.ts";
import { mergedInto, noteMergedInto } from "./merged.ts";
import { thePornDBSceneIn } from "./source.ts";

const DAY_MS = 86_400_000;
const PASS_KEY = "theporndb/merge/pass";
const LOG_KEY = "theporndb/merge/log";
const logKey = (k: number) => `${LOG_KEY}/${k}`;
const viewerKey = (viewer: string) => `theporndb/merge/viewer/${viewer}`;
/** Proposed twins, in `TWIN_KEYS` keys by the StashDB Scene's id. */
const TWIN_KEYS = 64;
const twinKey = (k: number) => `theporndb/merge/twins/${k}`;
const twinKeyOf = (to: string) => fnv1a(to) % TWIN_KEYS;
/** Merges a log key holds (~120 bytes each). */
export const LOG_KEY_HOLDS = 200;
/** Merges one Viewer's request moves at most: two ids each in one `kinds.state` call (500 at most). */
export const PER_REQUEST = 100;
/** Held items read in one step before it answers (those already Merged cost no request). */
const READS_A_STEP = 50;
/** Merges one step makes (a StashDB request each). */
const MERGES_A_STEP = 5;

/** One ThePornDB Scene Merged into a StashDB Scene. */
interface Merge {
  from: string;
  to: string;
  at: number;
}

interface Log {
  v: 1;
  /** The first Merge whose log key is kept, and the next Merge's number. */
  first: number;
  next: number;
  /** The time of each kept log key's newest Merge, by its number. */
  newest: Record<string, number>;
}

/** The task's run: propose twins for every held Scene, Merge the twins proposed once, then see whether any ThePornDB Scene is left shown. */
interface Pass {
  v: 1;
  phase: "propose" | "merge" | "held";
  /** The last held item read (propose, held), or the twin key and last StashDB Scene id done (merge). */
  cursor?: string;
  twins?: number;
  merged: number;
  done?: true;
}

const emptyLog = (): Log => ({ v: 1, first: 0, next: 0, newest: {} });
const readLog = async (kv: KvService): Promise<Log> => (await readJSON<Log>(kv, LOG_KEY, (v) => v?.v === 1 && typeof v.next === "number")) ?? emptyLog();
const readLogKey = async (kv: KvService, k: number): Promise<Merge[]> => (await readJSON<Merge[]>(kv, logKey(k), Array.isArray)) ?? [];
const readPass = async (host: Host): Promise<Pass | null> => readJSON<Pass>(host.kv, PASS_KEY, (v) => v?.v === 1 && typeof v.phase === "string");
const readTwins = async (kv: KvService, k: number): Promise<Record<string, string[]>> => (await readJSON<Record<string, string[]>>(kv, twinKey(k), (v) => typeof v === "object" && !Array.isArray(v))) ?? {};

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
  for (let k = Math.floor(from / LOG_KEY_HOLDS); k * LOG_KEY_HOLDS < to; k++) {
    (await readLogKey(kv, k)).forEach((m, i) => {
      const seq = k * LOG_KEY_HOLDS + i;
      if (seq >= from && seq < to) out.push(m);
    });
  }
  return out;
}

async function appendMerge(kv: KvService, merge: Merge): Promise<void> {
  const log = await readLog(kv);
  const k = Math.floor(log.next / LOG_KEY_HOLDS);
  const held = log.next % LOG_KEY_HOLDS === 0 ? [] : await readLogKey(kv, k);
  await putMakingRoom(kv, logKey(k), JSON.stringify([...held, merge]));
  await putMakingRoom(kv, LOG_KEY, JSON.stringify({ ...log, next: log.next + 1, newest: { ...log.newest, [k]: merge.at } } satisfies Log));
}

/**
 * The stamp the adapter's hiding flag counts while Merged ThePornDB Scenes are kept hidden
 * (`local/missing.ts`): it changes with each Merge. None while nothing was ever Merged.
 */
export async function mergedThePornDBHidden(kv: KvService): Promise<string[]> {
  const log = await readLog(kv);
  return log.next > 0 ? [`${THEPORNDB_PREFIX}merged:${log.next}`] : [];
}

/**
 * The StashDB Scene a ThePornDB Scene surely is, or null: exactly one Matches it (`matches`, from
 * `stashDbHolds`) and its title is the same.
 */
export function strictTwin(scene: StashScene, matches: StashScene[] | undefined): StashScene | null {
  const twins = [...new Map((matches ?? []).map((t) => [t.id, t])).values()];
  return twins.length === 1 && sameTitle(scene.title, twins[0]!.title) ? twins[0]! : null;
}

/** Propose `to` as `from`'s twin; answers every held ThePornDB Scene proposed for `to`. */
async function propose(kv: KvService, from: string, to: string): Promise<string[]> {
  const k = twinKeyOf(to);
  const twins = await readTwins(kv, k);
  const froms = twins[to] ?? [];
  if (froms.includes(from)) return froms;
  const next = [...froms, from];
  await putMakingRoom(kv, twinKey(k), JSON.stringify({ ...twins, [to]: next }));
  return next;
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
 * Merge the held ThePornDB Scene `from` into the StashDB Scene `to` (`strictTwin`): its Local files
 * and Releases move, the StashDB Scene is written, the Merge logged and noted, and its item hidden
 * last. Done again after a failure on the way, it finishes what is left. False when nothing is held.
 */
export async function mergeIntoStashDB(host: Host, from: string, to: StashScene, now: number): Promise<boolean> {
  const held = await keptThePornDBItem(host, from);
  if (!held) return false;
  if (!(await mergedInto(host.kv, [from])).has(from)) {
    const files = new LocalFileStore(host.kv);
    for (const r of await files.inLibraryFor(from)) {
      const next = movedRecord(r, from, to);
      if (r.pairedWith) next.pairedWith = movedRecord(r.pairedWith, from, to);
      await files.put(next);
    }
    const releases = new ReleaseStore(host);
    const moving = await releases.get(from);
    if (moving && moving.releases.length > 0) {
      await releases.update(to.id, (kept) => (kept.releases.length === 0 ? moving : { ...kept, releases: joined(kept.releases, moving.releases) }));
    }
    const withFile = (await files.scenesWithFiles([to.id])).size > 0;
    const item = sceneToItem(to, withFile || (await releases.availability([to.id])).has(to.id), await readFilters(host));
    await kindsOf(host).upsert(KIND, [withFile ? withLocalFile(item) : item]);
    // Logged before it is noted (a Merge noted is not Merged again), and both before the item is hidden.
    await appendMerge(host.kv, { from, to: to.id, at: now });
    await noteMergedInto(host.kv, from, to.id);
  }
  await hideMerged(host, held);
  return true;
}

/** A Merged ThePornDB Scene's item hidden, if it is not yet (a failure after its Merge was noted). */
async function hideMerged(host: Host, held: KindItemInput): Promise<void> {
  if (held.fields?.[LOCAL_FILE_FIELD] === "no") return;
  await kindsOf(host).upsert(KIND, [hiddenFromLists(held)]);
  await markHidden(host.kv, held.id);
}

/**
 * A held ThePornDB Scene the sync fetched again: Merged when it has a strict twin no other held
 * Scene was proposed for, once the task has run (before, the task Merges it). Throws when StashDB
 * cannot be asked (`stashDbRefused` tells the caller what to do).
 */
export async function mergeIfStrictTwin(host: Host, scene: StashScene, now: number): Promise<boolean> {
  if ((await mergedInto(host.kv, [scene.id])).has(scene.id)) {
    const held = await keptThePornDBItem(host, scene.id);
    if (held) await hideMerged(host, held);
    return true;
  }
  const twin = strictTwin(scene, (await stashDbHolds(host, [scene], now)).matches.get(scene.id));
  if (!twin) return false;
  const proposed = await propose(host.kv, scene.id, twin.id);
  if (proposed.length !== 1 || !(await readPass(host))?.done) return false;
  return mergeIntoStashDB(host, scene.id, twin, now);
}

/**
 * Move one Viewer's history of these Merges into the StashDB Scenes: the add-on's records, and,
 * when `withEtherStores` (a request of theirs), Ether's plays, ratings, favourites and playlist
 * entries. Each Merge is moved once: the StashDB Scene's record notes it (`mergedFrom`) in the
 * write that moves it. False when Ether could not answer: tried again on their next request.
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
    const before = records[m.to] ?? {};
    if (before.mergedFrom?.includes(m.from)) continue;
    const { mergedFrom: _none, ...moved } = withEther(records[m.from] ?? {}, shared.get(m.from));
    if (Object.keys(moved).length === 0) continue;
    // Ether's state of the StashDB Scene counts once, with its first Merge here.
    const kept = withEther(before, changed.has(m.to) ? undefined : shared.get(m.to));
    const next: Watched = { ...mergeWatched(kept, moved), mergedFrom: [...(before.mergedFrom ?? []), m.from] };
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
  if (kinds.playlists && kinds.playlist && kinds.playlistUpdate) {
    const into = new Map(merges.map((m) => [m.from, m.to]));
    const lists = await Promise.resolve(kinds.playlists(KIND)).catch(() => []);
    for (const listed of lists) {
      if (listed.smart || !(listed.items ?? []).some((id) => into.has(id))) continue;
      // Read again just before the change: another request may have changed it since.
      const list = await Promise.resolve(kinds.playlist(KIND, listed.id)).catch(() => null);
      const items = list?.items ?? [];
      const indexes = list?.indexes ?? [];
      const at = items.flatMap((id, i) => (into.has(id) && indexes[i] !== undefined ? [i] : []));
      if (!list || at.length === 0) continue;
      const add = [...new Set(at.map((i) => into.get(items[i]!)!))].filter((id) => !items.includes(id));
      await Promise.resolve(kinds.playlistUpdate(KIND, list.id, { remove: at.map((i) => indexes[i]!), add })).catch(() => undefined);
    }
  }
  return true;
}

/**
 * Move this Viewer's history of the ThePornDB Scenes Merged since their last request, at most
 * `PER_REQUEST` (the rest on their next ones). Called before answering each of their StashFlow
 * requests: one KV read when nothing was ever Merged. Two requests at once may both move the same
 * Merges: each is moved once (`moveFor`).
 */
export async function mergeThePornDBFor(host: Host, viewer: string, now = Date.now()): Promise<void> {
  const log = await readLog(host.kv);
  if (log.next === 0) return;
  const at = Math.max(await readViewer(host.kv, viewer), log.first);
  if (at >= log.next) return;
  const lease = await takeLease(host.kv, viewer, now);
  if (!lease) return;
  try {
    const to = Math.min(log.next, at + PER_REQUEST);
    if (await moveFor(host, viewer, await mergesBetween(host.kv, at, to), true)) await putMakingRoom(host.kv, viewerKey(viewer), String(to));
  } finally {
    if ((await Promise.resolve(host.kv.get(leaseKey(viewer))).catch(() => null)) === lease) await host.kv.delete(leaseKey(viewer));
  }
}

const leaseKey = (viewer: string) => `theporndb/merge/moving/${viewer}`;
/** How long a request's claim on moving a Viewer's Merges lasts, should it never let go. */
const LEASE_MS = 60_000;

/**
 * Claim the moving of this Viewer's Merges for this request, or null when another request of theirs
 * holds it (it moves them; this one answers without waiting). Written, then read back: of two
 * requests at once, the one whose claim was written last moves (KV has no compare-and-set, so two
 * claims read back each as their own can still both move; each Merge is then still moved once,
 * `mergedFrom`, and a playlist is read again before each change).
 */
async function takeLease(kv: KvService, viewer: string, now: number): Promise<string | null> {
  const held = await Promise.resolve(kv.get(leaseKey(viewer))).catch(() => null);
  if (held && Number(held.split("@")[1]) > now) return null;
  const mine = `${Math.random().toString(36).slice(2)}@${now + LEASE_MS}`;
  await kv.put(leaseKey(viewer), mine);
  return (await kv.get(leaseKey(viewer))) === mine ? mine : null;
}

/** When the oldest kept log key falls due to go, or null when none is kept. */
function expiryAt(log: Log): number | null {
  if (log.next <= log.first) return null;
  const newest = log.newest[String(Math.floor(log.first / LOG_KEY_HOLDS))];
  return newest === undefined ? 0 : newest + FOLD_MERGE_DAYS * DAY_MS;
}

/**
 * The oldest log key, all its Merges older than `FOLD_MERGE_DAYS`: Viewers who have not moved them
 * have the add-on's record merged alone (a job cannot reach Ether's stores), and the key goes. The
 * hidden items stay, with Ether's state of them. Answers how many Merges it held.
 */
async function expireOldest(host: Host, log: Log): Promise<number> {
  const k = Math.floor(log.first / LOG_KEY_HOLDS);
  const end = Math.min((k + 1) * LOG_KEY_HOLDS, log.next);
  const merges = await mergesBetween(host.kv, log.first, end);
  for (const viewer of await viewers(host.kv)) {
    const at = Math.max(await readViewer(host.kv, viewer), log.first);
    if (at >= end) continue;
    await moveFor(host, viewer, merges.slice(at - log.first), false);
    await putMakingRoom(host.kv, viewerKey(viewer), String(end));
  }
  // A log key still being filled stays: the next Merge is added to it.
  const whole = end === (k + 1) * LOG_KEY_HOLDS;
  if (whole) await host.kv.delete(logKey(k));
  const { [String(k)]: _gone, ...newest } = log.newest;
  await putMakingRoom(host.kv, LOG_KEY, JSON.stringify({ ...log, first: end, newest: whole ? newest : log.newest } satisfies Log));
  return merges.length;
}

/** The token and StashDB when the task may run: both keys, ThePornDB's card on, and a ThePornDB Scene held. */
async function bothKeysHolding(host: Host): Promise<{ key: string; stashdb: CatalogueSource } | null> {
  const key = await readThePornDBKey(host);
  if (!key || !(await thePornDBOn(host)) || !(await holdsThePornDBScenes(host))) return null;
  const stashdb = await stashDbBeside(host);
  return stashdb ? { key, stashdb } : null;
}

const scenes = (k: number) => `${n(k)} ThePornDB Scene${k === 1 ? "" : "s"}`;
const savePass = (host: Host, pass: Pass) => host.kv.put(PASS_KEY, JSON.stringify(pass));

/** What the next read of held items found: the end, a held ThePornDB Scene not Merged, or only Merged ones so far. */
type Shown = { end: true } | { item: KindItemInput; cursor: string } | { cursor: string | undefined };

/** The next held ThePornDB item after `cursor` that is not Merged, reading `READS_A_STEP` at most; a Merged one still shown is hidden on the way. */
async function nextShown(host: Host, cursor: string | undefined): Promise<Shown> {
  let at = cursor;
  for (let i = 0; i < READS_A_STEP; i++) {
    const held = (await kindsOf(host).items(KIND, at ?? THEPORNDB_PREFIX, 1)).items[0];
    if (!held?.id.startsWith(THEPORNDB_PREFIX)) return { end: true };
    if (!(await mergedInto(host.kv, [held.id])).has(held.id)) return { item: held, cursor: held.id };
    await hideMerged(host, held);
    at = held.id;
  }
  return { cursor: at };
}

/** Propose: one held Scene fetched again from ThePornDB, and its strict twin proposed. */
async function proposeStep(host: Host, now: number, pass: Pass, keys: { key: string; stashdb: CatalogueSource }): Promise<TaskStep> {
  const shown = await nextShown(host, pass.cursor);
  if ("end" in shown) {
    await savePass(host, { ...pass, phase: "merge", cursor: undefined, twins: 0 });
    return { done: false, progress: "Merging ThePornDB Scenes StashDB holds: every held Scene read." };
  }
  if (!("item" in shown)) {
    await savePass(host, { ...pass, cursor: shown.cursor });
    return { done: false, progress: "Merging ThePornDB Scenes StashDB holds: reading the held Scenes." };
  }
  const { item, cursor } = shown;
  const type = item.fields?.[SCENE_TYPE_FIELD];
  const list: ThePornDBList = typeof type === "string" && type in LIST_OF_TYPE ? LIST_OF_TYPE[type as keyof typeof LIST_OF_TYPE] : "scenes";
  const scene = await thePornDBSceneIn(thePornDBFor(host, keys.key), list, item.id.slice(THEPORNDB_PREFIX.length));
  const twin = scene ? strictTwin(scene, (await stashDbHolds(host, [scene], now, keys.stashdb)).matches.get(scene.id)) : null;
  if (twin) await propose(host.kv, item.id, twin.id);
  await savePass(host, { ...pass, cursor });
  return { done: false, progress: "Merging ThePornDB Scenes StashDB holds: reading the held Scenes.", continueInMs: REQUEST_GAP_MS };
}

/** Merge: the StashDB Scenes proposed by exactly one held Scene, a few a step. */
async function mergeStep(host: Host, now: number, pass: Pass, keys: { key: string; stashdb: CatalogueSource }): Promise<TaskStep> {
  let k = pass.twins ?? 0;
  let after = pass.cursor;
  let merged = pass.merged;
  for (let made = 0; made < MERGES_A_STEP && k < TWIN_KEYS; ) {
    const twins = await readTwins(host.kv, k);
    const next = Object.keys(twins).sort().find((to) => after === undefined || to > after);
    if (next === undefined) {
      k++;
      after = undefined;
      continue;
    }
    after = next;
    const froms = twins[next]!;
    if (froms.length !== 1 || (await mergedInto(host.kv, froms)).size > 0) continue;
    const to = await keys.stashdb.scene(next);
    made++;
    if (to && !to.deleted && (await mergeIntoStashDB(host, froms[0]!, to, now))) merged++;
  }
  if (k >= TWIN_KEYS) await savePass(host, { v: 1, phase: "held", merged });
  else await savePass(host, { ...pass, twins: k, cursor: after, merged });
  return { done: false, progress: `Merging ThePornDB Scenes StashDB holds: ${scenes(merged)} Merged so far.` };
}

/** Held: whether any ThePornDB Scene is left shown; none, and `HELD_KEY` goes, which stops ThePornDB's sync. */
async function heldStep(host: Host, pass: Pass): Promise<TaskStep> {
  const shown = await nextShown(host, pass.cursor);
  if (!("end" in shown) && !("item" in shown)) {
    await savePass(host, { ...pass, cursor: shown.cursor });
    return { done: false, progress: `Merging ThePornDB Scenes StashDB holds: ${scenes(pass.merged)} Merged.` };
  }
  if ("end" in shown) await host.kv.delete(HELD_KEY);
  await savePass(host, { v: 1, phase: "held", merged: pass.merged, done: true });
  return { done: true, progress: `Merged ${scenes(pass.merged)} into StashDB's.` };
}

/** One step of the task: a log key due to go first, else the run. */
export async function thePornDBMergeStep(host: Host, now: number): Promise<TaskStep> {
  const log = await readLog(host.kv);
  const due = expiryAt(log);
  if (due !== null && due <= now) {
    const gone = await expireOldest(host, log);
    return { done: false, progress: `Moved the Watch history of ${scenes(gone)} Merged ${FOLD_MERGE_DAYS} days ago for Viewers who did not come back.` };
  }
  const keys = await bothKeysHolding(host);
  const pass: Pass = (await readPass(host)) ?? { v: 1, phase: "propose", merged: 0 };
  if (!keys || pass.done) return { done: true, progress: "Nothing to Merge into StashDB's Scenes." };
  try {
    if (pass.phase === "propose") return await proposeStep(host, now, pass, keys);
    if (pass.phase === "merge") return await mergeStep(host, now, pass, keys);
    return await heldStep(host, pass);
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
  // A StashDB key removed: the task runs again when one is saved.
  if (!(await readApiKey(host))) {
    if (await readPass(host)) await host.kv.delete(PASS_KEY);
    return null;
  }
  if (!(await bothKeysHolding(host))) return null;
  return (await readPass(host))?.done ? null : UPKEEP;
}

/** The run and the log's expiry as a task of Background work. */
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
