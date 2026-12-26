# Spec: what Ether v0.3.28 lets the plugin do

Labels: `ready-for-agent`
Branch: `feature/ether-0328`
Sources: [verified facts](grilling-notes.md) (read in Ether's source at v0.3.28, `9e06f652a`, and
on live, 2026-12-01). No grilling: the Owner asked for this spec straight from the check of the
fixes.
Tickets: `.scratch/ether-0328/issues/`.

## Problem Statement

Live has run Ether v0.3.28 since 2026-12-01. That release answers four asks the plugin made
(ether#948, #974, #975, #976) and one more (#926), but the plugin still works as it did before
them:

- An Owner who opens the Rules editor on Scenes or Performers still sees twenty conditions that
  are dead or internal, each with a "Not used" or "Internal" label as the only warning.
- A Viewer who sorts Scenes by Performer count or Tag count waits longer the further they page:
  the list is read one count at a time, and the counts of 1 and 2 (about 870,000 Scenes) do not
  answer within a request's 30 s. Fewest first is not offered at all. A Performer age sort is
  read the same way, one age at a time.
- An Owner looking at Background jobs sees route paths (`/ether/job/prepare`) instead of names,
  and cannot tell which Scene a Play's job was for.
- A Usenet Release of the wrong length (a trailer, another Scene) is only found when a Viewer
  presses Play: the check of a Release's running time before Play covers torrents only.

## Solution

- The dead and internal fields are kept out of new Rules and of the library's filter pickers.
  Existing Rules, stored values and the plugin's own lookups keep working.
- Performer count and Tag count sort by Ether's own index, most first and fewest first, every page
  as quick as the first. A Performer age sort does the same when the Featured Performers are one
  gender.
- Every job the plugin starts has a name in Background jobs, and a Play's job names its Scene.
- A Usenet Release has its running time read with its availability check, and one of the wrong
  length is put aside before anyone presses Play, as a torrent is.
- All of it goes to live in one install with no rewrite night.

## User Stories

Rules and filters

1. As an Owner, I want the fields nothing writes kept out of the Rules editor, so that I cannot
   build a Rule on a field that is always empty.
2. As an Owner, I want the plugin's internal fields (StashDB ids, Performer ids, Length in
   seconds, In the library) kept out of the Rules editor, so that I leave the plumbing alone.
3. As an Owner, I want the same fields kept out of the library's filter pickers, so that the
   console's filters list only what is worth filtering on.
4. As an Owner, I want every condition I still see to be one I can use, so that I do not need to
   read labels for warnings.
5. As an Owner, I want a Rule I already wrote on a hidden field to keep working, so that hiding a
   field never changes what my Viewers see.
6. As an Owner, I want the six Performer conditions that were listed twice to appear once, so that
   I pick the one the plugin writes without thinking about it.
7. As an Owner, I want "Length (minutes)", the per-gender ages, the counts and every other useful
   condition left where they are, so that nothing I rely on disappears.
8. As an Owner, I want hiding these fields to cost no rewrite of the Catalogue, so that live is not
   down for a night for it.

Sorting

9. As a Viewer, I want to sort Scenes by Performer count, most first, and page as far as I like,
   so that the list does not stall at the Scenes with one or two Performers.
10. As a Viewer, I want to sort Scenes by Performer count fewest first, so that solo Scenes come
    first when I want them.
11. As a Viewer, I want to sort Scenes by Tag count both ways, so that the best and least described
    Scenes can each come first.
12. As a Viewer, I want a count sort to answer as fast on page 400 as on page 1, so that paging
    deep is not punished.
13. As a Viewer, I want Scenes with the same count in a stable order, so that paging never shows a
    Scene twice or skips one.
14. As a Viewer, I want a Local Scene, which has no counts, at the end of a count sort either way,
    so that it does not interrupt the sorted Scenes.
15. As a Viewer, I want a Scene with no Tags placed with a count of 0, so that it sorts where 0
    belongs and not with the Local Scenes.
16. As a Viewer, I want a count sort to keep every filter I set (a Tag, a Studio, a Performer, the
    app's own filters), so that sorting never widens the list.
17. As a Viewer, I want a count sort beside an age in my search or filter to be sorted by count
    when Ether answers that quickly, and newest first when it does not, so that the list always
    answers.
18. As a Viewer, I want the Performer age sort to be quick on every page, so that youngest first
    and oldest first are usable on the whole Catalogue.
19. As a Viewer, I want the Performer age sort to mean what it means in Stash (the youngest
    Featured Performer's Age in the Scene ascending, the oldest descending, unknown ages last), so
    that the sort is the one StashFlow names.
20. As a Viewer whose Owner features several genders, I want the Performer age sort to keep
    working as it does today, so that the faster path never changes what the sort means.
21. As a Viewer, I want the count shown above a sorted list to stay right, so that the app's pages
    add up.

Background jobs

22. As an Owner, I want each of the plugin's jobs named in Background jobs (the Catalogue sync, the
    Performers update, the scan of my folders, the recheck, the new-release feed, the learned
    words, the Scenes prepared ahead, the Packs of Favourites), so that I know what ran.
23. As an Owner, I want a Play's job to name its Scene, so that I can find the Play that failed.
24. As an Owner, I want the names in the plugin's own words ("prepared ahead", never "prewarm"),
    so that the drawer and the console say the same thing.
25. As an Owner, I want the last Catalogue sync and scan to stay in Background jobs on an evening
    of many Plays, so that I can still read their results.
26. As an Owner, I want each job's last line to stay what it is today, so that only the name is
    new.

Usenet Releases

27. As a Viewer, I want a Usenet Release whose running time is far from the Scene's put aside
    before I press Play, so that Play does not open a trailer or the wrong Scene.
28. As a Viewer, I want a Usenet Release of the right length to keep its probed facts (height,
    container, size), so that the stream menu and the away-from-home cap know its quality as they
    do for a torrent.
29. As a Viewer, I want a Usenet Release with articles present but no running time Ether could
    read to stay offered, so that a probe that fails never removes a good Release.
30. As a Viewer, I want a Scene left with nothing of the right length to stop being Available, as
    it does for torrents, so that the Available filter stays honest.
31. As an Owner, I want reading the running time to use the same daily allowance as the
    availability check, so that it adds no new limit to watch.
32. As an Owner, I want a Release once found the wrong length never offered again, so that later
    searches do not bring it back.

Installing

33. As an Owner, I want all of this in one install, so that I schedule it once.
34. As an Owner, I want the install to start no rewrite of the Scenes, so that live stays usable
    the same evening.
35. As an Owner, I want each change checked on live after the install, so that I know it does what
    the tests say.
36. As an Owner, I want the plan's upstream table to say what v0.3.28 fixed and what the plugin
    took from it, so that the open asks are the only ones listed as open.

## Implementation Decisions

Kind declarations

- The manifest's Scene and Performer kinds mark 20 fields `rules: false`: on Scenes `sites`,
  `ageKnown`, `categories`, `aliasText`, `tagAliases`, `available`, `hinted`, `debut`, `agesAll`
  (not used) and `duration`, `stashId`, `performerIds` (internal); on Performers `stashId`,
  `country`, `ethnicity`, `hair`, `eyes`, `breasts` (not used) and `pStashId`, `inLibrary`
  (internal). `ageKnown` stays written and read by the plugin: hiding it changes nothing it does.
- **No field's `label`, `fact`, `values`, `enum`, type or index changes in this install.** Ether
  rewrites every item when any of those change (it compares the fields with only `rules` blanked).
  The "Not used:" and "Internal:" label wording stays; rewording it waits for a rewrite night the
  Owner schedules for another reason.
- The Scene kind's `browse.sorts` gains `field:performerCount` and `field:tagCount`, and
  `field:youngest<Gender>` and `field:oldest<Gender>` for each of the six genders. Sorts are not
  part of what Ether compares, so they need no rewrite either. The Performer kind's sorts stay:
  its orderings already use item columns.
- No field is added or removed. An update still cannot remove one (#976 was answered with the
  flag), so the "Not used" fields stay declared until the release step's uninstall.

Count sorts

- `performer_count` and `tag_count` are asked of Ether as one browse sorted
  `field:<count>:desc` or `:asc`, in place of the count buckets. Both directions are answered;
  fewest first is no longer newest first.
- Ether's order is the one the Viewer sees: equal counts by item ref, a stored 0 sorted as 0,
  items without the field (Local Scenes) last either way, `nextCursor` passed back for the next
  page with the same sort and filters, totals `cheap` or `none`.
- Beside an age asked of the Performers' numbers (exclusions), a count sort is used only if the
  live timing (Testing Decisions) answers within a request's budget; otherwise that list stays
  newest first, as now. The decision and its numbers are written where the plan is made.
- The count buckets go once nothing uses them: in the Scene list and in the title search's sorted
  path alike. The bucket pager stays only while the age sort's fallback needs it.
- As built (ticket 02): a count sort is the plan's query sort, so a search read into names goes
  the title search's usual way, the Scenes the words are the title of first, then the rest sorted
  by the count (the bucket path skipped the titles). The open timing beside an age is noted in
  `docs/plan.md` §"Sorts".

Performer age sort

- When the Featured Performers are one gender, `performer_age` is asked as one browse sorted
  `field:youngest<Gender>:asc` (youngest first) or `field:oldest<Gender>:desc` (oldest first).
  A Scene with no known age of that gender has no value and comes last either way, as in Stash.
- With two or more Featured genders the sort keeps today's age buckets: no single field holds the
  youngest across genders, and adding one would be a new field and a rewrite. This is decided by
  the number of Featured genders, never by which gender.
- Beside an age asked of the Performers' numbers the sort stays newest first unless timed fast,
  as for the counts.

Job labels

- Every `{job}` reply the plugin gives (from a schedule, an action, a resolve that is pending) has
  a `label`. The fixed names are plugin strings referenced as `$t:<key>`, in sentence case, in
  the console spec's words: Catalogue sync, Performers update, Folder scan, Recheck, New releases,
  Learned words, Prepared ahead, Packs of Favourites.
- A Play's prepare job is labelled in plain text with its Scene: "Finding Releases: <title>",
  the title as job lines name it (one line, cut to the job-line length, "A Scene" when it has
  none), within Ether's 1,024-byte limit.
- One place builds a job reply with its label, so a new job cannot be added without one. The
  job's progress and final lines are unchanged.
- As built (review fixes): the guarantee is a test (every `/ether/job/` route in the source has a
  name); at run time a job with no name is started with no label (Ether shows the route) rather
  than failing the reply.

Usenet running time

- The prepare job's availability checks ask `usenet_check` with `probe: true`. A passing check
  that carries a running time is held to the Scene's length with the same tolerance as a torrent's
  check before Play. Outside it, the Release is put aside (`excluded`) as a wrong-length torrent
  is, and the Scene is marked not Available when nothing that plays now is left.
- A passing check with a running time inside the tolerance keeps the probed facts on the Release
  (height, container, size; height also sets its resolution when it has none), as a torrent's
  probe does.
- A check with no running time (no probe result, a probe Ether could not make) leaves the verdict
  as the availability check gave it.
- The probe shares Ether's background verification budget. Before building, the implementer reads
  in Ether's source whether a probe counts against `usenet_check`'s 20 a minute or only against
  the daily allowance, and keeps the plugin's own check count (`CheckLedger`) right for what is
  found.
- ~~The feed's checks (`askEther`) are left as they are: they check NZBs before any Scene is
  matched, so there is no Scene length to hold them to.~~ As built (second review): the premise
  was wrong. The feed Matches the Scene first (`sceneToItem` carries its length), then checks the
  NZB and stores it checked, so Play never checked it again. The feed now checks with the prepare
  job's own function (`checkForScene`, `usenet.ts`): `probe: true`, the same tolerance, the same
  archive-set rule. The wrong length is put aside (`excluded`, the Scene's record) and not stored;
  the right length keeps its facts. The background budget facts hold (grilling notes): one count
  against the daily candidate allowance, the probe's reads against the daily byte allowance, the
  call within `sources.resolve`'s 35 s. Story 27 holds for the feed's Releases too.
- As built (ticket 05): a probe counts once with its check (one call), so `CheckLedger` is
  unchanged. The probe reads the file Play would open (the Release's `fileIndex` is sent with a
  probed check). The job's last line names Releases of the wrong length apart from incomplete
  ones (`N Usenet releases of the wrong length left out.`).
- As built (review fixes): a Release inside an archive set is checked without a probe and gets no
  length verdict. Play names its file by `fileIndex` (the set's first volume) and `fileHint`, but
  `usenet_check` takes nothing that names a member (`usenetProbeSource` keeps only `FileIndex`,
  9e06f652a), so its probe would read the volume. Only the probed file gets the probe's facts; a
  wrong running time puts the NZB aside, as `excluded` holds Releases, not files.
- As built (second review): an NZB with several files is probed on its first-ranked file outside
  an archive set (only when every file is inside one is it checked without a probe). A prepare
  run stored mid-check by an earlier build (no `putAside`) starts over.
- As built (ticket 07, superseding "a wrong running time puts the NZB aside" above): a key in
  `excluded` can name one file of a Pack (`fileKeyOf`: the Pack's `keptKey`, `|`, a hash of the
  file's path). A Pack's file of the wrong length puts aside that file for the Scene, and the
  Pack's next file the in-pack rule Matches (`RuleChoice.ranked`: the ties first, then by rank;
  from the Pack's remembered list) takes its place and is checked: in the prepare job a round
  later, within `CheckLedger`, one more `usenet_check` each; in the feed at once
  (`afterWrongLength`, `packs.ts`); for a torrent, `checkLength` probes it in the same call;
  the feed and `checkLength` try `MAX_PACK_FILES_TRIED` (3) files of a Pack a check at most. Only when no Matching file is left is the whole Pack put
  aside for the Scene. A Release with no file chosen (one file, or Ether's default file) and
  Ether's own failures put aside the whole Release as before. A search, a read of a pack
  (`knownPacks`, the pack search, the language model's question) and Play skip a file put aside
  (`isExcluded`, `filesLeft`); other Scenes' records are untouched. The job's "N Usenet releases
  of the wrong length" counts each key put aside (a file, or a Pack put aside whole). `checkLength`
  answers "wrong" with the first file's running time even when a next file then fits. No older
  key form is read (latest-only rule): earlier records hold whole-Release keys only.
- As built (fix, 2026-12-01): a Pack read before (`knownPacks`) that its check puts aside is
  counted in the job's last line too: its reasons (`PackRun.putAsideBefore`) seed the check after
  the searches, so every Release the job puts aside is counted once, with why.

Upstream table and docs

- `docs/plan.md`'s upstream table marks #926, #946, #947, #948, #974, #975, #976, #996 and #997
  fixed in v0.3.28, with what the plugin took from each. The section on dead fields says they are
  hidden by `rules: false` and still dropped only by the release step's uninstall.
- The headers of the sort modules and of the Usenet check say what Ether does now.

## Testing Decisions

- Tests assert what a Viewer or Owner sees: the Scenes a sorted list shows and in what order, the
  fields the manifest offers to Rules, a job's label, whether a Release is still offered. Never a
  private function.
- One seam, the one the suite already uses: the plugin called through MemoryHost, with
  FakeStashDB and the shared browse double (`etherBrowse`). The double learns three things from
  Ether's source: it answers `sort: "field:<key>[:asc|:desc]"` as Ether does (ties by ref, a stored
  0 as a number, valueless last either way, refusing a sort the kind does not declare);
  `usenet_check` with `probe: true` answers a running time, or none; a `{job}` reply's `label` is
  kept and shown.
- Manifest (prior art `test/manifest.test.ts`): exactly the 20 fields carry `rules: false`; no
  field's label, type, index, `fact`, `values` or `enum` differs from the installed shape, so the
  install cannot start a rewrite; every declared field sort names an indexed number field.
- Sorts (prior art `test/stash.test.ts`, the count and age sort tests): both directions of each
  count; a Local Scene and a Scene with 0 Tags; deep paging with ties; beside a Tag; beside an age;
  the age sort with one Featured gender and with several.
- Jobs (prior art `test/job-lines.test.ts`): every job route the plugin can start replies with a
  label; a Play's label names its Scene and a title-less Scene; a long title stays within the limit.
- Usenet (prior art the prepare and length-check tests): a Release of the right length keeps its
  facts; one of the wrong length is excluded and not searched again; a check with no running time
  is kept; the last Release of the wrong length makes the Scene not Available.
- On live, after the Owner's install (`live-*` scripts):
  - No rewrite: `live-jobs` and the log show no reindex after the install.
  - The Rules editor on both libraries no longer offers the 20 fields, and a Rule on one still
    applies.
  - `live-browse` times each sort on 993,000 Scenes: both counts both ways on pages 1, 100 and
    1,000; beside a Tag of about 20,000 Scenes; beside a Featured age. These numbers decide the
    "beside an age" fallback.
  - `live-jobs` shows the names; a Play's job names its Scene.
  - A Play's Usenet Releases show running-time verdicts in `live-plog`.

## Out of Scope

- Rewording the "Not used:" and "Internal:" labels (it rewrites every Scene); dropping those
  fields (the release step's uninstall).
- A new field for the youngest or oldest Featured age across several genders.
- Sorts StashFlow offers that the plugin does not answer today.
- Performer sorts (already on item columns).
- Any change to how a Release is Matched or searched for. (The feed's Usenet checks were first out
  of scope; the second review brought them in: see "Usenet running time".)
- #975: live holds no stale address approval, so nothing is left for the plugin.
- #946, #947, #996, #997: Ether-side fixes, nothing to build; they are watched for in the live
  checks of Plays.

## Further Notes

- The install is one commit the Owner names (scheduled install, one commit); it is not a rewrite
  night. The manifest test above is the guard that it stays one.
- `docs/agents/implementer.md` asks for a new list shape to be timed before building on it. A
  field sort cannot be timed on live until the sorts are declared, so the count and age sorts are
  built with the "beside an age" fallback kept, and the live timing decides whether to drop it.
- Ether's comment says label changes must not rewrite items, but a field's label is compared:
  worth a note on ether#976 or a new issue, at the Owner's word.
