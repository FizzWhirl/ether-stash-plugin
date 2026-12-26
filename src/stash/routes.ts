// The Stash adapter's HTTP routes (plan §7): GraphQL, a Scene's stream, and images.
//
// Paths arrive relative to the adapter's mount (`/graphql`, `/scene/<id>/stream`).

import { redirected } from "../theporndb/merged.ts";
import { isAway, noteAway, originHeader } from "../playback/away.ts";
import type { Host } from "../host.ts";
import type { Response } from "../http.ts";
import { answer, type GraphQLOptions, type GraphQLRequest } from "./graphql.ts";
import { viewerAnswerBy } from "../lookups/lookups.ts";
import { findScene } from "./scenes.ts";
import { PLUGIN_ID } from "../plugin-id.ts";
import { viewerOf } from "./viewer-state.ts";
import { sweepEtherState } from "../scope/ether-touches.ts";
import { noteLookedUp } from "../scope/seen.ts";
import { askForReleases, wouldAsk } from "../playback/asked.ts";
import { preparesAhead, queueItemsForPrewarm } from "../playback/prewarm-queue.ts";
import { chosenVersion, rememberVersion, sourceOfLink } from "./versions.ts";
import { BROWSE_PROBE_PATH, browseProbe } from "../status/browse-probe.ts";
import { APP_SERVED, noteSetup } from "../status/setup.ts";
import { blobRef, cachedImage, IMAGE_TIMEOUT_MS, LIBRARY_KEY, rememberImage, svgLogo } from "./images.ts";
import { isLocalSceneId, isSceneId, isStashDbId, sourceOfId } from "../catalogue/scene-id.ts";
import { localPicture, localResolution, placeholderPicture } from "../local/pictures.ts";
import { localFrame } from "../local/frames.ts";

export { IMAGE_TIMEOUT_MS, LIBRARY_KEY } from "./images.ts";

/** StashFlow reads GraphQL replies as Stash sends them (Phase 0, finding 2). */
const graphqlReply = (body: unknown): Response => ({
  status: 200,
  headers: { "Content-Type": "application/graphql-response+json" },
  body: JSON.stringify(body),
});

const notFound = (what: string): Response => ({ status: 404, headers: { "Content-Type": "text/plain" }, body: `${what} not found` });

function parseBody(body: unknown): GraphQLRequest {
  if (typeof body === "string") {
    try {
      return JSON.parse(body) as GraphQLRequest;
    } catch {
      return {};
    }
  }
  return (body && typeof body === "object" ? body : {}) as GraphQLRequest;
}

const notNow = (): Response => ({ status: 504, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" }, body: "image not reachable just now" });

const blobReply = (cached: [string, string], maxAge = 86400): Response => ({
  status: 200,
  headers: { "Content-Type": cached[1], "Cache-Control": `private, max-age=${maxAge}` },
  body: "",
  blob: { libraryKey: LIBRARY_KEY, ref: cached[0] },
});

/**
 * A StashDB image, served through Ether rather than linked (decided 2026-11-20): the phone
 * never contacts StashDB, and images keep working while StashDB is unreachable from it.
 */
async function image(host: Host, imageId: string | undefined): Promise<Response> {
  if (!imageId || !isStashDbId(imageId)) return notFound("image");
  const id = imageId.toLowerCase();
  let cached = await cachedImage(host, id);
  if (!cached) {
    // `fetch` rather than `fetchToCache`, which reports no media type.
    let response;
    try {
      response = await host.http.fetch({ url: `https://stashdb.org/images/${id}`, timeoutMs: IMAGE_TIMEOUT_MS });
    } catch {
      return notNow();
    }
    if (response.status !== 200) return notFound("image");
    const data = response.bodyBase64 ? { bodyBase64: response.bodyBase64 } : { body: response.body };
    if (!host.cache) return notFound("image");
    const ref = blobRef(await host.cache.put(LIBRARY_KEY, `image-${id}`, data));
    if (!ref) return notFound("image");
    const type = Object.entries(response.headers ?? {}).find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "image/jpeg";
    cached = [ref, String(type)];
    await rememberImage(host, id, cached);
  }
  return blobReply(cached);
}

/**
 * A Studio logo StashDB has only as SVG, as the PNG Ether converts it to (ether#630): converted on
 * first view, then served from the blob cache. A logo Ether cannot convert is a 404, so the app
 * shows no image; StashDB slow or unreachable is a 504 the app may ask again.
 */
async function logo(host: Host, imageId: string | undefined): Promise<Response> {
  if (!imageId || !isStashDbId(imageId)) return notFound("image");
  const png = await svgLogo(host, imageId.toLowerCase());
  if (png === "none") return notFound("image");
  return png ? blobReply(png) : notNow();
}

/**
 * A Local Scene's picture (`local/pictures.ts`): an image beside its video, which Ether serves
 * from the folder (`media` naming the picture's source), else a frame from its video the scan took
 * (`local/frames.ts`), else its placeholder card, both from the cache. The card is kept by the app
 * for ten minutes only: the scan may take a frame for the same link.
 *
 * Ether opens a `media` reply's Scene as the Viewer, a 404 when they may not see it. A blob it
 * checks only against the library (`OpenFrontendBlob`, internal/app/frontend_adapter.go, v0.4.1),
 * so the frame and the card are served only once Ether has listed the Scene for this Viewer.
 */
async function localScreenshot(host: Host, id: string): Promise<Response> {
  const picture = await localPicture(host, id);
  if (picture) return { status: 200, body: "", media: { itemRef: `pk:${PLUGIN_ID}:scene:${id}`, source: picture.id } };
  const item = await findScene(host, id).catch(() => null);
  if (!item) return notFound("scene");
  const frame = await localFrame(host, id);
  if (frame) return blobReply(frame);
  const card = await placeholderPicture(host, id, item.title, await localResolution(host, id));
  return card ? blobReply(card, CARD_MAX_AGE) : notFound("image");
}

const CARD_MAX_AGE = 600;

function queryValue(query: Record<string, string | string[]> | undefined, key: string): string | undefined {
  const v = query?.[key];
  return Array.isArray(v) ? v[0] : v;
}

function header(headers: Record<string, string | string[]> | undefined, name: string): string {
  for (const [k, v] of Object.entries(headers ?? {})) if (k.toLowerCase() === name) return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
  return "";
}

/**
 * StashFlow's network warm-up of the Scene after the one playing (`StreamPrewarmer`, up to 1.47; 1.48
 * opens it in a player instead, see `NOT_AVAILABLE_STREAM` in `stash-scene.ts`): Dart's
 * own HTTP client asks for the first 2 MiB and gives up after 5 seconds. Its player asks with
 * another client. Given a Play, the warm-up started Ether's search for a Scene not ready yet and
 * cancelled it, a Failed Play each time ("The app stopped waiting").
 */
export function isNextSceneWarmUp(headers: Record<string, string | string[]> | undefined): boolean {
  return header(headers, "range") === "bytes=0-2097151" && header(headers, "user-agent").startsWith("Dart/");
}

export interface AdapterRequest {
  method: string;
  path: string;
  query?: Record<string, string | string[]>;
  headers?: Record<string, string | string[]>;
  body?: unknown;
}

/** A request header's first value, by its name in lower case. */
function headerOf(headers: Record<string, string | string[]> | undefined, name: string): string | undefined {
  const found = Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === name)?.[1];
  return Array.isArray(found) ? found[0] : found;
}

export async function stashRoute(host: Host, request: AdapterRequest, options: GraphQLOptions = {}): Promise<Response> {
  const { method, path } = request;
  // `/graphql`, and the adapter's own address too: that is the Server address Ether's Connect apps
  // and setup wizard give, and StashFlow posts to an address with a path exactly as typed.
  if ((path === "/graphql" || path === "/") && method === "POST") {
    const answerBy = viewerAnswerBy(headerOf(request.headers, "x-ether-deadline"), Date.now());
    const reply = await answer(host, parseBody(request.body), { viewer: viewerOf(request.headers), away: isAway(originHeader(request.headers)), answerBy, ...options });
    // Set-up step 5: an app reached this plugin with a token Ether accepted (`status/setup.ts`).
    // Free once recorded: no stored read or write on the requests that follow.
    await noteSetup(host, APP_SERVED);
    // Once a day, the Viewer's touches in Ether's own apps, read after the answer is built (`scope/ether-touches.ts`).
    const viewer = viewerOf(request.headers);
    if (viewer) await sweepEtherState(host, viewer, answerBy);
    return graphqlReply(reply);
  }

  // One browse, timed, for the owner's measuring (`status/browse-probe.ts`). Any Viewer's token
  // reaches it: Ether names the Viewer by a number and says nothing of who the Owner is
  // (`outboundHeaders`, internal/plugins/frontendadapter/headers.go, v0.4.1), so it cannot be kept
  // to the Owner. It shows a Viewer nothing a list of theirs would not: Ether runs the browse for
  // that Viewer, inside their Rules, and the reply is ids, titles, dates and the Scene fields named.
  if (path === BROWSE_PROBE_PATH && method === "POST") {
    return { status: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify(await browseProbe(host, (parseBody(request.body) ?? {}) as Record<string, unknown>)) };
  }

  const scene = /^\/scene\/([^/]+)\/(stream|stream\.video|stream\.m3u8|screenshot)$/.exec(path);
  if (scene && (method === "GET" || method === "HEAD")) {
    // A Merged ThePornDB Scene's id plays and pictures its StashDB twin (`theporndb/merge.ts`).
    const id = await redirected(host.kv, decodeURIComponent(scene[1]!));
    // A StashDB Scene or a Local Scene (`scene-id.ts`).
    if (!isSceneId(id)) return notFound("scene");
    if (scene[2] === "screenshot") {
      // Not an opening: every card of a list asks for its picture (`scope/seen.ts`).
      if (isLocalSceneId(id)) return localScreenshot(host, id);
      // A ThePornDB Scene's poster, which Ether fetches from the kept item's art (`artLink`).
      if (sourceOfId(id) === "theporndb") return { status: 200, body: "", art: { itemRef: `pk:${PLUGIN_ID}:scene:${id}`, role: "poster" } };
      return image(host, queryValue(request.query, "i"));
    }
    // Opened: the Scene's lookup record restarts its Rolling window (`scope/seen.ts`); the next
    // Scene's warm-up is not an opening.
    if (!isNextSceneWarmUp(request.headers)) await noteLookedUp(host, [id]);
    // `stream.m3u8?resolution=<token>` is one Release chosen in StashFlow's menu (plan §5.5): its
    // ticket names that Release's source (`r-<token>`, ether#661), which Ether passes to the
    // resolver and opens alone. Without a token, automatic.
    // StashFlow's `start=` (sent to a link it takes for a live transcode) is ignored: the redirect
    // is to the whole file, which the player seeks by range.
    // A Local file chosen in the menu names its `l-` id the same way (local library ticket 11).
    // StashFlow's warm-up of the next queued Scene (`isNextSceneWarmUp`): answered at once, without a Play,
    // and a StashDB Scene not ready yet joins Prepared ahead, so it is ready when the queue gets there.
    if (scene[2] !== "stream.m3u8" && !isLocalSceneId(id) && isNextSceneWarmUp(request.headers)) {
      const item = await findScene(host, id).catch(() => null);
      if (item && (await preparesAhead(host).catch(() => false))) await queueItemsForPrewarm(host.kv, [item], Date.now(), 1);
      return { status: 200, headers: { "Content-Type": "video/mp4" }, body: "" };
    }
    const token = scene[2] === "stream.m3u8" ? queryValue(request.query, "resolution") : undefined;
    const picked = token === undefined ? undefined : sourceOfLink(token);
    if (picked === null) return notFound("stream");
    // A Viewer's pick is remembered for their next Play; a Play with no pick plays it (`versions.ts`).
    const viewer = viewerOf(request.headers);
    if (picked && viewer) await rememberVersion(host.kv, viewer, id, picked);
    const source = picked ?? (await chosenVersion(host, viewer, id).catch(() => undefined));
    // Playing a Scene with a Local file has its Releases searched in the background (`asked.ts`);
    // the Scene is looked up only when it would be asked for (every Range request comes here).
    // One browse at most: a look-up that failed rejects for each use, `noteAway` telling it from
    // a Scene not listed.
    let looked: ReturnType<typeof findScene> | undefined;
    const visibleScene = () => (looked ??= findScene(host, id));
    if (await wouldAsk(host, id)) {
      const item = await visibleScene().catch(() => null);
      if (item) await askForReleases(host, item);
    }
    // Ether serves the bytes here itself (`media`): it checks the Scene is this plugin's and the
    // viewer may see it (404 otherwise), and every Range request re-authenticates, so a long
    // Scene seeks after the 2-minute life of a ticket. Until 2026-11-25 this looked the Scene up
    // twice and redirected to a ticket.
    const ref = `pk:${PLUGIN_ID}:scene:${id}`;
    // Asked for from away (a Tailscale or public address): `resolve` puts lower resolutions first (`away.ts`).
    // Noted only for a Scene this Viewer can see: Ether's own check comes after this reply.
    if (source === undefined && isAway(originHeader(request.headers))) await noteAway(host, id, async () => (await visibleScene()) !== null);
    return { status: 200, body: "", media: { itemRef: ref, ...(source === undefined ? {} : { source }) } };
  }

  if (/^\/studio\/[^/]+\/logo$/.test(path) && (method === "GET" || method === "HEAD")) {
    return logo(host, queryValue(request.query, "i"));
  }

  // Performer portraits and Studio logos: the image id alone says what to fetch.
  if (/^\/(performer|studio)\/[^/]+\/image$/.test(path) && (method === "GET" || method === "HEAD")) {
    return image(host, queryValue(request.query, "i"));
  }

  return { status: 404, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ detail: `no route for ${method} ${path}` }) };
}
