// StashDB Scenes written outside the catalogue's walk, as the walk writes them (`job.ts`, `apply`):
// a Viewer's lookup (`stashdb/lookups.ts`) and StashDB's Scene shown in a ThePornDB result's place
// (`theporndb/keep.ts`, `keepStashDbInPlace`).
//
// A Scene is written when What to import keeps it (`keepScene`, by the filters the caller gives) or
// it has a Local file, and not while it is dated after today unless the Owner lists those
// (`readShowUpcoming`): a later fetch of it keeps it once its day has come. Each write states the
// whole item with its Available state and its Local file mark, as Ether replaces every field.

import type { Host } from "../host.ts";
import { withLocalFile } from "../local/file-marks.ts";
import { LocalFileStore } from "../local/store.ts";
import { ReleaseStore } from "../playback/store.ts";
import type { StashScene } from "../stashdb/client.ts";
import { keepScene, type CatalogueFilters } from "./filters.ts";
import { sceneToItem } from "./item.ts";
import { KIND } from "./kind.ts";
import { noteScenePerformers } from "./performer-presence.ts";
import { isUpcoming, readShowUpcoming, todayOf } from "./upcoming.ts";

/** Writes those of these StashDB Scenes the Catalogue keeps; answers their ids. */
export async function keepStashDbScenes(host: Host, given: StashScene[], filters: CatalogueFilters, nowMs: number): Promise<string[]> {
  const kinds = host.kinds;
  if (!kinds) throw new Error("kinds service missing: the manifest must declare the scene kind");
  const scenes = [...new Map(given.filter((s) => !s.deleted).map((s) => [s.id, s])).values()];
  if (scenes.length === 0) return [];
  const local = await new LocalFileStore(host.kv).scenesWithFiles(scenes.map((s) => s.id));
  const showUpcoming = await readShowUpcoming(host);
  const today = todayOf(nowMs);
  const kept = scenes.filter((s) => local.has(s.id) || (keepScene(s, filters) && (showUpcoming || !isUpcoming(s, today))));
  if (kept.length === 0) return [];
  const available = await new ReleaseStore(host).availability(kept.map((s) => s.id));
  const items = kept.map((s) => (local.has(s.id) ? withLocalFile(sceneToItem(s, true, filters)) : sceneToItem(s, available.has(s.id), filters)));
  await kinds.upsert(KIND, items);
  // Hidden Performers named by these Scenes are shown again (`performer-presence.ts`).
  await noteScenePerformers(host, items).catch(() => undefined);
  return kept.map((s) => s.id);
}
