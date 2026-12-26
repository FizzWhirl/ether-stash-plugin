# Matching a Release to a Scene

Measured 2026-11-18. Decided: **rule (f)**. Refined and the search order chosen by replay on 2026-11-21: see "Many more names" below.

## Data

`test/fixtures/release-names-2026-11-18.json` holds 459 torrent names taken from the TPB 4K
Porn addon's catalogues (`xxx_*` and `curated_*`, recent and top, first four pages). Each name
has the scene the addon attached it to: title, studio, release date, and performers from
`/meta`. 358 of them have both a studio and a date, and those are the ones scored.

The labels are the addon's own matches, so a few may be wrong. The sample is recent, popular,
and from one torrent site.

Rerun with `python3 docs/research/score-release-matching.py`, run from a directory that has
the fixture copied to `sample.json`.

## Results

| Rule | Correct release found | Wrong-scene matches |
|---|---|---|
| (a) studio + exact date | 82.4% | 10 |
| (b) studio + exact date + a performer | 80.2% | 0 |
| (c) title or performer, loosely | 95.3% | 358 |
| (d) performer + (date ±2 days, or title) | 89.7% | 16 |
| **(f) see below** | **88.5%** | **0** |

"Wrong-scene matches" counts the times a name would be matched to a different scene in the
same sample.

## Rule (f)

1. A Performer's full name must appear in the release name.
2. If the release name contains a date: it must be within **±2 days** of the Scene's date,
   **and** either the Studio (allowing for variants such as `Nubiles.net` / `Nubiles` and
   `MetArt X` / `MetArt`) or the title must match.
3. If the release name contains no date: the title must match (60% of its words longer than
   3 letters), ignoring words that are just performer names.

**In code:** `src/matching/rule-f.ts` (`releaseMatchesScene`), a line-for-line port of `f_rule`.
`test/rule-f.test.ts` runs it over the same 358 names with the script's scoring and requires
exactly 317 found and 0 wrong, so a change to the rule shows up as a changed number. Two
deliberate differences, neither of which moves the fixture's numbers:

- A Performer name with no ASCII letters or digits is ignored. The script treats such a name as
  present in every release (`all()` over no words is true).
- `studioAliases` are tried like the Studio: see below.

## The Studio's other names

Measured 2026-11-20: each Studio in the sample looked up on StashDB by exact name (127 of 145
found; `test/fixtures/stashdb-2026-11-19/studio-aliases.json`), then rule (f) scored with
those names also tried as the Studio.

| Also tried as the Studio | Found | Wrong-scene matches |
|---|---|---|
| Nothing (as measured above) | 317 (88.5%) | 0 |
| The Studio's aliases | 317 (88.5%) | 0 |
| The parent Studio (with or without its aliases) | **319 (89.1%)** | 0 |
| Aliases, parent and the parent's aliases | **319 (89.1%)** | 0 |

The parent finds releases named after the network rather than the sub-studio
(`EvilAngel 26 08 10 TS …` for a Transsexual Angel scene, `Private 26 05 29 …` for Private
Stars). The aliases changed nothing in this sample but cost nothing, so all three are used:
the client fetches them, each item keeps them in its hints (`studioAliases`), and
`src/matching/facts.ts` builds rule (f)'s input from a Scene. In the latest 100 StashDB Scenes,
73 had at least one other Studio name.

## Scene codes

Measured 2026-11-20: each Scene in the sample looked up on StashDB (by title, or by the code in
its title; 317 of 358 found, 286 with a `code`), saved as
`test/fixtures/stashdb-2026-11-19/scene-codes.json`.

| Also accepted as a match | Found | Wrong-scene matches |
|---|---|---|
| Nothing (rule (f) with the Studio's other names) | 319 (89.1%) | 0 |
| StashDB's `code` in the release (letters and digits, 4–6+ characters) | 320 (89.4%) | 0 |
| …or a 6+ digit `code` together with the Studio | 320 (89.4%) | 0 |
| **…or a code-shaped start of the title (`MIDE-709: …`)** | **322 (89.9%)** | **0** |

The gain is all Japanese releases (`[FHD] FSDSS-003 …`, `MIDE-709`, `EBOD-723`). Western
studios' codes are their own ids (`259039`, `PB_448`, URL slugs), which release names don't
carry. StashDB's codes for Japanese scenes are patchy: `MIDE-709` and `EBOD-723` are only in the
title, and `SSNI-677` and `FSDSS-017` are nowhere on the Scene, so those two stay missed.

So a scene code settles a match on its own, before rule (f)'s steps, when it has letters and
digits and at least 5 characters (`codeMatches`, `src/matching/rule-f.ts`). `ruleF` keeps the
three measured steps alone, so each measured number stays pinned by a test.

## Performers' other names

Measured 2026-11-20: for the 293 Scenes found on StashDB, each performer's performing-as name
for that Scene (`as`) and their aliases (`test/fixtures/stashdb-2026-11-19/performer-names.json`:
692 credits, 81 performing-as names, 1,873 aliases of which 917 are single words). Each was
tried as a performer name, on top of the complete rule above (322).

| Performer names tried | Found | Wrong-scene matches |
|---|---|---|
| StashDB name only | 322 (89.9%) | 0 |
| **+ performing-as names** | **327 (91.3%)** | **0** |
| + all aliases | 327 (91.3%) | 0 |
| + aliases of two or more words | 324 (90.5%) | 0 |
| + numbered names without the number ("Stephanie 2155" → "Stephanie") | 322 (89.9%) | 0 |
| + performing-as names and aliases of two or more words | 327 (91.3%) | 0 |

The performing-as name is what the studio called the performer in that Scene, so it is what
release names use: `Hegre … Anna L` (Anna Ralphs), `Deeper … Jessi Rae` (Jessi Rae Moore),
`PremiumBukkake … Molly`, `NetGirl … Mckenzi`, and `JacquieEtMichelTV … Camille`, a Scene the
addon had no performers for but StashDB now credits. All aliases found the same five, but half
of them are single first names, which across the whole catalogue would let a first name and a
nearby date stand in for an identity. So performing-as names and aliases of two or more words
are used (`performerNames`, `src/matching/facts.ts`); each item keeps them in its hints.

## What the remaining misses are

Of the 31 releases still missed, about 16 are the addon's own wrong labels, which the rule is
right to refuse (a different film with a similar title, the same studio and day with another
performer, an OnlyFans upload labelled as a studio scene). Counting those out, the rule finds
roughly 95% of genuine pairs. The rest fall into four patterns, each unmeasured:

- **A first name the performer has no credit for** (`CastingCouch-HD … Stephanie` for "Stephanie
  2155", `CathysCraving … Leila` for Leila Mills): about 2.
- **No performers on StashDB, or compilations** ("Various Hostesses"): about 4.
- **Japanese releases whose code is nowhere on StashDB's Scene** (`SSNI-677`, `FSDSS-017`): 2.
- **Title, or title and studio, with no performer**: about 2.
- **Undated releases** where the title test fails although the studio and performer are present:
  about 4.

## Why each part is there

- **Same studio, same day is common.** 32 studio+date pairs in the sample had more than one
  scene (for example, three Nubiles scenes on 26 11 17). Studio + date alone is not an
  identity.
- **Dates drift by a day or two** between a release name and StashDB (Hegre `26 11 17`
  against 2026-11-18). Timezones or publishing lag.
- **Some groups name releases without a date:** `Nomi Carter - Corrupting Abstinence
  [MP4-2160p]`.
- **Scene titles often contain the performer's name** ("Chloe Amour DP Threesome"). Counting
  those words as a title match made every scene of that performer match. That was the cause
  of all 7 wrong matches in an intermediate version of the rule.

## Known release names from a Stremio addon

All 40 sampled scenes from the addon's `stashdb_cat` catalogue answered `/stream` with a
release name and info hash, e.g. `stash:<uuid>` → `BrazzersExxtra 26 11 17 Nomi Carter
Corrupting Abstinence XXX 1080p…`. So the addon is effectively a ready-made StashDB-scene →
release index for the content it covers. The sample was recent content only, and probably
only scenes the addon had already matched. How to use this is a separate decision.

## Many more names (2026-11-21)

### Data

430 StashDB Scenes, each searched through Ether with every query any order might make: the code,
`StudioWord YY MM DD`, each performer with the title (raw, and cleaned as below), each performer
with the Studio word, each performer's `megapack` and `pack`, `StudioWord siterip`, and the cleaned
title alone and with the Studio word. Three sets: **random** (250 random StashDB Scenes),
**labelled** (120 from the 2026-11-18 fixture, each with its known torrent) and **riley** (60 of
Riley Reid's Scenes, 2011–2016). Indexers: NZBGeek (Usenet) and The Pirate Bay; XXXClub was
blocked all day, so torrents are few (1,097 torrent results against 17,803 Usenet). In all 21,884
results, **13,410 distinct release names**.

`test/fixtures/search-harvest-2026-11-21.json` keeps what the replay needs: every result that
Matches its Scene by rule (f) before or after the changes below, and up to two playable packs per
pack search; names, sizes, Usenet or torrent, debrid-cached, and the cost of each search made
alone and uncached (Scenes 0–14; median **3.8 s** over 34 searches; a debrid check 16 ms). No
links, ids or keys.

### Labels

- **Exact:** the labelled set's torrents. Only 14 of the 120 came back from these searches (TPB
  answers were thin). As names, both rules match 107 of the 120 to their Scene and none to another
  of the 120.
- **Silver:** a release whose name carries the Scene's Studio (or alias), its exact date and a
  performer's full name, or its trusted code, among that Scene's own results: 750 pairs, on 69
  random, 105 labelled and 13 Riley Scenes. Hand-checked: a seeded sample of 30 was 29 right; the
  odd one is `SilviaSaint.13.05.07.Carmen.Croft.And.Cristina.Jolie.Have.Busty.Fun` for StashDB's
  `BTS-Carmen Croft And Cristina Jolie Have Busty Fun` (the release is the main Scene; the Studio
  names its BTS releases `….BTS`). Both rules find every silver Scene.
- **Beyond silver:** each Scene's matches that are not silver (91 when checked, 83 in the final
  rule), a seeded sample of 40 checked by hand: 39 right, and the wrong one was rule (f)'s own
  (`MetArtX.20.02.25.Elin.Flame.Study.Break.2` for `Meet A New Day` of the 23rd), refused now.
- **Collisions:** a name matched to two of the 430 Scenes with different titles: none before or
  after. A sharper test: every name in the harvest mentioning Riley Reid against all 798 of her
  StashDB Scenes. **Rule (f) matched 33 of them to two Scenes or more** (so at least one wrongly):
  her `PART 1…8 MegaPACK`s to `Peter North POV #36 Part 1` and `Tushy Eva Part 2` (the title's
  only long word was `part`), `[OnlyFans] Riley Reid Office Solo` to three `Riley Reid Solo`
  Scenes, `iPT.Team` to `Team Riley Reid`, `A Perfect Morning With Riley` to `Perfect Mix!`, BTS
  releases to the main Scene. **After the changes: 4**, each one shoot StashDB lists twice on a
  day (`Twistys A Birthday Treat` / `When Girls Play Happy Birthday Twistys!`), three BTS Scenes of
  one day at Penny Pax Live, and `After Party` at Blacked Raw and Reid My Lips.

### How releases are named

Of the 10,999 names the raw searches returned:

- **Dates:** `Studio.YY.MM.DD` dotted (6,796, 62%) is the scene groups' form; `Studio YY MM DD`
  with spaces (224) is TPB's; `YYYY-MM-DD` (146); **day first with a four-digit year** (202:
  `[FirstAnalQuest] Cute Amanda Clarke (27.02.2018)`, `Deeper-Jessi.Rae-Key.Mistress.[18.12.2025]-XXX`),
  which rule (f)'s date test did not read as a date; one group puts its *upload* date first
  (`27.02.2025 WEBDL Yurievij PornPlus Vina.Sky.Always.Be.Closing`); month names (5: `NEW 15 June
  2018`); a year alone (`Studio.2025.Title`, 85, mostly OnlyFans and ManyVids); episode numbers
  instead of dates (`PornFidelity.E1173`, `CzechVRFetish.E031`, 30).
- **Studios:** the site squashed (367 distinct leading words; `BrazzersExxtra` 379, `ATKGirlfriends`
  334, `PornMegaLoad` 302). Often not StashDB's Studio: the network or another site of it
  (`PureTaboo` for Future Darkly, `MetArtX` for MetArt, `18OnlyGirls` for All Fine Girls,
  `DillionHarperExclusive` / `BritneyAmber` for Cherry Pimps Archives, `RealExGirlfriends` for Deep
  Throat Love, `TrenchCoatX`), or for DVD scenes the distributor and the film
  (`RealityJunkies.Corrupt.Schoolgirls.16`, `SweetSinner.Shades.Of.Kink.7`) with no date or performer.
- **Performers:** first names or another spelling (`Katy Jane` for Katy Jayne, `Belle Ohara` for
  O'Hara, `Ashley Aixi` for Ai Xi, `Andreana` for a Scene StashDB credits to Esmi Lee); the men
  rarely; several women in StashDB's order or not.
- **Titles:** usually after the performers, sometimes missing (`Blacked.26.10.20.Cc.Wilde.XXX`);
  truncated (TPB cuts names at 64 characters: 123 of 682 TPB names; NZB names too); the
  performer's name inside the title written once; `#09` as `9`; `Scene 3` rarely kept.
- **Tags:** `XXX` (7,405), resolution (`2160p`/`4k` 1,134, `1080p` 4,033, `720p` 819, `480p` 619,
  `XviD` 655), groups (`WRB` 1,645, `P2P` 572, `KTR` 546, `NBQ` 365, `U4A` 273 for RAR'd packs),
  obfuscation suffixes (`-Pornfuscated` 541, `-p0rnFuscated` 65, `-Obfuscated` 39), Usenet posts
  (`[23/37] - … .part21`, 115; `.partNN`/`.rar`/`.vol`, 429). Pack words in 3,372 names
  (`MegaPACK` 2,516).
- **Dates disagree with StashDB:** a day or two (publishing lag), a DVD scene against its web
  release (weeks to a year), and Scenes StashDB dates otherwise (`SapphicErotica.13.10.22` for
  2013-05-07, `CatalinaCruz.22.06.29` for 2024-10-26).

### What rule (f) missed, and matched wrongly

By hand over the near misses (own results sharing a performer or the Studio): a performer under
another name with the Studio, date and title all there (`MoneyTalks.13.05.07.Andreana.Back.Seat.Grinders`,
`WankItNow 22 07 15 Belle Ohara Sister Model`); a compilation with no performer
(`Hegre … Female Orgasm Cumpilation`); the network's name with the exact date and title
(`PureTaboo.18.07.03.Future.Darkly.The.White.Room`); day-first dates; StashDB's date far from the
release's with performer, Studio and title all agreeing; names cut inside the title
(`[RealSlutParty] Jennifer Lynn, Sasha Hall, Erin Stone (Blow Out`). Not attempted: DVD releases
named by film and volume only, episode numbers, titles StashDB writes as a description.

Wrong, besides the collisions above: undated releases whose one title word was a format word
(`Brazzers Live 15 …` for `Candy Manson LIVE`, `video diary 5` for `Video Diary 2.3`), and a date
two days off at a daily Studio with a title of its own.

### Rule changes, measured

`matchesRefined` (`src/matching/rule-f.ts`), what `releaseMatchesScene` now uses after the scene
code. Each part, then all together (Scenes with a match among their own results; collisions as
above):

| Change | 358 labelled: found | wrong | random | labelled | riley | Riley-decoy collisions |
|---|---|---|---|---|---|---|
| Rule (f) with code (before) | 327 | 0 | 81 | 106 | 22 | 33 |
| Day-first dates (upload date ignored) | 327 | 0 | 80¹ | 106 | 22 | 33 |
| Undated guards² | 327 | 0 | 79³ | 106 | 18³ | 4 |
| Studio + date ±1 + strong title, no performer | 328 | 0 | 84 | 107 | 22 | 33 |
| Performer + Studio + strong title, any date | 327 | 0 | 82 | 106 | 22 | 34 |
| Name cut inside the title | 327 | 0 | 82 | 106 | 22 | 33 |
| **All, with the own-title guard⁴** | **328** | **0** | **84** | **107** | **18** | **4** |
| Not adopted: performer written as one word (`CatalinaCruz`) | 327 | 0 | 82 | 106 | 23⁵ | 33 |
| Not adopted: month-name dates | 327 | 0 | 79 | 106 | 22 | 33 |
| Not adopted: performer one letter off, Studio and exact date | 327 | 0 | 82 | 106 | 22 | 33 |

¹ Measured before the upload-date guard (which keeps the `WEBDL` match lost here); otherwise it
loses only matches that were wrong (`video diary 5/6/8`) or doubtful, and gains three right ones.
² Packs never match; extras (BTS, interview, featurette) match only extras; an undated title match
needs a word that is not a format word (`solo`, `live`, `part`…), is read before the tech tail
(`XXX`, resolution, codec), needs most of the release's own words to be the title's when only one
title word is found, and the title's numbers to agree. ³ Measured before two fixes in the final
rule (a leading `[720p]` is not the tech tail; `WEBDL` is not taken for one), which keep two right
matches lost here; every other lost Scene's matches were wrong, or a BTS Scene given its main
release. The final version of the cut-name rule also needs a title word that is not a performer's
(the first took `… Nila Mason - Nila Ma` for `Nila Mason & The Two Studs`).
⁴ A release two days off whose own words make another title is refused
(`MetArtX.20.02.25.Elin.Flame.Study.Break.2`); a title written without its dots counts
(`Gfe.Pov` for `G.F.E.P.O.V.`). ⁵ The gain was wrong: `MikeAdriano` the studio taken for Mike
Adriano the performer.

On the 358 labelled names: **328 found (was 327), 0 wrong**. Gained: two compilations with no
performer (`FuckPassVR … Best Big Tits Adventures Vol 1`, `Hegre … Female Orgasm Cumpilation`).
Lost: one label that names another Scene (`MetArt 26 11 17 Lucy Dumas Power Cycle 2` labelled
`Denim Rebel 2`, two days off at MetArt X). `test/rule-f.test.ts` keeps rule (f)'s three steps at
317 and the complete rule as measured on 2026-11-20 at 327, and adds the refined 328 with the
names gained and lost; `test/search-order.test.ts` holds the harvest numbers.

**Why the misses are refused** (2026-12-03, `releaseVerdict`, `docs/refusal-reasons/`). On the 358
labelled names with the bare facts `test/rule-f.test.ts` gives the rule, 324 are found and the 34
misses are refused for: no performer 25 (the name credits nobody the Scene lists, and no Studio
with a strong title lets it in), title 5, no studio or title 4. The other plugin's own count of its
refusals of names ours finds is in `docs/research/theporndb-plugin.md` ("Measured"): a title that
does not match is its commonest (80 of 127), and ours refuses on the title 9 times in all.

### Inside packs: a DVD's date against its web release

`2011.11.10.NewSensations.DigitalSin.Angel Face 2.avi` was refused for StashDB's `Riley Reid -
Angel Face #2` (New Sensations, 2012-11-05): a date more than 31 days off was refused even with the
Studio and the whole title. Measured with `scripts/measure-pack-matching.ts` (Riley Reid's 798
Scenes against her 10 listed packs, 11 other performers' packs as control), allowing a date up to
N days off when the Studio matches, the title is strong, its volume or scene number agrees and
half the file's own words are the title's:

| N | Scenes matched | to one file | "likely wrong"¹ | in others' packs |
|---|---|---|---|---|
| 31 (before) | 401 | 387 | 4 | 2 |
| 100 | 404 | 389 | 6 | 2 |
| **400** | **406** | **391** | **6** | **2** |
| 800 | 406 | 391 | 6 | 2 |

¹ The flag of the measurement script (a date more than a day off and no rule (f) title match).
The five gained, all right by hand: `Angel Face 2`, `My Daughter's Boyfriend 7.sc1` (12 days),
`Masseuse 5` (63 days), `Lesbian Love Stories 4` (119 days), `Cuties 3` (37 days); and `Squirt
Bang Part 2` now takes `Squirt Bang 2.mp4` over a year-only `Squirt Bang.mp4`. No `Angel Face 3`
for `Angel Face 2`: the numbers must agree. Adopted at 400 days (`DVD_GAP_DAYS`).

### Search order, replayed

`scripts/replay-search-orders.ts` replays an order over the recording: its searches in waves (one
search per wave is one at a time), stopping after the first wave in which a matching release
**plays now** (an NZB, or a torrent a debrid service holds) or a pack known to hold the Scene was
found. A wave costs its slowest search (3.8 s unless measured), plus a debrid check when it found
torrents; a pack hit adds a 17 s listing. Pack leads count as found only for Riley Reid, whose
packs' files are known (`riley-reid-packs-2026-11-21.json`) and only when the in-pack rule finds
the Scene there; other pack leads are reported apart. Searches the recording lacks count as
finding nothing (the title alone and with the Studio were recorded only where cleaning changed the
title), so orders using them are scored low if anything.

How much parallel searches slow each other is not in the recording: its parallel Scenes ran many
at once, so their times (median 25 s) say nothing about a wave of a few. So each order is scored
at four assumptions, from a wave costing its slowest search (contention 0) to as much as making
them one at a time (contention 1), and ranked by the mean share played within 25 s (Ether's Play
window), then the median and 90th percentile time, then the share found. Searches are reported
only. All with the refined rule; 430 Scenes:

Since 2026-12-03 an image set never Matches (`docs/image-sets/`). One random Scene, `Perfect
pussy`, had been found only by its image set, so every order's shares below fall by up to 0.5
points; the chosen order still ranks first. `test/search-order.test.ts` holds the new numbers.

| Order | ≤25 s at 0 | 0.25 | 0.5 | 1 | mean | median | p90 | found | searches |
|---|---|---|---|---|---|---|---|---|---|
| Before (code, Studio-date, women + title; packs; men + title; men's packs), stopping at any match | 43.3% | 43.3% | 43.3% | 43.3% | 43.3% | 3.8 s | 32.2 s | 49.1% | 4.6 |
| The same, going on until something plays | 43.3% | 43.3% | 43.3% | 43.3% | 43.3% | 3.8 s | 32.2 s | 49.1% | 4.7 |
| Men + title with the women's, before packs | 43.3% | 43.3% | 43.3% | 43.3% | 43.3% | 3.8 s | 32.2 s | 49.1% | 4.7 |
| StashDB's performer order | 43.3% | 43.3% | 43.3% | 43.3% | 43.3% | 3.8 s | 32.2 s | 49.1% | 4.7 |
| Title searches before Studio-date | 43.3% | 43.3% | 43.3% | 43.3% | 43.3% | 7.6 s | 32.2 s | 49.1% | 5.0 |
| Cleaned titles | 44.0% | 44.0% | 44.0% | 44.0% | 44.0% | 3.8 s | 32.2 s | 49.8% | 4.6 |
| Cleaned titles, `Scene N` dropped | 44.0% | 44.0% | 44.0% | 44.0% | 44.0% | 3.8 s | 32.2 s | 49.8% | 4.6 |
| Cleaned, then raw titles | 44.2% | 44.2% | 44.2% | 44.2% | 44.2% | 3.8 s | 32.2 s | 50.0% | 4.9 |
| Cleaned + performer + Studio | 44.7% | 44.7% | 44.7% | 44.7% | 44.7% | 3.8 s | 39.9 s | 50.2% | 5.5 |
| All title searches¹, one at a time | 44.7% | 44.7% | 44.7% | 44.7% | 44.7% | 3.8 s | 47.5 s | 50.7% | 6.8 |
| All title searches, 2 at a time | 44.9% | 44.9% | 44.9% | 44.7% | 44.8% | 3.8 s | 32.2 s | 50.7% | 7.3 |
| All title searches, 4 at a time | 46.3% | 45.1% | 44.9% | 44.2% | 45.1% | 3.8 s | 24.6 s | 50.7% | 8.3 |
| All title searches, 6 at a time, packs in their own waves | 45.3% | 45.1% | 44.9% | 44.7% | 45.0% | 3.8 s | 28.4 s | 50.7% | 9.3 |
| All title searches, 8 at a time, packs in their own waves | 47.0% | 45.1% | 44.9% | 12.8% | 37.4% | 3.8 s | 24.6 s | 50.7% | 9.8 |
| All title searches at once, then the packs at once | 50.7% | 44.9% | 43.5% | 12.8% | 38.0% | 3.8 s | 24.6 s | 50.7% | 10.2 |
| Every search at once | 50.7% | 43.7% | 25.3% | 0.2% | 30.0% | 3.8 s | 20.8 s | 50.7% | 12.6 |
| **Chosen: all title searches, 6 at a time, the first packs in the last wave** | **49.1%** | **45.1%** | **44.7%** | **44.7%** | **45.9%** | **3.8 s** | **24.6 s** | **50.7%** | **8.8** |

¹ Each performer with the cleaned and the raw title, the cleaned title alone and with the
Studio, each featured performer with the Studio.

What the data says:

- **The men last made no difference.** Their title searches with the women's, after the packs, or
  every performer in StashDB's order: identical on every measure. Where they go is free; they are
  kept after the women's.
- **Studio-date first.** It finds most Scenes found at all on the first search (median 3.8 s);
  title searches first doubled the median.
- **Cleaning the title** found 3 Scenes the raw title missed (`Riley Reid Riley Reid - Angel
  Face #2` finds nothing), and the raw title kept 1 the cleaned one missed; dropping `Scene N`
  changed nothing. Each performer with the Studio word found 1 more, the title alone and with the
  Studio 2 more.
- **Parallel waves** help most where it matters, the Scenes found only by a late search or in a
  pack: a pack listing (17 s) fits in Ether's 25 s only when the pack search starts within the
  first two waves. Waves of 6 played 49.1% within 25 s against 44.7% one at a time if searches do
  not slow each other, and never fewer than one at a time however they queue; all at once or
  eight at a time is fastest only if they do not slow each other, and collapses if Ether makes
  them one after another (a wave of 10 at 3.8 s each is 38 s).
- **Overall** (refined rule and chosen order against the rule and order before): within 25 s
  43.3% → 49.1% (no contention; 45.1% at a quarter); 90th percentile 32.2 s → 24.6 s; found 48.8%
  → 50.7%; searches 4.7 → 8.8 a Scene. Random Scenes: 24.4% → 27.6%; labelled: 87.5% → 89.2%;
  Riley's: 33.3% → 58.3% (found 73.3% → 70.0%: the rule no longer takes her packs and other
  Scenes for these).

Built (`src/playback/search.ts`, `packs.ts`, `resolve.ts`): `searchQueries` makes the order above
(at most `MAX_SEARCHES` = 12), `findReleases` makes them `SEARCH_WAVE` = 6 at a time with
`Promise.all` and stops after the first wave with a release that plays now (a wave finding only
uncached torrents no longer stops it); the first pack searches (`packQueries`) fill the last
wave's spare places and their answers go to the pack search; the rest are made 6 at a time, a
wave's packs listed before the next wave. `test/search-order.test.ts` replays the chosen order
(built from `searchQueries` and `packQueries` themselves) against every order above and fails if
any scores better.

### Title cleaning

`cleanTitle` (`src/playback/search.ts`): performers' names in the title removed (with a `'s` after
them), `#` and leading zeros dropped, dashes, colons and brackets made spaces; empty when only names
were left (no title search then, e.g. `Honey Demon`). 231 of the 430 titles change. Searched with
each performer, before the raw title; the raw title is kept as a second search since it found one
Scene the cleaned one did not. `Scene N` is kept (dropping it changed nothing measured).

### Search ideas from the naming study (2026-11-21, second pass)

A second harvest pass searched the same 430 Scenes with the searches the naming findings above
suggest, each tagged by idea (NZBGeek and TPB again; their times ran in parallel, so every one
costs the typical 3.8 s in the replay):

| Idea | Example | Searches | Results | Matches (Scenes) | Silver |
|---|---|---|---|---|---|
| `performer-date`: each performer with the date | `Demmy Blaze 22 09 03` | 812 | 2,917 | 630 (190) | 619 |
| `studio-spelling-date`: the Studio as words, `.com` dropped, `&` as `and` | `Passion HD 26 10 14` | 336 | 3,042 | 390 (129) | 385 |
| `alias-date`: each alias, parent and parent's alias, spaced and joined | `Woodman 18 10 15` | 708 | 2,759 | 116 (33) | 114 |
| `alias-title`: the same with the cleaned title | `TeamSkeet Eighteen Year Old Asian Vag` | 701 | 181 | 39 (10) | 38 |
| `alias-performer-title`: performers' aliases and credited names with the cleaned title | `Lulu Eighteen Year Old Asian Vag` | 1,263 | 995 | 29 (14) | 25 |
| `code-bare`: the code without separators | `HUSR259` | 12 | 0 | 0 | – |
| `no-category`: the title and Studio-date searches without the adult category | | 855 | 60 | 0 | – |

Matching is the refined rule with each Scene's facts as the plugin builds them (Studio aliases with
the parent and the parent's aliases, which `studioAliases` already feeds; performers with their
aliases of two words or more); the fixture now holds those facts, and the second pass's searches
marked with their idea. **Wrong matches: none.** Every match that is not silver (18 names, 23
counted by idea) was checked by hand and is right: the network or another site of it with the exact date and title
(`PornMegaLoad.22.09.03.Demmy.Blaze.Celebrates.Scores.30th.Anniversary` for Scoreland, twice for
XL Girls; `PureTaboo` for Future Darkly; `DillionHarperExclusive`/`BritneyAmber` for Cherry Pimps
Archives; `18OnlyGirls` for All Fine Girls), day-first dates, `Andreana` for Esmi Lee, a
`20130531` date, a year-only `IntimatePOV.2023…`, the upload-dated `WEBDL` name. No name matches
two of the 430 Scenes; of the fixture's names mentioning Riley Reid, rule (f) before the
refinements gave 9 to two of her 798 Scenes, the refined rule none. The 358 labelled names are untouched: no rule changed.

**What the plugin did, found first.** `performerNames` puts the performers' aliases and
performing-as names into `performers` for rule (f), and `searchQueries`/`packQueries` searched
every one of them as one more performer, with both titles and as packs: 11.7 searches a Scene
instead of 8.8, the aliases' searches taking the places of the title-alone, Studio-title and
first pack searches. Replayed, that was **44.5%** mean within 25 s (44.7% with no contention)
against 45.9% with the StashDB names only, and the aliases' searches (the `alias-performer-title`
idea) found no Scene the StashDB names did not. So performers are now searched by their StashDB
names (`SceneFacts.credited`, from the item's `performers` field) and the aliases are kept for
matching only.

Each idea against that order (StashDB names searched, no performer-date), inserted right after the
Studio-and-date search unless said; new and faster Scenes at no contention, score as in "Search
order, replayed":

| Idea | New Scenes | Faster | Slower | ≤25 s at 0 / 0.25 / 0.5 / 1 | mean (change) | found | searches | Decision |
|---|---|---|---|---|---|---|---|---|
| none (StashDB names only) | – | – | – | 49.1 / 45.1 / 44.7 / 44.7 | 45.9% | 50.7% | 8.8 | |
| performers' aliases with the titles (as before) | +0 −2 | 1 | 18 | 44.7 / 44.7 / 44.4 / 44.4 | 44.5% (−1.3) | 50.2% | 11.7 | dropped |
| **main performer with the date** | **+7** | **2** | **0** | **50.7 / 47.0 / 46.5 / 46.5** | **47.7% (+1.8)** | **52.3%** | **9.2** | **adopted** |
| every lead performer with the date | +7 −1 | 2 | 5 | 49.3 / 46.7 / 46.5 / 46.5 | 47.3% (+1.4) | 52.1% | 9.4 | |
| Studio spelled as words with the date | +3 | 2 | 0 | 49.8 / 45.8 / 45.6 / 45.6 | 46.7% (+0.8) | 51.4% | 9.2 | |
| first Studio alias or parent with the date | +2 | 1 | 0 | 49.5 / 45.6 / 45.1 / 45.1 | 46.3% (+0.5) | 51.2% | 9.1 | |
| every alias or parent with the date | +2 | 1 | 0 | 49.5 / 45.6 / 45.1 / 45.1 | 46.3% (+0.5) | 51.2% | 9.1 | |
| every alias or parent with the title, at the end | +0 | 0 | 0 | 49.1 / 45.1 / 44.7 / 44.7 | 45.9% (0) | 50.7% | 9.1 | |
| code without separators | 0 | 0 | 0 | – | – | – | – | dropped (no results) |

The seven Scenes the main performer's date search finds: Scoreland and twice XL Girls through
`PornMegaLoad`, `WoodmanCastingX` for Pierre Woodman, `Passion-HD` for Passion HD, `ManyVids` for
`Manyvids: Sweetie Fox` (twice), `Private` for Private Stars (an eighth, Nubiles' `Dressupfun`,
was found by a pack before). Everything the Studio spellings and aliases find, it finds too: on
top of it, each costs a place in the first wave and slows the pack searches behind it
(`test/search-order.test.ts` keeps them all as compared orders):

| On top of the main performer's date search | ≤25 s at 0 / 0.25 / 0.5 / 1 | mean | found | searches |
|---|---|---|---|---|
| **nothing more (chosen)** | **50.7 / 47.0 / 46.5 / 46.5** | **47.7%** | **52.3%** | **9.2** |
| the Studio spelled as words, with the date | 49.5 / 47.0 / 46.7 / 46.7 | 47.5% | 52.3% | 9.5 |
| the same, at the end of the own searches | 49.5 / 47.0 / 46.5 / 46.5 | 47.4% | 52.3% | 9.5 |
| the first alias or parent with the date | 50.0 / 47.0 / 46.5 / 46.3 | 47.4% | 52.3% | 9.5 |
| the same, at the end | 50.0 / 47.0 / 46.5 / 46.5 | 47.5% | 52.3% | 9.5 |
| the first alias or parent with the title | 50.0 / 47.0 / 46.5 / 46.3 | 47.4% | 52.3% | 9.5 |
| spelling and the first alias with the date | 48.8 / 47.0 / 46.5 / 46.3 | 47.2% | 52.3% | 9.8 |
| the performer-date search at the end instead | 50.5 / 46.7 / 45.6 / 45.1 | 47.0% | 52.1% | 9.3 |

Overall (chosen against the order the plugin made before this pass): within 25 s 44.7% → 50.7%
with no contention, 44.7% → 47.0% at a quarter, 44.4% → 46.5% at a half and one at a time;
found 50.2% → 52.3%; 11.7 → 9.2 searches a Scene. Against the order the study chose (StashDB
names), +1.6 points within 25 s and +1.6 found for 0.4 searches more.

**The adult category hides nothing.** The 855 searches without a category, compared with the same
queries made with it in the first pass: 60 results without it against 4,712 with it, none of the
60 among them, all from NZBGeek and all mainstream films (`Wicked 20 02 23` →
`Wicked.Little.Letters.2023…`); TPB answered nothing. No result matched a Scene. The searches
keep `category: "adult"`.

**DVD names with no date and no performer** (`RealityJunkies.Corrupt.Schoolgirls.16`): measured a
rule taking such a name (no date, no performer, not a pack) for a DVD Scene (its title has
`Scene N` or a volume number) when the Studio or one of its other names matches, the title is
strong (`titleStrongly`) and the Scene's volume numbers are all in the name, over all 17,414
harvested names against the 430 Scenes and Riley Reid's 798:

| Rule | Pairs gained | Scenes | Right | 358 labelled found / wrong |
|---|---|---|---|---|
| Studio + strong title + volume agrees + DVD Scene | 0 | 0 | – | 327 / 0 (unchanged¹) |
| without the volume | 13 | 1 | 0 | 327 / 0 |
| without the volume or the DVD-Scene test | 14 | 2 | 0 | 329 / **1** |

¹ With the Studio's other names, before codes and performers' other names. The only DVD-shaped
names in the harvest are `Corrupt Schoolgirls` 13–16, which StashDB's `Corrupt Schoolgirls Scene 2`
(2012-06-01, volume 1; `#02 Scene 2` is 2012-09-07) would take without the volume test; the third
row adds `[NaughtyAmerica].Chanel.Preston.fucking.in.the.bed.with.her.tattoos` for Melissa Moore's
Scene of the same title. Not adopted: the safe form finds nothing here, and the loose forms are
wrong. `test/rule-f.test.ts` keeps the Corrupt Schoolgirls names unmatched.

### To verify live

- That Ether runs a plugin's parallel `sources.resolve` calls at the same time (the waves'
  benefit), and how NZBGeek answers six at once (contention). If they queue, waves of 6 cost
  nothing against one at a time; if Ether rejects concurrent calls, `SEARCH_WAVE = 1` restores the
  old pacing.
- The searches per Play roughly double (9.2 against 4.7 a Scene); NZBGeek's daily API limit.
- Pack searches answered in the first job call (prefetched) with the TPB addon's MegaPacks set up.

## 200 random Scenes played (2026-11-22)

Two samples of 100 random never-searched Scenes from the ~990k catalogue, each pressed Play as
StashFlow does, three at a time, on Ether v0.3.18 with NZBGeek and The Pirate Bay. Each search
that kept nothing now stores why (`SceneReleases.miss`, `store.ts`).

| Outcome | Run 1 | Run 2 (with the fixes below) |
|---|---|---|
| Played | 19 | 19 |
| No results at all from the indexers | 29 | 32 |
| Results, the close ones other Scenes of the performer or Studio | 25 | 31 |
| Results, none close | 5 | 3 |
| Matched, every NZB incomplete (expired posts) | 10 | 12 |
| Matched, only torrents no debrid service holds | 6 | 2 |
| Found, but Ether could not open the archive (422) | 6 | 1 |

- **Right releases refused, fixed:** `FakeTaxi 01-23-2014 - E093 Tanya Lixx` (month-first date)
  and `BukkakeFest.E02.Grace.Harper.Bukkake` for `Bukkake 2` (episode number). The measured
  numbers above are unchanged.
- **Code-titled Scenes** (`MIDA-139`, 18 of 200, nearly all JAV) are now searched by the code, but
  neither indexer returns anything for them: a JAV-carrying indexer is needed.
- **Tried and dropped:** a release named after the network on the Scene's day with no title of its
  own (`PornMegaLoad.24.05.16.Mariza.Rabbit.Solo` for Scoreland). It matched an EvilAngel release
  to another Studio's Scene and two Riley Reid names to two of her Scenes.
- **Archives Ether cannot open** after `usenet_check` passed them (compressed RAR, first volume
  missing, parts out of place): 7 of 200. Asked upstream.

## Studio names release names do not follow (2026-11-28)

**Question.** Do we miss releases when StashDB writes a Scene's Studio as a collab
(`TeamSkeet X Lethal Hardcore`, about 177 Studios and 3,400 Scenes), a compilation Studio
(`Vixen Media Group - Compilations`, `DFXtra Compilations`), under a `(Network)` parent, or with a
bracketed tail, a site suffix, `&` or accents? Should such a Scene be searched another way?

**Data.** 168 Scenes from the live library, dated 2019 or later, in 16 groups
(`scripts/research/sample.py`), each searched with the plugin's own searches and with up to 14
more: each side of a collab with the date, the partner with the title, the sides joined without
the `x`, the Studio and its aliases without their tails with the date and the title, the names of Vixen
Media Group's Studios with the date, the second to fourth featured performers with the date
(`scripts/research/harvest-job.ts`). 2,225 searches, 6,646 results, NZBGeek only: The Pirate Bay's
API was unreachable that day and XXXClub needs a browser challenge per search on a fresh instance,
so **torrents were not measured**. Kept in `test/fixtures/studio-naming-harvest-2026-11-28.json`
(names, sizes, which search found each; no links or keys); `scripts/research/analyse.ts` and
`exact.ts` read it.

**Searches.** No other spelling found a matching release that the plugin's searches had not
already returned, in any group. Collabs are posted as `TeamSkeetXCamSoda.20.07.23…`, which the
Studio-and-date search finds, or under a catch-all Studio of the parent's (`TeamSkeetExtras.20.06.17…`),
which the performer-and-date search finds and the parent alias matches. For 31 of the 54 unfound
collab Scenes nothing was posted on the Scene's day or under its title at all. Vixen Media Group's
compilations are not posted as single releases. The searches stay as they are.

**Matching.** Five Scenes were found and refused, and are matched now (12 release names; no other
verdict changed in the 6,646, and the labelled 328 with none wrong holds):

- a Studio named after its parent with a dash (`Vixen Media Group - Intimates`; the three such
  Studios on StashDB are all Vixen Media Group's) takes its sister Studios' names as its own
  (3 of 4 Intimates Scenes: `Vixen.21.02.18.Freya.Mayer.Intimates.Series`,
  `Deeper.20.05.09.Maitland.Ward.Intimates.Series`). The StashDB client asks for them
  (`sub_studios`, once per parent Studio) and they travel in the Scene's `studioAliases`, so **Scenes
  already stored get them at the next full Scene rewrite**, not before;
- a Studio is read without a trailing `Compilations` (`DFXtraOriginals.25.10.28.Redheads.And.Cuckolds.Compilation`
  for `DFXtra Compilations`);
- a compilation named by its Studio and day alone (`DFXtraOriginals.25.07.24.Compilation.XXX`; 46
  such days among the harvested names, 33 of them `TeamSkeetSelects`) matches a Scene of that
  exact day whose own Studio leads the name and which is itself a compilation (its Studio ends in
  `Compilations` or `Selects`, or its title says so).

**The day-only rule, measured** (a second run the same day: 16 `TeamSkeet Selects`, 12 `MYLF
Selects` and 14 Scenes of other Studios titled as compilations; 839 searches, 686 results, in
`test/fixtures/studio-naming-harvest-selects-2026-11-28.json`). 12 more Scenes found (6 and 6), all
through names such as `MylfSelects.24.02.01.Compilation.XXX`; `MYLF Selects` goes from 5 of 12 to
11. One wrong match in the first version, fixed: `MylfSelects.22.06.21.Compilation` (21 June
2022) read day-first is 22 June 2021, another compilation's day, so the rule reads the year first
only. No Scene of the 14 titled compilations elsewhere changed. In the names of both runs,
`TeamSkeetSelects` (74 days), `MylfSelects` (23) and `DFXtraOriginals` (37) never posted two
titles on one day.

Five more were refused with the Studio and the exact day but no performer, and the rule was
widened for them (owner, 2026-11-28): a Studio of nothing but compilations (`… Compilations`,
`… Selects`), when its whole name leads the release, takes that day's release whatever its title
(`TeamSkeetSelects.21.11.03.Ebony.Teens.Compilation`, a title of tag words only;
`TeamSkeetSelects.21.07.25.Sapphic.MILFs` for `Sapphic Mylfs`;
`TeamSkeetSelects.22.03.06.Heres.To.New.Experiences`), which rests on one compilation a day; and a
compilation at a Studio with other Scenes needs its title, tag words and all
(`AussieFellatioQueens.22.01.02.Facial.Compilation.2021`, `VRBangers.21.08.04.The.Best.Anal.Compilation`).
In all, over the 42 Scenes: **17 more found, none wrongly** (8 found before, 25 now); over the
first run's 168, the 5 above and no other change (`scripts/research/diff.ts`).

**Reviewed the same day**, and tightened where a made-up name got through: the Studio's whole
word must lead the release, alone or before another capitalised word (`TeamSkeetStepSiblings` is
not `TeamSkeet Selects`, nor `KinkyBites` `Kink Compilations`); a compilation matched by its title
needs the release's own words, before its tech tail, to say it is one; a bracketed tail does not
hide a compilation Studio; a two-digit year is the Scene's own century's. The counts above are
unchanged. Known and left: a Studio's name is looked for anywhere in a release name, as it always
was, so `EvilAngel.21.02.18.Freya.Mayer.Goes.Deeper` would match an Intimates Scene of hers that
day through the sister Studio `Deeper`, and a sister Studio's own Scene with her that day
(`Vixen.21.02.18.Freya.Mayer.Weekend.Getaway`) would too.

The one Studio named in the rule went too: `ManyVids: X` read as `manyvids` is now any name read
up to its colon, while four letters or more are left. StashDB has no `ManyVids: …` Studio today
(creators are Studios under the platform, 12,224 Scenes, matched through the parent), and its
colon Studios read the same or shorter (`Mission: Asspossible` → `mission`). The labelled counts
and both harvests are unchanged. `score-release-matching.py` keeps the ManyVids form it was
measured with.

A Studio is also read without StashDB's bracketed tail (`Adult Time (Network)` was `adulttimen`
once cut to ten letters): right, but it changed no verdict in this harvest.

Left alone: `LucidFlix.23.12.11.Kazumi.In.3033` (eight months from StashDB's date, the performer
written `Kazumi`) and `Mylf.x.SINematica-Fun.on.the.Balcony-31-02-24-1080` (no performer, an
impossible date). `EvilAngel.22.09.08.Billie.Star` for a `TeamSkeet X Adult Prime` Scene of the
same day is another Scene: a collab's partner is never any Studio.

## Another Scene of the same day (2026-11-29)

Seen on live: FTV Girls put out three Scenes with Mia Malkova on 2025-09-20 (`Unique Spreads`,
`More Please`, `White Princess`), and each Scene Matched all three's releases, since a release of
the Studio, the performer and the exact day Matches whatever its title. StashFlow's versions menu
then offered five 2160p versions, three of them other Scenes.

`withoutOtherScenes` (`rule-f.ts`) reads a search's matching releases together, once the search is
whole: those with the largest share of the Scene's title are the Scene's own, and a dated one with
a smaller share and two or more words that neither the title nor those releases have is left out.

Measured with `scripts/research/same-day.ts` and the same loop over two other sets:

| Set | Scenes with a match | Changed | Left out |
|---|---|---|---|
| The two Studio-naming harvests of 2026-11-28 | 87 | 0 | 0 |
| The 430-Scene harvest of 2026-11-21 | 216 | 0 | 0 |
| Live's stored records with two or more release names, 2026-11-29 | 143 | 1 | 2 names (the FTV Girls Scene's) |

Two earlier drafts were wrong on these sets and are why the rule compares releases with each other
and reads only dated names: one left out `Vixen.25.10.19.Ashley.Aixi.And.Joanna.Wei` beside the
same release named with its title (performers StashDB does not credit read as a title), the other
a pack beside a release.

The same three sets gave the same counts after the rule was reworked on review (the share of the
title in place of any one title word; read once per search, not once per wave, since a release
dropped after one wave could be one a later wave's release would have kept).

### Where the day's Scenes are known

`withoutOtherScenes` cannot judge one release on its own, nor a search that brought back only the
other Scenes' releases. `namesAnother` (`rule-f.ts`) does, with StashDB's list of the day's Scenes
with the performer. It compares two titles on the words each has and the other lacks, so a series
name they share decides nothing: the release is the other Scene's when it Matches it, carries 60%
of the words only the other's title has, and none of the words only this Scene's has.

| Scene | Other Scene of the day | Release's own words | Another's? |
|---|---|---|---|
| Beautifully Flexible - Unique Spreads | Beautifully Flexible - More Please | More Please | yes |
| the same | the same | Beautifully Flexible More Please | yes |
| the same | the same | Beautifully Flexible | no: the shared name alone |
| the same | the same | Sunny Afternoon | no: neither title |
| Backdoor Debut | Anal Creampie Threesome | First Anal | no: one word of three |

The recent-release feed and Local-file identification already hold the day's Scenes (`scenesOn`)
and narrow them with `scenesItNames`. A search asks for them once (`days-scenes.ts`), and only when
no release carries the Scene's whole title and one may be another's (`mayBeAnothers`). The 60% is
the share `titleMatches` asks of a title; it was not measured for this use, there being one real
case to measure on.

Not covered: the Hint provider's releases and files found inside packs are not read by either rule.

## How tight the length check can be (2026-11-29)

Ether refuses a file whose running time is too far from the Scene's. The allowance was a quarter of
the Scene, at least three minutes: a judgement, never measured. Measured on live:

**Right files.** Of 686 stored releases (torrents) whose length Ether had read, against their
Scene's length: 663 within 5 seconds, 668 within 1%, 677 within 2%, 680 within 5%, 684 within 10%.
All 686 had passed the quarter, so a right file further off than that cannot show here.

**Other Scenes of the same day.** Of 726,296 Scenes with a length, a date, a Studio and a
performer, 71,890 have another Scene of the same Studio, day and performer under another title.
How many of those have such a Scene within the allowance, so that length cannot tell them apart:

| Allowance | Right files within it (of 686) | Scenes with a sibling inside it (of 71,890) |
|---|---|---|
| a quarter, at least 180 s (until now) | 686 | 50,769 (71%) |
| 10%, at least 60 s | 684 | 35,029 (49%) |
| 5%, at least 60 s | 680 | 29,861 (42%) |
| 3%, at least 30 s | 680 | 23,098 (32%) |
| **2%, at least 30 s (taken)** | 680 | 21,893 (30%) |
| 1%, at least 15 s | 668 | 16,677 (23%) |
| 1 s | | 6,207 (9%): the same Scene entered twice, most likely |

So length alone cannot be the whole answer: three in ten sibling Scenes are as long as each other.

**Reading a Usenet release's length ahead of Play** would make Play's own check instant (Ether
keeps what it read). `media.probe` from a job refuses an NZB: `background check cannot decide this
source` (Ether 50d70b575, one run of `scripts/research/probe-job.ts` on a throwaway Ether). Only a
debrid-cached torrent can be read ahead (`length-check.ts`).

## Scenes with series codes (2026-12-03)

Release-codes ticket 00 (`docs/release-codes/spec.md`): would reading a code with any separators
(ticket 01) gain names, and would refusing a name that carries a second code of the series (ticket
02) catch any?

**Data.** 60 Scenes of the live library whose StashDB code has the series shape
(`scripts/research/sample-coded.py`): 40 from ten JAV Studios (S1, MOODYZ DIVA, Idea Pocket,
Prestige, SOD Create, Madonna, Wanz Factory, Kawaii, FALENO star, E-body; 2019 or later) and 20
western (LATIN TEENS productions `LTP…`, Giorgio Grandi `GIO…`, XFreaX `XF…`, Bang Bus `BB…`, Belt
Bound `BB…`). Each was searched for its code as StashDB writes it and joined with no separator
(`SONE-104`, `SONE104`), 98 searches a pass, in two passes on a throwaway Ether: NZBGeek alone,
then The Pirate Bay and XXXClub alone. A job gets a tenth of an indexer's daily limit, so the
plugin's other searches (about 600) were not made. `scripts/research/coded.ts` reads such a harvest;
this one was not kept in the repository (third-party release names, removed 2026-12-15, #139).

**Found.** 34 names for 13 Scenes, every one by the code as StashDB writes it; the joined search
found nothing more.

- NZBGeek holds none of the 40 JAV Scenes (98 searches answered, 0 JAV names): 9 names, all western.
- The torrent indexers found 5 JAV Scenes, one name each (`ipx-885 | Jav.mp4`,
  `JULIA WAAA-082 Squirting And Fucking …`), and 8 western Scenes (20 names).
- Every one of the 34 carries the code as today's `codeMatches` reads it (`LTP341`, `ipx-885`,
  `GIO2147`), and every one Matches its Scene today.

**Ticket 01 gains none** (no name writes a code split or joined another way), and **ticket 02
catches none** (no name carries a second code of its series; none of the 34 is refused by the strict
rule either: the `LTP…` names with a date or a resolution after the code stay the Scene's). With
none of the 25,431 fixture names either, neither change can be shown to help. Not measured: the
plugin's other searches for these Scenes, and indexers the Owner has not set up (JAV is posted
mostly on trackers neither indexer covers: 35 of the 40 JAV Scenes found nothing).

## Movies (2026-12-23)

ThePornDB's movies (#134, `matching/movie.ts`). A movie's Release carries no Performer, which rule (f) asks
for first. 47 movies' titles were searched once each on a throwaway Ether with the Owner's indexers: 11
volumes of well-known series, which the rule was written on, then 36 picked at random from what 20 one-word
searches brought in (generic titles from small Studios), which it was not. Every name taken was read by
hand. The harvests are not kept in the repository.

| | Movies | Named by some result | Rule (f) | The movie rule | Wrong |
|---|---|---|---|---|---|
| Series volumes | 11 | 11 | 3 | 8 | 0 |
| Random | 36 | 2, and 3 with no Studio or year | 0 | 2 | 0 |

- One of rule (f)'s three was wrong: `<Performer> - <Title> 13`, one scene of the film.
- The three volumes not found: one is out in split scenes alone, one had only other volumes, and one's
  Release names neither Studio nor year while another Studio has a volume 5 of that title (`Young &
  Beautiful`) and ThePornDB gives no running time to tell them apart.
- About half the names of a film are `Split Scenes`: refused, as no one file is the film.
- ThePornDB's date is up to two years off the Release's year, and more for a later sale (2024 for a film
  of 2004): a volume with the Studio named is taken at any year.
