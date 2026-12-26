---
status: accepted (2026-12-18, feature theporndb-catalogue); amends ADR-0001's "ThePornDB: deferred"
---

# ThePornDB as a second Catalogue source, usable on its own, imported selectively

ADR-0001 made StashDB the Catalogue and deferred ThePornDB "once matching across the two is
designed". What changed: **StashDB is invite-only**, so many Owners cannot get a key, and without
one the plugin has no Catalogue. ThePornDB issues API tokens to registered accounts. For those
Owners it is the only Catalogue the plugin can have.

**So an install takes a Catalogue source per key: StashDB, ThePornDB, or both.** With only a
ThePornDB key the plugin works fully (browse, Play, Local files, StashFlow). With both, StashDB is
the Catalogue of record and ThePornDB fills only what StashDB lacks. **ThePornDB is never imported
whole**: it grows from what the Owner can play and what Viewers care about.

## What stays as it is

- Matching. Rule (f), Pack matching, the tiebreak and Play read plain Scene facts
  (`src/matching/rule-f.ts`, `src/matching/facts.ts`); a ThePornDB Scene maps to the same facts.
- Every existing StashDB item, id, Favourite and Watch history entry (v1 compatibility). ThePornDB
  items carry a `tpdb-` id prefix, as Local Scenes carry `local-`, so nothing is rewritten.
- Releases come from Ether's sources only (ADR-0001's second half).

## What is imported from ThePornDB

No list of Studios to pick, and no Studio named in code (generic rules only):

- **Automatic Studios.** A ThePornDB site whose Releases keep turning up in the recent-release feed
  (the Owner's indexers, and the Hint providers while they are on) has its whole history imported.
  _Dropped, 2026-12-19 (the Owner's decision):_ the Owner's indexers carry Releases of most active
  Studios, so this would import nearly everything; and the feed and the folder scan already look
  each Release or file up on the sources and keep that one Scene, so Matching never needed it. A
  Studio's whole history now comes only from a Favourite or the always-import list (that list
  was removed in #88, 2026-12-20: a Viewer's Favourite does the same).
- **Favourites.** A Favourite Studio or Performer has its whole history imported.
- **On demand.** Opening a Studio or Performer, or searching, fetches those Scenes and keeps them.
- **Creator sites are left out** by default, told apart by the site's network or parent platform
  (`Manyvids: <creator>`, `Clips4Sale: …`), with a switch to include them. They were 87% of the
  3,860 Scenes dated 2026-12-01.
- **Optional, off by default:** a list of Studios to always import, and a window of the last N
  days of new releases. _Amended 2026-12-20 (#88):_ the list is gone; a Viewer's Favourite brings a
  Studio's whole history and keeps it.
- **JAV and movies** are Scenes (a JAV label as the Studio, its product code as the code; a movie
  as one long Scene, not linked to the Scenes inside it), each with its own switch, **off** by
  default.

## Both keys

- **ThePornDB fills gaps only.** A feed Release counts toward an automatic Studio only when it
  Matches no StashDB Scene (automatic Studios dropped 2026-12-19, above); a Favourite's ThePornDB Scenes are kept only where StashDB has none
  (Studio, date and Performers); search drops a ThePornDB result that Matches a StashDB Scene.
- **Studios** are the same when name and site address agree. Where only the name does, a Scene is
  the same only with the same title too (decided 2026-12-24, #154).
- **Performers** are the same only on a name or alias match **and** one more fact: the same
  birthday, a shared link, or a Scene both sources hold. Otherwise they stay apart (a duplicate
  is better than a wrong merge). A ThePornDB Performer's own StashDB link
  (`stashdb.org/performers/<uuid>` among their `links`, measured 2026-12-19) pairs on its own with
  the Performer it names, unless StashDB has none or deleted them (decided 2026-12-19). Known
  limit: a StashDB Favourite with no pairing yet is not looked for on ThePornDB.
- **Tags** match StashDB's by name or alias, case and punctuation aside; an unmatched one stays
  ThePornDB's own.
- **One "What to import" section** serves both sources; Tag and Studio picks show their source.

## When a key comes or goes

- **StashDB added** to a ThePornDB install: a ThePornDB Scene that StashDB turns out to hold is a
  **Merge** into the StashDB Scene, its Favourites, Watch history, Releases and Local file links
  moving with it. As built (#17): "Favourites" here are Ether's favourites of the Scene (the
  plugin's Performer, Studio and Tag Favourites follow #16 and #15); only a strict twin is Merged
  (one StashDB Scene, Performers on both sides, the same title, no other ThePornDB Scene for it),
  as a Merge cannot be undone;
  the ThePornDB Scene is kept hidden for good and its id redirected to the StashDB Scene.
- **A key removed:** that source's Scenes stay, no longer synced, and the Status page says so.
  Nothing is deleted unless the Owner asks.

## ThePornDB's API, measured from Ether (2026-12-18, v0.4.1, a throwaway Ether, the Owner's token)

- **REST, not GraphQL.** `api.theporndb.net` with a Bearer token: `/scenes`, `/jav`, `/movies`,
  `/performers`, `/sites`, `/tags`, `/{kind}/hash/{hash}`, `/changes/{type}?from=`. The GraphQL
  endpoint (`theporndb.net/graphql`) is not stash-box's schema (no `queryEdits`, other input
  types), so the StashDB client cannot be pointed at it. Since 2026-12-26 it is asked for one thing: the
  Scenes ThePornDB changed, 100 a request, for the Scene index (ADR-0010).
- **Ether gets through Cloudflare**, with Go's default User-Agent or a named one (`curl` gets 403).
- **Rate limit: about 25 requests in a burst**, then 429 from Cloudflare with no `Retry-After`.
  20 a minute never hit it. The client paces itself and shares a cooldown across the pool.
- **Paging:** 25 a page at most (more is a 422); every list stops at 10,000 results. One `date`
  stays under the cap (3,860 Scenes on 2026-12-01; JAV 59, movies 21), so walks go day by day.
- **Size:** 3,000–3,900 Scenes dated each day of 2025–26, over a million a year, more than prod's
  whole StashDB Catalogue (944k items). Without creator sites, about 510 a day from 390 sites.
- **Sync:** `/changes/{type}` lists ids only, 100 a page (2,866 Scenes and 112 Performers in one
  day); each is fetched again. Deletions and merges are not known to be reported, so ThePornDB
  Scenes are refreshed, never merged by ThePornDB.
- **Data:** of 3,860 Scenes, 74 had no Performers and 224 no length; 1 in 25 sampled had a hash.
  The pHash lookup found its own Scene. Performer `extras.gender` and `extras.birthday` exist but
  may be empty. Scenes carry no StashDB ids.
- **Terms:** no terms page found. The Owner chose to build without asking, staying well under the
  measured limit.

## Considered options

- **The Owner picks exactly one source.** An Owner with both keys could not use both, and
  switching would drop Favourites and history.
- **Both merged on equal terms.** No id crosswalk exists, and merging every Performer across the
  two risks wrong merges that break Favourites.
- **A separate ThePornDB plugin.** StashFlow would see two servers, a Scene would show twice, and
  playback would be duplicated. Ether's multi-role change (braedonsaunders/ether#1602) still gives
  each plugin one library per kind.
- **Import ThePornDB whole, or from a year.** Over a million Scenes a year, about 40 hours of
  requests for one year at a safe pace.
- **The Owner picks Studios.** Too much to ask; the feed picks them from what is playable.
