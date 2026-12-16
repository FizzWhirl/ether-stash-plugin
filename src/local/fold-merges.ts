// Folds whose Watch history is still being merged, Viewer by Viewer (`fold.ts`). Ether keeps each
// Viewer's plays and ratings of the Local Scene's item in its own stores, readable only while
// answering that Viewer's request and only while the item exists, so a folded Local Scene's item
// is kept, hidden, until `FOLD_MERGE_DAYS` pass. The list is written by the scan only (a fold, an
// expiry); each Viewer's merged folds are a key of their own, written only for their requests, so
// two Viewers at once never overwrite each other.

import type { KvService } from "../host.ts";
import { putMakingRoom } from "../playback/store.ts";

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

async function readList<T>(kv: KvService, key: string): Promise<T[]> {
  try {
    const raw = await kv.get(key);
    const value = raw ? (JSON.parse(raw) as unknown) : null;
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

async function writeList(kv: KvService, key: string, list: unknown[]): Promise<void> {
  if (list.length === 0) await kv.delete(key);
  else await putMakingRoom(kv, key, JSON.stringify(list));
}

export const pendingMerges = (kv: KvService) => readList<PendingMerge>(kv, PENDING_KEY);

/**
 * One move's own key: a Scene can move more than once (folded, back when StashDB deletes the Scene
 * it went to, folded again), and each move is merged for every Viewer.
 */
export const mergeKey = (m: PendingMerge): string => `${m.from}>${m.to}@${m.at}`;

export async function addPendingMerge(kv: KvService, merge: PendingMerge): Promise<void> {
  const key = mergeKey(merge);
  await writeList(kv, PENDING_KEY, [...(await pendingMerges(kv)).filter((m) => mergeKey(m) !== key), merge]);
}

export async function dropPendingMerges(kv: KvService, merges: PendingMerge[]): Promise<void> {
  const gone = new Set(merges.map(mergeKey));
  await writeList(kv, PENDING_KEY, (await pendingMerges(kv)).filter((m) => !gone.has(mergeKey(m))));
  for (const key of await kv.list("local/fold-merged/")) {
    const viewer = key.slice("local/fold-merged/".length);
    await writeList(kv, key, (await mergedBy(kv, viewer)).filter((k) => !gone.has(k)));
  }
}

/** The moves (`mergeKey`) this Viewer's history was merged for. */
export const mergedBy = (kv: KvService, viewer: string) => readList<string>(kv, mergedKey(viewer));

export async function noteMerged(kv: KvService, viewer: string, merge: PendingMerge): Promise<void> {
  const list = await mergedBy(kv, viewer);
  const key = mergeKey(merge);
  if (!list.includes(key)) await writeList(kv, mergedKey(viewer), [...list, key]);
}
