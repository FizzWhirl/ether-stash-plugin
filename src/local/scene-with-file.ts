// A Catalogue Scene written with its Local file (Available, and marked as having one). A ThePornDB
// Scene goes through ThePornDB's keep (`theporndb/keep.ts`), as every other ThePornDB write does:
// its Tags as StashDB's, its Performers paired, its names by id remembered, and the Catalogue noted
// as holding ThePornDB Scenes (`theporndb/held`), so its sync keeps it current. A module of its
// own, so the Local library's writes (`scenes.ts`) need none of ThePornDB's imports.

import type { CatalogueFilters } from "../catalogue/filters.ts";
import { sceneToItem } from "../catalogue/item.ts";
import { KIND } from "../catalogue/kind.ts";
import { isThePornDbId } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import type { StashScene } from "../stashdb/client.ts";
import { keepThePornDBScenes } from "../theporndb/keep.ts";
import { withLocalFile } from "./file-marks.ts";
import { kindsOf } from "./scenes.ts";

/**
 * Write a Catalogue Scene with its Local file. A ThePornDB Scene is written by the keep alone, never
 * as it is: its Tags mapped and `theporndb/held` set. Its look-up asked the keep first
 * (`keepsWithLocalFile`), so the keep refusing it here (Merged or deleted meanwhile) or failing
 * (StashDB not answering for its Tags) throws, and the step is tried again.
 */
export async function writeSceneWithFile(host: Host, scene: StashScene, filters: CatalogueFilters, now = Date.now()): Promise<void> {
  if (isThePornDbId(scene.id)) {
    if ((await keepThePornDBScenes(host, [scene], now, { localFiles: [scene.id] })).written.length > 0) return;
    throw new Error(`ThePornDB's Scene ${scene.id} was not kept: it was Merged or deleted meanwhile`);
  }
  await kindsOf(host).upsert(KIND, [withLocalFile(sceneToItem(scene, true, filters))]);
}
