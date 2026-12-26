# Spec: ThePornDB as a Catalogue source, on its own or beside StashDB

Labels: `ready-for-agent`
Branch: `feature/theporndb-catalogue`, kept apart from main until the ThePornDB-only install works
end to end on a test Ether (`scripts/branch-worktree.sh --from`, `land-branch.sh --into`).
Sources: [ADR-0008](../adr/0008-theporndb-catalogue-source.md) (the decision and every
measurement of ThePornDB's API); [ADR-0001](../adr/0001-stashdb-catalogue-ether-sources.md);
[docs/research/theporndb-plugin.md](../research/theporndb-plugin.md) (the community ThePornDB
plugin); the StashDB client and sync (`src/stashdb/`); the Catalogue (`src/catalogue/`); the Stash
adapter (`src/stash/`); the recent-release feed (`src/playback/feed.ts`,
`src/hints/catalogues.ts`); Local files (`src/local/`); [CONTEXT.md](../../CONTEXT.md) (Catalogue,
Catalogue source, Scene, Merge, Favourite, Release hint, Hint provider, Match). Decisions:
[grilling-notes.md](grilling-notes.md). Issue: #3 (tickets are its sub-issues).

## Problem Statement

StashDB is invite-only. An Owner without an invite cannot get a key, and without one the plugin
has no Catalogue: nothing to browse, nothing to Match a Release to, nothing for StashFlow. Owners
who do have StashDB also miss what it holds little of: JAV, movies, and Studios StashDB has not
caught up with.

ThePornDB gives tokens to any registered account and holds far more, but it is too big to import
whole: 3,000 to 3,900 Scenes are dated each day, over a million a year, 87% of them from creator
sites. Its API allows about 25 requests in a burst and 25 Scenes a page. A Catalogue drawn from it
has to be chosen, and the Owner should not have to do the choosing.

## Solution

The plugin takes a **Catalogue source** per key. With only a ThePornDB key it works as it does
with StashDB today. With both, StashDB stays the record and ThePornDB adds only Scenes StashDB does
not hold.

From ThePornDB the plugin imports, without the Owner picking anything:

- each Scene the recent-release feed Matches a Release to (the Owner's indexers, and the Hint
  providers while they are on), that Scene alone (as built, 2026-12-19: no automatic Studios, see
  "Import");
- the whole history of each Favourite Studio and Performer;
- whatever a Viewer opens or searches for;
- and, if the Owner asks: Studios to always import, and the last N days of new releases (as built,
  #88: the always list was removed, since a Viewer's Favourite does the same).

Creator sites are left out unless the Owner includes them; JAV and movies each have a switch,
off by default. A ThePornDB Scene that StashDB later turns out to hold is Merged into the StashDB
Scene. A key removed leaves its Scenes in place, no longer synced.

## User Stories

1. As an Owner without a StashDB invite, I want to give a ThePornDB key and have a working
   Catalogue, so that I can use the plugin at all.
2. As that Owner, I want the Catalogue to fill itself with what my indexers and Hint providers can
   play, so that I do not have to choose Studios. (As built, 2026-12-19: the Scenes they have
   Releases of and the days of new Scenes, not those Studios' whole histories.)
3. As an Owner, I want creator sites left out unless I include them, so that the database holds
   what I watch and not millions of clips.
4. As an Owner, I want to switch JAV and movies on when I want them, so that they do not fill the
   Catalogue unasked.
5. As an Owner, I want an optional list of Studios to always import and an optional window of new
   releases, so that I can widen the Catalogue when I want more.
6. As a Viewer, I want a Studio or Performer I open, or a search, to show their ThePornDB Scenes,
   so that I can find a Scene nobody imported yet.
7. As a Viewer, I want favouriting a Studio or Performer to bring in their whole history, so that
   my Favourites are complete.
8. As an Owner with both keys, I want ThePornDB to add only what StashDB lacks, so that no Scene
   shows twice.
9. As an Owner with both keys, I want ThePornDB's Tags shown as the matching StashDB Tags, so that
   a Tag filter covers the whole library.
10. As an Owner with both keys, I want a ThePornDB Performer joined to the StashDB one only when it
    is surely the same person, so that nobody's page shows someone else's Scenes.
11. As an Owner who adds a StashDB key later, I want a ThePornDB Scene StashDB holds to become the
    StashDB Scene with its Favourites, Watch history, Releases and Local file links, so that nothing
    is lost.
12. As an Owner who removes a key, I want that source's Scenes to stay, marked as no longer synced,
    so that Watch history and Favourites survive.
13. As a Viewer in StashFlow, I want ThePornDB Scenes to look and play like any other Scene, and
    their source to be named correctly, so that the app works as before.
14. As an Owner with Local files, I want a file StashDB does not know looked up on ThePornDB by its
    pHash before it becomes a Local Scene, so that more files are recognised.
15. As an Owner, I want the plugin to stay well under ThePornDB's request limit, and the Status page
    to say how the ThePornDB Catalogue is coming along, so that I can see it working.

## Implementation Decisions

- **Ids.** A ThePornDB Scene is `tpdb-<uuid>`; its Studio, Performer and Tag ids in an item's hints
  likewise (`src/catalogue/scene-id.ts`, `src/catalogue/item.ts`). StashDB ids stay bare, so stored
  data is not rewritten. Anything that treats any UUID as StashDB's (`isStashDbId`, the image id
  regex in `item.ts`, `src/stash/graphql.ts` `stash_ids`, the endpoint filter in
  `src/stash/scenes.ts`, `src/stash/tag-ids.ts`) learns the source from the id.
- **A source seam.** The Catalogue, feed, Favourites, search and Local files ask one Catalogue
  source interface, not `stashdb/client` directly: Scenes on a date, a Studio's or Performer's
  Scenes, one Scene by id, a search, a pHash lookup, changes since a time. StashDB and ThePornDB are
  its two adapters. Both map to `StashScene`-shaped records and to `SceneFacts`.
  As built (#5): `CatalogueSource` in `src/catalogue/source.ts`, StashDB's adapter
  `stashdbSource` in `src/stashdb/source.ts`, the shared cases in
  `src/testing/catalogue-source-cases.ts`. It also has `performersNamed` (the feed's and Local
  files' Performer lookup by name) and, optional, `studiosByWord` and `studioScenesNear` (Local
  files' Studio step). What only StashDB has stays on its client: the whole-Catalogue walk with
  its import scope and edit streams (`stashdb/sync.ts`; a sync's changed Scenes go through
  `changesSince`), trending, the Performer, Studio and Tag directory, names and phrases. An
  adapter answers only ids of its own source (`sourceOfId` in `scene-id.ts`).
- **ThePornDB client** (`src/theporndb/`): REST, `Authorization: Bearer`, a `User-Agent` naming the
  plugin, 25 a page. Requests are paced (start at 20 a minute) with one cooldown in KV shared by
  the pool; a 429 (no `Retry-After`) backs off from 60 s, doubling to an hour. Lists are walked by
  single `date`, never past 10,000 results. As built (#6): the pace is shared by the pool too, one
  request every 3 s in one KV value (`theporndb/pace`) with the cooldown; the guest has no timers,
  so a request whose turn has not come throws `paced` or `cooling_down` with `retryInMs`, and a
  job comes back then. A step that had its turn comes back at the next one booked, a second after it
  while the pace refuses others, and never sooner than a second after its end, so a walk of long steps
  leaves the other tasks theirs (`untilNextTurn`, #168): a walk of short steps uses all 20 a minute. The token sits on its own Integrations card (`theporndb`, Test connection
  at `/ether/v1/setup/theporndb`), and the Test button adds whether ThePornDB accepted it.
- **Import.** A ThePornDB Studio enters the import when it is Favourited or on the always list.
  As built (the Owner's decision, 2026-12-19): no automatic Studios. The spec had a Studio whose
  Releases Matched in the feed reached a threshold (3 Scenes in 30 days) imported too, but the
  Owner's indexers carry Releases of most active Studios, so it would import nearly everything;
  and the feed and the folder scan already look each Release or file up on the sources and keep
  that one Scene, so Matching never needed the imports. `theporndb/automatic.ts` and its keys
  (`theporndb/automatic/counts`, `theporndb/automatic/imported`) are gone, with nothing to clear
  what an unreleased build wrote (the Owner, 2026-12-19: data written only by builds of this
  feature gets no cleanup, migration or old-format reading). An imported Studio's history is walked from its newest Scene back; new days
  come through `/changes`. Performer Favourites walk the Performer's Scenes. On-demand fetches keep
  what they fetch.
  As built (#7): on demand only while ThePornDB is the install's one source (with both keys,
  #14). FindScenes' search words (page 1) and its ThePornDB Studio and Performer criteria, and
  FindStudio / FindPerformer of a `tpdb-` id, leave an ask (`theporndb/on-demand.ts`, one KV key
  each) and answer with what is kept; the Background work task "What Viewers look up on ThePornDB" (level 1; named "Scenes from ThePornDB" until #19)
  fetches it a request a step, `continueInMs` on `paced` / `cooling_down`. A search is ThePornDB's
  best 25; a Studio or Performer its newest 250 (the oldest-first list walked from its last page
  back). Asked again a day after, or at once after a settings save that lets more in (as built, #186:
  `lookups/widened.ts`). Kept through `keepThePornDBScenes` (`theporndb/keep.ts`): the
  Owner's What to import, upcoming Scenes and creator sites left out (a site named
  `<its parent or network>: <creator>`; the platforms named otherwise and the switch are #9's).
  FindStudio / FindPerformer of a `tpdb-` id answer its id and name from kept Scenes (stored by id
  in `theporndb/names/…`), as does the name lookup behind a Scene list's criteria.
  As built (the Owner's decision, 2026-12-19, after StashFlow's tabs failed for want of a StashDB
  key): with a ThePornDB token and no StashDB key, FindStudios, FindPerformers, FindTags (their
  `q`, Favourites only) and FindStudio / FindPerformer / FindTag of a `tpdb-` id are answered live
  from ThePornDB's `/sites`, `/performers` and `/tags` (`stash/theporndb-directory.ts`), within the
  Viewer's request, under a search's time and pace (`viewerThePornDB`, `on-demand.ts`, since #3:
  until the answer's time from `X-Ether-Deadline`, 4 s a request, at most two turns ahead of the
  pool, else its turn waited for when no other Viewer's request waits, each turn read back), answers kept 10 minutes in 16
  `theporndb/lists/<n>` keys; paced, cooling down or failing, a kept answer, the kept name, else
  an empty page, never an error. ThePornDB's order whatever the sort (its list orders were never
  measured), names only as criteria, `scene_count` 0 (its answers carry none), logos and pictures
  ThePornDB's own `*.theporndb.net` addresses, loaded by the app. A single read remembers the name
  for its Scene list. GetStats: Ether's Scene count and the totals of the lists' kept first pages,
  else 0, asking ThePornDB nothing. With both keys the directory stays StashDB's. A ThePornDB
  Scene's StashFlow picture is the adapter's screenshot route answered with Ether's `art` reply
  (the kept item's poster art through Ether's image proxy). The Scene list's filters sent to
  ThePornDB (`TPDB_QUERY` in `theporndb/source.ts`) were measured on 2026-12-18: `site_id` with
  `site_operation=Site/Parent/Network` (a plain `site_id` is that site alone, a network's id
  nothing), `performer_id`, and `orderBy=former_created` (oldest created first); a value outside
  ThePornDB's enums is a 422. A big network passes the 10,000-result cap, so its walk is split by
  child site or date range.
  As built (#3, the Owner's requirement of 2026-12-19, "No one will search again"): on every
  FindScenes page, the search words and each ThePornDB Studio or Performer criterion ask ThePornDB
  within the Viewer's request (`answerInRequest`, `theporndb/on-demand.ts`) for the pages of 25 the
  page reaches not kept yet: a search's on `/scenes` in ThePornDB's
  order, a Studio's or Performer's newest first (`recently_released`, after its number when not
  known). The ask keeps `fetched` (pages kept) and `total` (ThePornDB's count); a list of one
  ThePornDB Studio or Performer alone answers `count` as max(held, `total`), and a page past
  ThePornDB's last asks nothing. A request that kept Scenes has the paging memory read again a
  page that ended the list (`listsGrew`, `stash/paging.ts`); otherwise a page past the end still
  asks nothing. Kept through the same keep before the Catalogue answers, so every Scene shown is held
  (no keep-on-open is needed: FindScene, the stream and the screenshot routes read the kept item).
  Time (the code review of 2026-12-19): the answer is due StashFlow's 15 s (its GraphQL timeout)
  from when Ether took the request, less 2 s (`viewerAnswerBy`): Ether's `X-Ether-Deadline` is
  30 s after it took it, and on an adapter request a lane wait does not move it, so time queued
  counts. ThePornDB is asked until 2 s before that (`KEEP_MS`), each request `VIEWER_FETCH_MS` 4 s
  at most; with StashDB's key every StashDB request of the keep ends by the answer's time
  (`boundedBy`). Pace: `getNow` with `aheadMs: VIEWER_AHEAD_MS` (two turns) and a `deadline`: a
  later turn is taken and waited for (a spin, `pause`) when it comes 1 s before the deadline and no
  other Viewer's request is waiting (`theporndb/viewer-wait`, a short-lived mark), so one lane at
  most spins and the others answer at once with what is held; each turn written is read back, and
  a request that finds another wrote the same turn after it is paced (KV has no compare-and-set:
  two requests can still share a turn when each reads its own write back before the other writes,
  a few milliseconds apart). No minute holds more than 23 requests; nothing is sent while cooling
  down. Order and a full page: pages of 25 are fetched and kept one at a time until the Scenes shown
  from them (`covered`: kept, or StashDB's in place) reach the page's end, the list ends or time
  runs out, so a page the keep left Scenes out of is followed by the next. A first page that could
  not reach ThePornDB answers with what is held, and the next page asks it again (as built, #208). As built (#186): a list whose fetched
  Scenes can sort ahead of the pages shown (a search; a Studio, Performer or Tag not newest first)
  remembers what each page showed (`stash/scroll.ts`): a later page goes on from the one before,
  then shows what came meanwhile. As built (#189): random order too, in the seed's order of what is
  held, then every Scene no page showed; and the StashDB twin of a Scene shown before its Merge is
  passed over. A search counts what the sources find, less the share of the Scenes read so far that was not kept,
  or one more than shown, while more is to come (as built, #208). As built (#199): with StashDB's key, only a search's Scenes that may answer its words are
  checked and kept in the request, and count towards a full page; three such pages in a row with none that does are the last asked for (as built, #208). As built (#202): StashDB is asked about all a
  page's Studios together, 40 a request; and a page that is not full counts what is held, whatever the source says. As built (#208, 2026-12-26): a search asks ThePornDB for Scenes with a Performer of the
  genders the Owner requires alone (`performer_genders[Female]=1`), as each page of 25 takes a turn of the pace; up to four pages are read
  and checked together, as many as the Viewer's page needs by what What to import keeps of them. As built (#208): a page past the first of a search, or of one Studio's, Performer's or
  Tag's list, that is not full while a source has more is answered with PAGE_NOT_FOUND_YET, not sent short, as StashFlow
  takes a short page for the last (a search that names a Performer or Studio only while a source was not reached; a search
  with a filter no source answers, a duration say, on its first page too). A search or a sole list newest first has a frontier for each
  source, the release day down to which its Scenes are held without a gap: a later page shows none older than the least far
  frontier, a source is read on only until the page is full above its own, and the list ends once each is at its end. A source that refuses, or gets no
  further in two asks in a row in which none does, takes no part in that scroll any more: the other's Scenes go on, it is asked again
  once they run out, for the list's end, and the list opened again has both in order. A search with such a filter
  says it is not found yet once at most on its first page, then shows what there is. On its first page
  ThePornDB's part ends 2 s before the answer, not 5 s, StashDB writing only what the page needs. As built (#208, second round): a search filtered by one Tag every Scene must have, or by a least length, is an ask of its own
  for each source (`Ask.within`): of what StashDB's search finds, only the Scenes that pass are asked for whole; ThePornDB is asked for the Tag (`tags[<n>]=<name>` beside `q`), or, when less than half of its newest are long
  enough, for the longest first (`orderBy=duration_desc`; its `duration` is one length to the second), read as far as they are long enough. `trending` alone, a list's name, is never looked up as a word. Both keys: a result StashDB holds
  shows as StashDB's Scene in its place, written into the Catalogue when it lacks it and What to
  import keeps it (`keepStashDbInPlace`, `keep.ts`, only for a Viewer's keep). One request
  fetches a list at a time (the live test of 2026-12-19: StashFlow sends a Studio's strip of 24 and
  grid of 30 at once, and the grid fell back to held Scenes, ending the list at 20): it claims the
  ask (`fetching`, read back) and writes each page as it is kept; another request for the same
  list asks it to reach its page too (`fetching.wantTo`) and waits for those pages, taking no turn
  (`waitForFetch`, re-reading the ask every 200 ms within its own time), then answers from the
  Catalogue, or fetches the rest itself if the first ended short. A request for another list goes
  on at once. The ask's record is changed from a fresh read (`changeAsk`).
  The same words or page again ask nothing (fetched pages stand a day; pages tried and not got are tried again `TRY_AGAIN_MS`,
  10 s, later). A Viewer's request stores the site and Performer numbers of the Scenes it fetched
  (`rememberThePornDBNumbers`, the `theporndb/n/` buckets, 200 numbers a key at most, the oldest
  dropped), so a Studio or Performer one of them names needs no number look-up; the sync, walks and
  the feed store none.
  Paced, cooling down, slow, failing, or StashDB not answering: what is held answers and the ask is
  left for Background work. A search's JAV titles and movies, a Studio's or Performer's newest
  250 and FindStudio / FindPerformer stay Background work's too.
  As built (the Owner's decision of 2026-12-19, "Cheaper"): with both keys, a FindScenes of one
  StashDB Studio or Performer alone also asks its ThePornDB twin's list in the request, the same ask
  (`theporndb/ask/studio|performer/<twin uuid>`), deadline, single waiter and frontier,
  only where ThePornDB clearly has more (`theporndb/stashdb-lists.ts`). The twin: a StashDB Studio's
  only from `studio-pairs.ts`, kept the other way (`theporndb/pair/stashdb-studio/<hh>`, 256 keys,
  written by `stashDbStudiosOf` for a StashDB Studio whose name and address agree, and by a
  Favourite StashDB Studio's twin look-up; never on the name alone); a Performer's from
  `idsOfStashDbPerformer`. The first twin noted is used. The verdict (`twinVerdict`): ThePornDB's
  total (a page of 1, `site_id` with `Site/Parent/Network`, or `performer_id`; the number looked up
  first when not known) against StashDB's own count (a page of 1 of `queryScenes`, `parentStudio`
  for a Studio, so its child Studios too, as ThePornDB's scope), not the Catalogue's held count,
  which What to import may cut to a window. Clearly more: at least 20 Scenes and at least 10% above
  StashDB's count (`MORE_AT_LEAST`, `MORE_SHARE`). A total at ThePornDB's 10,000 cap is not known and
  fetches nothing (StashDB is not asked; a by-year sum, ~40 requests, does not fit a request). Kept
  30 days a twin (`theporndb/more/<hh>`, 64 keys, entries past 30 days dropped on write); a verdict
  that could not be asked (slow, paced, out of time) keeps nothing and is asked by a later request.
  The count stays the Catalogue's (StashDB's held and the extras kept); a StashDB Studio's list's
  `studio` facet also names its twins' ThePornDB names (`studioTwins`, `stash/scenes.ts`), as a
  Performer's list already reads `performerTwins`, so the extras show in date order among StashDB's.
  As built (#8): a Favourite's walk is `theporndb/history.ts` (`wantHistory` / `unwantHistory`
  with a reason, `"favourite"` from `theporndb/favourites.ts`; the task "Whole histories from
  ThePornDB", level 3), one request a step, newest release date first (`orderBy=recently_released`),
  and past the 10,000 cap again from the oldest day reached (`date` with `date_operation` `<=`, or
  `<` when a pass stayed on one day). A walk no reason wants is forgotten; its Scenes stay. Only
  while ThePornDB is the install's one source (both keys: #14). Performer and Studio Favourites
  and ratings take `tpdb-` ids; Favourites' Packs look only at StashDB Favourites.
  As built (#39, the Owner's yes of 2026-12-19): Favourites' Packs search ThePornDB Favourites
  too, by the name their kept Scenes gave (else ThePornDB's `/sites/<uuid>` or
  `/performers/<uuid>`), their Scenes paged from ThePornDB, under the same settings; a ThePornDB
  Scene is written only when the Catalogue keeps its item; ThePornDB's pace puts a call off with
  the state as it was. New Scenes of ThePornDB Favourites are Prepared ahead: the keep's
  `newScenes` (the sync's wanted pages, the days of new ThePornDB Scenes, the feed; never a walk)
  queues a Scene ThePornDB added within 2 days, as the catalogue job queues StashDB's. A
  ThePornDB Performer's birthday is their `birth_date` (its year alone when `birthday_type` is
  set), so ages, the age fields and Youngest/Oldest age read it; a paired Performer is written
  with StashDB's; the Scene page's ages read the Scene's ThePornDB record at once (`getNow`, one
  request, each Performer remembered a week, `stash/births.ts`). No item field or `ITEM_SHAPE` change: only ThePornDB Scene items' age values
  change, none of which exists on a released install.
  As built (#10): `theporndb/widening.ts`. Studios to always import (`alwaysImportStudios`, a
  search picker over ThePornDB's `/sites?q=`, each value JSON `{id, name}`) are wanted for
  `"always"` from #8's walk, and unwanted when taken off (`theporndb/always` holds those wanted),
  the list read with the task's want. Removed in #88 (a Viewer's Favourite brings the same history
  and keeps it Touched), with its storage. The window (`newReleaseDays`, 0 = off, at most 365) is the
  N days up to yesterday (UTC): a day is walked once it is over, newest first, by `scenesOn`
  (every Scene of the day, 25 a page, about 155 requests a day a month old; 84 for a new one, measured
  2026-12-25 with JAV titles and movies on), kept through
  `keepThePornDBScenes`, so creator sites and What to import decide; a day leaving the window
  keeps what it kept, and a day already walked is not read again (`/changes` keeps held Scenes
  current; a Scene added to a past day later is not seen). The task "New Scenes from
  ThePornDB" (`theporndb-new-releases`; "New releases from ThePornDB" until #19, level 3), only while ThePornDB is the one source. The
  picker asks ThePornDB at once with the client's `getNow`, which takes the pool's next turn
  (the turns after it wait a gap more, at most four gaps ahead; a cooldown still holds).
  As built (#45; the issue asked for a one-off quick start of the last 7 days, today included, and
  the Owner decided on 2026-12-19 to make it the rolling window instead): `newReleaseDays` left
  empty is 7 on a ThePornDB-only install (no StashDB key, none of its Scenes held: `thePornDBAlone`)
  and 0 with StashDB; the schema declares no default, since Ether stores declared defaults with the
  settings and an empty field could not be told from 0; an Owner's 0 stops it, and a StashDB key
  added turns the empty field to 0, so the walk stops and what it kept stays. **Build the
  Catalogue** on a ThePornDB-only install (`newScenesAction`, `catalogue/sync-now.ts`; the Status
  page's button and the wizard's `setup-build`) is Run now on "New Scenes from ThePornDB", the first
  page within seconds. The task is level 1 while the window is not walked back to its oldest day
  (the first week, or days the Owner added), so Run now carries the press to the window's end and
  Background work puts it ahead of upkeep, as the first StashDB build, though upkeep that asks
  ThePornDB alternates with it (#116); a day added as it ends is
  level 3 (measured on a throwaway before: Run now dropped it after its 2-minute slice, and at
  level 3 it waited for the schedule, then behind New releases at level 2, for 16 minutes and more
  between days). Today is not read (the window
  walks a day once it is over, so the first week is the 7 days up to yesterday). No new task: the
  window's walk (`walkDayPage`, `resumeAt`, its total kept in `theporndb/window`). Set-up: the press
  notes `newScenesAsked` (step 2), the first Scene kept `newScenesKept` (step 3; either also by a
  Studio imported), the checklist's next step is no longer held back, and the Build button shows
  until one of them; the Status page's Catalogue panel has "Days of new ThePornDB Scenes", "3 of 7
  days, 1,234 Scenes kept". As built later (the Owner's decision, 2026-12-19): left empty it is 7
  with StashDB's key too (only what StashDB lacks kept, `gap-fill.ts`), since StashDB lags on its
  newest days, and a StashDB key added later no longer turns it to 0; with both keys the task is
  always level 3, StashDB's build being the first build there. The wizard: the body says what it imports, the action what comes after,
  the test the progress; StashDB's first build answers "The StashDB build starts within a few
  minutes" from both the action and the waiting test, which Ether shows once (`SetupWizard.tsx`
  hides a test detail equal to the action's). **Creator sites in the request:** no way found.
  ThePornDB's `site_operation` only includes (Network, Parent, Site and their joins, OpenAPI
  v3.25.19 as measured 2026-12-18), with no negation or exclude parameter, and the OpenAPI pages
  saved from here are Cloudflare challenges; so creator sites are still left out after the fetch,
  and a day stays about 155 requests.
  As built later (the Owner's decision, 2026-12-19; ThePornDB listed 539 Scenes for 2026-12-18 a day
  after it ended, 274 not creator sites', and 3,610 for 2026-11-18 a month on, 440): **each day the
  window walks is walked again** at 7 and at 30 days old (`AGAIN_AT`), the first week's days too,
  with either set of keys, so "a day already walked is not read again" above no longer holds. A
  re-walk keeps only the Scenes not held yet (`keptThePornDBItem`; `keepThePornDBScenes` itself
  writes every Scene it is given) through the same keep, so the filters and gap-fill apply; it is
  level 3, never level 1, after every day of the window not walked, newest first, about 155
  requests each, about two a day. A day first walked at 30 days old or more has none; a re-walk
  more than 7 days late (the window off) is dropped; none runs while the window is 0. State: the
  window's `again` (each day's next age and re-walks done, about 40 days at most) and `rewalk` (the
  re-walk under way, apart from the first walk's place) in `theporndb/window`; no new key. The
  Status row adds ", 2 days walked again" (days of the last 30 walked again).
- **Creator sites** are told apart structurally: a site whose parent or network is a clip platform,
  that is a network whose sites are named `<Network>: <creator>`. No list of platforms.
  As built (#9): `isCreatorSite` (`theporndb/keep.ts`) reads the site's parent and network (a
  ThePornDB Studio carries `network` beside `parent` when they differ): a site named after either
  with a colon is a creator site; a parent or network with two such sites seen (one may be a
  studio's own series) is a platform, learnt from every Scene kept or Matched
  (`theporndb/platforms`), and a site under a learnt platform, or the platform itself, is a creator
  site too. A plainly named page under a platform fewer than two colon-named sites have been seen
  under yet is not known as one. The setting `creatorSites` (What to import,
  off) keeps them, in every keep.
- **JAV and movies** come from `/jav` and `/movies` into the same `scene` kind, with a field saying
  which; a JAV label is the Studio and its product code the code. Two settings, off by default.
  As built (#12): settings `jav` and `movies` (What to import, in the guided set-up's import step;
  `theporndb/jav-movies.ts`). Off, `keepThePornDBScenes` keeps no JAV title or movie, whatever
  fetched it (a Local file's Scene aside, as for creator sites), and `/jav` and `/movies` are not
  asked. On, each is a list of its own after `/scenes` in every fetch: a search (one request a
  list), a Studio or Performer opened (its newest 250 a list), a history walk (each list a pass;
  a walk finished before a list was switched on walks that list then), each day of new releases
  (#10's window: a day's lists in turn; a day walked before a list was switched on is not walked
  again) and the sync's read of each wanted history's newest page. The adapter maps ThePornDB's `type` to `StashScene.sceneType`
  ("JAV", "Movie"), written as the item field `sceneType` (an indexed `enum`, "Scene type"; a Scene
  has no value, so no rewrite came with it). Product codes are read in one place
  (`matching/product-code.ts`, shared with rule (f)'s code shortcut and Play's search): a label's
  2–6 letters, a dash, 3–6 digits; two codes are the same when equal with the leading zeros
  dropped (`SAVR-242`, `SAVR-0242`, `SAVR-00242`). A JAV title's code is written so
  (`external_id` `savr-01242` → `SAVR-1242`); its title's `SAVR-01242` stays a second form for
  rule (f). The feed queues a release starting with a product code (after a bracketed tag or
  not, the number followed by a space or the end; a 19xx/20xx number in a dated name is a
  Studio's year, not a code) while JAV is on, and searches `/jav` by the code as written, then
  padded to five digits; a row is taken only when its code is the release's (`sameProductCode`),
  never on rule (f)'s Performer, title or Studio steps. A movie's `external_id` (a shop's number)
  is no code. A movie dated far ahead (ThePornDB dates some 3024-01-03) is upcoming, left out
  unless `showUpcoming`.
  Measured on 2026-12-19: `/jav` and `/movies` take `site_id` with
  `site_operation=Site/Parent/Network`, `orderBy` `recently_released` and `former_created`, and
  `date` with `date_operation`, capped at 10,000 as `/scenes`. `/jav`'s `q` is fuzzy
  (`SAVR-1242` answered 29 rows, mostly the label's other titles; the fake answers a code so). A
  JAV title is not under `/scenes`: `/scenes/<its uuid>` is a 404, `/jav/<uuid>` a 200; its
  changes are in `/changes/jav` (`/changes/movies` exists too). So a read by id
  (`CatalogueSource.scene`, Local files' restore and moves) asks the list the kept item's Scene
  type names (`keptListOf`, the install's sources), and the hourly sync reads `/changes/jav` and
  `/changes/movies` after `/changes/scenes` while each is switched on, fetching from that list
  (`thePornDBSceneIn`).
  As built (#204): codes are read in more shapes, by structure (`matching/product-code.ts` lists
  them): letters after the number (`AI`, a piece's letter), a two-digit part, digits before or
  after a label's letters, a grouped label, labels of seven and eight letters (not at a title's
  start), and the five-digit numbers ThePornDB splits with a dash (`SAVR-012-02` is SAVR-1202). A
  part and its whole never Match each other (in a Pack, a file numbered as a part is the whole
  title's too), and a release's number may have any leading zeros.
  Left unread, as a shop's own number looks the same: one- and two-digit numbers, a digit inside
  the label, a padded number after a digit-led label, one-letter labels. A kept JAV title's code is
  read again when ThePornDB's entry is next fetched; until then a title without one is read from its title.
  As built (#122, #132): `/movies` holds some JAV titles a second time, typed "Movie" (2026-12-23:
  titled `Ssis-196 - …`, `external_id` `ssis-196`; 23 of 23 had a `/jav` twin of the same code). A
  movie whose title starts with the product code its `external_id` is, is such a copy and never
  kept. With ThePornDB alone a Viewer's search reads `/jav` and `/movies` in its own request, after `/scenes`.
  As built (#134): a movie's Releases are Matched by `matching/movie.ts`, not rule (f): title and volume
  whole, then its Studio or year, every other word accounted for. Its searches are the title, and the
  title with the Studio; no Pack is searched for it. The recent-release feed does not look movies up.
- **Sync** reads `/changes/{scenes,performers}?from=` (ids, 100 a page), refetching only items the
  Catalogue holds or wants.
  As built (#11): `theporndb/sync.ts`, the Background work task "ThePornDB sync" (`theporndb-sync`,
  level 1, hourly), one request a step. A Scene is held when Ether has its `tpdb-` item (a keyset
  read of the plugin's items from just before the id); a Performer when a kept Scene named them
  (the names by id). A held Scene is fetched again and kept through `keepThePornDBScenes`; a held
  Performer is fetched, and only when their name changed are the held Scenes on their list kept
  again. From the start of the last finished run less 10 minutes; the first run looks back a day.
  It runs only with a token, ThePornDB's card on (`integration.theporndb.enabled`) and a
  ThePornDB Scene held (`theporndb/held`, set by the keep, so neither the want nor the Status page
  asks Ether); it writes ThePornDB's card status (`{lastSync, health}`). Wanted: `/changes` does
  not name a Scene's Studio, so each run ends by reading the newest page (25) of every wanted
  history (`history.ts`, a Favourite's) and keeping it, a request each,
  while ThePornDB is the one source.
- **The feed** (`src/playback/feed.ts`) matches a release name on ThePornDB as well as StashDB
  (step 3 is now per source) and keeps each ThePornDB Scene it Matches (as built, 2026-12-19: it
  counts nothing toward a Studio; see "Import").
  Porn Tube's `tpdb_catalog` entries may carry ThePornDB ids directly; use them when they do.
  TPB's StashDB-id list counts only with a StashDB key. Hint providers count only while on.
  As built (#9): only while ThePornDB is the install's one source (with both keys the feed asks
  StashDB alone, as before; #14). A Porn Tube entry's id
  (`porndb:<digits>`) is read as `/scenes/<number>` (`sceneByNumber`, measured 2026-12-19: it and
  `/scenes/<uuid>` both answer); that Scene and the day's Scenes of its Performers are tried
  together under rule (f), so a sister Scene the release names wins; when none fits, the name is
  looked up as any other. A ThePornDB Scene Matched is kept (`keepThePornDBScenes`) before its
  Release is stored: What to import decides first. A paced request puts the release back
  at the head of the queue.
- **Both keys.**
  - StashDB Scenes are imported as today.
  - A ThePornDB Scene is kept only when no StashDB Scene Matches it (Studio, date, Performers).
  - Studios pair on name plus site address; on the name alone at another address, for surely the same Scenes only (#154).
  - Performers pair on name or alias plus one of: the same birthday, a shared link, or a Scene both
    sources hold.
  - Tags pair on name or alias, case and punctuation aside.
    As built (#15): `theporndb/tags.ts`. `sameTagAcrossSources` (the name or a StashDB alias, by
    `matching/fold-name.ts`'s `plain`: case, accents, spaces and punctuation aside). The keep renames a
    ThePornDB Scene's paired Tags to StashDB's (`withStashDbTags`, before the excluded Tags are
    read), so its item's `tags` hold StashDB's names and the Tag id map gives their StashDB ids;
    two Tags pairing with one StashDB Tag are one. StashDB's `findTagOrAlias` is not
    punctuation-blind, so its whole Tag list (100 a request) is read once a week and kept by plain
    name, then plain alias (`theporndb/pair/tags`, 16 bucket keys). With no list read yet and
    StashDB not answering, the keep throws as `stashDbHolds` does; with an older list, that one
    serves. Match rate: not yet measured (needs the real APIs).
  - Unpaired ones stay as ThePornDB's own.
  As built (#14): `theporndb/gap-fill.ts`. The gates of #7, #8, #9 and #11 (`thePornDBOnlyKey`,
  removed) are now the ThePornDB token alone; every keep (`keepThePornDBScenes`) leaves out the
  Scenes StashDB holds (`stashDbHolds`), so the walks, the sync, on demand and the feed fill gaps
  alike. Studios pair by `sameStudioAcrossSources` (name or StashDB alias, case and punctuation
  aside, and the site address's host, `www.` aside), asked once a ThePornDB Studio and
  remembered a week; as built (the final review): `theporndb/studio-pairs.ts`, asked with the
  StashDB client's `studiosLike`, one request of StashDB's `queryStudios` asks: the name as a `LIKE`
  pattern its words apart (`name:` and `names:`, which reads aliases and the parent's name too;
  stash-box puts the text into `%…%` unescaped, so `Team Skeet` asked as `team%skeet` finds
  `TeamSkeet`), its letters apart (`name:`, names of 5 letters or more), and the root addresses of
  the site and of the name as one word (`url:`, exact). A name ask with more than its page of 50
  (sorted by name) is read a page further while none found is the Studio, 3 pages at most, so a
  name sorting late ("X-Art", whose `x%art` finds "Sex Art …") is not cut off and remembered as
  none for a week. StashDB's whole Studio list (as the Tags
  are kept) was not read: its size could not be measured without a StashDB key (the reviewer's
  estimate is 10–20k Studios, some megabytes kept), so the searches stand in for it. Kept in 256
  keys (`theporndb/pair/studio/<hh>`); the ThePornDB Studio ref
  carries its site address (`url`). A ThePornDB Studio with no address pairs on the name or alias
  alone (the Owner's decision, 2026-12-19), with every StashDB Studio of that name (a Scene any of
  them holds is left out), but only to leave Scenes out: a Favourite StashDB Studio's twin to walk
  needs the name and the address (`thePornDBStudioOf`). As built (#198): a StashDB name with its web
  ending (`X.net`) is ThePornDB's `X` when the source searched has none named `X` itself; with no address at
  ThePornDB it pairs `nameOnly`, as a name at another address does. As built (#154, the Owner's
  decision, 2026-12-24): when no StashDB Studio agrees on both, those of the name at another address
  pair `nameOnly`, and StashDB then holds only a Scene that Matches with the same title and
  Performers named on both sides (`surelySame`, `gap-fill.ts`); the Merge's rule is unchanged. A StashDB
  Scene Matches (`stashDbSceneMatches`) when it is the paired Studio's, on the same release date,
  with a Performer in common by name, alias or credited name; with no Performers on either, the
  same title. As built (#176): the paired Studios' Scenes of the days asked about are read with the
  StashDB client's `studioScenesOn`, 25 Studios' days a request (ten once such a request failed), six requests at once. StashDB
  failing: the keep throws and keeps nothing; in a Viewer's request it keeps what StashDB answered
  for (#156). As built (#176): a search's ThePornDB part ends 6.5 s after Ether took the request, so
  the search answers within 8 s, and one answer's checks, its search's and those of every Studio and
  Performer its filter names together, send StashDB at most 36 requests (`CHECKS_AN_ANSWER`). The Scenes not checked by then are held back, listed nowhere; the ask keeps
  which of the page are settled (`AskRecord.underWay`), and the next ask (10 s later or more) or
  Background work, with no limit, checks the others. A Scene checked whose Performers StashDB was not
  asked about, in time or at all, is kept, listed and counted, and its page goes on; Background work
  keeps it again to pair them (`AskRecord.unpaired`), three tries at most, after which they stay
  ThePornDB's until the Scene is looked up again. An ask StashDB's failure stops goes behind the others.
  On demand, the walks, the new-release window and the sync (`stashDbRefused`) come back in 5
  minutes when StashDB was unreachable (no answer, a 5xx, a 429), and fail with the reason when
  the failure lasts (the key rejected, naming where to check it; a page too large; an answer it
  cannot read); the feed puts the release back for 5 minutes when StashDB was unreachable. The feed asks StashDB first, then
  ThePornDB for a release StashDB has no Scene for (`notOnStashDB` on the queued release).
  Favouriting a StashDB Studio wants a walk keyed by its id whose one step finds its twin on
  ThePornDB (`thePornDBStudioOf`, `/sites?q=`) and wants that walk for `stashdb:<id>`; a
  ThePornDB Studio's Favourite walks it, keeping its gaps. #10's widening (Studios to always
  import, the window of new releases) and #12's JAV titles and movies run with both keys too,
  through the same keep (StashDB holds JAV as well); the feed looks a Release named by a product
  code up among ThePornDB's JAV titles after StashDB has no Scene for it. Known
  limits: the same date only (a day off between sources is two Scenes); two Scenes of one Studio,
  day and Performer where StashDB holds one (ThePornDB's "Part 2" with Ada, StashDB's only "Part 1"
  with Ada) leave out both on ThePornDB.
  As built (#16): `theporndb/performer-pairs.ts`, the pairings in `performer-pair-store.ts`.
  **A StashDB link decides alone** (decided 2026-12-19): a ThePornDB Performer whose `links` hold
  `https://stashdb.org/performers/<uuid>` is that Performer, asked by id (`performersById`;
  `findPerformer` is a plain read, so a merged one comes back deleted naming `merged_into_id`,
  which is followed), with no name check and no search, unless StashDB has none or deleted them.
  Otherwise `samePerformerAcrossSources`: a name or alias in common (`personName`: case and
  accents aside, `Ł`/`ø`/`æ`-style letters folded, an apostrophe or dot inside a word dropped,
  other punctuation a word break, word breaks kept, so `Ann Abel` is not `Anna Bel` and `O'Neil`
  is `ONeil`) plus the same whole birthday (`YYYY-MM-DD`; a StashDB year or month alone is none),
  a web address both list (host without `www.`, path and query, any case; a bare site is none),
  or a Scene both hold (`StashDbHolds.matched`, the Performers that Scene names). Two whole
  birthdays that differ refuse it whatever else agrees, as does a fact that fits two StashDB
  Performers of the name. Asked as ThePornDB Scenes are kept: a Scene StashDB holds pairs with no
  request; a ThePornDB Performer with a birthday or a web address is looked up once, by the link's
  id or by StashDB's search (`performersByName`: `searchPerformer(term, limit: 25)`, its index
  covering names and aliases; the name is then read on our side), again a week later when nothing
  paired; one with neither pairs only through a Scene both hold. Not `queryPerformers`: its `name`
  is a substring match that does not strip quotes and its `alias` is ignored (stash-box
  `internal/service/performer/query.go`, main 4de5e1c and v0.10.3). ThePornDB's facts come from the
  Scene's shared Performer (`performers[].parent.extras`, measured 2026-12-19 on `/scenes?q=` and
  `/scenes/<uuid>`: `birthday`, `birthday_type`, and `links`, a map from a site's label to one
  address; a list is read too). A birthday counts only while `birthday_type` is null: it was null
  in every sample and no other value was found, so any value is taken as not exact. As built (#211): a
  Performer with no `parent` is the site's own entry, and has its gender (`extra.gender`,
  `performerGender`) and no birthday or link, so it is paired only by a Scene both sources hold; a `parent`'s gender wins, also
  when empty. `extra.birthday` is not read: nothing says whether it is exact. Scenes and
  Studios carry no StashDB link (a Scene's `links` empty, a site's null).
  **Storage:** a pairing is kept for good, in 256 keys each by FNV-1a of the id
  (`theporndb/pair/performer/<hh>`, and `theporndb/pair/stashdb-performer/<hh>` with each StashDB
  Performer's other ids and the merges seen), not a key a Performer: Ether refuses every write of
  a plugin past 10,000 keys (`KVQuotaKeys`, internal/plugins/store.go). Two writes at once to a
  key can lose one; a lost pairing is decided again by the next keep naming the Performer, and a
  keep using a pairing writes its StashDB side again when missing (`ensureTwin`).
  ThePornDB Scenes kept after a pairing name the StashDB Performer (credited as ThePornDB names
  them when the names differ); a Scene list by any id of the Performer (Stash's `performers`
  any-of or none-of, and `performer_favorite`) asks every id of them, which covers Scenes kept
  earlier (all-of asks the ids given); FindPerformer of the ThePornDB id answers the StashDB
  Performer while a StashDB key is saved.
  **Favourites and ratings** of a paired ThePornDB id read as the StashDB Performer's wherever
  they are read (StashDB's own rating wins); nothing is written on a read. The fold is kept by the
  Viewer's next star or rating, which reads the pairings strictly: one that cannot be read fails
  the star or unstar. No job writes a Viewer's key. A star or unstar wants or stops the ThePornDB
  walk of every id of the Performer while any Viewer favours any of them; each sync run wants the
  walks of a Favourite StashDB Performer's ThePornDB twins (a pairing made after the star) and
  stops a Performer's walk whose Favourite is gone. **StashDB merges:** once a week the sync asks
  StashDB for every paired StashDB Performer (50 a request, walking the 256 keys with a cursor) and
  re-points the pairings of one merged away to the survivor, keeping the old id among the
  survivor's and as merged into it, so Scenes kept earlier and a Favourite of the old id still
  reach them. Known limit: a StashDB Favourite with no pairing yet is not looked for on ThePornDB;
  a StashDB Performer deleted without a merge keeps their pairings.
- **Merge across sources.** When a StashDB key is added and a StashDB Scene Matches a ThePornDB
  Scene, the ThePornDB Scene is Merged into it through the existing Merge handling (`src/stashdb/sync.ts`
  and its stores): Favourites, Watch history, stored Releases and Local file links move.
  As built (#17): `theporndb/merge.ts`, modelled on the Local Scene fold (`local/fold.ts`), not on
  `stashdb/sync.ts` (whose Merges are Performers', by id). "Favourites" here are Ether's favourites
  of the Scene; the plugin's Performer, Studio and Tag Favourites follow #16 and #15. A Merge cannot
  be undone, so only a strict twin is Merged (`strictTwin`): exactly one StashDB Scene Matches
  (`stashDbHolds`, now answering every match, `matches`), the titles agree case and punctuation
  aside (words and numbers count: "Part 2" is not "Part 1"), and no other held ThePornDB Scene was
  proposed for the same StashDB Scene (`theporndb/merge/twins/<n>`); anything less stays a ThePornDB
  Scene. The task "ThePornDB Scenes into StashDB" (`theporndb-merge`, level 2) runs once after a
  StashDB key is saved (again after a key is removed and saved): it proposes the twin of
  every held ThePornDB Scene, Merges each StashDB Scene proposed once,
  then clears `theporndb/held` when no ThePornDB Scene is left shown. Afterwards ThePornDB's hourly
  sync notes a held Scene it fetches that has a strict twin (`theporndb/merge/candidate/<id>`, its
  only write), and the task, wanted while one is noted, Merges it: only the task writes the twins,
  the log and the redirects, and the two take turns (`theporndb/turn/<sync|merge>`, `turns.ts`), as
  Run now can step one beside Background work. A strict twin needs Performers on both sides: an
  equal title alone (two "Compilation" Scenes with none) is not enough. Merging moves the Local files (Missing
  ones too), joins the Releases, writes the StashDB Scene's item, logs the Merge and notes the
  redirect (`theporndb/merge/into/<2 hex>`, `merged.ts`), and only then hides the ThePornDB item
  (`hiddenFromLists`): it is never deleted, so Ether's state of it stays. Every read and write of a
  Merged id (StashFlow's requests, the stream route, Play) acts on the StashDB twin; a keep never
  writes a Merged Scene again, with or without a StashDB key, and a pHash match on one is its
  twin's (read from StashDB; nothing without a StashDB key). Each Viewer's Watch history and rating
  (`mergeWatched`, `withEther`; the StashDB Scene's record re-read just before it is written, the
  ThePornDB Scene's left as it was), version pick, Ether favourite (`kinds.favorite`; the ThePornDB
  Scene unfavourited only once the StashDB Scene is a favourite) and playlist entries move on their
  next StashFlow request, 100 Merges a request, under a short per-Viewer claim
  (`theporndb/merge/moving/<viewer>`), each Merge once (`mergedFrom` on the StashDB Scene's record).
  A playlist is only added to: Ether's `playlistUpdate` removes by position alone (no remove by
  item id, v0.4.1), and a position read before the change can name another entry by then, so the
  StashDB Scene is added at the end (when not there) and the ThePornDB entry stays, playing the
  StashDB Scene. A playlist Ether could not list or change is tried again on the Viewer's next
  request (their position does not move). StashFlow's ids are redirected wherever they are
  (`id`, `input.id`, `ids`, `scene_ids`, a filter's `id`). Known limit: Ether-native state written
  on the hidden item after a Viewer's move (a favourite, play or playlist entry from Ether's own
  apps) stays there; StashFlow's writes and Play are redirected, Ether's own are not. After 30 days
  a log key goes, the plugin's records of Viewers who did not come back merged alone (the expiry
  writes only its own key, `theporndb/merge/first`); their Ether state stays on the hidden item.
  Merges are a log in 200-Merge keys with a position per Viewer, as tens of thousands may come at
  once. Not Merged: a held Scene when no ThePornDB token is saved (it is fetched again to be
  Matched); an Ignored file of a ThePornDB Scene stays its own.
  As built (#168): the run reads the held Scenes back from their items, 25 a step, and fetches (one
  paced request each) only those the strict rule could pass: StashDB has a Scene naming Performers of
  the paired Studio on the item's day; the item has no Studio or date; its Studio is not paired within
  the week (one of its Scenes is fetched, which pairs it, and the others are then read again); or the
  sync found another Studio or day on ThePornDB than the item has and did not keep it again
  (`theporndb/merge/outdated`). A run the Owner starts with Run now also takes a Studio found before it
  to have no StashDB one as not paired (#198): one ThePornDB request more a Studio. The strict rule decides on the fetched Scene, unchanged. The item's
  title and Performers leave nothing out, as either may be old or short of names. An item's Studio or
  day may be old too, so before anything is Merged the run looks again (`lookStep`): it asks about every
  Scene noted since or that ThePornDB failed on before (#167), and about every held Scene with the title of a twin found, whatever its item's
  Studio or day, so it still counts as a second proposer. A Scene ThePornDB changed that no sync noted, and
  that is its twin's only proposer, is left as it is: shown twice, not Merged.
  As built (the Owner's decision, 2026-12-19): **the daily check.** With both keys StashDB lags on
  the newest days (measured: one day's ThePornDB Scenes kept 263 where StashDB held 38), so once a
  day, after the run, the same task reads the held ThePornDB Scenes released within the last 30
  days back from the Catalogue (`kinds.items` and each item's hints: no ThePornDB request, no key a
  Scene) and asks StashDB about them (`stashDbHolds`, the paired Studio's days only; a Studio's
  pairing only while under a week old, as for a keep, never renewed there since an item has no
  Studio address to pair it by: its Scenes wait for a keep to pair it again); each with a strict
  twin is noted (`theporndb/merge/candidate/<id>`) and Merged as the sync's notes are, with the same
  safeguards: every note is proposed before any is Merged, so two notes for one twin give neither.
  A note (its twin, day and time) is a hint, never a decision: it is Merged only after a daily check
  that started after it was written (or the run, for one from before it), which proposes every held
  Scene in the 30 days and every one on a noted day, however old, for each StashDB Scene a strict twin
  could be; and only when StashDB, asked again just before, still says it is surely that twin. Notes
  go whenever the run starts afresh. So a Scene ThePornDB's sync notes waits for the next daily
  check, a day at most. An item keeps only Performers' names of two words or more, so any other StashDB Scene
  of the paired Studio that day naming Performers counts as a Match too (it might be one through a
  name the item lacks): two for one, neither. 30 days because StashDB's lag is on the newest days
  and each day checked costs StashDB a read of its paired Studios' Scenes every day; an older Scene
  StashDB adds is still noted when ThePornDB's sync fetches it again. A StashDB Scene StashDB's sync
  brings in does not start a check sooner: that needs a StashDB Studio's ThePornDB pairings, kept
  only the other way, and would read StashDB every hour; a Scene shows twice for a day at most.
  As built (#189): the StashDB Scene is written before any file or Release moves to it. One Ether does not
  take, or StashDB fails on alone, is noted with its tries and the run goes on: tried after each daily
  check, three times in all, then left out, logged, and tried once every 30 days. While Ether writes
  nothing, or StashDB answers nothing, the run waits. A Merged Scene Ether does not hide is tried again
  as often, and both show until then. A held Scene whose Studio's day StashDB fails on is left out as one
  ThePornDB fails on is (#167), and asked about by the next daily check. New Scenes of such a day (new
  releases, histories, the sync) are imported after three tries without StashDB's answer, and Merged once
  a daily check has it; while StashDB answers nothing, they wait.
- **A key removed** stops that source's sync; its items stay and the Status page names the source
  as not synced. Nothing is deleted. As built (#11), for ThePornDB: the Status page's Catalogue panel (drawn
  whenever ThePornDB Scenes are held) has a ThePornDB row: when it last synced, or "Not synced"
  and why (no token, or the card turned off). StashDB's removed key is the "Next sync" row's
  "Waits for a StashDB API key", as before.
- **Settings** (`settings.schema.json`): secret `theporndbApiKey` beside `stashdbApiKey`. One "What
  to import" group for both sources, adding: creator sites, JAV, movies, Studios to always import,
  days of new releases (0 = off; empty, 7, as built in #45 and after). Exclude Tags and Studios search both sources, each option naming
  its source. The Set up checklist (`src/status/setup.ts`) accepts either key.
  As built (#18): step 1 is "Connect a Catalogue source" (the wizard step keeps its key `stashdb`,
  since Ether stores a step's result by key; its test is `/ether/v1/setup/catalogue`, asking each
  saved key's source and naming a refused one in `fields`). It is done when a key is saved and no
  saved one was rejected at its source's last answer (`SetupRecord.thePornDB` beside `key`; every
  ThePornDB request notes it, through `thePornDBFor`). With a StashDB key the steps mean what they
  did; with a ThePornDB token alone, steps 2 and 3 are done at the first Studio imported
  (`studioImported`, written by `wantHistory` for a Studio: a Favourite), and the
  checklist's next step skips them while a later step is open; the wizard's build action and test
  pass at once, saying how Studios come in. Needs attention, health and Test name the rejected
  source (`theporndb-key-rejected`). The Working line's last sync is ThePornDB's when StashDB has none.
  As built (#14): `catalogue/scope-options.ts` asks StashDB and ThePornDB (`/tags`,
  `/sites`, `q=`); a choice's value stays the name, so a name both hold is one choice whose hint
  says "StashDB and ThePornDB" (then StashDB's detail); while ThePornDB is paced, the ThePornDB
  names kept so far are offered (`keptThePornDBNamesHolding`).
  As built since #126 (Ether v0.4.2): ThePornDB's settings show only once its token is saved.
  As built (#19, the final review): Ether cannot hide a field by whether a secret is saved (the
  drawer's values leave out integration-owned fields, `publicPluginSettings`), so the five ThePornDB
  settings sit together at the foot of What to import, each ending "Only with a ThePornDB API
  token."; the group's description says what a change does to each source (StashDB's Scenes are
  all checked again; a ThePornDB Scene is checked when kept, so one kept before stays). The
  wizard's import step lists the tab's fields in the same order. `newReleaseDays`' label is "Days
  of new ThePornDB Scenes" (a Release is a file). Settings that act on StashDB alone say so
  (`prepareAhead`, as built: `prewarmPerDay` until #140, `packFavourites`, `tpbHints`), and TPB 4K Porn is asked about StashDB Scenes
  only (`fromHint`). Test's left-out names, with a ThePornDB token too, ask ThePornDB (`getNow`,
  at most 4) for a name StashDB lacks and name only one neither knows. The Status page leaves out
  StashDB's sync rows on an install that never had a StashDB key or build, and names them
  StashDB's beside ThePornDB's row.
  As built (#40): a failed ThePornDB sync is a Needs attention and health reason
  (`theporndb-sync-failed`, "ThePornDB sync failed", with when it stopped, `failedAt`) while the
  token is saved and not rejected and ThePornDB's card is on (`thePornDBSyncFailure`: while the
  sync would run); a removed token or the card off gives none. The task "Catalogue sync" is named
  "StashDB sync" (id `catalogue` kept). Test on a ThePornDB-only install asks ThePornDB about the
  left-out names (at most 4) and names those it lacks.
- **Manifest:** network hosts `api.theporndb.net`, `cdn.theporndb.net`, `thumb.theporndb.net`
  (image hosts of the sites themselves go through the image proxy as StashDB's do, or are dropped
  if the proxy cannot reach them); secret `theporndbApiKey`.
- **StashFlow.** `stash_ids` give each Scene's own endpoint (`https://theporndb.net/graphql` for
  ThePornDB); `stash_id_endpoint` filters accept either.
- **Local files.** With a ThePornDB key, an unknown file's pHash is looked up on ThePornDB
  (`/scenes/hash/<phash>?type=PHASH`) before it becomes a Local Scene.
  As built (#13): `lookUpFingerprintInTurn` (`local/fingerprint.ts`) asks StashDB first (oshash
  and pHash), then ThePornDB by the pHash alone when StashDB has nothing within the file's length
  (a tie on StashDB stays a tie). A ThePornDB-only install scans and identifies (the claim's step 5
  needs any Catalogue source; a new Local Scene's Guessed details are then its date alone, no
  name Match). Local files' lifecycle (restore, moves, copies, leaving, Ignored, Missing) fetches a
  Scene from its own source through `CatalogueSources`. ThePornDB's pace pauses the scan
  (`continueInMs`); a cooldown or failure leaves the file for the next scan. The weekly relook asks
  ThePornDB, one file a request, for the Local Scenes StashDB has nothing for.
  As built (#166): a Catalogue Scene's item is built by `catalogue/write-scenes.ts`, a ThePornDB
  Scene's from ThePornDB's answer by its keep alone. A Release found, a Pack's Match or check, a Local
  file gone and a Recheck write the item Ether holds again (`rewriteHeld`, read just before the write),
  so StashDB's Performers and Tags stay and a Merged Scene stays hidden. A Scene Ether does not write
  in time is left out of its page and kept again on its own over the next hours (the task "Scenes to
  save again"); a page is held only while Ether writes no Scene at all.
  As built (the final review): a ThePornDB hit goes through the keep (`writeSceneWithFile`,
  `local/scene-with-file.ts`: Tags as StashDB's, `theporndb/held` set so the sync keeps it
  current); with both keys a hit StashDB holds by a strict twin (`strictTwin`, the Merge's test:
  one StashDB Scene of the paired Studio and day, the same title, a Performer in common) becomes
  that StashDB Scene's Local file (`lookUpOnThePornDB`); one with no strict twin stays ThePornDB's,
  if the keep would write it (`keepsWithLocalFile`: not deleted, Merged or left out; a Merged one
  is its twin's), else the file stays a Local Scene. `writeSceneWithFile` never writes a ThePornDB
  Scene past the keep: a refusal or failure there throws, and the step is tried again.
- **StashDB's key removed** from a both-keys install (the final review; `theporndb/key-removed.ts`):
  the Catalogue job's state shows StashDB's Scenes imported (`catalogue/state-key.ts`) and no key
  is saved. ThePornDB keeps nothing new but on-demand asks, and of those only the Scenes of a
  Studio remembered as paired with no StashDB Studio (`mayBeStashDbs`). Checking each against the
  StashDB items already in the Catalogue (Studio, day, a Performer) was the review's first choice,
  but needs `kinds.browse`, which Ether refuses outside a Viewer's request, and the asks are
  fetched in Background work; `kinds.items` reads by id only. So the cheap, safe rule: a Studio
  paired with StashDB's, or never paired, brings nothing. Walks, the window, the feed's
  ThePornDB look-ups and the sync's wanted reads wait; Needs attention gives
  `stashdb-key-removed`. Local files' pHash hits take the same rule. A task seeing the key gone
  notes it (`theporndb/merge/key-gone`); the Merge task starts its run afresh once the key is back.
- **Merges and What to import** (the final review): a StashDB twin `keepScene` leaves out is never
  Merged into; the ThePornDB Scene stays.
- **The sync's gate** (the final review): it runs while the token is saved and its card on,
  whenever something needs it (`syncNeeded`: held Scenes, wanted histories, Favourites' walks to
  want or stop, pairings due their weekly check); with nothing held it skips `/changes`. Its reads
  of wanted histories are capped at 40 a run (`WANTED_READS`) and rotate (`wantedAfter`). Its
  upkeep wants Favourite Studios' walks too (`upkeepFavouriteWalks`), so a Favourite made before
  the token (no walk is wanted without one) is walked once it is saved.
- **On-demand failures** (the final review): a `bad_response` (a 4xx but 429, a body not read)
  fails that ask alone (`failed`, logged); pace, cooldown and StashDB not answering put it off.
- **Status page.** The Catalogue panel shows each source: Studios imported (Favourite,
  always; automatic until 2026-12-19), Scenes, last sync, and the cooldown when one is running.
  As built (the final review): `theporndb/catalogue-counts.ts`. The sync counts at the end of each
  run into `theporndb/catalogue` (the Favourite and always walks; the held Scenes by `kinds.items`
  from `tpdb-`, Merged ones aside, 10 pages a run, again a day after a whole count); the page reads
  that key and `theporndb/pace`, only while the token is saved, so a StashDB-only page makes no
  more reads.
- **Glossary.** When built, CONTEXT.md's Scene and Local Scene say "a Catalogue source" where they
  say StashDB.

- **What ThePornDB fails on every time** (as built, #167; `theporndb/left-out.ts`). One Scene that
  answers a 500 held the Merge's run for good. A failure now counts as the item's own only when
  ThePornDB answers another request of its kind just after; three such tries, a minute apart, leave
  the item out (at most 100 a task, kept in storage, listed on Diagnostics) and the walk goes on.
  When the other request fails too, ThePornDB is down: the walk waits as before. Tried again: the
  sync's by its next run; the Merge's before the next daily check; a page of a history or of a day a
  day later. A history or a day that fails whole rests a day while the others go on. The Merge never
  reads a left-out Scene as one with no twin: while ThePornDB fails on it (for the sync too), nothing is
  Merged into a StashDB Scene of its title or its day, since ThePornDB may have changed the other. With one of
  them unknown only the other counts; with neither, nothing is Merged. After 30 days of failing it holds back nothing.
- **What to import widened** (as built, #167): each history walk, and the Recent days, remember What to
  import, creator sites and the lists they were walked with, and are walked again when that may keep a Scene they
  left out (`mayKeepMore`); for a type switched on alone, a day's one list. One walked before this
  was noted takes the choices of the day it is first read.
- **A `/changes` list cut at 10,000** (as built, #167): it answers ids only, in an order ThePornDB
  does not document, so what a cut list left out cannot be told. The next run reads it once more from
  the same time (`SyncState.behind`); cut again, the older changes are passed over: the position moves on, the
  Recent days are walked again with their held Scenes kept again, and Diagnostics says so. A page
  ThePornDB fails on is read again by each run for a day, then passed over the same way. A list that
  fails from its first page keeps its position: nothing was read, and asking costs a request a run.

## Testing Decisions

- External behaviour at the `handle` seam with `MemoryHost` and a ThePornDB fake in `src/testing/`
  (answering `/scenes`, `/sites`, `/performers`, `/tags`, `/changes`, hash lookups, 422 past 25 a
  page, empty past 10,000, 429 after a burst), as the StashDB fake does now.
- The source seam tested once against both adapters with the same cases.
- A ThePornDB-only install end to end: key saved, feed Releases Matched and their Scenes kept
  (never their Studio's history), a Favourite's history imported, a search kept, StashFlow's `FindScenes` and a Play.
- Both keys: no Scene twice; a ThePornDB Scene StashDB holds is never added; adding StashDB later
  Merges and moves a Favourite, Watch history and a Local file link.
- Pairing: Performers with the same name and no second fact stay apart; with a shared birthday they
  pair. Tags pair across case and punctuation.
- Pacing: no more than the paced rate over a simulated hour; a 429 starts a shared cooldown.
- Creator sites: a `<Network>: <creator>` site is left out, a studio in a network is kept, with no
  platform named in code.
- On a test Ether (never live first): a ThePornDB-only install with a real key, and a both-keys
  install against a copy of live's StashDB Catalogue.

## Out of Scope

- ThePornDB's GraphQL endpoint (not stash-box's schema).
- JAVStash, FansDB and other stash-box instances.
- Linking a movie to the Scenes inside it.
- Writing anything back to ThePornDB (hashes, edits).

## Further Notes

- ThePornDB's terms are unknown; the Owner chose to build without asking first. Keep the pace well
  under the measured burst.
- Prod's database is large already (32 GB of StashDB field rows); the size of the ThePornDB
  Catalogue on a both-keys install is watched on live before prod.
- The request pace is a starting value, tuned on live.
