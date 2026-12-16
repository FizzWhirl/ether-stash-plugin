// A Viewer's chosen version of a Scene (local library ticket 11, grilling decision 16): the Local
// file or Release a Viewer last picked in StashFlow's versions menu plays for that Viewer next
// time, and nobody else's Play changes. A VR Scene's Direct names a first choice for every Viewer,
// Kodi included (`directVersion`): Ether v0.3.30 leaves a Release it reads as 3D out of a Play that
// names none.
//
// **Where the choice is seen:** a menu link (`stream.m3u8?resolution=…`) comes through the adapter's
// stream route, which knows the Viewer (`X-Ether-Viewer`); the resolver does not. So the route
// remembers the choice, and the Viewer's own Play carries it as the ticket's `source`: FindScene
// mints the Scene's stream with it, and the route adds it when StashFlow plays the route itself.
//
// **A choice no longer offered is ignored**: a Local file no longer the Scene's, a Release Ether
// failed or no longer stored. Picking another version replaces the choice. Otherwise a
// pick stays (grilling decision 24): Ether tells the add-on nothing when a named source fails to
// open. **A pick that fails falls back** on the ticket FindScene mints (`fallback: true`,
// ether#895): Ether tries the other versions. Minted during an adapter request, the ticket is served
// under the adapter's own mount (`/stash/.ether-media/…`, Ether v0.4.1-beta.2), so a proxy that
// passes `/stash` passes it. The stream route's own `media` reply has no such
// option, so a pick it names opens alone, as a menu link does.
//
// Stored as 16 keys per Viewer (`versions/<viewer>/<hex>`, by FNV of the Scene id), each at most
// `CHOICES_PER_KEY` Scenes (the oldest dropped), inside Ether's 10,000-key allowance.

import type { KvService, Host } from "../host.ts";
import { isVrScene } from "../catalogue/vr.ts";
import { isToken, releaseToken, sourceIdOf, sourceOfToken, tokenOfSource } from "../playback/choice.ts";
import { defaultRelease } from "../playback/resolve.ts";
import { isLocalSourceId, localFileSources } from "../local/sources.ts";
import { fnv1a } from "../local/store.ts";
import { storedReleases } from "./stash-scene.ts";

const PREFIX = "versions/";
/** Scenes remembered in one key; past it the oldest choice goes. */
export const CHOICES_PER_KEY = 100;

type Bucket = Record<string, { source: string; at: number }>;

const hexOf = (sceneId: string): string => (fnv1a(sceneId) & 0xf).toString(16);
const keyOf = (viewer: string, sceneId: string): string => `${PREFIX}${viewer}/${hexOf(sceneId)}`;

/** Drop the Scene's choice from the bucket, then save the bucket, or delete its key when it is empty. */
async function dropChoice(kv: KvService, key: string, bucket: Bucket, sceneId: string): Promise<void> {
  delete bucket[sceneId];
  if (Object.keys(bucket).length > 0) await kv.put(key, JSON.stringify(bucket));
  else await kv.delete(key);
}

async function read(kv: KvService, key: string): Promise<Bucket> {
  try {
    const raw = await kv.get(key);
    const value = raw ? (JSON.parse(raw) as unknown) : null;
    return value && typeof value === "object" ? (value as Bucket) : {};
  } catch {
    return {};
  }
}

/** The source a menu link's `resolution` parameter names: `r-<token>` for a Release, the `l-` id of a Local file. */
export function sourceOfLink(resolution: string): string | null {
  if (isToken(resolution)) return sourceOfToken(resolution);
  return isLocalSourceId(resolution) ? resolution : null;
}

/** Remember the Viewer's pick. Never throws: the pick plays whether or not it is remembered. */
export async function rememberVersion(kv: KvService, viewer: string, sceneId: string, source: string, now = Date.now()): Promise<void> {
  try {
    const key = keyOf(viewer, sceneId);
    const bucket = await read(kv, key);
    bucket[sceneId] = { source, at: now };
    const kept = Object.entries(bucket).sort((a, b) => b[1].at - a[1].at).slice(0, CHOICES_PER_KEY);
    await kv.put(key, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Storage full: the next Play is automatic.
  }
}

/**
 * A Local Scene folded into a StashDB Scene (`local/fold.ts`): the Viewer's choice for it becomes the
 * StashDB Scene's, unless they chose one for that Scene already. Never throws.
 */
export async function moveVersion(kv: KvService, viewer: string, from: string, to: string): Promise<void> {
  try {
    const fromKey = keyOf(viewer, from);
    const fromBucket = await read(kv, fromKey);
    const choice = fromBucket[from];
    if (!choice) return;
    await dropChoice(kv, fromKey, fromBucket, from);
    const toBucket = await read(kv, keyOf(viewer, to));
    if (!toBucket[to]) await rememberVersion(kv, viewer, to, choice.source, choice.at);
  } catch {
    // Storage full: the next Play is automatic.
  }
}

/** A Scene StashDB deleted (`local/deleted.ts`): the Viewer's choice for it is dropped. Never throws. */
export async function forgetDeletedSceneVersion(kv: KvService, viewer: string, sceneId: string): Promise<void> {
  try {
    const key = keyOf(viewer, sceneId);
    const bucket = await read(kv, key);
    if (!bucket[sceneId]) return;
    await dropChoice(kv, key, bucket, sceneId);
  } catch {
    // Storage unreadable: a choice no longer offered is ignored anyway (`chosenVersion`).
  }
}

/**
 * The Local file or Release Direct's ticket names (with `fallback: true`) for a Viewer: their remembered pick
 * (`chosenVersion`, not for Kodi, which plays Direct alone); else, for a VR Scene (`isVrScene`), what
 * Play would try first, the best Local file or the first Release in Play's order, so a Release
 * Ether reads as 3D still plays (Ether v0.3.30 leaves those out of an unnamed Play; ether-0330
 * spec); else none: Ether chooses.
 */
export async function directVersion(host: Host, item: { id: string; fields?: Record<string, unknown> | null }, options: { viewer?: string | null; kodi?: boolean; away?: boolean }): Promise<string | undefined> {
  const chosen = options.kodi ? undefined : await chosenVersion(host, options.viewer, item.id);
  if (chosen || !isVrScene(item)) return chosen;
  const local = await localFileSources(host, item.id);
  if (local[0]) return local[0].id;
  const first = await defaultRelease(host, item.id, options.away === true);
  return first ? sourceIdOf(first) : undefined;
}

/** The Viewer's remembered version of the Scene, when it is still offered; undefined otherwise. */
export async function chosenVersion(host: Host, viewer: string | null | undefined, sceneId: string): Promise<string | undefined> {
  if (!viewer) return undefined;
  const source = (await read(host.kv, keyOf(viewer, sceneId)))[sceneId]?.source;
  if (!source) return undefined;
  if (isLocalSourceId(source)) return (await localFileSources(host, sceneId)).some((s) => s.id === source) ? source : undefined;
  const token = tokenOfSource(source);
  if (!token) return undefined;
  return (await storedReleases(host, sceneId)).some((c) => releaseToken(c) === token) ? source : undefined;
}
