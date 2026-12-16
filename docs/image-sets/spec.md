# Spec: a Release named as an image set is never a Scene

Labels: `ready-for-agent`
Branch: `feature/image-sets`
Sources: the review of another Ether add-on, [docs/research/theporndb-plugin.md](../research/theporndb-plugin.md)
("What to learn or take", item 6); `matchesRefined` and `releaseMatchesScene` in
`src/matching/rule-f.ts`; `isPackFor` in `src/playback/pack-rule.ts`;
[CONTEXT.md](../../CONTEXT.md) (Scene, Release, Pack, Match). Decisions:
[grilling-notes.md](grilling-notes.md). Tickets: `.scratch/image-sets/issues/`.

## Problem Statement

Groups post a Scene's photos under the Scene's own name with `IMAGESET` near the end:
`Nubiles.net_13.05.06.Kamilla.Slim.Beauty.XXX.IMAGESET-FuGLi`. The name carries the Studio, the
date, the Performer and the title, so it Matches the Scene. In the search harvest of 2026-11-21,
3 of the 4 image-set names Match their own Scene. The fourth,
`Eve.Angel.AMKingdom.XXX.Imageset.Pack.HULK`, is taken as a Pack for its Performer.

Each one costs a Usenet check or a debrid check and a place among the Scene's kept Releases. When
it is the best kept Release, Ether opens it and finds no video. A Pack of image sets is read for a
file list that holds no video.

## Solution

A Release whose name has an image-set word is not a Scene. It never Matches by code, by rule (f)
or by any refinement, and it is never a Pack for a Scene. The words are set-words only:

- `imageset`, `imgset`, `picset`, `photoset`, each as one word, split by a separator (`image.set`,
  `IMG_SET`, `Photo Set`), or plural.
- Bare `photos`, `pics`, `images` or `img` are not image-set words. Real titles use them
  (`Taking Photos With A Dildo`).

## User Stories

1. As a Viewer, I want an image set never offered as the Scene, so that Play opens a video.
2. As a Viewer, I want the Scene's real Releases checked first, so that Play finds one sooner.
3. As a Viewer, I want a Scene whose title says "photos" found as before, so that nothing I could
   play stops playing.
4. As an Owner, I want image-set Packs left unread, so that the add-on's Pack reads go to Packs
   that hold video.

## Implementation Decisions

- **One word list** (`IMAGE_SET_WORD`) in `src/matching/rule-f.ts`, beside `PACK_WORD` and
  `EXTRA_WORD`: whole words, case-insensitive, with the separators listed above.
- **Where it applies:**
  - `releaseMatchesScene` refuses an image-set name before either path, the same place
    `docs/release-codes/` puts its conflicting-code check, so Plays, Release hints and Local files
    by name all refuse it.
  - `isPackFor` refuses one too.
  - As built: Local files' name reading (`scenesNamed` in `src/local/identify.ts`) refuses one
    on the whole read first, because its undated fallback reads only the words before the tech
    tail and so never sees the set-word.
  - Files inside a Pack are judged by `isVideoFile` already, so they need nothing.
- **The refusal reason** is named by `docs/refusal-reasons/`, built after this ("image set").
  This spec only refuses.

## Testing Decisions

- Through `releaseMatchesScene` and `isPackFor`, in `test/rule-f.test.ts`'s and
  `test/packs.test.ts`'s styles.
- Cases:
  - The three harvest names above are refused for their Scenes, with their Studio, date,
    Performer and title.
  - `Eve.Angel.AMKingdom.XXX.Imageset.Pack.HULK` is not a Pack for Eve Angel.
  - `IMG_SET`, `Photo.Sets` and `picset` are refused.
  - A Scene titled `Taking Photos With A Dildo` still Matches its Releases.
  - A title with `Image` alone (`Mirror Image`) still Matches.
- Measured before and after:
  - the 358 labelled names (`test/rule-f.test.ts`): found unchanged, wrong 0;
  - the verdict snapshot (`test/rule-verdicts.test.ts`): only image-set names lost, each read;
  - the search harvest: the image-set names lost, listed in the tickets log.

## Out of Scope

- Bare `photos`, `pics`, `images`, `img`, `galleries`.
- Judging a Release by its file list (images inside, no video). Ether's open already refuses a
  Release with no video.

## Further Notes

- The other add-on refuses `imageset`, `image set`, `picset`, `pic set`, `photoset`,
  `photo set` and `galleries`. `galleries` is left out here because no harvest has it, and the
  Owner allowed set-words only.
