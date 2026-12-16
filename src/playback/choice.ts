// Choosing a Release by hand (plan §5.5): StashFlow's stream menu lists each stored Release, and
// the one picked plays without falling over to another version.
//
// **How the choice reaches the resolver** (Ether v0.3.17, #661): every `PlayableSource` the
// resolver returns has a stable `id`, `r-<token>`. The menu's link mints
// `frontend.streamURL(itemRef, {source: id})`; Ether keeps the id in the ticket, passes it to
// `resolve` as `source`, and opens exactly the source with that id, with no fail-over. Ether's own
// apps (Vela's versions list, Plex "Play Version") offer the same sources by their labels.
//
// Until v0.3.17 the choice rode in the ticket's part index, which v0.3.17 now refuses for an item
// that declares no parts (a Scene): that stopgap is gone, and the menu needs v0.3.17.
//
// **Tokens are the Release's identity, not its rank:** a short hash of its key (and its file, for
// a Scene inside a pack), so a menu loaded before a re-rank still plays what it showed.

import type { Candidate } from "./search.ts";
import { debridTorrent, releaseKey } from "./search.ts";

/** A Release's token: six hex digits, the same whatever its rank. */
export function releaseToken(c: Candidate): string {
  const key = releaseKey(c) + (c.file ? `|${c.file}` : "");
  // FNV-1a, 32 bits; the top 24 kept.
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ((h >>> 8) & 0xffffff).toString(16).padStart(6, "0");
}

const TOKEN = /^[0-9a-f]{6}$/;

/** Whether a menu link's `resolution` parameter is a well-formed token. */
export const isToken = (token: string) => TOKEN.test(token);

/** The stable `PlayableSource.id` for a token: `r-` and the token. */
export const sourceOfToken = (token: string) => `r-${token}`;

/** The stable `PlayableSource.id` of a Release. */
export const sourceIdOf = (c: Candidate) => sourceOfToken(releaseToken(c));

/** The token a resolve request's `source` names; null when absent or not one of ours. */
export function tokenOfSource(source: unknown): string | null {
  if (typeof source !== "string") return null;
  const m = /^r-([0-9a-f]{6})$/.exec(source);
  return m ? m[1]! : null;
}

/** `2160p` from a release or file name, or null. */
function resolutionInName(name: string | undefined): string | null {
  if (!name) return null;
  const m = /(?:^|[^0-9a-z])(4320|2160|1440|1080|720|576|540|480|360)p(?![a-z])/i.exec(name);
  if (m) return `${m[1]}p`;
  return /(?:^|[^0-9a-z])(4k|uhd)(?![a-z0-9])/i.test(name) ? "2160p" : null;
}

/**
 * The picture height as release names write it: a pack's file name first (the pack's own name
 * speaks for all its files), then the height Ether read from the release name, then the name.
 */
export function resolutionOf(c: Candidate): string {
  const fromFile = resolutionInName(c.file?.split(/[\\/]/).pop());
  if (fromFile) return fromFile;
  if (typeof c.resolution === "number" && c.resolution > 0) return `${c.resolution}p`;
  return resolutionInName(c.title) ?? "Unknown";
}

/** A size as people read it: `4.2 GB`, `850 MB`. */
export function humanSize(bytes: number): string {
  const GB = 1024 ** 3;
  const MB = 1024 ** 2;
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / MB))} MB`;
}

/**
 * The name shown for a torrent the debrid service holds. Ether's `debrid_check` says only whether a
 * torrent is cached, not by which service, and a plugin cannot read Ether's debrid settings, so the
 * generic name stands in (2026-11-22: "Debrid", beside "Usenet"), whichever service the owner uses. Asked upstream to
 * name the holding service per torrent (ether#704, `cachedBy`); use it when Ether sends it.
 */
export const DEBRID_NAME = "Debrid";

/** The service a cached torrent streams from: the first Ether names (`cachedBy`, v0.3.18), else `DEBRID_NAME`. */
export function debridName(c: Candidate): string {
  const name = c.cachedBy?.find((s) => typeof s?.name === "string" && s.name.trim() !== "")?.name?.trim();
  return name ? name.slice(0, 40) : DEBRID_NAME;
}

/**
 * How a Release is described: `2160p · 4.2 GB · Debrid`. The last part names where it streams
 * from: the debrid service for a torrent it holds (`DEBRID_NAME`); "Usenet" for an NZB; "torrent"
 * for one that must be fetched first; "pack" a file inside a multi-Scene release. The label of its
 * `PlayableSource`, so Ether's own version lists read the same.
 */
export function releaseDescription(c: Candidate): string {
  const size = c.file ? c.fileSize : c.size;
  const how = debridTorrent(c) && c.cached ? debridName(c) : c.nzbRef ? "Usenet" : "torrent";
  return [resolutionOf(c), ...(size ? [humanSize(size)] : []), how, ...(c.file ? ["pack"] : [])].join(" · ");
}

/**
 * The menu's label: `MP4 2160p · 4.2 GB · Debrid`. StashFlow drops the first word and shows the
 * rest in its Resolution column.
 */
export const releaseLabel = (c: Candidate) => `MP4 ${releaseDescription(c)}`;
