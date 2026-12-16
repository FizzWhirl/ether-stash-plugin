---
status: accepted (2026-11-27, branch feature/local-library; corrected 2026-11-27: StashDB takes no MD5, so name and folders until then, see the end); Ether has given oshash and phash since v0.3.24 (braedonsaunders/ether#857, local-library ticket 18), and the decision holds
---

# Perceptual hashes come from Ether, not a helper program; until then, the file's name and folders

Matching a local file to StashDB works best with a phash, the fingerprint most StashDB Scenes
carry, and its companion oshash. An Ether plugin cannot compute either. Its runtime is QuickJS,
with no processes (so no ffmpeg), and `folders` returns digests (crc32, md5, sha1), never file
contents. **So we ask Ether to compute oshash and phash for picked folders, plus frame
thumbnails, which need the same ffmpeg work.** Until Ether ships them, a file is matched by its
whole-file MD5 (which StashDB also accepts), then by a name Match on its filename, both confirmed
by duration. When phash arrives, files already matched are rechecked.

## Considered options

- **A sidecar helper** the owner runs beside the files, computing phash and oshash with ffmpeg
  and handing them to the add-on (the pattern the RomM add-on uses). Rejected: one more program
  to install and keep running, for something Ether can do once for every plugin.
- **No phash at all**, matching on MD5, filename and duration only. Rejected as the end state:
  far fewer StashDB Scenes carry an MD5, so many owned files would stay Unmatched. It is the
  interim instead.

## Consequences

- A file's identity is its MD5 until oshash exists. Ether hashes one file at a time in the
  background, so the first scan of a large library is slow, and a moved file is paired by size
  and duration at once, then confirmed by MD5.
- Local Scenes have a placeholder picture, or an image beside the video, until Ether can supply
  frames.

## Correction (2026-11-27, live checks)

StashDB does **not** accept MD5: stash-box removed MD5 support on 2026-02-17
(stashapp/stash-box#1040), and 800 sampled Scenes carry only OSHASH and PHASH. Until Ether ships
oshash or phash, a file can only be matched by its filename, confirmed by duration. MD5 remains a
file's own identity inside the add-on. The owner decided (2026-11-27) that until then a file is
matched by a name Match on its filename, then on its filename with its folder names, confirmed by
duration; see the
[grilling notes](../local-library/grilling-notes.md#live-checks-2026-11-27-ticket-02).
