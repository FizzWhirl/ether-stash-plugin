// Images the Stash adapter serves from Ether's blob cache (plan §7): StashDB images copied for
// links handed out before images went straight to StashDB, and Studio logos StashDB has only as
// SVG, converted to PNG by Ether's rasteriser (`cache.rasterize`, ether#630, v0.3.17) after
// `svg-clean.ts` rewrites the markup Ether's SVG check refuses.
//
// Where each one is in the cache is kept in plugin storage, shared by every instance (grouped in
// 256 keys by the image id's first two hex digits, `images/a3`), and remembered per instance too.

import type { Host } from "../host.ts";
import { IMAGE_BUCKET_BYTES } from "../storage.ts";
import { cleanSvg, SVG_CLEANER_VERSION } from "./svg-clean.ts";
import { instanceMemory } from "../instance-memory.ts";

/** The library key for this plugin's `scene` kind (`core.PluginLibraryKey`): the blob cache's namespace. */
export const LIBRARY_KEY = "pk-community-fizzwhirl-adult-scenes-scene";

/**
 * How long one image download may take. Ether gives a plugin call 30 s, and the wait for a free
 * instance counts: on 2026-11-20 a Performer grid's 39 images queued past it, timed out, and Ether
 * disabled the plugin after the repeated failures. Most images take 1–5 s from StashDB.
 * `http.fetch` honours it; `http.fetchToCache` does too from Ether v0.3.17 (ether#627).
 */
export const IMAGE_TIMEOUT_MS = 5000;

/** Where an image already in Ether's blob cache is: its ref and media type. `["", ""]`: none. */
export type Cached = [ref: string, type: string];

const blobsOf = instanceMemory(() => new Map<string, Cached>());
const groupKey = (id: string) => `images/${id.slice(0, 2)}`;

/** `entry` names what is kept for image `id`: the copy itself (the id), or `svg:<id>` for its PNG. */
export async function cachedImage(host: Host, id: string, entry = id): Promise<Cached | undefined> {
  const blobs = blobsOf(host);
  const known = blobs.get(entry);
  if (known) return known;
  try {
    const group = JSON.parse((await host.kv.get(groupKey(id))) ?? "{}") as Record<string, Cached>;
    const hit = group[entry];
    if (hit) blobs.set(entry, hit);
    return hit;
  } catch {
    return undefined;
  }
}

export async function rememberImage(host: Host, id: string, cached: Cached, entry = id): Promise<void> {
  blobsOf(host).set(entry, cached);
  try {
    const group = JSON.parse((await host.kv.get(groupKey(id))) ?? "{}") as Record<string, Cached>;
    group[entry] = cached;
    // Capped per key (8 MiB in all, about 60,000 images at 139 bytes each): the oldest refs go
    // first, and their images are fetched from StashDB again when next asked for.
    let size = JSON.stringify(group).length;
    for (const old of Object.keys(group)) {
      if (size <= IMAGE_BUCKET_BYTES) break;
      if (old === entry) continue;
      size -= JSON.stringify(old).length + JSON.stringify(group[old]).length + 2;
      delete group[old];
    }
    await host.kv.put(groupKey(id), JSON.stringify(group));
  } catch {
    // Storage full or busy: this instance still remembers it.
  }
}

export const blobRef = (put: unknown): string | undefined =>
  typeof put === "string" ? put : ((put as { blob?: string; ref?: string } | null)?.blob ?? (put as { ref?: string } | null)?.ref);

// ---- SVG Studio logos (ether#630) ----

/** The PNG's width; its height follows the logo's shape. Ether caps either side at 2048. */
export const LOGO_WIDTH = 640;

/** Per cleaner version: a logo an older cleaner converted is converted again (#153). */
const logoEntry = (svgId: string) => `svg${SVG_CLEANER_VERSION}:${svgId}`;

/**
 * What a refused logo is remembered as: `["", REFUSED]`, naming the cleaner that could not get it
 * past Ether. A refusal by an earlier `SVG_CLEANER_VERSION` is tried again once with the new one.
 */
export const REFUSED = `refused:svg-clean-${SVG_CLEANER_VERSION}`;

/** Ether's rasteriser refused the document (`artwork.ErrSVG`): converting it again would too. */
const refused = (e: unknown) => /cannot be safely rasterized/i.test(e instanceof Error ? e.message : String(e));

/** What is known of an SVG logo's PNG: converted, refused for good, or not tried (by this cleaner). */
export async function logoState(host: Host, svgId: string): Promise<"ready" | "none" | "unknown"> {
  const hit = await cachedImage(host, svgId, logoEntry(svgId));
  return !hit ? "unknown" : hit[0] ? "ready" : hit[1] === REFUSED ? "none" : "unknown";
}

/**
 * The PNG of a Studio logo StashDB has only as SVG, converted once: the SVG is fetched as text
 * (`http.fetch`, giving up after `IMAGE_TIMEOUT_MS`), cleaned of benign markup Ether's check
 * refuses (`cleanSvg`), put in the blob cache, rasterised by Ether into a cached PNG, and the
 * PNG's ref is kept. A document Ether still refuses is remembered as having no logo, for this
 * cleaner version. `undefined`: not now (StashDB slow or unreachable), so a later request tries
 * again.
 */
export async function svgLogo(host: Host, svgId: string): Promise<Cached | "none" | undefined> {
  const entry = logoEntry(svgId);
  const known = await cachedImage(host, svgId, entry);
  if (known?.[0]) return known;
  if (known?.[1] === REFUSED) return "none";
  const cache = host.cache;
  if (!cache) return "none";
  let response;
  try {
    response = await host.http.fetch({ url: `https://stashdb.org/images/${svgId}`, timeoutMs: IMAGE_TIMEOUT_MS });
  } catch {
    return undefined;
  }
  if (response.status === 404) return "none";
  if (response.status !== 200) return undefined;
  // Ether sends text as text; bytes that are not UTF-8 come as base64 and go back as they are.
  const data = response.bodyBase64 ? { bodyBase64: response.bodyBase64 } : { body: cleanSvg(response.body ?? "") };
  let svg: string | undefined;
  try {
    svg = blobRef(await cache.put(LIBRARY_KEY, `logo-${svgId}.svg`, data));
  } catch {
    return undefined;
  }
  if (!svg) return undefined;
  try {
    const png = await cache.rasterize.call(cache, LIBRARY_KEY, `logo-${svgId}.png`, svg, { width: LOGO_WIDTH, format: "png" });
    const cached: Cached = [png.blob, png.contentType || "image/png"];
    await rememberImage(host, svgId, cached, entry);
    return cached;
  } catch (e) {
    if (!refused(e)) return undefined;
    await rememberImage(host, svgId, ["", REFUSED], entry);
    return "none";
  }
}
