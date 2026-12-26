---
status: accepted (2026-12-02, feature play-tiers); strengthened if braedonsaunders/ether#1069 ships
---

# Play hands Ether every Release at once; the plugin checks only to decide Available

A Viewer used to wait at Play for a Usenet check even when a cached torrent or a good NZB was
stored, and a Pack file waiting for its own check, in a Scene with no cached torrent, sent every
Play back to `pending` for as long as Ether could not make the check. The plugin was checking
Releases that Ether would try, and move past, by itself. **So Play hands Ether every Release not
Put aside, at once, in three tiers**, and Ether moves down the list when one fails to open:

1. cached torrents, NZBs found good, and NZBs a finished check pass could not reach;
2. NZBs never checked;
3. torrents no debrid service holds (Ether may queue one for download).

Each Release's `tier` is set, so Ether's ranked window reorders only within a tier
(`kindstream.go:408, :473`). A whole-Scene Play, a retry after Ether names failed Releases, and a
part request all hand over the same tiers. Play waits only when the Scene has nothing stored and
must be searched, and then only for the search: the prepare job hands over as soon as the search
and the debrid answers are in, and goes on checking the top NZBs afterwards. The menu offers the
same Releases in the same order; a pick plays alone with `fallback: true`, and Ether opens the
rest if it fails at open (`kindresolver.go:687-693`).

**Usenet checks are spent only on deciding that a Scene is Available**: a Play's own job, the Pack
check queue (only Pack files of a Scene not yet Available, within the day's allowance), and the
running-time probe. A check that finds an NZB good lifts it into tier 1; a bad verdict Puts it
aside. Nothing checks every unchecked NZB in the background.

## Why

- **Ether moves down a plugin's list itself at open**, for torrents and NZBs alike
  (`kindstream.OpenSources`, `kindstream.go:526`): two opens in flight, a 2 s grace, 30 s a
  Release. A debrid error, an uncached torrent, a wrong running time and missing head articles all
  fail at open. Opening a torrent is itself the debrid cache check (`Acquire`,
  `debrid/service.go:1248`, ~0.3–1 s), and Ether remembers "cached" 12 h and "not cached" 30 min.
  A check before Play only repeats what the open finds, and the Viewer waits for it.
- **Every player but a frontend adapter's switches mid-stream.** Vela, Silo, Plex, Jellyfin/Emby
  (Infuse too), Stremio, Xtream, DLNA and WebDAV play a plugin kind through Ether's playback
  session (`sessions/broker.go:667-674`, `sessions/kind_plan.go:177`): HLS output switches at the
  playhead with no break, up to 6 times; a direct-play byte range switches too, but the player must
  restart (409 "source changed", `playback/serve.go:242-248`). StashFlow plays through the Stash
  adapter, a plain range server (`frontendadapter/media.go:215`), and has no switch.
- **Ether never article-checks a plugin's NZBs at Play**: `openPreparedRelease`
  (`adapters/kindresolver.go:4388`) fetches the NZB and opens it from its head and archive headers
  only. An NZB missing middle parts opens, plays and dies part-way through. Only the plugin's
  `usenet_check` looks at the articles, so its verdict is what tells a good NZB (tier 1, the Scene
  Available) from one never checked (tier 2).
- **A Play's checks are cheap; background checks are scarce.** Only a pending resolve's job is
  foreground (`action_jobs.go:569-571`): its `usenet_check` spends only the 20 a minute. Owner and
  scheduled jobs are background calls and spend the daily allowance, about 20 uncached a UTC day
  (ether#735). So the background checks go only where they can make a Scene Available.

The cost is tier 2 on StashFlow: an NZB never checked that is missing middle parts plays, then stops,
and StashFlow has no switch to the next Release. On every other player Ether switches. Tier 2 sits
below every Release a check or debrid has vouched for, so it is reached only when those are gone.

## Considered options

- **Check before Play** (what was built before). Rejected: the Viewer waits for a check whose findings,
  but for missing middle parts, the open finds anyway, and a check that cannot be made
  (no allowance, a Pack file waiting its turn) leaves Play `pending` with nothing handed over.
- **A background queue for every unchecked NZB.** Rejected: the daily allowance of about 20 cannot
  cover them, and checking an extra version of a Scene already Available makes nothing Available.
  An extra version sits in tier 2 unchecked; a Scene that stops being Available queues its
  unchecked Pack files again.
- **Hide an NZB waiting for its own check from the menu**, and play a pick of one as a whole-Scene
  Play. Rejected with the tiers: the menu offers every Release not Put aside, so a Viewer can pick
  another version when one fails.

## Consequences

- A Scene is Available through a tier-1 Release or a Local file (ADR 0005). On install, the Scenes
  Available only through NZBs with no verdict (19 on live, 2026-12-02) leave Available until a
  Play's job checks them.
- The search skips (the feed's new Release, the Hint provider lookup, Prepared ahead) apply only to
  a Scene with a tier-1 Release, so a Scene with only tier-2 or tier-3 Releases still gains new
  ones.
- Ether's saved winner (15 min) is reopened even if its NZB failed to play
  (`kindresolver.go:3054`; read in source, untested). If live shows a Viewer handed a failed NZB
  again within 15 minutes, that is a further upstream question.

## What would change it

- **Ether's playback session for a frontend adapter's media reply** strengthens this decision:
  asked as [braedonsaunders/ether#1069](https://github.com/braedonsaunders/ether/issues/1069)
  (filed 2026-12-02). StashFlow would
  then switch at the playhead like every other player, and tier 2 would carry no risk there either.
  Serving StashFlow through it is a spec of its own, measured on live.
- **Ether article-checking a plugin's NZBs at Play**, as it does its own movie NZBs (`validateOne`,
  `resolver/candidate_prepare.go:272`), would let the plugin drop more of its own: an NZB missing
  middle parts would fail at open like any other bad Release, so tier 2 would carry no risk on any
  player, and the plugin would check an NZB only to decide Available.

Ether facts read in v0.3.28 (`9e06f652a`) source on 2026-12-02, not tested live; recorded in the
`ether-plugins` skill (sources.md "The Play path end to end", frontend-adapters.md, runtime.md).
Decisions: [play-tiers grilling notes](../play-tiers/grilling-notes.md) 11, 12, 13 and 17.
