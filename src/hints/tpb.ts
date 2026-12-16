// The TPB 4K Porn addon as a Hint provider (plan D6, §5.1).
//
// The addon has already matched torrents to StashDB Scenes on its own server, and answers a
// Stremio stream request for `stash:<StashDB id>` in about 0.1 s (measured 2026-11-20) with the
// release name and info hash. That is fast enough to ask while Ether waits on `resolve`, so a
// hinted torrent can be the first thing Ether tries. It only knows Scenes it has matched,
// mostly recent ones; anything else answers with no streams.
//
// On unless the owner turns it off; its address is built in (`hints/providers.ts`, which also sets
// a failing provider aside for a while). Until 2026-11-24 the address was a setting.
// Every name still has to Match the Scene by rule (f); the addon's own labels are wrong about
// 5% of the time (research/release-matching.md).

import type { Host } from "../host.ts";
import { noteOutcome, PROVIDERS, providerReady } from "./providers.ts";
import { releaseMatchesScene, type SceneFacts } from "../matching/rule-f.ts";
import type { Candidate } from "../playback/search.ts";

/** The setting that turns the addon on. */
export const TPB_SETTING = PROVIDERS.tpb.setting;
/** The addon's address. */
export const TPB_ADDRESS = PROVIDERS.tpb.base;
/** How long `resolve` waits for the addon, out of the ~5 s Ether gives it. */
export const HINT_TIMEOUT_MS = 2000;

/** The addon's address while it is on and not set aside after failing; null otherwise. */
export async function tpbAddonBase(host: Host, now = Date.now()): Promise<string | null> {
  return (await providerReady(host, "tpb", now)) ? TPB_ADDRESS : null;
}

/** One Stremio stream, as far as a hint needs it. */
interface Stream {
  infoHash?: unknown;
  fileIdx?: unknown;
  name?: unknown;
  title?: unknown;
  description?: unknown;
  behaviorHints?: { filename?: unknown; videoSize?: unknown } | null;
}

/** The text lines a stream carries, where the release name is one of them. */
function namesOf(stream: Stream): string[] {
  const texts = [stream.description, stream.title, stream.behaviorHints?.filename];
  return texts
    .flatMap((t) => (typeof t === "string" ? t.split("\n") : []))
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

export interface HintAnswer {
  /** Torrents whose name Matches the Scene, as Releases. */
  releases: Candidate[];
  /** Every release name the addon gave, matched or not, for exact-name searches later. */
  names: string[];
  /** Why there is no answer, when the request itself failed. */
  error?: string;
}

/**
 * Ask the addon for one Scene's torrents and keep those whose name Matches it by rule (f).
 * Never throws: an unreachable or unapproved addon is "no hint", with the reason in `error`.
 */
export async function tpbHints(host: Host, base: string, sceneId: string, facts: SceneFacts): Promise<HintAnswer> {
  const url = `${base}/stream/Porn/stash:${encodeURIComponent(sceneId)}.json`;
  let streams: Stream[];
  try {
    const response = await host.http.fetch({ url, headers: { Accept: "application/json" }, timeoutMs: HINT_TIMEOUT_MS });
    if (response.status !== 200) {
      const error = `the addon answered HTTP ${response.status}`;
      // A 404 is an answer about this Scene; anything else is the addon not working.
      if (response.status !== 404) await noteOutcome(host, "tpb", false, Date.now(), error);
      return { releases: [], names: [], error };
    }
    const parsed = JSON.parse(response.body) as { streams?: unknown };
    streams = Array.isArray(parsed.streams) ? (parsed.streams as Stream[]) : [];
    await noteOutcome(host, "tpb", true, Date.now());
  } catch (caught) {
    const error = errorMessage(caught);
    await noteOutcome(host, "tpb", false, Date.now(), error);
    return { releases: [], names: [], error };
  }

  const releases: Candidate[] = [];
  const names: string[] = [];
  const seen = new Set<string>();
  for (const stream of streams) {
    const raw = namesOf(stream);
    const lines = raw.map(uncut);
    names.push(...lines.filter((l) => /\d/.test(l) && l.length >= 10));
    if (typeof stream.infoHash !== "string" || !/^[0-9a-f]{40}$/i.test(stream.infoHash)) continue;
    const hash = stream.infoHash.toLowerCase();
    if (seen.has(hash)) continue;
    const at = lines.findIndex((line) => releaseMatchesScene(facts, line));
    if (at < 0) continue;
    seen.add(hash);
    const title = lines[at]!;
    // The size and height as the addon gives them (`behaviorHints.videoSize`, the stream's name
    // `🧲 Torrent 1080p`), else as its text or the release name says, else the cut name's tail.
    const texts = [typeof stream.name === "string" ? stream.name : "", ...lines];
    const hinted = Number(stream.behaviorHints?.videoSize);
    const size = Number.isFinite(hinted) && hinted > 0 ? hinted : texts.map(sizeIn).find((s) => s !== undefined);
    const resolution = texts.map(heightIn).find((h) => h !== undefined) ?? heightOfCut(raw[at]!);
    releases.push({
      infoHash: hash,
      title,
      indexer: "TPB 4K Porn",
      ...(typeof stream.fileIdx === "number" ? { fileIndex: stream.fileIdx } : {}),
      ...(size !== undefined ? { size } : {}),
      ...(resolution !== undefined ? { resolution } : {}),
    });
  }
  return { releases, names: [...new Set(names)] };
}

/**
 * The addon cuts release names at 63 characters, sometimes inside the last word (`… Needs BBC XXX
 * 108` for `1080p`, `… XXX 4`; seen live 2026-11-21). Names this long lose a last word that is
 * only the start of a quality or format word, so neither a label nor an exact-name search shows
 * a cut word.
 */
export const CUT_NAME_LENGTH = 60;
const TAIL_WORDS = ["4320p", "2160p", "1440p", "1080p", "720p", "576p", "540p", "480p", "360p", "4k", "uhd", "mp4", "mkv", "x264", "x265", "h264", "h265", "hevc", "webrip", "web-dl", "xxx"];
const HEIGHTS = [4320, 2160, 1440, 1080, 720, 576, 540, 480, 360];

export function uncut(name: string): string {
  const text = name.trim();
  if (text.length < CUT_NAME_LENGTH) return text;
  const m = /\s(\S+)$/.exec(text);
  if (!m) return text;
  const word = m[1]!.toLowerCase();
  return TAIL_WORDS.some((w) => w !== word && w.startsWith(word)) ? text.slice(0, m.index).trim() : text;
}

/** The picture height a text names (`1080p`, `4K`), if any. */
export function heightIn(text: string): number | undefined {
  const m = /(?:^|[^0-9a-z])(4320|2160|1440|1080|720|576|540|480|360)p(?![a-z])/i.exec(text);
  if (m) return Number(m[1]);
  return /(?:^|[^0-9a-z])(?:4k|uhd)(?![a-z0-9])/i.test(text) ? 2160 : undefined;
}

/** The height a cut name's last word starts (`… XXX 108` → 1080), when only one height starts so. */
function heightOfCut(name: string): number | undefined {
  const text = name.trim();
  if (text.length < CUT_NAME_LENGTH) return undefined;
  const m = /\s(\d{2,3})$/.exec(text);
  if (!m) return undefined;
  const options = HEIGHTS.filter((h) => String(h).startsWith(m[1]!) && String(h) !== m[1]);
  return options.length === 1 ? options[0] : undefined;
}

/** A size a text gives (`💾 4.0 GB`, `850 MB`), in bytes. */
export function sizeIn(text: string): number | undefined {
  const m = /(?:^|[^0-9a-z.])(\d+(?:[.,]\d+)?)\s*(TB|TiB|GB|GiB|MB|MiB)(?![a-z])/i.exec(text);
  if (!m) return undefined;
  const unit = m[2]!.toUpperCase().replace("I", "");
  const power = unit === "TB" ? 4 : unit === "GB" ? 3 : 2;
  const bytes = Number(m[1]!.replace(",", ".")) * 1024 ** power;
  return Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes) : undefined;
}

/**
 * A host error as a sentence. Ether wraps faults as `__ETHER_FAULT__{"code","message"}`
 * (measured on Ether main, 2026-11-20), e.g. the "needs owner approval" message.
 */
export function errorMessage(caught: unknown): string {
  const text = caught instanceof Error ? caught.message : String(caught);
  const at = text.indexOf("__ETHER_FAULT__");
  if (at < 0) return text;
  try {
    const fault = JSON.parse(text.slice(at + "__ETHER_FAULT__".length)) as { message?: unknown };
    if (typeof fault.message === "string") return fault.message;
  } catch {
    // Not the shape we know: show it as it came.
  }
  return text;
}

/** A release name as an indexer search term: without the uploader tag (`[XC]`). */
export function exactNameQuery(name: string): string {
  return name.replace(/\s*\[[^\]]*\]\s*$/, "").trim();
}
