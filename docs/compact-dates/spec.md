# Spec: a date written as one word, and a Studio's Pack that names its files by date

Labels: `ready-for-agent`
Branch: `feature/compact-dates`
Sources: found on live 2026-12-01 (this spec's "Further Notes"); the in-pack rule
(`src/matching/in-pack.ts` header, plan §5.4); [CONTEXT.md](../../CONTEXT.md) (Pack, Match,
Same-day Scenes, Release). No grilling: the Owner asked for this straight from the finding.
Tickets: `.scratch/compact-dates/issues/`.

## Problem Statement

Some Studios' Packs name each file by a short code and the day it came out, written as one word:
`GloryholeSwallow.SiteRip.PART.15.2025.4k.2160p.MegaPACK` holds `GH-250103_4k.mp4`,
`GH-250110_4k.mp4`, `GH-250124_4k.mp4`… The plugin reads a date only when its parts are apart
(`25 01 24`, `2025.01.24`, `24-01-2025`), so:

- such a Pack is "undated": the plugin cannot tell which of the Studio's yearly parts holds a
  Scene's day, and lists them in no useful order (a Play reads 2 of 33 in its 30 s);
- inside the Pack no file Matches the Scene: the in-pack rule's exact-date case also wants the
  Studio or the title in the file's name, and `GH-250124_4k.mp4` has neither;
- the language model, shown those names, says "none".

So a Scene of such a Studio is never found in the Packs that hold it.

## Solution

- A date written as one word of six or eight digits (`250124`, `20250124`) is read as a day where
  the name's other dates are read, when it is a real calendar day in a plausible year.
- Inside a Pack chosen for the Studio, a file that carries the Scene's exact date and is the only
  file of the Pack with that date is the Scene's, without the Studio or title in its own name.
- Packs named this way get their days, so the part holding a Scene's day is listed first.

The running-time check then judges the file: a Scene whose Studio put out one file that day but
StashDB lists two (a full Scene and an "Interview Only" cut) gets the file probed, found the
wrong length, and put aside (ticket 07 of `docs/ether-0328/`).

## User Stories

1. As a Viewer, I want a Scene of a Studio whose Packs name files by date to be found in those
   Packs, so that it plays.
2. As a Viewer, I want the Pack that holds the Scene's day searched before the Studio's other
   parts, so that Play finds it within its time.
3. As a Viewer, I want a file with the Scene's date but the wrong running time put aside, so that
   an "Interview Only" Scene does not play the full Scene of that day.
4. As a Viewer, I want a Pack that holds two files of the same day not to hand me either on the
   date alone, so that Same-day Scenes are not swapped.
5. As a Viewer, I want a six-digit number that is not a date (a resolution, a bitrate, an id that
   is not a calendar day, a year outside the plausible range) never read as one, so that no
   Release Matches by accident.
6. As a Viewer, I want a Release's name read as before where it already carried a date, so that
   nothing that Matched stops Matching.
7. As an Owner, I want the rule to hold for any Studio, so that no Studio is a special case.

## Implementation Decisions

- **Compact dates.** One whole word (as the name's words are split today) of six digits read as
  `YYMMDD` or eight read as `YYYYMMDD`, a valid calendar day, its year from 1990 to next year.
  (As built, 2026-12-01, `fix/pack-days-1160`: eight digits from 1900, as every four-digit year
  is read, for vintage Scenes; six from 1990.)
  It joins the date forms the matcher already reads (`dateNear`, `hasDate`, `DATE_IN` and the
  Pack-day reader `datesIn` in `pack-index.ts`), so every place that reads a date reads it, not
  only the in-pack rule. `DDMMYY`/`MMDDYY` as one word are not read (ambiguous); the owner's
  likely-searches rule applies: no rounds of tightening for rare forms.
- **Only-file-of-the-day.** The in-pack rule gains: a file with the Scene's exact date, in a
  Pack that names the Scene's Studio, Matches when no other video of the Pack carries that date.
  A Pack chosen only for a Performer does not qualify (the Pack's name must carry the Studio, as
  `studioMatches` reads it). Its score ranks below a file that also carries the Studio or title.
- **As built (2026-12-01):** the compact reader is `compactDays` (`rule-f.ts`), read by
  `dateNear`, `hasDate`, `datesIn` and the in-pack rule's quick pass. `ruleF`, the measured
  baseline the tests compare against (not used to Match), keeps `DATE_IN` as measured, so its
  baselines stay. The Pack's name reaches the rule as `ruleChoice`'s / `matchFile`'s `packName`
  (`packMatcher`'s `PackSeen`). A folder every video of the Pack sits in (a torrent's
  `Pack Name/`) is not read: it carries the Studio (and, for `Jan. 22, 2025`, the title's `2025`)
  for every file, so two files of one day would each have Matched by the exact-date case. A file
  whose name says it is an extra (`Interview`, `BTS`) is not taken by this case for a Scene that
  is not one; a file named by its day alone is taken by an extra's Scene, as the Problem
  Statement's "Interview Only" case wants. The day's files are counted among those still offered
  for the Scene: once one of two files of the day is put aside as the wrong length (a language
  model's pick, say), the other is the only one left, and is checked next (`nextPackFile`, as for
  any Pack's next file). A Pack of one video keeps its folder as the file's name.
- **As built (pack names, 2026-12-01):** the Pack's name must carry the Studio **whole**
  (`studioNamedWhole`, not `studioMatches`): one of its names with no letter just before or after
  it, so a `BlackedRaw` Pack is not Blacked's and a `GloryholeSwallow` Pack not Dogfart's
  `GloryHole`. Its written forms: as `studioMatches` reads the name, with or without
  `net`/`com` or an `x` that is a word of its own, a run-on `com`/`net` after it (a form under
  four letters stands alone, digits too), `+` as `plus`, its leading words of ten letters
  or more, and its leading words with the rest's initials (`KarupsHA`). Choosing Packs, rule (f)
  and the Studio read inside a file's name keep `studioMatches` (`.scratch/pack-names/issues/01-…`,
  `docs/agents/tickets-log.md`). The language model's pack question names the Pack, and its
  shortlist reads the Pack as `ruleChoice` does.
- **No Studio list.** No Studio code (`GH`) is read or mapped (the "generic rules only" rule).
- This changes what Matches a Release to a Scene, so it is reviewed (`/code-review` against the
  branch's base) before it lands.

## Testing Decisions

- Through the plugin seam (MemoryHost, the sources double with a Pack's file list), asserting the
  Scene's stored Releases and its Play: prior art `test/packs.test.ts`,
  `test/wrong-length-next-file.test.ts`, the rule (f) and in-pack tests.
- Cases: the Gloryhole-style Pack (one file per date, `CODE-YYMMDD_4k.mp4`) holding the Scene's
  day Matches that file; the same Pack read for a Scene of a day it lacks Matches nothing; a Pack
  with two files of the Scene's date Matches neither on the date alone; a Performer's Pack does
  not use the new case; `YYYYMMDD`; non-dates (`1080p`, `x264`, `202513`, `991332`, `000000`, a
  year out of range) never read; Pack days read so the right part is listed first; the
  "Interview Only" case ends with the file probed, the wrong length and put aside; every Release
  name in the existing match tests reads as before.
- `scripts/measure-pack-matching.ts` (plan §5.4) is run before and after, and its numbers are
  recorded: no Match lost, and any new Match on the control performers' Packs explained.

## Out of Scope

- Reading Studio codes or abbreviations.
- Day-first or month-first compact dates.
- The language model's prompt.
- Searching for a Scene's Packs differently.

## Further Notes

- Found on live 2026-12-01: Scene `019c88d9-e65f-7d2e-af3e-155a0f684ef1`, "Jan. 22, 2025
  (Interview Only)", Gloryhole Swallow, 2025-01-24, 1,007 s. Part 15 of the Studio's 2025 site rip
  holds `GH-250124_4k.mp4` (10.5 GB), not Matched; Parts 15–17 read as "undated"; the language
  model answered "none" for all three.
- After the install, play that Scene on live: the file should be Matched, probed and put aside as
  the wrong length (`live-plog`, `live-packs`).
