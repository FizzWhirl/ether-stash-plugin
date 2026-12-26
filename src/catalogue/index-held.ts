// Which Scenes Ether holds, as the Scene index has it: a mark on their rows (`HELD`), written with every
// Scene's item and taken off with it (`index-writes.ts`). One read by ids, where Ether gives a job none
// (`held-item.ts` reads each id by itself).
//
// The mark can be behind Ether for a moment, or until the index's task puts right what it missed. So
// what is to be done on a "yes" that would lose a Scene is asked of Ether first.

import type { Host, KindBrowseQuery } from "../host.ts";
import { INDEX_SOURCES, sceneIndex } from "../index/scene-index.ts";
import { LOCAL_FILE_FIELD } from "../local/file-marks.ts";
import { missedScenes, readIndexState } from "./index-state.ts";
import { lateScenes } from "./late-scenes.ts";

export const HELD: Record<string, unknown> = { held: "yes" };
const HELD_ONLY = { held: ["yes"] };

/** Those of these Scenes the index has as held in Ether. */
export async function markedHeld(host: Host, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const view = await sceneIndex(host).at();
  return new Set((await view.page({ query: { facets: { stashId: ids, ...HELD_ONLY } }, offset: 0, limit: ids.length })).ids);
}

/** What a row says of a Scene the plugin has something of. */
const HAS_SOMETHING: KindBrowseQuery[] = [{ facets: HELD_ONLY }, { facets: { availability: ["yes"] } }, { facets: { [LOCAL_FILE_FIELD]: ["yes"] } }];

/**
 * Those of these Scenes the plugin's stores may have a Local file or Releases of: for a caller that
 * would ask them of each, a read or two a Scene. The others are, as the index has them, neither
 * held nor Available nor a file's; a Scene's Releases go as it is removed (`scope/removal.ts`). All
 * of them while the index is not filled; and any it does not have, or that a write left out of step.
 *
 * Not for a caller that has just stored one of the two itself: the index hears of it by the item's write.
 */
export async function maybeStored(host: Host, ids: string[]): Promise<string[]> {
  if (ids.length === 0 || (await readIndexState(host)).held !== "in") return ids;
  const view = await sceneIndex(host).at();
  const known = await view.known(ids);
  const sources = Object.fromEntries(INDEX_SOURCES.map((source) => [source, HAS_SOMETHING]));
  const something = await view.page({ query: { facets: { stashId: ids } }, sources, offset: 0, limit: ids.length });
  const asked = new Set([...something.ids, ...(await missedScenes(host)), ...Object.keys(await lateScenes(host.kv))]);
  return ids.filter((id) => !known.has(id) || asked.has(id));
}
