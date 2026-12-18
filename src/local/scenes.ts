// Local Scenes (spec: "Local Scenes"; grilling decisions 3, 14, 20): a valid video in the owner's
// folders that matches no StashDB Scene becomes a Scene of its own, an item of the same `scene`
// kind, so Ether's filters, search, Rules and per-Viewer visibility apply to it unchanged.
//
// **Its id** is `local-` and its first Local file's MD5 (`catalogue/scene-id.ts`), and the item's
// `stashId` field holds it too: the adapter reads every Scene back by that field. **Its details**
// are its file name as a title, the date, Studio and Performers auto fill read from its path
// (`auto-fill.ts`, each marked Guessed, `details.ts`), and its probed length. A Studio or
// Performer is always a Catalogue record (decision 19); with none found it has none.
//
// **Two item fields** mark Scenes with Local files (installed forever, so fixed here, ticket 05):
// `localFile` "yes" on every Scene with a Local file, a StashDB Scene or a Local Scene, and
// `localScene` "yes" on Local Scenes. Each is left out, not "no", on every other Scene: Ether keeps a
// row per field value, and a million StashDB Scenes would each pay one for nothing. Ether replaces
// every field on a write, so whoever writes a Scene with a Local file passes it through
// `withLocalFile`.

import type { CatalogueFilters } from "../catalogue/filters.ts";
import { fitSummary, ITEM_SHAPE, LENGTH_MINUTES_FIELD, PERFORMER_IDS_SHAPE, releasedAt, SCENE_LEVEL, sceneToItem } from "../catalogue/item.ts";
import { KIND } from "../catalogue/kind.ts";
import { isThePornDbId, localSceneId } from "../catalogue/scene-id.ts";
import type { Host, KindItemInput, KindsService } from "../host.ts";
import type { StashScene } from "../stashdb/client.ts";
import { rememberNames as rememberThePornDBNames } from "../theporndb/keep.ts";
import type { Filled } from "./auto-fill.ts";
import { GUESS_LABEL, GUESSED_FIELD, LocalSceneDetailsStore, type Guess, type LocalSceneDetails } from "./details.ts";
import { pictureStamp } from "./frames.ts";
import { nameOf } from "./identify.ts";
import { localSceneIdOf, type LocalFileRecord } from "./store.ts";

/** "yes" on a Scene with at least one Local file (Available, and the console's filter). */
export const LOCAL_FILE_FIELD = "localFile";
/** "yes" on a Local Scene: the Unmatched Group, and the console's filter. */
export const LOCAL_SCENE_FIELD = "localScene";

/** The item with its Local-file marks: Available, and "has a Local file". */
export function withLocalFile(item: KindItemInput): KindItemInput {
  return { ...item, fields: { ...(item.fields ?? {}), availability: "yes", [LOCAL_FILE_FIELD]: "yes" } };
}

/**
 * The item kept, with its id and Ether's state of it, but hidden from StashFlow's lists: not
 * Available, and `localFile` "no", which the adapter leaves out of every list while hiding is on
 * (`sceneQuery`'s `hideMissing`, `hidden.ts`).
 */
export function hiddenFromLists(item: KindItemInput): KindItemInput {
  return { ...item, fields: { ...(item.fields ?? {}), availability: "no", [LOCAL_FILE_FIELD]: "no" } };
}

/** A Local Scene whose only file is Missing (ticket 08): kept, with its id, history and details, but hidden (`hiddenFromLists`). */
export function hiddenLocalSceneItem(file: LocalFileRecord, details?: LocalSceneDetails): KindItemInput {
  return hiddenFromLists(localSceneItem(file, details ?? undefined));
}

/** A file name as a title: no folders or extension, its `.` and `_` separators as spaces. */
export function titleOf(path: string): string {
  const title = nameOf(path).replace(/[._]+/g, " ").replace(/\s+/g, " ").trim();
  return title || "Untitled scene";
}

/** A new Local Scene's details: its file name as a title and what auto fill found, each one Guessed. */
export function guessedDetails(path: string, filled: Filled): LocalSceneDetails {
  const guessed: Guess[] = ["title"];
  if (filled.date) guessed.push("date");
  if (filled.studio) guessed.push("studio");
  if (filled.performers.length > 0) guessed.push("performers");
  return {
    title: titleOf(path),
    ...(filled.date ? { date: filled.date } : {}),
    ...(filled.studio ? { studio: filled.studio } : {}),
    performers: filled.performers,
    guessed,
  };
}

/** A Local Scene's item, from its first Local file and its details. */
export function localSceneItem(file: LocalFileRecord, details: LocalSceneDetails = guessedDetails(file.path, { performers: [] }), picture?: string): KindItemInput {
  const id = file.sceneId ?? localSceneIdOf(file) ?? localSceneId("");
  const fields: Record<string, unknown> = { stashId: id, [LOCAL_SCENE_FIELD]: "yes" };
  const duration = Math.round(file.probe?.durationSec ?? 0);
  if (duration > 0) {
    fields.duration = duration;
    fields[LENGTH_MINUTES_FIELD] = Math.floor(duration / 60);
  }
  if (details.studio) fields.studio = details.studio.name;
  if (details.performers.length > 0) {
    const people = details.performers.map((p) => ({ name: p.name }));
    fields.performers = people;
    fields.featured = people;
    if (ITEM_SHAPE >= PERFORMER_IDS_SHAPE) fields.performerIds = details.performers.map((p) => p.id);
  }
  if (details.tags && details.tags.length > 0) fields.tags = details.tags.map((t) => t.name);
  // As a StashDB Scene's (`sceneToItem`), for StashFlow's count filters and sorts (#141).
  fields.performerCount = details.performers.length;
  fields.tagCount = details.tags?.length ?? 0;
  if (details.guessed.length > 0) fields[GUESSED_FIELD] = details.guessed.map((g) => GUESS_LABEL[g]);
  const item: KindItemInput = {
    id,
    level: SCENE_LEVEL,
    // Ether asks the resolver only for a playable item.
    playable: true,
    title: details.title,
    fields,
    // StashFlow's Studio and Performers, by their StashDB ids (`toStashScene`).
    hints: {
      ...(details.date ? { date: details.date } : {}),
      // What its picture is (`pictureStamp`): its link in StashFlow changes with it.
      ...(picture ? { picture } : {}),
      stash: {
        studio: details.studio ?? null,
        performers: details.performers,
        urls: [],
        director: null,
        ...(details.editedAt ? { updatedAt: new Date(details.editedAt).toISOString() } : {}),
      },
    },
    // When it came: StashFlow's `created_at` (`sceneTime`, `stash/scenes.ts`), which it needs set.
    etag: new Date(file.seenAt).toISOString(),
  };
  if (details.details?.trim()) item.summary = fitSummary(details.details.trim());
  const released = releasedAt(details.date ?? null);
  if (released !== undefined) {
    item.released = released;
    item.year = new Date(released * 1000).getUTCFullYear();
  }
  return withLocalFile(item);
}

/** Ether's kinds service, which the manifest's `scene` kind brings: missing, it fails loudly (`host.ts`). */
export function kindsOf(host: Host): KindsService {
  if (!host.kinds) throw new Error("kinds service missing: the manifest must declare the scene kind");
  return host.kinds;
}

/**
 * Write a Catalogue Scene with its Local file: Available, and marked as having one. A ThePornDB
 * Scene's Studio and Performer names are remembered, for StashFlow (`theporndb/keep.ts`).
 */
export async function writeSceneWithFile(host: Host, scene: StashScene, filters: CatalogueFilters): Promise<void> {
  await kindsOf(host).upsert(KIND, [withLocalFile(sceneToItem(scene, true, filters))]);
  if (isThePornDbId(scene.id)) await rememberThePornDBNames(host, [scene]);
}

/**
 * Write a Local Scene from its first Local file and its details (read from the store when not
 * given); `hidden` when that file is Missing (ticket 08).
 */
export async function writeLocalScene(host: Host, file: LocalFileRecord, options: { details?: LocalSceneDetails; hidden?: boolean } = {}): Promise<void> {
  const id = file.sceneId ?? localSceneIdOf(file) ?? localSceneId("");
  const details = options.details ?? (await new LocalSceneDetailsStore(host.kv).get(id)) ?? undefined;
  await kindsOf(host).upsert(KIND, [options.hidden ? hiddenLocalSceneItem(file, details) : localSceneItem(file, details, await pictureStamp(host, id))]);
}
