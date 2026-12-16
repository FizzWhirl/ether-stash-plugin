// A Local Scene's picture (local library ticket 14, grilling decision 18; spec story 33).
//
// **An image beside the video**: in the folder of one of the Scene's Local files, best file first,
// the video's own name with an image extension, else `poster`, else `movie` (`.jpg`, `.jpeg`,
// `.png`, `.webp`). The scan already lists such a file and records it set aside (its probe fails,
// as it is not a video), so it is looked up in the Local library's records, with no folder call.
// Plugins never read a file's bytes, but Ether serves one through the resolver (checked live on
// v0.3.22, grilling notes "Live checks"): the screenshot route answers `media` naming the picture's
// source id (`p-` and the video's first six digits, `fileDigits`), and the resolver answers that id alone
// as a `file` source with the image's type. It is never among a Play's sources.
//
// **Otherwise a frame from the video** (ticket 20, `frames.ts`), taken by the scan.
//
// **Otherwise a placeholder card** with the Scene's title and resolution (`card.ts`), rasterised by
// Ether once per distinct card and served from its blob cache.
//
// A Scene StashDB knows keeps StashDB's picture (its screenshot link is StashDB's, `stash-scene.ts`).

import type { Host } from "../host.ts";
import { blobRef, cachedImage, LIBRARY_KEY, rememberImage, type Cached } from "../stash/images.ts";
import { placeholderCard } from "./card.ts";
import { absolutePath } from "./roots.ts";
import { fileDigits, fnv1a, LocalFileStore, type LocalFileRecord } from "./store.ts";

const IMAGE_TYPES: [string, string][] = [
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
];

export interface PictureSource {
  id: string;
  label: string;
  pattern: "file";
  path: string;
  mime: string;
}

/** Whether a resolve request names a Local Scene's picture (`p-` and six hex digits). */
export const isPictureSourceId = (id: unknown): id is string => typeof id === "string" && /^p-[0-9a-f]{6}$/.test(id);

/** A Scene's Local files, best first: highest resolution, then the larger. */
export const bestFirst = (files: LocalFileRecord[]) => [...files].sort((a, b) => (b.probe?.height ?? 0) - (a.probe?.height ?? 0) || b.size - a.size);

/** The image beside a file: a file of its folder the scan set aside, as `setAside` answers. */
export async function imageBeside(file: LocalFileRecord, setAside: (root: string, path: string) => boolean | Promise<boolean>): Promise<{ path: string; mime: string } | null> {
  const slash = file.path.lastIndexOf("/");
  const folder = slash < 0 ? "" : file.path.slice(0, slash + 1);
  const name = file.path.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  const own = dot > 0 ? name.slice(0, dot) : name;
  for (const base of [own, "poster", "movie"]) {
    for (const [ext, mime] of IMAGE_TYPES) {
      const path = `${folder}${base}.${ext}`;
      if (await setAside(file.root, path)) return { path, mime };
    }
  }
  return null;
}

/** The image beside one of the Scene's Local files, if the scan has seen one. */
export async function localPicture(host: Host, sceneId: string): Promise<PictureSource | null> {
  const store = new LocalFileStore(host.kv);
  const setAside = async (root: string, path: string) => (await store.get(root, path).catch(() => null))?.state === "set-aside";
  for (const file of bestFirst(await store.forScene(sceneId).catch(() => []))) {
    const image = await imageBeside(file, setAside);
    if (image) return { id: `p-${fileDigits(file).slice(0, 6)}`, label: "Picture", pattern: "file", path: absolutePath(file.root, image.path), mime: image.mime };
  }
  return null;
}

/** The resolution of the Scene's best Local file (`720p`), if probed. */
export async function localResolution(host: Host, sceneId: string): Promise<string | null> {
  const top = bestFirst(await new LocalFileStore(host.kv).forScene(sceneId).catch(() => []))[0];
  return top?.probe?.height ? `${top.probe.height}p` : null;
}

const fnv = (text: string): string => fnv1a(text).toString(16).padStart(8, "0");

/** A short stamp of what a card shows, for the picture link: a new title is a new link. */
export const cardStamp = (title: string) => fnv(title);

/**
 * The placeholder card's PNG in Ether's blob cache: drawn and rasterised the first time each
 * distinct card is asked for. `undefined`: Ether cannot draw it (no cache, or refused).
 */
export async function placeholderPicture(host: Host, sceneId: string, title: string, resolution: string | null): Promise<Cached | undefined> {
  const svg = placeholderCard(title, resolution);
  const digest = fnv(svg);
  // Grouped by the Scene id's MD5 digits, as StashDB images are by theirs (`images.ts`).
  const group = sceneId.replace(/^local-/, "");
  const entry = `card:${digest}`;
  const known = await cachedImage(host, group, entry);
  if (known?.[0]) return known;
  const cache = host.cache;
  if (!cache) return undefined;
  try {
    const ref = blobRef(await cache.put(LIBRARY_KEY, `card-${digest}.svg`, { body: svg }));
    if (!ref) return undefined;
    const png = await cache.rasterize.call(cache, LIBRARY_KEY, `card-${digest}.png`, ref, { width: 640, format: "png" });
    const cached: Cached = [png.blob, png.contentType || "image/png"];
    await rememberImage(host, group, cached, entry);
    return cached;
  } catch {
    return undefined;
  }
}
