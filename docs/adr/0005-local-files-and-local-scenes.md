---
status: accepted (2026-11-27, branch feature/local-library)
---

# The owner's own files are a second file source, and unknown ones become Local Scenes

ADR 0001 says the plugin contains no file source of its own: Ether's indexers find Releases.
The owner also keeps video files in their own directories, on local disks and network shares,
and wants them played. So **directories the owner picks in Ether are a second file source**.
A file identified as a StashDB Scene becomes that Scene's **Local file**. It is played before
any Release, and Releases are still searched for when a Viewer opens or plays the Scene, so
another version can be chosen. Ether reads the directories and serves the bytes (read-only
`folders` and the `file` playback pattern). The plugin itself still reads no file contents.

A file StashDB does not know becomes a **Local Scene**: a full Scene with an id the plugin
owns. It is browsable, filterable and playable, keeps Watch history, and sits in the
**Unmatched** Group. Its Performers, Studio and Tags still come from the Catalogue. This
widens "the Catalogue comes from StashDB" to "the Catalogue is StashDB plus Local Scenes", and
it ends the code's assumption that every Scene id is a StashDB UUID.

## Considered options

- **Keep unmatched files to one side**, listed only on an Unmatched page and never mixed into
  browsing. Rejected: the owner wants to edit them and watch them like any other Scene.
- **An "Unmatched" Studio** owned by the plugin. Rejected: once the owner sets a Local Scene's
  real Studio, the Scene would leave it, so a Group is the stable home.
- **Free-text Performers, Studios and Tags** on Local Scenes. Rejected: StashFlow's Performer
  and Studio screens need a real record behind each name.

## Consequences

- A Local file brings its StashDB Scene into the library even when the import's Tag or Studio
  exclusions would leave it out.
- When StashDB later recognises a Local Scene's file (a Fingerprint match, never a name Match
  alone), the Local Scene is folded into the StashDB Scene automatically. Watch history is
  merged, and the owner's edits give way to StashDB's details.
