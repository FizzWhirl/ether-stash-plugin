// The adapter's own pictures as links Kodi can load: a Local Scene's frame or card, and a Studio
// logo Ether converted from SVG. Kodi's artwork loader sends no token, so a route of the adapter
// answers it 401; Ether v0.4.2 mints a link to a stored image that needs none (`frontend.artURL`,
// ether#1802). On an older Ether there is none, and Kodi shows no picture, as before.
//
// An image beside a video is a file, not a stored image, so its Local Scene shows the card. A
// ThePornDB Scene's cover needs nothing here: Kodi loads it from its own address (`artLink`).

import { servesStoredArt, type Host } from "../host.ts";
import { localFrame } from "../local/frames.ts";
import { localResolution, placeholderPicture } from "../local/pictures.ts";
import { IMAGE_TIMEOUT_MS, logoState, svgLogo, type Cached } from "./images.ts";
import { isAdapterPicture } from "./kodi.ts";

/** How long one answer's pictures may take: Kodi asks for up to 1,000 Scenes at once. The rest come blank. */
export const KODI_PICTURES_MS = 3000;

const LOCAL_PICTURE = /^\/stash\/scene\/(local-[^/?]+)\/screenshot\?/;
const LOGO = /^\/stash\/studio\/[^/]+\/logo\?i=([^&]+)/;

/** The adapter's pictures in an answer, each with the title of the Scene it is under. */
function picturesIn(value: unknown, title = "", found = new Map<string, string>()): Map<string, string> {
  if (Array.isArray(value)) for (const v of value) picturesIn(v, title, found);
  else if (value && typeof value === "object") {
    const own = (value as { title?: unknown }).title;
    const under = typeof own === "string" ? own : title;
    for (const [key, v] of Object.entries(value)) {
      if (isAdapterPicture(key, v)) found.set(v, under);
      else picturesIn(v, under, found);
    }
  }
  return found;
}

/** Each of the answer's adapter pictures as a link Kodi can load; one that has none, or no time left, is not in it. */
export async function kodiPictures(host: Host, data: unknown, answerBy = Infinity): Promise<Map<string, string>> {
  const links = new Map<string, string>();
  if (!servesStoredArt(host)) return links;
  const until = Math.min(Date.now() + KODI_PICTURES_MS, answerBy);
  for (const [link, title] of picturesIn(data)) {
    if (Date.now() >= until) break;
    try {
      const stored = await storedPicture(host, link, title, answerBy);
      if (stored) links.set(link, (await host.frontend.artURL!({ blobRef: stored[0], absolute: true })).url);
    } catch {
      // Gone from the cache, or not for this Viewer: no picture.
    }
  }
  return links;
}

/** Where the picture behind one of the adapter's links is stored, as its route would answer it (`routes.ts`). */
async function storedPicture(host: Host, link: string, title: string, answerBy: number): Promise<Cached | undefined> {
  const local = LOCAL_PICTURE.exec(link)?.[1];
  if (local) {
    const id = decodeURIComponent(local);
    return (await localFrame(host, id)) ?? (await placeholderPicture(host, id, title, await localResolution(host, id)));
  }
  const svg = LOGO.exec(link)?.[1];
  if (!svg) return undefined;
  // One not converted yet is read from StashDB first, when the answer can wait for it.
  if ((await logoState(host, svg)) !== "ready" && Date.now() + IMAGE_TIMEOUT_MS >= answerBy) return undefined;
  const png = await svgLogo(host, svg);
  return png === "none" ? undefined : png;
}
