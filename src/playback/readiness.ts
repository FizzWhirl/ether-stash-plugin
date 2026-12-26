// Each Release's own state, and every question asked of it (play-tiers spec, "Release state").
//
// A torrent is *cached* (a debrid service holds it) or *not held*; one known only by Ether's
// descriptor is a torrent like any other (`debridTorrent`). An NZB is *never checked*, *good* (Ether
// found its articles, `usenet_check`, with when) or *couldn't be checked* (a finished check pass
// kept it without reaching it: its limit ran out, or its indexer did not answer; with when). A pass
// Ether could not check at all (Usenet not set up, the day's checks spent, a background call) leaves each NZB as it
// was, so a never-checked one does not make its Scene Available (play-tiers decision 33).
// A bad NZB is never kept: it is put aside (`PutAside`). Each NZB carries its
// own state, so an NZB stored after a pass (the recent-release feed, a Favourite's Pack Match) is
// never checked whatever was checked before it.
//
// The questions below are the only place a rule reads the state. What each answers:
//
// | state               | playsNow | startsAtOnce | knownToPlay | awaitsFirstCheck | handTier |
// |---------------------|----------|--------------|-------------|------------------|----------|
// | cached              | yes      | yes          | yes         | no               | 1        |
// | not held            | no       | no           | no          | no               | 3 [1]    |
// | never checked       | yes      | no           | no          | yes              | 2        |
// | good                | yes      | yes          | yes         | no               | 1        |
// | couldn't be checked | yes      | yes          | no          | no               | 1        |
//
// [1] A torrent Ether may download (`waitsForDownload`), one known only by its descriptor too; one
// refused under "Cached torrents only" is handed in no tier.
//
// `handTier` answers both what Play hands Ether and what StashFlow's menu offers, in the same
// order (`inTiers`): every Release in a tier and not put aside.
//
// `needsCheck` (checked within a pass): never checked, couldn't be checked, or good and older
// than the pass's limit.
//
// **Play's tiers** (ADR 0007): Play hands Ether every Release not put aside at once, tier 1 first,
// and Ether moves down the list when one fails to open (`kindstream.OpenSources`,
// `internal/kindstream/kindstream.go:526` at 9e06f652a). Each source carries an integer `tier`:
// Ether reorders a run of sources sharing one by its own routing (measured startup, known-cached
// debrid, the owner's Usenet or debrid preference) and lets them overtake each other after its
// grace, but never across tiers (`routeTieredSources`, `:434`; `core.PlayableSource.Tier`). Its
// routing treats a tier's sources as the same quality (`RoutePlayableTier` zeroes the score,
// `internal/resolver/routing.go:524`), so a tier for Ether is one of Play's tiers *and* one
// quality: the owner's quality-profile score and the resolution. A better Release stays ahead of a
// worse one, and a cached torrent and a good NZB of one quality are Ether's to order.

import { capFirst } from "./away.ts";
import { debridTorrent, type Candidate } from "./search.ts";

/** One Release's state. `neither`: no debrid torrent and no NZB (a bare magnet link), which never plays. */
export type ReleaseState =
  | { is: "cached" }
  | { is: "notHeld" }
  | { is: "neverChecked" }
  | { is: "good"; at: number }
  | { is: "couldNotCheck"; at: number }
  | { is: "neither" };

/** A Release's state, from what it carries. */
export function stateOf(c: Candidate): ReleaseState {
  if (debridTorrent(c)) return c.cached === true ? { is: "cached" } : { is: "notHeld" };
  if (!c.nzbRef) return { is: "neither" };
  if (c.usenetOk === true) return { is: "good", at: c.usenetCheckedAt ?? 0 };
  if (c.usenetMissedAt !== undefined) return { is: "couldNotCheck", at: c.usenetMissedAt };
  return { is: "neverChecked" };
}

/** A Usenet Release: an NZB and no torrent. */
export const isUsenet = (c: Candidate) => !c.infoHash && !c.magnet && !c.torrentRef && !!c.nzbRef;

/** Not a download: a cached torrent, or an NZB in any state. What a search keeps and Play hands first. */
export const playsNow = (c: Candidate) => {
  const { is } = stateOf(c);
  return is === "cached" || is === "neverChecked" || is === "good" || is === "couldNotCheck";
};

/**
 * Starts at once, which is what Available (StashFlow's Organized) promises: a cached torrent, a
 * good NZB, or one a finished pass could not reach (Play hands it over without a check).
 */
export const startsAtOnce = (c: Candidate) => {
  const { is } = stateOf(c);
  return is === "cached" || is === "good" || is === "couldNotCheck";
};

/** Known to play: a cached torrent or a good NZB. Until the job has one, it checks the best NZB alone (`checkRound`). */
export const knownToPlay = (c: Candidate) => {
  const { is } = stateOf(c);
  return is === "cached" || is === "good";
};

/** A good NZB: Ether found its articles. */
export const checkedGood = (c: Candidate) => stateOf(c).is === "good";

/** A Usenet Release never checked. */
export const awaitsFirstCheck = (c: Candidate) => isUsenet(c) && stateOf(c).is === "neverChecked";

/** Checked within a pass: Usenet, and never checked, couldn't be checked, or good `staleMs` ago or more. */
export function needsCheck(c: Candidate, now: number, staleMs: number): boolean {
  if (!isUsenet(c)) return false;
  const state = stateOf(c);
  return state.is !== "good" || now - state.at >= staleMs;
}

/**
 * A torrent no debrid service holds yet. Ether queues one such torrent for download when every
 * other source failed and the owner turned "Cached torrents only" off (#708,
 * `settleUncachedReleases`, `internal/plugins/adapters/kindresolver.go:3323` at 9e06f652a); with
 * the setting on it is refused at once, so then it is not kept at all (`downloadRefused`, known
 * from a `debrid_check` answer: a torrent with an info hash). One known only by Ether's descriptor
 * is such a torrent too (play-tiers decision 15): Ether fetches it through the plugin to open it
 * (`resolveTorrent`, :4312, from `openPreparedRelease`, :4403) and counts it a torrent in both
 * #708 and #853 (`isTorrentReleaseSource`, :3271).
 */
export const waitsForDownload = (c: Candidate) => stateOf(c).is === "notHeld" && c.downloadRefused !== true;

/** Play's tier for a Release (ADR 0007), or null when it is handed in none (a bare magnet, a torrent that cannot be downloaded). */
export function handTier(c: Candidate): 1 | 2 | 3 | null {
  const { is } = stateOf(c);
  if (is === "cached" || is === "good" || is === "couldNotCheck") return 1;
  if (is === "neverChecked") return 2;
  return waitsForDownload(c) ? 3 : null;
}

/** A Release as Play hands it over: with Ether's `tier`. */
export interface Tiered<C extends Candidate> {
  release: C;
  tier: number;
}

/**
 * Releases in Play's order: tier 1, 2, 3, each in the order given with the away cap's first
 * (`capFirst`), and each with Ether's `tier`: Play's tier times 100 plus a count that steps on at
 * each change of quality (score, resolution) inside it, so only Releases alike share one.
 */
export function inTiers<C extends Candidate>(releases: readonly C[], cap = 0): Tiered<C>[] {
  const out: Tiered<C>[] = [];
  for (const tier of [1, 2, 3] as const) {
    let last: string | undefined;
    let step = -1;
    for (const release of capFirst(releases.filter((c) => handTier(c) === tier), cap)) {
      const quality = `${release.score ?? ""}|${release.resolution ?? ""}`;
      if (quality !== last) step = Math.min(step + 1, 99);
      last = quality;
      out.push({ release, tier: tier * 100 + step });
    }
  }
  return out;
}

/** The Release less its state, for Ether: the state is the plugin's own. */
export function withoutState<C extends Candidate>(c: C): C {
  const { usenetOk: _ok, usenetCheckedAt: _at, usenetMissedAt: _missed, ...rest } = c;
  return rest as C;
}

/** An NZB Ether found complete at `now`: *good*. */
export const asGood = <C extends Candidate>(c: C, now: number): C => ({ ...withoutState(c), usenetOk: true, usenetCheckedAt: now });

/**
 * The Release as a finished check pass keeps it: an NZB it did not find good (never checked, or
 * not reached again) is *couldn't be checked* from `now`; anything else as it was.
 */
export function afterPass<C extends Candidate>(c: C, now: number): C {
  const { is } = stateOf(c);
  return is === "neverChecked" || is === "couldNotCheck" ? { ...withoutState(c), usenetMissedAt: now } : c;
}
