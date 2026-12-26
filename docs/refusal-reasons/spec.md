# Spec: why a Release did not Match, counted in the Scene's miss note and the Play's log line

Labels: `ready-for-agent`
Branch: `feature/refusal-reasons`
Sources: the review of another Ether plugin, [docs/research/theporndb-plugin.md](../research/theporndb-plugin.md)
("What to learn or take", item 3); `matchesRefined` and `releaseMatchesScene` in
`src/matching/rule-f.ts`; `MissNote` in `src/playback/store.ts`; the search waves in
`src/playback/search.ts`; [docs/agents/play-diagnosis.md](../agents/play-diagnosis.md);
[CONTEXT.md](../../CONTEXT.md) (Scene, Release, Match, Play, Owner). Decisions:
[grilling-notes.md](grilling-notes.md). Tickets: `.scratch/refusal-reasons/issues/`.

## Problem Statement

When a Play finds nothing, the Scene's miss note says how many results the searches returned
that did not Match (`unmatched`) and lists up to six that look close (`near`). It never says why
they did not Match. Diagnosing a Play (`docs/agents/play-diagnosis.md`) then means running each
near name through the rule by hand: was the Performer missing, the date days off, the title
shortened, the name a Pack? Across many Plays, nobody can see which step refuses most, so nobody
can see which part of the rule to measure next.

The other plugin gives every refusal a reason ("performer_mismatch", "release date missing").
That is how its misses could be counted by cause in the review.

## Solution

- The Match rule returns its verdict with a reason. A Release that does not Match gets the step
  that refused it, from a small, fixed set. `releaseMatchesScene` is that verdict's yes or no, so
  the two can never disagree.
- A search counts its unmatched results by reason. The Scene's miss note keeps the counts and
  gives each near name its reason.
- The Play's log line names the commonest reasons, so `live-plog 'Play:'` shows them without
  opening the Scene's record.
- `docs/agents/play-diagnosis.md` starts a miss from the reasons.

Viewers see none of this. It is for the Owner and for diagnosis.

## User Stories

1. As an Owner, I want a Play that found nothing to say why its search results did not Match, so
   that I can tell a missing Performer from a wrong date without rerunning the rule by hand.
2. As an Owner, I want each near name in the Scene's record to carry its reason, so that the
   closest misses are read at a glance.
3. As an Owner, I want the commonest reasons in the Play's log line, so that a pattern across
   Plays shows in the log.
4. As a Viewer, I want what Matches unchanged by this, so that nothing I could play stops
   playing.

## Implementation Decisions

- **One verdict function.** `releaseVerdict(scene, release)` returns `{ match: true }` or
  `{ match: false, why }`. `releaseMatchesScene` returns `releaseVerdict(…).match`. The steps run
  in today's order; this is a refactor and changes no verdict.
- **The reasons**, each the first step that refused. Names are short words for logs, fixed in a
  `Why` union:
  - `pack` (a pack word);
  - `extra` (BTS or interview on one side only);
  - `image set` (from `docs/image-sets/`);
  - `another code` (from `docs/release-codes/` 02, only if that is built: it waits on a harvest);
  - `no performer` (no credited Performer, and no Studio-with-strong-title way in);
  - `date off` (a date, a Performer, the date not near);
  - `no studio or title` (a date near, a Performer, neither the Studio nor the title);
  - `title` (no date, a Performer, the title not found).

  Where the refined rule's other ways in (a compilation, Studio and strong title, a name cut off
  in the title) also fail, the reason is still the main path's step. As built: a date near, a
  Performer and the Studio, refused because the name carries its own other title, is `title`; a
  dated name for a Scene with no date is `date off`.
- **The miss note.** `MissNote` gains `why?: Partial<Record<Why, number>>` (counts over
  `unmatched`). `near` entries become `"<reason>: <name>"`. The note stays within its ~1 KB.
  As built: a near name is cut at 100 characters (was 120) before its reason; with every reason,
  six long near names and a 300-character pack note the note is 1,172 bytes, so its bound is
  stated as about 1.2 KB.
  `SearchState` carries the counts between waves as it carries `raw` and `near`.
- **The Play's log line** appends the top three reasons with counts, e.g.
  `unmatched 41 (no performer 23, date off 9, pack 5)`. As built: a sentence after "No matching
  release that plays now …", `41 results did not Match (no performer 23, date off 9, pack 5).`
  (not "Unmatched", the Group of Local Scenes), only when nothing plays now; ties keep the order
  the reasons were first met.
- **Other refusals keep their own counts.** `withoutOtherScenes`, the length check and Ether's
  incomplete verdict already have them (`wrongLength`, `bad`). This counts only the Match rule.
- **Release hints and Local files** call `releaseMatchesScene` as before. Nothing records their
  reasons.

## Testing Decisions

- The verdict:
  - for every name of the 358 labelled names and the studio-naming harvests,
    `releaseVerdict(…).match` equals `releaseMatchesScene` (the verdict snapshot,
    `test/rule-verdicts.test.ts`, passes unchanged). As built: `releaseMatchesScene` returns the
    verdict's `match`, so a test comparing the two would pass by construction; the unchanged
    snapshot and 358 names are the check;
  - one case per reason, each name refused at the step its reason names.
- Through the plugin seam (MemoryHost, the sources double, a Play that finds nothing). Prior art:
  the prepare and search tests that assert `miss`.
  - The stored record's `miss.why` counts and `near` reasons.
  - The `Play:` log line carries the top three.
- A miss note with every reason and six long near names stays under its size bound.

## Out of Scope

- Showing reasons to Viewers or on the Status page.
- Reasons for Pack files (`in-pack.ts`) and for the language model's answers.
- Changing what Matches.

## Further Notes

- On the 358 names, the review counted the other plugin's refusals by its own reasons
  (`docs/research/theporndb-plugin.md`, "Measured"). The same count of ours, by these reasons,
  is worth a line in `docs/research/release-matching.md` once this lands. Written 2026-12-04, "Why the misses are refused".
