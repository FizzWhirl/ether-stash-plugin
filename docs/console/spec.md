# Spec: a console an Owner can set up and understand

Labels: `ready-for-agent`
Branch: `feature/console-setup`
Sources: [grilling notes](grilling-notes.md) (decisions 1–26, verified Ether facts),
[CONTEXT.md](../../CONTEXT.md) for vocabulary (Owner, Pack, Prepared ahead are new).
Tickets: `.scratch/console/issues/`.

## Problem Statement

The add-on's console was built by and for its author. An Owner who has Ether and wants Scenes in
StashFlow meets five tabs and 34 settings, a Status page of five panels and 20 rows (storage key
prefixes, language model call counts, tie-breaker answers), and a Local library page of eight
panels, most saying "nothing". Nothing says what to do first, what is done, or whether it works.
The step that starts the first build is on a different screen from the settings that lead to it,
and the two steps the add-on says nothing about on screen (sources in Ether, connecting StashFlow)
are the two that leave a newcomer with Scenes that browse and never play. Ether's own Background
jobs list shows the add-on's job lines, which read as debug output, and the console uses three
words ("prepared", "prewarm", "prepared ahead") for one thing.

## Solution

The console is written for the Owner who has never used Stash, and says "you".

- **Status leads with a checklist** of the six steps to a playing Scene, each done or not, the
  first one not done showing what to do and its button. Once all six are done it shrinks to one
  line, and the page shows only what an Owner acts on: Needs attention (only when something does),
  Catalogue, Playing.
- **Diagnostics** is a third page holding every number moved off Status and the Local library page,
  with the two repair buttons. An Owner never needs to open it.
- **Settings are three tabs** (Connect to StashDB, What to import, Playing Scenes) and one folded
  group, "Fine tuning", at the foot. Six list switches become one control that is right when left
  empty; three Hint provider switches sit behind one.
- **The Local library page shows a panel only when it has something to say**, and one panel alone
  when no folder is picked.
- **Test** gives the checklist's verdict in a sentence or two.
- **Job lines** are one short owner sentence each; the detail goes to the log.
- **One word each**: Prepared ahead, Pack, Owner.

## User Stories

Set-up

1. As an Owner who has never used Stash, I want the Status page to list the steps to a playing
   Scene, so that I know what to do first.
2. As an Owner, I want each step marked done or not, so that I can see where I am.
3. As an Owner, I want only the first unfinished step to show its instruction, so that I am not
   reading six sets of instructions at once.
4. As an Owner, I want step 1 to say where to get a StashDB API key and where to paste it, so that
   I do not need to know what StashDB is beforehand.
5. As an Owner, I want step 1 to turn done only when a key is saved and StashDB has not rejected
   it, so that a mistyped key is not shown as success.
6. As an Owner, I want step 2 to say that choosing what to import is optional and that changing it
   later checks every Scene again, so that I decide before the long build.
7. As an Owner, I want a "Build the Catalogue" button on step 3, so that I start the build from
   the list I am following.
8. As an Owner, I want step 3 to show the build's progress and that it takes hours, so that I do
   not think it is stuck.
9. As an Owner, I want step 4 to tell me to add an indexer that covers adult releases and a debrid
   or Usenet service in Ether, so that Scenes do not browse and never play.
10. As an Owner, I want step 4 to read "not checked yet" until one of the add-on's searches has
    run, so that I am not told my sources are broken before anything has tried them.
11. As an Owner, I want step 5 to say how to make a token in Ether and what to type into StashFlow
    (Ether's address followed by `/stash/graphql`, Bearer, the token), so that I can connect
    without the README.
12. As an Owner, I want step 5 to turn done when a StashFlow request arrives, so that I know the
    address and token were right.
13. As an Owner, I want step 6 to turn done when any Scene has played, so that I know the whole
    chain works.
14. As an Owner, I want the checklist to shrink to one line once all six are done, so that it is
    not clutter for ever.
15. As an Owner who is set up, I want that line to say how many Scenes are Available and when the
    Catalogue last synced, so that one glance tells me it works.

Status and Diagnostics

16. As an Owner, I want a Needs attention panel only when something needs me, so that its presence
    means something.
17. As an Owner, I want each thing in Needs attention to say what is wrong and what to do, so that
    I can fix it.
18. As an Owner, I want reaching the daily limit of Scenes Prepared ahead shown as a plain row, so
    that an everyday event does not look like a fault.
19. As an Owner, I want a Catalogue panel with the number of Scenes, the last sync and the next
    sync, and a Sync now button, so that I can see and refresh the Catalogue.
20. As an Owner, I want a Playing panel with Scenes Available, new Scenes waiting and how many were
    Prepared ahead today, so that I can see playback is being looked after.
21. As an Owner, I want storage, language model use, learned words, tie-breaker answers and retry
    counts off the Status page, so that I am not reading numbers I cannot act on.
22. As the add-on's author helping a stranger, I want every number that left Status on a
    Diagnostics page, so that I can ask them to read it to me.
23. As the author, I want Count Releases now and Clear learned words on Diagnostics, so that the
    repair actions stay reachable.
24. As an Owner, I want no "Command search" link in the add-on's drawer, so that I am not sent to a
    palette for one rare repair.
25. As an Owner, I want Test and the Status page to agree, so that I am not given two answers.
26. As an Owner pressing Test with something wrong, I want the one problem and its fix, so that I
    know what to change.
27. As an Owner pressing Test mid set-up, I want the next step named, so that Test moves me on.
28. As an Owner pressing Test when all is well, I want "Working" with the Available count and last
    sync, so that I get a verdict, not a paragraph.
29. As an Owner, I want Test to mention a Hint provider that is down in a few words, and storage
    only when nearly full, so that the verdict stays short.

Settings

30. As an Owner, I want three settings tabs in the order I need them, so that set-up reads top to
    bottom.
31. As an Owner, I want the What to import tab to say I can leave everything as it is, so that I
    do not think twelve fields are required.
32. As an Owner, I want one "Performers screens list" control that lists the Required genders, or
    everyone, when I leave it empty, so that I do not set the same thing twice.
33. As an Owner who requires women and allows trans women, I want to list both by picking both, so
    that the automatic rule does not decide for me.
34. As an Owner, I want one "Ask Hint providers" switch that says what the three outside add-ons
    do, so that I can leave it on with confidence.
35. As an Owner who does not want one host contacted, I want a switch for each Hint provider in
    Fine tuning, so that the permission list has a matching control.
36. As an Owner with a small daily indexer limit, I want New Scenes prepared a day and Usenet packs
    read a day in plain view, so that I can lower them.
37. As an Owner, I want the remaining tuning numbers folded away under Fine tuning, so that they
    are there but out of my way.
38. As an Owner, I want "pack" explained once where I first meet it, so that the pack settings
    make sense.
39. As an Owner, I want the same word, "prepared ahead", wherever the console speaks of making a
    Scene ready before anyone plays it, so that I learn it once.
40. As an Owner, I want the two age descriptions short, so that I can read them.

Local library

41. As an Owner with no folders picked, I want the Local library page to explain the feature and
    say where in Ether to pick folders, so that I see one panel, not eight empty ones.
42. As an Owner with folders, I want a Scans panel of four rows and Scan now, so that I see the
    state of my folders at a glance.
43. As an Owner, I want Held back scans and Missing files first when they hold something and
    absent when they do not, so that what needs me is on top.
44. As an Owner, I want Set aside, Ignored files and Folds only when they hold something, so that
    a healthy library is three panels.
45. As an Owner, I want one form to remove or restore a file, always reachable, so that I can
    Ignore my first file and do not see two identical forms.
46. As an Owner, I want the sentence that explained "Your own files" in settings on this page, so
    that it is where the feature is.

Jobs and words

47. As an Owner reading Ether's Background jobs, I want each of the add-on's jobs to end on one
    short sentence, so that the list is readable.
48. As an Owner, I want a Play's line to name the Scene and what was found, so that ten lines are
    not identical.
49. As an Owner, I want a job with nothing to report to say "Nothing new.", so that I am not
    reading rows of zeros.
50. As the author, I want the detail that left the job lines written to the add-on's log, so that
    I can still diagnose a Play.
51. As a reader of the README, I want its Setup section to match the six steps and the new
    settings, so that the README and the console agree.

## Implementation Decisions

Set-up progress

- A small **set-up progress** module owns the six steps: their order, when each counts as done,
  the instruction each shows, and the verdict sentence. The Status page, the Test route and the
  health route all read it; none works a step out for itself.
- Each step's "done" is a remembered fact written where the thing happens, in one small stored
  record: a key that StashDB accepted, the first build started, the first build finished, an
  indexer search answered, a StashFlow request served, a Scene played. Each is written once and
  never cleared, except "key accepted", which follows the last answer StashDB gave.
- Recording must not add a stored read or a stored write to every StashFlow request. A step
  already recorded costs nothing further.
- Step 4 has three states: "not checked yet" before any search has run; "no indexer answered the
  last search", with the same instruction, once one has run unanswered; done. That a search ran
  is recorded as the steps are, at the same cost. ("No indexer has answered lately", a Needs
  attention reason after set-up, is not built: nothing records when an indexer last answered.)
- Set-up is finished when all six are done, and that is recorded: once finished it stays
  finished. From then on a key that is removed or rejected is a Needs attention row with its fix,
  the summary line and the Catalogue and Playing panels stay, and the checklist does not come
  back. Before then the key is step 1's business. Step 2 is done when step 3 has started.
- **Any app does steps 5 and 6 (#163):** Kodi's sign-in and Plays, and Vela's Plays, count as
  StashFlow's do. A failure is said in plain words with what happens next, the error in full on
  Diagnostics; health leaves out its age. Step 4 is done when Ether lists an indexer, as the
  wizard's own test says, and by an answered search only where Ether gives no listing. Needs attention rows link to where each is put right.

Pages

- **Status** before set-up is finished: the page header, the checklist, Needs attention under it
  for the reasons the checklist does not cover (a failed sync, storage nearly full, a scan held
  back), and the Catalogue panel once a build has started. After: a one-line summary, Needs
  attention when non-empty, Catalogue, Playing. The sync button's label is "Build the Catalogue"
  until the first build has finished and "Sync now" after.
- **The summary line** is "Working: 4,321 of 12,345 Scenes Available, synced 12 minutes ago." It never says
  "Working" while Needs attention holds something: it then gives the same facts without the
  verdict ("4,321 of 12,345 Scenes Available, synced 12 minutes ago. See Needs attention."), so Status and
  Test cannot give two answers.
- **Needs attention** and the health route take their reasons from one function, so they cannot
  disagree. It holds only what the Owner can fix: no key or a rejected key (on the page, only once
  set-up is finished; health says them always), last sync failed, storage nearly full, a scan
  held back. Health does not report that recounting the Scene counts gave up: the Owner cannot fix
  it, and Diagnostics shows it on its Scene counts row.
- **Diagnostics** is a new page (`diagnostics`) contributed in the manifest. It holds, unchanged,
  every row and table that left Status, the four scan counting rows that left the Local library
  page, and the buttons Count Releases now and Clear learned words. It keeps a tested bound on its
  stored reads, as Status does today; Status's own bound stays at or under its present 12.
- **Local library** builds its panels from state: none-picked shows one explanatory panel, with a
  held-back scan or Missing files left from before still shown above it, so the loss keeps its
  Confirm button; else
  Held back and Missing (when non-empty), Scans (four rows), Local Scenes, Edit details, Remove or
  restore a file (one form: the file or Scene id, a choice of Remove or Restore), then Set aside,
  Ignored files and Folds (each when non-empty).
- The `words-clear` command leaves `contributes.commands`; its action stays for the button.
- Every user-visible literal in a page stays a `$t:` key or a data binding (install rejects
  literals); strings that are no longer shown are deleted.

Settings

- Groups, in order: Connect to StashDB; What to import; Playing Scenes; Fine tuning
  (`advanced: true`).
- What to import: the six gender selects, Released from, Leave out these Tags, Leave out these
  Studios, Shortest length, Youngest age, Oldest age. Its description leads with the default and
  the warning.
- Playing Scenes: Ask Hint providers (`hintProviders`, default on), Leave out these indexers, Away
  from home play first, New Scenes prepared a day, Read favourites' packs ahead, Usenet packs read
  a day.
- Fine tuning: Performers screens list (`listGenders`, multi-select of the six genders, default
  empty, placeholder "Automatic: the Required genders, or everyone"), the three Hint provider
  switches, Packs per favourite, Look again every, Scan every, Largest loss without asking, Keep
  Missing files.
- The list rule: `listGenders` when not empty; else the genders set to Required; else everyone.
- `hintProviders` off means no provider is asked, whatever the three switches say.
- The six `list…` settings are removed with no carry-over (plan D15).

Words and job lines

- Owner-facing text says "prepared ahead", never "prewarm"; "pack", never "site rip" or
  "MegaPack"; "you", never "the owner".
- Each job's final progress line is one sentence within Ether's 1,024-byte limit:

  | Job | Line |
  |---|---|
  | prepare, found | "*Title*: 5 Releases found." |
  | prepare, nothing | "*Title*: nothing to play yet. A Play an hour or more from now searches again." |
  | catalogue | as now |
  | prewarm | "Prepared 152 new Scenes ahead; 112 waiting." plus "Today's limit of 40 is reached." when it is |
  | recheck, feed, performers, local-scan, words, pack-favourites | one sentence of the non-zero counts, or "Nothing new." |

- The detail (searches, waves, pack counts, retries) is written to the add-on's log, one line per
  job run.
- A Play whose indexer search failed says so in a third sentence: "*Title*: the indexers could not
  be searched. It will be looked for again."
- A job that cannot run (no key, no folder, no language model, turned off, stopped by an error)
  keeps its own sentence and writes no log line.
- A Scene's title in a line is clipped so the line stays one short sentence; the Viewer is never
  named.

Test

- Test keeps its live checks (the key, the left-out Tag and Studio names, the Hint providers) and
  answers with the set-up module's verdict: the one problem and its fix; else the next step; else
  "Working: N Scenes Available, synced …". Appended only when true: "k of n Hint providers did not
  answer", n being the providers switched on; storage when nearly full, whatever else the verdict
  is; names StashDB does not know (which also makes it not ok). A key missing or rejected is the
  whole message.

Documents

- README: Setup rewritten to the six steps and the new settings; "What it does" uses the glossary
  words.
- `docs/plan.md` gains the release step: drop the "(old)" fields at the first release, by
  uninstall and rebuild, live's data not carried over.
- Three upstream asks, their text in `docs/research/`: #974 (the job list), #975 (unused
  address grants), #976 (removing a field), filed 2026-11-30.

## Testing Decisions

- Tests assert only what the Owner sees: the page's data and layout as Ether would draw them, the
  Test message, a job's final line, the settings schema as declared. Nothing asserts a private
  function or a stored key's shape.
- All through the plugin seam, the one seam the suite already uses (`MemoryHost`, `FakeStashDB`,
  the folders fake): drive the route a real Ether would call, read the reply.
- Prior art: `test/status.test.ts` (rows, buttons, the read bound), `test/local-library.test.ts`
  and `test/local-*.test.ts` (the page per state), `test/manifest.test.ts` (schema and
  contributions), `test/plugin.test.ts` (Test and health), `test/prewarm.test.ts`,
  `test/playback.test.ts`, `test/feed.test.ts`, `test/recheck.test.ts` (job lines),
  `test/hint-providers.test.ts`, `test/import-scope.test.ts` (settings rules).
- New behaviour gets a test per state: each checklist step not done and done; set-up finished;
  each Needs attention reason alone; Local library with none picked, healthy, and each optional
  panel present; the list rule's three branches; the Hint providers switch off with a provider on.
- The Status and Diagnostics read bounds are tests.
- A test keeps every page free of literal user-visible text (`ether plugin check` does not lint
  inside a view spec).
- After the branch lands, the pages, the Test message, the settings schema and the job lines are
  read back from the live test Ether through the owner API, since only a real install shows what
  Ether accepts.

## Out of Scope

- Dropping the "(old)" fields now; it is a release step.
- Carrying live's personal data across that uninstall.
- Labelling or hiding jobs in Ether's Background jobs list; that is Ether's.
- Showing the exact address to type into StashFlow; a console page is told no address.
- Kodi.
- Any change to what is imported, matched, searched or played.

## Further Notes

- On live the Owner's settings are women Required and only women listed; the automatic list rule
  gives the same result with `listGenders` empty.
- A new manifest page and new strings can be added on update; nothing here adds a kind item field
  or a permission.
