// An Ether item in Stash v0.32.1's Scene shape (#167): the Scene StashFlow shows, its pictures,
// files, streams and Direct tickets. The filter that finds Scenes is `scenes.ts`.
//
// **Ids are StashDB's UUIDs** for Scenes, Studios, Performers and Tags, except a Local Scene's
// (`local-<md5>`, `catalogue/scene-id.ts`), which has no `stash_ids`. Stash's GraphQL `ID` is a
// string; whether StashFlow ever needs it to be numeric is checked against the app itself.

import { type StashHints } from "../catalogue/item.ts";
import type { Host, KindItemInput } from "../host.ts";
import { releaseLabel, releaseToken, resolutionOf } from "../playback/choice.ts";
import { containerOf, localMenuLabel, type LocalSource } from "../local/sources.ts";
import { readJSON } from "../storage.ts";
import type { Candidate } from "../playback/search.ts";
import { cardStamp } from "../local/pictures.ts";
import { PLUGIN_ID } from "../plugin-id.ts";
import { isLocalSceneId, sourceOfId } from "../catalogue/scene-id.ts";
import { SVG_CLEANER_VERSION } from "./svg-clean.ts";
import { ReleaseStore } from "../playback/store.ts";
import { handOrder } from "../playback/resolve.ts";

/** Where the adapter is mounted (`frontendAdapters[].pathPrefix`); media links are built on it. */
export const MOUNT = "/stash";

/**
 * The last part of a listed Scene's stream address while the Scene is not Available. It plays like
 * `stream`; its ending keeps StashFlow from opening the Scene ahead of time. From v1.48 StashFlow
 * opens the next and the previous Scene of the list in paused players while one plays
 * (`playback_preloader.dart`), which for a Scene that is not Available is a whole Play nobody asked for: a
 * search of the indexers, and a Failed Play when the Viewer goes elsewhere. It opens only an address
 * it takes for Direct, one with no extension (`streamSourceKind`, `playback_source.dart`), so the
 * Scenes beside a playing one still start at once when they are Available, and the others search only
 * when played. Not `.m3u8`, `.mp4` or `.webm`: StashFlow would cast the first as HLS, and seek the
 * others by reopening them. Its feed opens the next Scene whatever the address
 * (`tiktok_scenes_view.dart`), as it always has.
 */
export const NOT_AVAILABLE_STREAM = "stream.video";

type Item = KindItemInput & { unavailable?: unknown };

/**
 * A StashDB image's link, which the app loads straight from StashDB (no key needed).
 *
 * Decided 2026-11-20 after measuring the alternative: images served through the plugin cost one
 * plugin call each, 1–5 s for a first download; a Performer grid asks for ~40 at once, the queue
 * passed Ether's 30 s call limit, and Ether disabled the plugin after the repeated timeouts (three
 * times that day, with 4 instances and a 5 s download limit). The trade-off: the phone contacts
 * stashdb.org, and images are missing while StashDB is unreachable. The adapter's image routes
 * stay for links handed out before.
 */
export const imageLink = (kind: "scene" | "performer" | "studio", _id: string, image: string | undefined) =>
  image ? `https://stashdb.org/images/${image}${kind === "studio" ? "" : `?size=${IMAGE_SIZE}`}` : null;

/**
 * The width asked of StashDB for Scene covers and Performer photos. StashDB resizes only to a few
 * fixed widths (measured 2026-11-22: 300, 600 and 1280 resize; 400, 500, 640, 720, 800 and 1000
 * return the original, sometimes larger). Originals are up to 1920 px and 130–450 KB, about 2 s
 * each from here, so a grid of 40 was ~12 MB; at 600 a cover is 55–65 KB. Studio logos are small
 * already and may be PNG with transparency, so they are left as StashDB has them.
 */
export const IMAGE_SIZE = 600;

/**
 * A Local Scene's picture: the adapter's screenshot route (an image beside its video, else a
 * placeholder card, `local/pictures.ts`). Relative, as `logoLink`; the stamp changes with the
 * title and with what the picture is (`scenePicture`), so StashFlow loads it afresh after a rename
 * or once a frame is taken.
 */
export const localPictureLink = (id: string, title: string, picture?: string) =>
  `${MOUNT}/scene/${encodeURIComponent(id)}/screenshot?v=${cardStamp(picture ? `${title}\u0000${picture}` : title)}`;

/** The Local Scene a `localPictureLink` is of. */
export function localPictureOf(link: string): string | undefined {
  const id = /^\/stash\/scene\/([^/?]+)\/screenshot\?/.exec(link)?.[1];
  return id && isLocalSceneId(decodeURIComponent(id)) ? decodeURIComponent(id) : undefined;
}

/**
 * A ThePornDB Scene's picture: the adapter's screenshot route, which Ether answers with the kept
 * item's poster art through its image proxy (`routes.ts`), so the app never reaches ThePornDB's
 * or a site's image host itself. The stamp follows the picture's address, so a changed picture
 * loads afresh. Null when ThePornDB has no picture of it.
 */
export function artLink(item: Pick<Item, "id" | "art">, kodi = false): string | null {
  const poster = item.art?.find((a) => a.role === "poster")?.url;
  if (!poster) return null;
  if (kodi) return /^https:\/\//i.test(poster) ? poster : null;
  return `${MOUNT}/scene/${encodeURIComponent(item.id)}/screenshot?v=${cardStamp(poster)}`;
}

/**
 * A Studio logo StashDB has only as SVG, which StashFlow cannot draw: the adapter's route serves
 * Ether's PNG of it (`images.ts`, ether#630). Relative, as StashFlow resolves it against its
 * GraphQL URL and sends its token with it.
 */
/** `v`: the SVG cleaner's version, so an app that kept an older conversion loads the new one. */
export const logoLink = (studioId: string, svgImage: string) => `${MOUNT}/studio/${encodeURIComponent(studioId)}/logo?i=${svgImage}&v=${SVG_CLEANER_VERSION}`;

/** The SVG image a `logoLink` is of. */
export const logoOf = (link: string): string | undefined => /^\/stash\/studio\/[^/]+\/logo\?i=([^&]+)/.exec(link)?.[1];

/** StashDB's code for the Scene (`MIDA-139`), which `sceneToItem` keeps in the hints for rule (f). */
function codeOf(item: Item): string | null {
  const code = (item.hints as { code?: unknown } | undefined)?.code;
  return typeof code === "string" && code.trim() !== "" ? code.trim() : null;
}

function hintsOf(item: Item): StashHints {
  const h = (item.hints as { stash?: Partial<StashHints> } | undefined)?.stash ?? {};
  return {
    studio: h.studio ?? null,
    performers: h.performers ?? [],
    urls: h.urls ?? [],
    director: h.director ?? null,
    image: h.image,
    ...(h.updatedAt ? { updatedAt: h.updatedAt } : {}),
  };
}

/**
 * A file's picture shape as StashFlow reads it: its width and height, each filled in at 16:9 from
 * the other when only one is known, and 16 × 9 when neither is (the shape of most StashDB covers,
 * plainly not a resolution). StashFlow's Scenes grid sizes each card from width ÷ height, and a
 * missing side (0) drew every card as a 2.5:1 strip (2026-12-07).
 */
export function pictureShape(width: number | undefined, height: number | undefined): { width: number; height: number } {
  if (width && height) return { width, height };
  if (height) return { width: Math.round((height * 16) / 9), height };
  if (width) return { width, height: Math.round((width * 9) / 16) };
  return { width: 16, height: 9 };
}

/**
 * The card shape of a Scene with no known file: its cover's (the poster art's StashDB width and
 * height, #143), as a ratio at a height of 100, plainly not a resolution; 16 × 9 when the cover's
 * size is unknown. StashFlow's masonry grid sizes each card from the first file's width ÷ height.
 */
export function coverShape(item: Pick<Item, "art">): { width: number; height: number } {
  const cover = item.art?.find((a) => a.role === "poster");
  if (!cover?.width || !cover.height || cover.width <= 0 || cover.height <= 0) return pictureShape(undefined, undefined);
  return { width: Math.round((cover.width / cover.height) * 100), height: 100 };
}

export const isoDate = (seconds: number | undefined) => (seconds ? new Date(seconds * 1000).toISOString().slice(0, 10) : null);

/** The per-Viewer state a Scene shows; defaults until watch history is stored (Phase 3). */
export interface SceneState {
  rating100: number | null;
  o_counter: number;
  play_count: number;
  play_duration: number;
  resume_time: number | null;
  /** When the Viewer last started it, as Stash's ISO time; Kodi's add-on shows it. */
  last_played_at: string | null;
}
const NO_STATE: SceneState = { rating100: null, o_counter: 0, play_count: 0, play_duration: 0, resume_time: null, last_played_at: null };

/**
 * One Ether item as a Stash `Scene`, with every field StashFlow selects. `stream` is an
 * Ether ticket URL when one was minted (it needs no credential header, which a video player may
 * not send); otherwise the adapter's own stream route.
 */
/** A Scene's time for Stash's `created_at`/`updated_at`: StashDB's last change (the etag), else its release date. */
function sceneTime(item: Item): string | null {
  if (item.etag && !Number.isNaN(Date.parse(item.etag))) return item.etag;
  const date = isoDate(item.released);
  return date ? `${date}T00:00:00Z` : null;
}

export function toStashScene(item: Item, state: SceneState = NO_STATE, stream?: string, kodi = false) {
  const h = hintsOf(item);
  const fields = (item.fields ?? {}) as { duration?: number; availability?: string; tags?: unknown };
  const duration = typeof fields.duration === "number" ? fields.duration : 0;
  const id = item.id;
  const tagNames = Array.isArray(fields.tags) ? fields.tags.filter((t): t is string => typeof t === "string") : [];
  return {
    __typename: "Scene",
    id,
    title: item.title,
    code: codeOf(item),
    details: item.summary ?? null,
    director: h.director,
    date: isoDate(item.released),
    urls: h.urls,
    // "Organized" carries Available (see `sceneQuery`), so the Scene's own flag says the same.
    organized: fields.availability === "yes",
    // When it came to this library is not kept (Ether keeps `added_at` but never sends it to a
    // plugin), so both times are StashDB's last change to the Scene (the item's `etag`), else its
    // release date: Stash has them as `Time!` and StashFlow fails on a null one.
    created_at: sceneTime(item),
    // A Local Scene's last edit, when it has one (`local/edit.ts`).
    updated_at: h.updatedAt ?? sceneTime(item),
    interactive: false,
    ...state,
    captions: [],
    files: [
      {
        __typename: "VideoFile",
        id,
        // The source the Scene is from, never StashDB for a ThePornDB Scene (`scene-id.ts`).
        path: `${sourceOfId(id) === "theporndb" ? "theporndb" : "stashdb"}:${id}`,
        basename: item.title,
        size: 0,
        duration,
        video_codec: "",
        audio_codec: "",
        format: "",
        ...coverShape(item),
        frame_rate: 0,
        bit_rate: 0,
        fingerprints: [],
      },
    ],
    paths: {
      __typename: "ScenePathsType",
      screenshot: isLocalSceneId(id) ? localPictureLink(id, item.title, (item.hints as { picture?: string } | undefined)?.picture) : sourceOfId(id) === "theporndb" ? artLink(item, kodi) : imageLink("scene", id, h.image),
      preview: null,
      stream: stream ?? `${MOUNT}/scene/${encodeURIComponent(id)}/${kodi || fields.availability === "yes" ? "stream" : NOT_AVAILABLE_STREAM}`,
      webp: null,
      vtt: null,
      sprite: null,
      funscript: null,
      interactive_heatmap: null,
      caption: null,
    },
    scene_markers: [],
    galleries: [],
    groups: [],
    // Its logo is added where Scenes are answered (`studioLogos`, `graphql.ts`).
    studio: h.studio ? { __typename: "Studio", id: h.studio.id, name: h.studio.name, image_path: null as string | null } : null,
    // Ids are added where Scenes are answered (`stash/tag-ids.ts`); until then a Tag's id is its name.
    tags: tagNames.map((name) => ({ __typename: "Tag", id: name, name })),
    performers: h.performers.map((p) => ({
      __typename: "Performer",
      id: p.id,
      name: p.name,
      // Filled on a Scene's own page (`births.ts`); lists have no ages to show.
      birthdate: null as string | null,
      image_path: imageLink("performer", p.id, p.image),
    })),
  };
}

/**
 * The streams one Scene offers. First "Direct stream": Ether's ranked list with fail-over, by
 * Ether ticket when minted, else the adapter's route. Then, once a search has found Releases, one
 * per stored Release that can play now (debrid-cached torrent or NZB), in rank order, for
 * StashFlow's stream menu (plan §5.5), with the Release's token as its `resolution` (StashFlow tells
 * streams apart by kind and that parameter), labelled `MP4 2160p · 4.2 GB · Debrid`. Each link goes
 * through the adapter's route, which mints its ticket only when played.
 *
 * The link ends `.m3u8`, so StashFlow lists it under HLS (2026-11-23). StashFlow takes a
 * `stream.mp4`/`.webm` link for Stash's live transcode: it seeks by reopening it with `start=` and
 * expects the stream to begin there, so a whole file served instead began again from 0:00 on every
 * switch and every scrub. An HLS link is opened as a file: the route redirects to Ether's stream,
 * which the player reads as the MP4 it is (by its bytes; checked with ffmpeg) and seeks by range.
 */
/**
 * The Scene's file as the Release Direct play tries first (2026-11-23; `handOrder`, the same
 * order Play hands Ether, since 2026-11-27): its name, height, size, container and average bit
 * rate, so StashFlow's file details (its Metadata section, v1.44) say what plays. Ether fails over
 * to the next Release when one does not open, so it is the likely one, not a promise. Unchanged
 * (no name, the cover's shape) when nothing is handed over. The frame rate stays 0: no Release name says it,
 * and StashFlow reads the field as a number.
 */
export function withReleaseFile<T extends { files: Record<string, unknown>[] }>(scene: T, first: Candidate | null | undefined): T {
  const file = scene.files[0];
  if (!first || !file) return scene;
  const name = first.file ? first.file.split(/[\\/]/).pop()! : (first.title ?? "");
  // What Ether's probe read from the file (`length-check.ts`), else what the name says.
  const probed = first.probe ?? {};
  const { width, height } = pictureShape(probed.width, probed.height ?? (Number.parseInt(resolutionOf(first), 10) || undefined));
  const size = probed.sizeBytes ?? (first.file ? first.fileSize : first.size) ?? 0;
  const container = /mkv|matroska/i.test(probed.container ?? "") || (!probed.container && /\.mkv$|\bmkv\b/i.test(name)) ? "mkv" : "mp4";
  const seconds = typeof file.duration === "number" ? file.duration : 0;
  const bitRate = size > 0 && seconds > 0 ? Math.round((size * 8) / seconds) : 0;
  return {
    ...scene,
    files: [{ ...file, path: name || file.path, basename: name || file.basename, size, format: container, height, width, bit_rate: bitRate }, ...scene.files.slice(1)],
  };
}

/**
 * The Scene's file as the Local file Direct play plays (local library ticket 06): its name, and the
 * size, container and resolution the probe read, so StashFlow's file details say what plays.
 */
export function withLocalFileDetails<T extends { files: Record<string, unknown>[] }>(scene: T, local: LocalSource): T {
  const file = scene.files[0];
  if (!file) return scene;
  const name = local.path.split("/").pop() ?? local.path;
  const { width, height } = pictureShape(local.width, local.height);
  const seconds = local.durationSec ?? (typeof file.duration === "number" ? file.duration : 0);
  const bitRate = local.size > 0 && seconds > 0 ? Math.round((local.size * 8) / seconds) : 0;
  const format = containerOf(local.mime);
  return {
    ...scene,
    files: [{ ...file, path: name, basename: name, size: local.size, format, height, width, bit_rate: bitRate }, ...scene.files.slice(1)],
  };
}

/**
 * StashFlow's versions menu: Direct (the Viewer's remembered version, else automatic), then each
 * Local file best first (local library ticket 11), then each Release in the order given
 * (`storedReleases`: Play's tiers). A Local file's link names its `l-` id where a Release's names
 * its token; both are `.m3u8` for the same reason. Last, for StashFlow (`listed`), the address a
 * Scene that was not Available plays at (`NOT_AVAILABLE_STREAM`): the menu shows no row for it, but
 * its Apply fails when the stream playing is of a kind no entry has (`_selected`, `scene_stream_menu.dart`).
 */
export function sceneStreams(id: string, stream?: string, releases: Candidate[] = [], local: LocalSource[] = [], listed = false) {
  const direct = { __typename: "SceneStreamEndpoint", url: stream ?? `${MOUNT}/scene/${encodeURIComponent(id)}/stream`, mime_type: "video/mp4", label: "Direct stream" };
  return [
    direct,
    ...local.map((l) => ({
      __typename: "SceneStreamEndpoint",
      url: `${MOUNT}/scene/${encodeURIComponent(id)}/stream.m3u8?resolution=${l.id}`,
      mime_type: "video/mp4",
      label: localMenuLabel(l),
    })),
    ...releases.map((c) => ({
      __typename: "SceneStreamEndpoint",
      url: `${MOUNT}/scene/${encodeURIComponent(id)}/stream.m3u8?resolution=${releaseToken(c)}`,
      mime_type: "video/mp4",
      label: releaseLabel(c),
    })),
    ...(listed ? [{ ...direct, url: `${MOUNT}/scene/${encodeURIComponent(id)}/${NOT_AVAILABLE_STREAM}`, label: "Original" }] : []),
  ];
}

/**
 * The Releases StashFlow's menu offers for a Scene: every one not put aside, in Play's tiers, the
 * order Play hands them (`handOrder`, ADR 0007), so a Viewer can pick another version when one
 * fails; none when no search has found any. Read from storage only, so the menu answers at once
 * (2026-11-22: checking NZBs here held `SceneStreams` 6–17 s live). A Release Ether reported failed
 * or found bad is never offered.
 */
export async function storedReleases(host: Host, id: string, now = Date.now()): Promise<Candidate[]> {
  try {
    const record = await new ReleaseStore(host).get(id);
    if (!record) return [];
    return handOrder(record, now).map((t) => t.release);
  } catch {
    return [];
  }
}

/**
 * A short-lived Ether ticket URL for a Scene's bytes (`frontend.streamURL`), minted for the
 * viewer of this request; `absolute` for an app that opens links exactly as given (Kodi).
 * Undefined when Ether cannot mint one; the caller falls back to the route. `source`: a Viewer's
 * remembered choice (`versions.ts`), which Ether opens first, falling back to the Scene's other
 * versions when it fails (ether#895).
 */
export async function ticketURL(host: Host, id: string, absolute = false, source?: string): Promise<string | undefined> {
  try {
    const opts = { ...(absolute ? { absolute: true } : {}), ...(source ? { source, fallback: true } : {}) };
    return (await host.frontend.streamURL(`pk:${PLUGIN_ID}:scene:${id}`, Object.keys(opts).length > 0 ? opts : undefined)).url;
  } catch {
    return undefined;
  }
}

/**
 * **One ticket per Viewer, Scene and version for a minute** (issue #98). Ether prepares a play per
 * ticket (`prepareAdapterTicketRange`, keyed by the ticket), so each new ticket is a new search and
 * a Search history row. StashFlow reads a Scene again when a start is slow or it retries, and a
 * fresh ticket then started a second play while the first was still preparing (prod log,
 * 2026-12-13: three tickets for one Play, the first prepared and never claimed). Handing back the
 * ticket minted for the same Viewer, Scene and version in the last minute joins the play Ether is
 * already preparing. An unopened ticket lives 2 minutes from its minting (`DefaultStreamTicketTTL`), so
 * one handed out at most 60 s old leaves the player a minute to open it; once its play is prepared,
 * it stays valid while the play is live (Ether v0.4.1-beta.4, ether#1451). Relative links only: an
 * absolute one (Kodi) carries the address the app used, which may differ between two reads.
 * Without a Viewer nothing is kept.
 */
export const TICKET_REUSE_MS = 60_000;
const sharedTicketsKey = (viewer: string) => `tickets/${viewer}`;
type SharedTickets = Record<string, { url: string; at: number }>;

export async function sharedTicketURL(host: Host, id: string, viewer: string | null | undefined, source: string | undefined, now = Date.now()): Promise<string | undefined> {
  if (!viewer) return ticketURL(host, id, false, source);
  const key = sharedTicketsKey(viewer);
  const slot = `${id}|${source ?? ""}`;
  const kept = (await readJSON<SharedTickets>(host.kv, key, (v) => typeof v === "object" && v !== null && !Array.isArray(v))) ?? {};
  const fresh = Object.fromEntries(Object.entries(kept).filter(([, t]) => typeof t?.url === "string" && typeof t.at === "number" && now - t.at >= 0 && now - t.at < TICKET_REUSE_MS));
  if (fresh[slot]) return fresh[slot].url;
  const url = await ticketURL(host, id, false, source);
  if (url) {
    fresh[slot] = { url, at: now };
    try {
      await host.kv.put(key, JSON.stringify(fresh));
    } catch {
      // Not kept: the next read mints its own, as before.
    }
  }
  return url;
}
