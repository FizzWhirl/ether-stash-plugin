# Spec: Favourites' Packs Matched ahead of Play

Labels: `ready-for-agent`
Branch: `feature/pack-favourites-match`
Sources: [grilling notes](grilling-notes.md) (decisions 1–15, 2026-12-01, against b2b6547).
Tickets: `.scratch/pack-favourites-match/issues/`.

## Problem Statement

A Viewer who stars a Performer or Studio expects that Favourite's Scenes to be ready to play.
Today the "Packs of Favourites" job finds the Favourite's Packs and lists the files inside them,
then stops: no file is Matched to a Scene and no Scene is made Available. A Play still runs its
whole preparation, and only saves the Pack's listing, if that listing is still kept.

It often is not. Pack file lists share a 2 MiB cache in plugin storage, oldest dropped first; one
Studio SiteRip in 50 parts crowds out most others, and a Pack too big for one storage key is never
kept. A listing costs a grab against the Owner's indexer, or a debrid call, and is then thrown
away.

Prepared ahead covers only new Scenes (released in the last 90 days), so a Favourite's back
catalogue is never ready ahead. Packs listed before by a Play or an earlier pass have never had
their files Matched either.

## Solution

Every Pack the job lists is Matched, file by file, against the Favourite's own Scenes. A Scene
whose file sits in a debrid-cached torrent Pack becomes Available at once; one whose file sits in
an NZB Pack becomes Available once Usenet confirms that file complete and of the Scene's length.
A Scene that is already Available gains the Pack file as another version.

Pack file lists are kept for good, in Ether's durable blobs, so a Favourite's Scenes added to
StashDB later are Matched against them on the Favourite's next pass with no listing (*as built,
whole-branch review:* a torrent Pack is first asked of the debrid service again, and one it no
longer holds gives its files unchecked, for Play, not Available). New Packs are still searched for
every 7 days per Favourite (an Owner setting).

The day's background Usenet checks are shared: new releases from the feed first, then Pack files
of Scenes not yet Available, then extra versions. The Owner sees what was made Available and what
waits in the job's last line and on Diagnostics.
*As built (play-tiers ticket 06):* extra versions are not checked at all; see "The day's
background Usenet checks".

## User Stories

1. As a Viewer, I want a Favourite's Scenes held in Packs to be Available before I press Play, so
   that they play at once.
2. As a Viewer, I want the Organized filter on a Favourite Performer's page to list their Scenes
   held in Packs, so that I can see what is ready.
3. As a Viewer, I want the same on a Favourite Studio's page, its sub-studios' Scenes included,
   so that a network I starred is covered whole.
4. As a Viewer, I want a newly starred Favourite's Packs looked at first, so that starring shows
   results soon.
5. As a Viewer, I want a Scene already Available from another Release to gain its Pack file as
   another version, so that I have a choice when one fails.
6. As a Viewer, I want a Pack file never offered for the wrong Scene, so that pressing Play
   starts the Scene I picked.
7. As a Viewer, I want a file two Same-day Scenes both Match left for Play to decide, so that
   neither is marked Available with the other's file.
8. As a Viewer, I want a Pack file of the wrong running time put aside soon after it is Matched,
   and the Pack's next Matching file tried, so that a Scene stays Available only while it plays.
9. As a Viewer, I want a Scene from an NZB Pack made Available only once Usenet confirms its file
   complete and of the Scene's length, so that Available means it plays.
10. As a Viewer, I want Scenes StashDB adds later for my Favourite Matched against the Packs
    already kept, so that they become ready without new grabs.
11. As a Viewer, I want new Packs for my Favourites found as they appear, so that the Favourite's
    newer Scenes become ready too.
12. As a Viewer, I want Scenes ready from Packs kept out of "Newly prepared", so that that Group
    still shows what is new.
13. As a Viewer who un-stars a Favourite, I want its Scenes to stay Available, so that what was
    ready stays ready.
14. As an Owner, I want no new grabs spent beyond the job's existing limits, so that my indexers
    are not overused.
15. As an Owner, I want Pack listings kept for good, so that a grab is never paid twice for the
    same Pack.
16. As an Owner, I want the day's background Usenet checks to go to the feed's new releases
    first, so that new Scenes are not starved by back catalogues.
17. As an Owner, I want checks for Scenes not yet Available to go before checks for extra
    versions, newest release date first, so that the allowance makes the most Scenes ready.
18. As an Owner, I want to see how many Usenet checks wait, so that I know when to raise Ether's
    daily allowance.
19. As an Owner, I want the job's last line to say how many Packs were listed, Scenes made
    Available, versions added and checks waiting, so that I can see what it did.
20. As an Owner, I want Diagnostics to show the Packs kept, the blob space they use, the Scenes
    Available from Packs and the checks waiting, so that I can see the feature's state at once.
21. As an Owner, I want Diagnostics to show how full the Release store is, so that I see before
    Scenes start being dropped.
22. As an Owner, I want Matching under the existing "Packs of Favourites" switch, so that I have
    one setting, not two.
23. As an Owner, I want to accept the durable storage permission once, on the update that brings
    it, so that the plugin can keep Packs.
24. As an Owner, I want a Pack whose torrent leaves the debrid cache kept, not deleted, so that it
    is used again when it returns.
25. As an Owner of the live test Ether, I want the Packs listed before this feature Matched on each
    Favourite's next pass, so that existing listings are not wasted.
26. As an Owner, I want the Release store to fit more Scenes, so that a large Favourite catalogue
    does not push out other Scenes' Releases.
27. As a Viewer, I want a Play to read the same kept Pack listings, so that a Play of a Scene in a
    known Pack needs no listing.

## Implementation Decisions

- **Matching in the job.** "Packs of Favourites" Matches each Pack as soon as it is listed, in the
  calls that follow, one bounded step a call as the job does now. The candidates are the
  Favourite's own Scenes only: a Performer's every Scene, a Studio's with its sub-studios', paged
  from StashDB's `queryScenes` and held for the pass. The in-pack rule decides each file. A file
  Matching none is left alone.
  *As built (ticket 03, `pack-matching.ts`):* the Scenes are paged (100 a call, oldest created
  first, `scenesByCreated`, so an edit mid-pass moves no Scene to a page read already) only once
  the pass has a Pack to Match. Scenes the Owner's filters hide are held and scored too, so a
  hidden Same-day Scene still ties; only the library's are written (`keepScene`). They are held in kv a page a key
  (`pack-fav/scenes/<n>`), deleted when the pass ends; a page StashDB refuses three times in a row
  leaves the pass's Packs to be Matched on its next pass. Matching scores at most 30,000 Scene-and-file
  pairs a call; writing takes 10 Scenes a call (a StashDB read and an item write each). A Pack
  found by the search that the durable store keeps (listed by a Play, say) is Matched from its
  kept list, with no listing. NZB Packs are Matched the same way (ticket 04).
- **One Scene per file.** When two Scenes Match one file, it goes to the stronger Match by the
  in-pack tie order (exact date, title, Studio, scene number); an even tie gives it to neither,
  and Play decides as today.
  *As built:* the tie order is the in-pack rule's score (`fileScores`, `packFileScore`); a file
  goes to the one Scene with the highest score, none when two share it, even if one of them has a
  stronger file elsewhere in the Pack. A Scene given several files takes the best (score, then the
  larger), by the comparator `ruleChoice` sorts with (`byScoreThenSize`).
- **Making a Scene Available.** A file in a debrid-cached torrent Pack is stored as the Scene's
  Release (the Pack with that file chosen) and the Scene is marked Available at once, with no
  probe first. A file in an NZB Pack is stored unchecked and queued for a Usenet check with a
  probe (`fileIndex`, `probe: true`); only a complete file of the Scene's length makes the Scene
  Available. A file of the wrong length is put aside alone and the Pack's next Matching file for
  that Scene is queued, as `afterWrongLength` does.
  *As built (ticket 04, `pack-checks.ts`):* the queue is `pack-fav/checks` (at most 2,000, the last
  in the order dropped past it), asked by the "Packs of Favourites" job one a call ahead of its
  passes' work, and the job is scheduled for them alone. A file inside an archive set is stored
  unchecked and never queued: a probe cannot name it and the article check is the whole NZB's, so
  Play decides. A check whose probe reads no running time, or of a Scene StashDB gives no running
  time, leaves its file unchecked for Play too (`NzbResult.ofSceneLength`; pre-install review).
  Storing an NZB's file keeps what a search found (`checkedAt`, `failed`, `miss`) as it was. A
  file whose articles are missing leaves the Scene's record (its Release removed, and that file
  alone put aside for Ether's 30 minutes, `incompleteKey`, after which a Play or a search may try
  it again; main's rule, merged 2026-12-01); with that, or the Pack put aside for the Scene, the
  record is as the Match found it.
  *As built (play-tiers ticket 02):* each Release carries its own state (`readiness.ts`), so
  the Match no longer clears a Scene's record-wide `verifiedAt` and the check no longer gives it
  back (`PackCheck.v` is gone): the file is stored *never checked*, and the Scene's other Releases
  keep their own states throughout. The wrong-length put-aside is the torrent
  check's (`withoutWrongLength`, `length-check.ts`). A check that fails (its indexer did not answer)
  is asked three times a day, then again the next UTC day (*as built, play-tiers ticket 06:* after
  three it ends, its file *couldn't be checked*, which starts at once: the Scene is Available).
  Matching names a file by `packFileId`:
  its index, and inside an archive set its path's hash too (`pack-fav/files/` keys likewise). Each
  queued check names the Favourite whose Match queued it, for ticket 06.
  *As built (whole-branch review):* the files a pass's Matching takes from Scenes (`toWithdraw`)
  are taken ahead of the checks, so no check of a file its Scene lost makes that Scene Available.
  Every caller of `afterWrongLength` names the Scene (Play's NZB checks, the feed's, Recheck's and
  these), so none takes as a next file one a Favourite's Match gave another Scene or left tied.
- **Scenes already Available** gain the Pack file as another Release. Its NZB check comes last in
  the order below; until then it is stored unchecked and Play checks it if picked.
  *As built (pre-install review):* an NZB's file stored by Matching (and the next file a wrong
  length puts in its place) never counts as starting (`startsNow`) until a check of its own
  passes. So a Scene whose other Release goes is not Available on it, and its check moves ahead
  with the Scenes not Available. A whole-Scene Play hands Ether no such file unchecked:
  `needsVerify` holds while one waits, so the cached torrents start and the prepare job checks it.
  *As built (play-tiers ticket 02):* no `awaitsCheck` mark (`PackFileRef.w`): the file is *never
  checked* in its own state (`readiness.ts`), which says the same. A Play's job that cannot reach
  it keeps it *couldn't be checked* (`PackFileRef.u`, when), and a later Play hands it to Ether
  instead of answering `pending` again (play-tiers decision 9). Until it is checked the stream menu
  leaves it out, as it does every NZB never checked (`offered`); "Play checks it if picked" was
  never so: a pick goes to Ether unchecked (play-tiers grilling notes).
  *As built (play-tiers tickets 03 and 04, ADR 0007):* no check before Play. A whole-Scene Play
  hands the unchecked file at once in the second tier, after every cached torrent and good NZB;
  the stream menu lists it there too, and a pick of it is handed to Ether alone, unchecked, with
  `fallback: true` on the Viewer's remembered pick (Ether opens the rest if it fails at open).
- **The day's background Usenet checks** (Ether's default 20 uncached a UTC day per plugin,
  #735) are taken in this order: the feed's, then Pack files of Scenes not yet Available, newest
  release date first, then Pack files of Scenes already Available, newest first. Checks left over
  wait for the next day in the same order. The waiting checks are kept in plugin storage. One
  check never stands for a whole Pack.
  *As built (ticket 04):* "the feed's first" is that no Pack file is checked while the feed has
  releases (or TPB ids) waiting to be Matched; the plugin cannot read how much of Ether's allowance
  is left, so a feed release arriving after the Pack files spent the day's waits for Play's check,
  as one arriving after the feed's own spent it did. The day is spent when Ether's 429 asks to come
  back more than 5 minutes later (`ask` in `usenet.ts`), kept as that UTC day.
  Whether a check's Scene is Available is read when the check is picked (`startsNow` on its record;
  one that changed side is put in its new place and the next picked), and each call reads it again
  for 20 more of the checks waiting, in turn, so an extra version whose Scene lost its Release
  moves ahead of Scenes already Available.
  *As built (play-tiers ticket 06, decision 13):* the queue holds only Pack files whose check could
  make a Scene Available. A file of a Scene Available when it is Matched, or when its check is
  picked, is held beside the queue (`PackCheck.x`), never checked and not counted as waiting on
  the job's last line or Diagnostics; it stays *never checked*, in Play's second tier. Its Scene is
  read again at least once a UTC day (`PackCheck.a`: each call reads 20, those not read today
  first; the job starts for that read when nothing else is due), and a Scene no longer Available
  has the file checked in its turn. A check that fails three times (its indexer did not answer)
  ends: the file is *couldn't be checked*, which starts at once (tier 1), so the Scene is written
  Available and queued for Recheck as after a good check.
- **Recheck.** Scenes made Available from Packs reach Recheck through a queue of their own, so
  each is probed soon after; they are not added to `prepared/recent`, which stays the source of
  "Newly prepared". Recheck's handling of a Pack's wrong-length file is unchanged.
  *As built (ticket 03):* the queue is `recheck/packs` (numbered entries, at most 2,000, written by
  the job alone; Recheck keeps `packSeen`), 20 Scenes a call after `prepared/recent`'s and before
  the weekly due ones. Recheck also writes as not Available a Scene whose stored Releases no longer
  start at once once opened (a Pack Release whose blob is gone, ticket 02's gap). For a Scene the
  Match gave one of a Pack's files, the next file after a wrong length (`afterWrongLength`, in the
  torrent check of Recheck and before Play) is never one the Match gave another Scene or left as an
  even tie; with none left the Pack is put aside for the Scene and Play decides later. Each Pack's
  Match keeps which Scene each file went to (`pack-fav/files/<keptKey>`, 0 for a tie; two
  Favourites' Matches giving a file to different Scenes count as a tie: *superseded by ticket 05*,
  the stronger takes it, an even tie leaves it to no one). A Scene not Matched from the Pack is
  handled as before.
- **Durable Pack store.** The manifest asks `permissions.storage: "durable"`. Each listed Pack's
  file list and release go to one durable blob; the Pack index points to it. The 2 MiB kv Pack
  cache is removed, and Play reads the durable store. Nothing is deleted when a check fails.
  Packs used longest ago are deleted only when the blobs near 1 GiB or 10,000. Every write to the
  durable store passes the durable flag through any wrapper.
  *As built (ticket 01):* "near" is a new blob passing 95% of either quota as Ether reports it
  (`cache.usage({durable: true})`, so an Owner's own quota counts); the Packs used longest ago
  (`PackSpan.u`, set when listed and when read for a Scene, at most once a day) are deleted down to
  90%, and once more after a put Ether refuses for quota. Each Pack index entry carries its blob's
  ref and size (`b`, `z`); the index grew to 16 keys of 256 KiB (4 MiB), and an entry it drops
  for room takes its blob with it (when listed, and when marked used). Diagnostics' "Packs listed"
  counts index entries with a blob. *As built (whole-branch review):* a Pack Ether refuses to keep
  (no permission, still full) keeps an index entry with its days alone, for a Play's order of
  packs to list, marked refused (`PackSpan.r`): it is listed before, not listed again by a pass nor
  Matched with no file list, and the catch-up (`listedBeforeThisFeature`) takes only blobless
  entries without the mark, those from before this feature.
  "Packs of Favourites" treats a Pack in the index as listed before, blob or not (ticket 08
  catches up the rest).
- **Short Pack Releases.** A Pack Release in a Scene's record is a reference: the Pack's key, the
  file index, and the check's verdict and running time. Its name, info hash or NZB reference and
  indexer are read from the Pack's durable blob when the Release is used. Other Releases are
  stored as now. The Release store stays in kv.
  *As built (ticket 02):* the reference (`PackFileRef`) also keeps the score and resolution (the
  Release's rank, and the away-from-home cap) and the length check's probe facts (so a file checked
  once is not probed again); a file inside an archive set adds a hash of its path (the set's files
  share one index). The debrid services' names (`cachedBy`) and seeders are not kept: a Pack's file
  read back names the default debrid service. A torrent Pack's cached file measures 62 bytes. Only
  a file the Pack's blob holds is written short; any other is kept in full. Written and read by
  `ReleaseStore` itself, so every caller sees whole Releases; a Scene whose short Releases all lost
  their blob reads as never searched (`checkedAt` 0). `availability` reads the short form unopened,
  so such a Scene stays Available until its next Play.
  *As built (main merged, 2026-12-02):* a torrent Pack known by Ether's descriptor alone
  (`torrentRef`, key `t:<ref>`) is a torrent everywhere here: listed, Matched (never queued for a
  Usenet check), kept short by its `t:` key, asked of debrid again through `release_files`
  (`checkDescriptors`) before a gained Scenes' Match and by Recheck.
- **New Packs and new Scenes.** Each Favourite's Packs are searched again every
  `RESCAN_MS` (7 days; as built: the setting `packFavouritesEveryDays` until #140). On each pass the Scenes the Favourite gained on
  StashDB since its last pass are Matched against all its kept Packs. No Pack is listed again for
  them.
  *As built (ticket 05):* the record of Matched Packs also keeps the Scenes Matched for the
  Favourite (a 12-hex hash of each id, written at a pass's end once every held Scene has been
  scored against every Pack in the record). Each pass with Packs in the record pages all the
  Favourite's Scenes; those not in it are scored against each of those Packs from its kept list.
  One Scene per file holds across Matches, as if every Scene had been Matched at once: each Pack's
  file record (`pack-fav/files/<keptKey>`) now keeps the best score with the Scene, and every Match
  of the Pack (a Favourite's first, another Favourite's, or a Favourite's gained Scenes') is
  weighed against it (`weighMatch`): a Scene that strictly out-scores the file's Scene takes it,
  one that ties leaves it to no one. Every Scene that may hold a changed file (the record's Scene,
  and those this Match scored best on it) loses that Release unless it is the file's new Scene
  (`withdrawAssigned`, before the writes), is written as not Available when nothing it has starts
  at once (retried when StashDB or Ether fail, 5 tries), and is given its next best file of the
  Pack that is its alone, if any. A Pack's record changes are kept only once its Scenes are
  written, so a pass lost before then weighs them again. *As built (whole-branch review):* until
  then they are kept as pending (`pack-fav/pending/<keptKey>`, with the deciding Favourite,
  written before the first Scene is), and a wrong length's next file reads the record with them
  (`readPackFileOwners`): a Scene given one of the Pack's files in the record or the pending
  changes (so one whose file a pending change takes, still holding it) never takes as its next file
  one the two together give another Scene or leave tied. An un-starred Favourite's stopped pass
  drops the pending changes its passes left (`dropPendingOf`; a pass lost before it).
  A torrent Pack Matched for gained Scenes from its kept list (no search this pass) is asked of
  the debrid service before it is scored (`markCached`): one no longer cached gives its files as
  uncached Releases, kept for Play (which may queue the download) and not Available; one the
  Owner's "Cached torrents only" refuses is not Matched at all (no file given or taken), and the
  pass does not record its Scenes as Matched, so a later pass Matches them (`NotCached`). NZB Packs are in the record of Matched
  Packs too (ticket 04), so a gained Scene given an NZB Pack's file is stored unchecked and queued
  for its own Usenet check (`pack-checks.ts`); a Scene that loses an NZB file loses its Release,
  and its waiting check is dropped when picked.
- **A record of Matched Packs** says which Packs have been Matched for which Favourite, so a pass
  Matches only Packs or Scenes not done before.
  *As built (ticket 03):* `pack-fav/matched/<kind:id>`; a Pack is recorded once every Scene it
  gave a file is written (`FavouritePass.toNote`), so a pass lost before then Matches it again.
- **Temporary catch-up.** Packs listed before this feature are Matched on their Favourite's next
  pass: from the kv Pack cache when its file list is there (moved to the durable store), listed
  again when only the Pack index has it, within the pass's limits. This code exists only for the
  live test Ether's existing data and is removed before v1.
  *As built (ticket 08, `pack-catch-up.ts`):* at a pass's start, before its searches, every Pack
  still in the old `packs/<hex>` keys is moved to the durable store, whichever Favourite it is for
  (20 a call, no listing), and each old key is deleted once empty; the pass's search then finds the
  Pack kept and Matches it as any kept Pack. A Pack the search finds that the Pack index has with no
  blob is listed again, as a new lead.
- **Un-starring.** A Favourite no Viewer has keeps its Packs and its Scenes' Releases; it gets no
  passes, and its waiting Usenet checks are dropped. Starred again, its next pass carries on.
  *As built (ticket 06):* the job and its schedule drop the waiting checks whose Favourite
  (`PackCheck.k`) no Viewer has (`dropUnstarredChecks`); the file stays stored unchecked, for Play,
  even for a Scene another starred Favourite also holds (the check names one Favourite). A pass
  under way for it stops: no more searches, listings or Matching, but what its Matching already
  decided (files taken from Scenes, then given) is written first and recorded as usual, so no two
  Scenes hold one file; then its held Scenes are deleted and its Scenes are not marked read. Starred again, its next pass comes when due by its last finished pass,
  as any Favourite's, unless the job forgot that pass meanwhile (`trim`): then it goes first.
- **What the Owner sees.** The job's last line counts Packs listed, Scenes made Available,
  versions added and Usenet checks waiting. Diagnostics gains a "Favourites' packs" line (Packs
  kept, blob space, Scenes Available from Packs, checks waiting) and a line for how full the
  Release store is. No new setting: Matching is part of "Packs of Favourites".
  *As built (ticket 07):* the last line adds "N Usenet checks waiting" (the queue's length at the
  run's end) and, when checks wait past the day (Ether's allowance ran out today or yesterday with
  checks left), the sentence "Usenet checks wait past the day: raise Ether's daily budget (Sources ›
  Indexers › Daily budgets)." Diagnostics' Playback table gains "Favourites' packs" (Packs kept
  with a blob, the blobs' bytes from the index entries' `z`, Scenes that start at once from a short
  Pack Release, and the checks waiting, read live with the same pointer, as a warning) and "Release
  store" (its bytes of 32 MiB and its fullest key's share of 128 KiB, a warning from 90%: a full key
  drops Scenes). All but the checks waiting come from "Count Releases now"; before a count the
  line says the checks waiting alone.
- **Glossary.** No new term is needed; the feature uses Favourite, Pack, Release, Match,
  Available, Same-day Scenes and Prepared ahead as `CONTEXT.md` defines them.

## Testing Decisions

- A good test drives the plugin as Ether does and asserts what Ether, StashDB or the Viewer would
  see: the items written, the Releases stored, the calls made to the host's sources, the job's
  answers and last line. Not the job's internal state shape.
- **The main seam is the "Packs of Favourites" job run against `MemoryHost` and the fake StashDB**,
  as `test/pack-favourites.test.ts` runs it now: a whole run, each call handed the last answer's
  continuation. It covers Matching, one Scene per file, even ties, torrent and NZB Packs, wrong
  lengths, extra versions, the Usenet check order and the daily allowance, new Scenes on a later
  pass, un-starring, the catch-up and the last line.
- **Neighbouring seams, each gaining cases:** Play (`playback.test.ts`, `packs.test.ts`) reading a
  Pack from the durable store and opening a short Pack Release; Recheck (`recheck.test.ts`)
  taking Pack-Matched Scenes from their queue; the feed (`feed.test.ts`) going first for the
  day's checks; Diagnostics (`diagnostics.test.ts`) for its two lines; the manifest test for the
  storage permission.
- **`MemoryHost` gains two behaviours, no more forgiving than Ether:** `cache.put` with
  `{durable: true}` stores a blob never evicted, `cache.delete` removes it, and the 1 GiB and
  10,000-blob limits are enforced (a put without the flag behaves as now); and Usenet checks in a
  background job draw on a daily allowance (20 a UTC day by default), past which Ether's 429 asks
  to come back at midnight, apart from the existing per-minute limit.
- No new seam inside the job. The in-pack rule keeps its own tests.

## Out of Scope

- A "Your favourites, ready to play" Group.
- Searching for new Packs more often than every 7 days by default, or by a Favourite's activity.
- Matching Pack files against Scenes outside the Favourite (a co-star's Scene in a Performer's
  Pack).
- Moving the Release store to durable blobs.
- Finding Packs through the feed.
- Any undo of Matching when a Favourite is un-starred.
- Compatibility with Ethers older than live's v0.3.28, or with plugin data other than the
  temporary catch-up.

## Further Notes

- The install that brings the durable storage permission is answered `permission_increase` until
  the Owner accepts it; the install must accept it.
- 20 background checks a day is small against one Studio's NZB Packs. The waiting count on
  Diagnostics is how the Owner learns to raise it in Ether (Sources › Indexers › Daily budgets).
- The catch-up's removal before v1 should be a ticket of its own, blocked on nothing, left open
  until v1.
