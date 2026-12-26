# Spec: a Scene's code written with any separators, and a Release carrying another code

Labels: `closed` (not built, Owner 2026-12-04: grilling-notes.md decision 5)
Branch: `feature/release-codes`
Sources: the review of another Ether plugin's matcher, [docs/research/theporndb-plugin.md](../research/theporndb-plugin.md)
("What to learn or take", items 1–2); `codeMatches` in `src/matching/rule-f.ts`;
[CONTEXT.md](../../CONTEXT.md) (Scene, Release, Match, Pack). Decisions:
[grilling-notes.md](grilling-notes.md). Tickets: `.scratch/release-codes/issues/`.

## Problem Statement

A Scene with a trusted code (letters and digits, five characters or more: `SSIS-123`,
`FC2-PPV-1234567`) Matches a Release that carries the code. Today it does so only when the
Release writes the code as the same words in a row (`SSIS 123`, `ssis.123`) or as one word
(`SSIS123`). A Release that splits it differently is missed. `FC2PPV-1234567` and
`FC2-PPV_1234567` are both missed for `FC2-PPV-1234567`, and the Scene then needs rule (f)'s
Performer, date and title, which such names rarely carry.

The code path also never asks whether the Release names another Scene of the same series as well.
`SSIS-123 SSIS-124 SSIS-125` carries `SSIS-123`, so it Matches the Scene `SSIS-123`, even though
it holds three Scenes. If kept, it plays as the Scene, and it may be the wrong file or a
compilation.

## Solution

- A trusted code Matches when the Release carries its letters and digits as consecutive whole
  words, however those words are split or joined. Compare the squashed code with each squashed
  run of the Release's words (`FC2PPV-1234567`, `fc2 ppv 1234567`, `SSIS_123`). Runs of whole
  words only: `SSIS-1234` and `XSSIS-123` stay non-Matches for `SSIS-123`.
- A Release that carries the Scene's own code and also a second code of the same series never
  Matches the Scene, by code, by rule (f) or by any refinement. Same series means the same letters
  with another number of the same width (`SSIS-124` beside `SSIS-123`). The second code must stand
  as a code on its own, so a resolution or a date written after the code is never read as one
  (`LTP147 [720p]`, `LTP147 28.12.2022` stay the Scene's: see "A conflicting code"). The check
  sits in `releaseMatchesScene`, so every caller (Plays, Release hints, Local files by name)
  refuses it alike. A refused name is not handed to Pack matching: it is a Pack only if it has a
  pack word (`isPackFor`), as before.

## User Stories

1. As a Viewer, I want a Scene whose code a Release writes as `FC2PPV-1234567` or `SSIS_123` to be
   found, so that it plays.
2. As a Viewer, I want a Release that holds the Scene and other Scenes of its series never to play
   as the Scene, so that I get the Scene I chose.
3. As a Viewer, I want every Release that Matched before to Match still, except those naming
   another code of the series, so that nothing I could play stops playing.
4. As an Owner, I want the rule to come from the code's shape alone, with no Studio or code
   prefix listed by hand, so that it holds for every Studio.

## Implementation Decisions

- **Squashed runs.** In `codeMatches`, for each trusted code, slide over the Release's words
  (`words()`, as today) and compare `squash(code)` with the joined words from `i` to `j`. Stop a
  run once its length passes the code's. The existing "same words" and "one word" cases become
  special cases of this and go.
- **Which codes are trusted** is unchanged: `trustedCode` (letters and digits, `MIN_CODE_LENGTH`),
  from the Scene's own code or a code-shaped start of its title (`TITLE_CODE`).
- **A conflicting code: the code's shape, read strictly.**
  - **Which codes take part.** Only a code of the series shape: a series of letters (one word,
    or several words joined, such as `FC2 PPV`), then a number of 3 to 7 digits, then at most two
    letters (`SSIS-123`, `FC2-PPV-1234567`, `SSIS-123C`). StashDB's other trusted codes take no
    part, because a slug or a hash has no series: `the-katt-chronicles-vol-1`,
    `DDC1725D43B45C14…`, `scarlett-returns4k`.
  - **What counts as another code.** The series' letters as whole words (or the start of one
    word), followed by one separator at most and one whole word of digits. That word may carry up
    to two letters after its digits, and it is never joined to the word after it. Its number
    differs from the Scene's but has as many digits, ignoring leading zeros. Three things are
    never read as another code:
    - a resolution (`720p`, `2160p`);
    - a word of the name's date;
    - two words of digits joined together.
  - **Why it is read this strictly.** Measured 2026-12-03 on the harvests' 273 Scene-and-name
    pairs whose Scene has a trusted code. Reading another code as any run of whole words that
    squashes to the letters and another number refused 3 of `LTP147`'s 3 right Releases:
    `LTP147 [720p]` read as `ltp147720`, and `LTP147 28.12.2022` as `ltp14728`. It found no real
    conflict.
  - **Suffixes.** The same number with a different suffix conflicts only when both sides have a
    suffix (`SSIS-123A` against `SSIS-123B`). `SSIS-123-C` and `SSIS-123C` are the Scene's own.
  - **Only the letters are compared**, so `SSIS-123` and `SSNI-124` do not conflict.
- **Where it applies.** `releaseMatchesScene(scene, release)` refuses a conflicting Release
  before either path. It is checked against every caller (2026-12-03):
  - Through `releaseMatchesScene`, all refuse alike: a Play's searches (`search.ts`), the
    recent-release feed (`feed.ts`), TPB Pack leads' video lines (`pack-leads.ts`), TPB hints
    (`hints/tpb.ts`) and Local files by name (`local/identify.ts`).
  - `codeMatches` stays a yes-or-no on carrying the code. That keeps unchanged what its other
    callers do:
    - `mayBeAnothers`, `namesAnother` and `withoutOtherScenes` exempt a Release that carries the
      Scene's code. A conflicting one never reaches them, because `releaseMatchesScene` has
      already refused it. `namesAnother` asks `releaseMatchesScene` about the other Scene, which
      refuses too, since the conflict holds both ways.
    - `in-pack.ts` and `tiebreak.ts` score a Pack's files by code. A file inside a Pack is judged
      on its own name, so the rule stays out of them.
  - `compilationMatches` needs no change: the refusal comes before it.
- **The refusal reason** is named by `docs/refusal-reasons/`, built after this ("another code").
  This spec only refuses.

## Testing Decisions

- In `test/rule-f.test.ts`'s style, through `releaseMatchesScene`. Prior art: the code tests
  there and in `test/local-name-match.test.ts`.
- Cases:
  - `FC2PPV-1234567`, `FC2-PPV_1234567`, `fc2 ppv 1234567` and `SSIS_123` Match their Scenes.
  - `SSIS-1234`, `XSSIS-123` and `SSIS-12` do not.
  - A Studio's numeric id (`259039`) is still never a code.
  - `SSIS-123 SSIS-124` refuses `SSIS-123`, and so does a Release that would Match by rule (f)
    with a second code in it.
  - `SSIS-123 SSNI-124` does not conflict.
  - `SSIS-123-C` and `SSIS-123C` for `SSIS-123` do not conflict (no suffix on the Scene).
  - A date or a resolution after the code is not a second code. The three real names stay
    Matched: `LegalPorno AnalVids - Valentina Milan LTP147 [720p] [22.12.28].mp4`,
    `[LegalPorno] Valentina Milan LTP147 (28.12.2022)` and
    `LegalPorno Valentina Milan LTP147  28.12.2022 1080p`.
  - `SSIS-123 SSIS-1234` does not conflict (another width), and `ssis00124` beside `SSIS-123`
    does (leading zeros ignored).
  - A slug or hash code (`the-katt-chronicles-vol-1`) never conflicts.
  - Callers that use `codeMatches` alone (`in-pack.ts`, `tiebreak.ts`) score a Pack's files as
    before.
- Measured before and after:
  - the 358 labelled names (`test/rule-f.test.ts`): found must not fall, and wrong stays 0;
  - the verdict snapshot over the studio-naming harvests (`test/rule-verdicts.test.ts`): each name
    gained or lost is read by hand before the snapshot is renewed;
  - `test/fixtures/search-harvest-2026-11-21.json`: names gained and lost, listed in the
    tickets log.

## Out of Scope

- Other code shapes (date-coded Studios, `CD1`/`part1` suffixes): wait for a harvest that shows
  Matches lost (the review's item 7).
- A second catalogue of coded Scenes (JAVStash): an ADR, not this spec (the review's item 8).
- Reading a Studio's own numeric ids or slugs as codes.

## Further Notes

- Measured 2026-12-02 in the review: on the 358 names, the other plugin found 203 and ours 328,
  both with no wrong Match. Its code rules are the part worth taking. Its whole matcher is not.
