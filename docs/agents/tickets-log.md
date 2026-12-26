# Tickets log

What each ticket built, the seams to reuse, decisions, and anything left for later
(`docs/agents/implementer.md`). The log of the work before v1.0.0 is in the private history.

## #45 ThePornDB: Build the Catalogue on a ThePornDB-only install (2026-12-19)

- **Built (rolling, the Owner's decision of 2026-12-19, not the issue's one-off):**
  `readNewReleaseDays` reads an empty `newReleaseDays` as 7 with ThePornDB alone (`thePornDBAlone`:
  no StashDB key, no StashDB Scenes held) and 0 otherwise; the schema's `default: 0` is gone (Ether
  stores declared defaults). `newScenesAction` (`catalogue/sync-now.ts`) is Build the Catalogue on a
  ThePornDB-only install: Run now on `theporndb-new-releases`, or "is 0" (`NO_NEW_DAYS`).
  `walkDayPage`/`resumeAt` (`widening.ts`) are one page of a day's walk; the window keeps `total`.
  `windowProgress` feeds the Status row `new-scenes`, set-up step 3 and the wizard test. Setup
  events `newScenesAsked`, `newScenesKept`; `canBuild` on a ThePornDB-only install until either;
  the ThePornDB-only steps are no longer held back for the later ones. `FIRST_BUILD_STARTS` is the
  first build's answer and its waiting wizard test, so Ether shows it once.
- **Tests:** `test/theporndb-new-scenes-build.test.ts`; ThePornDB test installs set
  `newReleaseDays: 0` (`thePornDBInstall`), so only what a test drives is fetched.
- **Creator sites in the request:** no exclude parameter found (`site_operation` only includes);
  filtered after the fetch as before.
- No kind item field, `ITEM_SHAPE`, manifest permission or new KV key; Matching unchanged.

## #10 ThePornDB 06: optional widening, Studios to always import and a window of new releases (2026-12-19)

- **Built:** `src/theporndb/widening.ts`: settings `alwaysImportStudios` (multiSelect, search,
  values JSON `{id, name}` of `tpdb-` site ids) and `newReleaseDays` (number, 0 = off, capped at
  365), both in What to import after `creatorSites`. `followAlwaysImport` wants #8's walk for
  `"always"` (`ALWAYS_REASON`) and unwants a Studio taken off (`theporndb/always`); it runs in the
  want of the task `thePornDBWideningTask` (id `theporndb-new-releases`, "New releases from
  ThePornDB", level 3, in `TASKS` just before the history task, so the walk is seen in the same
  read). The window walks the N days up to yesterday by `scenesOn("scenes", day, page)`, newest
  day first, a request a step, state in `theporndb/window`. `alwaysImportOptions` answers the
  picker from `/sites?q=`. Client: `ThePornDB.getNow` (an Owner's request takes the pool's next
  turn at once; `MOST_BORROWED_MS`). Tests: `test/theporndb-widening.test.ts`, one in
  `test/theporndb-client.test.ts`.
- **Seams to reuse:** `getNow` for any request an Owner waits on; `readNewReleaseDays`. #14
  widens the gate (`thePornDBOnlyKey` in the window's want and step).
- **Decisions:** a day is walked once, after it ends (no second read of today); an always-imported
  creator site still follows the `creatorSites` switch; both settings are in the guided set-up's
  import step too (it holds the What to import tab entire).
- **Left for later:** the Status page does not list the always-imported Studios or the window's
  progress (Background work's line does). No kind item field or manifest permission added.
## #18 ThePornDB 14: set up for either Catalogue source (2026-12-19)

- **Built:** `status/setup.ts`: step 1 "Connect a Catalogue source" (`sourceKeys`, `sourceConnected`,
  `sourceInstruction`; `SetupFacts.thePornDBKeySaved`); `SetupRecord.thePornDB` (ThePornDB's last
  answer, `noteKeyAnswer(host, accepted, now, "theporndb")`) and the event `studioImported`;
  `finished` by either source's path. ThePornDB-only steps 2 and 3 are done at the first Studio
  imported and are passed over as `next` while a later step is open. `theporndb/key.ts`
  `thePornDBFor` notes every 401 / 2xx for step 1. `history.ts` `wantHistory` notes `studioImported`
  for a Studio. Attention: `keys: SourceKeys` replaces `key`; reasons `key-missing` (no source at
  all, label "Catalogue source"), `key-rejected` (StashDB), `theporndb-key-rejected`. Test reads
  ThePornDB before the record; the rejection is said once. Wizard: `sourceTest` at
  `SETUP_SOURCE_TEST` (`/ether/v1/setup/catalogue`, `{ok, detail, fields}`); `setupBuildAction` /
  `buildTest` pass at once on a ThePornDB-only install. `availableAndSynced` takes ThePornDB's last
  sync when StashDB has none. Manifest: step `stashdb` retitled, collects both keys, new test
  route; intro, closing, import and build bodies name both sources. Test: `test/setup-either-source.test.ts`.
- **Seams to reuse:** `sourceKeys(facts)` / `sourceConnected` for anything asking "is a Catalogue
  source usable"; `noteSetup(host, "studioImported")` comes free with `wantHistory`.
- **Decisions:** the wizard step keeps the key `stashdb` (Ether's `plugins_setup` is keyed by step:
  a new key would hide installed add-ons' Scenes). Both keys: step 1 needs every saved key accepted
  (both counted); a rejected one is named in `fields`. "First Studio imported" is a Studio's whole
  history wanted (Favourite or automatic), not an on-demand keep. The Status page reads two more
  small values (the token secret, `theporndb/sync`).
- **Left for later:** #12 should add the JAV and movies switches to the wizard's import step
  `fields` (the test keeps it equal to the What to import tab) and to step 2's ThePornDB wording;
  with both keys the steps mean StashDB's (ThePornDB's widening, #14, adds nothing to set-up).
  No kind item field or manifest permission added.
## #12 ThePornDB 08: JAV titles and movies, each behind a switch (2026-12-19)

- **Built:** `src/theporndb/jav-movies.ts`: settings `jav` / `movies` (bool, off, What to import
  and the set-up's import step), `listsKept(host)` (`["scenes", "jav"?, "movies"?]`), `keptKind`,
  `sceneTypeOf`, `LIST_OF_TYPE` / `listOfScene`, `releaseProductCode`, `codeSearches`. Product codes:
  `src/matching/product-code.ts` (`normalCode`, `titleCode`, `productCode`, `releaseCodeParts`,
  `sameProductCode`), now also rule (f)'s, Play's search's and the Pack check's title code (3–6
  digits where they read 3–5).
  `StashScene.sceneType?: "JAV" | "Movie"` (ThePornDB only) from the adapter; a JAV title's `code`.
  `thePornDBLists.scenes(…, list)` reads `/jav` or `/movies`; `thePornDBSource(tpdb, ids, {list,
  listOf})` is a source over one list, reading a Scene by id from `listOf(id)`'s list. The keep leaves out a kind switched
  off. On demand: `AskRecord.lists` (lists still to fetch, the first under way). History walks:
  `Walk.list` / `Walk.walked`; an open walk is one with a kept list not walked (a finished walk
  reopens when a list is switched on). #10's window: `Window.list`, a day's lists in turn. Sync:
  each wanted history's newest page per kept list.
  Feed: a release starting with a product code is queued while JAV is on and looked up by
  `javTitleOfRelease` (`QueuedRelease.codeFormsTried`), a row taken only when its code is the release's. Test: `test/theporndb-jav-movies.test.ts`.
- **Kind item field (permanent):** `sceneType`, `enum` ["JAV", "Movie"], indexed, label "Scene
  type". Written only on a JAV title or movie (no value on a Scene, so no `ITEM_SHAPE` rewrite);
  "Scene" can be added to the enum later if a Rule needs it (adding a value is allowed, removing
  one is not). A changed kind shape: installing it re-indexes the whole scene kind (prod's ~1M
  items, about an hour; `test/fixtures/kind-shape-v1.json` updated), a rewrite night the Owner
  schedules. No manifest permission added.
- **Review:** the feed's code path is a new way a release finds a Scene: reviewed before landing
  (the first review found it took a row on rule (f)'s other steps; now on the code alone).
- **By id:** ThePornDB answers a JAV title only at `/jav/<uuid>` (measured): the install's sources
  read a kept item's Scene type (`keptListOf`, `keptThePornDBItem`, a keyset read) for the list
  to ask; no KV key. The sync reads `/changes/jav` and `/changes/movies` while switched on
  (`thePornDBSceneIn`).
- **Left for later:** a renamed Performer's
  JAV titles and movies are not kept again (the rename reads `/scenes`); the pHash lookup asks
  `/scenes/hash` only; the feed's progress counts a code-named release under "named after a Scene's date".

## #13 ThePornDB 09: Local files looked up on ThePornDB by pHash (2026-12-18)

- **Built:** `lookUpFingerprintInTurn(sources, file)` and `lookUpOnThePornDB` (`local/fingerprint.ts`,
  `thePornDBQuery`: the pHash alone): StashDB first, ThePornDB when StashDB answers nothing. The
  claim (`local/claim.ts`) and the scan carry `sources: CatalogueSources` (`installSources`); step 5
  is now `needsCatalogueSource`; name Match and auto fill's phrase lookup only with StashDB
  (`autoFill(null, path)` gives the date alone). Local files' lifecycle takes `CatalogueSources`
  instead of a StashDB client: `LeaveOptions.sources`, `MissingOptions.sources`, `movedRecord` /
  `undoPairing(…, sources)`, `pairMoves(…, canFetch(sceneId))`, Ignored's restore. The relook adds
  `ScanRun.relookOnThePornDB` (ids StashDB had nothing for, one request a call, paused on `paced`).
  `writeSceneWithFile` remembers a `tpdb-` Scene's names (`rememberNames`, now exported from
  `theporndb/keep.ts`). `notEditable` (`local/edit.ts`) refuses a `tpdb-` id by name.
- **Decisions:** `paced` pauses the scan for `retryInMs`; `cooling_down` or any ThePornDB failure
  leaves the file for the next scan (no hour-long pause of a scan). `installSources(host,
  { stashdb: null })` now means no StashDB (undefined still reads the key).
- **Left for later:** splitting numbered parts (`splitEarlierParts`, `splitParts`) still asks
  StashDB only; `deletedScenesLeave` is StashDB's sync's. No kind item field or manifest permission added.

## #11 ThePornDB 07: sync through /changes, and a removed key freezes its source (2026-12-18)

- **Built:** `src/theporndb/sync.ts`: the task `thePornDBSyncTask` (id `theporndb-sync`, "ThePornDB
  sync", level 1, hourly, in `TASKS` after the catalogue), one request a step, state in
  `theporndb/sync` (`readThePornDBSync`). Reads `/changes/scenes` then `/changes/performers` from
  the last finished run's start less 10 min (first run: a day back); a held Scene is fetched again
  and kept (`keepThePornDBScenes`); a held Performer is fetched, and when renamed the held Scenes of
  their list are kept again. Writes ThePornDB's card status `integration.theporndb.status`.
  Status page: a `theporndb` row in the Catalogue panel (`thePornDBSyncRow`), and the panel drawn
  while ThePornDB Scenes are held. Test: `test/theporndb-sync.test.ts`.
- **Seams to reuse:** `heldThePornDBScenes(host, uuids)` (which UUIDs Ether holds, a keyset read
  each); `holdsThePornDBScenes(host)` / `HELD_KEY` in `keep.ts` (set by every keep, never
  cleared: a ticket that deletes ThePornDB Scenes, e.g. the Merge into StashDB, should clear it when
  none are left); `thePornDBOn(host)` reads `integration.theporndb.enabled` (on-demand does not read
  it yet). Wanted (rebased on #8): each run ends by reading the newest page of every wanted history
  (`wantedHistories` in `history.ts`: wanted, and read from its newest page on), a request each,
  only while ThePornDB is the one source; #9's automatic Studios get this through `wantHistory`.
- **Decisions:** a Scene ThePornDB answers 404 for stays; a held Scene the What to import now
  leaves out is not rewritten (nothing deleted); Performer changes other than the name are ignored.
  No kind item field or manifest permission added.

## #8 ThePornDB 04: Favourites import a Studio's or Performer's whole history (2026-12-18)

- **Built:** the history walk `src/theporndb/history.ts`: `wantHistory(host, {kind, id}, reason)`
  / `unwantHistory(host, of, reason)` (one KV key a walk, `theporndb/history/<studio|performer>/<uuid>`,
  holding its reasons; none left, the key is deleted and the walk stops, kept Scenes stay; a
  finished walk stays finished while wanted), `historyStep`, and the task `thePornDBHistoryTask`
  (id `theporndb-history`, "Whole histories from ThePornDB", level 3, in `TASKS` before Learned
  words). One request a step, newest release date first (`TPDB_QUERY.newestReleased`), the longest
  wanted walk first; a list ThePornDB cuts at 10,000 is walked again from its oldest day reached
  (`TPDB_QUERY.releasedUpTo`, `<=`, or `<` when a pass stayed on one day). Favourites:
  `src/theporndb/favourites.ts` (`favouriteHistoryChanged`, reason `"favourite"`, wanted while any
  Viewer favours the id), called from `graphql.ts` after `UpdateStudioFavorite` /
  `UpdatePerformerFavorite`. Performer, Studio and Tag personal mutations (favourites, ratings)
  now take `tpdb-` ids. `thePornDBLists(tpdb, ids)` in `source.ts` (`numberOf`, `scenes`) is the
  adapter's list reader, shared with the walk. The fake answers `recently_released` and
  `date_operation` (=, >, >=, <, <=; others 422). Test helpers for a ThePornDB-only install:
  `src/testing/theporndb-install.ts`. Test: `test/theporndb-favourites.test.ts`.
- **Seams to reuse:** #9's automatic Studios call `wantHistory(host, {kind: "studio", id}, "automatic")`
  (and `unwantHistory` when a Studio stops qualifying); the same task walks them. #14 widens the
  gate (`thePornDBOnlyKey` in `historyStep` / the task's want): walks wanted meanwhile wait.
- **Decisions:** Favourites' Packs look only at StashDB Favourites (`favouriteKeys`): a `tpdb-`
  Favourite made that task wanted forever in a ThePornDB-only install ("StashDB is not set up").
  Newest first by release date rather than #7's oldest-created-from-the-last-page, so a list past
  the cap still starts at its newest.
- **Left for later:** `recently_released` (newest release date first) and `date` with
  `date_operation` are taken from the enums as reported, not timed or checked for order on a
  throwaway Ether yet; Scenes with no date are reached only in the first pass of a capped list;
  new Scenes after a walk come through `/changes` (#11); the Status page does not count walks yet.
## #9 ThePornDB 05: automatic Studios (2026-12-18)

- **Built:** the feed (`playback/feed.ts`) reads on a ThePornDB-only install: its source is StashDB
  with a key, else ThePornDB (`thePornDBOnlyKey`); a paced ThePornDB request puts the release back
  at the queue's head and answers `continueInMs`; Performer names are cached per source
  (`theporndb:<name>`); TPB's StashDB ids are collected only with a StashDB key. A Porn Tube entry's
  number rides on its releases (`HintCandidate.tpdbNumber`, `hints/catalogues.ts`) and is read with
  the new optional `CatalogueSource.sceneByNumber`, tried with the day's Scenes of its Performers
  under rule (f) (the rule is unchanged: a new way to find the Scenes it is tried on), the read
  Scene kept on the queued release so a paced retry does not read it again. `theporndb/automatic.ts`:
  `countMatchedRelease` (3 distinct Scenes in 30 days, `theporndb/automatic/counts`),
  `importStudioAutomatically` (`theporndb/automatic/imported`, `readAutomaticStudios` for Status).
  The import wants #8's walk (`wantHistory(host, {kind: "studio", id}, "automatic")`). Creator sites:
  `isCreatorSite(studio, platforms)` reads `network` too (new optional `StashStudioRef.network`,
  ThePornDB only), platforms learnt in `theporndb/platforms` (`learnPlatforms`: two colon-named sites
  make one; `creatorSiteLeftOut`; `Kept.creatorSites`), setting `creatorSites`. Status: a Catalogue row "Studios imported
  automatically", the panel drawn when there are any. Test: `test/theporndb-automatic.test.ts`.
- **Seams to reuse:** `creatorSiteLeftOut(host, scenes)` for any keep. `countMatchedRelease` for #14 when the feed asks ThePornDB with both keys.
- **Decisions:** ThePornDB-only, as #7; Scenes, not Releases, are counted; an automatic Studio is
  never unwanted (its new days come with #11's sync).
- **Manifest/settings:** setting `creatorSites` (bool, What to import, in the guided set-up's
  import step); no kind item field or permission added.

## #7 ThePornDB 03: a ThePornDB-only install, filled on demand (2026-12-18)

- **Built:** ThePornDB's adapter `thePornDBSource(tpdb, ids)` (`src/theporndb/source.ts`;
  `sceneFromThePornDB` maps a `TpdbScene` to `StashScene`, the shared Performer as the Performer,
  the site's name as `as`, the parent-or-network as the Studio's parent, the background / site
  picture / poster as images), passing `catalogueSourceCases`. `src/catalogue/sources.ts`:
  `catalogueSources({stashdb, theporndb, ids})` (`forId`, `scene(id)`, `list`) and
  `installSources(host, given)` from the saved keys; every `stashdbSource(db)` call site but the
  StashDB sync now goes through `catalogueSources({ stashdb: db })` (same behaviour: those jobs
  still hold their StashDB-key gates). On demand: `src/theporndb/on-demand.ts` (`askThePornDB`,
  `askForFoundScenes`, `thePornDBOnlyKey`, the task `thePornDBTask`, id `theporndb-on-demand`,
  "Scenes from ThePornDB", level 1, in `TASKS` after the catalogue). Keeping:
  `keepThePornDBScenes(host, scenes, now)` (`src/theporndb/keep.ts`) with `isCreatorSite` and the
  ThePornDB names by id (`thePornDBNames`, KV `theporndb/names/<kind>/<2 hex>`). StashFlow:
  `stash/theporndb-directory.ts` (FindStudio / FindPerformer of a `tpdb-` id), `nameLookup`
  names `tpdb-` ids from kept Scenes, `artLink` + the screenshot route's `art` reply
  (`Response.art`, passed through `plugin.ts` like `media`). Test: `test/theporndb-only.test.ts`.
- **Seams to reuse:** `keepThePornDBScenes` for anything that keeps ThePornDB Scenes (Favourites
  #8, automatic Studios #9, widening #10, JAV/movies #12); `isCreatorSite` for #9 to widen and put
  behind its switch; `thePornDBOnlyKey` is the gate #14 replaces (both keys: fill gaps); asks are
  `theporndb/ask/<kind>/<id | search hash>`; `kvIds` keeps a site's or Performer's ThePornDB number
  (`theporndb/n/<sites|performers>/<uuid>`), looked up once by UUID; `installSources` for jobs that
  should reach ThePornDB too.
- **Decisions:** the Viewer never waits on ThePornDB (no inline fetch, even when the pace allows);
  a Studio/Performer brings its newest 250; asked again after a day, forgotten after a week;
  Scenes dated after today left out unless `showUpcoming` (no kept list for ThePornDB yet);
  FindStudio/FindPerformer of a `tpdb-` id answer `{id, name}` only, `created_at`/`updated_at` a
  fixed 2000-01-01.
- **Left for later:** `TPDB_QUERY`'s list filters and order are unmeasured (check on a throwaway
  Ether before #8 relies on the order); `stash_id_endpoint` IS_NULL/NOT_NULL at ThePornDB's endpoint
  still answer as before (EQUALS/NOT_EQUALS work); no Performer photos or Studio logos for
  ThePornDB rows; Performer/Studio Favourites and ratings still take StashDB ids only (#8);
  `wouldAsk`/`notEditable` unchanged; Set up still asks for the StashDB key and Ether hides the
  Scenes until it is done (#18); jobs gated on a StashDB key (Recheck, Prepared ahead's trending,
  Pack matching, the feed) do nothing in a ThePornDB-only install; the Scene counts (`counts.ts`)
  do not tally kept ThePornDB Scenes. No kind item field or manifest permission added.

## #6 ThePornDB 02: ThePornDB key and a paced ThePornDB client (2026-12-18)

- **Built:** `src/theporndb/client.ts` (`createThePornDB`: REST, Bearer, `User-Agent` "Ether add-on
  (stash-apps)", `check` (`/auth/user`), `scenesOn(kind, date, page)` 25 a page and never past page
  400, `changes(type, from, page)`, `get(path, query)` with null for a 404; `Tpdb*` record types);
  `src/theporndb/key.ts` (secret `theporndbApiKey`, `readThePornDBKey`, `thePornDBFor(host, key)`,
  the card's Test connection, the Test button's note); `src/testing/fake-theporndb.ts`
  (`FakeThePornDB`, an HTTP-level fake on an injected clock: 422 past 25 a page, empty past 10,000,
  429 past 25 requests a minute or with `refuseAll`, `/changes`, hash and by-id lookups).
- **Seams to reuse:** `thePornDBFor(host, key)` for every caller; catch `ThePornDBError` with
  failure `paced` / `cooling_down` and return `continueInMs: error.retryInMs` (no timers in the guest).
  The fake's `received` / `receivedAt` show what was asked and when.
- **Decisions:** pace and cooldown share one KV value (`theporndb/pace`): one request every 3 s from
  the whole pool; a 429 cools down 60 s, doubling to an hour, reset by a success. No compare-and-set
  in KV, so two instances can share a slot. 401 is a rejected token; 403 and 5xx unreachable.
- **Manifest (permanent):** network `api.theporndb.net`, `cdn.theporndb.net`, `thumb.theporndb.net`;
  secret `theporndbApiKey`; integration card `theporndb` (catalog, scene, no logo, no status key
  written yet, `integration.theporndb.enabled` not read yet: the sync tickets should honour it).
## #5 ThePornDB 01: a Catalogue source seam (2026-12-18)

Built: `CatalogueSource` (`src/catalogue/source.ts`) with StashDB's adapter `stashdbSource`
(`src/stashdb/source.ts`). The feed (`sceneOfRelease`, TPB's ids), the day's other Scenes, Favourites'
Pack matching (`studioScenes`/`performerScenes`), Recheck and prepared-ahead reads, Local files
(identify, fingerprints, restore, moves, leaving, Ignored, deleted, parts) and a sync's changed
Scenes (`changesSince`) ask the interface; directory lists, names, phrases, edits, trending and the
import scope stay on the StashDB client. Ids: `sourceOfId`, `isThePornDbId`, `thePornDbId`,
`THEPORNDB_PREFIX` (`scene-id.ts`); `isSceneId` takes `tpdb-`; `stash_ids` and the StashDB ID
filter read the source from the id (`src/stash/stash-ids.ts`, `THEPORNDB_URL`); FindPerformer,
FindStudio and FindTag answer null for a `tpdb-` id without asking StashDB; the Tag id map keeps
StashDB ids only; a ThePornDB Scene's watch history is grouped by its UUID's first digit.

Seams to reuse: `catalogueSourceCases` (the ThePornDB adapter's test calls it with its fake built
from `SOURCE_WORLD`); call sites wrap their StashDB client with `stashdbSource(db)`, so #7 replaces
that with a choice by id or by install. Left for later: `performersNamed`'s per-run cache in the feed
is keyed by name alone (one source); `stash_id_endpoint` IS_NULL/NOT_NULL at ThePornDB's endpoint and
the Local-Scene facet do not tell ThePornDB Scenes apart yet; `wouldAsk` (`asked.ts`) and
`notEditable` (`local/edit.ts`) treat only StashDB ids as Catalogue Scenes; personal mutations on a
Performer, Studio or Tag take StashDB ids only. No kind item field or manifest permission added.

## #14 ThePornDB 10: both keys, ThePornDB fills only what StashDB lacks (2026-12-19)

- **Built:** `src/theporndb/gap-fill.ts`: `sameStudioAcrossSources` (name or alias plus the site's
  host), `stashDbStudiosOf` (a ThePornDB Studio's StashDB twin, KV `theporndb/pair/studio/<uuid>`,
  a week), `stashDbSceneMatches` (paired Studio, same date, a Performer in common; the title when
  either lists none), `stashDbHolds(host, scenes, now)` (the Scenes and Studios StashDB holds; empty
  without a StashDB key), `thePornDBStudioOf` (a StashDB Studio's ThePornDB twin), `stashDbBeside`.
  `keepThePornDBScenes` leaves out what StashDB holds and answers `Kept.notAutomatic`. The gate
  `thePornDBOnlyKey` is gone: on demand, the walks, the sync's wanted read, the feed and #10's
  widening run on the ThePornDB token alone. The feed asks StashDB then ThePornDB (`QueuedRelease.notOnStashDB`), and
  counts no paired Studio toward automatic import. A StashDB Studio Favourite wants a walk
  (`history.ts`, key `…/studio/stashdb-<uuid>`) whose one step wants its ThePornDB twin's walk for
  `stashdb:<id>`. Settings pickers search both (`scope-options.ts`, hints name the sources), with
  kept ThePornDB names (`keptThePornDBNamesHolding`) while paced. Test: `test/theporndb-both-keys.test.ts`.
- **Seams to reuse:** #15 Tags and #16 Performers: `sameStudioAcrossSources` is the Studio rule;
  `stashDbSceneMatches` / `stashDbHolds` say which ThePornDB Scenes StashDB holds (a Scene both
  hold is #16's "Scene both sources hold"). #17 Merge: `stashDbHolds` on the held ThePornDB Scenes
  names those to Merge, and `stashDbStudiosOf` the Studio pairs; the keep no longer rewrites a held
  Scene StashDB now holds (it is left as it is for the Merge).
- **Decisions:** a StashDB failure throws from the keep (keeping risks a Scene twice); every
  step that keeps comes back in 5 minutes when StashDB was unreachable and fails, naming the
  reason, when the failure lasts (`stashDbRefused`); a ThePornDB Studio with no address pairs on
  the name alone with every StashDB Studio of the name, only to leave Scenes out (never to walk a
  twin), and is never imported automatically with both keys (`notAutomatic`, the Owner's call); a StashDB Studio's twin is looked up once while wanted.
  StashDB's Scenes are paged by `studioScenesFrom` (new optional on the StashDB client and the
  source seam). After review: #10's widening and #12's JAV titles and movies (the
  feed's product-code lookup after StashDB, the walks' and sync's lists) opened too.
- **Manifest/settings:** the two pickers' placeholders say "Search Tags" / "Search Studios"; the
  optional `StashStudioRef.url` (ThePornDB only, not on any item). No kind item field or permission added.

## #15 ThePornDB 11: both keys, ThePornDB Tags shown as the matching StashDB Tags (2026-12-19)

- **Built:** `src/theporndb/tags.ts`: `sameTagAcrossSources(name, stashTag)` (name or alias,
  `plain` from `gap-fill.ts`, now exported) and `withStashDbTags(host, scenes, now)`, called first
  in `keepThePornDBScenes`, so excluded Tags, the item's `tags` and `rememberNames` see StashDB's
  names. StashDB's whole Tag list (`db.tags`, 100 a page, by name) read once a week into KV
  `theporndb/pair/tags` (`{at}`) and `theporndb/pair/tags/<0-f>` (plain name or alias → [id, name],
  FNV-1a buckets), held 5 minutes an instance. Test: `test/theporndb-tags.test.ts`.
- **Seams to reuse:** `withStashDbTags` for anything else that writes ThePornDB Scenes; `plain` is
  the one "case and punctuation aside" rule (#16's Performer names).
- **Decisions:** a plain name wins over another Tag's alias; never read and StashDB down → the
  keep throws (a Scene kept then would keep ThePornDB's names for good: nothing re-pairs kept
  items); a stale list serves while StashDB is down. Already kept items are not re-paired when the
  list changes (the next sync or walk of the Scene rewrites it).
- **Left for later:** the match rate on a real sample (spec, "Both keys") needs the real APIs.
  No kind item field or manifest permission added.
## #17 ThePornDB 13: a StashDB key added later, ThePornDB Scenes StashDB holds are Merged (2026-12-19)

- **Built:** `src/theporndb/merge.ts` and `src/theporndb/merged.ts`. Only a strict twin is Merged
  (`strictTwin`: one StashDB Scene in `StashDbHolds.matches`, Performers on both sides, `sameTitle`, and no other held
  ThePornDB Scene proposed for it, `theporndb/merge/twins/<n>`). Task `thePornDBMergeTask` (id
  `theporndb-merge`, "ThePornDB Scenes into StashDB", level 2): propose (every held Scene fetched
  again), Merge (each StashDB Scene proposed once), held (clears `theporndb/held` when none is
  shown); runs once per StashDB key saved; the 30-day expiry of log keys. `mergeIntoStashDB(host,
  fromId, to, now)` moves Local files (`LocalFileStore.inLibraryFor`) and Releases, writes the
  StashDB item, logs, notes the redirect (`noteMergedInto`), hides last (`hiddenFromLists`, now
  shared with the fold and StashDB deletions); a rerun finishes what a failure left. `redirected` /
  `mergedInto` (`merged.ts`): StashFlow's GraphQL (`toMergedTwins`), the stream route and Play
  (`onMergedTwin`) act on the twin; `keepThePornDBScenes` never writes a Merged Scene; a pHash hit
  on one is its twin's (`lookUpOnThePornDB(…, kv)`). ThePornDB's sync calls `noteStrictTwin`, which only notes a candidate
  (`theporndb/merge/candidate/<id>`) for the task; the sync and the task take turns (`turns.ts`).
  `mergeThePornDBFor(host, viewer)` before each StashFlow request: 100 Merges, a KV claim per Viewer
  (`theporndb/merge/moving/<viewer>`), each Merge once (`Watched.mergedFrom`), `ViewerState.amend` (each record changed as
  read just before the write), Ether favourite (off on the ThePornDB Scene only after on on the
  StashDB one) and playlists added to only (no remove: Ether removes by position alone); a failed
  playlist call leaves the Viewer's position. `thePornDBOn` moved to `key.ts` (no import cycle).
  Host: optional `kinds.favorite`, `playlists`, `playlist`, `playlistUpdate`; `EtherStores` models
  playlists with entries from elsewhere; the StashDB fake answers `findScene` and fingerprints over
  HTTP. Test: `test/theporndb-merge.test.ts`.
- **Seams to reuse:** `redirected` for any new route taking a Scene id; `mergedInto` before writing
  a `tpdb-` item; `strictTwin` / `StashDbHolds.matches` for anything that must not be wrong.
- **Decisions (the coordinator's):** strict twins only (shown twice beats Merged wrongly); a Merged
  item is never deleted, its id redirected; the log in keys of 200 with a position per Viewer;
  a playlist gets the StashDB Scene at its end (Ether has no insert), its ThePornDB entry left;
  one writer per shared key (the task); Ether-native state written on the hidden item after a
  Viewer's move stays there (known limit); a held Scene is Merged only
  with a ThePornDB token; the add-on's `tpdb-` Performer/Studio/Tag Favourites are #15's and #16's.
- **Manifest/settings:** none; no kind item field added (`mergedFrom` is in the add-on's own KV).
## #16 ThePornDB 12: both keys, Performers joined only when surely the same person (2026-12-19)

- **Built:** `src/theporndb/performer-pairs.ts`: the rule `samePerformerAcrossSources` (generic
  over its candidates; `personName` keeps word breaks, folds `Ł`/`ø`/`æ`-style letters and drops
  an apostrophe or dot inside a word; `sameLink` compares host, path and query and refuses a bare
  site); `stashDbPerformersOf` (called by `keepThePornDBScenes` with a StashDB key: a StashDB link
  pairs alone via `aliveStashDbPerformer`, following `merged_into_id`; Scenes StashDB holds pair
  with no request; else StashDB's `searchPerformer`, again a week later); `withStashDbPerformers`.
  `src/theporndb/performer-pair-store.ts` (256 keys each by FNV-1a; no ThePornDB code imported,
  so `viewer-state.ts` reads it): `readPair`, `writePair`, `ensureTwin`, `performerTwins`,
  `idsOfStashDbPerformer`, `stashDbPerformerOf`, `asPairedPerformers`, `repointPairs`,
  `pairedStashDbPerformersIn`, `PAIR_BUCKETS`. Favourites: read-time resolution in `ViewerState`
  (`personal`, no write on a read; `setFavourite`/`setRating` read strictly and keep the fold) and
  `allFavourites`; `favouriteHistoryChanged` for a Performer covers every id of them;
  `upkeepFavouritePerformerWalks` (each sync run) wants a Favourite StashDB Performer's twins'
  walks and stops a walk whose Favourite is gone (`walksWantedFor`, `history.ts`). The sync's
  weekly `pairs` stream re-points pairings of a merged StashDB Performer, its place a bucket index.
  New: StashDB client `performersByName` (`searchPerformer`, 25) and `performersById` (50 a
  request, `merged_into_id`), on the source seam and in the fake (`searchPerformers`,
  `mergedPerformers`, `performerFound`; the fake's `queryPerformers` `name` is a substring and
  `alias` ignored, as stash-box); `StashDbHolds.matched`; `StashPerformerRef.identity`
  (`performerIdentity`, `theporndb/source.ts`). Test: `test/theporndb-performers.test.ts`.
- **Measured (2026-12-19, by the coordinator):** a Scene's `performers[].parent.extras` carries
  `birthday`, `birthday_type` (null in every sample) and `links` (a site label to one address,
  often a `StashDB` one); Scenes and Studios carry no StashDB link. stash-box (read by the
  coordinator): `queryPerformers` `name` is `ILIKE '%'||value||'%'`, `alias` unread;
  `findPerformer` is a plain read.
- **Seams to reuse:** #17 Merge: the pairings (`performer-pair-store.ts`); Performer Favourites
  and ratings already follow a pairing at read time.
- **Decisions:** buckets, not a key a pairing, against Ether's 10,000-key limit (losses heal, see
  the store's header); no job and no read writes a Viewer's key; a star or unstar fails when its
  pairing cannot be read. All-of (`INCLUDES_ALL`) is asked of the ids as given.
- **Left for later:** a StashDB Favourite with no pairing yet is not looked for on ThePornDB; a
  StashDB Performer deleted without a merge keeps the pairing; `searchPerformer` is deprecated in
  stash-box for `searchPerformers`. No kind item field or manifest permission added.

## #19 ThePornDB 15: final review of the settings and set-up pages for both sources (2026-12-19)

- **Built:** What to import reads for StashDB-only, ThePornDB-only and both keys: the group's
  description says what a change does to each source; the five ThePornDB settings sit at its foot,
  each ending "Only with a ThePornDB API token." (Ether cannot `visibleWhen` on a secret or on
  `integration.<key>.enabled`: `publicPluginSettings` removes integration-owned keys from the
  drawer's values, so such a field would never show). The wizard's import step lists the tab's
  fields in the same order (`test/guided-setup.test.ts` keeps them equal). `newReleaseDays` is
  labelled "Days of new ThePornDB Scenes". StashDB-only settings say so (`prewarmPerDay`,
  `packFavourites`, `tpbHints`). Task names: "What Viewers look up on ThePornDB"
  (`theporndb-on-demand`), "New Scenes from ThePornDB" (`theporndb-new-releases`); ids unchanged.
- **Behaviour:** `fromHint` (`playback/resolve.ts`) asks TPB 4K Porn about StashDB ids only;
  `scopeNamesNote` asks ThePornDB (`getNow`, at most 4 names) for a left-out name StashDB lacks
  when a token is saved; the Status page drops StashDB's sync rows on an install that never had a
  StashDB key or build, and labels them "Last/Next StashDB sync" beside ThePornDB's row; Needs
  attention's sync reason is labelled "StashDB sync failed"; Local library's panel is "Files
  matched to Catalogue Scenes".
- **Seams to reuse:** none new. No kind item field, settings key or manifest permission added.

## ThePornDB: the integration branch's final review fixes (2026-12-19)

- **Built:** the review's sixteen items on `feature/theporndb-catalogue`. Keys: ThePornDB's
  numeric ids (`theporndb/n/<hh>`) and Studio pairings (`theporndb/pair/studio/<hh>`) in 256
  buckets each; `wantHistory` writes nothing without a token; the budget table in `storage.ts`
  lists every `theporndb/` family (2,143 fixed keys), and `test/storage-budget.test.ts` checks it.
  Studio pairing asks StashDB's `queryStudios` (`studiosLike`: name and names as `LIKE` patterns,
  letters apart, root addresses), the fake answering as stash-box does. A Local file's ThePornDB
  hit goes through the keep, and with both keys a strict StashDB twin takes the file. StashDB's
  key removed (`key-removed.ts`): on-demand only, of Studios remembered unpaired; Needs attention
  says so. The sync runs whenever anything needs it (`syncNeeded`), reads at most 40 wanted
  histories a run in turn, and its upkeep wants Favourite Studios' walks. A lasting on-demand
  failure fails its ask alone. No Merge into a StashDB twin What to import leaves out. Status: the
  ThePornDB Studios by reason, Scenes held and the cooldown (`catalogue-counts.ts`).
- **Refactors:** `stashdb/key.ts`, `theporndb/names.ts`, `local/file-marks.ts`,
  `local/scene-with-file.ts`, `matching/fold-name.ts`, `theporndb/studio-pairs.ts`,
  `theporndb/refusals.ts`, `catalogue/state-key.ts`; `thePornDBUuidOf` (lower-case ids) and
  `thePornDBSourceFor`. No `theporndb/` module is in an import cycle any more.
- **Not measured:** StashDB's Studio list size (no StashDB key here; stash-box's
  `internal/service/studio/query.go` was read instead), so it is searched, not kept.
- **Left for later:** checking an on-demand Scene against the StashDB items in the Catalogue
  needs `kinds.browse`, which Ether answers only inside a Viewer's request.

## ThePornDB: sync failures in Needs attention, StashDB sync named, Test on ThePornDB only (#40)

- **Built:** `attentionFacts` takes ThePornDB's sync state (`thePornDBSync`, already read by the
  Status page and Test; health reads it only with a token saved), and gives
  `theporndb-sync-failed` ("ThePornDB sync failed") when its `lastError` is set, the token saved
  and not rejected, and the error is not the rejected-token sentence. The sync writes `failedAt`
  beside `lastError`, always with it. `catalogueTask` is named "StashDB
  sync"; its id `catalogue` stays (nothing keys on a task's name). `scopeNamesNote` without a
  StashDB key asks ThePornDB about every left-out name, at most 4, and names those it lacks.
- **Seams to reuse:** none new. No kind item field, settings key or manifest permission added.
## #39 ThePornDB Favourites and birthdays: ages, Prepared ahead, Favourites' Packs (2026-12-19)

- **Built:** `birthDateOf` (`theporndb/source.ts`): `extras.birthday` becomes the Performer's
  `birth_date` (`YYYY-MM-DD`; the year alone when `birthday_type` is set; none before 1900), so
  `ages`, the `youngest*`/`oldest*` fields, `unknownAgeGenders` and Youngest/Oldest age read it;
  `withStashDbPerformers` keeps StashDB's for a paired Performer. `keepThePornDBScenes(…, {
  newScenes: true })` (the sync's wanted pages, the window, the feed) queues a Favourite's Scene
  ThePornDB added within `NEW_SCENE_WITHIN_MS` (2 days) through `queueForPrewarm`. Favourites'
  Packs: keys of both sources; `CatalogueSources` replaces the StashDB client in
  `holdScenesPage`, `writeAssigned`, `withdrawAssigned`, `checkNextPackFile`; `catalogueScene`
  (`pack-checks.ts`) reads a Scene from its own source, a ThePornDB one only when kept
  (`keptThePornDBItem`), throwing ThePornDB's pace, which `packFavouritesStep` turns into a wait
  with the queues put back. A ThePornDB Favourite's name: `thePornDBNames`, else ThePornDB's record.
  Tests: `test/theporndb-birthdays.test.ts`, `theporndb-prepared-ahead.test.ts`,
  `theporndb-favourites-packs.test.ts`.
- **Rewrite nights:** none added. No kind item field, `ITEM_SHAPE` or manifest change: only the
  values of ThePornDB Scene items' age fields change, and no released install holds one; the
  `sceneType` re-index stays the one rewrite night.
- **Matching:** unchanged (what is searched and prepared changes, not how a Release Matches).
- **The Scene page's ages** (`stash/births.ts`, `birthDates(host, db, sceneId, ids)`): StashDB's
  ids asked of StashDB as before (a `tpdb-` id no longer is); ThePornDB's read from the Scene's
  ThePornDB record, one `getNow` request, each remembered a week.

## Review fixes on #39 and #40 (2026-12-19)

- **Built:** `writeAssigned` and `withdrawAssigned` (`pack-matching.ts`) no longer throw ThePornDB's
  pace: they hand it back (`waiting`) with the counts of the Scenes written before it, the rest of
  the slice back at the front of the queue; `writeScenes`/`withdrawFiles` keep the counts, then
  throw it for `packFavouritesStep`. `withdrawAssigned` answers `{ unmarked, waiting? }`.
  `thePornDBSyncFailure` (`theporndb/sync.ts`) is ThePornDB's sync failure only while the sync
  would run (`syncKey`: token saved, card on); `attentionFacts` takes it as `thePornDBFailure`
  (Status page, health, Test). Tidy-ups: `favouriteKey`, `callable`, `sourceWord` in
  `pack-favourites.ts`; `askThePornDBName` (`theporndb/names.ts`). Tests:
  `test/pack-matching-pace.test.ts`, a card-off case in `theporndb-sync.test.ts`.
- **Matching:** unchanged. No kind item field, settings key or manifest permission added.

## #46 Console: Background work lists what can run, a fresh install's summary, Check the keys (2026-12-19)

- **Built:** `Task.sources` (`work/task.ts`): the Catalogue sources whose keys a task needs (StashDB
  sync and Performers update `stashdb`; ThePornDB sync, on-demand, widening and history `theporndb`;
  ThePornDB Scenes into StashDB both). `workRows(state, now, saved)` (`work/status.ts`) leaves out a
  task needing a key not saved unless it has a `lastRanAt`; the Status page passes the two keys it
  reads already (no new read). `nothingYet(facts)` (`status/setup.ts`) is what the summary and Test's
  verdict say while nothing is counted and no sync has finished (`workingLine`'s and
  `setupVerdict`'s `empty`); the Catalogue panel carries Build the Catalogue once set-up is
  finished while `canBuild`.
- **Check the keys:** nothing to build. Ether's wizard shows a passing test's `detail` under the step
  (`stepDetail`, `SetupWizard.tsx`), and `sourceTest` already names each source that accepted
  ("StashDB accepted the key. ThePornDB accepted the API token. Continue to the next step.").
## ThePornDB-only live bugs (2026-12-19)

- **Built:** `etherHost` (`host.ts`, `withEtherNullsFixed`) reads `kinds.items`' `items: null`
  (Ether's nil slice past the last item) as `[]`, as it already did `kv.list`'s; one wrapper per
  Ether `kinds` object (`kindsFixed`), the instance memory's anchor. A test that should see Ether's
  null sets `globalThis.ether` and calls `handle` without a host (`theporndb-sync.test.ts`).
  With ThePornDB alone (no StashDB Scenes imported), `countThePornDBCatalogue` records Ether's
  own count (`inEther`) each run and counts Scenes Available over every Scene from the first id
  at each run's end; `thePornDBOnlyCounts` gives them to the Status page and Test
  (`availableAndSynced`'s new `thePornDBAvailable`). The Scene counts (`stash/counts.ts`) are
  untouched: Scene lists trust them, and keeps between recounts would make them wrong.
- **Not a bug:** the MYLF Labs walk "stopped at 100": ThePornDB lists exactly 100 Scenes for
  that site (`site_id=5070`, measured 2026-12-19); 5070 is its number, not a count.
- **Matching:** unchanged. No kind item field, settings key or manifest permission added.

## #45 follow-up: the quick start at level 1 (2026-12-19)

- **Measured** on a ThePornDB-only throwaway: Scenes 9 → 171 in 2 minutes, then still for 16, a day
  at about 20 minutes, then still for 18+ ("waiting for ThePornDB's pace · next: New releases").
  Cause: "New Scenes from ThePornDB" was always level 3, so Run now dropped it after its slice
  (`run-now.ts`) and Background work put New releases (level 2, asking ThePornDB too) ahead of it
  at every turn of the pace, after waiting for the schedule's tick.
- **Built:** `windowLevel` (`theporndb/widening.ts`): level 1 while the window's oldest day is not
  walked (the first week, or days the Owner added), level 3 for a day added as it ends. Read from
  the window's `walked`; no new key or field. While it is level 1 and under way, the Status page
  names no task overdue (`overdueTasks`), as during the first StashDB build.
- **Matching:** unchanged. No kind item field, settings key or manifest permission added.

## Both keys: the daily check and Days of new ThePornDB Scenes at 7 (2026-12-19)

- **Built:** "ThePornDB Scenes into StashDB" (`merge.ts`) checks, once a day after its run, the held
  ThePornDB Scenes released within `CATCH_UP_DAYS` (30) days: read back from the Catalogue
  (`kinds.items`, `heldSceneOf` from the item's hints), asked of StashDB with `stashDbHolds(…, {
  freshPairingsOnly: true, countsAsMatch: mayMatch })` (`FromCatalogue`: a Studio paired within the
  week only, `freshStashDbStudios`, never paired again without the Studio's address; any other StashDB Scene of the paired Studio that day naming Performers counts as
  a Match, as items keep only names of two words or more), each strict twin noted under
  `CANDIDATE_PREFIX` and Merged by `noticedStep`, which now proposes every note (`proposeEvery`)
  before Merging any, so two noted for one twin gives neither (the sync's notes too). Second review:
  a note (`{to, at, day}`) is Merged only once covered (`coveredTo`: the run's start, or a finished
  daily check's start, which also proposes every held Scene on a noted day, `proposedFor`) and
  re-checked against StashDB (`twinNow`); `resetPass` drops every note with the pass. State: `Pass.checkedAt` / `Pass.checking`; no new
  key family. No check sooner on StashDB's sync (see the spec). `readNewReleaseDays`: empty is
  `DEFAULT_NEW_RELEASE_DAYS` (7) whatever the keys; `windowLevel` is level 1 only with ThePornDB alone.
- **Seams to reuse:** `stashDbHolds`' `FromCatalogue`; `heldSceneOf`; `standInTitle` (`item.ts`).
- **Matching:** when a Scene is Merged changes (not how): reviewed before landing. No kind item
  field, settings key or manifest permission added.

## Days of new ThePornDB Scenes walked again (2026-12-19)

- **Built:** `windowStep` (`theporndb/widening.ts`) walks each day it walked again at 7 and 30 days
  old (`AGAIN_AT`), after the window's own days, newest first, at level 3 (`windowLevel`). The window
  state gains `again` (day → `{next?, times?}`, kept to 37 days old) and `rewalk` (the re-walk's own
  place, so a day ending meanwhile does not restart it); `walked`, `day/list/page`, `kept` and `total`
  (now counting re-walks' Scenes) as before. Same key, a few KB at most.
- **Held Scenes are skipped** by `walkDayPage(…, skipHeld)`: the keep rewrote every Scene given, so a
  re-walk checks each with `keptThePornDBItem` (an Ether keyset read, no ThePornDB request) first.
- **Seams to reuse:** `walkDayPage`'s `skipHeld`; `AGAIN_AT`.
- **Matching:** unchanged. No kind item field, settings key or manifest permission added.
## No automatic Studios (2026-12-19, the Owner's decision)

- **Built:** automatic Studios removed: `theporndb/automatic.ts`, the feed's counting
  (`playback/feed.ts` keeps each Matched ThePornDB Scene and nothing more), the Status page's
  "Studios imported automatically" row and the "automatic" figure in "ThePornDB Studios imported"
  (now "N Favourite, N always"), `StashDbHolds.notAutomatic` / `Kept.notAutomatic`, and every
  Owner-facing text (wizard, set-up steps, settings help, user guide, README, CHANGELOG). A
  Studio's whole history now comes only from a Favourite or Studios to always import.
- **Earlier builds' data:** none read or cleared (`RETIRED_REASONS` and `forgetAutomaticStudios`
  were built here, then removed: see "No compatibility for this feature's unreleased builds").
- **Seams:** none new. Tests: `test/theporndb-feed.test.ts` (was `theporndb-automatic.test.ts`).
- **Matching:** what the feed Matches is unchanged; only what follows a Match. No kind item field,
  settings key or manifest permission added.

## No compatibility for this feature's unreleased builds (2026-12-19, the Owner's decision)

- **Removed:** data written only by unreleased builds of this feature gets no cleanup, migration or
  old-format reading. Gone: `history.ts` `RETIRED_REASONS`, `RETIRED_KEYS` and
  `forgetAutomaticStudios` (and its call in the sync's upkeep, its storage-table row and its test);
  `merge.ts` reading a candidate note that is not `{to, at, day}` (an earlier build's bare twin id)
  as covered and deleting it: `readNotes` now reads only the new shape; and the sync state's
  `failedAt` read as optional beside `lastError` (`thePornDBSyncFailure` answers both or nothing,
  and Needs attention always gives the time).
- **Kept:** compatibility for what released v1.0.0 writes (bare StashDB ids, `scene-id.ts`).
- **Seams:** none new. No kind item field, settings key or manifest permission added or changed.

## StashFlow's lists with ThePornDB alone (2026-12-19, branch 3-theporndb-only-lists)

- **Built:** `stash/theporndb-directory.ts` answers FindStudios, FindPerformers, FindTags and
  FindStudio / FindPerformer / FindTag of a `tpdb-` id from ThePornDB's `/sites`, `/performers`,
  `/tags` within the Viewer's request when a token is saved and no StashDB key
  (`thePornDBAnswersDirectory`; `graphql.ts` `alone()`, skipped when a StashDB client is handed in).
  A Stash page reads the ThePornDB pages of 25 that hold it; budget 4 s; a refused request stops
  the answer's further asks. Answers cut to rows and kept 10 min (`theporndb/lists/<n>`, 16 keys,
  6 answers each). Favourites only: kept answers and kept names, the page's rows read live.
  Performers limited to the listed genders per page (no gender kept). Single reads remember the
  name (`names.ts` `rememberThePornDBNames`).
- **Pace helper (to reconcile with branch 3-theporndb-search-inline):** `client.ts` `getNow(path,
  query, {aheadMs, timeoutMs})`, `Waiting` and `VIEWER_AHEAD_MS` as that branch first wrote them,
  without its later `deadline` / `pause`; the 4 s budget is `VIEWER_WAIT_MS` here, kept apart from
  `on-demand.ts`'s.
- **Decisions:** ThePornDB's order for every sort (its list `orderBy` values unmeasured; a guessed
  one would be a 422); `scene_count` 0 (no counts in its list answers); images straight from
  `*.theporndb.net` (Ether's `art` reply needs a kept item); non-name criteria refused.
- **Seams to reuse:** `source.ts` `genderOf`; `names.ts` `rememberThePornDBNames`.
- **GetStats** with ThePornDB alone: Ether's Scene count and the kept first pages' totals, else 0
  (`thePornDBSizes`; `directory.ts` `stats(host, sizes)`, `stashDbSizes`).
- **The Studios tab's error seen on a throwaway (2026-12-19)** was not the reply: the same reply
  parsed through StashFlow's own repository (VM and Chrome), and the web build listed it after a
  fresh load; the running app held the error from before the install (StudioList is keepAlive).
- No kind item field, settings key or manifest permission added.

## #3 ThePornDB within the Viewer's request (2026-12-19)

- **Built:** `answerInRequest` (`theporndb/on-demand.ts`), called by `askForFoundScenes` on every
  FindScenes page: the ThePornDB pages of 25 the page reaches (`ceil(page × per_page / 25)`) not
  kept yet, a search's on `/scenes`, a Studio's or Performer's newest first
  (`TPDB_QUERY.newestReleased`), asked through `waitedOn(tpdb, until)` (every `get` a `getNow` with
  `aheadMs: VIEWER_AHEAD_MS`, `timeoutMs` the time left), kept by `keepInRequest` (one keep with
  ThePornDB alone; with StashDB's key Studio by Studio until `VIEWER_KEEP_UNTIL_MS`), via
  `keepFetched` (shared with the step: the key-removed rule). `AskRecord` gains `triedAt`,
  `triedNeed`, `fetched`, `total`, `covered`, `heldOnly` (optional, no new key family). `askForFoundScenes` answers
  `{grew, total}`: FindScenes counts a sole ThePornDB Studio's or Performer's list as max(held,
  ThePornDB's total), and `listsGrew(host, grew)` (`stash/paging.ts`, a WeakSet of the request's
  host) has `pageOf` read again a page that ended the list. Client: `getNow(path, query, {aheadMs,
  timeoutMs})`, `Waiting`, `VIEWER_AHEAD_MS`. Fake: `FakeThePornDB.slowMs`. Test:
  `test/theporndb-viewer-wait.test.ts` (incl. a scroll right after opening).
- **Seams to reuse:** `waitedOn` for any other ThePornDB read a Viewer waits on; `listsGrew` for
  anything else that adds to a list within the request that reads it.
- **Decisions:** the answer is the Catalogue's own list after the keep (filters, Rules, paging and
  the next look agree), not ThePornDB's order; nothing is shown unkept, so ids, pictures and Play
  work with no keep-on-open. FindStudio / FindPerformer still only ask (the page's FindScenes does
  the fetch). StashFlow pages by page length (a full page asks the next), 30 a page on a Studio's
  page, 40 on the Scenes page; `count` is still answered as ThePornDB's.
- **After the live test (2026-12-19):** a page paced by recent searches answered from held Scenes
  (12, then newer ones on page 2). Now a Viewer's request waits for its turn within its deadline
  (`Waiting.deadline`, `pause` spins; `wait` injectable, tests move the mocked clock in
  `withClock`), `VIEWER_WAIT_MS` 11 s with `VIEWER_FETCH_MS` 4 s a request, a list is fetched until
  `covered` reaches the page's end, and a first page that could not reach ThePornDB marks the ask
  `heldOnly` (later pages fetch nothing) until page 1 is asked again.
- **Numbers kept by the keep:** `sceneFromThePornDB` holds each Scene's site, parent, network and
  shared Performer numbers beside it (a WeakMap); `keepThePornDBScenes` stores them in the existing
  `theporndb/n/<hh>` buckets (`rememberThePornDBNumbers`: one read and at most one write a bucket,
  8 buckets a keep at most, none for keys this instance stored already), so a Studio's or
  Performer's page a kept Scene named asks no `/sites/` or `/performers/` look-up (live on
  2026-12-19 page 1 took 9.2 s with the look-up after searches had taken the pace).
- **After the code review (2026-12-19):** the time is StashFlow's 15 s from when Ether took the
  request (`viewerAnswerBy` from `X-Ether-Deadline`, read in `stash/routes.ts`, passed as
  `GraphQLOptions.answerBy`; a lane wait does not move an adapter request's header, only a
  resolve's, `wasm.go` `CallDetailed`); one Viewer's request at a time waits on the pace
  (`VIEWER_WAIT_KEY` `theporndb/viewer-wait`), and a turn written is read back (`Pace.by`) so two
  instances rarely share one; pages are fetched and kept one by one until `covered` reaches the page
  (`fetchAndKeep`); both keys show StashDB's Scene in place (`keepThePornDBScenes(…, {inPlace})`,
  `Kept.inPlace`); the keep's StashDB requests end by the answer's time (`boundedBy`, a host view
  whose `http` sets `timeoutMs`); the ask is changed from a fresh read (`changeAsk`, `after`); the
  numbers ride on the page (`ThePornDBPage.numbers`, no WeakMap) and are stored only by a Viewer's
  request, 200 a key (`NUMBERS_A_KEY`). `listsGrew` stays a WeakSet of the request's host: passing
  it as a value would thread a flag through `sceneFinder` and every paging call.
- **After the second live test (c2958f6, 2026-12-19):** StashFlow's strip (24) and grid (30) sent
  at once ended a Studio at 20: one request held the pace's waiting mark, the other answered from
  held Scenes and marked the list held-only. Now one request fetches a list (`AskRecord.fetching`,
  claimed and read back, released at the end; `after` is gone); the other asks it to reach its page
  (`fetching.wantTo`, read by the fetcher after each page) and waits for the pages (`waitForFetch`,
  `pause.idle`: a spin in Ether; tests let the other request run, `withClock`), taking no turn.
  Each page kept is written to the ask at once (`FetchHooks.kept`). `heldOnly` is never set while
  another request fetches. Test: "opens a Studio as StashFlow does", the live sequence, checking
  each page is the newest in order and no page is asked twice.
- **Reconciled with the ThePornDB-only lists (67f1fb8):** one pace helper, this branch's: the
  directory's `live(host, answerBy)` asks through `viewerThePornDB` (`on-demand.ts`, the former
  `waitedOn`) until `GraphQLOptions.answerBy`, so a tab page shares the deadline, the single-waiter
  rule and the read-back turn with searches and Scene lists; its own `VIEWER_WAIT_MS` (4 s from
  its first ask) is gone. The branch's commits were squashed into one to rebase over it.
- **Left for later:** a ThePornDB slower than the budget, or cooling down, still gets a short page,
  and StashFlow stops paging until the page is reopened. With other
  filters on the list the count is the held one. Not timed on live.
- **Matching:** unchanged (the same keep and gap-fill, now also in the request). No kind item
  field, settings key or manifest permission added.

## StashDB Studio's or Performer's list with ThePornDB's extras (2026-12-19, "Cheaper")

- **Built:** `theporndb/stashdb-lists.ts`: `noteStudioTwin` / `studioTwinsOf` / `studioTwins`
  (StashDB Studio → ThePornDB twins, written by `stashDbStudiosOf` when name and address agree and by
  `history.ts`'s twin step), `thePornDBTwinOf` (Studio or Performer), `twinVerdict` (ThePornDB's
  total, a page of 1, vs StashDB's `studioScenes` / `performerScenes` count, a page of 1; kept 30
  days), `clearlyMore` (≥ 20 Scenes and ≥ 10% more). `askForFoundScenes` (`on-demand.ts`) asks the
  twin through `answerInRequest` when the verdict says more (`twinWorthFetching`, `soleStashDbList`);
  the count is never ThePornDB's. `stash/scenes.ts` reads `SceneContext.studioTwins` so a StashDB
  Studio's list names its twins' Studio names. Fake StashDB answers `queryScenes` by `parentStudio`
  or `performers` sorted by created. Test: `test/theporndb-stashdb-lists.test.ts`.
- **Seams to reuse:** `studioTwins` / `thePornDBTwinOf` for anything going from a StashDB Studio to
  ThePornDB's; `twinVerdict` for any other "does ThePornDB have more" question.
- **Decisions:** StashDB's own count (the Catalogue may hold a window); capped twins skipped and
  remembered as such for the month; first twin noted when several; a verdict not asked in time is
  not stored. Pairings made before this build have no reverse entry until re-paired (a week at
  most; no migration, unreleased data).
- Keys added: `theporndb/pair/stashdb-studio/<hh>` (256), `theporndb/more/<hh>` (64), in
  `storage.ts`. No kind item field, settings key or manifest permission added. Matching unchanged.


## #59 Lookups as one module, ThePornDB its first adapter (2026-12-19, spec docs/stashdb-scopes)

- **Built:** `src/lookups/lookups.ts`, source-neutral: `AskRecord`, `answerInRequest(host, adapter,
  ask, page, answerBy, now)`, `waitForFetch`, `changeAsk`, `fetchAndKeep` (pages in order until
  `covered` reaches the page), `lookUpFoundScenes(host, adapters, filter, criteria, …)` (the count
  of a list alone; `besideList` for another source's Studio or Performer alone), `viewerAnswerBy`,
  `boundedBy`, `leaveForBackground`, `openAsks` (forgets week-old done asks and holds every source's
  together to `MAX_ASKS` 1,000, the oldest done first), `writeAsk`. `theporndb/on-demand.ts` is now
  ThePornDB's adapter (`thePornDBLookups`: pages of 25, `viewerThePornDB`, `keepInRequest`, the
  twin verdict as `besideList`, `laterLists` = JAV/movies) plus its Background work step and task
  (unchanged name and id); `askThePornDB` and `askForFoundScenes` stay as thin wrappers, so callers
  and tests did not change.
- **Seams to reuse:** a new source is a `LookupAdapter` (`source`, `perPage`, `lastPage`, `owns`,
  `keyId`, `connect(host)` → `reader(ask, {fetchUntil, answerBy, now})` with `page(n)` → `PageKept`
  and `finish()`), added to the adapters list `askForFoundScenes` passes (#61: StashDB first). Its
  Background work task steps `openAsks(host, adapter, now)`. The shared cases
  `src/testing/lookup-cases.ts` (`lookupCases(name, setup)`, world `LOOKUP_WORLD`) run in
  `test/lookups.test.ts`; StashDB's adapter adds a `lookupCases("StashDB", …)` there.
- **Decisions:** asks moved to `lookups/ask/theporndb/…` (unreleased, no migration); the cap is
  held when Background work reads the asks, not on each write (spec "as built"). `lookups.ts` still
  takes `pause` and `LEAST_FETCH_MS` from `theporndb/client.ts` (the tests' clock patches `pause`
  there). `test/storage-budget.test.ts` now checks `lookups/` families too.
- No kind item field, settings key or manifest permission added. Matching unchanged. No CHANGELOG
  line (nothing an Owner or Viewer sees changes).
## Scopes 02: StashDB's Scope at set-up, and Days of recent Scenes (#60, 2026-12-19)

- **Built:** `src/catalogue/scope.ts`: `scopeIn(settings)` (the whole, from a year on, Recent days
  only; an unset choice read as v1: from a year when `importFromYear` is set, else the whole; null
  for "From a year on" with no year), `stashDbScopeUnchosen(host)` (no choice and no build started,
  or from a year with no year), `readRecentDays` / `recentDaysIn` (empty 30, 0 to 365), `recentFrom`
  (the Scope's date), `SCOPE_UNCHOSEN_TEXT`. `CatalogueFilters.recentDays` (in `filterKey` as `r`,
  only when set; never the date). The job asks `scope.from` on every Scene walk on Recent days only
  (a sync's too) and skips, without removing, a re-fetched Scene dated before the days; 0 days walks
  no Scenes. Gate: `catalogueWanted`, the catalogue task's Run now, `syncNowAction`, the wizard's
  build test; Needs attention `stashdb-scope-unchosen` (`AttentionRead.scopeUnchosen`, said by
  set-up step 2 before set-up finishes). ThePornDB's window reads `readRecentDays`
  (`NEW_RELEASE_DAYS_SETTING`, `DEFAULT_NEW_RELEASE_DAYS`, `readNewReleaseDays`, `MOST_DAYS` gone).
  Test: `test/stashdb-scope.test.ts`.
- **Seams to reuse:** `scopeIn` / `readFilters` for "which Scope" (#61's "every Scope but the
  whole": `filters.fromYear || filters.recentDays !== undefined`, or `scopeIn`);
  `recentFrom` for the Recent days' date (#67's Rolling window).
- **Decisions:** "started" also counts `catalogue/build` and set-up's `buildStarted`; the year
  applies only on From a year on (ThePornDB's filters too); the Scope's help does not yet say "the
  rest looked up" (#61 adds it when lookups exist); test fixtures with a StashDB key now set
  `stashdbScope: "whole"`.
- Settings keys added: `stashdbScope` (select, no default), `recentDays` (number, min 0, max 365);
  `newReleaseDays` removed (unreleased). No kind item field or manifest permission added. Matching
  unchanged.

## Scopes 07: Favourites' whole histories on StashDB (#65, 2026-12-19)

- **Built:** `src/stashdb/history.ts`: `wantStashDbHistory` / `unwantStashDbHistory(host, {kind, id},
  reason)` (as `theporndb/history.ts`, reason `"favourite"`), `stashDbFavouriteChanged` (called
  beside `favouriteHistoryChanged` in `stash/graphql.ts`), `stashDbHistoryStep` and
  `stashDbHistoryTask` ("Whole histories from StashDB", `stashdb-history`, level 3, in
  `work/tasks.ts`). Walks `stashdbSource`'s `studioScenes` / `performerScenes`, pages of 100, no
  pace; only on a chosen Scope that is not whole, with a key and StashDB's card on. Each step first
  reconciles the Favourites with the walks. Test: `test/stashdb-favourite-histories.test.ts`.
- **Seams to reuse:** for Touched (#66, #67), `stashDbHistoryWalks(host)` → `{studios, performers}`
  and `ofWalkedHistory(scene, walks)`. `keepHistoryScenes` (private) is a copy of the Catalogue's
  write of a StashDB Scene without the Scope's date; fold it into #61's keep when both have landed.
- **Decisions:** the upkeep lives in the task's step (no sync of its own to hang it on); nothing is
  written on the whole of StashDB; a finished walk is never re-walked while favoured.
- Keys added: `stashdb/history/<studio|performer>/<uuid>` (in `storage.ts`; the budget test now
  checks `stashdb/` families too). No kind item field, settings key or manifest permission added.
## Scopes 03: StashDB lookups (#61, 2026-12-19)

- **Built:** `src/stashdb/lookups.ts`: `stashDbLookups` (pages of 100, `lastPage` 1,000, no pace,
  each request `boundedBy` the answer's time; `connect` null with no key or on the whole of StashDB
  or an unchosen Scope, so nothing is asked); `stashDbLookupTask` "What Viewers look up on StashDB"
  (`stashdb-on-demand`, level 1: a search's first page, a list's newest 3 pages, a page a step, then
  done). `src/lookups/found-scenes.ts` `askForFoundScenes` (moved from `on-demand.ts`) asks
  `[stashDbLookups, thePornDBLookups]`. `src/catalogue/keep-stashdb.ts` `keepStashDbScenes`: the
  Catalogue's write of StashDB Scenes outside the walk (What to import, Local file mark, Available,
  upcoming left out unless listed), now also ThePornDB's `keepStashDbInPlace`. Client:
  `searchScenePage(term, page, perPage)` (with `count`), `scenesByDate(…, scope, filter)`; the fake
  answers both over HTTP. Shared cases run for StashDB in `test/lookups.test.ts`; end to end:
  `test/stashdb-lookups.test.ts`.
- **Seams to reuse:** `keepStashDbScenes` for any StashDB Scene kept outside the walk (#62's
  trending, #65's histories); `lookupFilters`' rule (What to import less `fromYear`);
  `stashDbLookups.connect` as "StashDB is looked up".
- **Decisions:** the shared held-only case now searches "69" (StashDB's search matches any one word,
  so "Harbour Nights 69" found the whole Studio). A StashDB list ask fetched in a request is done by
  Background work after its newest 3 pages (none fetched when the request already went further),
  so it is asked again a day later, as ThePornDB's. Not built here: Tags (#64),
  the both-keys count with ThePornDB's extras (#63).
- **After review:** #65's `keepHistoryScenes` now writes through `keepStashDbScenes`, which took its
  additions (a Missing Local file held, refused items left out one by one) and `withoutScopeDate`.
  ThePornDB's Background work step no longer walks again a list a Viewer's request fetched: it goes
  on from the request's pages, newest first, to its newest 250 (`fetchOnFromRequest`), then marks
  the ask done, as StashDB's step does. After #66: StashDB's lookup keep (`keepLookedUp`, both the
  request's pages and Background work's) notes each kept Scene with `noteLookedUp`, as ThePornDB's
  `keepFetched` does.
- No kind item field, settings key or manifest permission added (the Scope's help text changed).
  Matching unchanged.
## #66 What counts as Touched, and how the add-on learns of it (2026-12-19, spec docs/stashdb-scopes)

- **Built:** `src/scope/touched.ts` `touchedCheck(host)` → a check of a `HeldScene` (`heldSceneOf(item)`),
  `isTouched` for one: Watch history (play, O, resume, rating; any Viewer), `scope/played`,
  `scope/ether/<viewer>`, Favourite Studio or Performer, a StashDB history walk wanted
  (#65's `stashDbHistoryWalks` / `ofWalkedHistory`), `localFile` or the Local indexes
  (`LocalFileStore.holdsAnyFor`), `pack-fav/files/` records. `src/scope/seen.ts` lookup records
  (`noteLookedUp`, `lookedUpOn`, `dayOf`, `hexOf`): FindScene, stream and screenshot routes,
  ThePornDB's `keepFetched`. `src/scope/ether-touches.ts`: watch events (`playEventsDelivered`,
  `/ether/event` acks an event only when both it and the folders handler took it), the Viewer's
  daily sweep (`sweepEtherState`, in `stashRoute` after the answer), `DUE_KEY`/`MAX_DUE` for #67.
- **Measured on a throwaway Ether (tw-f, removed after):** a deleted item's Ether state does not
  come back with the same id (new `plugin_items.seq`, new rating key). Spec, ADR-0009 and the skill
  say so; `EtherStores` forgets a deleted Scene's state (MemoryHost `onKindsDelete`) as Ether does.
  The Scenes library is adapter-only as shipped: Ether's own apps show no Scene unless the Owner
  publishes it.
- **Seams to reuse:** #67's removal task: `touchedCheck` once a pass (or page), `lookedUpOn` /
  the `scope/seen/<2 hex>` buckets, writes `DUE_KEY`. #61's StashDB keep calls `noteLookedUp`.
- **Decisions:** no record for a StashDB Scene while the Scope is the whole (#60's `scopeIn`); a
  full record key drops its oldest; sweep's played/rated kept for good, stars and
  playlists replaced; a resume point counts as a play; a parent Studio's Favourite counts for its
  own Scenes only (hints carry no parent Studio id, so `ofWalkedHistory`'s parent test cannot fire).
- **Manifest:** `contributes.events.subscribe` gains `viewer.watch.watched` and
  `viewer.watch.progress`. `KindsService.favorites` typed (`KindFavorite`). Keys `scope/seen`,
  `scope/played`, `scope/ether`, `scope/due`, `scope/state` in `storage.ts`; the budget test
  checks `scope/`. No kind item field or settings key. Matching unchanged. No CHANGELOG line.
## #63 Both keys, StashDB not whole: StashDB first, ThePornDB in the time left (2026-12-19, spec docs/stashdb-scopes)

- **Built:** the tests of the both-keys order on a Scope that is not whole (a search's overlaps shown
  once as StashDB's, StashDB asked first; StashDB slow leaves ThePornDB's search to Background work
  within the answer's time; a StashDB Studio's page with a twin ThePornDB clearly has more of shows
  the extras in date order among StashDB's), all in `test/both-keys-not-whole.test.ts`; the order
  itself was #61's. New: the count of a looked-up StashDB Studio's or Performer's list alone is
  StashDB's total plus the twin ask's `kept` (`lookUpFoundScenes`; `answerInRequest` now answers
  `kept`).
- **Seams to reuse:** #64's Tag page: `FoundScenesAsked.total` takes a beside ask's `kept` when the
  first source's total is known; a Tag's beside asks can add theirs the same way.
- **Decisions:** `kept` is the ask's since it was last renewed (a day after done), so the count may
  dip after a day until the pages are fetched again; FindScenes' `Math.max` with the held count
  bounds it below. No count added on the whole of StashDB (no StashDB total there).
- No kind item field, settings key or manifest permission added. Matching and Merging unchanged.

## Scopes 04: StashDB's sync outside the whole (#62, 2026-12-19, spec docs/stashdb-scopes)

- **Built:** `catalogue/job.ts` `apply` (`scopeDateOf`, `walkingAll` in `ApplyContext`): on From a
  year on and Recent days only, a Scene dated outside the Scope is written only when held and never
  removed for its date; outside a walk of every Scene each such id is read from Ether
  (`src/catalogue/held-item.ts` `heldSceneItem` / `heldSceneIds`, the "just before the id" read
  moved out of `theporndb/keep.ts`), and a held one is judged by `withoutScopeDate` (moved to
  `filters.ts`; `keep-stashdb.ts` re-exports it). A sync's `scenes` stream on Recent days only asks
  without the date. Trending: `StashDB.trendingScenes(limit)` (client and fake wire);
  `refreshTrending` on a Scope that is not whole fetches the whole Scenes, keeps those not held
  (`keepStashDbScenes`, 100 a write) and notes every held trending Scene looked up. Test:
  `test/stashdb-sync-scope.test.ts`.
- **Seams to reuse:** `heldSceneIds(host, ids)` for "which of these does the Catalogue hold" from a
  job; `scopeDateOf` is job-private (the Scope's date as a test on one Scene).
- **Decisions:** a walk of every Scene is unchanged (from a year on its year still removes on a
  narrowing until #68); Tags and Studios left out are not asked of StashDB on a sync, as in v1, so
  a held Scene edited into one is removed; every trending Scene held is noted, not only those kept
  that day, so one that stays trending does not roll off; the trending search still lists at most
  Ether's 256 values a browse, as on the whole. Matching unchanged.
- No kind item field, settings key or manifest permission added. CHANGELOG line added.
## #64 A Tag's page looks Scenes up from both sources (2026-12-19, spec docs/stashdb-scopes)

- **Built:** a FindScenes of one Tag alone asks each source for the Tag's Scenes newest first
  (`lookUpFoundScenes`: `soleList`/`onlyCriterion` take `tags`; `Ask` kind `tag`, `ListKind`).
  StashDB: `queryScenes` with `tags`. ThePornDB: a `tpdb-` Tag its own ask (its total the count);
  a StashDB Tag its ask beside StashDB's (`besideList` → `pairedTag`, `asksTag`), `kept` added to
  StashDB's total. `tagQuery` (on-demand.ts) finds the ThePornDB Tags by name: `stashDbTagPairs`
  (tags.ts: a StashDB Tag's name and every plain name/alias the list pairs with it) or the name
  kept Scenes gave a ThePornDB Tag (`thePornDBNames`); `ThePornDBLists.tagsNamed` gives numbers.
  Background work: a Tag ask always goes through `fetchOnFromRequest`.
- **Seams to reuse:** `TPDB_QUERY.tags`; Tag numbers stored by plain name, `tags/<plain>` in
  `theporndb/n/` (`numbersOf`; `rememberThePornDBNumbers` writes sites and Performers first); the
  fakes answer `queryScenes` with `tags` (StashDB) and `tags[<n>]`/`tag_and` (ThePornDB).
- **Decisions:** numbers by plain name, not UUID (one key finds both a StashDB Tag's ThePornDB
  pairs and a ThePornDB Tag's own); the name sent with `tags[<n>]` is the one asked by; StashDB's
  `owns` is a UUID only; a ThePornDB Tag no kept Scene named asks nothing. **Left undone here:** the
  measurement from Ether of `/scenes?tags[<n>]=<name>` (the brief forbids calling ThePornDB); done
  2026-12-20 (3411271, the spec's Tags bullet): the query as built holds.
- No kind item field, settings key or manifest permission added. Matching and Merging unchanged.
## #67 The Rolling window: untouched Scenes removed (2026-12-20, spec docs/stashdb-scopes)

- **Built:** `src/scope/removal.ts`, `removalTask` "Removing untouched Scenes" (`scope-removal`,
  level 3, daily, `nextDueAt` the next UTC day): `kinds.items` 1,000 a step, the rule in the spec's
  "As built (#67)", `kinds.delete` 500 a call and `ReleaseStore.forget`; `scope/due` written at
  each pass's end (≤500, soonest first); `scope/state` `{v, pass?, last?}` (other fields kept).
  Setting `keepUntouchedDays` ("Keep untouched Scenes for (days)", What to import, after Days of
  recent Scenes), read by `catalogue/scope.ts` `rollingWindowIn` / `keptByDateDays` /
  `readKeptByDateDays`. ThePornDB's 30-day re-walk only while under `keptByDateDays`
  (`widening.ts` `daysToWalk`). `seen.ts` `lookupRecords(kv)`: each bucket read once a page.
- **Touched widened:** `HeldScene.parent` from `hints.stash.studio.parent` (new hint, written by
  `stashHints` from now on); paired ThePornDB Performers read as their StashDB Favourite
  (`asPairedPerformers`); `theporndb/history.ts` `thePornDBHistoryWalks` (every ThePornDB walk
  wanted, any reason) keeps its Scenes as #65's StashDB walks do.
- **Lookup records:** a ThePornDB Scene the feed keeps for a Release is noted looked up
  (`feed.ts`). Tests that held old untouched Scenes for other purposes note them looked up
  (`theporndb-merge.test.ts`) or set a longer window (`theporndb-widening.test.ts`).
- **After review:** the pass's reads are watched (a failed one stops the step, nothing deleted);
  a Scene goes only after a due list of an earlier day named it (`scope/state.dueDay`; at most 500
  removed a day, which #68's narrowing must widen); `HeldScene` reads `performerIds` and marks cut
  Performers and an unknown parent (`network` without the parent's id) as Touched; a Favourite
  StashDB Studio's pair-store twins count. Tests: `twoPasses` in `test/rolling-window.test.ts`.
- **Seams to reuse:** #68 (narrowing): `removalTask.runNow` starts a pass at once (writes
  `scope/state.pass`); keep `scope/state`'s other fields. #69 (Status): `scope/state.last`
  `{day, endedAt, read, removed}` and `pass` `{read, removed}`.
- **Decisions:** removal runs with the library published beyond the adapter (the Owner,
  2026-12-20; the setting's help and the user guide warn); an unchosen Scope keeps every StashDB
  Scene; unread settings or unreadable storage remove nothing; images' records not forgotten
  (keyed by image id, shared); the always list is read from the settings each pass. Tests that
  asserted a walk's Scenes stay after an unfavourite now say they leave
  (`stashdb-favourite-histories.test.ts`); `theporndb-rewalk.test.ts`'s 30-day case sets a window of 40.
- Settings key added: `keepUntouchedDays`. Hint added: `stash.studio.parent` (opaque to Ether). No
  kind item field or manifest permission. Matching unchanged.

## #69 v1 installs keep their Scope (2026-12-20, spec docs/stashdb-scopes)

- **Built:** no code; the proof from v1.0.0's own data. `scripts/v1-fixtures.sh` extracts the v1.0.0
  tag and runs `scripts/v1-fixtures.mts` there (v1's catalogue job, scan and StashFlow mutations over
  its fakes, a fixed clock: the same bytes each run) into `test/fixtures/v1-install-from-2024.json`
  and `v1-install-whole.json` (settings, KV, items, the StashDB world). `test/v1-upgrade.test.ts`
  loads one into a `MemoryHost` and drives `handle`: from a year, a search looks up a Scene from
  before the year, two removal passes and a year on remove nothing v1 held (in-year Scenes, a Local
  file's, a Missing file's, a Local Scene), v1's rating still reads, a v1 Favourite's history is
  walked; the whole: no StashDB search, no pass.
- **Seams to reuse:** the fixtures for any later v1-compatibility test (#70's Status page can read
  them); `scripts/v1-fixtures.mts` to add v1 data (run the script, commit the JSON).
- **Decisions:** the fixture's Favourites are a Performer and a Tag, not a Studio: with a Studio
  Favourite, #67's `parentUnknown` Touches every v1 sub-Studio Scene and the test could not tell
  whether the year keeps them. CHANGELOG line; the Scope's help says what an empty Scope reads as.
- Settings help changed (`stashdbScope`). No kind item field, settings key or manifest permission.
  Matching unchanged.
## #68 Narrowing the Scope (StashDB scopes 10)

- **No walk for a narrower Scope date:** `catalogue/filters.ts` `onlyScopeDateNarrowed(before,
  now)`; `job.ts` `filtersChanged(key, filters)` replaces the plain `filterKey` comparison in
  `syncDue`, `walksEveryScene` and a run's `mixed`. The year left `scopeKeepsAllOf` (and so
  `keepsAllOf`, `mustPrune`); `apply` reads a Scene outside the Scope's date from Ether on every
  Scope that is not whole, a walk of every Scene too (`heldDecides`): held, written and judged
  without the date; not held, neither written nor removed. `ApplyContext.walkingAll` is gone.
- **The pass on the next schedule:** `catalogue/scope.ts` `scopeNarrowed(before, now)`, the one
  copy of the rule (`onlyScopeDateNarrowed` reads it through `scopeOfFilters`);
  `scope/state.applied` (the Scope the last pass started with), `pass.scope`. No `applied` is no
  narrowing.
- **After review:** a due page goes only once every Viewer whose sweep ran within 7 days has read
  it (`ether-touches.ts` `pagesSweptByAll`, `ACTIVE_DAYS`; `due.ts` `DueCursor {list, page, swept}`,
  `openDue`, `dueIdsUpTo`, `dropPassed`); `DueRead` gained `of`, and a Viewer read through today
  costs one read (`readThrough`); a sweep starts no call it lacks the time for; an unreadable list
  names nothing. Lookup records are written on the whole too (`seen.ts`). `twoPasses` takes a
  visit, for tests with an active Viewer.
- **The due list, paged:** `src/scope/due.ts` (`DUE_KEY` and `MAX_DUE` moved there from
  `ether-touches.ts`; `MAX_DUE` is now `MOST_DUE_PAGES` × `DUE_PAGE`, 100 × 500). `scope/due` is
  `{v: 2, gen, day, lasts}`, pages `scope/due/<gen>/<n>`; `scope/state.dueDay` is gone (the list's
  `day`), `pass.due` is a `DueDraft`, `pass.duePage` the published page the walk is at. Sweeps:
  `sweepDuePages`, `scope/ether/<viewer>.due` `{gen, pages, of}`, 10 pages and 1 s a request at most.
  Test helper to publish a list: `publishDue(kv, await addDue(kv, newDraft(now), ids), day)`.
- **Docs:** the Scope's help, set-up step 2's body and the What to import group's description warn
  of a smaller Scope; user guide "Untouched Scenes leave"; spec "As built (#68)" with the
  throwaway's timings.
- **Decisions:** listed by the first pass, removed the next day (#67's rule kept; the ticket said
  the first pass); listing in id order, not most overdue first. No kind item field, manifest
  permission or setting added. Matching unchanged.

## #83 Creator-site Scenes only when looked up (2026-12-20, spec docs/stashdb-scopes)

- **Built:** `creatorSites` is a `select` ("lookups" default, "false", "true"); `readCreatorSites`
  answers `"off" | "lookups" | "on"` and reads a saved boolean as Off or On. `keepThePornDBScenes`
  keeps creator sites' Scenes on "lookups" unless passed `recentDaysWalk` (only `walkDayPage`, with
  the setting read once a step). The feed keeps a creator site's Scene its Match alone brings only
  after `keep()` stored the Release, then notes it looked up. `src/theporndb/single-creator.ts`:
  rule A (`namedAfterItsPerformer`, free), rule B (`oneCreatorIn`, parentless Studios only, by
  object or by `parent_id`/`network_id`: `StashStudioRef.underAnother`; verdicts in
  `theporndb/solo/<hex>` 90 days, reads queued in `theporndb/solo-reads` by `walkDayPage`
  (`queueStudioReads`) and read one a step by `windowStep` (`readNextStudio`) before its page; a
  Studio ThePornDB will not answer for is dropped with no verdict; on On the list is emptied). The
  colon test compares with `plain`.
- **Seams to reuse:** `creatorSiteLeftOut(host, scenes, {recentDaysWalk, choice})`;
  `singleCreatorStudios` (cached verdicts, no request) for any other keep.
- **Decisions:** rule A is equality only (the issue's wording); its recall recomputed for equality
  (spec: 28 of 72 day-A Scenes, 16 of 32 Studios read, 1 studio Scene). A Studio not read yet counts
  as a studio (its first Scenes the walk meets are kept and roll off); fewer than 4 Scenes is no
  creator verdict, read again in 14 days; "Off" applies B's cached verdicts to lookups too.
- **Review fixes:** the flag turned round (`recentDaysWalk`); the Local-file case is tested (it was
  kept already: the keep's `localFiles` path takes a Scene with a file whatever the creator rule);
  the feed's order; a failing Studio read no longer stops the walk; `underAnother`; Studio wording.
- **Near Matching:** the feed's Match is unchanged; only what it keeps after a Match, and when.
- Settings key changed kind: `creatorSites` bool → select (values chosen so saved booleans show).
  Studio ref field added: `underAnother` (not a kind item field). No manifest permission.

## #70 Status page, user guide and the final review (2026-12-20, spec docs/stashdb-scopes)

- **Built:** `src/scope/status.ts` `scopeRows(host, settings, {stashdb, unchosen, inEther}, now)`
  gives the Status page's "StashDB's Scope" row and the removal rows ("Removing untouched Scenes"
  while a pass runs, "Scenes looked up and kept", "Removed in the last pass", "Due to leave"), all
  from one read of `scope/state`. The removal task's pass now tallies `inScope`, `lookedUp` and
  `dueCount` per page and writes `last.{inScope, lookedUp, due, listed}`; `readScopeState` and
  `ScopeState` are exported. `due.ts` `dueListed(draft)`.
- **Docs and the review:** README's "How it works" and requirements, the user guide (What it does,
  What you need, Which to choose, the three Scopes with trade-offs, Build, Settings in the tab's
  order, the Status rows, Known limits "What Ether cannot tell the add-on", Other Ether apps), the
  help of StashDB's Scope (Tag's page, Favourites), Released from (year) (looked up, not out of
  reach), Keep untouched Scenes for (its source's Scope), ThePornDB Studios to always import (taken
  off: the Rolling window), set-up's closing line, and the checklist's ThePornDB texts (no Studio
  from its Releases alone; creator sites only when looked up).
- **Decisions:** the creator-sites choice is not on the Status page (it shows no ThePornDB
  setting). No kind item field, manifest permission or setting added. Matching unchanged.

## #58 final review fixes (2026-12-20, spec docs/stashdb-scopes)

- **Behaviour:** `scope/seen/<2 hex>` and `scope/played/<hex>` are bucketed by FNV-1a of the whole
  id (`fnvBucket`/`fnv1a`, `local/store.ts`), as `releases/` is: StashDB's UUIDv7 ids crowded every
  record into `scope/seen/01`. The screenshot route notes no opening (list cards); FindScene and
  the stream do, both sources. `/ether/configure` calls `noteScopeBeforeSave` (`scope/removal.ts`):
  it writes `scope/state.applied` from the old settings while they kept every StashDB Scene, so a
  narrowing from the whole says "Narrowing the Scope". "Due to leave" reads `last.next` (listed and
  past its last day by the next pass), the rest "later". `keepUntouchedDays` help: by date, the
  longer of it and the Days of recent Scenes.
- **Renamed (stored):** `scope/ether/<viewer>`'s `used` is `touched` (also `sweepDuePages`' answer);
  the task ids `stashdb-on-demand` and `theporndb-on-demand` are `stashdb-lookups` and
  `theporndb-lookups` (v1.0.0 had neither). No migration: only unreleased builds wrote them.
- **Seams to reuse:** `catalogue/scope.ts` `scopeHoldsAll(scope)` (the one "StashDB is not whole",
  a type guard; `stashDbAllKept(settings)` over it) and `inScopeByDate(scope, day, today)` (the
  build's date rule, `recentFrom`); `readSettings` everywhere in the feature; `numbers.ts`
  `count(k, noun)`; `lookups/lookups.ts` `BACKGROUND_SCENES` (250, both sources' Background depth),
  `askNamed`, `askStepEnd`; `lookups/wait.ts` (`pause`, `LEAST_FETCH_MS`, moved from
  `theporndb/client.ts`); `stashdb/history.ts` `WalkedScene`; `thePornDBHistoryWalks(host, ignoring)`.
- **Decisions:** an always-imported Studio's Scenes are ThePornDB's Scope, kept by the removal's
  `judge` alone, not Touched (`touchedCheck` ignores walks wanted only for `"always"`), as CONTEXT
  says. `touchedCheck` was already built once a step (a step is one page of 1,000); keeping it
  across steps would need storage, so left. Removed: `ON_DEMAND_SCENES`, on-demand.ts's and
  touched.ts's unused re-exports. No kind item field, manifest permission or setting added.

## #88 Settings that work in Ether's drawer, and short help texts (2026-12-20, spec docs/stashdb-scopes)

- **Number defaults:** `recentDays` and `keepUntouchedDays` declare `default: 30` in the schema
  (Ether's drawer draws an unset number as 0 and cannot save one empty). `rollingWindowIn` reads
  unset or 0 as `DEFAULT_KEEP_DAYS` (30), no longer the Recent days. `recentDays` keeps 0 as "none"
  (the Owner's off switch, `min: 0`); unset reads 30 as before. No help says what an empty number
  means.
- **Removed:** "ThePornDB Studios to always import" (`alwaysImportStudios`), with
  `ALWAYS_IMPORT_SETTING`, `ALWAYS_REASON`, `ALWAYS_KEY` (`theporndb/always`), `followAlwaysImport`,
  `alwaysImportOptions` and its picker route, the removal's always-list Scope, and the Status row's
  "always" count (now "ThePornDB Favourite Studios imported", one number). `thePornDBHistoryWalks(host)`
  lost its `ignoring` argument: every wanted ThePornDB walk is Touched. No migration (never shipped):
  a walk an earlier build wanted for `"always"` stays wanted, and so Touched.
  `test/theporndb-favourite-studio.test.ts` shows a Viewer's Favourite does the same on a
  ThePornDB-only install and with both keys.
- **Short texts:** every field help, group description, set-up step body (manifest), the wizard's
  intro and closing, and the Status checklist's instructions rewritten to a sentence or two;
  `test/settings-schema.test.ts` bounds them (help 160, group description and step body 200,
  checklist 200, Markdown links counted by their words). Dropped details went to the user guide
  (local scan settings now have their own lines there).
- **Decisions:** no kind item field, manifest permission or setting added; one setting removed
  (unreleased). Matching unchanged.

## #90 Settings shown only when they apply (2026-12-20, spec docs/stashdb-scopes)

- **Built:** Released from (year) has `visibleWhen: {key: "stashdbScope", in: ["fromYear", null, ""]}`;
  `stashdbScope` declares `default: null` so Ether serves an unset Scope as null (an absent field
  hides every field naming it). Ether stores that null on a save; `scopeIn`/`chosenIn` read it as
  unset (tests added in `test/stashdb-scope.test.ts`).
- **Not hidden, and why:** Days of recent Scenes and Keep untouched Scenes for apply to ThePornDB
  whatever StashDB's Scope, and a condition names one field; ThePornDB's creator sites, JAV and movies
  cannot follow its token, as the drawer drops integration-owned fields (the two keys) from the
  values it decides by (`publicPluginSettings`). Hint providers', Packs' and the Local editor's
  children as before.
- **Seam:** `test/settings-visible.test.ts` evaluates the schema as Ether does, on the drawer's and
  set-up's values, for each key set, Scope, and a v1 install with no Scope. Ether facts in the
  `ether-plugins` skill, pages-and-ai.md.
- **Decisions:** no kind item field or manifest permission added; one setting default declared (null).
  Matching unchanged.

## #92 Scopes 15: the settings laid out as a whole, ThePornDB on its own tab

- **Built:** five tabs, no `advanced` group: Catalogue (`catalogue`), What to import (`import`),
  ThePornDB (`theporndb`), Playing Scenes (`playing`), Local files (`local`). Fine tuning's fields
  went where they belong (hint switches and Packs' numbers under their switches, Performers screens
  list after the genders, Local files' own tab). "Only with a ThePornDB API token" is the ThePornDB
  tab's description and set-up step 2's body, no longer each help. Reasoning per field: spec,
  "The settings' layout (#92)".
- **Seam:** `test/settings-schema.test.ts` holds every key's kind, default, options and bounds
  literally (v1.0.0's and those added since) and each tab's labels in order;
  `test/guided-setup.test.ts` holds step 2 as the first three tabs' fields in tab order.
- **Strings that name a tab:** the checklist's step 2 (`status/setup.ts`), `SCOPE_UNCHOSEN_TEXT`
  (`catalogue/scope.ts`), `NO_NEW_DAYS` (`catalogue/sync-now.ts`), the Local editing refusal
  (`local/stashflow-edit.ts`).
- **Decisions:** no setting key, kind, default or value meaning changed; group ids changed (Ether
  keeps nothing by them). No kind item field or manifest permission added. Matching unchanged.

## Scopes 16: Performer search across sources (2026-12-21, spec docs/stashdb-scopes)

- **Diagnosis:** on non-whole StashDB Scopes (`recent`, `fromYear`), `catalogueQuery` always excluded
  `inLibrary: "no"` and `findPerformers` filtered out `performers/hidden` (`performer-presence.ts`),
  hiding every StashDB Performer without a held Scene even though opening their page looks up their
  Scenes. With both keys saved, `FindPerformers` never asked ThePornDB and `FindPerformer` skipped
  live lookup for unpaired `tpdb-` Performers.
- **Built:** `catalogueQuery` takes `hideUnheld = true` (when `false`, drops `inLibrary: "no"` and
  filters `sceneCount: ["1..1000000"]` unless `scene_count` is asked). `findPerformers` reads
  `stashDbAllKept(settings)`, skips `performers/hidden` on non-whole Scopes (filtering only
  `scene_count > 0` unless `scene_count` is set), and accepts `answerBy`. On non-whole Scopes, plain
  name searches (`canAskStashDbLive`: `q`, `name`, or `aliases`, no `scene_count`, supported sort,
  no `IGNORED_BY_STASHDB` filter) query StashDB live first even when `performersReady` is true,
  falling back to `cataloguePage` only on `StashDBError`. `askStashDb` (`src/stashdb/lookups.ts`)
  queues StashDB lookup asks from `findPerformer` and `findStudio` on non-whole Scopes (once the row is found), and
  `findTags` passes `allKept` as `hideEmpty` so Tags with 0 held Scenes stay visible on non-whole
  Scopes. `presenceDue` returns `false` on non-whole Scopes. With both keys saved,
  `thePornDBPerformerExtras` (`src/stash/theporndb-directory.ts`) appends ThePornDB-only Performers not already on StashDB on name searches (`q`, `name`, `aliases`) without StashDB-only filters
  or random sort, respecting gender filtering, pace, cooldown, 10-minute kept answers and `answerBy`, scanning from page 1 so offsets match the kept stream, and remembers
  their names and numeric ids. `FindPerformer` resolves an unpaired `tpdb-` Performer live whenever
  a ThePornDB token is saved.
- **Seams to reuse:** `thePornDBPerformerExtras`, `catalogueQuery(..., hideUnheld)`, `askStashDb`.
- **Decisions:** no kind item field, manifest permission or setting added. Matching unchanged.

## #95 Scopes 17: Per-source settings tabs and split Days of recent Scenes (2026-12-21, spec docs/stashdb-scopes)

- **Built:** replaced `catalogue` with `stashdb` ("StashDB": Scope, Released from (year) visibleWhen
  `["fromYear", null, ""]`, `recentDays` visibleWhen `"recent"`, StashDB API key). Moved
  `keepUntouchedDays` to the end of `import` ("What to import", help says either source). Added
  `theporndbRecentDays` ("ThePornDB's days of recent Scenes", 0..365, default 30, 0 = none) at the
  top of `theporndb` ("ThePornDB", keeping `"Only with a ThePornDB API token."` once in the tab
  description). **Playing Scenes** and **Local files** unchanged.
- **Migration:** kept `recentDays` as StashDB's key (no orphan key in Ether's Advanced tab). Added KV
  marker `scope/recent-split` (written on `POST /ether/configure`, listed in `src/storage.ts`).
  Before settings are saved after the split, `thePornDBRecentDaysIn(settings, splitSaved)` falls
  back to a saved `recentDays` when `theporndbRecentDays` is unset or at Ether's overlaid schema
  default (30). `theporndb/widening.ts`, `catalogue/sync-now.ts` and `scope/removal.ts` read each
  source's own Recent days and `keptByDateDays`.
- **Strings and docs:** updated `SCOPE_UNCHOSEN_TEXT`, `NO_NEW_DAYS`, `status/setup.ts`,
  `manifest.json` step 2 body/fields, `CONTEXT.md`, `README.md`, `docs/user-guide.md`,
  `docs/stashdb-scopes/spec.md`, `CHANGELOG.md`.
- **Decisions:** one setting key added (`theporndbRecentDays`); `recentDays` kept for StashDB;
  no kind item field or manifest permission added. Matching unchanged.

## #98 Fix local file scan infinite loops and Background work 12h timeout (2026-12-21)

- **Zero-progress budget loops:** in `src/local/scan.ts` (`run.folders`, `run.queue`, `run.relook`,
  `run.relookOnThePornDB`, `reshape`, `splitEarlierParts`), `src/local/moves.ts` (`probeForMoves`),
  and `src/local/frames.ts` (`takeFrames`), ensured each loop processes at least one item before
  checking the 4 s `CALL_BUDGET_MS` deadline. Added `framesAfter` cursor to `ScanRun` and
  `{ after, onCursor }` to `takeFrames` so frame capture resumes past already-checked Local Scenes
  (not advancing past `rate_limited`).
- **Hash and probe wait caps:** exported `PHASH_TIMEOUT_MS` (5 min), `MD5_STALL_MS` (5 min),
  `MD5_MAX_MS` (30 min), and `HASH_SLOT_WAIT_MS` (10 min) in `src/local/claim.ts`; `hashJob` tracks
  `{ id, startedAt, lastBytes, lastProgressAt }` on `ScanRun.hashing`, calls `folders.hashCancel`
  when timed out, and bounds busy-slot waits via `ScanRun.hashSlotWaitAt`. Added
  `MAX_PROBE_RATE_WAITS = 3` (`ScanRun.moveProbeWaits`) for `probeForMoves` `rate_limited` waits in
  `src/local/scan.ts`.
- **Clean Background work exit:** exported `WORK_MAX_RUN_MS = 10 * 60 * 60_000` in
  `src/work/job.ts`, tracked `startedAt` on `Carried`, and returned `done: true` cleanly once
  elapsed both while idle-waiting and after stepping a task while work remains.
- **Tests:** added `test/local-scan-bounds.test.ts` covering all three classes of bounds.
- **Decisions:** no setting key, kind item field, or manifest permission added. Matching unchanged.

## #99 Scopes 18: Move What to import after ThePornDB and clarify Last N days wording (2026-12-21, spec docs/stashdb-scopes)

- **Built:** moved `theporndb` before `import` in `settings.schema.json` and reordered set-up step 2
  `fields` in `manifest.json` (`stashdb`, `theporndb`, `import`, `playing`, `local`). Relabelled
  `stashdbScope`'s `"recent"` option to `"Last N days (set below)"`, `recentDays` to
  `"Days to import"`, and `theporndbRecentDays` to `"ThePornDB's days to import"`, updating their
  descriptions without changing any key, kind, default, min, max, option value, or `visibleWhen`.
- **Status and set-up copy:** updated `src/scope/status.ts` (`"Last 30 days: 3 Scenes"` /
  `"Last 0 days (none)"`), `src/catalogue/scope.ts` (`SCOPE_UNCHOSEN_TEXT`),
  `src/catalogue/sync-now.ts` (`NO_NEW_DAYS`), `src/status/page.ts` (row `"new-scenes"`), and
  `src/status/setup.ts` (`NEW_SCENES`, ThePornDB-only step 2, `nothingYet`). Updated `README.md`,
  `docs/user-guide.md`, `docs/stashdb-scopes/spec.md`, and `CHANGELOG.md`.
- **Decisions:** no setting key, default, kind item field, or manifest permission changed.

## #102 Scopes 19: Align StashDB and ThePornDB settings wording (2026-12-21, spec docs/stashdb-scopes)

- **Built:** updated `settings.schema.json` to align the `stashdb` and `theporndb` tab descriptions
  (`"Which <source> Scenes are imported ahead..."` / `"Only with a <source> API key/token..."`),
  relabelled `recentDays` to `"StashDB's days to import"`, and removed redundant `"On Last N days: "`
  and `"With From a year on: "` prefixes from `recentDays` and `importFromYear`. Kept `"On:"` on
  off-by-default bool switches (`jav`, `movies`), and kept every key, kind, default, min/max, option
  value, and `visibleWhen` unchanged.
- **Docs and tests:** updated `src/catalogue/scope.ts`, `CONTEXT.md`, `docs/user-guide.md`,
  `docs/stashdb-scopes/spec.md`, `CHANGELOG.md`, `test/settings-schema.test.ts`, and
  `test/settings-visible.test.ts`.
- **Decisions:** no setting key, default, kind item field, or manifest permission changed.

## #104 Scopes 20: Make StashDB's Performers database opt-in (off by default) (2026-12-21, spec docs/stashdb-scopes)

- **Built:** added `importPerformers` (`"StashDB's Performers"`, bool, default `false`) to the
  `stashdb` group in `settings.schema.json` and set-up step 2 `fields` in `manifest.json`. Exported
  `IMPORT_PERFORMERS_SETTING`, `importPerformersIn`, and `readImportPerformers` in
  `src/catalogue/performers.ts`; gated `importable`, `performersReady`, and `performersPage` on
  it. In `src/stash/directory.ts`, gated `readHidden` on `readImportPerformers` so stale
  `performers/hidden` does not hide live results when toggled off, and updated the
  `IGNORED_BY_STASHDB` error message to mention turning on **StashDB's Performers** in settings.
  Kept existing `performer` items and `performers/state` intact on toggle-off.
- **Tests and docs:** added opt-in tests in `test/performers.test.ts`; updated
  `test/settings-schema.test.ts`, `test/settings-visible.test.ts`, `test/build-timing.test.ts`,
  `test/performer-search-sources.test.ts`, `test/background-work.test.ts`,
  `test/background-work-upkeep.test.ts`, `test/background-work-catalogue.test.ts`,
  `docs/user-guide.md`, `docs/stashdb-scopes/spec.md`, and `CHANGELOG.md`.
- **Decisions:** one setting key added (`importPerformers`, default `false`); no kind item field or
  manifest permission added.

## #106 Scopes 21: Show and run StashDB's Performers only on The whole of StashDB (2026-12-21, spec docs/stashdb-scopes)

- **Built:** added `visibleWhen: { key: "stashdbScope", equals: "whole" }` to `importPerformers` in
  `settings.schema.json`. Gated `importPerformersIn(settings)` on `stashDbAllKept(settings)` in
  `src/catalogue/performers.ts` so non-whole Scopes never import, sync, or read the Performer
  catalogue even if `importPerformers: true` was previously saved. Clarified the `performersStep`
  early-return message and `IGNORED_BY_STASHDB` error in `src/stash/directory.ts`.
- **Tests and docs:** updated `test/settings-visible.test.ts`, `test/performers.test.ts`,
  `test/performer-search-sources.test.ts`, `docs/user-guide.md`, `docs/stashdb-scopes/spec.md`, and
  `CHANGELOG.md`.
- **Decisions:** no setting key, default, kind item field, or manifest permission added.

## #108 Direct link to the Stash app in guided setup's Connect an app step (2026-12-21)

- **Built:** updated the `stashflow` setup step in `manifest.json` so `link` is
  `/apps/plugin:community.fizzwhirl.stash-apps:stash` and `linkLabel` is `"Turn on Stash in Apps"`.
  Ether v0.4.1's `web/src/pages/apps/Apps.tsx` opens the matching app tab even while disabled.
- **Tests and docs:** updated `test/guided-setup.test.ts`, `docs/user-guide.md`, `upstream/contract.md`, and `CHANGELOG.md`.
- **Decisions:** no setting key, default, kind item field, or manifest permission added.

## #110 Scopes 22: Moving from 1.0 needs a reinstall (2026-12-23, spec docs/stashdb-scopes)

- **Also logged here:** e7f8ed9 (2026-12-22, no ticket) removed the `performer` kind, `importPerformers`
  and the Performers update, and made the directory lists fill each page after their filters.
- **Measured:** on a throwaway Ether v0.4.1, updating 1.0.0 to the build without that kind answers HTTP
  400 "kind was removed", with `replaceLibraries: true` too; 1.0.0 stays installed. Uninstall then
  install works, with settings at their defaults.
- **Built:** docs only (CHANGELOG, README, user guide, spec, ADR-0009). The Owner chose the reinstall
  over keeping an unused `performer` kind. The next release is a major version (2.0.0).
- **Left:** the code and tests that read a v1.0.0 install's data (`scopeIn`'s unset Scope with a year,
  `test/v1-upgrade.test.ts`, `scripts/v1-fixtures.*`) no longer have an install to serve.

## #113 Scopes 23: Remove the code that only read v1.0.0's data (2026-12-23, spec docs/stashdb-scopes)

- **Removed:** the unset Scope read as v1 read it (`chosenIn`, `buildStarted`; `scopeIn` is now null for
  unset, unknown, or a year missing, and `stashDbScopeUnchosen` is that alone); ThePornDB's fallback to
  `recentDays` (`scope/recent-split`, `splitSaved`, `noteRecentDaysSplit`); a boolean `creatorSites`;
  `test/v1-upgrade.test.ts`, its fixtures, `scripts/v1-fixtures.*`. Released from (year) shows only on
  From a year on.
- **No Scope, by install:** ThePornDB alone: as before, and nothing names the Scope. Both keys: ThePornDB's
  days are walked, nothing of StashDB is built. A Scope cleared after a build: before, it read as the whole
  and kept syncing; now it stops, keeps every StashDB Scene, and the Owner is told to choose.
- **Built for that last case:** the Status page's next sync reads "Waits for StashDB's Scope", and
  `catalogueWanted` settles StashDB's card from "loading" (`settleWhileOff`), as when the card is off.
- **Kept:** `"default": null` on `stashdbScope` (Ether's jump to a setting it hides follows
  `data-setting-controller`, drawn only while the named value is present: `SchemaForm.tsx`,
  `SettingFocus.tsx`, v0.4.1); `keepUntouchedDays` 0 read as 30; `ITEM_SHAPE` rewrites; `filterKey`'s form.
- **Tests:** a test whose install has StashDB built sets `stashdbScope`; ThePornDB's days in tests are
  `theporndbRecentDays`. No kind item field or manifest permission added.

## #116 Background work: ThePornDB's tasks take turns of its pace (2026-12-23)

- **Seen on live:** New Scenes from ThePornDB had every turn, ThePornDB sync and New releases none for
  hours. A refused step came back a whole gap (3 s) after its refusal, always just after the winner.
- **Built:** a refused step comes back after `retryInMs` and says so (`TaskStep.refused`, from
  `thePornDBWaiting(…).wait`); the job marks `refusedSince` from it. Within a level the longest refused
  goes first, and one refused for over two minutes counts as level 1 (`chooser.ts`, rules 2 and 3). Overdue counts from `refusedSince`.
- **Decided:** upkeep alternates with the level-1 first import (it waited for it by design, #45), so
  the import is slower while they have work.
- **Both keys:** ThePornDB Scenes into StashDB (a request for each held Scene) would take half the import's
  turns, so its run starts by itself once the days to import are walked; Run now still starts it.
- **Tests:** `test/theporndb-turns.test.ts` gives a request 700 ms; with instant requests the fault does not show.

## #119 New releases: a name two ThePornDB Performers share (2026-12-23)

- **Seen on live:** "130 left to match" for hours, though the feed had its turns: `scenesOn` asks
  ThePornDB once a Performer, and a call has one turn, so the first was asked again for ever
  (a Hint provider's numbered Scene with several Performers too).
- **Built:** `daysMatches` (`playback/feed.ts`) keeps each Performer's Matching Scenes on the queued
  release (`days`). StashDB still answers all in one request.
- **Rule for the next lookup:** a step needing several paced requests keeps what each one answered.

## #121 Performer, Studio and Tag lists to their end; Performer sorts with ThePornDB alone (2026-12-23)

- **Found in review:** a list with rows left out was read from the source's first page each time, 20
  pages at most, so it ended early (page 81 of 6,000 Performers); Favourites, rated rows and Scene
  count lists repeated rows after one that was gone; random pages were short; rated rows ignored the
  Scene count filter; a both-keys Performer search repeated ThePornDB rows from page 2.
- **Built:** `stash/list-places.ts`, one fill loop for all of them: each batch read notes how many rows
  came before it, so a page goes on from there. A jump far past the known places starts at an estimate.
- **ThePornDB's `/performers` orders, measured:** `asc_name`, `desc_name`, `recently_created`,
  `reverse_created`, `recently_updated`, `reverse_updated`, `most_relevant` answer; `recently_birthed`
  and `reverse_birthed` are in its spec and answer 422. None is by popularity.
- **Decided:** most popular is by Scenes in the Catalogue (`theporndb/popular.ts`), counted with the
  held Scenes at each sync's end, with names and pictures from the items: a row asked of ThePornDB
  would cost 3 s each.
- **Left:** a page that needs more ThePornDB requests than a Viewer's time allows (only a rare gender
  shown, about four requests an answer) still comes short; birth date was asked for and is refused, as above.
## #122 Scopes 26: JAV among movies, Trending without StashDB, Local Scenes' photos, New releases' last faults (2026-12-23)

- **JAV among movies:** `sceneKindOf` (`theporndb/jav-movies.ts`) reads a movie whose title starts with its
  `external_id`'s product code as a JAV title. New item hint `listedAmongMovies` (no kind item field), read by
  `listOfItem`, the one place that says which list answers a kept Scene by id. `/movies` is walked only with
  movies on; such a title is kept only with JAV on too. No released version wrote one as a Movie, so no
  migration: one a test install holds becomes JAV when next kept, else stays as it is.
- **Trending:** `listGroups` leaves it out without a StashDB key (`GroupContext.stashdb` stands for one in tests).
- **Photos:** `stash/performer-photos.ts` asks StashDB for a page's Local Scene Performers (`performersById`,
  two requests of 50 at most, remembered a day an instance), so Local Scenes saved before have them too. Asked beside the Studio logos,
  with 2 seconds to answer; a failure is remembered 5 minutes.
- **Feed:** a release ThePornDB answers badly for goes to `FeedState.putBack` with a `retryAt` (5 minutes, then
  hourly), so neither the queue nor the run waits for it; it is given up at a third bad answer or later, more than
  24 hours after the first. Two different releases in a row stop all asking of ThePornDB for as long (`bad.until`), and
  what needs it meanwhile is put back uncounted; StashDB is still asked. The review found why a count alone will
  not do: with `/scenes` failing and `/performers` answering, good releases were gone within the hour. An outage of
  over a day can still cost the releases asked about in it. With `MAX_QUEUE` waiting the indexers are not read.
- **Code search:** with JAV and movies both on, `/movies` is searched after `/jav` found nothing
  (`codeSearchesDone` counts the answered searches of both). A search is noted only when it found nothing.
- **Tests:** the Local file tests ask Play again (`resolve`); Play on a folded Local Scene answers the Scene it became.
## #125 Ether v0.4.2's hidden items, 3D Releases and artwork links (2026-12-23)

- **`minEther` stays 0.4.1:** each is told apart by `frontend.artURL` (`servesStoredArt`) or ignored by the older
  Ether. #126 holds what cannot be (set-up fields by source) and drops `directVersion`'s VR branch with it.
- **`allowStereo` on the resolve reply, not the item:** the item flag would need every VR Scene written again.
- **Local Scenes written on v0.4.1** get their frame as artwork at the first scan's end after Ether is updated
  (`STORED_ART_SHAPE`). Items already hidden then are not written again: Ether's own library lists them until they are.
- **Watched time not adopted** (`frontend.reportPlayback`): Ether counts a play on it, and StashFlow's `SceneAddPlay`
  counts the same one (`kinds.played`), so a play would count twice.
- **Checked on a throwaway v0.4.2-beta.10** with a stand-in for StashDB: the frame in Ether's library, Kodi's two kinds
  of picture opened with no sign-in, a Missing file's Scene unlisted and back, and #126's conditions. Not checked: a 3D Play.

## #126 Ether v0.4.2 required, and settings shown by source (2026-12-23)

- **The Owner's decision:** the feature branch asks for v0.4.2-beta.10 (`minEther`, both pins); stable v0.4.2 is pinned
  before it merges into main.
- **Dropped with v0.4.1:** `servesStoredArt`, `STORED_ART_SHAPE` (now `LOCAL_SCENE_SHAPE` 2) and `directVersion`: a VR
  Scene's Direct names nothing, and the resolver's `allowStereo` lets its 3D Releases play, the fallbacks too.
  As for any Scene, Ether first reopens what last played (15 minutes, or while its NZB is kept), so a Local file added
  since waits for that. A reply Ether cached before the update lacks `allowStereo` for up to 15 minutes.
- **One gap:** a field takes one condition, so with the StashDB key removed later, the saved Scope still shows its year or
  its days.
- **`ether-watch` follows stable releases only:** run on main, it reads main's own pins.

## #130 A scan saves only its next files (2026-12-23)

- **`local/parked.ts`:** a long list of `ScanRun` keeps its next 50 entries in `local/scan`, the rest 50 a key, each
  written once: the waiting files (`queueParked`, counted by `filesWaiting`) and the relook's Local Scenes for ThePornDB
  (`relookParked`). A new list worked through a request or a hash job at a time goes the same way.
- **Order:** keys, then the state naming them. Keys stay until the next scan starts: the page's buttons write back a state
  read a moment before, which may name a key taken since. A key whose read fails is tried again, never passed over.
- **Measured in the tests** (4 polls a hash job): about 25 KB saved a file at 100 and at 400 files; before, 45 KB and 169 KB.
- **Not changed:** the listing's own calls and the move probes still save the whole list, a few calls a scan.

## #132 StashFlow v1.47.0, and JAV and movies tried on a real install (2026-12-23)

- **StashFlow v1.47.0:** its new calls (`FindPerformerLegacy`, `FindSceneLegacy`, `PerformerIdentity`, `SceneAssociations`,
  the scrapers' legacy ones) are for Stash before v0.31 or its tagger, which saves nothing here. Its new image rows on a
  Performer's, Studio's and Tag's page ask `findImages`, answered empty, and are then not drawn.
- **A JAV title's copy among ThePornDB's movies is never kept** (`keptKind`; before, kept with both switches on): 23 of 23
  found on a throwaway install had their `/jav` twin, so each showed twice.
- **A search reads `/jav` and `/movies` in the Viewer's request** with ThePornDB alone (`on-demand.ts`, `otherLists`):
  before, `SSIS-196` answered nothing until Background work ran, up to 15 minutes later. It waits for the pace only while
  nothing is found, or for a product code's JAV titles; waiting always made a third search in a row take 9 s. A search's ask is keyed by the lists it reads too (`searchLists`):
  words searched before a switch was on stayed "done" for a day.

## #134 Movies Matched by title, volume and Studio (2026-12-23)

- **`matching/movie.ts`** answers for a Scene whose facts say `movie` (Scene type Movie), before the code shortcut and rule
  (f), and for a file's own name in a Favourite's Pack. Play itself opens no Pack for a movie (`isPackFor`). Measured in `docs/research/release-matching.md`, "Movies".
- **A volume whose Release names neither Studio nor year** is taken only when the movie has a running time (`timed`):
  Play's length check then tells two Studios' films of one title apart.
- **Not done:** the recent-release feed looks no movie up, so a movie becomes Available by a Play or by being prepared ahead.
  Two of ThePornDB's listings of one movie both Match a Local file, which is then identified as neither.
- **A movie's one wave of searches waits up to 8 s** for every indexer: at 3 s a throwaway's Play missed Releases the harvest had.
- **Kleverig's two Japanese sections** (30 and 31) were read on a throwaway: 17 Threads in 400 days, all in 31, all films, no
  product code. They bring no JAV title a Release.

## #136 A source's tab says it is not connected; stricter movie Matching (2026-12-23)

- **A tab cannot be hidden** (Ether v0.4.2-beta.10: a group takes no `visibleWhen`), so each source's tab starts with a
  `readonly` field drawn only while its key is not saved (`visibleWhen … equals: false`; Ether serves false for a missing key).
- **Movie Matching** reads every bracket, before the title too: a tag in capitals, or the Studio's with no Performer of the
  movie and no number. `X` alone is no tech word; only a number at a title's end is its volume.

## #138 Prepared ahead never stands in for a real search (2026-12-24)

- **`savedOnly`** on a prepare run (`PackRun`, `SearchState`, `PackSearchState`) marks Background work's searches, which Ether
  answers from saved results since v0.4.1. The caller says so (`prepareCall`'s last argument), not Ether's skip reasons, which
  are display sentences. Such a run that finds nothing leaves the Scene's record as it was (`nothingSaved`), one that finds
  something sets no `searchedAt`, and a Play starts a run of its own in its place.
- **"Nothing found" at Play needs a search** (`resolve` reads `searchedAt`, not `checkedAt`): a feed or saved Release that a
  check put aside left the Scene unsearchable for an hour. Saved results join a record's Releases (`besideKept`), never replace them.
- **A Local-file Scene a Viewer opened with nothing found** waits an hour in `prewarm/state` (`askedNothing`).
- **Pack searches made that way are never kept** (`packSearch`), even with results: kept a day, they stood in for a Play's.
- **On live, 2026-12-23:** of 43 Scenes Prepared ahead, 5 ended with a Release that plays; the recent-release feed alone had
  given 75 Scenes theirs.

## #140 Fewer settings for preparing ahead (2026-12-24)

- **`prepareAhead`** (a switch, `preparesAhead` in `prewarm-queue.ts`) took the place of `prewarmPerDay`; `PREWARM_PER_DAY`,
  `LISTINGS_PER_FAVOURITE` and `RESCAN_MS` are fixed. The limits guarded indexer searches Background work no longer makes (#138).
- **Off** stops queueing at every caller and the work itself; Scenes a Viewer opened (`asked.ts`) go on.

## #151 Vela is a supported app (2026-12-24)

- **`onSceneItIsNow`** (`playback/now-of.ts`: a Merged Scene's twin, a folded Local Scene's target) stands in front of both `resolve` and `prepare`: the job must write its record
  under the id Play reads.
- **`browse.sorts` are what Vela lists, not what the add-on may ask:** `index` and `rating` are gone from them, and StashFlow's
  length sort still asks `index` (Ether v0.4.2-beta.10 checks only `field:` sorts, `host_kinds.go:648`).
- **The Studio is a search field**, so a Title filter's text reads it too, as it did Tags and Performers.
- **Not found:** why Ether shows no Continue row for a part-watched Scene, though its page resumes it.

## #154 Studios of one name at two addresses (2026-12-24)

- **After the first full Merge on live** (1,477 Merged, 7,082 held) 455 Scenes still showed twice; 255 were of a Studio of the
  same name whose addresses differ, 125 of Studios named differently (`Nubiles` and `Nubiles.net`, a network for its site), most of the rest listed twice by ThePornDB.
- **`nameOnly`** is kept with the pairing, so one kept without it is asked again. Used only when no Studio agrees on name and address.
- **Two StashDB Scenes that Match still refuse the Merge**, though only one has the title: as for a Studio paired by its address.

## #156 A search's StashDB lookups together (2026-12-24)

- **Measured on live:** a new search took 10 to 14 s; each looked up 13 to 49 new Performers and 1 to 7 new Studios on StashDB, one by one.
- **`askTogether`** (`http-many.ts`) sends six at once, Ether's cap a site, and each group's answers are written before the next is asked.
- **`partly`:** a keep in a Viewer's request leaves out only the Studios StashDB failed on. Asking 12 Studios at a time, one failure lost them all.
- **Simulated** at 450 ms a request, a page of 25 with every Studio and Performer new: 6.8 s and 25 kept, from 14 s and 14 kept.
- **Left as it is (the Owner's choice):** a search still reads ThePornDB's pages after StashDB's Scenes fill the page.

## #158 A Merge run starts with no old proposal (2026-12-25)

- Found by the review before an install: the daily check's loose proposals were still there when Run now started the run again, and the run
  Merges on one proposer alone. Its first step now drops all but those of Scenes already Merged.

## #164 A query's cost has a limit, workflows keep no token (2026-12-25)

- **`collect`** reads each fragment once for one object. 26 levels of fragments, each spreading the next twice, took seconds
  and each further level doubled it; fragments that are cyclic or very long chains are read whole, with no depth limit.
- **Checkouts keep no token** (`test/workflows.test.ts` holds every workflow to it). A step that pushes runs `gh auth setup-git`: git then asks
  `gh`, which answers with that step's `GH_TOKEN` and stores nothing.
- **The Claude action at v1.0.298** puts its app token in origin's address before Claude runs (`git-config.ts`, `replaceCheckoutCredentials`). It clears
  checkout's token from `include.path` files only, and checkout v7 names its file by `includeIf.gitdir`, so that token stayed
  usable beside it. Its tag mode (`claude.yml`) fetches the pull request's head before that, so a private repository would need a token there.
## #161 Recheck covers ThePornDB's Scenes (2026-12-25)

- **Recheck asks no Catalogue source.** It asked StashDB alone for the Scene, so a ThePornDB Scene stayed Available for good and the task needed
  the StashDB key. It now reads Ether's own item (`heldSceneItem`) and hands it to `checkLength` and `settle` (`{ item }`), for both sources alike.
- **Why not `installSources`:** each ThePornDB Scene would cost a turn of the pace the sync and Viewers share, and `sceneToItem` of ThePornDB's
  answer loses the StashDB Tags and Performers the keep paired, shows a Merged Scene's hidden item again, and brings back a removed Scene.
- **A read or write that fails** keeps its Scene for the next call, behind the others (`unmark`, `probe`). `UNMARK_PER_CALL` counts Scenes looked at.
- `recheckStep` no longer takes a StashDB client. The task has no `sources` line: that names keys all needed, and Recheck needs either.
- No kind item field or manifest permission added.
## #160 What kept a Merged ThePornDB Scene keeps its StashDB Scene (2026-12-25)

- **The fault:** the removal judged the StashDB Scene by its own id. On live, up to 486 of 1,477 Merged were to go from 2026-12-26.
- **`mergedIntoScene`** (`merged.ts`) reads the redirects the other way, strictly, once a step and only when asked; `touchedCheck`
  and `judge` use it. One listing on an install that never Merged. The hidden item is read back for its Favourites, but its
  `localFile` mark is not counted: its files are the StashDB Scene's.
- **No repair pass:** `judge` reads the Merged ids' lookup records through the redirects, so Merges by any build are covered, and
  no write races a Viewer's. `carryLookedUp` (`seen.ts`) is a new Merge's.
- **Turns:** `turns.ts` knows a third, `removal`, which never steps beside `merge`.
- **`local/leave.ts`** leaves the Scope's date to the removal (`withoutScopeDate`), as every walk does.

## #165 A failed storage or settings read never counts as empty (2026-12-25)

- **`kvRecords(fits, empty)`** (`kv-records.ts`): `read`, `look` (says `damaged` apart from `nothing`) and `change`, which throws and writes
  nothing when its read failed. Records kept for good are read and changed through it. The tasks' positions are read through it and written whole
  with a plain `put`, so a damaged one keeps no copy. `readJSON` is for caches, hints, queues that fill again and pages.
- **A damaged value never jams a task:** it reads as empty, and `change` or `drop` keeps a copy at `damaged/<key>`. The Merge log is put
  together again from its keys; the Merges of a damaged log key are passed over, so a Viewer's history of those stays on the old id. Damaged
  redirects are read from the proposed twins by the removal (`mergedIntoScene`), and written again (`mendRedirects`) by the next Merge in their
  key, the daily check, a run's start before it drops proposals, and a removal pass's start (without a StashDB key too). The removal also skips
  every hidden `tpdb-` item: only a Merge hides one. A hidden StashDB Scene (`local/deleted.ts`) is judged as any other. Only a twin whose item is hidden is written: not every proposal was Merged.
- **`readSettings` and `readSecret`** (`secret.ts`) throw. Only Ether's "is not saved" means no key. A step or `wanted` that throws is tried
  again by the Background work; pages catch it (`isSaved`, `scanStateForPage`), and Viewers' lists go by the settings the instance
  read last (`settingsForViewer`). A task that cannot read its key is not wanted, so nothing would say why: Needs attention tries the keys and
  settings itself (`readUnread`).
- **A Viewer's change to a Scene** (play, rating) is refused while the redirects cannot be read: on a Merged Scene's old id no list would show it.
  Their lists and look-ups go by the id given.
- Keys and formats are as they were. No kind item field or manifest permission added.
## #173 Tags on ThePornDB's Scenes open, list and star (2026-12-25)

- **The fault:** items hold Tag names only, and `tag-ids.ts` knew StashDB's ids alone, so every other Tag's id was its name.
- **`thePornDBTagIds`** (`theporndb/names.ts`): ThePornDB's ids by name, written with the names kept by id and filled from them once,
  so what earlier builds kept is read and no item is written again. New keys `theporndb/names/tag-ids` and 16 under it.
- **`tagIds`:** StashDB's id first, ThePornDB's only for a name StashDB said it lacks (not while it cannot be asked, or a star could go to
  the wrong one). Without a StashDB key the StashDB map is not read: its ids could not open.
- **`tagNamed`** resolves a bare name for `FindTag` and the star, asking ThePornDB's `/tags` for exactly that name last; `heldTag` is the page of
  one no source has, its reason in the description, which StashFlow asks for. `nameFacet` filters by the name itself.
- **A renamed StashDB Tag** (`letGoOfOldNames`, from `findTag`): the map's old name becomes `[null, when, id]`, unknown but once that Tag's, and
  `otherNamesOf` adds such names to its Scene filter (any of, none of; not "all of" several Tags, which a facet cannot ask).
- **Ids by name can lose a name** to two writes at once (KV has no compare-and-set); `thePornDBTagNamed` writes it again when it had to ask.
- **Two ThePornDB Tags of one name are left as they are:** the name gives the one kept last, and when that one is renamed the
  name has no id until it is asked for. Both list the same Scenes, items holding names only.
- **Favourites only with both keys** lists ThePornDB's Performers and Studios too, by the names kept (`ownRow`).
- **StashFlow's Save** sends a bare name back for such a Tag: the Local Scene's own stored Tag of that name is kept.
- **The StashDB client** answers null for a Performer, Studio or Tag id that is no UUID, without asking. Test doubles behind HTTP need
  UUIDs for those three.

## #176 A new search with both keys answers in time (2026-12-25)

- **Profiled** on a throwaway Ether (busy Mac, "piano lesson"): 14.8 s and 51 StashDB requests in 14 rounds one after another, 0.3 to 1.6 s
  each (Studios paired, their days, their Performers, 12 Studios at a time, for two pages of ThePornDB's); then 15.5 s with 24 requests, 19 of
  them for Studios' days, most read a second time, since a page not checked whole was forgotten; then 29 s, 15.7 s of it one request for Studio logos. The first
  write of a new search's 100 StashDB Scenes took 3 to 5 s there (SQLite's one writer).
- **`studioScenesOn`** took the place of `studioScenesFrom`: a Studio's day is one alias of a request (stash-box sets no complexity
  limit). Read from the oldest day on, 25 Scenes of one Studio months apart were 25 requests in a row, and with StashDB slow no ask ever got through.
  `performersByName` takes several names, and linked Performers are asked by id together.
- **`AskRecord.underWay`** (new, optional) holds what of a page is settled. `withPage` writes it for a request and for Background work alike,
  each from a fresh read. `openAsks` leaves out an ask a Viewer's request is fetching.
- **`LookupAdapter.searchBy`**, `boundedBy(…, most)` and `CHECKS_AN_ANSWER` are the limits. StashDB's own part of a search keeps its time.
- **StashDB's Tag list** (30 pages) is read six pages at once, and a Viewer's keep takes one of any age rather than wait.
- **Simulated** at 450 ms a round (`SEARCH_TIMES=1 node --test test/theporndb-search-time.test.ts` prints each search): 50 new Studios 13.9 s and 136
  requests before, 6.8 s and 38 after; one Studio's 50 days 13.9 s with 30 rows, now 4.5 s with 40.
- **After a review of the first build:** Background work and a Viewer on one search counted Scenes twice (37 for a page of 25), so
  `underWay.shown` holds ids and `withPage` joins them. The limit was for each ask, 40 checks for a search with 20 Studios named; it is one count
  handed to every reader. Performers not asked about in time stayed unpaired for good (the build before did it too): `stashDbPerformersOf` says
  who, and Background work keeps their Scenes again (`AskRecord.unpaired`, new and optional), apart from the page's own count: leaving
  them unsettled stopped a search at 30 of 50 Scenes when StashDB failed on one Performer. It tries three times, and an ask StashDB's failure
  stops goes behind the others (`putOffAt`), where the oldest one blocked them all. A list's page past the ten Background work fetches is finished by it too. Tag ids are asked in the
  logos' own `fetchMany` call: Ether's calls block the guest, so one started a tick later would wait for the logos all the same.
- No kind item field or manifest permission added.
## #163 Set-up finishes for each app, and Status in plain words (2026-12-25)

- **Steps 5 and 6** (`status/setup.ts`): Vela's Play comes from Ether's watch events; Kodi reports none, so its Play is the Scene its
  FindScene asked for (`kodiAsked`) that `resolve` then gave sources for (`kodiHanded`). No new permission or kind field.
- **Plain failures** (`plain-failure.ts`): the one place an error becomes words, for the Owner (`plainFailure`, `plainCaught`) and for a Viewer
  (`viewerWords`). The error in full is on Diagnostics (a sync's) or in the add-on's log.
- **Health says no age:** Ether stores a changed reason again, and it asks each minute; the Status page says how long ago.
- **`importFromYear` has no `minimum`:** Ether checks bounds on every save, a hidden field's too, so a stored 0 would block saving anything
  else. The lowest year is refused in `/ether/configure`, and a stored 0 is told, not changed.
- **Links** (`status/view.ts`, `PLACES`): a table's link cell, as a page of Ether's has no other link; each page ends with the other two.
- **The Merge run's counters** (`Pass.read`, `found`) are optional: a run begun without them carries on and gives no number.
- **Run timings** left the Background work line for Diagnostics ("Last call of the run under way").
- **Kept:** the Background tasks' names, which the guide and Ether's jobs card use; each has `does` beside it instead.
- **From a real install** (a second commit): a refused key stops the build step until its source accepts one (`buildRefused`); how long a
  build takes goes by the Scope (`buildTime`); Scenes in Ether with ThePornDB alone is Ether's own tally, as its sync counts hourly; a
  `key_rejected` sync error is no reason once the key is accepted.
- **The sources step asks Ether's listing** on Status, in Test and in the wizard alike (`indexersListed`), only until set-up is finished. An
  indexer listed that has answered nothing yet is said in the wizard, and does not hold the step.
- **A sync a refused key stopped** (`status/stopped-sync.ts`): a test that turns the answer to accepted writes Run now's press for it, so it does
  not wait out the 15 minutes. A test cannot start a job (only an action answers one), so Background work takes the press at its next
  call, 2 minutes after it at the earliest, or at its next schedule call. ThePornDB's days keep no error of their own: a failed pause while the token was refused stands for it.
- **`finished` is also written by the Status page and Test** (`noteFinished`): the record alone does not hold Ether's listing, nor a refused key's removal.
- **ThePornDB alone with its days at 0:** step 3 is open in the wizard too, until a Studio is imported.
- **`progressLine` drops the task's name** from the start of the task's own words.
- **Seams:** the add-on's routes through `handle`; `test/setup-agrees`, `setup-any-app`, `plain-words`, `page-links`, `theporndb-merge`.
## #175 Performers by fewest Scenes opens empty (2026-12-25)

- **Found:** the search by halves for the first Performer with a Scene needs about 12 StashDB requests; when 8 s ran out it kept
  only its lower bound and answered no rows, and the next pages read on from there one StashDB page at a time. With several genders
  listed there was no search at all, so every page read 40 StashDB pages of Performers with no Scene.
- **Built** (`stash/list-places.ts`): both bounds are kept (`Places.some`), also when a request fails, and the next request goes on by halves,
  from places kept before this too. Begun again after 10 minutes it looks first where the start was (3 requests, not 12).
  `leftOutFirst` is now a test on a row, so genders left out all through the list do not matter.
- **Seam:** `rowsFrom` answers `unfinished` when time or batches ran out before the page's first row; `answeredPage` turns that into
  `PageNotFoundYet`, a GraphQL error (`PAGE_NOT_FOUND_YET`). Performers, Studios and Tags from StashDB use it.
- **Decided:** ThePornDB's lists do not: they never answer an error (`theporndb-directory.ts`, "Never an error").
- **Left:** the first ask on a slow StashDB still takes its 8 s and then says so. No kind item field or manifest permission added.
## #162 Lists by a Viewer's history, random order, home counts (2026-12-25)

- **`by-ids.ts`** (`pageAmong`, `countAmong`): Scenes by id in parts of Ether's 256, put together here in the list's sort. A plan says
  `among` (only these) or `without` (left out) when its ids do not fit; shorter lists go as before. `LeftOut` (`paging.ts`) drops the latter from every route's pages and count.
- **`ViewerState.history`** joins Ether's plays and ratings to the add-on's records. Ether lists no played Scenes, so one rated only in
  Ether's apps is known only where an event or the sweep named it.
- **`ListTooLong`** refuses a list that would outlast `answerBy`; "Date added" over ids in parts goes by release date, as Ether's items carry no added date.
- **Random:** a first page of one Scene has a seed of its own (StashFlow's button); `random` paged through keeps the hour's. A filtered list
  is read once an instance (`shuffles`) up to `SHUFFLE_ALL_UPTO`, now 3,000; a longer one is drawn from four dates. Leaving out hidden Scenes is no filter (`onlyLeavesOut`).
- **`GetStats`** reads only the fields asked (`fieldsAsked`). New KV: `stash/sizes`, StashDB's sizes for a day. `visibleScenes` is the count of Scenes everywhere.
- **Live, 16,179 Scenes:** 250 ids counted 46 to 132 ms, 40 rows of them 56 to 98 ms, all 250 rows 200 to 290 ms; 1,000 rows of a Tag 0.48 s.
- **Scenes left out are often the newest, in one run.** So a list with a `LeftOut` reads on in ever larger batches until its page is full,
  and `answerBy` ends it with `ListTooLong` (`inTime`), never with a short page. Random jumps are not used where most of a list is left out.
- **More names than 256** (`scenesWithAny`, the Favourite Performers filter): their Scenes are read whole and named as the history's are. Parts
  cannot be counted apart, a Scene may have Performers of two; so a list of about 10,000 Scenes or more may be refused
  (live: 256 Performers' first 1,000 rows took 0.6 to 1.3 s).
- **Beside up to 256 names** Ether is asked by name, as before. When those leave few ids a browse (200 Favourites and 1,000 plays), the
  history's Scenes are asked without the names and checked here (`forParts`): the cost is the history's, never all the Favourites' Scenes.
- **The age sort's buckets** (two Featured genders) leave out every age before them, too many values beside about 135 names or more: a page that
  reaches such a bucket is read by the names' Scenes (`byNames`), so it can be refused where the first pages are not.
- **Trending** that does not fit beside the names goes in parts too, where it was cut; it still lists 256 at most. A Performer's name matches here as Ether folds it.
- **A text search** reaches 1,000 Scenes and has no cursor: with all of them played, "never played" says the list is too long.
  When its rows are full, the played among them are left out by Ether in a second search (`textRows`).
- **Home counts are the whole history,** not what is listed now: a play of a Scene since hidden or removed happened. StashDB's sizes wait 3 s at
  most, and after a failure the old ones stand 10 minutes.
- **Left:** two O-counts sent at once by one Viewer can lose one.

## #167 One Scene a source always fails, or a changed filter, never stops or outlives a run (2026-12-25)

- **`theporndb/left-out.ts`**: `leaveOut` (an item) and `leaveOutPage` (a page, else its whole list) are called where a request threw; they
  answer "out", the step that tries again, or null (throw it on: an outage). The other request is `getNow`'s, a different item each minute. One key a task,
  `theporndb/left-out/<merge|sync|history|window>`, so no two tasks write one. Diagnostics reads only those that exist.
- **The Merge** (`fetchedAgain`, `retryLeftOut`): a run that left something out covers no note (`coveredTo` -1). `mayBeTwin` holds back, in the run and after each daily check
  (`noticedStep`), what an unread Scene may be the twin of by title or day; such a note is written anew, so it is looked at once a day.
- **A page of a history** is read again by the last day read before it, not by its number, which new Scenes move.
- **The sync's position is a stream's own when behind** (`SyncState.behind`, `Run.since`), for one more read, then passed over (`endOfStream`,
  `walkDaysAgain`). A first build fetched samples to tell the list's order; one sample that always failed stopped the sync, and a list newest
  first was read whole every day for ever, so it went. The published API (`/specs`, read 2026-12-25) gives `/changes` an `id` and `uuid`
  only and no order; its real order was not measured (it needs the token).
- **Widened choices** are read as a walk is opened (`withFiltersNow`, `withChoicesNow`), not at the settings save, so a restart loses none.
  Data from before has no `with`: adopted without a walk.
- **Box 3 is the removal's** (`judge`, `hasNameLeftOut`), not a walk of the whole of StashDB: the due list gives each Viewer's sweep its day, and
  its pages mark who is listed for a name left out and since when: an earlier day's list alone had named a Scene for its age.
  Touched keeps a Scene as in any pass. The catalogue's own walk, within the days or from a year on, still removes a played one, as before.

## #168 Walks at the pace allowed, and a Merge run that asks about few (2026-12-25)

- **`untilNextTurn`** (`theporndb/client.ts`) is what a step that asked ThePornDB something answers as `continueInMs`, in every walk. It was
  a whole gap from the step's end, which left a turn in four unused but also let the tasks refused meanwhile go first. Ready at the same moment, the task
  in hand took every turn, so it now comes a second after its turn while the pace refused anyone in the last two gaps (`theporndb/pace-refused`).
  It is never under a second: with steps of 3 s or more a walk was always ready, and a level-3 task that asks ThePornDB nothing got no step.
- **The Merge run** (`whomToAsk`, `merge.ts`): `Pass.page` holds the Scenes of the page read back still to be asked about, and those waiting for their
  Studio's pairing; absent in a run begun before, which carries on from its `cursor`. A Scene is left out only by Studio and day.
- **`theporndb/merge/outdated`:** a held Scene StashDB holds is not kept again when ThePornDB changes it, so its item can have an old Studio or day, and the
  run would miss a twin's second proposer. The sync notes it (`outdated.ts`); the note goes when a fetch finds them agreeing, the sync keeps the
  Scene again, or it is removed or Merged. The value is the run that asked last, so one noted mid-run is still asked about.
- **The look** (`Pass.phase` `look`, `lookStep`), before the merge phase: every noted Scene not asked about in this run, then every held Scene
  with the title of a twin found (`theporndb/merge/titles/<n>`, gone at its end), read again until a reading finds no new twin. With edits nothing
  noted, no Merge the old code refused was made: over eight Catalogues of 500, 123 wrong Merges without the look, none with it, for 123 requests
  more (2,349, the old code 4,000). 130 of the old code's 1,028 were not made: an un-noted Scene alone with its twin is found by nobody and stays
  shown twice. One whose title changed un-noted as well as its Studio or day is not counted against another's Merge.
- **With #167's left-out Scenes:** one ThePornDB fails on, as the run asks or as it looks, leaves `Pass.page` and goes into `Pass.look.asked`, and
  holds back what #167's `mayBeTwin` says. The look also asks about those an earlier run or the sync left out (`unreadScenes`): their items are old and nothing
  noted them, and the run no longer asks about every Scene. The waits #167 added are `untilNextTurn`'s; its minute between tries stays.
- **Proof:** `src/testing/held-catalogue.ts` generates near-misses of each kind. `test/theporndb-merge-whom.test.ts` compares the Merges with the strict
  rule over every Scene; old code and new Merged the same: 728 of 4,000 (4,000 requests, now 1,771) and 1,071 of 6,000 (6,000, now 2,888).
- **The tie-breaker's evaluation** (`src/eval/`) is routed in the research build alone; `build.mjs` refuses it in the add-on's bundle (127 KB of cases).
- No kind item field or manifest permission added.

## #166 One module writes Scene items (2026-12-25)

- **Built:** `catalogue/write-scenes.ts`. `writeScenes` (a page) and `writeScene` (one, a refusal thrown) build items from a Catalogue source's answer;
  `rewriteHeld` writes the item Ether holds again in a new state. `sceneItem` is what the catalogue's walk (`job.ts`, `apply`) builds with: its batching
  stays its own. Local Scenes and Scenes being hidden are still written by their own modules, from items of their own.
- **Decided:** a ThePornDB Scene is built from ThePornDB's answer by its keep alone. Every later change starts from the item Ether holds, so StashDB's
  Performers and Tags stay with no read of the pairings (a KV read a Performer).
- **The held item is read by the writer itself, just before the write.** The first build took it from callers (`held`, `justRead`): the review showed a
  Merge or a pairing landing in between undone by it. It costs an item read, and for ThePornDB a KV read of the Merges, for each change of Available.
- **A Scene Ether does not write in time** is listed (`catalogue/late-writes`, at most 200) and its walk goes on; the task "Scenes to save again" keeps it on
  its own 1, 4 and 12 hours apart, then gives it up. A page is held, and no try counted, while Ether writes nothing: asked by writing another held Scene, read again just before, as
  it is, its `etag` the same time spelled otherwise, as Ether skips a write that changes nothing. An item of our own for that could stay and be seen.
  In an empty Catalogue there is no other Scene to ask by, so a page is held a day at most. The catalogue's walk has its own rule for a Scene written late, unchanged. The list keeps
  which of ThePornDB's lists a Scene is on, as a new JAV title has no item to say it; a Scene the removal takes leaves the list.
- **An item in hand is written when Ether holds none** and the Scene became Available: trending Scenes Prepared ahead enter the Catalogue so.
- **The feed's creator-site Scene** was written before its keep, and stayed when the keep left it out. It is now written once, by the keep; one whose keep
  failed after its Release was stored is kept by the next try, which finds the Release and no item.
- **Moved:** `CatalogueState`, `readState`, `emptyState`, `Run`, `Task` to `catalogue/state.ts`; `asJobHost`, `ADAPTER_ONLY` to `job-host.ts`; `kindsOf` to `catalogue/kind.ts`.
## #186 Faults a run of the whole add-on found (2026-12-25)

- **Replies to Ether** (`forEther`, `plugin.ts`): every `/ether/` route's JSON leaves as an object. A list of the routes Ether parses
  (`PARSED_BY_ETHER`) had missed, one after another: schedules and events (until 2026-11-22 the hourly sync never started from its schedule), configure (#196: every
  save a 500 on Ether v0.4.1), and health, since v1.0.0: `CheckHealth` drops a string without an error and shows Healthy. A kind's resolve had
  failed so on v0.3.16. `test/plugin.test.ts` asks each route.
- **A list scrolled** (`stash/scroll.ts`, `stash/scroll/<hex>`): a search, and a Studio's, Performer's or Tag's page not newest first, while a source is
  asked for it. The first build counted from the top past what was shown: a page asked again lost Scenes, and nothing past 4,000 was reached. Now each
  page's ids are kept: asked again it answers them, any other page goes on from the one before it (cursors kept under the scroll's id, not the library's
  stamp), and at the end comes what Ether added since page 1 (`scenesCame`, within the list's own filter, its `added:asc` order from a cursor of our own). Text searches
  are read from the top, at most 1,000. The last two scrolls are kept, for page 1 asked again meanwhile. No request more to a source.
  Seams: `test/search-scroll.test.ts` (the three ways a list is paged), `test/lookups.test.ts` (each source, list and order).
- **A search's count** while the source has more: ThePornDB's total under its 10,000 cap, else one more than shown. StashDB's counts any Scene with one of the words, so it is not used.
- **`lookups/widened-at`** (`lookups/widened.ts`): a settings save that lets more in ends the day every stored answer stands. A save that lets less in, or changes the Scope's dates alone, does not.
- **`trending`** alone is not asked of a source, and without a trending list kept it is searched in titles, not read for names.
- **Requests a day:** 84 measured for a new day, JAV titles and movies on; 155 is a day a month old (ADR-0008).
- No kind item field or manifest permission added.
## #174 Random order reaches every Scene (2026-12-25)

- **`places.ts`:** the Scene counts keep up to 32,768 Scenes as places in date order, taken by a hash of the id, so at one rate whatever the date.
  KV `counts/live/places`, 0.45 MB for 16,000 Scenes, 0.9 MB at most. `TALLY_VERSION` 5: a tally in use is recounted once; until then a random order
  of more than 3,000 Scenes holds the newest 3,000.
- **`stretches.ts`** cuts the library, or the dates a list asks, at them; **`spreadPage`** (`paging.ts`) reads the stretches whole in seeded order: each
  Scene once, by construction, even when Scenes came or went since the count. It replaces the jumps to random dates, weighted by year: on live's
  16,237 Scenes those reached 5,712, and beside "never played" 2,330 of 3,000.
- **Which lists:** the library, and any of more than 3,000 Scenes that keeps `SPREAD_MIN_SHARE` (one in 60, so that one in 50 always does) of the
  library or of its dates. A range of dates is sized by the places in it, not by the years' counts. A filter the counts say nothing of is counted by
  Ether, unless a trial of 80 Scenes says it holds over 20,000: the trial alone cut 4,000 of 16,000 Scenes 8 times in 25, and one in 50 of 500,000 11
  times in 12; now none of either. By age Ether is asked no total: 640 Scenes are tried and one in 120 is enough (20 of 20 libraries whole at one in 50).
- **While it is scrolled** a list keeps the length its stretches were cut to (`Remembered.step`), also from one play to the next: cut anew for a count one
  Scene higher, all its positions meant other Scenes (914 repeats in 16,000).
  "Never played" is cut for itself, not as the library under the same seed was: with 15,500 of 16,000 played a page took up to 199 browses, not 67.
- **A count Ether fails to give** is asked once while the library is unchanged, noted beforehand in a library of over 20,000 Scenes; the trial's guess
  stands in. Whether to try first goes by the library's size and the rows Ether would read, not by what a Viewer's Rules leave.
- **Refused for time**, a page keeps the lots it read (`Remembered.sofar`, in the one write a request has), and goes on from there when asked again.
- **`promoteTally`** drops what was counted only once the meta record names it in use, and the job no longer stores a last lot before it: one stopped at
  any write is done again whole, or leaves a tally that is counted again.
- **A Rule** is allowed for by the Scenes the Viewer sees from one place to the next. An empty stretch says which after it are empty too.
- **Written:** a lot of places once as it is counted, all joined when they have grown by half, and at the end; none when a recount finds the same. An
  import of 500,000 Scenes writes 7.8 MB for them, the job's state included, where a list kept whole at every store wrote 396 MB. A sync writes none.
- **Cost of a first page of 40, in Ether:** 0.06 s on 16,000 Scenes, as before; on 500,000 0.11 s, before 0.06 (modelled from live's times a browse).
- **Left:** a page asked with none above it remembered starts about where it would, so beside plays or a filter it can share Scenes with its
  neighbours; a Scene played while scrolling can bring a few up again.

## #189 The Merge run passes a Scene that cannot be written; random order on a list still fetched (2026-12-25)

- **Merge** (`theporndb/merge.ts`): `mergeIntoStashDB` writes the StashDB Scene first, by `writeScenes` (#186's rule for late and refused Scenes, its
  list and task included), and throws `TwinNotWritten` when Ether did not take it. It had moved the Local file and Releases before the write, so a run stopped there
  left them on a Scene Ether did not hold. `WriteOptions.available` says what is about to be the Scene's. `orNoted` notes the failed Merge with its `tries`
  on the note a daily check already covers (`theporndb/merge/candidate/<id>`, a new optional field), so no second schedule; `noteTwin` keeps the tries when the sync
  or a check finds the twin again. `failsAlone` asks StashDB for another twin before a failure counts. `mergeStep` saves its cursor after each Merge.
- **The look** gives a twin StashDB fails on its proposer's title; only a run begun before titles were kept asks for them.
- **Random order** (`stash/scroll.ts`, `mayShift`): scrolled like any order. `drawn` (`paging.ts`) orders a growing list by a hash of seed and id, so a Scene that
  comes moves the others by one place; at the end `scenesCame` starts from the first Scene ever added, not from page 1, so the 3,000 a shuffle holds, or a new seed
  each hour, lose none. A list no source is asked for keeps `shuffle` and its reads. The Random Scene button (`random`, one Scene) is not a scroll.
- **A Merge while scrolling:** the Merge log's pairs since the scroll began (`mergesSince`); nothing new is stored in a scroll.
- **No one item holds a step:** a Merged Scene Ether does not hide is kept in `theporndb/merge/unhidden` and tried by the daily checks (`hideAgain`), `HELD_KEY` staying
  till then. `holdsOr` is how the run asks `stashDbHolds`: on a failure each Studio's day by itself, the failing one left out by `leaveOut` (`STASHDB_FAILING`), which
  `mayBeTwin` then minds. Its list is cleared once both sources answered, no longer by ThePornDB's answer alone.
- **The review's five** (test names in `theporndb-merge`, `theporndb-left-out`, `local-store-stopped`): a Merge is noted in `unhidden` before it is Merged, so a stop
  before the hiding is made good by the daily check. A note given up is never rewritten when its twin is found again (that had begun its 30 days anew each time), and one whose
  Studio's pairing is over a week old is paired anew (`askAgain`) and tried after the next check, not dropped. `holdsOr`'s asking by day moved to `stashdb-failing.ts`: a keep
  and the sync use it too, and after three tries import the day's Scenes without StashDB's answer, listed with the Merge's left-out ones, which ask again daily. The cap of 100
  counts Studios there (`Asked.group`), 1,000 Scenes in all; such a Scene holds back a Merge of its day only for its own Studio. `LocalFileStore.put` tells the new Scene
  before the record is written and the old one after. A run started by itself saves its pass at once: with a Scene left out before it, it had begun again at every step.
- **Left:** a list newest first remembers no pages, so there a twin of the
  same day can still show after its Merge.
- No kind item field or manifest permission added.

## #190 One failed read never wipes the set-up record; random order in a module of its own (2026-12-25)

- **Set-up record** (`status/setup.ts`): `noteFinished`, `kodiAsked` and `kodiHanded` change it through `setupKept.change`, whose read throws; they had read it leniently
  and stored it whole, so one failed read left a record of one event. `readSetup` is for what is shown alone.
- **Ether's time-out** (`ether-error.ts`, a leaf): `isTimeout` for one host call past its own time (a Scene written late, a batch cut smaller), `tookTooLong` for the words an
  Owner or Viewer reads, which also takes the whole request's end and SQLite's writer held by another write. Neither of those lists a Scene as late: nothing can be written
  after the first, and the second says nothing of the Scene. New to `isTimeout`: PostgreSQL's `canceling statement due to user request`, SQLite's `interrupted (9)`, Go's
  rolled-back transaction. The texts are in `upstream/contract.md`. `reasonOf` is the one reader of an error's text there (`errorText` is gone).
- **`stash/paging.ts` in four, a move alone:** `random-scenes.ts` (a random order: `randomPage`, which also answers a list no random order can be had of in time, from the
  newest-first page it is handed; `drawn`, `randomSeed`), `estimates.ts` (how many Scenes a list holds), `scene-browse.ts` (Ether's browse, its cursors and bounds, the
  Scenes left out here), and the pages themselves. Random order reads through the second and third, so those had to leave `paging.ts` too, or the two would import each other.
- **Leaf modules:** `making-room.ts` (`putMakingRoom`, `trim`) and `plugin-id.ts` (`PLUGIN_ID`), so that `kv-records.ts` imports no Play; `AgesAsked` is in `host.ts`, beside the
  query that carries it. Import cycles, the modules in the largest: 14 before, `kv-records.ts` among them, and 5 after, without it; type-only imports counted, 126 and 92.
- **`sameOnEveryRoute` runs two more routes:** "never played" by a Viewer with 300 played Scenes that would pass the filter (more than one browse can leave out), and the list
  scrolled three Scenes a page. Neither found a fault. Seen to fail with the Scenes left out let through, and with a page of a scroll skipped.
- **One name, one thing:** `list-places.ts` has `ListPlaces` and `keptSoFar`, `stretches.ts` `isAtOrPast`, `by-ids.ts` `comparatorOf`, `random-scenes.ts` `stretchOrder`;
  `Places` is `places.ts`'s and `orderOf` `search-orders.ts`'s.

## #191 Lists never end early; the Scene counts with ThePornDB alone (2026-12-25)

- **A remembered end is let go.** With no library stamp (`stash/paging.ts`), a page past the end, or short, goes by Ether's count of the list as it is now
  (`pageByCount`); with one, an empty later page asks whether Ether's count is still the stamp's. The page a list ended on is read again by its cursor in place of by its
  Scenes, one read as before. A page past the end costs one count. Pages go by offset, as Stash's do: Scenes that come before the place read may show some again.
- **What a list remembers goes when a Scene is written or removed** (`catalogue/scene-writes.ts`, which every such write goes through): the stamp has a mark beside Ether's count and
  StashDB's last sync, neither of which moves when one Scene comes as another goes. At most one write of 13 bytes in five minutes an instance, and one KV read a minute for each Viewer.
  A list is behind by a minute after the first change, and by up to five more for those that follow it. A step killed by Ether before its mark leaves it to the next write.
- **The places a list reached outlast the mark** (`recallPlaces`, `stash/positions.ts`): a page ends on a cursor of its last Scene's sort value and ref (`afterScene`,
  `stash/paging.ts`), not on how many come before, so a Scene that leaves, moves or comes there costs no other its turn. By **Date added** a walked list still counts: Ether gives no added
  time with a Scene, so one that leaves the stretch just read hides another until page 1 is asked. The remembered end, the count and the remembered Scenes go. The mark moves about once in five minutes while Scenes are written; the first page asked after it, at 25 a page, takes 2 browses however deep
  (page 5, 25, 60 or 100; a browse is about 0.35 s), and one past the end 4 or 5, or 7 where Ether is asked no total (`test/deep-pages.test.ts`). Page 1 starts the list afresh. A page with no
  place near it reads up to there 1,000 Scenes a browse where Ether answers the list; a walked list is read page by page, its places saved every 5, so a page refused goes on when asked again.
  A walked list by age shows past its end nothing that came above the places reached, until page 1 is asked.
- **Every random order is a scroll** (`mayScroll`): what each page showed is kept, so Scenes that come, or a recount that cuts the order anew, repeat and lose none, and what
  came is shown at the end. It costs a few KV reads and writes a page, of up to 24 bytes for each Scene shown so far (20,000 at most), and no browse until the Catalogue changed. A
  page asked before those above it goes by about where it is, as before.
- **A scroll goes on without its source** (`wasScrolled`): one KV read a page, only where a source that would be asked cannot be.
- **The Scene counts task** (`stash/recount-task.ts`): wanted with ThePornDB's token where StashDB's sync has not the counts in hand (`stashDbCounts`): no key, card off, not
  built, no Scope, or failing for three hours with no success between (`lastError.since`), its first build too. Both go by the one record in `counts/meta`. The task drops a
  build's own tally as it takes over; a build carried on begins another, and a sync adds only what it brings after a recount that ended meanwhile (`Run.tally.live`, `next`).
  With neither key nothing is counted. A Catalogue that has doubled is recounted at once. The Status page lists the task with StashDB's key saved only once it has run (`Task.unlessSaved`).
- **Status** takes Scenes in Ether from Ether itself until a sync of StashDB's has counted them, and again once its key is removed; and the summary says Scenes are being imported until a sync finished, counted or not.
- **A Local file moved between Scenes:** which Scenes have a file is read from the index and borne out by the file's record, so an entry left by a stop marks nothing; the scan
  notes the Scene a file leaves before it writes the record (`noteLeaving`), and the next scan's end writes that Scene again or takes it out. `store.ts`'s write order is #189's.
- **Text:** Ether cuts a page's title and description together, so the descriptions were shortened; its "From community.…" pill beside them is Ether's.
- No kind item field or manifest permission added.

## #196 The last test's small faults (2026-12-25)

- **Scenes in Ether** (`countsForPage`, `theporndb/catalogue-counts.ts`, for Status and Test): Ether's tally at each opening, two items by key and a sum over
  `plugin_item_tally`'s row a level (Ether's source, v0.4.2-beta.10; not timed). `scenesInEther` stands in when Ether does not answer. Looked up by Viewers says when it was counted.
- **A new search that answered 0, then 2:** with both keys the sources are asked in turn (#63), as the guest's calls block and ThePornDB's keep needs StashDB's Scenes held.
  StashDB's part took about 4.7 s; #176 ends ThePornDB's 6.5 s after Ether took the search, and no request goes in the last 3 s of that, so ThePornDB was never asked (requests +0) and
  the ask was left to Background work. Nothing wrong was remembered: asked again, it asked ThePornDB.
- **Mended** in `answerInRequest`: a first page with under 3 s left to fetch in (`SHORT_ASK_MS`) that nothing held answers (`Held.none`) gets until 11 s (`searchBy`, `empty`). Read
  only then, as reading a search can ask StashDB about its words. The question to the language model (`learnInline`) now ends by the answer's time too: 8 s more after an 11 s search would pass StashFlow's 15 s.
- **Left:** a StashDB part of over 8 s still leaves ThePornDB unasked, and a ThePornDB request that fails or takes over 4 s is not sent again in the same answer.
- **The 11,381 writes of that search** are SQL statements, not Scenes (`QueryStats.Writes`): one search page of at most 100 Scenes, each written once (tested). On SQLite Ether sends for a new
  item one statement each for the item, its search text, every field value (about 50 a Scene, 22 of them Tags) and its pictures, then two for each distinct value in the chunk of 8 or fewer (the
  counts by level and in all) and two for each Performer. Modelled on 100 of the test's Scenes: 12,800 (chunks of 8) to 17,500 (of 1), so 11,381 is some 65 to 90 Scenes. An unchanged Scene costs no such write.
- No kind item field or manifest permission added.

## #198 A Studio StashDB names with its web ending (2026-12-25)

- **The name** (`ofTheName`, `theporndb/studio-pairs.ts`): the exact name first; only where the source searched has none, a StashDB name or alias less its web ending
  (`withoutWebEnding`, `matching/fold-name.ts`, which a movie's search uses too). `rule-f.ts` keeps its own forms: it reads release names with the dot gone.
  With the address agreeing it is a full pairing; at another address, or with none at ThePornDB, `nameOnly`. StashDB's further pages are still read until one of the exact name is found.
- **Run now** on "ThePornDB Scenes into StashDB" (`Pass.asksAgain`, `HowAsked.noneSince`) asks again about each Studio paired with none before the run began. Other runs and all else keep "none" a week.
  Cost: one ThePornDB request a Studio at the pace (3 s apart) and one to three to StashDB. On live 485 Studios, so about 25 minutes more.
- **Checked** on live's held Scenes, read-only, old code against new: 112 more Merges, none lost, one Studio pair more, titles, days, Performers and known lengths all agreeing.
- **Left:** a Favourite StashDB Studio's twin is searched on ThePornDB by StashDB's name, ending and all; whether ThePornDB's search finds the shorter name so was not measured.
## #199 A new search's first answer (2026-12-25)

- **The longer wait** (11 s, #196's) is for few Scenes too: under `GOOD_RESULTS` (10) when ThePornDB would not be asked at all, or a page not full when it can be asked in time.
  Decided once before asking (`answerInRequest`); it ends early when the page is full (`full`).
- **883 beside 18 rows** was ThePornDB's `meta.total` for the search (`countWhileAdding`), whose search is loose, so it can count Scenes that never answer. The page was short because the
  time or the 36 checks ran out, or because Scenes without the words counted as covering it (`covered`). StashFlow asks no page after a short one (`_hasMore`, `list_pagination.dart`) and shows no count
  in its lists; Kodi's add-on asks for everything at once; Vela reads Ether's library. The count falls to what is held once ThePornDB's pages end, or one has no Scene that answers (`AskRecord.dry`).
- **Only Scenes that may answer the words** are checked with StashDB and written in the request (`stash/search-words.ts`, `SearchWords.answers`); the others are `PageKept.later`, kept by Background work
  at one more request for the page. The words are read once, StashDB asked for them in the same call as its search (`beside`).
- **Names StashDB's Scenes state** (Tag ids, names) are kept as they are fetched (`noteNamesOf`), so a Tag's page asks for neither: one round less.
- **Measured on fakes** (StashDB's search 1.2 s, a round 0.45 s, 35 ms a Scene written; before, then after): two words, none right: 11.0 s and 35 StashDB requests, 1.7 s and 2. Three right on
  StashDB alone: 5.6 s, 2.2 s. StashDB's search at 4.7 s: 3 Scenes in 9.1 s, 18 in 9.4 s. A Tag of 801 by title, 1.5 s a round: 8.0 s and 4 requests, 6.5 s and 2; 3.5 s of it writes 100 Scenes.
- **One owner of Ether's text rule** (`searchTokens`, `textMatches`, `mayMatch`, `stash/browse-match.ts`): words split at every sign, as `tokenizeSearchQuery` does (same tokens as its Go for a letter, any one
  character of the first two planes, a letter: 129,000 strings). A Scene is put off only when it lacks a word that names nothing alone or beside its neighbours, by its own names, their aliases and StashDB's known names for them.
- **A repeat settles** (`settledTo`, `passed`). Requests to StashDB + ThePornDB in 15 hourly asks, nothing in between, 8d82920 then now: a name with 9 Scenes 69+4, 67+3; a word beside a Performer's
  filter 70+4, 70+2; two words one in ten has 68+2 (5 Scenes shown), 16+5 (13). With Background work after each ask the last is 68+2, 75+7: more Scenes shown, and the pages read again for those put off.
- **A StashDB that hangs** is waited for 3 s a request once a search's usual time is over (`patientTo`): 7.0 s for the 3 Scenes held.
- **Scenes put off that left their page** are asked for by id: StashDB's six at once, ThePornDB's one a step (`UnpairedPage.moved`).
- **Left:** a word the language model learns in the same answer (`learnInline`) is not known when the Scenes are judged: those it would add come with Background work.
- **Left:** a page can still be short when StashDB is slow or its Studios are all new, and StashFlow then ends the list there until it is asked again; a settled one stays so for the day. Not run on an Ether.
- No kind item field or manifest permission added.

## #202 The first answer on a real Ether (2026-12-25)

- **Measured** on a throwaway Ether (v0.4.2-beta.10, SQLite, both keys) with each host call timed, five new two-word searches, 4.6 to 11.5 s: `kinds.upsert` 30 ms a Scene (3.0 to 3.4 s for
  100); ThePornDB's Studios, days and Performers checked with StashDB in two parts one after the other, 3.1 to 3.5 s and 20 to 26 requests; StashDB's search 1.4 to 2.3 s, then ThePornDB's
  0.6 s; the add-on's own work 0.5 to 0.8 s; browses 2 to 8 ms. The tests' costs are those now (`src/testing/real-costs.ts`): the fakes had left the writes out of most tests.
- **"garden hose" fell from 11 Scenes to 8** though none was lost: the 11 were StashDB's, titled so. The first ThePornDB Scenes with the Tag Garden made the search read as that Tag and "hose", which
  eight Scenes meet; 37 have both words. Now the words as typed follow a reading that names a Tag or a look beside other words and does not fill a page (`ScenePlan.typedToo`, `title-search.ts`).
  A Tag alone, a Performer or Studio beside Tags, and ages or years are read as before. Cost: one browse more, two on a later page.
- **8 of 145, 5 of 237:** the count was ThePornDB's while the page was short "for want of time" (`behind`, gone). A short page counts what is held.
- **Mended:** both searches in one call (`takingAlong`); StashDB's page written as far as the Viewer's page needs, and a word that names a Tag asked of the Scene (its text or that Tag) rather than
  let through; the page's Studios in one round (`studiosLike` takes several, five a request; `STUDIOS_A_KEEP` gone). A further page is not begun when one as long as the last would end too late.
- **Seconds, rows (ThePornDB's), StashDB + ThePornDB requests, before then after, the same database:** leopard heels 9.4, 5 of 300 (0), 23+1; 9.3, 29 of 29 (24), 11+1. camping tent 6.0, 11 (0), 3+0;
  9.1, 40 of 104 (39), 19+2. landlord's daughter 10.8, 12 of 34 (9), 29+1; 7.3, 14 of 14 (11), 12+2. velvet curtain 4.6, 8 (6), 11+1; 3.3, 8 (6), 8+1. The first three again: 0.2 s, the same rows, no request. The fifth, picnic blanket, had no requests left for an after.
  The first two ran before the words' check was made quicker (1.5 to 1.7 s of them, 0.15 to 0.25 s in the last two: `searchedWords`). "garden hose" now 37 of 37, "leather corset" 33 of 33.
- **After the review of c4b8040:** its "sure to show" went by names Ether does not index (aliases, credits, codes) and by any word's beginning, so "red dress" stopped at 20 rows of 40 where half of
  StashDB's 100 said Reddish or had the Tag Redhead. Now the Scenes Ether surely lists (`textMatches` over the names indexed) only go first, and the browse says when the page is full (`ViewersPage.short`):
  writing goes on until then or until none is left, and a page left full is asked for again once it lists fewer (`underWay.fullTo`). A few Scenes too many are written, ten at least a time.
- **Random worlds incomplete with Background work:** no Scene was lost for good, a Viewer's later ask got it. A search Background work had finished, then scrolled further and failing or out of checks,
  stayed finished for it. It is opened again, and StashDB's pages are read as far as a Viewer asked. Of 400 worlds none stayed incomplete; 13 needed one more round: in the four traced the last page fell in the ten seconds before an ask is tried again.
- A Studio's, Performer's or Tag's page that is not full counts what is held too (20 of 230 is 20 of 100). The fakes' browse finds text by Ether's own rule. `roundMs` is 500, derived from the after traces, not measured anew.
- **Left:** a later page of a search StashDB finds much for asks StashDB for the same 100 again.
- No kind item field or manifest permission added.

## #204 More product codes of ThePornDB's JAV titles (2026-12-25)

- Of 200 listed titles 98 had no code read and 2 had a part of one. Now 52 of the 100 are read, 48 are not.
  - Read: 18 with `AI` after the number, 4 with a piece's letter, 16 a part, 11 a split number, 2 a seven-letter label, 1 digits first.
  - Not read: 19 a number of one or two digits, 15 a shop's prefix (`h_-5rbc-164ai`, `h113sl-014ai`, `15ald-00730ai`), 8 a digit inside the label or a letter before the number, 6 a one-letter label.
- **A split number, not a part:** `SAVR-012-02` was taken for part 2 of SAVR-012. The label's titles of the same weeks run from 1146 to 1235, `PARATHD-046-09` stands beside 4535 and 4536, `DSVR-02-036` beside `3DSVR-2038`: ThePornDB dashed a number padded to five digits.
- **A part** (`JKSR751-06`) is two digits after a dash, in a release name too, unless a date follows; one digit there stays a disc of the whole.
- `C` after a title's number is not read (it marks subtitles). `codeSearches` pads only a plain code, so a release named by another shape costs one request.
- **Checked:** the fixture names and the names found for the 40 sampled codes, the 200 titles against each: 76 Matches before and after, none gained or lost. Every code found in those names, and live's StashDB codes, against each name: 1,590 kept; 37 gained, all the same number padded another way; 2 lost, both a date read as a code by the check itself.
- Seams: `test/product-code.test.ts` (new), `codeMatches`, the movies' JAV copies. No kind item field or manifest permission added.
- **Left:** `DSVR-2036` is not taken for `3DSVR-2036`; no date code or `FC2-PPV` was among the 200 (the second is read, date codes are not).
- **After the review of 84aed8e:** a split number is joined only where ThePornDB's `external_id` or title is read (`productCode`); it had been joined in StashDB's codes too, so `HB-01-005` Matched HB-1005 and not itself. In a Pack, a file's two-digit part is a piece of the whole title, as `-A` and `-CD1` are; a title that is a part takes only its own.
- **`AI` set apart is ambiguous** (`RMD-633 AI`: the remaster, an AI edit of the plain title, or a Performer's name in capitals), so both titles take such a name; a joined `RMD-633AI` is the AI title's alone. The feed looks the plain code up first, then the AI one, a request more under ThePornDB's usual pace. No name in the fixtures has `AI` there.

## #208 Lists scrolled to their end (2026-12-25)

- **Studio:** StashFlow sends `depth` null, so the list held the Studio's own Scenes while StashDB's pages and count are its sub-Studios' too. A Studio asked for brings them at any depth now; one left out still only with `depth`.
- **Tag:** page 1 needs two of ThePornDB's pages (forty Scenes a day) and its part ended before the second, so the list was `heldOnly`. "37 new of 40" on asking again was the right order, a consequence of that.
- **Search, three causes:** (1) the phrase searched is another name of one Tag, and #202 had the words as typed follow only a reading that does not fill *one* page, never a Tag alone: the list ended with that Tag's Scenes, with about 550 held that have the words. (2) Scenes counted as covering a page that are not on it (`later`, in place). (3) A page out of time went out short.
- **Now:** the words as typed follow on the page where the reading runs out (`fewRead`), by a phrase that is one Tag too, not by a single word (`cherry` stays the Tag). `FoundScenes.asTyped` says a list ends so; `Held.short` reads on only for such lists, else a Performer's name would be "not found yet" for as long as the sources find the words.
- **Why the tests passed:** no sub-Studios, no Tag with a page of Scenes a day on one source, no Studio of its own per search result, no phrase that is a Tag. All are worlds in `src/testing/both-sources.ts` now.
- **Real Ether, both keys, before then after:** Studio 3 pages and a jump to 2011, then 12 full pages in order, 480 Scenes, none twice. Tag: ThePornDB on page 1 only, then 37 to 39 of each 40 on 5 pages, none twice; page 1 7.3 s then 9.5 s; later pages 0.6 to 7.8 s and 1 or 2 StashDB requests, then 7 to 13 s (two of four asked twice) and about 15.
- **Search on the real Ether:** run before cause 1 was known: no early end, but page 2 "not found yet" five times. With cause 1 mended, only replayed over that database, sources off: pages 1 to 4 full of 573. StashDB's allowance was spent.
- **Random worlds:** 400, none lost, doubled or wrong. Of about 3,900 pages 170 were "not found yet" with sources that answered, and came when asked again.
- **Left:** a Studio tile's `scene_count` is its own Scenes only. A search with other criteria may still end early. After page 1 is asked again Scenes of one day may stand in another order.
- No kind item field or manifest permission added.
- **After the review of 4dc1f0b:** one rule in place of the special cases. Each source has a frontier, the day down to which its Scenes are held without a gap; a page past the first shows only what is above the least far one, goes on from a day and not a place, and the list ends once each source has. `heldOnly`, `HeldDay`, `behind`, the remembered end and `lastDay` went.
- **Orders without a frontier** (a search, by title): read on until the page is listed full; the end only when each source ended. A phrase that is a Tag with more Scenes than Ether can leave out (256 values) now goes on with the words as typed.
- **The proof is a walk over random worlds** (`test/list-walks.test.ts`; `WALKS=0-636` for more): six kinds of list, 636 worlds each, none wrong; five of the six kinds are red on 4dc1f0b with the six worlds of the usual run.
- **StashDB requests of a Tag's later page:** 25 Studio days and 13 Performers a request (10 and 6 before), and two of ThePornDB's pages checked together: 3 on average and 8 at most in the walks, from 15. The larger requests are not timed on the real StashDB yet.
- **Limits:** Ether's text search ends at 1,000 Scenes; a first page left short by slow sources ends the list until it is opened again; after a slow first page the second may begin with newer Scenes (6 of 636 Tag worlds); a source that stays down keeps later pages "not found yet"; a Studio's or Performer's list with another filter may still end early.
- **After the review of b85654f:** a source that refused still capped the pages by its old frontier, so with ThePornDB down after page 1 a Tag showed 40 of StashDB's 300. It now leaves the scroll (`takingPart`, `Scroll.out`), as does one that is slow for two asks in a row in which no source moved. It is asked last, when the others run out; two such asks in a row that get nothing end the list.
- **ThePornDB down (no answer, 401, 429, 503) from page 1, 2 or 4 of that Tag:** all 300 of StashDB's, 1 to 3 asks "not found yet"; the same 10 minutes and 26 hours later; once it answers, 500 in order.
- **StashDB down:** ThePornDB's new Scenes cannot be checked, so none is added; what is held is shown to its end. A Tag or Studio nothing is held of cannot be named then, and errs as before.
- **A search with a filter no source answers** says "not found yet" once a day at most on page 1. A failed request for 25 days or 13 Performers is asked once more in tens and sixes, and the rest of the answer keeps to those.
- **Walks again:** 636 worlds of each of the six kinds, and each with eight outages (either source, from page 1, 2 or 4 on, or pages 2 to 4): none wrong. A list a source left is opened again once it answers, and must then be whole and in order.
- **After the review of e7b0a63, a search by date:** StashDB answers by relevance and takes no order (`searchScenes`; `queryScenes`' text looks in titles alone), so its answer is read to its end before page 1, 1,000 Scenes at most with names and dates only (`stashdb/found.ts`, 4 pages in the first call, 6 in the next), and whole Scenes by id as the pages need them. ThePornDB takes `q` with `orderBy=recently_released` and gives it by date; the answer is checked for that and for its words, else it is read best first. A search has a frontier for each source now, as a Studio's list has.
- **Ether honours `sort` for a text search** (v0.4.2-beta.10, `resolveSearchOrder`); the fake had ignored it, so the walks could not assert a search's order. They do now.
- **ThePornDB's part of a search was dropped rightly, and ended wrongly:** none of the 25 on its first page had both words in what Ether indexes, and one such page was taken for its last. Now three in a row are.
- **`StudiosLike` was 5 Studios a request;** a real Tag's page has 25 to 40 Studios no page had before, the fake's had nine in all. Now 40 a request, both ThePornDB pages together. A large request ends after 3 s, and the smaller size is kept for a day.
- **Real Ether, the lists of the review, before then after:** search page 1 6.1 s then 11.9 s, dates rising 95 times in 6 pages then never in 4, ThePornDB's Scenes none then 128 of 160; Tag's later pages 9 to 14 StashDB requests then 6 or 7, median 7.1 s then 5.6 s.
- **Limits:** a search's first page takes about 12 s where StashDB finds 1,000 Scenes. When a source has no time left on page 1, page 2 begins above page 1's end, once. Scenes of a ThePornDB search read best first may come at the list's end. StashDB's Scenes past its best 1,000 are not listed.
- **Walks:** 636 worlds of each kind, plain and with eight outages, a search's order asserted: one fault, left. A filtered search whose sources are slow and refuse now and then passed over 9 held Scenes, there when it was opened again.
- **On live, big searches "took too long" from page 3 (72fc0bf):** the Owner requires women, and two in three of the Scenes ThePornDB finds have no such Performer as the add-on reads them, so one page of forty took five to seven of ThePornDB's pages, each a turn of the pace (3 s). On live 34 of them (102 s of turns) gave 210 Scenes for five pages. The throwaway had no gender required, which is why its runs passed. With live's What to import it failed alike: 6 pages, 3 "not found yet".
- **Where a page's 8 to 9 s went (its host calls timed):** requests and turns 5 to 6 s, the add-on's own work 1.4 to 1.9 s, writing Scenes 0.4 to 1 s, KV 0.1 to 0.4 s for 700 calls. Half the own work was one thing: a searched Tag's family read from all Tag names anew for each reading of the list (now once, `tagFamilyIn`).
- **Now:** ThePornDB is asked for Scenes with a required gender alone (`performer_genders[Female]=1`; measured: `Female` and `Male` are its words, `FEMALE` and a list are a 422; 2,580 found became 1,705), and up to four pages are read before StashDB is asked about them. Background work asks alike; it had read a dated search's pages in another order, and then each Scene by id.
- **The count:** ThePornDB's own (672) was of every Scene it finds, and at the list's end the count was of those kept (108). Now the sources' counts are taken down by the share kept so far, and added.
- **Real Ether after:** another big search, 6 pages, none "not found yet", 17 of ThePornDB's requests; opened again the same count. ThePornDB's allowance did not reach for three searches.
- **Left:** a Performer without a shared record has a gender under `extra`, which the add-on does not read, so their Scenes are left out where a gender is required: about a third of a search's.
- **A search opened again left Scenes out (a526bc5, and 72fc0bf on live):** Ether gives a plugin's text search best first whatever sort it asks (`adapterKindBrowse` passes neither sort nor cursor), against what was noted here before. A page was the best few hundred put by date, so which Scenes it had changed as more were kept; the first opening lacked some too. Now every Scene the search gives is read and sorted, days asked for by range past 1,000. The fake answers so too.
- **A second cause of the same:** once more than 1,000 held Scenes had the Tags a search names, the words' own Scenes were left out for good. The real search that failed had under 300, so it was the first cause.
- **A page asked again within 10 s** asked its source nothing, and counted as its second failure, which put ThePornDB out of the scroll. A later page is now asked for at once.
- **A filtered search's page went on Scenes the filter leaves out:** of the 800 ThePornDB finds for one search, 12 were long enough. ThePornDB's `duration` is that length to the second, so it is asked for the longest first; for a Tag, `tags[<n>]` beside `q`. Two `performer_genders` find either (800 for one, 828 for both). StashDB's search says each Scene's Tags and length, so only those that pass are asked for whole.
- **Real Ether after (another search, women required):** opened three times, 5 pages, none gone, the third the same as the second; opened first 11.3 s then 3.7 to 6.7 s, again 0.5 to 0.7 s. Filtered by length: 88 Scenes in 3 pages, 9.8, 0.9 and 1.5 s, where page 3 had not come. Beside Background work: 10.2, 4.3, 3.5 and 5.0 s. None "not found yet". By a Tag, 4 pages: 10.7, 9.2, 10.0 and 10.4 s, and beside Background work 11.3, 4.3, 6.1 and 4.4 s with one "not found yet"; opened again none gone. Page 1 had none or two of ThePornDB's Scenes, as the time ran out before they were checked, so page 2 began with newer ones; opened again all were in order.
- **A text search of more than 1,000 matches took up to 1,099 browses (5e931e6)** when the page needed near 1,000 of them (Kodi's `per_page: -1`, page 25 of 40): each narrowed the days by a few Scenes. `newestText` now takes five at most: the best 1,000 say how the days are spread, ranges of about 700 are asked for one after the other, and past five the best of the older ones follow in order. Three or four were enough for 1,050 to 60,000 matches; the fifth is for a range that held too many.
- **Cost:** a page reads up to 1,000 rows of a search with that many. A filtered search asks StashDB for its search again though the words alone were asked for. Sorts other than by date have the best 1,000 in their order.
- No kind item field or manifest permission added.

## #219 StashFlow v1.48.0 (2026-12-26)

- **It opens the Scenes beside the one playing** in real paused players (`PlaybackPreloader`), in place of 1.46's warm-up request (`StreamPrewarmer`). For a Scene not ready that was a whole Play nobody asked for. Nothing in the request tells it from a Viewer's Next, and a wrong guess would refuse a press, so the Scene's address decides: one not Available is listed at `stream.video` (`NOT_AVAILABLE_STREAM`, `stash/stash-scene.ts`), which StashFlow does not take for Direct (`streamSourceKind`) and so never opens ahead. It plays the same. An Available one keeps `stream`.
- **Not kept from the warm-up:** in 1.48 a next Scene that is not Available no longer joins Prepared ahead, as the app asks us nothing about it. Since Ether v0.4.1 that work reads saved results only, so it seldom made the Scene ready in time. The warm-up of 1.47 and older is answered as before, at either address.
- **`ids` on `FindPerformers` and `FindTags`** (a picker reads the ones already chosen, and drops from the filter what it does not find by the id it asked): each answered as its own page answers it, under the id asked, one at a time, as ThePornDB is asked. One whose source has no key now is left out; a source that fails fails the list, so the filter is not changed by it.
- **The feed is not covered:** `tiktok_scenes_view.dart` opens the next Scene whatever its address, as in 1.46, and nothing in its request says so. Scrolling it plays each next Scene. In the guide.
- **The versions menu** did nothing on Apply while `stream.video` played, as no entry had that kind (`_selected`). `sceneStreams` has one more entry for StashFlow, which the menu shows no row for.
- **Real StashFlow 1.48.0** (its debug build on an Android emulator, our adapter on a memory host, five-minute videos): with a Scene playing for 45 s, the next one, not Available, was never asked for; Next played it at `stream.video`; the one after it, Available, was opened ahead 1 s later, and Next then asked for nothing new. Its own repositories pass against the adapter (`compat/run-stashflow.sh`).
- **`ScenesDestroy`** is read-only, with the older `SceneDestroy`.
- **The compat test** follows StashFlow's moved files (`ServerProfile` is in `core/domain/entities`, the GraphQL client is `package:graphql`), so it no longer builds against 1.47.
- **Why no Claude session had adopted it:** the compat run of 2026-12-25 opened the pull request, then its Claude step ended at "Workflow initiated by non-human actor: github-actions". `ether-watch.yml` starts that run with its job's token, so its actor is always the bot. The step names it in `allowed_bots` now; `ether-watch.yml`'s own runs come from its schedule, whose actor is a person. It takes effect once on main, where the schedule runs.
## #211 The gender on a site's own Performer entry (2026-12-26)

- **One seam:** `performerGender` (`theporndb/source.ts`): the main profile's (`parent`, or a `/performers` record itself), also when empty; `extra.gender` only with no main profile. `genderOf` is private now. Every import, search, list and refresh reads Scenes through `sceneFromThePornDB`, so `keepScene`, the item's genders, `featured` and the Performers screens follow; `performerRow` (`stash/theporndb-directory.ts`) uses the same function.
- **Who they are is unchanged:** an entry has no birthday or link here, so its name, gender and `extra.birthday` alone pair it with nobody. As before, a Scene both sources surely hold pairs the Performers it names alike, and their pair is kept; more entries reach that rule now, as fewer Scenes are left out before it. Names alone (never gender) decide a Scene's Match and Merge.
- **`extra.birthday` is left.** ThePornDB's schema gives a main profile a `birthday_type` and `extra` none, so an estimate cannot be told. Read, it would let Youngest and Oldest age leave out Scenes now not judged, put numbers in the age fields Rules read, and as `identity.birthday` pair an entry with StashDB's Performer (the new test goes red). 104 of the 232 Scenes measured had one.
- **Side effects:** such a Performer is now a Featured Performer when their gender is listed, searched for among the first, and in "Genders with an unknown age", so an app's age filter, which wants every Featured age known, leaves their Scenes out.
- **How many more, an estimate from searches, not a day's releases:** 232 of 925 Scenes (25%) were left out in the issue's measurement, so a third more are kept. In the ten recorded searches (`tpdb-replay`, asked for women) 1,187 of 2,905 that had the words were left out (41%; 7% to 58% a search): a ceiling, as the recording kept neither those Scenes nor why. Creator sites count in both, and the days leave most of them out.
- **Scenes passed over** come in at a day's re-walk (7 and 30 days), by an ask older than a day, or by a Favourite starred again (its walk is forgotten when unstarred). No walk begins again for this by itself.
- The test world `leftOutSearchWorld` leaves its Scenes out by an empty main profile now. Test: `test/theporndb-own-entry.test.ts`.
- **Seven days of releases (2026-12-19 to 25), both rules on the same 22,038 Scenes**, a woman required, oldest age 39, creator sites "Only when looked up": 1,150 kept, not 1,124, so about 4 more a day; StashDB holds one of the 26 already. Before StashDB's own are taken out. On creator sites 10,352, not 6,376: about 570 more a day, kept only with creator sites "Everywhere", or as someone looks them up. So the searches' 25% to 41% are nearly all creator sites'.
- No kind item field or manifest permission added.

## #228 StashDB's walk into the Scene index, and everything held (2026-12-26)

- **The task** `scene-index` (`catalogue/index-task.ts`): every held item once (`kinds.items`, those the index has passed over), then StashDB's walk a page a step (level 3), with `SceneIndex.upkeep` before each page and hourly after. State: `scene-index/filled` (`index-state.ts`), which also has `indexAnswersLists`, the one question a list asks, and the Status row (`indexProgress`).
- **The walk misses nothing:** StashDB takes a page number, so an offset alone cannot overlap the page before. `overlapping` picks a page size up to a fifth smaller whose page begins at least a twentieth of a page early; the page must hold one of the last five ids of the one before, else the walk begins again, once. Scenes added or changed meanwhile come by the sync from the walk's start (`Run.indexSince`).
- **The sync** (`job.ts`) puts every changed Scene in the index before it writes the Catalogue's, whatever the Scope. A walk of every Scene (`full`) asks within the Scope, so it does not move the index's `since` on; the next ordinary sync starts from there. With 0 days to import a sync is never `full` now: there was no Scene to walk, and it would never have been the index's.
- **One place for item writes:** `scene-writes.ts` calls `index-writes.ts`. Give `upsertScenes` the Scenes the items were built from. An item alone changes only the marks of a row there is (`SceneIndex.mark`). StashDB's rows are the walk's from the first write, and outlive their item. An index that fails notes the ids (`scene-index/missed`) and the task puts them right.
- **Marks of a Scene the walk meets** come from the plugin's stores (Local files, Releases), as its item's do, held or not: Ether has no read of many items by id in a job.
- **The quota:** it stops when the index takes what Ether's durable quota leaves after 256 MiB, and goes on when there is room.
- A test of other tasks calls `indexFilled(host)` (`testing/work.ts`). Test: `test/index-fill.test.ts`.
- Left: the real walk is not timed. No kind item field or manifest permission added.
## #229 Scene lists from the Scene index (2026-12-26)

- **The seam:** `SceneFinder.indexed` (`stash/scene-finder.ts`) answers a page from the index or null, and `onlyEther` there says which plans are Ether's. FindScenes asks it first; everything after that line, `askForFoundScenes` and `scroll.ts` among it, is the old way, for #231 to delete. Groups still use `find`.
- **`stash/index-list.ts`:** the question (parts on one state of the index), the scroll's record (`stash/index-list/<hash>`), and filling a page. **`stash/rows-listed.ts`:** What to import, a Local file or a touch, shared with #225's counts. **`lookups/by-id.ts`:** fetching by id and keeping; #224 adds ThePornDB there. **`lookups/fetch-ahead.ts`:** a task, "The next page of lists".
- **Offsets without a growing state:** page p starts at (p-1) x size, plus the places passed over before it, noted only where that number changes. So a page can be asked again, and a scroll without Rules notes nothing.
- **The index's interface** was asked for one more sort, `field:youngest` and `field:oldest` over the genders listed (added to `memory-index.ts`), and must take text queries inside `sources`.
- **Host calls** (MemoryHost, 40 Scenes none of which is held, page 2): 1 request by id, 2 browses, 1 upsert, 14 KV reads, 3 KV writes. Before the cut 130 reads, 42 writes and 49 single item reads. A page opened before: 1 browse, 8 to 11 reads, 1 or 2 writes, no request. The first import of 400 Recent days Scenes: 30 KV reads for 747. Not timed on a real Ether yet.
- **What made it so:** the index's `held` mark (`catalogue/index-held.ts`: `markedHeld`; `HELD` in every row put for a held Scene, carried over by a walk's put); `maybeStored`, the Scenes whose Releases and Local files are worth asking for (`WriteOptions.stored`; never for a caller that has just stored one itself); a page's looked-up records in one key (`scope/seen/page/`). A Scene held is still asked of the stores exactly, so a sync of held Scenes reads as many as before.
- **ThePornDB on:** lists stay as before the index (`asksThePornDB` in `scene-finder.ts`), as #228's `indexAnswersLists` says yes on an install of ThePornDB alone. For #230 to take out.
- **Tests:** `test/lists-from-index.test.ts`, and every filter of `sameOnEveryRoute` is now asked of the index too. `compat/serve-adapter.ts` answers from the index: StashFlow 1.48.0's own code passes, and the replies differ from Stash's as they did before.
- No kind item field or manifest permission added.

## #224 ThePornDB's studio Scenes in the Scene index (2026-12-26)

- **The task** `theporndb-index` (`theporndb/index-task.ts`): the list of sites (`index-studios.ts`; `index-sites.ts`, pure), the walk by rounds (`index-walk.ts`), the day's changes (`index-changes.ts`). State: `theporndb/index/state` (`index-state.ts`), which has `thePornDBWalked`, the one question a list asks, and the Status row's part.
- **Last at the pace:** level 3 with a period of a day, and a walk refused a turn waits 30 s without telling the job, which would else bring it before everything after two minutes (`refusedSince`). The changes are level 2 and take turns as others do.
- **Cheap to keep:** one small key a request. The lists are in keys of 500, this round's and the next's apart; the site list in keys of 1,000 until it is sorted. About 1,085 requests for the sites, 12,600 lists by the sample, some four days in all.
- **What a creator is** differs from `keep.ts` (`PLATFORM_SITES` 2, learnt as Scenes come): with every site known it takes 10 and most of the parent's sites. `keep.ts` still counts a studio with two series named after it as a platform, for the days to import.
- **Twins** (`src/index/twins.ts`): keys, so the real index can match the parts of two sources in its upkeep.
- **GraphQL** answers `studio.parent` null whatever the site is under, and has no JAV or movie. `created`, `deleted` and the ids agree with REST (8 Scenes compared). So what a site is under is kept: 64 keys `theporndb/index/sites/<n>` by the UUID's end, and the names above in `theporndb/index/above`. Creators' sites named after their platform are not in it. A site the walk has filed and ThePornDB moves later is filed anew only by a walk after a gap.
- **Sorting the sites** is a step of its own: 2.3 s for 108,406 made-up rows and 0.9 s to file them, in Ether's QuickJS (v0.3.28's `LoadJS` in a `go test`, within 64 MiB).
- Tests of other tasks: `thePornDBInstall` and `indexFilled` have this one done. Test: `test/theporndb-index.test.ts`, `test/index-twins.test.ts`.
- **Manifest:** network permission `theporndb.net` added. No kind item field.
- Left: the real walk, on a throwaway Ether.

## #230 Lists over both sources (2026-12-27)

- **One condition gone:** `asksThePornDB`. `SceneFinder.indexed` answers with ThePornDB on; everything after it in FindScenes is still the old way, for #231, but `lookUpFoundScenes` stays: `index-list.ts` calls it (`filledLive`).
- **`theporndb/scenes-by-id.ts`:** GraphQL's Scenes, for a page (`whole`) and for the day's changes. Test data: `test/fixtures/theporndb-scenes-2026-12-26.json`, three real Scenes by REST and by GraphQL. The one difference is the site's own picture.
- **`heldOnlySources`** (`rows-listed.ts`): the sources with no key. `ofAnySource(any, heldOnly)` takes them, so a count beside a list (#225) should pass them too.
- **What to ask ThePornDB:** `thePornDBBesideIndex` gives `now` (the page waits) and `later` (`leaveFoundScenes`). An ask left beside a StashDB Studio's or Performer's list has `beside`, and the task judges it first (`judgeBeside`), so the answer makes no request.
- **Later pages** add what came as another part of the question (`cameSince`), by comparing the ids of both states, for lists of at most 20,000.
- **The Merge** asks StashDB as it did: the index cannot say that exactly one Scene of the Studio Matches. ThePornDB Scenes kept by a page were not checked when kept, so the daily check meets them.
- **The task "The next page of lists"** needs no particular key, so the Status page shows it always.
- **Changed tests:** `theporndb-only` (its fake answers GraphQL, and has ten creators' sites, as the walk's rule needs), `theporndb-viewer-wait` (numbers are stored by a request that asks ThePornDB). Test: `test/lists-from-both-sources.test.ts`.
- Left: with StashDB's key removed, a ThePornDB Scene whose StashDB twin is in the index and not held is not listed (`index/twins.ts` goes by all rows). Not timed on a real Ether.
- No kind item field or manifest permission added.

## #223 The Scene index itself (2026-12-27)

- **One seam:** `sceneIndex(host)` (`index/scene-index.ts`): `put`, `mark`, `remove`, `upkeep`, `at`, `status`; on a state, `page`, `counts`, `values`, `known`. `test/scene-index.test.ts` compares it with `testing/ether-browse.ts` on random Scenes and queries; `test/scene-index-parts.test.ts` stops it at each write.
- **Parts overlap in date.** By ranges of dates each put rewrites the range it falls in; as built a put writes itself and says what of older parts is gone or marked anew. A page asks every part (some 70), which is why each question is one read and one loop a part.
- **Costs found late:** a blob read is 0.2 ms, not 0.05, so reads that lie near each other are one; titles, term rows and names are most of the size.
- **Tag words are left to the Tags** (`tag-words.ts`): the words of the 14 Tags a Scene has were a quarter of the first format. A word of more than four Tags is kept whole, as uniting so many lists is slower.
- **Not met:** the first page after a restart, for four kinds of list (spec, "The index as built"). Pages, size and memory are.
- **With the lists on it (#228, #229, #224, #230):** a page of 40 Scenes not held reads the plugin's storage 26 times at most, ten of them the index's (its list of parts, and whose turn it is to change it). Kept in blobs it loses nothing, where the in-memory one had lost Scenes Ether held: a test of the Merge then lists a pair once.
- **Twins and the Merge differ in one case:** the index hides a ThePornDB Scene when one StashDB Scene has its day, title, Studio and a Performer (`index/twins.ts`); the Merge (`strictTwin`) is also unsure when StashDB has a second of that day, Studio and Performer by another title.
- **Room:** the walk stops at the quota less 256 MiB, 805 MB of the 1 GiB, which counts parts replaced in the last half hour: about 3.9M Scenes.
- **For whoever asks:** a page of ids alone is quicker sorted by `released` than with no sort, which reads each title. `values` and a merge of 65,536 rows (68 s) are for Background work.
- No kind item field or manifest permission added.
