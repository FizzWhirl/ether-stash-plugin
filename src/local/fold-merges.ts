// Folds whose Watch history is still being merged, Viewer by Viewer (`fold.ts`). Ether keeps each
// Viewer's plays and ratings of the Local Scene's item in its own stores, readable only while
// answering that Viewer's request and only while the item exists, so a folded Local Scene's item
// is kept, hidden, until `FOLD_MERGE_DAYS` pass. The list is written by the scan only (a fold, an
// expiry); each Viewer's merged folds are a key of their own, written only for their requests, so
// two Viewers at once never overwrite each other.

import type { KvService } from "../host.ts";
import { kvRecords } from "../kv-records.ts";

const PENDING_KEY = "local/fold-merges";
const mergedKey = (viewer: string) => `local/fold-merged/${viewer}`;

/** How long a folded Local Scene's item is kept for its Viewers to come back. */
export const FOLD_MERGE_DAYS = 30;

/**
 * A fold whose Watch history Viewers may still have to merge: a Local Scene folded into a StashDB
 * Scene (`fold.ts`), or the reverse, a StashDB Scene StashDB deleted whose Local file became a
 * Local Scene (`deleted.ts`, `deleted` set).
 */
export interface PendingMerge {
  /** The Scene whose history leaves (its item kept hidden meanwhile), and the one that takes it. */
  from: string;
  to: string;
  at: number;
  /** StashDB deleted `from`: its versions-menu pick is dropped rather than moved. */
  deleted?: true;
}

const pendingKept = kvRecords<PendingMerge[]>(Array.isArray, () => [], { dropEmpty: true });
const doneKept = kvRecords<string[]>(Array.isArray, () => [], { dropEmpty: true });

/** The moves still to merge. Throws when storage fails, as every read here does: one missed is a Viewer's history left behind. */
export const pendingMerges = (kv: KvService) => pendingKept.read(kv, PENDING_KEY);

/**
 * One move's own key: a Scene can move more than once (folded, back when StashDB deletes the Scene
 * it went to, folded again), and each move is merged for every Viewer.
 */
export const mergeKey = (m: PendingMerge): string => `${m.from}>${m.to}@${m.at}`;

export async function addPendingMerge(kv: KvService, merge: PendingMerge): Promise<void> {
  const key = mergeKey(merge);
  await pendingKept.change(kv, PENDING_KEY, (had) => [...had.filter((m) => mergeKey(m) !== key), merge]);
}

export async function dropPendingMerges(kv: KvService, merges: PendingMerge[]): Promise<void> {
  const gone = new Set(merges.map(mergeKey));
  await pendingKept.change(kv, PENDING_KEY, (had) => had.filter((m) => !gone.has(mergeKey(m))));
  for (const key of await kv.list("local/fold-merged/")) await doneKept.change(kv, key, (had) => had.filter((k) => !gone.has(k)));
}

/** The moves (`mergeKey`) this Viewer's history was merged for. */
export const mergedBy = (kv: KvService, viewer: string) => doneKept.read(kv, mergedKey(viewer));

export async function noteMerged(kv: KvService, viewer: string, merge: PendingMerge): Promise<void> {
  const key = mergeKey(merge);
  await doneKept.change(kv, mergedKey(viewer), (had) => (had.includes(key) ? null : [...had, key]));
}
