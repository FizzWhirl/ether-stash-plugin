# Spec: the local library

Labels: `ready-for-agent`
Branch: `feature/local-library`
Sources: [grilling notes](grilling-notes.md) (decisions 1–21, facts, upstream asks),
[ADR 0005](../adr/0005-local-files-and-local-scenes.md), [ADR 0006](../adr/0006-phash-from-ether.md),
[CONTEXT.md](../../CONTEXT.md) for vocabulary.

## Problem Statement

The owner keeps video files in their own directories, on local disks and on network shares. The
add-on only knows how to play Releases that Ether's indexers find, so none of those files can be
browsed or played through StashFlow. Files that are a StashDB Scene should simply make that Scene
play, at once. Files that StashDB does not know have nowhere to go at all. Directories also come and
go (a NAS mount drops and leaves an empty folder), and a naive scanner would wipe Scenes, edits and
Watch history whenever that happens.

## Solution

The owner picks one or more directories in Ether. The add-on scans them on a schedule, and on demand,
looking only at what changed. StashDB takes no MD5, so until Ether could give oshash or phash, each
new video was identified only by a name Match on its filename, read with its folder names when the
filename alone matches nothing, and always confirmed by duration. Ether now gives oshash and phash
(v0.3.24, ticket 18): a Fingerprint match against StashDB comes first, the name Match after it.
Every file is fingerprinted from its first scan (2026-11-27: the one-off recheck of files scanned
before fingerprints was dropped; no build without them was ever installed).

- A file identified as a StashDB Scene becomes that Scene's **Local file**. The Scene is Available
  and plays the Local file first. Other versions are still searched for when a Viewer opens or plays
  it.
- A file StashDB does not know becomes a **Local Scene** in the **Unmatched** Group. Its details are
  filled in automatically from the file name, folder and probe, marked **Guessed**, and the owner can
  edit them, choosing Performers, Studio and Tags from the Catalogue.
- Files that disappear become **Missing** and are only removed after a safe wait, and never because
  a whole directory suddenly looks empty.
- The owner can remove a file from the library (**Ignored**) and restore it later.
- When StashDB later recognises a Local Scene's file, the Local Scene folds into the StashDB Scene,
  with its Watch history merged.

## User Stories

### Setting up

1. As the owner, I want to pick one or more directories in Ether for the add-on to read, so that my own files join the library.
2. As the owner, I want to mix local disks and network shares as directories, so that all my storage counts.
3. As the owner, I want the add-on to read my directories without being able to change or delete anything in them, so that my files are safe.
4. As the owner, I want scans to run on a schedule I can change (hourly by default), so that new files appear without my doing anything.
5. As the owner, I want a Scan now button in the console, so that I can pick up a file I just added straight away.
6. As the owner, I want to see a scan's progress (files listed, waiting to be identified, identified, set aside), so that I know a first large scan is working.

### Scanning

7. As the owner, I want a scan to look only at what changed since last time (new, changed and gone files), so that a large library doesn't get re-read every hour.
8. As the owner, I want every file considered whatever its extension or size, so that nothing I own is missed because of its name.
9. As the owner, I want a file that isn't a valid video to be set aside quietly, and not looked at again until it changes, so that stray files cause no errors or noise.
10. As the owner, I want non-video files never hashed, so that scans don't waste time reading them.
11. As the owner, I want a very large folder (more than 1,000 entries) read completely, so that files past the first 1,000 aren't treated as missing.

### Identifying files

12. As the owner, I want each new video matched to a StashDB Scene by its fingerprint first, once Ether can give oshash or phash, so that it is identified by its content, not its name.
13. As the owner, I want a video with no fingerprint match to be matched by its filename, and by its filename with its folder names when the filename alone matches nothing, so that well-named and well-filed files are identified today.
14. As the owner, I want every match confirmed by duration (within about 5%), so that trailers, previews and misnamed files are never matched to the wrong Scene.
15. As the owner, I want a fingerprint shared by several Scenes settled by the clearly closest duration, and left Unmatched otherwise, so that nothing is guessed.
16. As the owner, I want a filename that fits more than one Scene left Unmatched, so that a doubtful file never lands on the wrong Scene.
17. As the owner, I want matching to use oshash and phash from each file's first scan, so that more of my files are identified over time. (Until 2026-11-27 this read "with every file rechecked then"; no build without fingerprints was ever installed, so there is nothing to recheck.)

### Playing

18. As a Viewer, I want a Scene with a Local file to play that file straight away, so that I don't wait for any search.
19. As a Viewer, I want other versions (Releases) searched for in the background when I open or play a Scene with a Local file, so that I can choose a different version if I want one.
20. As a Viewer, I want the versions menu to list each Local file by resolution, above any Releases, so that I can pick one.
21. As a Viewer, I want the highest-resolution Local file played by default (the larger file on a tie), so that I get the best copy.
22. As a Viewer, I want my choice of version remembered for that Scene, so that it plays the same file next time.
23. As a Viewer, I want a Scene with a Local file to count as Available, so that it shows in Available-only browsing.
24. As the owner, I want Scenes with a Local file left out of the ahead-of-time search, so that my indexers aren't flooded during a first scan.

### Local Scenes

25. As the owner, I want a video StashDB doesn't know to become a Local Scene, so that I can still browse, filter and play it in StashFlow.
26. As a Viewer, I want Local Scenes to keep Watch history (plays, resume, O-count, rating) like any other Scene, so that they behave the same.
27. As the owner, I want every Local Scene in an Unmatched Group, whatever details it has, so that I can find them all in one place.
28. As the owner, I want a Local Scene's details filled in automatically from its file name (Studio, Performer and alias names, dates), its folder names and its probe (duration, resolution), so that it looks complete as soon as it's found.
29. As the owner, I want auto-filled details marked Guessed until I confirm or change them, so that I know what to check.
30. As the owner, I want auto fill to propose only Performers, Studios and Tags that exist in the Catalogue, so that every name links to a real record.
31. As the owner, I want a Local Scene with no known Studio to have none, so that it isn't filed under a false one.
32. As the owner, I want every unmatched valid video to become a Local Scene however short, so that nothing is hidden from me. I remove what I don't want.
33. As a Viewer, I want a Local Scene's picture taken from an image beside the video (`movie.jpg`, `poster.jpg`, or the video's own name), or a placeholder card with its title and resolution, so that it isn't a blank tile.

### Editing

34. As the owner, I want an editor in Ether's console for Local Scenes, so that I can correct their details.
35. As the owner, I want to edit a Local Scene's title, date and details as free text, so that I can describe it properly.
36. As the owner, I want to set a Local Scene's Studio, Performers and Tags by choosing from the Catalogue, so that StashFlow can link them.
37. As the owner, I want to confirm Guessed details without changing them, so that they stop showing as Guessed.
38. As the owner, I want StashFlow scene edits accepted for Local Scenes when StashFlow sends them, so that I can edit from my phone where it allows.
39. As the owner, I want Scenes from StashDB to stay read-only, so that StashDB's details remain the truth.
40. As the owner, I want my edits to a Local Scene to be the same for every Viewer, so that the library is consistent.

### Moves, copies and removals

41. As the owner, I want a moved or renamed file to keep its Scene, my edits and its Watch history, so that reorganising folders loses nothing.
42. As the owner, I want a moved file recognised at once by its size and duration, and confirmed by MD5 in the background, so that it doesn't vanish and reappear.
43. As the owner, I want a copy of a file to become a second Local file of the same Scene, so that duplicates don't make duplicate Scenes.
44. As the owner, I want a file that's gone to become Missing, its Local Scene hidden but kept, so that a brief disappearance loses nothing.
45. As the owner, I want a Missing file removed only after 7 days of healthy scans (a setting), so that removals are deliberate.
46. As the owner, I want a returning Missing file to bring back its Scene, edits and Watch history, so that a remount restores everything.
47. As the owner, I want a scan to change nothing, and warn me, if any directory is unreachable or empty, so that a dropped share never wipes my library.
48. As the owner, I want a scan that would lose more than 10% of a directory (a setting), or a whole subfolder, only to flag the files until I confirm, so that large losses need my say.
49. As the owner, I want to remove a file from the library, marking it Ignored, so that a file I don't want stops appearing.
50. As the owner, I want an Ignored file to stay ignored when it is moved or renamed, so that I only remove it once.
51. As the owner, I want a list of Ignored files in the console where I can restore any of them, so that a removal is never final.
52. As the owner, I want a file I delete from disk after ignoring it dropped at once, without the 7-day wait, so that I'm not reminded of it.
53. As the owner, I want removing a Local file from a StashDB Scene to remove only that file, so that the Scene stays in the Catalogue.
54. As the owner, I want a list of Missing files and the reason for each held-back scan, so that I can see what the safety rules are doing.

### Later recognition

55. As the owner, I want Local Scenes rechecked against StashDB now and then, so that newly fingerprinted Scenes are found. (Until 2026-11-27 also "and all of them when phash arrives": phash is there from each file's first scan, and one Ether could not give is asked for again on the slow relook.)
56. As the owner, I want a Local Scene that now has a Fingerprint match folded into the StashDB Scene automatically, so that I don't have to do it by hand.
57. As the owner, I want a name Match alone never to fold a Local Scene, so that only hard evidence replaces a Scene I built.
57a. As the owner, I want a Local Scene's file replaced in place (a better copy downloaded over it) to fold the Local Scene when StashDB knows the new contents by fingerprint, so that its Watch history follows the file. (Decision 25, 2026-11-28.)
58. As a Viewer, I want my Watch history carried across when a Local Scene folds (plays and O-count added, the later last play and its resume point, an existing rating kept), so that nothing I did is lost.
59. As the owner, I want a list of Local Scenes that were folded into StashDB Scenes, so that I can see what changed.
60. As the owner, I want a folded Scene to take StashDB's details and picture, and leave the Unmatched Group, so that it looks like the rest of the Catalogue.

### Catalogue and visibility

61. As the owner, I want a matched file to bring its StashDB Scene into the library even when my import exclusions would leave that Scene out, so that my own files always show.
62. As the owner, I want that Scene to leave the library again if its Local file goes (removed, Ignored, or Missing past the limit), so that exclusions apply again.
63. As the owner, I want Local files and Local Scenes to follow Ether's per-Viewer library visibility and library Rules, so that the same people see the same things.
64. As a Viewer, I want Local Scenes to appear in search, filters, Performer and Studio pages like other Scenes, so that I find them the usual way.
65. As the owner, I want a Scene StashDB deletes to leave the library even when I have a Local file of it, each of its files becoming a Local Scene in Unmatched with the deleted Scene's details copied in as Guessed, so that my files stay and only StashDB's Scene goes. (Added 2026-11-28, grilling decision 23; until then such a Scene was kept for its file.)
66. As a Viewer, I want my Watch history and rating of a Scene StashDB deletes moved to the Local Scene its file becomes (as a fold merges, the other way), so that nothing I did is lost.

## Implementation Decisions

### Modules

- **Local library (new, deep module).** Owns the stored record of every file seen: path, size,
  modified time, probe result, MD5, state (waiting, set aside, identified, Missing, Ignored), and
  the Scene it belongs to. Its interface is small: *scan a root*, *process the identify queue*,
  *remove or restore a file*, *confirm a held-back loss*, and read models for the console. Inside
  are the change detection (path, size and modified time against the stored record), the paged
  listing (Ether 0.3.24 pages of 1,000, read to the end), the removal safety rule, move pairing, and the
  Ignored list.
- **File identification (new).** Given a probed and hashed file, decides StashDB Scene, Local
  Scene or nothing, by the rules in grilling decisions 11, 22 and 23. It reuses the existing name Match
  rule (rule (f)) on the filename, then on the filename with its folder names in front (nearest
  folder first), and the Scene-duration estimate already used for the length check. A read with a
  date looks Scenes up by that date and its Performers. A read with no date, or whose date names no
  Scene, is searched on StashDB by its words (`searchScenes`, the date and tech tail left out, at
  least two words, the best 25 Scenes), and a candidate must pass rule (f) as an undated Release
  name (a Performer's full name and the title words); when the read has a date, a candidate
  StashDB dates must be within ±2 days of it, as rule (f) asks of a dated Release name, and one with
  no date is judged on its title (decision 24). Either way the read must name exactly one
  Scene, within about 5% of the file's length (decision 23, ticket 26). Cost: at most one search
  per read of a file no fingerprint settled, so one to (1 + folder depth) per new or changed
  file; none for a file already a Local Scene, read again or relooked (a name Match never takes a
  Local Scene's file).
- **StashDB client (extended).** Adds the fingerprint lookup (OSHASH and PHASH; StashDB takes no
  MD5), 40 files a call, built now that Ether gives both (ticket 18), and the scene search for
  undated names (`searchScenes(term, page, per_page)`: any word may match title, code, date,
  Performers, Studio or network, more words first; ticket 26). Its shape and limits are under
  Upstream and checks.
- **Local Scenes (new).** Creates, edits, folds and hides Local Scenes. Auto fill lives here: it
  reads the file name and folder names with the existing matching vocabulary (Studio, Performer and
  alias names, dates) and proposes only Catalogue names. Each filled detail carries a Guessed mark
  until the owner confirms or edits it.
- **Scene identity (cross-cutting change).** A Local Scene's id is minted once when it is created,
  from its first Local file's MD5, with a prefix that can never look like a StashDB UUID, inside
  Ether's item-id pattern. It never changes, even if that file goes. Every place that assumes a
  UUID must accept a Local Scene id: the stream and screenshot routes, the personal mutations
  (plays, ratings, resume, O-count), `stash_ids` (none for a Local Scene), Scene lookup by id,
  paging, exclusion and title search.
- **Ether item (extended).** Local Scenes are items of the existing `scene` kind, so filters,
  search, Rules and visibility apply unchanged. New fields mark "has a Local file" (for Available
  and the console filter) and "Local Scene". Fields can never be removed or retyped once installed,
  so they are fixed before the first real install from this branch.
- **Playback (extended).** The resolver answers Ether's `file` pattern, with a path inside a
  picked root, for the chosen Local file, ahead of any Release. The versions menu lists Local files
  by resolution above Releases. The default is the highest resolution, with the larger file on a
  tie. Each Viewer's choice is remembered as Release choices are. A remembered choice stays until it is no
  longer offered (a Local file no longer the Scene's, a Release that no longer plays at once) or the
  Viewer picks again; the add-on does not guess that it failed (decision 24). The Scene's Play link
  names the remembered version with fall-back (Ether v0.3.25, braedonsaunders/ether#895): if it
  fails to open, Ether plays the Scene's other versions. A menu pick, and the stream route's own
  reply, open the named version alone. Opening or playing a Scene with a
  Local file starts the Release search in the background. These Scenes are skipped by the
  ahead-of-time (prewarm) search.
- **Groups (extended).** A new listed Group, **Unmatched**, holds every Local Scene. A Scene leaves
  it when folded.
- **Watch history (extended).** A fold merges each Viewer's history by grilling decision 17.
- **Catalogue import (extended).** A Scene that has a Local file is kept in the library despite the
  Tag and Studio exclusions, and drops out again when its last Local file goes. A Scene StashDB
  deletes is not kept for its Local file (or a Missing one): it leaves, and each of its files
  becomes a Local Scene (one per MD5, as unmatched files are) with its title, date, description,
  Studio, Performers and Tags copied in as Guessed details; a Missing file's wait carries on against
  its new Local Scene; each Viewer's history and rating move to the Local Scene of the file Play
  chose by default, merged as a fold merges (decision 17), and the versions-menu pick is dropped
  (ticket 25, decision 23).
- **Stash adapter (extended).** `SceneUpdate` accepts title, date, details, Studio, Performers and
  Tags for Local Scenes only. It stays rating-only for StashDB Scenes, and Performers, Studio and
  Tags must name Catalogue ids. As built (#208, decided 2026-12-16: Owner only): only from the one
  Viewer the Owner names in settings (`localEditInApp`, off as installed, and `localEditViewer`,
  Ether's Viewer picker: an adapter request names its Viewer, not the Owner), only for a Local
  Scene Ether lists for that Viewer (`findScene` first), with a title of at most 200 characters
  and details of at most 5,000. Anyone else is refused with where the Owner edits; a rating alone
  is every Viewer's own.
- **Console (extended).** A Local library page: scan status and Scan now, held-back scans and their
  reasons (with confirm), Missing files, Ignored files (restore), folds, set-aside files (as built,
  #211: only those with a video's name, as "Unreadable videos"), and the
  Local Scene editor: pick a Local Scene, then its settings form, pre-filled with its details,
  posts to an action (ticket 22).
- **Settings (extended).** Scan interval, the loss threshold (10%) and the Missing wait (7 days).
  No folder setting: the roots are the folders picked for the add-on in Ether (ticket 23). As
  built (#208): the switch and Viewer picker for edits from StashFlow, above.
- **Manifest.** Adds the read-only folders permission and the `events` capability, subscribed to
  `plugin.folders.changed`. The owner picks the roots in Ether.

### Behaviour contracts

- **A healthy scan.** Every root must be reachable and non-empty, otherwise the scan changes
  nothing and warns. Every folder is read to its last page; a listing that fails on any page
  proves nothing and takes nothing in for that folder.
- **The roots** are `folders.roots()` (Ether v0.3.25, #883), read at the start of every scan and
  by every schedule tick; pages and the adapter, where Ether refuses that call, go by the last
  picks a background route saw. A change of picks (Ether's `plugin.folders.changed` event, or a
  schedule tick seeing it) makes a scan due (the next schedule tick runs it). With no folder picked
  the page says to pick folders in Ether, and a scan with no files stored does nothing. With no
  folder picked and only Missing (or Ignored) files stored, a scan is not healthy (decision 5): it
  changes nothing, warns, and does not count toward the Missing wait.
- **Losses.** If more than the threshold of a root, or a whole subfolder of 3 or more files, would
  go in one scan, the files are flagged and kept until the owner confirms. A root no longer picked in
  Ether (un-picked, the last one included, or Ether's access to it revoked) is always such a loss.
  Otherwise gone files become Missing.
- **Missing.** A Local Scene whose only file is Missing is hidden but kept. A StashDB Scene stops
  counting the file (and may stop being Available). Removal comes after the wait, counted in healthy
  scans, or by hand. An Ignored file that goes is dropped at once.
- **Order of work for a new or changed file:** probe first, then MD5 (Ether's background hash job,
  one at a time, for the file's own identity), then a name Match on the filename, then on the
  filename read with its folder names (each read by its date, else by a StashDB scene search),
  then create or attach. Ether now gives oshash and phash (ticket 18), so the
  fingerprint lookup comes before the name Match: the oshash (from the MD5 job), then, when it names no Scene, the phash (its own background job). Invalid videos
  stop after the probe.
  As built (#133): the MD5 job read every new file whole, ~38 s a file on a large library, so a
  file's identity in the scan's checks (moved, copied, Ignored, a pairing confirmed, read again) is
  its oshash (`contentKey`, a 128 KiB read; a file under 64 KiB, which has none, by its MD5). A file
  is read whole, for its MD5 alone, only when it becomes a Local Scene (its id); one identified by
  its oshash keeps none, and if StashDB deletes its Scene its Local Scene's id is sixteen 0s and its
  oshash (`localSceneIdOf`).
- **Move pairing.** A new file with the same size and duration as a Missing one is attached to that
  file's Scene at once, and split off again if its MD5 later disagrees.
- **Recheck.** Local Scenes are re-looked-up on a slow schedule (every 7 days), a phash Ether could
  not give before asked for again then. A Fingerprint match folds. A name Match alone never does.
- **A StashDB deletion.** A Scene StashDB deletes leaves the library whatever Local files it has;
  its files become Local Scenes with its details, Guessed. Its item is kept hidden while each
  Viewer's history moves (their next StashFlow request, or the add-on's record alone after 30 days).
  Each move of history (a fold, a deletion) is its own, so a Local Scene that folds, comes back when
  StashDB deletes that Scene, and folds again is merged for every Viewer each time; a move that
  expires while its Scene is in the library again leaves that Scene's history where it is. Ignored
  files point at the Local Scene of their own MD5, made only when one is restored; a deleted Scene
  with only Ignored files is deleted as any other (ticket 28).

### Upstream and checks (these gate parts of the build)

Checked live on 2026-11-27 (ticket 02). Details, and how each was checked, are in the
[grilling notes](grilling-notes.md#live-checks-2026-11-27-ticket-02).

- **StashDB does not accept MD5 (decided 2026-11-27, grilling decision 22).** stash-box removed
  MD5 support on 2026-02-17 (stashapp/stash-box#1040); 800 sampled Scenes carry only OSHASH and
  PHASH. A whole-file MD5 can never be a Fingerprint match. Until Ether gave oshash or phash, files
  were identified only by a name Match on the filename and its folder names, confirmed by duration (Ether now gives both: ticket 18).
  MD5 stays the file's own identity (moves, copies, Ignored).
- **Ether asks** (filed 2026-11-27; build without them): oshash, a video phash and frame grabs on
  picked folders (braedonsaunders/ether#857), which is what makes fingerprint matching possible at
  all; a cursor on `folders.list` (#858); and search pickers in a page's settings form (#859). All three are built on Ether's
  `integration/0324` for v0.3.24 (2026-11-27), not yet released. On 0.3.24 `folders.list` always
  answers `{entries, nextCursor, truncated}`, so the scan must move to it when the add-on does.
- **Ether ask (filed 2026-11-28, integrated for v0.3.25 in `4ca08ddc1`): a preferred source that falls back** (braedonsaunders/ether#895): `frontend.streamURL(item, {source, fallback: true})`; a route's `media` reply has no fallback.
  A stream link naming a source that plays it first and goes on to the others when it fails, so a
  Viewer's remembered version can never leave a Play with nothing.
- **`media.probe` on a local `file` source: works.** It answers `{durationSec, container, width,
  height, sizeBytes}` for a path relative to (or absolute inside) a picked folder. A non-video fails
  in ~150 ms with `host_error` (set aside). A missing file fails as `forbidden`, like a path outside
  the folders, so it is retried rather than set aside. Jobs, actions and schedules only, never adapter
  routes; 60 a minute. No Ether ask needed.
- **A resolver answer of `{pattern: "file", path}` plays** through the Stash adapter's `media` reply,
  with Range. The item must be upserted with `playable: true`.
- **An image beside a video can be served:** the screenshot route answers `media` with a source id,
  and the resolver answers that id with `{pattern: "file", path: "<image>", mime: "image/jpeg"}`.
  Picture sources go after video sources.
- **A folder of any size is read completely, page by page, from Ether 0.3.24** (ticket 19).
  `folders.list` answers up to 1,000 entries a page, by name, with a `nextCursor` while more remain;
  the scan reads every page. A listing that fails on any page counts as failed: it proves nothing
  (a picked folder makes the scan change nothing, a subfolder is left out). Until 0.3.24 a folder
  over 1,000 entries could not be read completely and was flagged; that is gone.
- **A console page form draws search pickers from Ether 0.3.24** (#859): `select` and `multiSelect`
  with `search: true` ask `/ether/options/{key}?q=`. The editor picks the Local Scene, Studio,
  Performers and Tags this way (ticket 21), by id; before 0.3.24 it could take only typed names.
  A pre-filled or picked value that is JSON with a `name` is shown by that name (`SearchSetting`,
  `savedOptionLabel`), so Studio, Performers and Tags are JSON `{id, name}` (ticket 22).
- **StashDB's fingerprint query:** `findScenesBySceneFingerprints(fingerprints: [[{hash,
  algorithm}]])`, one inner list per file, answered with one list of Scenes per file. At most 40
  files a call (~1 s). No duration on the input: each returned fingerprint has its own `duration`.
  No cap on results (one hash returned 332 Scenes). Hashes are 16 hex digits; a longer one is read as
  0 and matches junk, and bad hex fails the whole call.
- **StashFlow (1.44.0) has a scene edit screen.** Save sends `id`, `organized: true`, the full
  `performer_ids` and `tag_ids`, and `title`, `details`, `date`, `urls`, `studio_id`, `cover_image`
  only when set. It cannot clear a title, details, date or Studio. Performers, Studio and Tags are
  picked with searches the adapter answers (`findPerformers`, `findStudios`, `findTags`).

## Testing Decisions

- **One seam: the add-on as Ether sees it.** Tests drive the plugin through `MemoryHost` and
  `FakeStashDB`, as the existing suites do, and assert only what a Viewer or the owner sees:
  StashFlow answers (Scenes, the Unmatched Group, versions, Watch history), the playback resolver's
  answer, and console page and action replies. Nothing tests the scanner's internals.
- **Fakes to extend:**
  - `MemoryHost`'s folders: a pretend tree with roots that can be unreachable or suddenly empty, Ether
    0.3.24's paged listings, MD5s, oshash and phash, background hash jobs, and frames.
  - A probe for local files, including invalid videos.
  - A fingerprint lookup in `FakeStashDB` (built with ticket 18).
- **Scenarios that must be covered:** a dropped share (empty root), a folder over 1,000 entries read page by page, a listing that fails part-way, a loss over
  the threshold, Missing then returning, a move, a copy, an Ignored file moved, a tie on fingerprint,
  a filename that fits two Scenes, a duration outside 5%, a fold with history on both sides, a
  matched file under an excluded Tag, a non-video file, and a Local Scene id going through every
  StashFlow route.
- **Prior art:** the playback and stash suites (end-to-end through the adapter), the groups suite
  (listed Groups), the import-scope suite (exclusions), the recheck suite (scheduled rechecks), and
  the paging invariant suite (ids through paging).

## Out of Scope

- Deleting files from disk. The folders are read-only to plugins, so it waits for Ether to offer
  folder writes.
- Computing phash, oshash or thumbnails in the add-on, or through a sidecar helper (ADR 0006).
- Near-miss "could this be…?" suggestions. Phash will cover that need.
- Free-text Performers, Studios or Tags, or any add-on-owned Studio or Tag.
- Editing Scenes from StashDB.
- A short-clip rule. Every unmatched video becomes a Local Scene.
- Watching directories for changes (Ether offers none). Scans are scheduled or on demand.
- Per-Viewer edits.
- Support for Ether versions before the one this branch targets (owner policy: latest Ether only).

## Further Notes

- The first scan of a large library is slow: Ether hashes one file at a time in the background.
  The console's progress should make that plain.
- StashFlow's Groups tab is hidden by default (Settings → Interface → Customize Tabs), so the
  Unmatched Group needs a line in the README.
- All Ether facts used here are second-hand (the RomM add-on's docs and the shared Ether notes),
  not read in Ether's source. The checks above confirm the ones the build depends on.
