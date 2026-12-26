// How StashFlow reads a Scene's streams (v1.48.0), for tests of what its versions menu shows.

/**
 * Its `streamSourceKind` (`playback_source.dart`): a stream's kind, by the ending of its address's last
 * part. A word alone counts as one: the fake Ether's tickets name the item, plugin id and all.
 */
export function streamSourceKind(url: string): string {
  const extension = /\.(\w+)$/.exec(url.split("?")[0]!)?.[1]?.toLowerCase() ?? "direct";
  return extension === "m3u8" ? "hls" : extension === "mpd" ? "dash" : extension;
}

/** The kinds its menu has a row for (`streamSourceKinds`, `stream_resolver.dart`). */
const SHOWN = ["direct", "mp4", "webm", "hls", "dash"];

/** The streams its versions menu shows. */
export const shownInMenu = <T extends { url: string }>(streams: T[]): T[] => streams.filter((s) => SHOWN.includes(streamSourceKind(s.url)));
