# Rules and ages: grilling notes

Record of the /grill-with-docs session of 2026-11-30 on branch `feature/rules-ages`. Source for
`docs/rules-ages/spec.md`.

## Goal (as asked)

Review what Ether's Rules editor offers for the add-on's libraries: old listings, pointless ones,
and ones without sensible comparisons (Performer age has no less than or more than). Separate a
Performer's age today from their age in a Scene.

## Decisions

1. **Two ages.** Age in the Scene is how old a Performer was on the Scene's date. Age today cannot
   be stored (it changes daily): it is asked as the year of birth, on the Performers library
   (Birth year, relabelled "Born (year)").

2. **Unknown ages do not block.** A Scene's numbers come from the ages that are known. A strict
   Owner adds a second condition (decision 4).

3. **Per gender, all six, age in the Scene only.** Twelve number fields on a Scene: youngest and
   oldest Age in the Scene for each of StashDB's six genders ("no man over 50, no woman over 30").
   No born-year on Scenes. They do not depend on the Performers screens list. A recorded age under
   18 is kept, as the text ages keep it.

4. **One list for unknown ages: "Genders with an unknown age"**, holding each gender that has a
   Performer in the Scene with no known age. It replaces Age known and Every age known, which
   become dead.

5. **Dead and plumbing fields are relabelled now.** Dead: "Not used: …" (the five "(old)" Scene
   fields, Age known, Every age known, the six duplicate Performer fields). Plumbing: "Internal: …"
   (StashDB id, Performer ids, In the library, Length in seconds). "Is a Local Scene" and "Has
   Guessed details" stay real conditions. Dead fields go at the release step; a comment on
   ether#976 asks for a per-field flag that keeps the index and hides the field from Rules.

6. That comment was posted 2026-11-30.

7. **Length (minutes)**, a whole number rounded down, beside the seconds field the sorts read.

8. **Rollout:** built and landed with the new item shape; live is rewritten by a scheduled install
   of one named commit on a night the Owner picks. The session does not install on live.

9. **StashFlow's search and its Performer age filter both use the new numbers.**

10. **The app's Performer age filter keeps its meaning**: every Featured Performer with a known
    age is in range. It is computed from the per-gender numbers of the genders the Performers
    screens list. The text "Ages in the Scene" stays written, for Rules chips and the Scene page.

11. **Search.** (a) A gender word directly beside an age phrase names that gender: every Performer
    of that gender with a known age is in range, and the Scene has one. (b) "no" or "without"
    before it turns it round: no Performer of that gender is known to be in the range; a Scene
    without that gender passes. "not" does the same (approved by the Owner 2026-11-30). (c) An age phrase with no gender word means the Featured
    Performers, as the filter does. (d) Several combine. Words, approved by the Owner:

    | Gender | Words |
    |---|---|
    | Women | woman, women, girl, girls, female, females, lady, ladies |
    | Men | man, men, guy, guys, male, males |
    | Trans women | trans woman, trans women, transwoman, transwomen, trans-woman, trans-women |
    | Trans men | trans man, trans men, transman, transmen, trans-man, trans-men |
    | Intersex | intersex |
    | Non-binary | non-binary, nonbinary, non binary |

    The hyphenated trans spellings and "non binary" were approved by the Owner on 2026-11-30.

    Two more lists, approved by the Owner on 2026-11-30; a word is added to either only with the
    Owner's yes:

    - **Words a negation reaches across** (as it does quiet words), for that reach only: any, more
      ("without any men over 50", "no more men over 50").
    - **Units that say a marked number is not an age**, directly after the number: the phrase binds
      no gender word and no negation, and reads as before gender words.
      - time: second, seconds, sec, secs, minute, minutes, min, mins, hour, hours, hr, hrs, day,
        days, week, weeks, month, months
      - size and weight: inch, inches, cm, foot, feet, ft, lb, lbs, pound, pounds, kg
      - counts: scene, scenes, video, videos, clip, clips, episode, episodes, time, times
      - "year" or "years" when the next word is later, ago, experience or anniversary. "years old"
        and a bare "years" stay age words; "min" before a number is still "at least".

    A gender word counts only beside an age phrase; elsewhere it is a word for Tags and titles as
    now. Left out on purpose: boy, boys, teen, and slang that StashDB has as Tags.

12. **Glossary:** Featured Performer, Age in the Scene, Rule (CONTEXT.md).

## Verified facts

Ether, read at `50d70b575`:
- The Rules editor lists every field that is `indexed` or of type `people`
  (`web/src/pages/libraries/browser/RuleCondition.tsx`). Text lists and people get chips (any, all,
  none); `enum` a pick list; `int` and `date` less than, greater than and between (since 0.3.19).
- An update may not remove a field, change its type, or drop its index
  (`internal/plugins/manifest_kinds.go`). A label may change.
- An `int` field holds one value (`internal/pluginitems/limits.go`).
- Rules on an add-on library are ordered show and hide rules; a field condition matches only an
  item that has a value for the field (`EXISTS` on `plugin_item_fields`,
  `internal/libraryfilter/plugin_facets.go`). So "hide when Oldest man's age is greater than 50"
  leaves Scenes without men alone, and "show only when … is less than 51" would hide them.
- **A stored 0 is found by any range that holds 0**, in `facets` and in `excludeFacets`, and "has a
  value" counts it: `f.v_int <> 0` is kept only for a range that cannot hold 0 (`ExcludesZero`,
  `internal/libraryfilter/plugin_facets.go`; `buildIntFieldDisjuncts`,
  `internal/pluginitems/browse.go`), and a Rule compares the number with no such test. Checked on
  live, 2026-11-30: `facets: {tagCount: ["0..0"]}` listed Scenes with no Tag (7.8 s), and with
  `excludeFacets: {tagCount: ["..3"]}` added, none (25 s). The note of 2026-11-29 that a range
  never matches 0 was wrong. So an Age in the Scene of 0 is left out by a lower bound as it is
  stored, and a length of 0 minutes is found by "less than 5": neither is written as 1 (ticket
  11's first two boxes, not built).

Measured on live (PostgreSQL, 992,804 Scenes, statistics fresh, newest first, 40 rows, no total,
2026-11-30, with `live-browse` on existing number and text fields as stand-ins):

| Asked as | Time |
|---|---|
| `facets`, a range few Scenes hold (`performerCount` `11..`; `5..`) | 0.2 s; 2.3 s |
| `facets`, a range many hold (`..2`, `1..2`; a length `600..1200`) | over 30 s; 21 s |
| `excludeFacets` alone (a range; two ranges) | 30–50 ms |
| `facets` with `excludeFacets` (`ages` 25, not 30–32; `genders` Female, not a range) | 19 s; over 30 s |
| `empty: {f: false}` with `excludeFacets` only, common answer | 35–60 ms |
| the same, rare answer (`performerCount` not `..10`; `ages` not 18–59) | 0.5 s; 1.4 s |
| the same with `total: "exact"` | over 30 s |

The same question beside something else (same library and day; "the age" is `empty: {f: false}`
with two ranges excluded, "the opposite" two ranges excluded and nothing else; no total):

| Beside | The age | The opposite |
|---|---|---|
| leftover text, 15,520 Scenes by the text alone ("massage") | 1.2 s (1,000 rows 0.9 s; with an exact total 1.1 s) | 0.7 s |
| leftover text, 134,896 Scenes ("anal") | 1.4 s; 6.7 s when the age is rare | 1.4 s |
| a text nothing has | 3 ms | |
| a Tag of 12 Scenes; of 110 | 59 ms; 70 ms | 16 ms; 35 ms |
| a Tag of 4,586; of 11,265 | 1.6 s; 3.6 s | 0.09 s; 0.18 s |
| two Tags, any of them (about 15,800) | 4.7 s | |
| a Tag of 60,905 | 17 s | 17.5 s |
| a Tag of about 182,000 | no answer in 30 s | no answer in 30 s |
| a Performer; a Studio (`allFacets`) | 0.35 s; 0.23 s | 0.05 s; 0.04 s |
| a network (any-of across `network` and `studio`; Ether's count of it alone: no answer in 30 s) | 7.2 s | 1.0 s |

A number range beside the age (same day; the rare age is "has a value" with all but the 11-and-up
left out):

| Asked as | The age | The rare age | The opposite |
|---|---|---|---|
| a year of `released` in `facets` (a column of the item) | 0.10 s | 3.7 s | 0.03 s |
| the same year as exclusions of the dates outside it | 0.03 s | 0.12 s | |
| a length many Scenes have in `facets` (`duration` 600–1200, a field) | no answer in 30 s | no answer in 30 s | no answer in 30 s |
| a length few have in `facets` (7200–9000) | 3.2 s | | |
| the common length as "has a value" and what lies outside left out | 0.19 s | 25 s | 0.03 s |
| the rare length so | 2.5 s | | |

Six listed genders (ticket 11, same day; 40 rows, no total; stand-ins `performerCount`, `tagCount`,
`duration`, `production`, then `performerCount` and `tagCount` again from 1, to make six terms;
two ranges of each of the four fields left out):

| Asked as | Common answer | Rare answer (11 or more Performers) |
|---|---|---|
| any-of group of six "has a value" (`0..`) | 51 ms; 18 ms again | 0.88 s the first time; 0.12 s and 0.13 s again |
| `empty: {ages: false}`, the text ages | 18 ms | 1.25 s the first time; 0.08 s and 0.09 s again |

Whichever was asked first of a new set of ranges took about a second, the other then about a
tenth: the six-term group is no slower than the single "has a value", so it stays.

So the release date stays in `facets` beside an age, and a field's range (the length, the
production date) is asked as the age is: "has a value", and what lies outside left out.

So a list with an age and leftover text is asked of Ether, with no total. A list with an age and a
Tag, Performer or Studio beside it is routed by the tally of what is beside the age: up to the walk
threshold (20,000 Scenes) Ether lists it with no total; above it the library is walked and the age
applied in the add-on. Ether is not fast at both sizes, so it is not asked at both.

So an age question is asked as "has the number, and is not outside the range", never as a range in
`facets`, and never with an exact total. The second `facets`-with-`excludeFacets` row is the shape
today's Performer age filter sends: it takes 19 s on live now.
