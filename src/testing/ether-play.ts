// Ether opening a resolver's answer at Play, as far as the plugin's tests need it (v0.3.28,
// `9e06f652a`, `internal/plugins/adapters/kindresolver.go`): the sources in the order given
// (`kindstream.OpenSources`); a torrent opens only when a debrid service holds it (`Acquire` is the
// cache check), an NZB opens (this double knows no articles). When none opens:
//
// - **`sources` beside `pending`** (#853, `tryPendingFallback`, :3233): the pending job starts only
//   when every source failed as a torrent not cached that Ether may not fetch, which is the owner's
//   "Cached torrents only" (`debridCachedOnly`, :3220; the plugin sets no source's own
//   `CachedOnly`). Any other failure ends the Play with no job.
// - Otherwise, with "Cached torrents only" off, Ether queues the first torrent not cached for
//   download and says it is preparing (`settleUncachedReleases`, :3323, #708).
//
// A torrent known only by Ether's descriptor (`torrentRef`) is a torrent in both (`isTorrentReleaseSource`,
// :3271): Ether fetches it through the plugin to open or queue it (`resolveTorrent`, :4312, from
// `openPreparedRelease`, :4403). This double holds no such torrent cached (it knows no info hash
// for it), so one fails as not cached, and may be queued.
//
// An answer of `pending` with no sources starts its job at once.

/** A source as the resolver hands it over (the fields this double reads). */
interface Source {
  release?: { infoHash?: string; magnet?: string; torrentRef?: string; nzbRef?: string };
}

/** What a Play of one resolver answer came to. */
export type PlayOutcome =
  | { plays: Source }
  | { job: string }
  | { queued: Source }
  | { failed: true };

const isTorrent = (s: Source) => !!(s.release?.infoHash || s.release?.magnet || s.release?.torrentRef);

/** Ether's Play of `answer`, with the info hashes a debrid service holds and the owner's "Cached torrents only". */
export function etherPlay(answer: unknown, ether: { cached?: string[]; cachedOnly: boolean }): PlayOutcome {
  const a = (answer ?? {}) as { sources?: Source[]; pending?: boolean; job?: string };
  const sources = a.sources ?? [];
  const held = new Set((ether.cached ?? []).map((h) => h.toLowerCase()));
  if (sources.length === 0) return a.pending && a.job ? { job: a.job } : { failed: true };
  const opens = (s: Source) => (isTorrent(s) ? !!s.release?.infoHash && held.has(s.release.infoHash.toLowerCase()) : !!s.release?.nzbRef);
  const winner = sources.find(opens);
  if (winner) return { plays: winner };
  // Every source failed. The pending job only when each was a torrent not cached, under cached-only.
  if (a.pending && a.job && ether.cachedOnly && sources.every(isTorrent)) return { job: a.job };
  const uncached = sources.find(isTorrent);
  if (!ether.cachedOnly && uncached) return { queued: uncached };
  return { failed: true };
}
