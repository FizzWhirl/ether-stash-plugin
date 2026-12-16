// A Scene's Local files as the playback resolver's sources: Ether's `file` pattern, a path inside a
// picked folder (checked live on v0.3.22: it plays through the adapter's `media` reply, with
// Range, for an item upserted `playable: true`).

import type { Host } from "../host.ts";
import { humanSize } from "../playback/choice.ts";
import { absolutePath } from "./roots.ts";
import { fileDigits, fnv1a, LocalFileStore, type LocalFileRecord } from "./store.ts";

/**
 * Each of a Scene's Local files' source ids (a Release's is `r-<token>`): `l-` and six hex digits.
 * A file's is its MD5's first six, or its oshash's when it has no MD5 (`fileDigits`), so it stays the
 * same when the file moves (a Viewer's remembered pick follows it, `stash/versions.ts`). Files with the
 * same contents share them: the one seen first keeps that id, and each later one takes six digits of
 * an FNV-1a hash of them and its place,
 * so the versions menu tells them apart and a pick plays that file alone.
 */
function sourceIds(files: LocalFileRecord[]): Map<LocalFileRecord, string> {
  const ids = new Map<LocalFileRecord, string>();
  const taken = new Set<string>();
  const firstSeen = [...files].sort((a, b) => a.seenAt - b.seenAt || a.root.localeCompare(b.root) || a.path.localeCompare(b.path));
  for (const r of firstSeen) {
    let id = `l-${fileDigits(r).slice(0, 6)}`;
    for (let salt = 0; taken.has(id); salt++) id = `l-${fnv24(`${fileDigits(r)}\u0000${r.root}\u0000${r.path}\u0000${salt}`)}`;
    taken.add(id);
    ids.set(r, id);
  }
  return ids;
}

const fnv24 = (text: string): string => (fnv1a(text) & 0xffffff).toString(16).padStart(6, "0");

const MIME: Record<string, string> = {
  mp4: "video/mp4", m4v: "video/mp4", mkv: "video/x-matroska", webm: "video/webm", mov: "video/quicktime",
  avi: "video/x-msvideo", wmv: "video/x-ms-wmv", ts: "video/mp2t", m2ts: "video/mp2t", flv: "video/x-flv", mpg: "video/mpeg", mpeg: "video/mpeg",
};

/**
 * The extensions of video files, wider than the types above that play: a file Ether could not read
 * is most often in an old or broadcast format (`.vob`, `.rmvb`, `.mts`), and it is one the Owner
 * needs to hear of. Ether's own local scan takes the first three rows as videos (`videoExts`,
 * `internal/localmedia/scan/kinds.go`, v0.4.1); the rest are other common video containers.
 */
const VIDEO_EXTENSIONS = new Set([
  ...["mkv", "mp4", "m4v", "avi", "mov", "wmv", "webm", "ts", "m2ts", "mts", "mpg", "mpeg"],
  ...["flv", "ogv", "3gp", "rmvb", "divx", "vob"],
  ...["asf", "rm", "xvid", "3g2", "m2t", "ogm", "f4v", "mxf", "mpe", "mpv", "m1v", "m2v", "dv", "qt", "vro", "tp", "trp"],
  ...Object.keys(MIME),
]);

/**
 * Whether a file's name is a video's (`VIDEO_EXTENSIONS`). The scan itself goes by the probe,
 * whatever the name (`scan.ts`); this tells a video Ether could not read from a picture or a text
 * file among the files it set aside.
 */
export const hasVideoName = (path: string): boolean => {
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 && VIDEO_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
};

/** The file's type, from its container as probed, else its extension. */
export function mimeOf(record: Pick<LocalFileRecord, "path" | "probe">): string {
  const container = (record.probe?.container ?? "").toLowerCase();
  if (container.includes("matroska") || container === "mkv") return "video/x-matroska";
  if (container.includes("webm")) return "video/webm";
  const ext = (record.path.split(".").pop() ?? "").toLowerCase();
  return MIME[ext] ?? "video/mp4";
}

/** "Local file", or "Local file 2" for the second of files that would show alike (`alikeNumbers`). */
export const localFileName = (alike?: number): string => (alike ? `Local file ${alike}` : "Local file");

const labelOf = (r: LocalFileRecord, alike?: number) => [r.probe?.height ? `${r.probe.height}p` : null, localFileName(alike)].filter(Boolean).join(" · ");

export interface LocalSource {
  id: string;
  label: string;
  pattern: "file";
  path: string;
  mime: string;
  size: number;
  durationSec?: number;
  /** The picture width as probed, when known. */
  width?: number;
  /** The picture height as probed, when known. */
  height?: number;
  /**
   * Its number among the Scene's Local files that would show alike (same type, resolution and size
   * as shown), from 2 for the second one seen: "Local file 2" (live trial 2026-11-27: two identical
   * menu entries).
   */
  alike?: number;
}

/** Whether a menu link or a resolve request names a Local file (`l-` and six hex digits). */
export const isLocalSourceId = (id: unknown): id is string => typeof id === "string" && /^l-[0-9a-f]{6}$/.test(id);

/**
 * StashFlow's versions-menu label for a Local file: `MKV 2160p · 6.0 GB · Local file`. StashFlow
 * drops the first word, as for a Release (`releaseLabel`). No folder is shown (grilling decision 16).
 */
export function localMenuLabel(source: LocalSource): string {
  const container = containerOf(source.mime).toUpperCase();
  return [`${container}${source.height ? ` ${source.height}p` : ""}`, humanSize(source.size), localFileName(source.alike)].join(" · ");
}

/** A file type's short name, as StashFlow's file details give a Scene's format: `mp4`, `mkv`, `wmv`… */
export function containerOf(mime: string): string {
  return Object.entries(MIME).find(([, m]) => m === mime)?.[0] ?? "mp4";
}

/**
 * The Scene's Local files as sources, best first: the highest resolution, the larger file on a tie
 * (local library ticket 11), so a Play with no choice plays the best file.
 */
export async function localFileSources(host: Host, sceneId: string): Promise<LocalSource[]> {
  const files = await new LocalFileStore(host.kv).forScene(sceneId).catch(() => []);
  const ids = sourceIds(files);
  const alike = alikeNumbers(files);
  // Files alike: the first seen first, so the menu reads "Local file", "Local file 2".
  const best = [...files].sort((a, b) => (b.probe?.height ?? 0) - (a.probe?.height ?? 0) || b.size - a.size || (alike.get(a) ?? 1) - (alike.get(b) ?? 1));
  return best.map((r) => ({
    id: ids.get(r)!,
    label: labelOf(r, alike.get(r)),
    pattern: "file" as const,
    path: absolutePath(r.root, r.path),
    mime: mimeOf(r),
    size: r.size,
    ...(r.probe?.durationSec ? { durationSec: r.probe.durationSec } : {}),
    ...(r.probe?.width ? { width: r.probe.width } : {}),
    ...(r.probe?.height ? { height: r.probe.height } : {}),
    ...(alike.has(r) ? { alike: alike.get(r)! } : {}),
  }));
}

/** Each file's number among the files that would show alike, by when each was first seen (the first has none). */
function alikeNumbers(files: LocalFileRecord[]): Map<LocalFileRecord, number> {
  const out = new Map<LocalFileRecord, number>();
  const seen = new Map<string, number>();
  const firstSeen = [...files].sort((a, b) => a.seenAt - b.seenAt || a.root.localeCompare(b.root) || a.path.localeCompare(b.path));
  for (const r of firstSeen) {
    const key = `${mimeOf(r)}|${r.probe?.height ?? 0}|${humanSize(r.size)}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    if (n > 1) out.set(r, n);
  }
  return out;
}
