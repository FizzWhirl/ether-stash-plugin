// The two item fields that mark Scenes with Local files (`scenes.ts` explains them), apart from the
// Local library's writes so that ThePornDB's keep (`theporndb/keep.ts`) and the Merge mark an item
// without the scan's imports.

import type { KindItemInput } from "../host.ts";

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
