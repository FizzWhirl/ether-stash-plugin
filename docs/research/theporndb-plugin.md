# ThePornDB add-on for Ether: a review against ours

Read 2026-12-03: `community.theporndb.adult` v1.17.2, the `.etherpkg` shared on Discord (author
"Ether community", MIT). The package ships its TypeScript source (`src/plugin.ts` 3,794 lines,
`src/javstash.ts` 234, `src/livecams.ts` 1,126, `src/livecams_ui.ts` 530) as well as the bundle,
so this is read from source. Its README says the release query builder and matcher were "ported
from EsmailELBoBDev2/ether `internal/releaseparse/tpdb*.go`", a fork of Ether.

**Verdict.** The same goal (adult Scenes in Ether, played through the Owner's own indexers,
debrid and Usenet) with a much smaller design: a slice of ThePornDB pulled into Ether's own
library, and every Play a fresh 3.8-second search with nothing stored. Ours is far deeper on
playback (stored Releases, Packs, Usenet checks, length checks, Hint providers, Prepared ahead,
Local files) and on the Catalogue (all of StashDB, with Merges and deletions). Theirs is ahead on
breadth (movies, JAV as a first-class kind, JAVStash), on product-code handling, and on being
light to install. A handful of its ideas are small and worth measuring here; one (JAVStash) is a
real decision.

## At a glance

| | Theirs (ThePornDB) | Ours (Stash bridge) |
|---|---|---|
| Metadata | ThePornDB REST (scenes, movies, JAV) and JAVStash GraphQL (JAV) | StashDB GraphQL |
| Catalogue | A slice: ~70 hard-coded big networks paged in depth, plus every Studio's last 30 days of Scenes (730 for movies); a Studio or Performer is filled in when a Viewer opens it (`expand`) | All of StashDB (or the Owner's narrowing), built once, synced hourly |
| Sync | Ether pulls (`sync.mode: pull`, every 6 h): `browse`, `changes`, `expand`, `search`, `items/{id}` | We push (`sync.mode: push`) from our own jobs |
| Deletions, Merges | None: `changes` always answers `deletes: []` | Followed |
| Frontend | Ether's own library: 25 hard-coded shelves (Brazzers, POV, MILF…), tabs, Live search, History; Plex/Jellyfin/Stremio/Xtream declared but off | StashFlow through our Stash adapter; other apps declared off (`adapterOnly`, ADR-0004) |
| Play | `resolve`: up to ~8–12 indexer searches inside 3.8 s, match, rank, hand Ether the top 12. Nothing kept but Ether's own `ttlSec` cache | Stored Releases, Play tiers (ADR-0007), searches that carry on after Play, the recent-release feed |
| Usenet | An NZB counts as instant, never checked | Checked (articles and running time); left out when incomplete or the wrong length |
| Packs | Only suspected and ranked last (size ÷ length too high) | Found, listed, the Scene's file chosen (by name, dates, language model) |
| Wrong file | Not checked | Running time checked against the Scene |
| Ahead of Play | Nothing | Prepared ahead, Favourites' packs, Hint providers, recheck |
| Your own files | No | Local files, Local Scenes |
| Filters at import | Straight only (word lists), no creator sites, no VR, needs artwork, needs Performers, no unreleased, shortest length, Studios and Tags by name | Gender Required/Allowed/Left out, year, Tags and Studios by StashDB id, length, ages |
| Extras | Live Cams tab (Chaturbate, CamSoda) | Learned search words, language-model Pack picks |
| Size | ~5,700 lines, no tests in the package, `poolSize: 1` | ~36,000 lines, measured matcher, `poolSize: 4` |

## The same

- **Ether does the fetching.** Both ship no sources: `ether.sources.resolve` with
  `indexer_search` (category `adult`, `firstResults` with a short `settleMs`, `skipIndexers`)
  and `debrid_check`, then Releases handed back for Ether to play. Same calls as
  `src/playback/search.ts`.
- **Strict Matches, not loose ones.** Both refuse a Release unless the Scene's identity is
  corroborated: Studio and date, or a product code; both read the date in several orders and
  allow 2-digit years; both treat a Studio's parent as one of its names (they from a hand table,
  we from StashDB's parent and aliases).
- **A colon in a Studio's name means a platform and its creator** (`OnlyFans: someone`): their
  creator-site filter and our `withoutTail` reach the same rule.
- **Cached and Usenet before uncached torrents**, best quality first inside each.

## Where theirs is ahead

1. **Product codes.** `normalizeProviderCode` treats `-`, `_`, `.` and space as one, so
   `FC2PPV-1234567`, `FC2-PPV_1234567` and `fc2ppv1234567` are all one code. Ours
   (`codeMatches`, `src/matching/rule-f.ts`) accepts the code as consecutive words or as one
   whole word, so a name that joins some parts and not others (`FC2PPV-1234567` for StashDB's
   `FC2-PPV-1234567`) is missed. Theirs also **rejects a Release carrying a conflicting code of
   the same label** (`SSIS-123` asked, name holds `SSIS-124` too: a compilation or Pack); ours
   accepts any name the code appears in. And `parseJavCodes` reads JAV's other shapes: date-coded
   studios (`1Pondo 123120_001`, Caribbeancom, 10Musume, Pacopacomama), `HEYZO-1234`, a `CH` or
   `C` subtitle suffix and `CD1`/part suffixes that do not change the code.
2. **JAV and movies as kinds.** StashDB holds JAV (about 2% of Scenes) but JAVStash, a stash-box
   like StashDB with the same GraphQL schema, is where JAV metadata lives. Their JAVStash client
   is careful: 50 requests a minute per key held in KV, a reservation written before the request
   so a cancelled call still counts, a redirect costed at ten requests (JAVStash redirects
   clients it throttles), an identifying User-Agent, and the key dedicated to one install.
3. **Light to install.** Key, Save & test, browse within minutes; no hours-long build, no durable
   storage. A Studio or Performer is filled in from ThePornDB only when someone opens it.
4. **Ether's own setup wizard.** `contributes.setup.steps` with a `test` route gives the key
   step in Ether's own Setup flow; we draw our own Set up checklist on the Status page.
5. **Why a Play found nothing**, in one sentence built from the indexers' answers: "Still waiting
   for 2 slower indexers", "all 3 searched indexers failed", or the three commonest rejection
   reasons with counts ("Release date does not match: 14, Studio site does not match: 6"). Every
   rejected name keeps its reason in the debug answer. Our matcher answers yes or no.
6. **A 429 is honoured.** `Retry-After` (seconds or a date) is read and a shared cooldown kept in
   KV so every runtime waits. Our StashDB client treats a 429 as "unreachable" and ignores
   `Retry-After` (`src/stashdb/client.ts`).
7. **Quality without a resolution in the name.** From size ÷ the Scene's length they infer a
   resolution (≥15 Mb/s and ≥1.5 GB reads as 2160p, ≥6 Mb/s as 1080p…), demote a starved
   re-encode (a "2160p" under 5 Mb/s ranks as 1080p), and rank an oversized one (>140 Mb/s) as a
   suspected Pack. We rank by Ether's quality profile, which only sees what the name says.
8. **Image sets** (`imageset`, `picset`, `photoset`) are refused by name. The adult Newznab
   family includes an image-set category; we leave such a post to the Usenet check.

## Where ours is ahead

- **Playback that works on more Scenes.** Packs, stored Releases, searches that outlive the
  Play, the feed, Hint providers and Prepared ahead find and keep what a 3.8-second search
  misses. Theirs gives up on a Scene whose only copy is in a Pack, and ranks it last even when
  found.
- **Usenet is checked.** Theirs hands Ether an NZB as if it starts at once, so an incomplete post
  or a trailer is what the Viewer meets.
- **The right file.** Our running-time check catches the trailer or another Scene; theirs has
  nothing after the name.
- **A measured matcher.** Rule (f) is held to 0 wrong Matches on 358 labelled names and replayed
  on harvests; their matcher has hand tables and no tests in the package. On those 358 names
  ours finds 328 and theirs 203, neither wrongly (below).
- **Generic rules.** Their Studio knowledge is word lists: `SITE_RELEASE_ALIASES` (50 Studios),
  `CORPORATE_UMBRELLAS`, `NETWORKS`, shelves by Studio name, and "straight only" by regex over
  Tag and Studio names. The Studio regex has no closing word boundary (`/\b(gay|men|boys?|…|trans|…)/`),
  so it also drops any Studio with a word starting "Men" or "Trans", such as Transfixed. Ours takes parents and aliases from StashDB and filters by the Performers'
  genders, so it holds for any Studio.
- **The whole Catalogue**, with deletions and Merges followed; theirs never removes anything and
  sees only big networks and the last month in depth.
- **Local files, Watch history and Favourites in StashFlow, learned search words, the language
  model.**

## What to learn or take

Ranked by worth over effort. Each matching change is measured on the fixtures before it is kept
(`docs/research/release-matching.md`).

**Taken on 2026-12-03:**

- items 1–2 as `docs/release-codes/`;
- item 3 as `docs/refusal-reasons/`;
- item 6 as `docs/image-sets/`, with set-words only.

Item 4 is dropped. StashDB sends no rate-limit headers (`docs/research/stashdb-api.md`), and the
import job already backs off on a 429. The rest are not taken now.

1. **Codes with any separators** (small). In `codeMatches`, compare the squashed code against
   squashed runs of the name's words, so `FC2PPV-1234567` and `SSIS_123` Match. Measure on the
   358 names and the harvests.
2. **A conflicting code** (small). A Release with the Scene's code and another code of the same
   letters is not the Scene (a compilation, or a Pack: hand it to Pack matching instead).
3. **Rejection reasons in the Play's note** (medium). Have rule (f) say which step refused
   (no Performer, date too far, no Studio or title, other title…) and count the commonest in the
   note; `docs/agents/play-diagnosis.md` would start from there.
4. **Honour `Retry-After` from StashDB** (small). Wait as long as it says, shared across the
   pool, instead of retrying at once.
5. **Size ÷ length in ranking** (medium, needs a harvest). We know the Scene's length from
   StashDB: a Release whose name gives no resolution could be ranked by its implied bitrate, and a
   starved re-encode moved down. Check first whether Ether's quality profile already reads size.
6. **Image sets by name** (small, a word list, so the Owner says yes first). Saves a Usenet check
   and keeps the post out of the store.
7. **JAV's other code shapes** (medium). Date-coded studios and `CH`/`CD1` suffixes, only if a
   JAV harvest shows Matches lost.
8. **JAVStash** (large, an ADR). A second stash-box in the same schema: our client could ask it
   almost unchanged. It would mean two id spaces in one Catalogue, deciding which source owns a
   JAV Scene, and a personal key under JAVStash's own terms (personal, non-commercial, one install
   per key). ADR-0001 deferred ThePornDB; JAVStash is the narrower question.
9. **Ether's `setup.steps`** (small to try). See whether the key step belongs in Ether's own
   Setup flow as well as on our Status page.

## What not to take

- Hand tables of Studios, networks and shelves; regex "straight only". (Our rule: generic, from
  StashDB's data.)
- An NZB counted as instant; no length check; nothing kept between Plays.
- `poolSize: 1`. They need it for JAVStash's budget because KV has no atomic update; if we add
  JAVStash, its budget needs another way round that.
- Live Cams: another product.

## Measured: their matcher on our 358 labelled names

Run 2026-12-03 with the Owner's yes: their `matchTpdbRelease`, built from the package's source
and run alone, against `releaseMatchesScene`, scored as `test/rule-f.test.ts` scores rule (f)
(found = the name Matches its own Scene; wrong = it Matches another Scene of the sample with a
different title). Their input: the Studio as `site`, the Studio with its StashDB aliases and parent
as `studios`, the Scene's Performers (with their StashDB other names) and date.

| Matcher | Found | Wrong |
|---|---|---|
| Ours, bare facts | 324 (90.5%) | 0 |
| Theirs, bare facts | 199 (55.6%) | 0 |
| Ours, StashDB names and code | **328 (91.6%)** | 0 |
| Theirs, StashDB names | 203 (56.7%) | 0 |
| Theirs, with StashDB's `code` as its SKU | 39 (10.9%) | 0 |

Both are exact; ours finds 125 more. Of the 127 ours finds and theirs refuses, the reasons were:
title does not match 80 (`Bride's` read as `bride s` against `Brides`; `&` against `And`; a long
title the name shortens; `Episode 18: Vina & John` named `Vina And John`), cast-only body refused
21 (the name holds one credited Performer's other name, or the title alone without a Performer),
no full date 16 (title-and-Performer names with no date: rule (f)'s step 3), Studio 3, date 2.
With StashDB's `code` as their SKU it collapses, because their scene rule then demands the code in
the name, and StashDB's codes are mostly a Studio's own ids that names never carry: their SKU
means something narrower than StashDB's `code`.

Theirs found 2 that ours misses, both one Studio's year-only names:
`Holly Molly 1on1 (Angelo Godshack Original) 2026.2160p` for "Holly Molly Goes 1on1 Very Rough
Sex". Their rule: the year, the exact Studio, a credited Performer, and every remaining word in
the Scene's title. A small idea to measure, not a gap worth much.

Caveats: the fixture's names are cut at 64 characters, which hurts their trailing-text checks
more than ours; the labels are one torrent site's, recent and popular. The harvest of 2026-11-21
was not scored (it keeps only names rule (f) Matched or Packs, so it would favour ours).
