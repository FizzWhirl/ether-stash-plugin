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
 * Write a Catalogue Scene with its Local file. A ThePornDB Scene the keep cannot write now (StashDB
 * not answering for its Tags) is written as it is, so the file is not lost; ThePornDB's sync keeps
 * it again.
 */
export async function writeSceneWithFile(host: Host, scene: StashScene, filters: CatalogueFilters, now = Date.now()): Promise<void> {
  if (isThePornDbId(scene.id)) {
    try {
      if ((await keepThePornDBScenes(host, [scene], now, { localFiles: [scene.id] })).written.length > 0) return;
    } catch {
      // Written below as it is.
    }
  }
  await kindsOf(host).upsert(KIND, [withLocalFile(sceneToItem(scene, true, filters))]);
}
