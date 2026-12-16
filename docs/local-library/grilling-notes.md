# Local library: grilling notes

Running record of the /grill-with-docs session on branch `feature/local-library` (started
2026-11-27). Source for `/to-spec`.

## Goal (as asked)

Play local files from one or more directories. Phash them and check against StashDB to match.
Unmatched files go in an Unmatched Studio, with editable, auto-filled metadata. Handle new files
and removals, and never remove Scenes just because a directory suddenly looks empty.

## Decisions

1. **Local file → Available, plays first.** A matched Local file makes its Scene Available and is
   tried before any Release. Releases are *still searched for in the background*, so a Viewer can
   choose a different version.

2. **Matching: phash comes from Ether (upstream ask).** File an Ether request for oshash and phash
   on picked folders (as extra algorithms on `folders.hash`). Until it ships: Fingerprint match on
   MD5, then a name Match on the filename, both confirmed by duration. When phash lands, recheck
   files already matched. A sidecar helper and no-phash were rejected. *ADR candidate.*

3. **Unmatched files become Local Scenes**: full Scenes (browse, filter, play, Watch history) with
   an add-on-owned id, under the Unmatched Studio until edited. Every UUID-only assumption (routes,
   personal writes, `stash_ids`, `findScene`, paging, title search) must accept a Local Scene id.

4. **Directories: local disks and network shares, mixed.** Every root is treated as one that can
   vanish without warning (a dropped mount leaves an empty mount point). **Update (2026-11-28,
   ticket 23):** the roots are exactly the folders picked for the add-on in Ether
   (`folders.roots()`, v0.3.25, #883); the `localFolder` and `localFolders` settings are gone
   (latest Ether only; the add-on was only ever installed on the test instance). A change of picks
   (Ether's `plugin.folders.changed` event) makes a scan due at once, and a folder un-picked or
   revoked is a loss held back under decision 5 until the owner confirms.

5. **Removal safety.** A scan counts only if every root is reachable and non-empty, otherwise
   it is a no-op with a warning. A listing of exactly 1,000 entries is treated as possibly
   truncated, never as proof of absence. If a scan would lose > 10% of a root, or a whole
   subfolder, it flags only and waits for the owner. Gone files become **Missing** (Scene
   hidden, kept), and are removed after 7 days of healthy scans or by hand. A returning file
   restores its Scene, edits and Watch history. 10% and 7 days are owner settings.

6. **File identity = whole-file MD5 now, oshash when Ether ships it.** The path is only where a
   file is now. A new file with the same size and duration as a Missing one is paired as a move
   at once and confirmed by MD5 in the background (split again if the MD5 disagrees). A move
   keeps Scene, edits and Watch history. A copy is a second Local file of the same Scene. The
   first scan of a large library is slow (one background hash job at a time).

7. **Editing in both places.** Ether's console is the main editor for Local Scenes. StashFlow's
   `SceneUpdate` is also accepted for Local Scenes, beyond rating, when StashFlow sends it. Scenes
   from StashDB stay read-only.

8. **Auto fill is applied, marked as guessed.** Sources: file name (Studio, Performer and alias
   names, dates, using the Match vocabulary), folder path (Studio or Performer folder names), and
   the probe (duration, resolution). Guessed details stay marked until the owner confirms or edits
   them. **No near-miss "could this be…?" links**: phash matching will cover that need.

9. **A later Fingerprint match moves a Local Scene automatically.** The Local file joins the
   StashDB Scene and carries its Watch history (plays, resume, O-count, rating). The Local Scene
   and its edits go, since StashDB's details win. The console lists the moves. A name Match alone
   never triggers a move.

10. **Visibility as the Catalogue.** Local files and Local Scenes follow Ether's per-Viewer
    library visibility and library Rules. Edits are owner-wide, not per Viewer.

11. **Disagreement rules.** A fingerprint always beats a filename. A fingerprint shared by several
    Scenes goes to the clearly closest duration, otherwise the file stays Unmatched. A filename Match
    counts only when no fingerprint matched, and must pick exactly one Scene with an agreeing
    duration. A duration more than about 5% off blocks any match (trailers, previews, misnamed files).

12. **The background search runs on interest.** For a Scene with a Local file, Releases are searched
    when a Viewer opens or plays it, and shown in the versions menu beside the Local file (which
    plays at once). These Scenes are left out of the ahead-of-time (prewarm) search.

13. **Scans.** Hourly by default (an owner setting, Ether's minimum 15 min), plus a Scan now
    button. A scan reads only the listings and compares each file's path, size and modified time
    with what it stored last time. Only new or changed files are probed and hashed, and files not
    listed any more go through the removal rule (5). Unchanged files cost nothing beyond the listing. New files queue for probe and MD5 in the background.
    **Every file is considered**, with no extension, size or name filters. The probe decides: a
    file that is not a valid video is set aside quietly (not a Scene, not retried until its size or
    modified time changes), and it is probed before hashing, so non-videos are never MD5'd. Needs
    confirming: that `media.probe` accepts a local `file` source.

14. **No short-video rule.** Every unmatched valid video becomes a Local Scene, however short. The
    owner removes what they don't want.

15. **Remove = Ignored.** Removing a Local file marks it Ignored, by MD5 and path. Its Local Scene
    goes, later scans skip it even after a move, and a console list restores it. The add-on cannot
    delete from disk (folders are read-only). The owner deletes files, and an Ignored file that goes
    Missing is dropped at once, without the 7-day wait. Removing a Local file from a StashDB Scene
    ignores only the file. A real delete waits for Ether to offer folder writes.

16. **Several Local files for one Scene.** The highest resolution plays by default (a larger file
    breaks a tie). The versions menu lists every Local file by resolution only, not folder, above
    the Releases. A Viewer's choice is remembered per Viewer, as for Releases.

17. **Merging Watch history on a move.** Per Viewer: plays and O-count are added, last played is
    the later, the resume position comes from the more recent play, and the StashDB Scene's
    existing rating is kept (the Local Scene's is used only if there was none). Favourites are
    unaffected.

18. **Pictures for Local Scenes.** Use an image beside the video (`movie.jpg`, `poster.jpg`, or the
    video's own name) if one exists, otherwise a placeholder card with title and resolution. Ask Ether
    for real frame thumbnails alongside phash. A Local Scene that moves into a StashDB Scene takes
    StashDB's picture. Needs checking: whether Ether can serve an image from a picked folder.

19. **Catalogue-only Performers, Studio and Tags** on Local Scenes (StashFlow's screens need real
    records). Free text is for title, date and details. Auto fill only proposes Catalogue names.
    The owner can set a Local Scene's correct Studio.
20. **No Unmatched Studio, an Unmatched Group instead.** Every Local Scene is in the add-on Group
    **Unmatched**, whatever its Studio or other details, and leaves it when it moves into a StashDB
    Scene. A Local Scene with no Studio has none. Ether's console gets a matching filter. StashFlow's
    Groups tab is hidden by default.

21. **A Local file overrides import exclusions.** A Fingerprint match to a StashDB Scene excluded by
    the import's Tag or Studio settings brings that one Scene into the library anyway. It leaves
    again if its Local file is removed, Ignored or Missing past the limit.

22. **Until oshash, files are matched by name and folders only (2026-11-27, after the live
    checks).** StashDB takes no MD5, so there is no Fingerprint match until Ether gives oshash or
    phash. A file is matched by a name Match on its filename, and, when that matches nothing, on its
    filename read with its folder names. Either way it must pick exactly one Scene, with a duration
    within about 5%. Otherwise it becomes a Local Scene. MD5 is still taken, for the file's own
    identity (decisions 6 and 15). The fingerprint rules of decision 11, and folding (decision 9),
    wait for oshash; when it arrives every file is rechecked.
    **Update (2026-11-27, ticket 18): Ether now gives oshash and phash** (v0.3.24,
    `integration/0324`, ether#857). The oshash comes with the MD5 job, the phash from its own
    background job. A new file is looked up on StashDB by fingerprint before any name Match (oshash
    first; phash only when the oshash names no Scene), and the rules of decision 11 apply. Every file
    scanned before is looked up once by each fingerprint it was never looked up by, and a Fingerprint
    match moves it from the Scene its name Matched. **Update (2026-11-27, second review):** that
    one-off recheck is dropped. No build without fingerprints was ever installed, so every file is
    fingerprinted from its first scan and there is nothing scanned before to recheck (owner policy:
    latest Ether only). Local Scenes are still looked up again every 7 days (ticket 16). Folding a Local Scene is still ticket 16. The
    name and folder Match above stays, after the fingerprint, for files StashDB does not fingerprint.

23. **Decided 2026-11-28 (owner, after the third review).**
    - **A subfolder emptied of one or two files is not a problem.** The whole-subfolder hold-back
      (decision 5) applies only to a subfolder that held 3 or more files; smaller ones follow the
      usual Missing wait. The share rule (over 10% of a picked folder) is unchanged.
    - **A remembered version that fails falls back.** When the Release a Viewer last picked in the
      versions menu fails to open, the Play goes on in the usual order and the pick is forgotten.
    - **A StashDB-deleted Scene is not kept for its Local file.** When StashDB deletes a Scene that
      has a Local file (or a Missing one), the Scene leaves the library and each of its files
      becomes a Local Scene in Unmatched, with the StashDB Scene's details copied in (as Guessed
      details) and each Viewer's Watch history and rating moved to it (as decision 17 merges a move).
    - **Undated names are looked up by Performer and title.** A file name with no date (or whose
      date names no Scene) is searched on StashDB by the Performer and title words read from it, and
      a candidate must pass rule (f) as an undated Release name does (title words match), exactly one
      Scene, duration within about 5%. Fingerprints still come first and ignore the name.

24. **Revised 2026-11-28 (owner, after the fourth review).**
    - **No guessing that a remembered version failed.** Ticket 24's 15-minute inference is
      removed: normal cases (a cancelled pre-warm, a source expiring sooner) look the same, and it
      forgot the pick for every Viewer. A remembered pick stays until it is no longer offered
      (`chosenVersion` already drops a Release that no longer plays at once, or a Local file no
      longer the Scene's) or the Viewer picks again. The real fix is asked upstream:
      braedonsaunders/ether#895 (a stream link that prefers a source and falls back); integrated
      for v0.3.25 and used on the Play ticket (ticket 29).
    - **A date in a file name must agree.** Undated-name search (decision 23) still runs when a
      name's date names no Scene, but a candidate with a date must be within ±2 days of the name's
      date, as rule (f) requires of a dated Release name.
25. **A file replaced in place folds (owner, 2026-11-28, after the live check).** A Local Scene's
    file whose contents change at the same path (a better copy downloaded over it) is still that
    Local Scene's file: when StashDB knows the new contents by fingerprint, the Local Scene folds
    into that Scene with its Watch history merged, as decision 9 does for the same contents. A name
    Match alone still never folds; new contents StashDB doesn't know become a new Local Scene, as
    before (ticket 30).

## Upstream asks and checks (for the spec)

- **Ether ask:** oshash and phash on picked folders (extra `folders.hash` algorithms), plus
  frame thumbnails, both needing ffmpeg host-side. Filed 2026-11-27 as braedonsaunders/ether#857,
  with #858 (`folders.list` paging) and #859 (search pickers in page forms).
- **Check:** `media.probe` on a local `file` source. If it fails, that is also an Ether ask.
- **Check:** whether Ether can serve an image from a picked folder (pictures beside a video).
- **Check:** whether a page `ether.settingsForm` draws search pickers (`/ether/options/{key}`) for
  Performer, Studio and Tag. If not, that is an Ether ask.
- **Check:** StashDB's fingerprint query shape, batch size and limits, against live StashDB.
- **Check:** whether StashFlow's app has a scene edit screen (source on GitHub).
- **Manifest:** add `permissions.folders: "read"`. The owner picks the roots in Ether.

## ADR candidates

- Phash from Ether (upstream ask) rather than a sidecar helper or no phash (decision 2).
- Local Scenes as full Scenes with add-on-owned ids, beside the StashDB Catalogue (decision 3).
  This amends ADR 0001's "the add-on contains no source of its own".

## Facts found (2026-11-27, second-hand from the RomM add-on's docs and the ether-plugins skill; not read in Ether's source)

- **Folders:** `folders.list/stat/hash/hashStart`, read-only, never file contents. Needs
  `permissions.folders: "read"` (not declared today), and roots the owner picks for the plugin.
  `list` returns at most 1,000 entries per call and **silently truncates**. `hash` gives crc32 / md5 / sha1
  (sync up to 256 MiB; `hashStart` runs in the background with no size limit, one job per plugin,
  and the result is cached by path, size and mtime). No directory watching: poll on a schedule (≥ 15 min).
- **No processes, no frame decoding, no phash or oshash** for plugins. The guest is QuickJS with
  no std or os modules.
- **`media.probe`** gives duration, container, width, height and size, at 60 calls a minute.
  Unknown whether it accepts a local `file` source.
- **Local playback exists:** a resolver can return `{pattern: "file", path}` inside a picked root,
  and Ether serves the bytes. Fits the existing `/stash/scene/<id>/stream` path.
- **StashDB fingerprint lookup** (`findScenesBySceneFingerprints`, algorithms MD5 / OSHASH / PHASH,
  with duration) is not used or researched yet. Its shape, batch size and limits still need checking
  against live StashDB.
- **Scene ids are assumed to be StashDB UUIDs** in routes, mutations, `stash_ids`, `findScene`,
  paging and title search. No add-on-owned Studio exists. The Stash GraphQL is read-only except
  for per-Viewer state and ratings (`SceneUpdate` accepts `rating100` only).

## Facts on editing (2026-11-27)

- **StashFlow v1.42.0:** the only known `SceneUpdate` caller sends `{id, rating100}`. Whether any
  screen edits title, Performers or Studio is unknown. To settle it, read
  github.com/Alchemist-Aloha/StashFlow (`scenes.graphql`, `graphql_scene_repository.dart` ~:755).
  `ScrapeSceneURL` and `ScrapeSingleScene` exist and are refused today. They hint at a "scrape
  then save" editor.
- **Ether console:** a plugin page (viewspec) can hold an `ether.settingsForm` with `text` fields
  that posts to an action, and returns a toast or refresh. Dynamic search pickers (`select` /
  `multiSelect` with `search: true` and `/ether/options/{key}`) are known to work only in the
  Settings drawer. Whether a page form draws them is unknown. There is no evidence a plugin can add
  an item-detail panel.
- **Writes:** `kinds.upsert` can rewrite any item at any time. The whole item is sent (fields are
  replaced), with ≤ 1,000 items a call and a 30 s deadline.

## Live checks (2026-11-27, ticket 02)

Checked against the live test Ether on 32720 (v0.3.22, 37b6e0200) with a throwaway test add-on
(`community.fizzwhirl.local-probe`, installed with one picked test folder, then removed), against
Ether's source at the same commit, against live StashDB, against stash-box's source (96fb033,
2026-11-01) and against StashFlow's source (1.44.0, bfc822d, 2026-11-26).

### StashDB does not accept MD5 (changes decisions 2 and 6)

- **How checked:** 800 StashDB Scenes sampled across five orderings (newest, oldest, popular, by
  date, by title) carried 48,202 OSHASH and 6,154 PHASH fingerprints on the popular 300 alone, and
  **no MD5 anywhere**. stash-box's source explains it: "Remove MD5 hash support"
  (stashapp/stash-box#1040, a67e015, 2026-02-17) strips every MD5 from lookups, submissions and
  edits (`internal/api/fingerprint_filter.go`, `resolver_query_scene.go`).
- **Consequence:** a whole-file MD5 can never produce a Fingerprint match against StashDB. Until
  Ether computes oshash or phash, the only way to identify a file is the name Match on its filename
  (decision 11's second rule). MD5 still works for the file's own identity (moves, copies, Ignored,
  decisions 6 and 15), since it never leaves the add-on. ADR 0006's "MD5, which StashDB also
  accepts" is wrong. The oshash ask (ticket 17) is now what turns on fingerprint matching at all.
  The owner decided matching by name and folders until then (decision 22).

### StashDB's fingerprint query

- **Name and shape:** `findScenesBySceneFingerprints(fingerprints: [[FingerprintQueryInput!]!]!): [[Scene]!]!`.
  One inner list per file, each entry `{hash, algorithm}` with algorithm `MD5`, `OSHASH` or `PHASH`.
  The answer is one list of Scenes per file, in the same order, matching any of that file's
  fingerprints. **There is no duration on the input**: each returned `Fingerprint` carries its own
  `duration` (and `submissions`, `reports`), so the duration check is done on the answer.
- **Batch size:** at most **40 files** a call. 41 answers HTTP 200 with the error `too many scenes`
  (checked live; `len(sceneFingerprints) > 40`, `resolver_query_scene.go:29`). 40 files took ~1 s,
  40 files of five fingerprints each ~1.3 s.
- **Many results:** no cap seen. One hash returned 332 Scenes.
- **Hash format:** OSHASH and PHASH are 16 hex digits, parsed as a 64-bit integer. Bad hex is an
  error naming the entry (`invalid fingerprint hash: strconv.ParseUint…`, path
  `[…, "fingerprints", 0, 0, "hash"]`), and it fails the whole call. **A hash longer than 16 digits
  is read as 0** (`UnmarshalFingerprintHash`, `internal/models/scalars.go`), which matched 332
  Scenes whose PHASH is `0000000000000000`. Matching is on the number, whatever the algorithm
  named (only PHASH can also match by distance). So never send anything but a 16-digit hash, and
  treat a PHASH of 0 as no fingerprint.
- **MD5 entries** are dropped before the lookup and answer an empty list, with no error.

### `media.probe` on a local `file` source: works

- **How checked:** an action called `ether.media.probe({pattern: "file", path})` on files in the
  picked folder. Needs `permissions.media: "probe"` and `folders: "read"`.
- **Answer:** `{durationSec, container, width, height, sizeBytes}`: `clip.mp4` 12 s mp4 640×360,
  `clip.mkv` 12.023 s mkv, `sub/hd.mp4` 5 s 1280×720. 1–3 ms each on small files. The path may be
  relative to the picked folder or absolute inside it; `pattern` may be left out when only `path`
  is given.
- **Not a video:** a random-bytes `.mp4`, a `.txt` and a `.jpg` each fail in ~140–190 ms with
  `host_error` "transcode: native probe incomplete: … ffprobe: exit status 1 …". That is the "set
  aside" signal (decision 13).
- **A missing file fails as `forbidden`** ("file is outside the folders granted"), the same as a
  path outside the folders. A file that goes between listing and probing must be retried, not set
  aside. `..` is refused ("path traversal is not allowed").
- **Where it may run:** jobs, actions, schedules and other background calls only. From an adapter
  route it is refused (`media.probe cannot run on viewer or client request path …`), so probing
  belongs in the scan job. 60 calls a minute per plugin, 10 s a call (`host_media.go`).
- **Cache (source read, not tested):** results are cached by plugin and path, and a cached result
  is refused only if the size differs (`kindresolver_probe.go`, `cachedSourceProbe`). A file
  replaced in place with one of the same size would get the old probe.
- No Ether ask is needed for the probe.

### A resolver answer of `{pattern: "file", path}` plays through the adapter

- **How checked:** an adapter route answering `{status: 200, body: "", media: {itemRef}}` (the
  Stash adapter's stream route does the same), and a resolver answering
  `{sources: [{id: "vid", pattern: "file", path: "clip.mp4", mime: "video/mp4"}, …]}`. The fetch
  returned 200 `video/mp4`, byte-identical to the file, and a `Range` request 206.
- **The item must be upserted with `playable: true`**, or Ether answers 409 `no_source` without
  asking the resolver (`internal/plugins/adapters/kindresolver.go:550`, `!item.Playable`). Scene items already are.
- Paths are checked against the picked folders on every open, through the folder's own directory
  handle (`validateLocalFile`, `openGrantedLocalFile` in `adapters/streams.go`).

### An image from a picked folder can be served: yes, through the resolver

- Ether's `art` reply only serves URLs (`ServeFrontendArt` fetches `item.Art[].url`), and plugins
  never read file contents. But the same `media` reply with `source: "pic"`, answered by the
  resolver as `{id: "pic", pattern: "file", path: "poster.jpg", mime: "image/jpeg"}`, returned 200
  `image/jpeg`, byte-identical. So the screenshot route can answer a Local Scene's picture this
  way. Keep picture sources after the video ones: an automatic play opens the first source.

### `folders.list` beyond 1,000 entries: it cannot be read completely

- **How checked:** a folder of 1,501 entries (1,500 files and a subfolder) returned exactly 1,000,
  in directory order (unsorted on APFS: `f1154`, `f0538`, …), the subfolder among them. There is no
  cursor, offset or sort (`FoldersList` in `internal/plugins/host.go` calls `ReadDir(1000)` once).
  `big/` and `big` gave the same 1,000. `folders.stat` reads any one known name (`big/f1499.txt`
  worked), but names past the cut cannot be found.
- Ether's own local-folders example says the same and refuses a directory at the limit
  (`sdk/examples/local-folders/README.md`).
- **Consequence:** "paged by subfolder" only helps when a folder's entries are subfolders. A
  folder holding more than 1,000 files can only be flagged (its listing is never proof of absence,
  decision 5). The fix is an Ether ask: a cursor on `folders.list`. Add it to ticket 17's draft.
- Also: a symlink whose target leaves the folder is dropped *after* the 1,000 are read, so a
  truncated listing can come back with fewer than 1,000 entries. A file's `size` and `mtime` are in
  each entry (seconds). The `root` argument must be exactly a picked folder; a subfolder of it as
  root is `forbidden`.
- `folders.hash` (sync) gave `{size, modTime, crc32, md5, sha1}`.

### Search pickers on a console page: no

- **How checked:** Ether's source (`toFieldDef` in `web/src/viewspec/widgets.tsx`). A page's
  `ether.settingsForm` takes only `text`, `secret`, `duration`, `readonly`, `number`, `bool`,
  `select`, `list`, `bytes` and `group`. `select` keeps only its static `options`; `search` is
  ignored and `/ether/options/{key}` is never asked. A `multiSelect` field makes the whole form
  draw an error ("unknown field kind"). Install accepts such a page anyway. Not seen drawn: the
  console needed a sign-in.
- **Consequence:** the Local Scene editor takes Performers, Studio and Tags as text resolved
  against the Catalogue (or a static `select` for short lists). Search pickers on pages go into the
  Ether ask.

### StashFlow has a scene edit screen

- **How checked:** StashFlow's source, 1.44.0. `scene_edit_page.dart` opens from the edit button
  (and menu entry) on every Scene's page. Title, details and date are text; Studio, Performers and
  Tags are chosen with a picker that searches through `findStudios`, `findPerformers` and
  `findTags`, so they arrive as ids the adapter gave. It also offers scraping (`scrapeSceneURL`,
  `scrapeSingleScene`, refused today) and "generate phash" (`metadataGenerate`).
- **What Save sends** (`saveScrapedScene`, `graphql_scene_repository.dart:745`; mutation selects
  only `id`): `id`, `organized: true`, `performer_ids` and `tag_ids` (always, the full list),
  `title` and `details` (only when not empty), `date` (`YYYY-MM-DD`, when set), `urls` (when any),
  `studio_id` (when one is chosen) and `cover_image` (a data URL, only after a scrape with an
  image). So StashFlow **cannot clear** a title, details, date or Studio: an empty one is simply not
  sent. Ratings still go as `{id, rating100}`.

### Live checks of the add-on (2026-11-28, Ether `50d70b575`, add-on `101f8e9`)

- **Missing past the wait: works.** With `localMissingDays` set to 0 one healthy scan removed the
  Missing file's record, its Local Scene's item and its `local/missing-scenes` entry; `findScene`
  answered null. Set back to 7.
- **Un-picking every folder: works.** With both folders taken out of the grants, the scan changed
  nothing and held back, naming both folders and their 13 files; records, Local Scenes and the
  healthy-scan clock were untouched. Picking them again cleared the hold.
- **A Local Scene's file replaced in place (new contents, same path): not a fold.** The file was
  identified as the StashDB Scene its new contents match, and the Local Scene left at once (its
  last file gone), its item deleted; its Watch history stayed in the add-on's store and nothing was
  merged into the StashDB Scene. Putting the old contents back brought the Local Scene back with
  its history. The spec didn't cover this case: decision 25 makes it fold (ticket 30).
- **A fold, after decision 25 (add-on `291c97b`): works.** `garden walk.mp4`, a Local Scene with
  1 play, 1 O and a 12 s resume point, was overwritten with a copy of a file StashDB knows by
  fingerprint. One scan folded it into `Sharing The Bed` (play, O and resume point carried, listed
  in `local/folds`), and the Local Scene left search while its item is kept for the merges. The
  first try (`9299b06`) missed it: a copy of a file already in the library takes the
  same-contents path, which now folds too.
