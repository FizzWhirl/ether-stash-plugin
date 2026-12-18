// A Scene StashDB deletes is not kept for its Local file (spec: "Catalogue import (extended)";
// grilling decision 23; ticket 25). The catalogue sync (`catalogue/job.ts` `apply`) hands over each
// deleted Scene. One that still has a Local file or a Missing one leaves the library and its files
// become Local Scenes, the reverse of a fold (`fold.ts`):
//
// - **One Local Scene per file, as unmatched files are.** A Local Scene's id is its first file's
//   MD5, or for a file identified by its oshash alone its oshash (`localSceneIdOf`, #133), so files
//   with different contents become separate Local Scenes and files with the same contents one. Ticket 16
//   set no rule for several files sharing a Scene beyond the fold, which only goes the other way.
// - **The deleted Scene's details are carried over, Guessed**: title, date, description, Studio,
//   Performers and Tags, each marked Guessed for the owner to confirm. Details already stored for
//   that Local Scene id (the same file was a Local Scene before, with the owner's edits) are kept.
//   A Local Scene's picture is its own (an image beside the video, a frame, a card: `pictures.ts`):
//   it cannot hold StashDB's.
// - **Missing and Ignored files follow too.** A Missing file's record keeps its Missing time, so
//   its wait carries on against the new Local Scene (hidden meanwhile, `hiddenLocalSceneItem`). An
//   Ignored one points at the Local Scene of its own MD5, made only when it is restored (no details
//   are stored for it before); a deleted Scene with only Ignored files is deleted as any other.
// - **Watch history and rating (decision 17)** move to one Local Scene: the one whose file Play
//   chose by default (`bestFirst`: highest resolution, the larger file on a tie; a present file
//   before a Missing one), so plays are not counted twice. As for a fold, the StashDB Scene's item
//   is kept hidden while each Viewer's history is merged on their next StashFlow request
//   (`mergeFoldsFor`), and goes after `FOLD_MERGE_DAYS` (`expireFolds`). The Local Scene, new, has
//   no rating of its own, so the StashDB Scene's moves across.
// - **The versions-menu pick for the deleted Scene is dropped**, with each Viewer's merge (it would
//   name a Release the Local Scene does not have, or a file now another Local Scene's).
//
// StashDB still answers a deleted Scene by id (`deleted: true`), so its details are fetched; a
// fetch that fails throws before anything changes, and the sync tries the page again. A Scene
// StashDB does not know at all becomes Local Scenes with their file names as titles.

import type { CatalogueFilters } from "../catalogue/filters.ts";
import { sceneToItem, SCENE_LEVEL } from "../catalogue/item.ts";
import { KIND } from "../catalogue/kind.ts";
import type { Host, KindItemInput } from "../host.ts";
import type { StashDB, StashScene } from "../stashdb/client.ts";
import { catalogueSources } from "../catalogue/sources.ts";
import { LocalSceneDetailsStore, type Guess, type LocalSceneDetails } from "./details.ts";
import { addPendingMerge } from "./fold-merges.ts";
import { markHidden } from "./hidden.ts";
import { bestFirst } from "./pictures.ts";
import { guessedDetails, kindsOf, LOCAL_FILE_FIELD, writeLocalScene } from "./scenes.ts";
import { localSceneIdOf, LocalFileStore, type LocalFileRecord } from "./store.ts";

/** A deleted StashDB Scene's details, as a Local Scene's, every one filled marked Guessed. */
export function detailsOf(scene: StashScene): LocalSceneDetails {
  const guessed: Guess[] = ["title"];
  const out: LocalSceneDetails = { title: scene.title?.trim() || "Untitled scene", performers: [], guessed };
  const date = scene.release_date ?? scene.production_date;
  if (date) (out.date = date), guessed.push("date");
  if (scene.details?.trim()) (out.details = scene.details.trim()), guessed.push("details");
  if (scene.studio) (out.studio = { id: scene.studio.id, name: scene.studio.name }), guessed.push("studio");
  out.performers = scene.performers.map((p) => ({ id: p.performer.id, name: p.performer.name }));
  if (out.performers.length > 0) guessed.push("performers");
  if (scene.tags.length > 0) (out.tags = scene.tags.map((t) => ({ id: t.id, name: t.name }))), guessed.push("tags");
  return out;
}

/** A record of the deleted Scene `from` as the Local Scene of its own contents; any other is left as it is. */
function unfolded(r: LocalFileRecord, from: string): LocalFileRecord {
  const id = r.sceneId === from ? localSceneIdOf(r) : null;
  if (!id) return r;
  const next: LocalFileRecord = { ...r, sceneId: id };
  delete next.matchedBy;
  delete next.matched;
  if (r.state === "identified") next.state = "unmatched";
  if (r.was === "identified") next.was = "unmatched";
  return next;
}

/** The deleted Scene's item, kept out of every list (`localFile` "no") while its Viewers' history moves. */
function hiddenItem(id: string, scene: StashScene | null, filters: CatalogueFilters): KindItemInput {
  const item: KindItemInput = scene ? sceneToItem(scene, false, filters) : { id, level: SCENE_LEVEL, playable: true, title: id, fields: { stashId: id } };
  return { ...item, fields: { ...(item.fields ?? {}), availability: "no", [LOCAL_FILE_FIELD]: "no" } };
}

/** Files as Play would choose among them: present ones first, then Missing ones, each best first (`bestFirst`). */
const presentThenMissing = (files: LocalFileRecord[]): LocalFileRecord[] => [
  ...bestFirst(files.filter((r) => r.state === "unmatched")),
  ...bestFirst(files.filter((r) => r.state === "missing")),
];

/**
 * The StashDB Scenes `ids`, deleted by StashDB: each one's files become Local Scenes (above), and
 * one that had a Local file or a Missing one is kept hidden while its Viewers' history moves. Returns
 * those kept; the caller deletes the rest as any deleted Scene. StashDB failing throws before any change.
 */
export async function deletedScenesLeave(host: Host, db: StashDB, ids: string[], filters: CatalogueFilters, now: number): Promise<Set<string>> {
  const kept = new Set<string>();
  if (ids.length === 0) return kept;
  const store = new LocalFileStore(host.kv);
  const wanted = new Set(ids);
  const bySceneId = new Map<string, LocalFileRecord[]>();
  for (const r of await store.all()) if (r.sceneId && wanted.has(r.sceneId)) bySceneId.set(r.sceneId, [...(bySceneId.get(r.sceneId) ?? []), r]);
  if (bySceneId.size === 0) return kept;
  // Details are fetched only for a Scene whose files make a Local Scene: Ignored files alone make none.
  const scenes = new Map<string, StashScene | null>();
  for (const [id, own] of bySceneId) if (own.some((r) => r.state !== "ignored" && r.state !== "set-aside")) scenes.set(id, await catalogueSources({ stashdb: db }).scene(id));
  const detailsStore = new LocalSceneDetailsStore(host.kv);
  for (const [id, own] of bySceneId) {
    const scene = scenes.get(id) ?? null;
    const groups = new Map<string, LocalFileRecord[]>();
    for (const r of own) {
      // Its contents not read yet: forgotten, so the next scan reads the file afresh as a new one.
      if (!localSceneIdOf(r)) {
        await store.remove(r.root, r.path);
        continue;
      }
      const next = unfolded(r, id);
      if (r.pairedWith) next.pairedWith = unfolded(r.pairedWith, id);
      await store.put(next);
      groups.set(next.sceneId!, [...(groups.get(next.sceneId!) ?? []), next]);
    }
    const shown: LocalFileRecord[] = [];
    for (const [localId, files] of groups) {
      // An Ignored-only group makes no Local Scene now (its records point at it, for a restore).
      const first = presentThenMissing(files)[0];
      if (!first) continue;
      if (!(await detailsStore.get(localId))) await detailsStore.put(localId, scene ? detailsOf(scene) : guessedDetails(files[0]!.path, { performers: [] }));
      await writeLocalScene(host, first, { hidden: first.state === "missing" });
      shown.push(first);
    }
    const heir = presentThenMissing(shown)[0];
    if (!heir) continue;
    await kindsOf(host).upsert(KIND, [hiddenItem(id, scene, filters)]);
    await addPendingMerge(host.kv, { from: id, to: heir.sceneId!, at: now, deleted: true });
    await markHidden(host.kv, id);
    kept.add(id);
  }
  return kept;
}
