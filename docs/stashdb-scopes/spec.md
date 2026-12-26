# Spec: StashDB scopes, and Scenes looked up from either source

Labels: `ready-for-agent`
Branch: `feature/theporndb-catalogue`, which this builds on (it is unreleased); each ticket lands
into it (`scripts/branch-worktree.sh --from`, `land-branch.sh --into`).
Sources: [ADR-0009](../adr/0009-catalogue-scope-plus-lookups.md) (the decision and the
back-catalogue measurements); [ADR-0003](../adr/0003-whole-stashdb-in-ether.md) (the whole of
StashDB in Ether, now one choice of three); [ADR-0008](../adr/0008-theporndb-catalogue-source.md);
the ThePornDB spec ([docs/theporndb-catalogue/spec.md](../theporndb-catalogue/spec.md)), whose
on-demand machinery this generalises; StashDB's import scope and sync (`src/stashdb/sync.ts`,
`src/catalogue/filters.ts`, `src/catalogue/job.ts`, `settings.schema.json`); on demand from
ThePornDB (`src/theporndb/on-demand.ts`: `answerInRequest`, `viewerThePornDB`), the Catalogue
source seam (`src/catalogue/source.ts`), the window of new ThePornDB Scenes and its re-walks
(`src/theporndb/widening.ts`), Favourites' whole histories (`src/theporndb/history.ts`, #8), a
StashDB Studio's or Performer's page with ThePornDB's extras (`src/theporndb/stashdb-lists.ts`,
e94e115); the Stash adapter (`src/stash/graphql.ts`, `src/stash/scenes.ts`,
`src/stash/directory.ts`, `src/stash/paging.ts`); Watch history and Favourites
(`src/stash/viewer-state.ts`); the KV budget (`src/storage.ts`); Ether v0.4.1's events and viewer
state (`internal/plugins/events.go`, `internal/plugins/host_viewer_state.go`,
`internal/app/plugin_watch.go`); [CONTEXT.md](../../CONTEXT.md) (Catalogue, Catalogue source,
Scope, Recent days, Looked up, Touched, Rolling window). Decisions:
[grilling-notes.md](grilling-notes.md) (the Owner's answers of 2026-12-19). Issue: #58 (tickets are its
sub-issues, #59 to #70).

## Problem Statement

The whole of StashDB is about 1.1M Scenes. Held in Ether it takes hours to build, tens of
gigabytes of disk (prod: 32 GB of StashDB field rows), and an Ether on SQLite struggles with it.
Most Owners watch a small, recent share of it. Today an Owner's only way to hold less is "Released
from (year)", and then a Scene before that year cannot be found at all: not in search, not on a
Studio's or Performer's page.

ThePornDB cannot be held whole either, and never could: about 8.8M Scenes, about 2.7M of them
studio Scenes, both over Ether's 2,000,000-item cap ([ADR-0009](../adr/0009-catalogue-scope-plus-lookups.md)).
Its on-demand lookups already let a Viewer find what was never imported, but only for ThePornDB,
and only on a Studio's or Performer's page or a search, not a Tag's.

And what is looked up is kept for good, so a Catalogue that starts small grows without end.

## Solution

**The Catalogue is a Scope plus Scenes looked up, for both sources.**

- StashDB's import becomes a choice of three Scopes, made on the set-up page with no default:
  **the whole of StashDB** (as today, with a size warning and PostgreSQL recommended), **from a
  year on** (as today's year setting), or **Recent days only**. Every Scope but the whole has its
  Scenes outside it looked up when a Viewer searches or opens a Studio, Performer or Tag.
- One field, **Days of recent Scenes** (30 as installed; as built, #88: Ether's drawer cannot leave a number empty, so the schema declares 30), sets the Recent days for whichever source
  imports them: StashDB on Recent days only, and ThePornDB always. It replaces "Days of new
  ThePornDB Scenes".
- On-demand lookups become one source-neutral module with a StashDB and a ThePornDB adapter: a
  search, a Studio's, Performer's or Tag's page ask the source within the Viewer's request, StashDB
  first when both keys are saved, and keep what came.
- **The Rolling window** ("Keep untouched Scenes for N days", 30 as installed: as built, #88): a
  Scene looked up and left alone that long, or a Recent days Scene that old, is removed as
  Background work, unless it is **Touched** (played, rated, a Favourite or a Favourite's, in a
  playlist, with a Local file or in a Pack) or was opened within the Rolling window. A removed Scene is
  found again by the next lookup.
- A Favourite Studio or Performer has its whole StashDB history walked on any Scope but the whole,
  as ThePornDB's are; those Scenes are Touched while it stays a Favourite.
- Narrowing the Scope removes the untouched Scenes it leaves out, gently, after a warning.
- (Superseded, #110: moving from 1.0 is a reinstall.) An install upgraded from v1 keeps its Scope. One that imports from a year gets the lookups and
  the Rolling window at once, and nothing it held before the upgrade is removed.

## User Stories

1. As a new Owner, I want to choose how much of StashDB to import, with each choice's costs set
   out, so that I do not build 1.1M Scenes on a machine that cannot hold them.
2. As an Owner choosing the whole of StashDB, I want to be told its size and that PostgreSQL is
   recommended, so that I know what I am taking on.
3. As an Owner on Recent days only, I want the last month of StashDB browsable within minutes of
   saving my key, so that the plugin is useful at once.
4. As a Viewer on any Scope but the whole, I want a search, a Studio's, a Performer's and a Tag's
   page to show Scenes the Catalogue never imported, so that nothing is out of reach.
5. As a Viewer, I want a looked-up Studio's or Performer's list to show its real size, so that I
   can tell how much there is to scroll.
6. As a Viewer with both keys saved, I want a search or a page to show StashDB's Scenes first and
   ThePornDB's only where StashDB has none, so that no Scene shows twice.
7. As a Viewer, I want a Tag's page to show Scenes from both sources when the Tag is shared, so
   that a Tag means the same thing everywhere.
8. As a Viewer, I want favouriting a StashDB Studio or Performer to bring in their whole history,
   so that my Favourites are complete whatever the Scope.
9. As an Owner, I want Scenes nobody touched to leave after a time I set, so that the Catalogue
   does not grow without end.
10. As a Viewer, I want every Scene I played, rated, starred, put in a playlist, or have a file or
    Pack of, never removed, so that nothing of mine disappears.
11. As an Owner moving from the whole of StashDB to a smaller Scope, I want to be warned what goes
    and have it go gently, so that Ether stays responsive and nothing touched is lost.
12. (Superseded, #110.) As an Owner upgrading from v1, I want my Scope kept, and with "from a year" the lookups to
    start without anything I hold being removed, so that the upgrade costs me nothing.
13. As an Owner on ThePornDB, I want its recent days and the Rolling window to work as StashDB's
    do, so that both sources behave alike.
14. As an Owner, I want the Status page to say what the Scope holds, how many Scenes were looked up
    and how many left, so that I can see it working.

## Implementation Decisions

### Lookups: one module, two adapters

- **A source-neutral module** (`src/lookups/`) takes what `theporndb/on-demand.ts` does for any
  Catalogue source: the ask and its record (`fetched`, `total`, `covered`, `through`,
  `fetching` with `wantTo`, `triedAt`), `answerInRequest` with the answer's time
  (`viewerAnswerBy`, `X-Ether-Deadline`), one request fetching a list while others wait
  (`waitForFetch`), pages fetched in order until the page asked is covered, the paging memory read
  again when the list grew (`listsGrew`), and the fallback to Background work. What differs is an
  adapter: its list pages (a search, a Studio's, a Performer's, a Tag's, newest first, with the
  source's total), its page size, its pace within a request, and its keep.
- **ThePornDB's adapter** is today's behaviour, unchanged: pages of 25, `viewerThePornDB` (its pace,
  `getNow` with `aheadMs` and a `deadline`, the single waiter), `keepThePornDBScenes`, the twin
  verdict for a StashDB Studio's or Performer's extras (`stashdb-lists.ts`). Its asks move from
  `theporndb/ask/` to `lookups/ask/theporndb/…` (unreleased: no migration). Its Background work
  task keeps its name, "What Viewers look up on ThePornDB".
- **As built (#59):** `src/lookups/lookups.ts` holds the ask, `answerInRequest`, `waitForFetch`,
  `lookUpFoundScenes` (the count of a list alone, `besideList` for another source's Studio or
  Performer alone), `leaveForBackground` and `openAsks`; an adapter (`LookupAdapter`) gives its
  `perPage`, `lastPage`, `owns`/`keyId`, and `connect(host)` → a `reader(ask, times)` whose
  `page(n)` fetches, paces and keeps one page (`PageKept`), with `finish()` after (ThePornDB's
  numbers) and `laterLists()` (a search's lists left to Background work). Each source's Background
  work step stays its own (ThePornDB's in `on-demand.ts`) over `openAsks`. The 1,000 asks are
  held to when Background work reads the asks (`openAsks`, every step and each time it is asked
  whether it is wanted), not on each write, which would read every ask within a Viewer's request:
  a burst between two reads may pass it briefly. The shared cases: `src/testing/lookup-cases.ts`.
- **StashDB's adapter:** `searchScenes(term, page, per_page)` for a search (newest first, below),
  `queryScenes` for a Studio's (`parentStudio`, its child Studios too), a Performer's
  (`performers`) and a Tag's (`tags`) list, sorted `DATE` descending, each with StashDB's `count`.
  Pages of 100 (one StashDB request covers four of StashFlow's pages). No pace: StashDB has no
  measured limit; each request ends by the answer's time (`boundedBy`). Its keep is the Catalogue's
  write of a StashDB Scene (`keepScene`'s What to import filters apply; the Scope's date does not),
  and it writes each Scene's lookup record (below). Its Background work task: "What Viewers look up
  on StashDB" (level 1). Asked again a day after, as ThePornDB's.
- **As built (#61):** `src/stashdb/lookups.ts` (`stashDbLookups`, the task `stashDbLookupTask`,
  id `stashdb-lookups`); `src/lookups/found-scenes.ts` asks StashDB's adapter, then ThePornDB's,
  for every FindScenes (the ThePornDB twin beside a StashDB Studio's or Performer's page unchanged).
  StashDB answers a search by relevance only, so the ids and dates of its answer are read whole, 1,000 Scenes at most
  (`stashdb/found.ts`), put newest first, and the Scenes a page needs asked for by id (#208); the lists through `scenesByDate` with a filter. The keep,
  `catalogue/keep-stashdb.ts` `keepStashDbScenes`, is shared with ThePornDB's
  `keepStashDbInPlace`; it keeps by What to import less the year, and leaves a Scene dated after
  today out unless the Owner lists those, as the walk does. Background work fetches a search's first
  page and a Studio's or Performer's newest 3 pages, a page a step, recording them as the request's
  pages (`fetched`, `covered`, `total`), then marks the ask done so it is asked again a day later.
  A list's `lastPage` is 1,000 (StashDB states no cap). ThePornDB's step does the same for a list a
  request fetched from (its newest 10 pages of 25, newest first), instead of walking it again. #65's
  history walk writes through the same `keepStashDbScenes`. Each Scene a StashDB lookup keeps, in the request or by
  Background work, is noted in its lookup record (`noteLookedUp`, `keepLookedUp`). A Tag's page: #64 (below, "Tags").
- **As built (Performer search and directory across sources, 2026-12-21):** on any Scope that is
  not the whole of StashDB, Performers with no held Scene (`inLibrary: "no"` / `performers/hidden`)
  are no longer hidden from `FindPerformers` (neither via the Performer catalogue nor via the
  StashDB fallback); only Performers with `scene_count === 0` are hidden (unless `scene_count` is
  asked explicitly), and `presenceDue` skips the full check on non-whole Scopes. Plain name
  searches on `FindPerformers` (`q`, `name`, or `aliases`, with no `scene_count` criterion, no
  StashDB-ignored filter, and a sort StashDB supports) ask StashDB live first even when
  `performersReady` is true (falling back to the Performer catalogue only on `StashDBError`).
  `FindPerformer` and `FindStudio` leave a StashDB lookup ask (`askStashDb`,
  `lookups/ask/stashdb/<kind>/<id>`) on non-whole Scopes, and `FindTags` stops hiding Tags with 0
  held Scenes. With both keys saved, a name search on `FindPerformers` (`q`, `name`, or `aliases`,
  with no StashDB-only filters or random sort) also asks ThePornDB live (`thePornDBPerformerExtras`,
  within `answerBy`, paced and kept 10 minutes), appending ThePornDB-only Performers not already
  on StashDB after StashDB's and remembering their names and numeric ids. `FindPerformer` resolves
  an unpaired `tpdb-` Performer live whenever a ThePornDB token is saved. Known limits:
  cross-page name comparison sees only the current page's StashDB rows, and `FindTags` sorted by
  `scenes_count` without a filter still reads the local tally shortcut.
- **When it runs:** StashDB's adapter on every Scope but the whole (from a year on included), with a
  StashDB key; ThePornDB's as today, with a token. On the whole of StashDB nothing is looked up on
  StashDB.
- **Counts** (Q11): a list of one looked-up Studio, Performer or Tag alone answers `count` as the
  larger of the StashDB Scenes held and StashDB's total, plus the ThePornDB extras kept; with any
  other filter, what is held. A ThePornDB Studio's, Performer's or Tag's list alone: the larger of
  held and ThePornDB's total, as today. A page past the source's last asks nothing.
- **Both keys, StashDB not whole** (Q6): a search, and a StashDB Studio's or Performer's page, ask
  StashDB first and ThePornDB in the time left. ThePornDB's results StashDB holds show as
  StashDB's Scene (`keepStashDbInPlace`); on a Studio's or Performer's page ThePornDB's twin is asked
  only where the twin verdict says ThePornDB clearly has more (e94e115), so its pages add extras and
  not StashDB's Scenes again. Out of time after StashDB: ThePornDB's ask is left for Background work.
- **As built (#63):** the order and the fall-back were #61's (`found-scenes.ts`, `answerInRequest`);
  #63 adds the count: `lookUpFoundScenes` adds the beside ask's `kept` (the ThePornDB Scenes written
  for the twin's ask, in requests and by Background work, since the ask was last renewed) to
  StashDB's total, and only when StashDB's total is known (on the whole of StashDB the count stays
  what is held, extras included). A beside ask out of time adds nothing (what is held still counts:
  `Math.max` with the held count in FindScenes). A twin with no verdict yet and no time to ask one
  leaves nothing for Background work (whether it is worth fetching is not known); the next page asks.
  Tests: `test/both-keys-not-whole.test.ts`.
- **Tags** (Q7): a Tag's page looks Scenes up within the request, newest first. A Tag paired across
  the sources (a ThePornDB Tag shown as StashDB's, `theporndb/tags.ts`) is asked of StashDB by its
  id, then of ThePornDB by every ThePornDB Tag paired with it; a Tag only one source has is asked of
  that source alone. ThePornDB's `/scenes` takes `tags[<ThePornDB Tag number>]=<name>` and `tag_and`
  (measured from Ether 2026-12-20): the number alone filters, the name is ignored;
  `orderBy=recently_released` lists newest first; `tag_and=1` is all of the Tags, `0` or none is any
  (so several paired Tags send `tag_and=0`); `meta.total` stops at 10,000, so a common Tag's total
  is a floor, not its count. `/tags?q=` matches names only (no aliases), a substring search from
  which the exact name is picked. A ThePornDB Tag's number is stored as a Studio's is (`theporndb/n/`, by a request's kept
  Scenes, else one look-up of `/tags?q=`). A list of several Tags asks nothing (as several Studios
  do today); a Tag's page is the one Tag alone.
- **As built (#64):** `lookUpFoundScenes` asks a source for a Tag only when the criteria are that one
  Tag alone (`soleList`, `onlyCriterion` now take `tags`). StashDB's adapter asks `queryScenes` with
  `tags` (its `owns` is now a UUID only: a Tag StashDB could not name has its name for an id). A
  ThePornDB Tag (`tpdb-…`) is ThePornDB's own ask, its count the list's; a StashDB Tag is
  ThePornDB's ask beside StashDB's (`besideList`, with both keys; asked of ThePornDB by
  `asksTag`, keyed `lookups/ask/theporndb/tag/<StashDB id>`), its `kept` added to StashDB's total
  as #63's. Which ThePornDB Tags pair with a StashDB Tag: every plain name or alias StashDB's Tag
  list gives it (`stashDbTagPairs`, `theporndb/tags.ts`). A ThePornDB Tag's number is stored by its
  plain name (`tags/<plain>` in `theporndb/n/`, from the Tags of Scenes a Viewer's request fetched,
  `numbersOf`), not by UUID, so both a StashDB Tag's names and a ThePornDB Tag's own name (from
  `theporndb/names.ts`) find it; with no number for the first name, one `/tags?q=<name>` look-up
  stores those whose plain name pairs (or whose UUID is the Tag's). The query:
  `tags[<n>]=<name>` for each, `tag_and=0` for several, `orderBy=recently_released`; the name sent
  is the one asked by (for a paired Tag, StashDB's). A ThePornDB Tag no kept Scene named asks
  nothing (no name to look it up by: ThePornDB's API has no `/tags/<uuid>`). Background work reads a
  Tag's list as a request does (`fetchOnFromRequest`, its newest 250), StashDB's its newest 3 pages
  (as built after the final review, #58: one rule, `BACKGROUND_SCENES` 250 in `lookups/lookups.ts`,
  in whole pages of each source's own: ThePornDB's 10 of 25, StashDB's 3 of 100).
  **Measured from Ether** (2026-12-20, 3411271; the Tags bullet above): the number alone filters
  and the name sent is ignored, `orderBy=recently_released` lists newest first, `tag_and=0` is any
  of the Tags, and `meta.total` stops at 10,000, so the query as built holds. Tests:
  `src/testing/lookup-cases.ts` (a Tag for both adapters), `test/both-keys-not-whole.test.ts`,
  `test/lookups.test.ts`.

### Scopes

- **The setting** `stashdbScope` (the Catalogue tab, first; What to import's first before #92): "The whole of StashDB", "From a year on",
  "Recent days only". **No default**, and the schema declares none (Ether stores declared defaults,
  which would hide an unanswered choice). As built (#90): the schema declares `default: null`, so
  Ether serves an unset Scope as null and stores
  null on a save; null reads as unset. (Kept in #113: with the Scope absent, Ether's jump to a hidden
  Released from (year) would find no pointer to the Scope: `SettingFocus.tsx`, v0.4.1.) **Shown only when they apply** (#90, `visibleWhen`):
  Released from (year) shows only on From a year on (#113).
  Everything else stays in view: Days of recent Scenes and Keep untouched Scenes
  for apply to ThePornDB whatever StashDB's Scope, and a condition names one field only; ThePornDB's
  creator sites, JAV and movies cannot follow its token, as the drawer drops the integration cards'
  fields from the values it decides by (`publicPluginSettings`). Tested in
  `test/settings-visible.test.ts`, both in the drawer and in set-up. No choice is marked recommended; each says its costs:
  - the whole: about 1.1M Scenes, hours to build and tens of gigabytes of disk; PostgreSQL is
    recommended for it; nothing is looked up;
  - from a year on: every Scene from that year (`importFromYear`, "Released from (year)", as today),
    the rest looked up;
  - Recent days only: the Scenes of the last Days of recent Scenes, built in minutes, the rest
    looked up.
- **Set-up:** step 2 "Choose what to import" asks the Scope first; with a StashDB key and no Scope
  chosen the build does not start, the wizard's build action says to choose one, and Needs attention
  says the same (`stashdb-scope-unchosen`). "From a year on" with no year is the same: not chosen.
- **Days of recent Scenes** (`recentDays`, replacing `newReleaseDays`, unreleased: no migration):
  one field for both sources, 0 to 365, empty means 30 (Q3; as built, #88: the schema's default is 30, and unset reads the same). StashDB on Recent days only imports
  the Scenes dated within it; ThePornDB walks its Recent days whatever StashDB's Scope (with both keys
  only the Scenes StashDB lacks are kept, as now). 0 imports no recent Scenes from either: lookups
  and Favourites only. Consequence (Q3): ThePornDB's quick start grows from 7 to 30 days, about
  4,650 requests, about 4 hours at the pace, about 12,000 Scenes on a ThePornDB-only install, newest
  first so the newest show at once; its level-1 rule (`windowLevel`) holds until the 30 days are
  walked.
- **The StashDB build on Recent days only:** `scenesByDate` with the Scope's date (`scope.from`,
  today less the Recent days) instead of the year, so the walk is the Recent days, newest first. A
  2026-only build held about 47,000 StashDB Scenes (tw-c), so 30 days is a few thousand Scenes and
  minutes, not hours. The date moves forward each day: the next sync's `changesSince` asks with the
  new date, so a new Scene dated within the Recent days comes in, and one StashDB adds late to an earlier
  day of them too (it is new in `UPDATED_AT`).
- **`filterKey` and the Scope:** the Scope's kind and its days or year join the key, but never the
  rolling date, so the days moving on does not walk everything again. Widening (more Recent days, an
  earlier year, the whole) walks again as a filter change does today. Narrowing does not remove
  through the walk (`keepsAllOf`, `MIXED_FILTER_KEY`) any more: the Scope's date leaves that
  removal, and the narrowing goes through the removal task, which keeps Touched Scenes (below). The
  other What to import filters remove as before.
- **As built (#60):**
  - `src/catalogue/scope.ts` reads the Scope (`scopeIn`, `stashDbScopeUnchosen`, `readThePornDBRecentDays`,
    `recentFrom`). The year (`importFromYear`) applies only on "From a year on", to both sources'
    filters. As built (#113): an unset or unknown Scope is no choice (`scopeIn` null), whatever the
    year says and whether or not a build has started.
  - A Scope cleared after a build (#113) is the same as none chosen before one: no sync, no StashDB
    lookup or history walk, every StashDB Scene held kept; the Status page's next sync "Waits for
    StashDB's Scope", and StashDB's card leaves "loading". Choosing again carries on.
  - The gate is in `catalogueWanted` (the task's want), the catalogue task's Run now, Build the
    Catalogue (`syncNowAction`, so the wizard's action too) and the wizard's build test;
    `catalogueStep` itself is not gated. Needs attention's `stashdb-scope-unchosen` is said by
    set-up step 2 while the checklist shows (as the keys' reasons are by step 1), and by health
    always.
  - `filterKey` adds `r` (the days) only on Recent days only. A sync's changed-Scenes walk on Recent
    days only asks StashDB with the day's date (`scope.from`), and a Scene dated before the days
    that an edit's re-fetch brings (asked without the date) is neither written nor removed (#62:
    a sync asks its changed Scenes without the date, and writes one outside it when held). Narrowing the days or
    moving from a year to Recent days removes nothing through a walk (`keepsAllOf` ignores the
    days); from the whole to a year still does until #68.
  - 0 Recent days on Recent days only: the build and syncs walk no Scenes (the edit streams still
    run).
  - Settings order: StashDB's Scope, Released from (year), Days of recent Scenes, then the rest
    (#92: the four make the Catalogue tab; see [The settings' layout](#the-settings-layout-92)).
  - As built (#88, the Owner testing as a new user): every field's help, group description, set-up
    step and checklist instruction is one or two plain sentences (a test bounds them: help 160
    characters, group description and step body 200), keeping three warnings: a smaller Scope
    removes untouched Scenes, the whole of StashDB is large (PostgreSQL recommended), and Ether's own
    apps' favourites, ratings and playlists are not seen. The full account is the user guide's.
- **Measured for #60 (estimated, 2026-12-19, no StashDB key used):** from the 2026-only build on
  tw-c (Ether's `plugin_items.released` of 46,820 StashDB Scenes, built 2026-12-18): the 30 days to
  2026-12-19 held 2,240 Scenes, the 30 days before that 3,034, then 3,340, and 3,837 four months
  back (StashDB's users fill the newest days in over weeks: 2026's months fell from 4,944 in January
  to 2,760 in November). So Recent days only is about 2,000 to 4,000 Scenes. That build wrote
  46,587 Scenes in 27.7 minutes (32 calls; StashDB 4.6 min, items 3.6 min, Ether's writes 16.7
  min), about 28 Scenes a second, so 30 days is about 2 minutes of building. Still to measure with
  a real StashDB key on a test Ether: the build's time from a fresh install.

### The sync when StashDB is not whole (Q9)

- New Scenes inside the Scope are added (dated within the Recent days, or from the year on).
- Edits to held Scenes are applied: the `scenes` stream and the re-fetches ask StashDB without the
  Scope's date (Tags and Studios left out still filtered by StashDB), and a changed Scene outside the
  date is written only when held (`kinds.items` by id: one read of a page's ids from just before
  each). Scene destroys apply to held Scenes as today.
- Edits to Scenes not held are skipped; a later lookup fetches the current version.
- StashDB's trending list (`catalogue/trending.ts`): on a Scope that is not whole, its daily fetch
  asks the full Scenes (one request) and keeps those it lacks, each with a lookup record of that
  day, so the trending preset is not empty on Recent days only.
- **As built (#62):**
  - `catalogue/job.ts` `apply`: on a Scope that is not whole, a Scene dated outside the Scope's date
    (before the year, or before the Recent days' date; undated) is written only when held, and never
    removed for its date. Outside a walk of every Scene (a sync's changed Scenes, an edit's
    re-fetch) each such id not held for a Local file is read from Ether
    (`catalogue/held-item.ts` `heldSceneIds`, one `kinds.items` read from just before each; the read
    ThePornDB's `keptThePornDBItem` now shares); a held one is judged by What to import less the
    date (`withoutScopeDate`, now in `filters.ts`), so one an edit moves into a Tag or Studio left
    out, or out of the genders, is still removed. A walk of every Scene is as before: it asks with
    the date, and from a year on its year still decides (a narrowing's walk removes by it, until #68).
  - Tags and Studios left out: a sync's changed Scenes are asked of StashDB without them, as in v1,
    and each Scene is checked (`keepScene`), so a held Scene edited into one is removed; StashDB
    filters them only on a walk of every Scene (`scopeSafe`).
  - The sync's `scenes` stream on Recent days only asks without the date (only a walk of every Scene
    asks with it); the whole of StashDB is unchanged, and a "from a year" install's sync applies
    edits to the Scenes it holds from before the year (its Local files' and, from now on, lookups').
  - Trending (`catalogue/trending.ts`): on a Scope that is not whole, `trendingScenes` (the whole
    Scenes, one request, `sort: TRENDING`) replaces the ids; the Scenes not held are kept through
    `keepStashDbScenes` (What to import less the date, 100 a write), and every trending Scene held
    after, kept now or held before, is noted looked up that day, so one that stays trending does not
    roll off. A failed keep leaves the list stored. The trending search lists at most Ether's 256
    values a browse, as on the whole (`stash/scenes.ts`).

### Touched, opened and looked up

- **Touched** (CONTEXT.md) is lasting: a play or an O, a rating, a Favourite (the Scene starred in
  Ether, or its Studio or one of its Performers a Viewer's Favourite), a playlist entry, a Local
  file, or a Pack file Matched to it. A Touched Scene is never removed. It stops being Touched only
  when the touch is undone (unstarred, taken off a playlist, the Favourite dropped, the file gone).
- **Opened or looked up** is not lasting: it restarts the Rolling window. A lookup record
  (`scope/seen/<2 hex>`) holds each Scene's last day looked up, opened (FindScene, its stream or
  screenshot route) or found by the trending fetch. Written on every Scope, the whole included
  (#68: so a narrowing from the whole keeps what was opened within the Rolling window), for both
  sources. Bucketed by the uuid's first two hex digits, so the removal task's walk by id reads each
  bucket about twice a pass (StashDB's bare ids, then `tpdb-`).
  - **As built (final review, #58):** opened is FindScene and the stream only: the screenshot
    route is every list card's picture (a ThePornDB card's comes through it, a StashDB card's from
    stashdb.org), so it notes nothing, for either source. The keys (`scope/seen`, and
    `scope/played`'s 16) are bucketed by an FNV-1a hash of the whole id, as the Release store's
    (`bucketOf`): StashDB's ids are UUIDv7 and all begin `01`, so the first digits crowded every
    StashDB record into `scope/seen/01`, which dropped the newest past 1,000. The removal task reads
    each key at most once a step (`lookupRecords`, a page of 1,000).
  - **A page's Scenes together (#229):** more than four noted at once go into one key,
    `scope/seen/page/<2 hex>` by the first one's hash, so a page of 40 is one read and one write. A Scene's
    last day is the latest of both.
- **How the plugin learns of each touch.** What a Viewer does in StashFlow or Kodi passes through
  the plugin's adapter, so it is seen as it happens. What a Viewer does in Ether's own apps is not,
  and Ether tells a plugin only some of it:

  | Touch | Seen from StashFlow or Kodi | Seen from Ether's own apps |
  |---|---|---|
  | A play, an O, a resume | the plugin's Watch history (`watch/<viewer>/<hex>`) | **events**: subscribe to `viewer.watch.watched` and `viewer.watch.progress`; their payload carries the plugin's `itemRef` (Ether strips it for other plugins; `fanOutEvent`). Ether does not send a plugin the events it produced itself (`r.ID == producer`), so StashFlow's plays come only from Watch history. Kept in `scope/played/<hex>` |
  | A rating | Watch history (Scenes); `favourites/<viewer>` ratings (Performers, Studios) | **a sweep**: `viewer.rating.submitted` carries Ether's title key, not the plugin's item, so it cannot be read back to a Scene. Read with `kinds.state` in the Viewer's sweep (below) |
  | A Scene starred | the adapter's `kinds.favorite` call | **a sweep**: no event. `kinds.favorites` in the Viewer's sweep |
  | A playlist entry | the adapter's `kinds.playlistUpdate` | **a sweep**: no event. `kinds.playlists` in the Viewer's sweep |
  | A Favourite Studio or Performer | `favourites/<viewer>` (the plugin's own) | not in Ether's apps |
  | A Local file | the item's `localFile` field, `local/scenes/` | the same |
  | A Pack | `pack-fav/files/…`, the Scene's stored Releases | the same |
  | Opened | FindScene, the stream and screenshot routes | **nothing**: no event, no state |

- **The Viewer's sweep:** Ether's viewer state can be read only within that Viewer's adapter
  request (`kinds.state`, `kinds.favorites`, `kinds.playlists`). So once a day per Viewer, on their
  first StashFlow or Kodi request, the plugin reads their Ether favourites and playlists of its
  Scenes (one call each) and their state of the Scenes the removal task holds as due
  (`scope/due`, at most 500: one `kinds.state` call), and keeps the Touched ones in
  `scope/ether/<viewer>`. A sweep runs after the answer is due, never delaying it.
- **What Ether cannot tell a plugin** (flagged; an upstream issue may be asked for, under the
  `ether-plugins` skill's rules, the Owner saying yes): a Scene starred, rated or put in a playlist
  in Ether's own apps by a Viewer who never uses StashFlow or Kodi; and any Scene opened in Ether's
  own apps. Such a Scene can be removed while untouched in the plugin's eyes.
- **Measured (#66, 2026-12-19, a throwaway Ether v0.4.1, the plugin installed): a removed Scene's
  Ether state does not come back when its id is written again.** As a Viewer in Vela, a Scene was
  played, starred, given a thumbs-up (a rating of 10, which the plugin's `kinds.state` read back)
  and put in a playlist; the plugin deleted it (`kinds.delete`) and wrote the same id again. After:
  no play, no rating, not starred, and the playlist kept its entry in its length but showed it to no
  app (`itemCount` 0). Why (Ether's source): every Viewer's state is keyed by the item's rating key,
  `PluginKeyOffset` plus `plugin_items.seq`, and a sequence number is never reused
  (`allocateSeqRangeTx`, `internal/pluginitems/store.go`): the re-written item got seq 2 for 1. The
  old rows stay in Ether's tables (`state_watch`, `favorites_items`, `state_playlist_items`), keyed
  by a number nothing reads. Updating an item without deleting it keeps its key and its state. So
  what Ether's apps did with a Scene is lost for good with its removal, not only hidden until the
  next lookup: the sweep of the due Scenes reads it first, and the gap above stays a real loss.
- **Who can touch a Scene in Ether's own apps at all:** the plugin declares the Scenes library
  adapter-only (manifest `present.adapterOnly`), so Vela, Plex and Jellyfin show no Scene unless the
  Owner publishes the library to them (the library's apps in the console; live is adapter-only). On
  an install as shipped, every touch passes through StashFlow or Kodi.
- **What Ether tells a plugin, all of it** (read at v0.4.1, `internal/events/schemas_viewer.go`,
  `internal/plugins/events.go`): the viewer events are `viewer.watch.scrobbled`, `.watched`,
  `.unwatched` and `.progress` (with the plugin's `itemRef` for its own items), `viewer.rating.submitted`
  (Ether's rating key only), and account, access, invite and report events. No event names a
  favourite or a playlist entry, and no host route reads a Viewer's state outside their adapter
  request (`viewerStateFor`, `internal/plugins/host_viewer_state.go`). Opened in Ether's apps: nothing.
- **As built (#66):** `src/scope/touched.ts` `touchedCheck(host)` reads what all Scenes share once
  (every Viewer's Watch history, Favourites, `scope/played`, `scope/ether`, the Packs' records) and
  answers each `HeldScene` (`heldSceneOf(item)`: its id, `hints.stash` Studio and Performers, the
  `localFile` field) with at most the two Local index keys (`LocalFileStore.holdsAnyFor`), each
  read once; `isTouched` is one Scene's. A resume point counts as a play (Ether's `progress` event
  does too). A StashDB Favourite's history walk wanted counts too, by the walk's own rule
  (`stashDbHistoryWalks`, `ofWalkedHistory`, #65). A Favourite parent Studio counted for its own
  Scenes only, as the hints named no parent Studio's id: #67 added it (below). Lookup records:
  `src/scope/seen.ts` `noteLookedUp` / `lookedUpOn`, written by FindScene, the stream and screenshot
  routes (not the next Scene's warm-up) and ThePornDB's lookup keep (`keepFetched`: the Scenes it
  wrote; StashDB's adapter, #61, calls `noteLookedUp` from its keep); a Scene noted today is not
  written again; a full key drops its oldest record. A StashDB Scene has none while the Scope is
  the whole (`scopeIn`, #60); a ThePornDB Scene always may. The trending fetch notes each trending Scene held after it (#62). Events and the sweep: `src/scope/ether-touches.ts`; the sweep
  runs in the Viewer's first adapter request of the UTC day once its answer is built and before it
  is sent (three host calls), skipped when the answer's time has passed: Ether retires a hosted
  instance whose call ends with promise jobs queued, so nothing can run after the reply. A sweep's
  played or rated Scenes are kept for good (a play stays a play); its stars and playlists replace
  the last sweep's. `scope/due` is the removal task's to write (#67).

### The Rolling window and removal

- **The setting** `keepUntouchedDays`, "Keep untouched Scenes for (days)" (What to import), empty
  means the Recent days (Q5), 1 to 365 (empty with 0 Recent days: 30). Both sources. As built
  (#88): 30 as installed, the schema's default, since Ether's drawer cannot leave a number empty;
  unset or 0 reads as 30, whatever the Recent days.
- **What is kept**, for each held Scene of a Catalogue source (Local Scenes and Merged ThePornDB
  Scenes are never removed):
  - a Touched Scene;
  - a Scene in the Scope: StashDB's whole, or from its year on (as built, #88: ThePornDB's Studios
    to always import were removed; a Viewer's Favourite does the same, its Scenes Touched);
  - a Scene dated within the Rolling window or the Recent days, whichever is longer (a Rolling
    window shorter than the Recent days would remove what the next walk brings back);
  - a Scene with a lookup record within the Rolling window.
- **What is removed:** the rest, at the next pass. A Scene outside the Scope with no lookup record
  dated before the Rolling window (or undated) goes: it came in through the Recent days and aged out,
  or a narrowing left it out. So a Favourite dropped, or a Studio taken off the always list, makes
  its Scenes ordinary: those not Touched, not opened or looked up within the Rolling window and not
  in the Scope go at the next pass.
- **The removal task** "Removing untouched Scenes" (level 3, Background work, once a day): walks
  the plugin's items by id (`kinds.items`, 1,000 a page, a page a step), reads each page's Scene
  date, Studio, Performers and `localFile` from its hints, checks the lookup records, Watch history,
  Favourites, `scope/played`, `scope/ether/<viewer>`, Local files and Packs, and deletes the rest
  (`kinds.delete`, 500 a call), with their Releases' and images' records. Scenes about to go (within
  a day of their Rolling window's end) are kept in `scope/due` for the Viewers' sweeps. No Catalogue source
  is asked. A pass on a recent-only install reads a few thousand items; on a whole install it finds
  nothing to remove and is skipped while the Scope is whole and ThePornDB holds nothing.
- **ThePornDB's Recent days:** a day leaving them no longer keeps what it kept: its untouched
  Scenes leave a Rolling window after their date. The re-walk at 7 days stays; the re-walk at 30 days
  runs only while the Rolling window is longer than 30 days (else its Scenes would be removed as
  they came).
- **A removed Scene** is found again by the next search or page that reaches it (Q4).
- **Decision (the Owner, 2026-12-20): removal runs whether or not the Scenes library is published
  beyond the adapter.** When the Owner lifts `present.adapterOnly` and publishes the Scenes library to
  Ether's own apps, the removal does not pause. What keeps a Scene is the same: plays seen through
  Ether's watch events (`scope/played`), and everything else in Touched. A favourite, rating or
  playlist entry made in Ether's own apps (not StashFlow or Kodi) is not seen (only a Viewer's own
  StashFlow or Kodi requests can read it, through the daily sweep), so such a Scene can be removed,
  and that state is lost for good (#66's measurement). The setting's help says so plainly, and so
  does the user guide ("Untouched Scenes leave").
- **As built (#67):** `src/scope/removal.ts`, task "Removing untouched Scenes" (`scope-removal`,
  level 3, `periodMs` a day, `nextDueAt` the next UTC day): a pass reads `kinds.items` 1,000 a step
  from the cursor in `scope/state` (`{v, pass?: {cursor, read, removed, due, startedAt}, last?: {day,
  endedAt, read, removed}}`, other fields kept for #68 and #69), deletes 500 a `kinds.delete` and
  drops the removed Scenes' Release records (`ReleaseStore.forget`). The rule per Scene: `local-` and
  Merged ThePornDB ids skipped; a StashDB Scene kept on the whole, an unchosen Scope (`scopeIn` null)
  or, from a year on, dated from 1 January of the year; (a ThePornDB Scene's always list
  is gone, #88); else its
  last day kept is the later of its date plus `keptByDateDays` (the longer of the Rolling window and
  the Recent days) and its lookup record plus the Rolling window. Untouched and on, before or past
  that day, it is due; past it, it is removed only when the due list written on an earlier day
  (`scope/state.dueDay`) named it, so a Viewer's sweep had a day to read it. One past the list's
  500, or never listed (a first pass, a dropped Favourite, a narrowing), is listed and waits a day:
  removal is at most 500 Scenes a day (#68 pages the list: 50,000 a day, below). `scope/due` is written at the pass's end, the most overdue first, at most 500 (deleted
  when none). Wanted once a UTC day while a Scope is chosen that is not
  whole or ThePornDB holds Scenes (`theporndb/held`); unread settings remove nothing. Settings
  (`catalogue/scope.ts`): `KEEP_UNTOUCHED_SETTING`, `rollingWindowIn`, `keptByDateDays`. A read
  that fails stops the step before anything is deleted: the pass's reads are watched
  (`watchedReads`), since most readers (`readJSON`, `allFavourites`, `mergedInto`) answer a key they
  cannot read as empty, which would make a Touched or Merged Scene look ordinary. `ReleaseStore.forget`
  cannot guard against a concurrent write of the same key (no conditional write in Ether's KV);
  either outcome, a lost record or a removed Scene's kept, is harmless (its comment says why). Images' records
  (`images/<2 hex>`) are not forgotten: they are keyed by image id, shared with Studios and
  Performers, and drop their oldest themselves. A Merged ThePornDB Scene's StashDB twin is an
  ordinary StashDB Scene, judged by the ids Merged into it too (as built, #160): a Viewer's history
  moves only on their next request, so what Touched the ThePornDB Scene (its Watch records, plays and
  stars in Ether, Packs, and the Favourites its hidden item names) makes the StashDB Scene Touched, and
  the later of their lookup records counts. A Merge carries the lookup record; for one an earlier build
  made there is no repair pass: the removal reads the ThePornDB Scene's record through the redirect
  each time, which needs no run of its own before the pass and misses no Merge made meanwhile. The
  redirects are read once a step, only when a StashDB Scene is past the last day its own date and record keep it, and one
  that cannot be read stops the step. The removal and the Merge task take turns (`theporndb/turns.ts`).
  - **The parent Studio in the hints (decided here):** `hints.stash.studio.parent`, the Studio's
    parent's id (StashDB's parent; ThePornDB's parent, else its network), written from now on with
    every Scene (not a kind field: no manifest change, no rewrite). `HeldScene.parent` reads it, so a
    Favourite parent Studio's sub-Studios' Scenes are Touched, and `ofWalkedHistory`'s parent test now
    fires. An item written before names its parent only by name (`network`): until it is written
    again, such a Scene is Touched while any Studio is a Favourite or a Studio's walk is wanted
    (`HeldScene.parentUnknown`); a Scene whose Studio has no parent (no `network`) is judged as any.
  - **Touched, widened (found building this):** a ThePornDB Scene names its Performers by ThePornDB
    id, while a Favourite of a paired ThePornDB Performer is kept as the StashDB one
    (`allFavourites`): each Scene's ThePornDB Performers are read through their pairing too
    (`asPairedPerformers`). And a ThePornDB history walk wanted for any reason (a Favourite's, a
    Favourite StashDB Studio's twin, the always list: `thePornDBHistoryWalks`) keeps its Scenes, as
    #65's StashDB walks do; without it a Favourite StashDB Studio's ThePornDB extras would go. A
    Favourite StashDB Studio's ThePornDB twins in the pair store (`studioTwins`) count as Favourites
    too, with no walk wanted (no token, the twin's walk not started). A big compilation's hints hold
    only its first Performers (`fitHints`): the `performerIds` field names them all, and a Scene
    whose ids may be cut (the field at its 256 cap, or absent with fewer hinted than credited) is
    Touched.
  - **A ThePornDB Scene the feed keeps for a Release** (`playback/feed.ts`, ThePornDB's part of the
    Catalogue) is noted looked up as it is kept, so its Rolling window starts then: an older one is
    not removed by the next pass before a Viewer can see it.
  - **ThePornDB's re-walks:** the first (7 days) always; a later one (30 days) only while that age
    is under `keptByDateDays`, so Recent days over 30 allow it too (the spec said the Rolling window
    alone; either keeps a Scene that old by its date). A day passed over keeps its re-walk due until
    `LATE_DAYS` after, so raising the window walks it a day late.
  - Tests: `test/rolling-window.test.ts` (each touch kept a year on; the due sweep; a dropped
    Favourite; the always list; Local and Merged; Recent days only and a search again; the whole
    with no ThePornDB runs no pass; from a year on, the year's Scenes never roll off; both keys and
    no Scope, StashDB's Scenes stay),
    `test/theporndb-rewalk.test.ts`.

### Creator sites: only when looked up (#83)

- **The setting** `creatorSites`, "ThePornDB's creator sites" (What to import), gains a third choice,
  **Only when looked up**, the default; Off and On are as before. Its values are `"lookups"`,
  `"false"` and `"true"`; anything else reads as the default. A boolean, which only unreleased builds
  saved, is not read (#113).
- **Only when looked up:** a creator site's Scene is kept everywhere but the Recent days' walk and
  its re-walks: when a Viewer looks it up (a search, a Studio's, Performer's or Tag's page, in the
  request or by Background work), when a Favourite's history brings it
  (and the sync's read of that history's newest page), when it is held and fetched again, when a
  Local file is found to be it, and when the feed Matched a Release for it, once that Release is
  stored (then it is noted looked up, as #67 does). Once kept it is an ordinary Scene under the
  Rolling window.
- **Why (the Owner, 2026-12-20; measured that day):** of 142 creator Scenes drawn from three days
  (2026-06-20, 11-20, 12-13; ManyVids 60, I Want Clips 24, Clips4Sale 18, Yourvids 9, PornHub 9,
  FansDB 6, Faphouse 4, HobbyPorn 2, single creators' own Studios 10) the Owner's indexers Matched 2
  (1.4%, both FansDB's OnlyFans releases), against 11 of 27 studio Scenes (41%) of the same days,
  two searches each in the plugin's own order and rule (f). Release groups do not post the clip
  platforms; a creator search's results are other Studios' Scenes of a similar name. Creator Scenes
  are about 3,100 of a day's ~3,550 (ManyVids alone 52–56%): kept in bulk they would make
  ThePornDB's part of the Catalogue about 7 times larger (1.3M items a year, over Ether's 2M cap
  beside prod's StashDB rows) and `/changes` about 2,500 requests a day, for about 45 playable Scenes
  a day. Their metadata is passable (real titles, a picture, a date; but 71% name only the channel's
  handle as Performer, shorter, fewer Tags, ~10% the same clip on two platforms). Lookups keep the
  few a Viewer wants.

#### A single creator's own Studio (rules A and B)

- **What the colon test missed** (2026-11-18, the whole day, 3,610 Scenes): of the 396 Scenes it
  left as studios' (306 Studios), hand labels read 284 studio, 72 a single creator's own (18%), 31
  re-posts (8%: old Scenes under new dates, all on analvids.com) and 9 unsure; 33% of the studio-rule
  Scenes of the three days above were a single creator's. ThePornDB marks no Studio's kind
  (`/sites/{id}` has no type, Scene count or Performers; `url` is often made up).
- **Rule A** (free, each Scene): the Studio's name, case, spaces and punctuation aside (`plain`),
  equals the name, an alias or the credited name of one of the Scene's Performers (`Lelu Love`,
  `Sara Jay`, `Kany-Jane`). Equality only, as decided: the research's "or one contains the other at
  5 characters" (`Catalina Cruz VR`, `Juniordelao31`) is not built. **Recomputed for equality** on the
  same labels (2026-12-20, `tpdb/single/` and `tpdb/avail/` in the research scratchpad): day A, 28 of
  72 single-creator Scenes (39%), 1 of 284 studio Scenes (Martin Spell, a performer-producer), 3 of
  9 unsure, 0 of 31 re-posts; the three days' random pages, 22 of 27 single-creator Scenes and none
  of 54 studio Scenes; the 108 Studios read (named after a Performer in at least half their newest 25),
  16 of 32 single creators' and none of 58 studios. (The research's figures with containment were
  38 of 72 and 23 of 32.) Day A's rows name Performers without aliases or credited names, so the
  built rule, which reads those too, catches a little more there.
- **Rule B** (one request a Studio): a Studio with **no parent and no network** (by its row's objects
  or by `parent_id` / `network_id`, `underAnother`) whose newest 25 Scenes
  (`/scenes?site_id=<n>&orderBy=recently_released`) have one Performer (the shared one) in 80% of
  them or more. On every Studio read it caught 27 of 32 single creators' but 2 of 58 studios
  (Hardcore Holiday, TSPOV: POV studios whose producer is in every Scene, both with a parent), so it
  is asked of parentless Studios only: "A (equality) or parentless B" catches 20 of 32 single
  creators' Studios and no studio. Fewer than 4 Scenes give no verdict as a single creator's (read
  again after 14 days).
- **The colon test** compares names with spaces and punctuation aside: `My Dirty Hobby: Schnuggie91`
  under `MyDirtyHobby`, `SwagLive: Sunnyday9` under `Swag Live`.
- **Availability** (2026-11-18, two searches each, rule (f)): the research's rule A (with
  containment), whose catches include every catch of equality, Matched 0 of 47; B's 23 more Matched 2,
  both on Studios with a parent (Vicky at Home, VNA; Hardcore Holiday, Adult Prime), which parentless
  B keeps; the 31 re-posts 0 (their date is the re-post's, so a release of the original cannot
  Match); the Anal Vids network's 67 sampled Scenes 0; a studio control 6 of 30. So "A (equality) or
  parentless B" drops about 46 Scenes a day from the walk (41 single creators', 1 studio, 4 unsure;
  58 with the research's A), none of them playable in the sample. Re-posts have no clean structural
  rule (the best try caught 8 of 12 with a studio false positive), and are left as they are; Anal
  Vids as a platform would need a name list (not built).
- **As built (#83, after review):** `src/theporndb/single-creator.ts` (`namedAfterItsPerformer`,
  `parentless`, `oneCreatorIn`, `singleCreatorStudios`, `queueStudioReads`, `readNextStudio`,
  `forgetStudioReads`); `keep.ts` `readCreatorSites` (`"off" | "lookups" | "on"`) and
  `creatorSiteLeftOut(host, scenes, {recentDaysWalk, choice})`. `keepThePornDBScenes` keeps creator
  sites' Scenes on "lookups" unless told `recentDaysWalk` (only `walkDayPage` says it, with the
  setting read once a step). The feed asks first whether its Scene is a creator site's left out of
  the walk: such a Scene is kept, and noted looked up, only after `keep()` stored its Release (a bad
  NZB, a wrong length or a put-aside candidate keeps nothing). Rule B's reads are the walk's
  (`widening.ts`): a page's kept Scenes on parentless Studios with no verdict queue their Studio
  (`theporndb/solo-reads`, its number from the page's rows, at most 100), and each step reads one
  waiting Studio before the next page, at the pace. A Studio ThePornDB will not answer for
  (unreachable, an answer it cannot read) is taken off the list with no verdict and the walk goes
  on; the walk queues it again when it meets it next. On On the list is emptied and nothing is read.
  **A Studio not read yet counts as a studio**, so its Scenes on the page that first met it are kept
  (as before #83) and roll off with the Rolling window; holding them back would lose a real studio's
  first Scenes, or cost each page again. Verdicts: `theporndb/solo/<hex>` (16 keys, 300 Studios
  each, the oldest read dropped), kept 90 days. Every keep reads the verdicts (no request), so on
  Off a Studio B found is left out of a lookup too. Tests: `test/creator-sites-looked-up.test.ts`
  (real Studio and Performer shapes from 2026-12-20's reads), `test/theporndb-feed.test.ts`,
  `test/local-theporndb-phash.test.ts`.

### Narrowing the Scope (Q4)

- From the whole to from a year or Recent days, from a year to a later year or to Recent days, or
  fewer Recent days: the Scenes the new Scope leaves out that nobody Touched are removed by the
  removal task's next pass, started when the setting is saved rather than the next day
  (`scope/state` notes it; the configure route never starts a job, so the next schedule does), gently: a page a step, level
  3, so Ether stays responsive while it deletes up to a million items. A Scene opened within the
  Rolling window is kept too (it has a lookup record).
- **Warned before saving:** the Scope's help and the wizard step say that a smaller Scope removes
  the Scenes it leaves out unless played, rated, starred, in a playlist, with a Local file or in a
  Pack, and that a removed Scene is found again by a search or a page.
- **As built (#68):**
  - **No walk for a narrower Scope date** (`catalogue/filters.ts` `onlyScopeDateNarrowed`, used by
    `job.ts` `filtersChanged` for `syncDue`, `walksEveryScene` and a run's `mixed`): a `filterKey`
    that differs from the Catalogue's only by a narrower Scope date (the whole to a year or Recent
    days, a later year, a year to Recent days, fewer Recent days) walks nothing; the next ordinary
    sync records the new key. Any other change walks as before; `MIXED_FILTER_KEY` always walks. The
    year left `scopeKeepsAllOf` (so `keepsAllOf` and `mustPrune`): a later year is safe to ask
    StashDB with, and prunes nothing. A walk of every Scene on a Scope that is not whole never
    removes a Scene for its date (it was removed from a year on when a Tag or Studio left out made
    the walk ask without the year): one outside the date is written only when held (below, "Edits to
    held Scenes").
  - **The pass on the next schedule** (`scope/removal.ts`): `scope/state.applied` is the Scope the
    last pass started with (`pass.scope` while one runs); a Scope narrower than it (`scopeNarrowed`,
    `catalogue/scope.ts`, the one copy of the rule) makes the task wanted whatever the day. No `applied` (no
    pass yet) is not a narrowing. A narrowing during a pass is applied by the rest of
    its walk (each step reads the settings), and the next pass starts as it ends.
  - **As built (final review, #58):** no pass runs on the whole with no ThePornDB Scenes, so none
    wrote `applied`. The configure route (Ether delivers the new values to `/ether/configure` and
    stores them after it answers, so `settings.get` still reads the old) writes `applied` from the
    old settings while they kept every StashDB Scene and no pass is under way (`noteScopeBeforeSave`):
    a narrowing from the whole starts its pass at once and the Status page says "Narrowing the Scope".
  - **Departure from the ticket's first box:** untouched Scenes outside the new Scope are *listed*
    by the first pass and go in the next day's, as #67's due-list rule asks (a Viewer's sweep has a
    day to read their Ether state of a Scene before it goes). The pass starts on the next schedule
    after the save (the configure route starts no job), not at the save itself.
  - **Lookup records on the whole (after review):** opening a Scene (FindScene, its stream or
    screenshot route) notes it on the whole of StashDB too, so a narrowing keeps what was opened
    within the Rolling window. Measured with `MemoryHost` (random UUIDs): about 45 bytes a Scene
    opened (1,000 Scenes: 45 KB in 251 keys; 11,000: 495 KB in the 256), at most 256,000 records
    (~11.5 MB) when every key holds its 1,000; a full key drops its oldest record. A Viewer opening
    100 new Scenes a day adds about 1.6 MB a year. StashDB's newer ids are time-ordered (`01…`), so
    their records crowd one key and drop sooner; that only shortens how long an opened Scene is
    kept past a narrowing.
  - **The due list, paged** (`src/scope/due.ts`; the #67 review: 500 a day was too slow): a pass
    writes its list as it walks, in its order (`kinds.items` by id), in pages of 500 (one
    `kinds.state` call each) at `scope/due/<gen>/<n>`, at most 100 pages (50,000 Scenes a day; a
    million left out by a narrowing go over about 20 days, a ThePornDB day's 500 at once), and
    publishes it at its end in `scope/due` (`{v: 2, gen, day, lasts}`: each page's last id). The
    next day's pass reads the published pages in step with its walk (a page whose ids start before
    the step's last item; ids compared as JavaScript strings, which may order a few unlike Ether's
    database: a Scene then waits a day more, never goes unlisted) and deletes each once past it, so
    storage holds about one list (~2 MB at most, twice while a pass writes). A page storage refuses
    ends the list there. Listing is in id order, not most overdue first: an ordinary day lists far
    fewer than 50,000.
  - **The sweep pages over a Viewer's requests** (`sweepDuePages`): each StashFlow or Kodi request
    reads the published list's pages from where that Viewer's last request stopped
    (`scope/ether/<viewer>.due`: generation, pages read and the list's pages), at most 10 pages (10
    `kinds.state` calls) a request, within 1 second and before the answer's time, after the answer
    is built; a call is started only while the time left is more than the slowest call so far took.
    Stars and playlists are still read once a day. Once a Viewer has read the whole of the list they
    found today, a request reads their record alone, as before the list was paged; a list published
    later the same day is read by them the next day.
  - **A page goes only once every recent Viewer has read it (after review):** the pass reads each
    Viewer record (`pagesSweptByAll`, `ether-touches.ts`) and takes the pages, from the first, that
    every Viewer whose sweep ran within the last 7 days (`ACTIVE_DAYS`, by the record's day) has
    read of that list; a page past them names nothing to remove, so its Scenes are listed again and
    wait a day. A Viewer with 5 requests a day reads 50 pages, so those go and the rest come first
    in the next day's list. No active Viewer: every page counts as read. A record that cannot be
    read stops the step (a watched read).
  - **A due list that cannot be read** (or a storage failure reading it) removes nothing for that
    step; the pass's end writes a new list over it.
  - **Edits to held Scenes in a walk of every Scene (after review):** a walk asked without the date
    (a Tag or Studio left out, `scopeSafe`) reads each Scene outside the date from Ether
    (`heldSceneIds`) as a sync does (#62), so a held one is written with StashDB's edits and judged
    without the date. That is one `kinds.items` read per such Scene on that rare walk.
  - **Measured on a throwaway Ether (2026-12-20, Ether v0.4.1 on SQLite, this branch's build;
    the Catalogue synthetic, not a copy of live's):** 210,000 StashDB Scenes written through
    Ether's `kinds.upsert` by a throwaway job (dates spread over 2005 to November 2026, 900
    Studios, 20,000 Performers, 50 Tags; about 45 a second once past 50,000). The whole narrowed to
    Recent days (30): the pass started about 2 minutes after the save (the next schedule) and read
    the 210,000 in 5 minutes 10 seconds, listing 100 pages (50,000 Scenes). With the list's day
    moved back by hand (no day passes on a throwaway), the next pass read 210,000 and removed
    49,986 in about 27 minutes, and the one after read 160,014 and removed 49,974 in 16 minutes 23
    seconds (the 14 and 26 left were dated 30 to 31 days back: due, not yet past their last day,
    as the day had not really moved). Every 3 seconds through each pass a StashFlow list (25
    Scenes by date), a title search, page 2,000 of a title sort, two owner pages (the plugin's and
    its jobs) and a write (StashFlow's `sceneSaveActivity`, a Watch history write) were timed; none
    failed. Idle: list 57 ms median, search 112 ms, page 49 ms, owner pages 2 ms. While listing:
    53, 114, 47 and 2 ms medians (p95 69, 244, 57). While removing (the third pass): list 76 ms
    median (p95 122, max 223), search 141 (p95 244), page 57 (p95 107, one 1.7 s), owner pages 2
    (p95 3, max 329), the write 7 ms (p95 47, max 466). A Viewer's sweep of 10 pages added about
    200 ms to each of their first ten requests after the list was published (about 20 ms a page:
    the page's read and one `kinds.state` of 500). On PostgreSQL, and on live's real Catalogue,
    still to see.
  - Tests: `test/scope-narrowing.test.ts` (the whole to Recent days; a year to Recent days after
    the day's pass; the whole to a year walks nothing and keeps a played Scene; a later year with a
    Tag left out walks for the Tag only; widening walks; a walk without the date applies edits to a held
    Scene), `test/rolling-window.test.ts` "The due list, paged" (1,200 go in a day; the 50,000 cap;
    a sweep's 10 pages a request; a page a Viewer did not reach waits; no call without time left; one
    read once read through; an unreadable list), `test/scope-touched.test.ts` (records on the whole).
- **A Tag or Studio left out on Recent days** (as built, #167): the walk of every Scene asks StashDB
  for the days alone, so a held StashDB Scene outside them that has one was never removed. The removal
  pass takes it: neither its date nor a lookup record keeps it, a touch does (a Favourite's too), and
  it goes 24 hours after a published list first named it for that, however it was listed before (each
  list carries that time on, `due.ts`), so putting the name back within the day keeps it; a later save that leaves out a name starts the 24 hours again (`scope/left-out-at`). More names left out than the last pass started with
  (`ScopeState.leftOut`) start a pass at once. No walk of the whole of StashDB is made for it.
- **A Favourite's history on StashDB** is walked again when What to import is widened (as built, #167;
  `Walk.with`).

### Favourites' histories on StashDB (Q8)

- On any Scope but the whole, a Favourite StashDB Studio or Performer has its whole StashDB history
  walked as Background work ("Whole histories from StashDB", level 3): `stashdbSource`'s
  `studioScenes` / `performerScenes`, pages of 100, no pace, kept through the Catalogue's write.
  The want and unwant follow `theporndb/history.ts` (a reason, `"favourite"`), keyed
  `stashdb/history/<studio|performer>/<uuid>`; one key per Favourite.
- Those Scenes are Touched (a Favourite's) and never roll off; dropping the Favourite makes them
  ordinary (above).
- **As built (#65):** `src/stashdb/history.ts`, task "Whole histories from StashDB" (id
  `stashdb-history`, level 3). The task's own step does the Favourites' upkeep (wants every
  Favourite StashDB Studio's and Performer's walk, unwants those no Viewer favours), so a Favourite
  made on the whole or before the key is walked once the Scope is not whole; a star or unstar does
  it at once (`stashDbFavouriteChanged`, which writes nothing on the whole). Pages are asked oldest
  created first (the seam's order), one walk at a time, the longest wanted first; a finished walk
  is kept while wanted, so favouring again walks nothing. The keep is its own copy of the
  Catalogue's write (`keepScene` without the year or the Recent days; Local file marks, Available,
  upcoming Scenes held back unless listed), since #61's keep was built beside it. For Touched:
  `stashDbHistoryWalks(host)` and `ofWalkedHistory(scene, walks)` (its Studio, the Studio's parent,
  or a Performer walked). A Scene StashDB adds later with an old date is not walked (the walk is
  done); a new one dated within the Scope comes by the sync.

### Upgrade from v1 (Q2, Q10)

**An update from 1.0 is a reinstall (#110, the Owner, 2026-12-23):** the Performers library was removed
(e7f8ed9), and Ether refuses an update that removes a kind (measured on v0.4.1: HTTP 400 "kind was
removed", with `replaceLibraries` too; `canRebuildChangedKinds`, `internal/plugins/install.go`). So no
v1.0.0 data reaches this version: an Owner uninstalls 1.0 and sets up afresh, and the release is a
major one. From the next release on, an update reads what the release before it wrote
(`CONTRIBUTING.md`, "Compatibility").

**As built (#113):** the code, tests and fixtures that read v1.0.0's data (#60, #69), and those that
read what unreleased builds saved (one days setting for both sources, `creatorSites` as a switch), are
gone.

### Status page

- The Catalogue panel's StashDB row names the Scope ("Recent days only: 30 days, 4,120 Scenes";
  "From 2020 on"), Scenes looked up and kept, Scenes removed in the last pass, and the narrowing
  pass's progress while one runs. ThePornDB's row: "Days of recent Scenes" for its Recent days.
  Counted by the removal task into `scope/state`; the page reads that key only.
- **As built (#70):** `src/scope/status.ts` `scopeRows`: "StashDB's Scope" (with a StashDB key:
  "The whole of StashDB", "From 2020 on: 120,000 Scenes", "Recent days only: 30 days, 4,120
  Scenes", "Not chosen: nothing is built until it is"; the count only while the Scope is the one the
  last pass started with, `scope/state.applied`), and after a pass, from `scope/state.last`:
  "Scenes looked up and kept", "Removed in the last pass" ("2 Scenes (1 hour ago)"), "Due to leave"
  (as built after the final review, #58: what the next pass removes, listed and past its last day
  by then, `last.next`, and the rest later: "4 untouched Scenes at the next pass, after each recent
  Viewer's next visit; 1 more later"; with none at the next pass, "N untouched Scenes, after the
  next pass"; before it the row counted tomorrow's Scenes and every listed one as the next pass's)
  ("50,000 of 160,000 untouched Scenes at the next pass; the rest after, 50,000 a day"); while a
  pass runs, "Removing untouched Scenes" ("Narrowing the Scope: 1,000 of about 1,506 read, none
  removed yet", sized by the last pass's read, else Ether's count). The removal task counts per page
  (`judge`): in the Scope, a StashDB Scene from the year on or dated within the Recent days; looked
  up and kept, a Scene of either source outside its Scope (ThePornDB's: its Recent days by date) that stays and has a lookup record; due, every untouched Scene at or
  past its last day (`due`), and of them those listed (`listed`, `due.ts` `dueListed`). One `kv.get`
  more on the page (still at most 12). ThePornDB's "Days of recent Scenes" row was already there
  (#60). The creator-sites choice is not shown: the page shows no ThePornDB setting.

### Storage within the KV budget

| Keys | What | Budget |
|---|---|---|
| `lookups/ask/<stashdb or theporndb>/<kind>/<id or hash>` | An ask and how far it is fetched (replaces `theporndb/ask/`) | ~200 bytes each, forgotten a week after fetched; at most 1,000 (the oldest done ask forgotten first) |
| `scope/seen/<2 hex>` (256) | Each looked-up or opened Scene's last day | ~50 bytes a Scene, at most 1,000 a key (~50 KB); a key full removes its oldest untouched Scene's record first |
| `scope/seen/page/<2 hex>` (256) | The same of a page's Scenes, noted together (#229) | the same |
| `scope/played/<hex>` (16) | Scenes played in Ether's own apps (events), for good | ~40 bytes a Scene |
| `scope/ether/<viewer>` | A Viewer's Ether favourites, playlist entries and due Scenes' plays and ratings, from the last sweep | ~40 bytes a Scene |
| `scope/state`, `scope/due`, `scope/due/<gen>/<n>` | The removal task's pass, the Scope last applied, the Status figures; the published due list and its pages (#68: at most 100 of 500) | under 8 KB; under 5 KB; ~20 KB a page, ~2 MB at most (twice while a pass writes) |
| `stashdb/history/<studio or performer>/<uuid>` | A Favourite's StashDB walk | ~200 bytes, one a Favourite |

That is 530 fixed keys, one a Viewer and one an ask or Favourite, beside the ~5,500 fixed now:
about 3,900 of the 10,000 stay free. `test/storage-budget.test.ts` lists `lookups/`, `scope/` and
`stashdb/history/` as it lists `theporndb/`. Reads in a pass are a bucket at a time in id order, as
`kv.get` strings stay in the instance (the skill's `runtime.md`).

### The settings' layout (#92)

The Owner's feedback (2026-12-20): the settings laid out as a whole, ThePornDB's own on a tab of
their own. Ether draws each ordinary group as a tab, in schema order, and every `advanced` group
folded at the foot of *every* tab (`SchemaGroups`, `web/src/pages/settings/SchemaForm.tsx`, v0.4.1
`ddf83ae46`); guided set-up draws no tab or group description at all, only a step's `fields` in
the step's order with each field's help (`SetupWizard.tsx`). So: one tab per thing an Owner
decides, in the order they decide it, no `advanced` group, and anything set-up must say goes in
its step. Keys, kinds, defaults, options and bounds are v1.0.0's and those added since
(`test/settings-schema.test.ts` holds them literally); group ids, order, descriptions and the
step's field order are all that moved.

As built:

1. **Catalogue** (`catalogue`): StashDB's Scope, Released from (year), Days of recent Scenes, Keep
   untouched Scenes for. *Why*: how much is imported ahead and how long the rest stays is the
   first decision, and the one set-up step 2 asks first; Days of recent Scenes is part of it for
   both sources, and the Rolling window defaults to it. The group also holds StashDB's key, which
   the drawer prunes (the integration card owns it): set-up's step 1 lists it by key.
2. **What to import** (`import`): the six genders, Youngest age, Oldest age, Leave out these Tags,
   Leave out these Studios, Shortest length, List Scenes before their release date, Performers
   screens list. *Why*: the filters both sources share. The ages say "Required genders, if any",
   so they follow the genders (they were after the length before). Scenes before their release
   date is a "which are listed" choice after the "which are kept" ones. **Performers screens
   list** moves here from Fine tuning: left empty it follows the Required genders, so it is read
   just after choosing them; it joins set-up's step 2 (placeholder "Automatic", so passing it
   costs nothing).
3. **ThePornDB** (`theporndb`): creator sites, JAV titles, movies (and the token, pruned in the
   drawer). *Why*: none does anything without a ThePornDB token and the drawer cannot hide them
   on it (it drops the integration card's key from the values `visibleWhen` reads), so the tab's
   description says "Only with a ThePornDB API token." once instead of each help. Set-up shows no
   tab description, so step 2's body says it ("creator sites, JAV titles and movies need a
   ThePornDB API token"). The labels keep "ThePornDB's": set-up lists them among the shared filters.
   As built since #126 (Ether v0.4.2): both hide a source's settings until its key is saved.
4. **Playing Scenes** (`playing`): Ask Hint providers, then TPB 4K Porn, Porn Tube and Adult Stremio
   addon hints (each `visibleWhen` the switch, from Fine tuning), Leave out these indexers, Away
   from home play first, New Scenes prepared a day, Read Favourites' Packs ahead of Play, then
   Usenet Packs read a day, Packs per Favourite, Look again every (days) (each `visibleWhen` the
   Packs switch; the last two from Fine tuning). *Why*: finding Releases, then playing, then
   preparing ahead; a child under the switch it depends on, so with the switch off the tab is
   six fields.
5. **Local files** (`local`): Scan every, Largest loss without asking, Keep Missing files, Edit a
   Local Scene in StashFlow, Viewer who may edit (`visibleWhen` the switch). *Why*: only an Owner
   with folders needs it, so it comes last; the description points at Ether's folder picker below
   the settings. Scan, the loss a scan may cause, and what a loss leaves (Missing) read as one
   chain; editing from StashFlow is its own decision, last.

**Fine tuning** is gone: folded under every tab it was read nowhere in particular, and each of its
fields has a tab where an Owner looks for it. The `visibleWhen` rules of #88 and #90 are unchanged.
Set-up's step 2 lists the first three tabs' fields in tab order (a test holds it); the checklist
names the Catalogue tab for the Scope ("Choose StashDB's Scope in the Catalogue tab of settings")
and, with ThePornDB alone, the three tabs; Days of recent Scenes at 0 and the unchosen Scope name
the Catalogue tab; the Local editing refusal names Local files.

**As built (per-source tabs and split Recent days, 2026-12-21):** the Catalogue tab is replaced by
**StashDB** (`stashdb`: Scope, Released from (year) shown only on `"fromYear"` (#113), and
StashDB's `recentDays` shown only on `"recent"`). **What to import** (`import`) gains
`keepUntouchedDays` at the end, with help saying it applies to untouched Scenes from either source.
**ThePornDB** (`theporndb`) gains `theporndbRecentDays` ("ThePornDB's days of recent Scenes",
default 30, 0..365, 0 = none) at the top, above creator sites, JAV and movies, keeping `"Only with a
ThePornDB API token."` once in the tab's description. **Playing Scenes** and **Local files** are
unchanged. `recentDays` stays StashDB's key; each source reads its own alone (#113). Each
source's `keptByDateDays` uses its own Recent days (StashDB's only on Recent days only). Set-up step
2, the checklist, `SCOPE_UNCHOSEN_TEXT`, and `NO_NEW_DAYS` name the new tabs.

**As built (tab order and Last N days copy, 2026-12-21):** **ThePornDB** moves before **What to
import** (`stashdb` → `theporndb` → `import` → `playing` → `local`), and set-up step 2's `fields`
follow the same order. `stashdbScope`'s `"recent"` option reads `"Last N days (set below)"`,
`recentDays` reads `"Days to import"`, `theporndbRecentDays` reads `"ThePornDB's days to import"`,
and the Status page shows `"Last 30 days: 3 Scenes"` (or `"Last 0 days (none)"`) for StashDB's
Scope and `"ThePornDB's days to import"` for ThePornDB's row.

**As built (aligned StashDB and ThePornDB wording, 2026-12-21):** `recentDays` reads
`"StashDB's days to import"` to match `"ThePornDB's days to import"`, both tab descriptions start
with `"Which <source> Scenes are imported ahead"` and state `"Only with a <source> API key/token"`,
and redundant conditional prefixes (`"On Last N days: "`, `"With From a year on: "`) are dropped
from `recentDays` and `importFromYear`.

**As built (texts true before and after the first build, 2026-12-25, #196):** the option reads
`"Last N days"` (the picker cut `"(set below)"` off; the days' own field follows it), and StashDB's tab
and its `stashdbStartImport` say what starts an import, not that one waits. A search on both keys that
nothing held answers, StashDB having been slow, gives ThePornDB until 11 s after Ether took it, not 6.5 s.

**As built (#199, 2026-12-25):** so does one with fewer than 10 Scenes held (`GOOD_RESULTS`), and one whose page
is not full while ThePornDB has more and can still be asked in the shorter time. A search's request keeps only the fetched Scenes
that may answer its words, told by the words Ether's text search looks for (`mayMatch`, `stash/browse-match.ts`); the rest
of the page is Background work's. One answer reads further while the page is not full; once the pages read hold as many
Scenes as the page asks for, answering or not, the search is settled (`AskRecord.settledTo`): asked again that day it asks nothing.

**As built (#202, 2026-12-25):** any page that is not full waits until 11 s, however many Scenes are held. The first page
of a search new to both sources is asked of both in one `http.fetchMany` (`besideTheFirst`), ThePornDB's by its turn of
the pace. Of StashDB's page the request writes until the Viewer's page lists full, by Ether's own browse; the rest is under
way (`AskRecord.underWay`), for the next page or Background work. A page that is not full stands under the count of what is
held, a Studio's, Performer's or Tag's too. Background work reads a search as far as a Viewer asked.

**As built (opt-in Performer catalogue, 2026-12-21):** added `importPerformers`
(`"StashDB's Performers"`, bool, default `false`) in the **StashDB** tab and set-up step 2. When
off, `Performers update` is not wanted, due, or runnable, `performersReady` returns `false`,
`findPerformers` queries StashDB live without reading stale `performers/hidden`, and
`IGNORED_BY_STASHDB` errors point to turning on **StashDB's Performers** in settings. Existing
`performer` items and `performers/state` are kept so toggling it back on resumes incrementally.

**As built (whole-Scope only for StashDB's Performers, 2026-12-21):** added
`visibleWhen: { key: "stashdbScope", equals: "whole" }` to `importPerformers` in
`settings.schema.json`, and gated `importPerformersIn(settings)` on `stashDbAllKept(settings)` so
non-whole Scopes never import, sync, or read the Performer catalogue even if `importPerformers: true`
was previously saved.

**As built (no Performer catalogue, 2026-12-22, e7f8ed9):** the two paragraphs above no longer hold:
the `performer` kind, `importPerformers` and the Performers update are removed. `findPerformers` always
asks the Catalogue source live, refusing the criteria StashDB ignores, and the directory lists fill
each page after their filters.

## Testing Decisions

- External behaviour at the `handle` seam with `MemoryHost`, the StashDB fake and the ThePornDB
  fake, as the ThePornDB tickets did.
- The lookup module tested once against both adapters with the same cases (`src/testing/`), as the
  source seam was: a search, a Studio's, a Performer's, a Tag's list; covered pages; a first page of what is held;
  one fetcher and a waiter; the count rule; out of time falls back to Background work.
- ThePornDB's on-demand tests pass unchanged after the move.
- Recent days only end to end: no Scope chosen, the build waits; chosen, the Recent days are built, a
  search finds an older Scene and keeps it, FindScenes counts the Studio's list as StashDB's total.
- Removal: a looked-up Scene past the Rolling window goes; the same Scene played, rated, starred,
  in a playlist, with a Local file, in a Pack, or of a Favourite stays; opened within the Rolling window
  stays; a narrowing removes untouched Scenes at its first pass and keeps Touched ones.
- Events: a `viewer.watch.watched` event with the plugin's `itemRef` makes its Scene Touched.
- On a test Ether (never live first): Recent days only with a real StashDB key; a narrowing from
  the whole on a copy of live's Catalogue, watching Ether's responsiveness while it deletes.

## Out of Scope

- A name index of either source (`docs/research` name-index notes: no bulk download exists, and
  KV and blobs cannot hold one well).
- Importing ThePornDB from a year or whole (ADR-0009).
- Directory rows' Scene counts (StashFlow's Studios and Tags tabs): they stay the held tally;
  Performers already show StashDB's `scene_count`.
- The feed and the folder scan: a Release's or file's StashDB Scene outside the Scope is not kept by
  the feed, as today (a Local file's is, being Touched).

## Further Notes

- Decided while writing this spec, beyond the notes: the setting keys (`stashdbScope`,
  `recentDays`, `keepUntouchedDays`); 0 Recent days allowed (lookups and Favourites only); opened
  restarts the Rolling window but is not Touched (Q4 leaves it out of what a narrowing keeps, Q5 lists it);
  (ThePornDB's always-imported Studios were Scope until #88 removed them); a dropped Favourite's Scenes are ordinary at once
  (removed at the next pass unless Touched, opened within the Rolling window or in the Scope);
  narrowing is the removal task's ordinary rule, its pass started at once; ThePornDB's 30-day re-walk only with a Rolling window
  longer than 30 days; StashDB pages of 100; on a Studio's or Performer's page with both keys,
  ThePornDB's twin only on the "clearly more" verdict; trending Scenes kept on a Scope that is not
  whole; the feed unchanged; the Viewer's daily sweep for Ether-native state.
- StashDB's Scenes a day: estimated by the Recent days ticket (#60) from held data (above, "Scopes",
  "Measured for #60"); a run with a real StashDB key on a test Ether is still to do.
