# Favourites' packs matched ahead of Play — grilling notes

Started 2026-12-01.

## Goal

A Favourite's Scenes held inside Packs are Available before any Viewer presses Play, and new
Packs are found as they appear.

## Where it stands (2026-12-01, b2b6547)

- `pack-favourites.ts` searches each Favourite's Packs (`<Studio> siterip|megapack`,
  `<name> megapack|pack`), lists up to 60 a Favourite a pass (40 NZB grabs a UTC day), and keeps
  each file list in `PackStore` (a 2 MiB cache) and its days in `PackIndex`. It Matches no file
  and marks no Scene Available.
- A Favourite newly starred goes first; each is searched again every 7 days (`RESCAN_MS`, owner
  setting); Packs listed before are not listed again.
- Prepared ahead covers new Scenes (released within 90 days) only; the feed keeps scene-style
  names with a date only, so it never finds a Pack.
- Recheck takes Scenes newly Available first (`prepared/recent`), probes a debrid-cached torrent's
  running time, and handles a Pack's wrong-length file (`afterWrongLength`). It skips Usenet.
- Usenet checks: 20 a minute per plugin, shared with Play; the feed checks in a job while the
  day's background checks last: 20 uncached a UTC day per plugin by default (#735, Owner-set in
  Ether). A check can name one file in an NZB (`fileIndex`) and, with
  `probe: true`, reads that file's running time in the same call (one check, counted once).
- `markAvailable` adds the Scene to `prepared/recent` (at most 200), which feeds StashFlow's
  "Newly prepared" Group and Recheck's newly-Available-first order. In StashFlow, Organized
  means Available, so a Performer's or Studio's page filtered by Organized lists what plays now.

## Decisions

1. **A Scene Matched inside a Pack that plays now is Available at once**, the Pack with that
   file chosen stored as its Release. No running-time probe first: Recheck takes newly Available
   Scenes first and its probe, with `afterWrongLength`, catches a wrong file.
2. **An NZB Pack's Matched files are each checked on Usenet with a probe** (`fileIndex`,
   `probe: true`) while the day's background checks last; the rest wait for the next day. Only a
   complete file of the Scene's length makes the Scene Available. Torrent Packs go first. Not one
   check standing for the whole Pack (a Pack can be complete for one file and not another).
3. **A Favourite's Packs are Matched against that Favourite's own Scenes only**: a performer's
   every Scene, a Studio's with its sub-studios' (as prewarm counts a favourite network), paged
   from StashDB's `queryScenes`. A file Matching none of them is left alone.
4. **Each Pack is Matched as soon as it is listed, and a record says which Packs have been.**
   Packs listed before this feature are caught up on their Favourite's next pass: Matched from
   `PackStore` when its file list is still there, listed again when only `PackIndex` has it,
   within the usual limits. **Temporary**: this catch-up exists only for the live test Ether's
   existing data and is removed before v1 (no older add-on data is carried before v1).
5. **A Scene already Available still gets its Pack file as another Release**, torrent or NZB, the
   NZB checked as in 2: the Viewer gets another version to choose.
6. **Usenet checks waiting for the day's allowance go not-yet-Available Scenes first**, then
   Available ones; newest release date first within each. The rest wait for the next day in the
   same order.
7. **New Packs: each Favourite searched again every 7 days, as now** (`packFavouritesEveryDays`,
   the Owner may lower it). Searches cost indexer API hits; a newly starred Favourite already
   goes first.
8. **Scenes a Favourite gains on StashDB are Matched on its next pass** against its Packs' kept
   file lists; no Pack is listed again for them (Play covers a Pack not kept). The user wants
   Packs kept as long as possible, as a cheap source of Scenes (see 9).
9. **Pack file lists move to durable blobs and are kept for good.** Why they were dropped:
   `PackStore` was 2 MiB of the plugin's 50 MiB / 10,000-key kv (`storage.ts`), oldest dropped,
   and a Pack too big for one key was never kept. Durable blobs (1 GiB, 10,000 blobs, never
   evicted, `permissions.storage: "durable"`, accepted once by the Owner) hold each Pack's file
   list and release; `PackIndex` points to it; Play reads the same. A failed check deletes
   nothing (a torrent out of the debrid cache can come back; an NZB can fail for one file only):
   whether a Pack plays now stays the per-Scene checks' business. Packs used longest ago are
   dropped only near the 1 GiB. The 2 MiB kv cache goes.
10. **A Pack Release is kept in the Scene's record as a short reference** (Pack key, file index,
    check verdict and running time; ~100 bytes against ~360), the rest read from the Pack's
    durable blob, so about three times the Scenes fit the Release store's 32 MiB before any is
    dropped. Diagnostics gains a line for how full the Release store is. Releases stay in kv.
11. **One Scene per file.** A file two Scenes Match goes to the stronger Match by the in-pack tie
    order (exact date, title, Studio, scene number); an even tie gives it to neither ahead of Play,
    and Play decides as today. A wrong file marked Available is worse than one not ready.
12. **An un-starred Favourite keeps what is done** (Scenes Available, Packs kept, Recheck as for
    any Available Scene) **and gets no new work**: no passes, its waiting NZB checks dropped.
    Starred again, its next pass carries on from what is kept.
13. **Pack-Matched Scenes stay out of "Newly prepared"** (`prepared/recent`, 200 at most), which
    a back catalogue would flood. Recheck gets them through a queue of its own, so each is probed
    soon (decision 1 relies on it). Viewers find them by a Favourite's page filtered by Organized.
    A "Your favourites, ready to play" Group is a separate feature, not this one.
14. **What the Owner sees:** the job's last line adds Scenes made Available, versions added and
    Usenet checks waiting; Diagnostics gains a "Favourites' packs" line (Packs kept, blob space,
    Scenes Available from Packs, checks waiting) beside the Release store's line (10). **No new
    setting**: Matching is part of the "Packs of Favourites" switch; its Usenet checks share the
    day's background allowance.
15. **The day's background Usenet checks are shared: feed first, then Pack files of Scenes not
    yet Available (newest first), then Pack files of Scenes already Available.** Ether allows 20
    uncached checks a UTC day per plugin by default (#735; the Owner raises it in Ether, Sources ›
    Indexers › Daily budgets), so one Studio NZB Pack can take days. Refines 2, 5 and 6: an extra
    version's NZB is stored unchecked and Play checks it if picked. The waiting count (14) shows
    when the allowance is too small. Torrent Packs use none of it.
