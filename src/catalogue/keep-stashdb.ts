// StashDB Scenes written outside the catalogue's walk, as the walk writes them (`job.ts`, `apply`):
// a Viewer's lookup (`stashdb/lookups.ts`), a Favourite's history (`stashdb/history.ts`), and
// StashDB's Scene shown in a ThePornDB result's place (`theporndb/keep.ts`, `keepStashDbInPlace`).
//
// A Scene is written when What to import keeps it (`keepScene`, by the filters the caller gives:
// `withoutScopeDate` for what is kept whatever its date) or it has a Local file (or a Missing one),
// and not while it is dated after today unless the Owner lists those (`readShowUpcoming`): a later
// fetch of it keeps it once its day has come. One Ether does not take is left out alone; one it
// does not write in time is kept again on its own later (`late-scenes.ts`).

import type { Host } from "../host.ts";
import { LocalFileStore } from "../local/store.ts";
import type { StashScene } from "../stashdb/client.ts";
import { keepScene, type CatalogueFilters } from "./filters.ts";
import { maybeStored } from "./index-held.ts";
import { isUpcoming, readShowUpcoming, todayOf } from "./upcoming.ts";
import { writeScenes } from "./write-scenes.ts";

export { withoutScopeDate } from "./filters.ts";

/** Writes those of these StashDB Scenes the Catalogue keeps; answers the ids written. */
export async function keepStashDbScenes(host: Host, given: StashScene[], filters: CatalogueFilters, nowMs: number): Promise<string[]> {
  const scenes = [...new Map(given.filter((s) => !s.deleted).map((s) => [s.id, s])).values()];
  if (scenes.length === 0) return [];
  const files = new LocalFileStore(host.kv);
  const ids = await maybeStored(host, scenes.map((s) => s.id));
  const local = await files.scenesWithFiles(ids);
  const held = new Set([...local, ...(await files.scenesWithMissing(ids))]);
  const showUpcoming = await readShowUpcoming(host);
  const today = todayOf(nowMs);
  const kept = scenes.filter((s) => held.has(s.id) || (keepScene(s, filters) && (showUpcoming || !isUpcoming(s, today))));
  return (await writeScenes(host, kept, { filters, local, stored: ids })).map((i) => i.id);
}
