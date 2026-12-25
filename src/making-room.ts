// Room in the add-on's storage for what must not be lost: old Release records are dropped for it,
// since a Scene's Releases can be searched for again. Beside the store that keeps those records
// (`playback/store.ts`), so that what only writes a record of its own (`kv-records.ts`) does not
// import Play.

import type { KvService } from "./host.ts";
import { isQuotaError, StorageFull } from "./storage.ts";

/** Where Release records are kept: 256 keys, `releases/00` to `releases/ff`, each an object by Scene id. */
export const RELEASES = "releases/";

/** What `trim` reads of a Release record. */
interface Droppable {
  releases: readonly unknown[];
  servedAt?: number;
  checkedAt?: number;
  hintedAt?: number;
}

/** When a record was last used: played, searched or hinted (ms). */
const lastUsed = (r: Droppable) => Math.max(r.servedAt ?? 0, r.checkedAt ?? 0, r.hintedAt ?? 0);

/**
 * Drop records from a bucket until its JSON is at most `target` characters: Scenes with nothing
 * found first (cheapest to find again), then the ones used longest ago. `keep` (one id or several)
 * is never dropped.
 * Returns how many were dropped.
 */
export function trim(bucket: Record<string, Droppable>, target: number, keep?: string | ReadonlySet<string>): number {
  let size = JSON.stringify(bucket).length;
  if (size <= target) return 0;
  const order = Object.entries(bucket)
    .filter(([id]) => (typeof keep === "string" ? id !== keep : !keep?.has(id)))
    .sort(([, a], [, b]) => (a.releases.length > 0 ? 1 : 0) - (b.releases.length > 0 ? 1 : 0) || lastUsed(a) - lastUsed(b));
  let dropped = 0;
  for (const [id, record] of order) {
    if (size <= target) break;
    // The record's own text, its key and the comma: close enough to stop at the right place.
    size -= JSON.stringify(record).length + id.length + 4;
    delete bucket[id];
    dropped++;
  }
  return dropped;
}

/** How much `putMakingRoom` frees before trying again. */
export const ROOM_BYTES = 1024 * 1024;

/**
 * Free about `bytes` by halving buckets, starting at a random one so repeated calls spread out.
 * Only called when a put has already failed for quota.
 */
async function shed(kv: KvService, bytes: number): Promise<void> {
  const start = Math.floor(Math.random() * 256);
  let freed = 0;
  for (let i = 0; i < 256 && freed < bytes; i++) {
    const key = RELEASES + ((start + i) % 256).toString(16).padStart(2, "0");
    const raw = await kv.get(key);
    if (!raw) continue;
    const bucket = bucketIn(raw);
    if (trim(bucket, raw.length / 2) === 0) continue;
    const text = JSON.stringify(bucket);
    try {
      await kv.put(key, text);
      freed += raw.length - text.length;
    } catch {
      // A smaller value cannot exceed the quota; a busy store is someone else's write.
    }
  }
}

/** A bucket's records; none in one that cannot be read. */
function bucketIn(raw: string): Record<string, Droppable> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, Droppable>) : {};
  } catch {
    return {};
  }
}

/**
 * Put a value that must not be dropped (a Viewer's own data, the catalogue's state). If storage is
 * full, drop about 1 MiB of old Release records and try once more; then throw `StorageFull`.
 */
export async function putMakingRoom(kv: KvService, key: string, value: string): Promise<void> {
  try {
    await kv.put(key, value);
    return;
  } catch (caught) {
    if (!isQuotaError(caught)) throw caught;
  }
  await shed(kv, ROOM_BYTES);
  try {
    await kv.put(key, value);
  } catch (caught) {
    if (isQuotaError(caught)) throw new StorageFull();
    throw caught;
  }
}
