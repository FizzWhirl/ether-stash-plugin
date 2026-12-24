// The adapter's hiding flag (ticket 08): set while some Scene's item is kept but hidden from
// StashFlow's lists (`localFile` "no"): a Local Scene whose only file is Missing, or an item whose
// Viewers' history is still being merged after a fold or a StashDB deletion (`fold-merges.ts`).
// The adapter then leaves such items out (`sceneQuery`'s `hideMissing`); the scan sets it afresh
// at the end of each run (`noteMissing`, missing.ts). A small module of its own, so the catalogue
// job can set it (`deleted.ts`) without importing the scan.
//
// Its value is a stamp of which items are hidden (ticket 27): it changes whenever that set does,
// and StashFlow's lists check their remembered pages against it (`findScenes`' `hiding`), so a
// Scene hidden or shown again while hiding stays on is in or out of the very next list.

import type { KvService } from "../host.ts";
import { fnv1a } from "./store.ts";

export const HIDDEN_KEY = "local/hidden";

/** Item `id` is now hidden: the stamp changes, and the adapter leaves hidden ones out until the next scan says otherwise. */
export async function markHidden(kv: KvService, id: string): Promise<void> {
  const before = await hidingStamp(kv);
  await kv.put(HIDDEN_KEY, fnv1a(`${before}+${id}`).toString(36));
}

/** Hiding is on for exactly these items, or off when there are none; the stamp is rewritten only when the set changed. */
export async function noteHidden(kv: KvService, ids: Iterable<string>): Promise<void> {
  const set = [...new Set(ids)].sort();
  if (set.length === 0) {
    await kv.delete(HIDDEN_KEY);
    return;
  }
  const stamp = fnv1a(set.join("\n")).toString(36);
  if ((await hidingStamp(kv)) !== stamp) await kv.put(HIDDEN_KEY, stamp);
}

/**
 * Whether a query names the hidden items (`localFile` "no", `LOCAL_FILE_FIELD` in `scenes.ts`): to
 * leave them out (the adapter's `hideMissing`) or to count them. Its remembered count then holds only
 * while the stamp is unchanged, as its remembered pages do (`paging.ts`).
 */
export const asksOfHidden = (q: Partial<Record<"facets" | "allFacets" | "excludeFacets", Record<string, string[]>>>): boolean =>
  [q.facets, q.allFacets, q.excludeFacets].some((m) => (m?.localFile ?? []).includes("no"));

/** The stamp of what is hidden, or "" while nothing is (the adapter's lists then hide nothing). */
export async function hidingStamp(kv: KvService): Promise<string> {
  try {
    return (await kv.get(HIDDEN_KEY)) ?? "";
  } catch {
    return "";
  }
}
