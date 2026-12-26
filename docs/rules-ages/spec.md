# Spec: Rules an Owner can write, and ages that say whose

Labels: `ready-for-agent`
Branch: `feature/rules-ages`
Sources: [grilling notes](grilling-notes.md) (decisions 1–12, verified facts and live timings),
[CONTEXT.md](../../CONTEXT.md) (Featured Performer, Age in the Scene, Rule are new).
Tickets: `.scratch/rules-ages/issues/`.

## Problem Statement

An Owner who opens Ether's Rules editor on the Scenes or Performers library is offered about
thirty conditions each. Thirteen are dead (five labelled "(old)", two superseded age flags, six
Performer fields listed twice under the same name), several are the plugin's own plumbing, and the
one an Owner most wants, a Performer's age, is a list of text ages with chips only: no less than,
no more than. It also cannot say whose age: "no man over 50, no woman over 30" cannot be written.
Length is offered in seconds. Inside StashFlow the Performer age filter and the search read ages
only for the Featured Performers, a search cannot name a gender for an age, and on live the
filter's present way of asking Ether takes 19 seconds.

## Solution

- Every Scene carries, per gender, the youngest and oldest Age in the Scene as numbers, one list
  of the genders with a Performer of unknown age, and its length in minutes. The Rules editor then
  offers "Oldest man's age is greater than 50" and "Length (minutes) is less than 5".
- Every dead or internal condition says so in its label. The useful ones are named for what they
  are.
- StashFlow's Performer age filter means what it meant, and is asked of Ether in a way that
  answers in well under a second.
- A search can say whose age: "women under 30", "no men over 50".

## User Stories

Rules

1. As an Owner, I want to hide Scenes where a man is over 50, so that the library shows what I
   want without touching Scenes that have no men.
2. As an Owner, I want to hide Scenes where a woman is over 30, in the same Rule set, so that each
   gender has its own limit.
3. As an Owner, I want a youngest age per gender as well as an oldest, so that I can also write
   "no woman under 21".
4. As an Owner, I want every one of StashDB's six genders to have its numbers, so that no gender
   is a special case.
5. As an Owner, I want a Scene's numbers to come from the ages StashDB knows, so that one
   Performer without a birth date does not remove the Scene from every age Rule.
6. As a strict Owner, I want to hide Scenes where a man's age is unknown, so that "no man over 50"
   has no gaps.
7. As an Owner, I want "Ages in the Scene" to stay as chips, so that I can still pick "any of 19,
   20, 21".
8. As an Owner, I want the Performers library to offer "Born (year)" with less than and more than,
   so that a Performer's age today is asked the only way that stays true.
9. As an Owner, I want Length in minutes, so that "hide anything under 5 minutes" is not typed in
   seconds.
10. As an Owner, I want dead conditions labelled "Not used", so that I do not build a Rule on a
    field nothing writes.
11. As an Owner, I want the six Performer conditions that appear twice to be told apart, so that I
    pick the live one.
12. As an Owner, I want the plugin's internal fields labelled "Internal", so that I leave them
    alone.
13. As an Owner, I want "Is a Local Scene" and "Has Guessed details" named plainly, so that I can
    hide or pick out my own files.

StashFlow

14. As a Viewer, I want the Performer age filter to mean what it meant, so that my saved filters
    list the same Scenes.
15. As a Viewer, I want that filter to answer quickly, so that the screen does not wait 19
    seconds.
16. As a Viewer, I want to search "women under 30", so that the age is the women's.
17. As a Viewer, I want to search "men over 50", so that I can ask about the men.
18. As a Viewer, I want "no men over 50" to leave out only Scenes with a man known to be over 50,
    so that Scenes without men still list.
19. As a Viewer, I want "women under 30 no men over 50" to apply both, so that I can combine them.
20. As a Viewer, I want an age with no gender word to mean the Featured Performers, as now, so
    that old searches read the same.
21. As a Viewer, I want "girls kissing" and "male massage" to stay searches for Tags and titles,
    so that a gender word without an age changes nothing.
22. As a Viewer, I want "trans women 18 to 25" read as one gender and one range, so that
    two-word genders work.

Rollout

23. As the Owner of the live Ether, I want the rewrite to run on a night I choose, from one named
    commit, so that it does not surprise me.
24. As the Owner, I want Scenes not yet rewritten to keep listing during that night, so that the
    library is usable while it runs.

## Implementation Decisions

Fields (Scene kind, all `indexed`, never removable)

- Twelve `int` fields: the youngest and the oldest Age in the Scene of the Performers of each
  gender, for Female, Male, Transgender female, Transgender male, Intersex, Non-binary. Over every
  credited Performer of that gender whose birth date and the Scene's date give an age, whatever
  the Performers screens list. Absent when the Scene has no such Performer with a known age. The
  same age arithmetic and the same handling of ages under 18 as the text ages.
- One `strings` field, the genders with an unknown age: each gender that has a credited Performer
  with no age (no birth date, or the Scene has no date). Its values are spelled as the existing
  Performer gender field spells them.
- One `int` field, the length in whole minutes, rounded down; absent when the length is unknown.
- A new item shape number. Raising it makes the next sync rewrite every Scene, as earlier shapes
  did. Until a Scene is rewritten it has none of the new fields.
- Labels in the Rules editor: "Youngest woman's age", "Oldest woman's age", and so on for men,
  trans women, trans men, intersex Performers and non-binary Performers; "Genders with an unknown
  age"; "Length (minutes)".

Labels only (no data change)

- Scenes: Performer age → "Ages in the Scene"; Local Scene → "Is a Local Scene" (as built: "It is a Local Scene", ticket 02); Guessed details
  → "Has Guessed details"; Duration (seconds) → "Internal: Length in seconds"; StashDB id and
  Performer ids → "Internal: …"; the five "(old)" fields, Age known and Every age known → "Not
  used: …" (without "(old)").
- Performers: Birth year → "Born (year)"; the six duplicate fields nothing writes (the unprefixed
  StashDB id, Country, Ethnicity, Hair colour, Eye colour, Breasts) → "Not used: …"; the written
  StashDB id and In the library → "Internal: …".
- Age known and Every age known stop being written only if nothing reads them any more after the
  filter moves (below); if still read, they stay written and keep the "Not used" label for Owners.
  As built: Age known is still read (the filter's "is empty" and "is set", the age sort, the Scene
  counts) and written; Every age known is read by nothing once the search asks the numbers, and
  is no longer written.

The app's Performer age filter

- Meaning unchanged: every Featured Performer with a known age is in range; "is empty" and "is
  set" as now.
- Computed from the numbers of the genders the Performers screens list. For one listed gender G
  and a range lo–hi: the Scene has G's numbers, G's youngest is not below lo, G's oldest is not
  above hi. For several listed genders: each listed gender present in the Scene with known ages
  must be in range, and at least one is present.
- Asked of Ether only in the fast form the timings show: "has a value" with exclusions, no range
  in `facets`, no exact total. Where several listed genders make "at least one present" need an
  any-of, use Ether's any-group over "has a value" and time it on live before building on it.
- Strictness about unknown ages stays exactly as it is today (what today's flag does, the new list
  does for the listed genders).
- An age above the oldest a filter can name (120) passes no filter: what lies above the top is
  always left out, so "over 40" lists no one recorded as 174.
- With all six genders listed, "at least one is present" is the any-group over six fields: timed
  on live no slower than one "has a value" on the text ages (`src/stash/age-query.ts`).
- Known: where the Performers screens list everyone, a Performer StashDB gives no gender is a
  Featured Performer, and has no gender's numbers to be in. Such a Performer's Age in the Scene
  neither lists a Scene under the filter nor rules one out ("is empty" and "is set" still count
  it).
- A query carries the ages it asks as they were asked (`KindBrowseQuery.ages`); they are written
  as "has a value" and exclusions only where Ether is asked, and the Scene counts read them as
  asked.

Search

As built (tickets 04 and 06 to 10). **A search binds whose age only when the whole search is
plain; otherwise nothing in it binds, and it is read exactly as it was before gender words** (the
Featured Performers' ages, names and text). A wrong binding lists the opposite of what was asked,
and a search half bound reads one part each way. The reader builds that fallback as a whole, by
reading the search again with gender words switched off.

A search is plain when all of this holds:

- **Every gender word takes an age or is left out by a negation word of its own (below), and every
  age that says it is one is some gender's.** A gender
  word left over anywhere ("women under 30 men", "women and not men under 30", "girls kissing men
  over 50") or a said age with no gender ("under 30 no men over 50") makes it not plain.
  - The word list is the Owner's (grilling note 11) and lives in one place. A gender word is one
    as typed, less the punctuation around it: not "girl's" or "wo.men"; the approved hyphenated
    spellings are words of the list. After "trans" or "non" a gender is the approved pair or the
    search is not plain ("trans girls under 30", "non trans women under 30").
  - A phrase says it is an age with under, over, older or younger than, at least, at most, aged,
    years old, a range ("18 to 25", "between 20 and 25", "20-25") or a comparison sign. A bare
    number ("girls 18", "men 30 minutes"), "teen", a decade ("20s"), "only 18", a number followed
    by "old" alone, and two numbers joined by "and" without "between" do not: they stay the
    Featured Performers', and a gender word beside one is left over. A unit directly after the
    phrase's number says it is no age ("women under 30 minutes", "girl over 18 inches", "men over
    40 scenes", "men 20 years later"; the Owner's list, grilling note 11).
- **Gender words and ages stand directly beside each other, one way throughout a stretch:** a
  gender before every age ("women under 30 men over 50") or after every age ("under 30 women over
  50 men"). Ages directly side by side are one gender's ("women over 20 under 25"). Gender words
  joined by "and", "or", "&", "/" or "+" share the age and its negation ("men or women over 50",
  "women/men under 30"). A typed word that joins gender words binds whole or not at all: every
  part is a gender word, and a two-word gender does not straddle the join ("men/women/trans women
  over 30" is not plain).
- **The words directly beside a gender's age are words the reader understands.** The word
  directly before each pair (the gender words with their age, the negation word, "all" or "every"
  and the words those take) and the word directly after it must each be: the start or end of the
  search; a word of another pair or of an age; a quiet word (the reader's own connectors, filler
  and stop words, punctuation); "any" or "more" where a negation reached across them; or a word of
  a Studio, Performer, Tag or look that StashDB and the library know. Any other word there makes
  the search not plain, because it may be a negation or a unit that no list holds, and such lists
  never end: "except men over 50", "never men over 50", "hide men over 50", "women under 30 pool",
  "women over 30 tattoos", "women 20 years older" bind nothing where those words are no known
  name, while "anal women under 30" and "women under 30 anal" bind where Anal is a Tag here. No
  list was added for this. A year, or a word for the newest that the reader already knows
  ("new", "newest", "latest", "recent"), directly beside a pair is understood too: "women under
  30 2019" and "new women under 30" bind.
- **Nothing else may turn an age round unseen.** A gender word typed with a sign before it, other
  than a quote or a bracket ("-men over 50", "!men over 50", "women under 30 -men over 50"), makes
  the search not plain. So does "nor" or "neither" anywhere in a search that would bind ("neither
  women under 30 nor men over 50", "nor men over 50").
- **Some age is all that is asked of a gender.** Where one gender's ages leave no age ("woman
  under 25 woman over 50", "women under 30 over 50"), or every age asked of it is one the same
  search leaves out for it ("men over 50 no men over 30"), the search is not plain.
- **Every negation word turns an age round.** "no", "without" or "not" stands before the pair,
  after "all", "every", "both" or "each" and their following words, with nothing between but
  quiet words (the reader's own), punctuation, "any" or "more" (the Owner's list): "no all girls
  under 30", "not a girl under 30", "without any men over 50". A negated gender takes one age: a
  negation before two or more ages side by side ("no men over 20 under 30", "no women or men over
  50 under 60") makes the search not plain. A negation word with another word between ("no old men over 50"),
  directly after "or" ("hot or not girls under 25"), or after the ages ("men over 50 no condom")
  makes the search not plain.
- **Everything after a negation is negated too:** by a negation word of its own, or across an
  "or" with only quiet words, "any" or "more" beside it ("no woman under 30 or a man over 50"). A
  pair after "and", "nor" or nothing ("no women under 30 and men over 50", "no men over 50 women
  under 30") makes the search not plain. A positive pair before the negation is plain ("women
  under 30 no men over 50").
- **Names.** A gender word inside a name StashDB and the library know stays with the name ("Women
  Seeking Women", "Mature Women", "Lady …"; a name of several words, other than the gender's own
  two), and the age beside it is read with no gender, as it was. A name that holds the age's words
  too keeps them, and they are no age ("Men Over 30 anal": the Studio and the Tag; the one reading
  that binds nothing and differs from the old one). Beside such a name nothing else binds either
  ("Men Over 30 women under 25": the Studio, and the Featured Performers' 18 to 24). Where a negation reaches such a name ("no men
  over 30", "without any men over 30", "no women under 25 or men over 30"), it is neither the name
  nor a negated age: the search is not plain.
- Known, and left as it is: a lone sign between words is punctuation, so "women under 30 - men
  over 50" asks both, and "no - men over 50" negates.
- **A gender left out** (the Owner, 2026-11-30; ticket `no-gender-search` 01). A negation word
  directly before a gender word with no age beside it ("lesbian no men", "no men or trans men",
  "women under 30 no men") leaves out every Scene that credits a Performer of that gender: its
  `genders` holds it, whatever the age and whether or not it is known. It binds by the same
  plainness rules as a gender's age and with the same word lists, so a search that is not plain
  ("no men allowed" with no such name known, "men no women", "no girls 25 minutes", "men over 50
  no men") and a name StashDB and the library know ("No Man's Land") read as before, as does a
  gender word with no negation and no age ("lesbian men", "girls kissing").

**The Owner's ruling (2026-11-30): the reader has to read the likely searches right ("red heads
under 30", "lesbian under 25", "orgy no man over 40"), not every permutation; no further rounds of
tightening follow.** The likely ones are a test group of their own (`test/whose-age.test.ts`, "the
likely searches").

Known wrong readings, found by the last check and accepted by the Owner:

- A negation word on no list, with a quiet word before the pair, binds the age as wanted and not
  its opposite: "except for men over 50", "all but men over 50", "hide the men over 50" ask for
  men over 50.
- "no" reaches across a filler noun: "no sex women under 30" leaves out women under 30.
- A negation after the pair is not read: "men over 50 are excluded" asks for men over 50.
- "women aged 40+" reads as exactly 40.
- A gender left out needs its own negation word directly before it: "no men over 50 or women"
  and "no men, women under 30" are not plain, and read as before gender words.
- A negated range closed at both ends looks only at the gender's youngest and oldest: "no women
  22 to 28" lists a Scene with women of 20, 25 and 44, since two numbers cannot say who is between
  them. "no men over 50" and "no women under 25", open at one end, are exact.
- "no women" alone got no answer from Ether in 30 s on live (2026-11-30): few Scenes are without
  a woman and nothing else narrows the list. "no men" (74 ms) and "no trans women" (28 ms) did.

What a bound age means: every Performer of that gender with a known age is in range, and the Scene
has one; negated, the Scene has no Performer of that gender known to be in the range, asked as an
exclusion of that gender's numbers overlapping it, and Scenes without the gender pass.

- An age phrase with no gender word is read as now and resolved as the filter resolves it: the
  listed genders' numbers, every Featured Performer with a known age in range, none of unknown
  age, in the fast form.
- Several age phrases in one search each apply.
- A search with no gender word beside an age or directly after a negation word, or no age that
  says it is one and no gender left out, binds nothing and reads as now ("girls kissing", "no
  condom", "not safe for work 30", "why not women").
- Ages a search can name keep their present bounds.
- Open for the Owner, not built: "in their", "in her" or "in his" between a gender word and a
  decade ("women in their 20s" is the Featured Performers' 20 to 29, and "women" a word).
- No field's number range sits in `facets` beside an age when Ether is asked: the app's length
  filter and its production date are asked as the age is ("has a value", and what lies outside
  left out). The release date, a column of the item, stays in `facets` (a year in the search, the
  app's date filter): timed fast as it is.
- A list with an age sorted by Performer age, Performer count or Tag count is newest first: those
  sorts name a field's values in `facets` and count each, which beside an age's exclusions Ether
  does not answer in time.
- How a list with an age is asked (`src/stash/age-query.ts` has the live timings): never with an
  exact total; with nothing beside the age, or leftover text, Ether lists it; with a Tag,
  Performer or Studio beside it, Ether lists it when the tally of what is beside the age is at
  most the walk threshold, and above it the library is walked and the age applied in the plugin.
  The count is the tally's when the age is the Featured Performers'; for another gender's age or
  a negation it is what has been shown and one more while more follow. A gender left out is one
  exclusion of `genders` and is asked, routed and counted the same way (it travels as an age
  does, `AgesAsked.atAll`).

Test doubles

- The shared browse double learns what was measured: nothing about speed, but it must answer
  `empty: {f: false}` with number-range exclusions as Ether does, including that a range never
  matches an item without the field, and that a stored 0 is a number like any other (a range that
  holds 0 finds it; "has a value" counts it). The walk, the saved-filter check and the double read
  a range through one function (`src/stash/number-range.ts`).

## Testing Decisions

- Tests assert what an Owner or Viewer sees: the fields an item is written with for a given Scene,
  the labels the manifest declares, the Scenes a filter or search lists. Never a private function.
- Through the plugin seam the suite already uses (MemoryHost, FakeStashDB, `etherBrowse`).
- Prior art: `test/item-shape-11.test.ts` (a new shape's fields and the rewrite),
  `test/catalogue-items.test.ts`, `test/manifest.test.ts`, `test/stash.test.ts` (the age filter),
  `test/understand.test.ts` and `test/looks-search.test.ts` (search reading), `test/births.test.ts`.
- Fields: a Scene with two women and a man of known ages; one with an unknown age; one with no
  date; one with no men; an age under 18; each of the six genders once.
- Filter: one listed gender, two listed genders, "is empty", "is set", an unknown age present; and
  a test that the query sent to Ether holds no range in `facets` and asks for no exact total.
- Search, per the standard "a new rule is tested with the names that nearly fit": each approved
  word; a gender word away from an age ("girls kissing 25 minutes" must not bind); "no" before
  something else ("no condom"); a two-word gender; negation with a Scene that has no such gender;
  two phrases; the bare age phrases the suite already holds, unchanged.
- The search change is reviewed against its base before it lands (`docs/agents/implementer.md`).
- Not testable here: that Ether's Rules editor offers the comparisons and that a hide Rule on the
  new numbers behaves as read in Ether's source. Checked on live after the Owner's rewrite.

## Out of Scope

- Installing on live and the rewrite: the Owner schedules it.
- Removing dead fields (the release step) and hiding internal ones (ether#976).
- Born-year fields on Scenes; height or other per-Performer numbers on Scenes.
- A sort by any new field.
- Changes to what is imported or how a Release is Matched.

## Further Notes

- Today's Performer age filter takes 19 s on live as measured on 2026-11-30; ticket 03 fixes that
  as a side effect of the rephrasing.
- A comment on ether#976 (2026-11-30) asks for a per-field flag that keeps a field indexed and
  leaves it out of the Rules editor.
