// Photos for a Local Scene's Performers. Its details hold their ids and names only
// (`local/details.ts`), where a StashDB Scene's item carries each photo's id, so StashDB is asked for
// them, as a Studio's logo is (`studioLogos`): the Performers of a page together in one request
// (`PERFORMERS_BY_ID`), each answer remembered a day. A Viewer waits for the
// list meanwhile, so StashDB is given 2 seconds and then left alone for some minutes. A page without
// Local Scenes asks nothing.

import { stashImageId } from "../catalogue/item.ts";
import { isLocalSceneId, sourceOfId } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import { instanceMemory } from "../instance-memory.ts";
import { PERFORMERS_BY_ID, type StashDB } from "../stashdb/client.ts";
import { imageLink } from "./stash-scene.ts";

/** How long a Performer's photo (or having none) is remembered. */
export const PHOTO_TTL_MS = 24 * 60 * 60 * 1000;
/** Requests one answer makes at most: Kodi asks for every Scene at once. The rest are asked for by the next answer. */
const MAX_REQUESTS = 2;
const TIMEOUT_MS = 2_000;
/** How long a Performer StashDB did not answer for is not asked about again. */
const FAILED_TTL_MS = 5 * 60 * 1000;

/** Each Performer's photo link by StashDB id, and until when it stands; null: StashDB has none, or did not answer. */
const photosOf = instanceMemory(() => new Map<string, { until: number; link: string | null }>());

/**
 * Scenes with StashDB's photo for each Performer of a Local Scene that has none. `connect` gives
 * the StashDB client, and is called only when a photo is not remembered. A Performer StashDB could
 * not be asked about is left without a photo, and asked for again after `FAILED_TTL_MS`. Never throws.
 */
export async function withPerformerPhotos<T extends { id: string; performers: { id: string; image_path: string | null }[] }>(host: Host, connect: () => Promise<StashDB>, scenes: T[], now = Date.now()): Promise<T[]> {
  const photos = photosOf(host);
  const wanted = new Set(scenes.filter((s) => isLocalSceneId(s.id)).flatMap((s) => s.performers.filter((p) => !p.image_path && sourceOfId(p.id) === "stashdb").map((p) => p.id)));
  if (wanted.size === 0) return scenes;
  const fresh = (id: string) => (photos.get(id)?.until ?? 0) > now;
  const ask = [...wanted].filter((id) => !fresh(id)).slice(0, MAX_REQUESTS * PERFORMERS_BY_ID);
  if (ask.length > 0) {
    if (photos.size > 5000) photos.clear();
    const db = await connect().catch(() => null);
    const batches = db?.performersById ? Array.from({ length: Math.ceil(ask.length / PERFORMERS_BY_ID) }, (_, i) => ask.slice(i * PERFORMERS_BY_ID, (i + 1) * PERFORMERS_BY_ID)) : [];
    await Promise.all(batches.map(async (batch) => {
      try {
        const found = await db!.performersById!(batch, TIMEOUT_MS);
        batch.forEach((id, k) => photos.set(id, { until: now + PHOTO_TTL_MS, link: imageLink("performer", id, stashImageId(found[k]?.images?.[0]?.url)) }));
      } catch {
        // A photo known from before stays shown.
        for (const id of batch) photos.set(id, { until: now + FAILED_TTL_MS, link: photos.get(id)?.link ?? null });
      }
    }));
  }
  const linkOf = (id: string) => (wanted.has(id) ? (photos.get(id)?.link ?? null) : null);
  return scenes.map((s) => (isLocalSceneId(s.id) ? { ...s, performers: s.performers.map((p) => (p.image_path ? p : { ...p, image_path: linkOf(p.id) })) } : s));
}
