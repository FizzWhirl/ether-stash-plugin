// A StashDB key added later (#17, spec "Merge across sources", story 11): a held ThePornDB Scene
// that is surely a StashDB Scene is Merged into it, as a folded Local Scene is (`local/fold.ts`), so
// nothing a Viewer did with it is lost. A Merge cannot be undone, so it is strict; anything less
// leaves the ThePornDB Scene as it is (showing a Scene twice beats Merging two Scenes wrongly).
//
// - **Surely the same** (`strictTwin`): exactly one StashDB Scene Matches it (`stashDbHolds`: the
//   paired Studio, the same day, a Performer in common), both name Performers (an equal title alone
//   is not enough: two "Compilation" Scenes with none stay apart), the titles agree (case and
//   punctuation aside; "Part 2" is not "Part 1"), and no other held ThePornDB Scene is known to have
//   that same twin (`theporndb/merge/twins/<n>`, every pairing proposed; two for one: neither).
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
//   `mergedFrom`, in the write that moves it, the record re-read just before), their pick of version
//   moves, an Ether favourite moves to the StashDB Scene (the ThePornDB Scene's is taken off only
//   once that is done), and each playlist holding the ThePornDB Scene gets the StashDB Scene at its
//   end (Ether adds only there). The ThePornDB entry stays where it is: Ether removes only by
//   position, which a playlist changed meanwhile would make the wrong entry, and Play of it plays
//   the StashDB Scene. Ether's state written on the hidden item after the move (from Ether's own
//   apps) stays there: StashFlow's writes and Play are redirected, Ether's own are not.
// - **After `FOLD_MERGE_DAYS`** the log key goes: Viewers who did not come back have the add-on's
//   record merged alone (`expireOldest`); their Ether state stays on the hidden item.
//
// **When.** The task "ThePornDB Scenes into StashDB" runs once after a StashDB key is saved, while a
// ThePornDB token is too (again after a key is removed and saved): it fetches every held ThePornDB
// Scene again (one paced request each) and proposes its twin, then Merges each StashDB Scene
// proposed by exactly one, then clears `HELD_KEY` when no ThePornDB Scene is left shown, which stops
// ThePornDB's sync. ThePornDB's hourly sync notes a held Scene it fetches that now has a strict twin
// (`noteStrictTwin`, a key of that Scene's own); the task, wanted while one is noted, Merges it.
//
// **One writer.** Only the task writes the twins, the log and the redirects; the sync writes only
// its notes. Run now can step a task beside Background work (`work/claim.ts`), so the task and the
// sync also take turns (`turns.ts`): neither steps while the other's step is under way.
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
import { endTurn, takeTurn, TURN_WAIT_MS } from "./turns.ts";

const DAY_MS = 86_400_000;
const PASS_KEY = "theporndb/merge/pass";
const LOG_KEY = "theporndb/merge/log";
/** The first Merge whose log key is kept: the expiry's own key, so a Merge logged never undoes it. */
const FIRST_KEY = "theporndb/merge/first";
/** A held Scene ThePornDB's sync found a strict twin for, by its id: the StashDB Scene's id. */
const CANDIDATE_PREFIX = "theporndb/merge/candidate/";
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
  /** The first Merge whose log key is kept (`FIRST_KEY`), and the next Merge's number. */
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
async function readLog(kv: KvService): Promise<Log> {
  const [log, first] = await Promise.all([readJSON<Log>(kv, LOG_KEY, (v) => v?.v === 1 && typeof v.next === "number"), kv.get(FIRST_KEY)]);
  return { ...(log ?? emptyLog()), first: Number(first ?? 0) || 0 };
}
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
  const { first: _expiry, ...mine } = log;
  await putMakingRoom(kv, LOG_KEY, JSON.stringify({ ...mine, next: log.next + 1, newest: { ...log.newest, [k]: merge.at } }));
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
 * `stashDbHolds`), both name Performers (so one is in common), and its title is the same.
 */
export function strictTwin(scene: StashScene, matches: StashScene[] | undefined): StashScene | null {
  const twins = [...new Map((matches ?? []).map((t) => [t.id, t])).values()];
  const twin = twins.length === 1 ? twins[0]! : null;
  if (!twin || scene.performers.length === 0 || twin.performers.length === 0) return null;
  return sameTitle(scene.title, twin.title) ? twin : null;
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
 * A held ThePornDB Scene the sync fetched again: true when it is Merged (the sync leaves it); when it
 * has a strict twin, it is noted for the task to Merge (`CANDIDATE_PREFIX`), its only write. Throws
 * when StashDB cannot be asked (`stashDbRefused` tells the caller what to do).
 */
export async function noteStrictTwin(host: Host, scene: StashScene, now: number): Promise<boolean> {
  if ((await mergedInto(host.kv, [scene.id])).has(scene.id)) return true;
  const twin = strictTwin(scene, (await stashDbHolds(host, [scene], now)).matches.get(scene.id));
  if (twin) await host.kv.put(`${CANDIDATE_PREFIX}${scene.id}`, twin.id);
  return false;
}

/** Ether's answer, or null when it failed (thrown at once or later). */
const asked = <T>(call: () => T | Promise<T>): Promise<T | null> => Promise.resolve().then(call).catch(() => null);
/** Whether Ether did it. */
const tried = (call: () => unknown): Promise<boolean> => Promise.resolve().then(call).then(() => true, () => false);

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
  const records = await state.records(merges.map((m) => m.from));
  // Each StashDB Scene's record is changed as it is when written (`amend` reads it just before), so
  // a play of it meanwhile is kept; the ThePornDB Scene's record is left as it is.
  const changes = new Map<string, (w: Watched) => Watched>();
  const rate = new Map<string, number>();
  for (const m of merges) {
    const { mergedFrom: _none, ...moved } = withEther(records[m.from] ?? {}, shared.get(m.from));
    if (Object.keys(moved).length === 0) continue;
    // Ether's state of the StashDB Scene counts once, with its first Merge here.
    const first = !changes.has(m.to);
    const earlier = changes.get(m.to) ?? ((w: Watched) => w);
    changes.set(m.to, (w) => {
      const before = earlier(w);
      if (before.mergedFrom?.includes(m.from)) return before;
      const kept = withEther(before, first ? shared.get(m.to) : undefined);
      const next: Watched = { ...mergeWatched(kept, moved), mergedFrom: [...(before.mergedFrom ?? []), m.from] };
      if (ether && kept.rating === undefined && next.rating !== undefined) rate.set(m.to, next.rating / 10);
      return next;
    });
  }
  await state.amend(changes);
  for (const m of merges) await moveVersion(host.kv, viewer, m.from, m.to);
  if (!ether || !kinds) return true;
  // Ether's own: a rating best-effort, as the fold's is; the add-on's record above stands either way.
  for (const [id, rating] of rate) await ether.rate(id, rating).catch(() => undefined);
  const starred = merges.filter((m) => shared.get(m.from)?.favorite);
  if (starred.length > 0 && kinds.favorite) {
    // The ThePornDB Scene stays a favourite until the StashDB Scene is one.
    if (await tried(() => kinds.favorite!(KIND, [...new Set(starred.map((m) => m.to))], true))) await tried(() => kinds.favorite!(KIND, starred.map((m) => m.from), false));
  }
  if (kinds.playlists && kinds.playlist && kinds.playlistUpdate) {
    // Added to, never taken from (see the top); a failure is tried again on the next request.
    const into = new Map(merges.map((m) => [m.from, m.to]));
    const lists = await asked(() => kinds.playlists!(KIND));
    if (!lists) return false;
    for (const listed of lists) {
      if (listed.smart || !(listed.items ?? []).some((id) => into.has(id))) continue;
      const list = await asked(() => kinds.playlist!(KIND, listed.id));
      if (!list) return false;
      const items = list.items ?? [];
      const add = [...new Set(items.flatMap((id) => (into.has(id) ? [into.get(id)!] : [])))].filter((id) => !items.includes(id));
      if (add.length === 0) continue;
      if (!(await tried(() => kinds.playlistUpdate!(KIND, list.id, { add })))) return false;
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
 * `mergedFrom`, and a playlist gets the StashDB Scene only when it is not there).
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
  // Its own key only: the log is the Merges' (a log key still being filled stays: the next Merge is added to it).
  await putMakingRoom(host.kv, FIRST_KEY, String(end));
  if (end === (k + 1) * LOG_KEY_HOLDS) await host.kv.delete(logKey(k));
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

/** After the run: the held Scenes ThePornDB's sync noted, each Merged when it is its twin's only proposer. */
async function noticedStep(host: Host, now: number, pass: Pass, keys: { key: string; stashdb: CatalogueSource }): Promise<TaskStep> {
  const noted = (await host.kv.list(CANDIDATE_PREFIX)).slice(0, MERGES_A_STEP);
  if (noted.length === 0) return { done: true, progress: "Nothing to Merge into StashDB's Scenes." };
  let merged = 0;
  for (const key of noted) {
    const from = key.slice(CANDIDATE_PREFIX.length);
    const to = await host.kv.get(key);
    if (to && !(await mergedInto(host.kv, [from])).has(from) && (await propose(host.kv, from, to)).length === 1) {
      const twin = await keys.stashdb.scene(to);
      if (twin && !twin.deleted && (await mergeIntoStashDB(host, from, twin, now))) merged++;
    }
    await host.kv.delete(key);
  }
  // A Merge made: whether any ThePornDB Scene is left shown is asked again.
  if (merged > 0) await savePass(host, { v: 1, phase: "held", merged: pass.merged + merged });
  return { done: false, progress: `Merging ThePornDB Scenes StashDB holds: ${scenes(merged)} the sync found Merged.` };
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

/** One step of the task, never beside a step of ThePornDB's sync (`turns.ts`). */
export async function thePornDBMergeStep(host: Host, now: number): Promise<TaskStep> {
  if (!(await takeTurn(host, "merge", now))) return { done: false, progress: "Merging ThePornDB Scenes StashDB holds: waiting for ThePornDB's sync.", continueInMs: TURN_WAIT_MS };
  try {
    return await mergeTaskStep(host, now);
  } finally {
    await endTurn(host, "merge");
  }
}

/** A log key due to go first, else the run, else what the sync noted. */
async function mergeTaskStep(host: Host, now: number): Promise<TaskStep> {
  const log = await readLog(host.kv);
  const due = expiryAt(log);
  if (due !== null && due <= now) {
    const gone = await expireOldest(host, log);
    return { done: false, progress: `Moved the Watch history of ${scenes(gone)} Merged ${FOLD_MERGE_DAYS} days ago for Viewers who did not come back.` };
  }
  const keys = await bothKeysHolding(host);
  const pass: Pass = (await readPass(host)) ?? { v: 1, phase: "propose", merged: 0 };
  if (!keys) return { done: true, progress: "Nothing to Merge into StashDB's Scenes." };
  try {
    if (pass.done) return await noticedStep(host, now, pass, keys);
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
  if (!(await readPass(host))?.done) return UPKEEP;
  return (await host.kv.list(CANDIDATE_PREFIX)).length > 0 ? UPKEEP : null;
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
