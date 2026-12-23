---
status: accepted (2026-12-19, feature theporndb-catalogue, spec docs/stashdb-scopes); amends ADR-0003 (the whole of StashDB becomes one Scope of three) and ADR-0008 (ThePornDB's imports roll off when untouched)
---

# The Catalogue is a Scope plus Scenes looked up, for both Catalogue sources

ADR-0003 put the whole of StashDB into Ether's item store, and that held: 1.13M Scenes fit Ether's
2,000,000-item cap and build in hours on PostgreSQL. ADR-0008 made ThePornDB a second source but
imported it selectively, and the ThePornDB feature then grew lookups within a Viewer's request, so
a Scene nobody imported can still be found. Two things changed:

- **ThePornDB cannot be held whole, and never will be.** Measured 2026-12-19 (1,420 paced requests,
  `year=` totals and sampled days, the creator-site rule of `theporndb/keep.ts`): about **8.8M
  Scenes** (range 8.4–9.3M), of which about **2.7M are studio Scenes** (2.1–3.3M; the share falls
  from 99% in 2008 to 11% in 2026). Either is over Ether's 2,000,000-item cap on its own, before
  prod's ~1M add-on rows; at ~28 KB an item in Ether's database the studio Scenes alone are 60–90
  GB. Walking it all is about 356,000 requests, 12 days at the pace, and studio-only saves no
  requests (creator sites cannot be left out in the request). Only a window fits: about one recent
  year of studio Scenes.
- **The whole of StashDB is too much for many Owners.** Hours to build, tens of gigabytes (prod: 32
  GB of StashDB field rows), and SQLite struggles with it. Most Owners watch a small, recent share.
  The only way to hold less was "Released from (year)", which made older Scenes unfindable.

**So, for both sources, the Catalogue is a Scope imported ahead plus Scenes looked up as Viewers
ask.** StashDB's Scope is the Owner's choice of three, made at set-up with no default: the whole
(ADR-0003, unchanged for those who choose it), from a year on, or Recent days only. ThePornDB's is
its recent days and Favourites' histories (and, until #88 removed the list, always-imported Studios'). Outside the Scope, a search or
a Studio's, Performer's or Tag's page looks Scenes up within the Viewer's request, through one
source-neutral module with an adapter a source. What is looked up and left untouched leaves after
the Rolling window, so a small Catalogue stays small; whatever a Viewer touched stays for good.

## What stays as it is

- An install that chose the whole of StashDB: every Scene in Ether, nothing looked up or removed.
- (Corrected 2026-12-23, #110, #113.) No v1 install keeps its Scope: an update from 1.0 is a
  reinstall, since the Performers library was removed, so the Scope is chosen afresh. From the next
  release on, an update reads what the release before it wrote.
- Matching, Play, Local files and Releases: a looked-up Scene is an ordinary Scene.

## Consequences

- A Scene can be removed and come back: its id is stable, so Watch history, Favourites and
  Releases keyed by it still apply, but an Ether-native state written in Ether's own apps by a
  Viewer who never uses StashFlow or Kodi is not seen (Ether sends no event for a favourite or a
  playlist entry, and reads viewer state only in that Viewer's adapter request), so such a Scene can
  be removed. Ether's state does not return with a re-written id (measured 2026-12-19, #66: it is keyed by
  a sequence number a re-written item never gets back), so such a removal loses it for good. The
  removal runs even when the Owner publishes the Scenes library to Ether's own apps (the Owner,
  2026-12-20); the Rolling window setting's help warns of it.
- Lists and counts of a Studio, Performer or Tag come from the source within the request, so their
  speed rests on StashDB's and ThePornDB's answers and ThePornDB's pace, not Ether alone.
- Narrowing a Scope deletes up to a million items; it runs as Background work, a page at a time.

## Considered options

- **Keep the whole of StashDB as the only way.** Leaves Owners on small machines or SQLite with no
  working install, and ThePornDB still needs lookups anyway.
- **"From a year" alone, with no lookups.** Older Scenes become unfindable (ADR-0003's objection
  to excluding at import).
- **Import ThePornDB whole, or studio Scenes only.** Over Ether's item cap either way (above).
- **A name index of either source, looked up from blobs or KV** (research 2026-12-19). Neither
  source publishes a bulk download like TMDB's daily export; KV allows 50 MiB and 10,000 keys in
  all; durable blobs share 1 GiB with the Pack store and every byte written leaks in the instance.
- **Keep looked-up Scenes for good.** The Catalogue then grows without end, back towards the size
  the Scope was chosen to avoid.
