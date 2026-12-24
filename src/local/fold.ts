// Folding a Local Scene into a StashDB Scene (spec: "Later recognition", stories 55-60; grilling
// decisions 9 and 17; ticket 16). When a Fingerprint match names a StashDB Scene for a Local
// Scene's file, the Local Scene folds into it: every one of its Local files (Missing and Ignored ones
// too, so a return or a restore brings the StashDB Scene back) becomes the StashDB Scene's, the
// Local Scene leaves every list and its edits go (StashDB's details win), each Viewer's Watch
// history is merged into the StashDB Scene's and their remembered version moves across, and the
// fold is noted for the Local library page. A name Match alone never folds (the scan never calls
// this for one).
//
// **Watch history (decision 17).** Per Viewer: plays, O-count and seconds watched are added, the
// last play is the later one and the resume point comes from it, and the StashDB Scene's rating is
// kept (the Local Scene's only when it had none). A Viewer's history is in two places: the add-on's
// record (StashFlow's plays, O-counts, resume points) and Ether's own stores (plays and ratings
// from every Ether app, on the Scene's item). Ether's can be read only while answering that
// Viewer's request, and only while the item exists. So the scan, which has no Viewer, folds the
// files at once and keeps the Local Scene's item, hidden like a Missing one; each Viewer's history
// is merged on their next StashFlow request (`mergeFoldsFor`, before it is answered), reading
// Ether's plays and ratings of both items. After `FOLD_MERGE_DAYS` the item goes, and Viewers who
// did not come back have the add-on's record merged alone (`expireFolds`).
//
// Left as they are: Ether's own play count of the StashDB Scene's item (Ether can only add a play
// now, not set a count; StashFlow shows the merged count), Ether favourites of the Local Scene's
// item, and plays in Ether's own apps of a Viewer who never opens StashFlow within the 30 days.
//
// **When.** The scan folds as soon as a Fingerprint match names a Scene for a Local Scene's file,
// at two moments: when the file is read again, also with new contents at its path or back from
// Missing with them (decision 25), and at the slow relook of every Local Scene by its stored
// fingerprints (`scan.ts`; StashDB gains fingerprints over time).

import type { CatalogueFilters } from "../catalogue/filters.ts";
import { KIND } from "../catalogue/kind.ts";
import { localSceneId } from "../catalogue/scene-id.ts";
import type { Host, KindItemState, KvService } from "../host.ts";
import { putMakingRoom } from "../playback/store.ts";
import type { StashScene } from "../stashdb/client.ts";
import { forgetDeletedSceneVersion, moveVersion } from "../stash/versions.ts";
import { etherStateOf, ViewerState, type EtherState, type Watched } from "../stash/viewer-state.ts";
import { LocalSceneDetailsStore } from "./details.ts";
import { addPendingMerge, dropPendingMerges, FOLD_MERGE_DAYS, mergedBy, mergeKey, noteMerged, pendingMerges, type PendingMerge } from "./fold-merges.ts";
import { markHidden } from "./hidden.ts";
import { hiddenLocalSceneItem, kindsOf, titleOf } from "./scenes.ts";
import { writeSceneWithFile } from "./scene-with-file.ts";
import { localSceneIdOf, LocalFileStore, matchedScene, type LocalFileRecord } from "./store.ts";

const FOLDS_KEY = "local/folds";
/** Folds the page lists, the latest first (Ether draws a table's first 100 rows). */
const FOLDS_KEPT = 100;
const DAY_MS = 86_400_000;

/** One Local Scene folded into a StashDB Scene, for the page. */
export interface Fold {
  /** The Local Scene's id and title. */
  from: string;
  fromTitle: string;
  /** The StashDB Scene's id and title. */
  to: string;
  toTitle: string;
  at: number;
}

export interface FoldList {
  count: number;
  folds: Fold[];
}

export async function readFolds(kv: KvService): Promise<FoldList> {
  try {
    const raw = await kv.get(FOLDS_KEY);
    const value = raw ? (JSON.parse(raw) as FoldList) : null;
    if (value && Array.isArray(value.folds)) return { count: value.count, folds: value.folds };
  } catch {
    // Unreadable: no folds listed.
  }
  return { count: 0, folds: [] };
}

/** Lists a fold on the page. A list that cannot be read leaves it out: the fold is made, and folding again would delete the item its Viewers' history is still on. */
async function noteFold(kv: KvService, fold: Fold): Promise<void> {
  const readable = await Promise.resolve(kv.get(FOLDS_KEY)).then(() => true, () => false);
  if (!readable) return;
  const list = await readFolds(kv);
  await putMakingRoom(kv, FOLDS_KEY, JSON.stringify({ count: list.count + 1, folds: [fold, ...list.folds].slice(0, FOLDS_KEPT) }));
}

/** Two records of one Viewer's history of one Scene as one (decision 17); `kept` is the StashDB Scene's. */
export function mergeWatched(kept: Watched, folded: Watched): Watched {
  const sum = (k: "plays" | "o" | "duration") => (kept[k] ?? 0) + (folded[k] ?? 0);
  const later = (folded.playedAt ?? 0) > (kept.playedAt ?? 0) ? folded : kept;
  const out: Watched = { ...kept, plays: sum("plays"), o: sum("o"), duration: sum("duration") };
  if (later.playedAt !== undefined) out.playedAt = later.playedAt;
  if (later.resume !== undefined) out.resume = later.resume;
  else if (later === folded) delete out.resume;
  if (kept.rating === undefined && folded.rating !== undefined) out.rating = folded.rating;
  const oAt = Math.max(kept.oAt ?? 0, folded.oAt ?? 0);
  if (oAt > 0) out.oAt = oAt;
  return out;
}

/**
 * How much later Ether's stamp of a play may be than the add-on's and still be the same play. Ether
 * stamps a reported play when the report arrives (`Scrobble`, `internal/state/state.go` at
 * 9e06f652a), milliseconds after the add-on's own stamp; a minute leaves room for a slow host. The
 * cost: a real play in another Ether app within the minute keeps this play's resume point, where
 * decision 17 would take the later play's, which Ether does not pass on (`KindItemState` has none).
 */
const OWN_REPORT_MS = 60_000;

/**
 * The add-on's record with Ether's plays and rating of the same item, as StashFlow shows them
 * (`merged`, viewer-state.ts): the higher play count, the later play, Ether's rating when none here.
 */
export function withEther(w: Watched, e: KindItemState | undefined): Watched {
  if (!e) return w;
  const out = { ...w };
  if (e.playCount > (w.plays ?? 0)) out.plays = e.playCount;
  if ((e.lastPlayedAt ?? 0) > (w.playedAt ?? 0)) {
    out.playedAt = e.lastPlayedAt;
    // A later play in another Ether app: the resume point here was of an earlier one. Ether's
    // copy of a play the add-on reported itself is stamped when the report arrives, a moment
    // after the add-on's own: that is the same play, and its resume point stands.
    if ((e.lastPlayedAt ?? 0) - (w.playedAt ?? 0) > OWN_REPORT_MS) delete out.resume;
  }
  if (out.rating === undefined && e.rating && e.rating > 0) out.rating = Math.round(e.rating * 10);
  return out;
}

/** Every Viewer with any Watch history in the add-on (`watch/<viewer>/<hex>`). */
export async function viewers(kv: KvService): Promise<string[]> {
  const out = new Set<string>();
  for (const key of (await kv.list("watch/")) ?? []) {
    const viewer = key.split("/")[1];
    if (viewer) out.add(viewer);
  }
  return [...out];
}

/**
 * Merge one Viewer's history of the fold's Local Scene into the StashDB Scene: the add-on's record,
 * and Ether's plays and ratings when `ether` is given (a request of this Viewer). False when Ether
 * could not answer: tried again on the Viewer's next request.
 */
async function mergeViewer(kv: KvService, viewer: string, m: PendingMerge, ether: EtherState | undefined): Promise<boolean> {
  const shared = new Map<string, KindItemState>();
  if (ether) {
    try {
      for (const st of await ether.state([m.from, m.to])) shared.set(st.id, st);
    } catch {
      return false;
    }
  }
  // The add-on's records only: Ether's are read above and its rating written below, never a play.
  const state = new ViewerState(kv, viewer);
  const folded = withEther((await state.all())[m.from] ?? {}, shared.get(m.from));
  let rated = false;
  const next = await state.update(m.to, (w) => {
    const kept = withEther(w, shared.get(m.to));
    rated = kept.rating !== undefined;
    return mergeWatched(kept, folded);
  });
  await state.update(m.from, () => ({}));
  // The Local Scene's rating, carried to a StashDB Scene the Viewer had not rated, is Ether's too.
  if (ether && !rated && next.rating !== undefined) await ether.rate(m.to, next.rating / 10).catch(() => undefined);
  if (m.deleted) await forgetDeletedSceneVersion(kv, viewer, m.from);
  else await moveVersion(kv, viewer, m.from, m.to);
  return true;
}

/** Requests of one Viewer at once (StashFlow sends several) merge once: the later ones wait for the first. */
const merging = new WeakMap<KvService, Map<string, Promise<void>>>();

/**
 * Merge this Viewer's history of every fold they have not merged yet (`fold-merges.ts`). Called
 * before answering each of their StashFlow requests: one KV read when nothing is pending.
 */
export function mergeFoldsFor(host: Host, viewer: string): Promise<void> {
  let running = merging.get(host.kv);
  if (!running) merging.set(host.kv, (running = new Map()));
  const already = running.get(viewer);
  if (already) return already;
  const work = (async () => {
    const pending = await pendingMerges(host.kv);
    if (pending.length === 0) return;
    const done = new Set(await mergedBy(host.kv, viewer));
    const ether = etherStateOf(host);
    for (const m of pending) {
      if (done.has(mergeKey(m))) continue;
      if (await mergeViewer(host.kv, viewer, m, ether)) await noteMerged(host.kv, viewer, m);
    }
  })().finally(() => running!.delete(viewer));
  running.set(viewer, work);
  return work;
}

/**
 * Folds older than `FOLD_MERGE_DAYS`: Viewers who have not merged have the add-on's record merged
 * alone (a job cannot read Ether's stores), and the Local Scene's item goes. A Scene that is in the
 * library again meanwhile (a Local Scene back when StashDB deleted the Scene it folded into) keeps
 * its item, and its history now is left where it is, not moved into the hidden one. Called by the scan.
 */
export async function expireFolds(host: Host, now: number): Promise<void> {
  const old = (await pendingMerges(host.kv)).filter((m) => now - m.at >= FOLD_MERGE_DAYS * DAY_MS);
  if (old.length === 0) return;
  const everyone = await viewers(host.kv);
  const store = new LocalFileStore(host.kv);
  for (const m of old) {
    if ((await store.forScene(m.from)).length > 0) continue;
    for (const viewer of everyone) {
      if (!(await mergedBy(host.kv, viewer)).includes(mergeKey(m))) await mergeViewer(host.kv, viewer, m, undefined);
    }
    await kindsOf(host).delete(KIND, [m.from]);
  }
  await dropPendingMerges(host.kv, old);
}

/** A record of the Local Scene `localId` as the StashDB Scene `to`'s; any other is left as it is. */
function folded(r: LocalFileRecord, localId: string, to: StashScene): LocalFileRecord {
  if (r.sceneId !== localId) return r;
  const next: LocalFileRecord = { ...r, sceneId: to.id, matched: matchedScene(to) };
  delete next.partOf;
  if (r.state === "unmatched") {
    next.state = "identified";
    next.matchedBy = "fingerprint";
  }
  if (r.was === "unmatched") next.was = "identified";
  return next;
}

/**
 * Fold the Local Scene `localId` into the StashDB Scene `scene` (a Fingerprint match named it).
 * Every record still the Local Scene's becomes the StashDB Scene's. The caller folds before it
 * stores the file that was matched, so the Local Scene's item is never deleted on the way (Ether's
 * plays of it would go with it).
 */
export async function foldLocalScene(host: Host, localId: string, scene: StashScene, filters: CatalogueFilters, now: number): Promise<void> {
  const store = new LocalFileStore(host.kv);
  const detailsStore = new LocalSceneDetailsStore(host.kv);
  // The list the fold is added to below, read before anything moves: were it only then found
  // unreadable, the fold made again would find no record of the Local Scene and delete its item.
  await pendingMerges(host.kv);
  const own = (await store.all()).filter((r) => r.sceneId === localId);
  const details = await detailsStore.get(localId);
  const title = details?.title ?? (own[0] ? titleOf(own[0].path) : localId);
  for (const r of own) {
    const next = folded(r, localId, scene);
    // A file paired as moved keeps the file it was paired with, which an undone pairing restores
    // (`moves.ts`): that one is the StashDB Scene's now too.
    if (r.pairedWith) next.pairedWith = folded(r.pairedWith, localId, scene);
    await store.put(next);
  }
  // The Local Scene's item stays, hidden from every list, until its Viewers' history is merged.
  const first = own.find((r) => localSceneIdOf(r) === localId) ?? own[0];
  if (first) {
    const item = hiddenLocalSceneItem(first, details ?? undefined);
    await kindsOf(host).upsert(KIND, [{ ...item, id: localId, fields: { ...item.fields, stashId: localId } }]);
    await addPendingMerge(host.kv, { from: localId, to: scene.id, at: now });
    await markHidden(host.kv, localId);
  } else await kindsOf(host).delete(KIND, [localId]);
  await detailsStore.delete(localId);
  await writeSceneWithFile(host, scene, filters);
  await noteFold(host.kv, { from: localId, fromTitle: title, to: scene.id, toTitle: scene.title ?? scene.id, at: now });
}
