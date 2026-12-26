# Spec: one job for all background work, so no job's run is refused or starved

Labels: `ready-for-agent`
Branch: `feature/background-work`, each ticket landed on main and installed on live as it is built
(ticket 01 ends the overnight harm, so it should not wait for the rest).
Sources: [docs/research/job-scheduling.md](../research/job-scheduling.md) (Ether's ticks, the
refusals of 2026-12-05/06, options A–E); the schedule and job routes in `src/plugin.ts`; the waiting
marks in `src/catalogue/priority.ts`; each job's `…Schedule` and `…Step`; the Status page
(`src/status/page.ts`); [CONTEXT.md](../../CONTEXT.md) (Owner, Viewer, Favourite, Prepared ahead,
Catalogue). Decisions: [grilling-notes.md](grilling-notes.md). Tickets:
`.scratch/background-work/issues/`.

> The forum's tasks named here belonged to a Release source removed on 2026-12-09; the rest stands.

## Problem Statement

The plugin has nine schedules, each starting its own background job. Ether runs at most two of a
plugin's background jobs at once, calls every due schedule at the same moment, gives the places
to the first two answers and drops the rest until that schedule's next call, 15 or 30 minutes on.
Nothing is queued and nothing tells the Owner.

The waiting marks meant to put the catalogue sync and the forum first made it worse. A mark goes up
when the job is asked for, not when it is refused; it stops the running jobs and silences every
other schedule until the waiting job's next tick. On the night of 2026-12-05/06 that left both
places empty for 15 minutes at a time: New releases did not run for 6 hours, the folder scan for
over 7, the Performers update for almost 5, and Scenes waiting to be Prepared ahead were refused
seven times. Before the forum's mark, the same race starved the forum harvest instead.

The Owner sees none of it. A refusal reaches only Ether's log, a silenced schedule leaves no trace,
and the Status page shows no job's last run except the catalogue sync's.

## Solution

- All background work becomes **tasks** run by **one job**, "Background work". Each of its calls
  picks the task to step next by a fixed order, so the plugin decides, not the race between
  schedule calls.
- **One schedule** starts it (every 15 minutes) whenever some task wants to run. Everything that
  starts a job today starts this one instead: the catalogue button (Build the Catalogue, then Sync
  now), Scan now, the Local library's buttons that rescan, and Ether's folders-changed event.
  Ether hands back the running job when it already runs, so a start is never a second copy.
  *As built (ticket 06):* the schedule alone starts it. The buttons start the Run now job (see
  "Run now"), since Ether v0.3.30 runs a job a button starts, or promotes, through playback.
- The plugin holds **one** of Ether's two places, so Ether never refuses it, and the other place is
  free for anything else.
- The waits that now hold a place idle (60 s between Favourites searches, 15 s between Scenes
  Prepared ahead, the language model's rate waits) become time other tasks use.
- **Order:** the catalogue sync and Scenes a Viewer opened come first; then regular upkeep (New
  releases, recheck, Performers update, folder scan, the forum harvest); then the long queues
  (Favourites searches, Favourites' Packs, Prepared ahead, Learned words, the Catalogue's first
  build or a rewrite). Within a level the most overdue goes first. A task gives way after a slice
  of about 2 minutes when another is ready, and a queue left waiting too long moves up a level, so
  nothing starves.
  *As built (issue #76):* the Catalogue's **first build** is level 1, ahead of everything: as a long
  queue it got one slice every two hours beside New releases and the Performers import, which on a
  new install never run out of work (about 10 minutes in 12 hours), and nothing else has a Catalogue
  to work on until it is built. A rewrite of a built Catalogue stays a long queue.
- **The Status page** shows each task's last run with a **Run now** button, and lists a task
  wanted for more than twice its period under Needs attention. Run now puts the task first, due
  or not.
- The waiting marks, the stand-down checks and eight of the nine schedules go away. A Play's
  preparation job is not touched: it has its own pool in Ether and never took a place.

## User Stories

1. As an Owner, I want New releases read every 30 minutes whatever else is running, so that a new
   Scene's Releases are found the same day.
2. As an Owner, I want the folder scan to run when it is due, so that a file I add plays soon.
3. As an Owner, I want the hourly catalogue sync never held back for hours by a long queue, so that
   new Scenes and Performers appear.
4. As an Owner, I want the forum harvest to run hourly even while a long list of Favourites
   searches waits, so that new posts are seen.
5. As an Owner, I want a long queue (43 Favourites searches, a Favourite's Packs, Scenes to be
   Prepared ahead) to keep moving while upkeep runs, so that it finishes in hours, not never.
6. As a Viewer, I want a Scene I opened to have its Releases looked for next, before any queue,
   so that it plays when I come back to it.
7. As an Owner, I want the buttons that start work (the catalogue button, Scan now, the Local
   library's rescans) to start it at once, or say it is already running, so that I am never left wondering.
   *(As built, ticket 06: in the Run now job, through playback; a first build or a rewrite starts
   in Background work, at its next reading of the wants or its schedule's next call.)*
8. As an Owner, I want the Status page to say when each kind of background work last ran, so that
   I can see the plugin is keeping up.
9. As an Owner, I want a Run now button beside each task, so that I can run New releases, the
   harvest or a recheck when I want it, without waiting for its period or touching Ether.
   *(As built, ticket 06: it runs in the Run now job, which does not wait while a Viewer watches.)*
10. As an Owner, I want Run now to say what happened (it runs next, it is running, or it has
    nothing to do), so that a press is never silent.
11. As an Owner, I want Needs attention to name any background work more than twice overdue, so that
   a starved job is seen the same day, not found in a log a week later.
12. As an Owner, I want Ether's Background jobs drawer to say which task the job is on and which
    comes next, so that the one job's line is still readable.
13. As an Owner, I want each task's closing line in the plugin's log unchanged ("New releases: …",
    "Recheck: …"), so that the logs I read still mean what they did.
14. As an Owner, I want work stopped by an Ether restart or an install to carry on where it was at
    the next start, so that nothing is lost or done twice.
15. As an Owner, I want one place left free for Ether's other plugins' and my own jobs, so that the
    plugin never takes both.
16. As an Owner, I want a Play's preparation unchanged, so that pressing Play is as quick as now.
17. As an Owner, I want background work to keep yielding to a Viewer's playback as it does now, so
    that watching is never slowed.
    *(As built, ticket 06: Background work always yields; what the Owner pressed does not, in the
    Run now job, and a long queue there for one slice only.)*

## Implementation Decisions

- **A task** wraps what one job does today:
  - `name` (for logs and Status), its **level** (1, 2 or 3; a task may say a level per call, so
    Prepared ahead is level 1 while a Viewer-opened Scene waits and level 3 otherwise, and the
    catalogue is level 1 for a sync and 3 for a first build or a rewrite);
  - its **period** (how often it is meant to run: catalogue sync 60 min, New releases 30, recheck
    15, Performers update 50, folder scan the Owner's interval, forum harvest 60, each queue 15);
  - `wanted(host, now)`: today's `…Schedule` body, which already says whether there is work;
  - `step(host, now, carried)`: today's `…Step`, answering progress, done, and how long until it
    can usefully be called again (its `continueInMs`).
  Each task's state stays in the KV keys it uses now. A task's per-run tally (today's job
  `continuation`) is carried in the job's continuation under the task's name, and its closing line
  is logged once when its own step answers done.
  *As built (ticket 01, `src/work/task.ts`):* a task has an `id` (stable: the job's state and Run
  now name it) beside its `name` (the progress line, the closing log line); `wanted` answers the
  task's level, or null when it has nothing to do; `runNow(host, now)` is the task's Run now. Each
  task is listed in `src/work/tasks.ts`.
  *As built (review fixes):* a task whose period the Owner sets has `ownerPeriodMs(host)`, read with its
  want and kept in its record (`periodMs`), which the chooser and Needs attention use (the folder
  scan: `localScanMinutes`). A task that knows when it next falls due has `nextDueAt(host, now)`,
  read with its want while it is not wanted (`dueAt` in its record): New releases, recheck, the
  Performers update, the folder scan, the forum harvest and the catalogue sync.
- **Choosing the next step is one pure function** of the tasks' wants, levels, periods, their
  `wantedSince`, `lastRanAt`, `notBefore` and the task in hand, and the time. It answers the task to
  step, or how long to wait, or "end the run". Rules, in order:
  1. Ready: wanted, and past its `notBefore`.
  2. Lowest level first. A level-3 task wanted for more than two of its periods counts as level 2.
  3. Within a level, the most overdue first: time since `wantedSince` over its period.
  4. The task in hand keeps the job until its slice (2 minutes of the run's time since it was
     picked) is spent while another ready task waits at its level or above; then it goes behind
     the others at its level.
  5. Nothing ready: wait until the earliest `notBefore` when that is within 5 minutes, in calls at
     most 30 s apart (so a Run now pressed meanwhile is seen within 30 s); otherwise end
     the run (the schedule starts it again at its next tick, or within 5 s when a tick fell due
     while it ran).
  *As built (review fixes):* rule 4: a task in hand passed over once its slice is spent starts its
  wait again (`yielded`: the job sets its `wantedSince` to now), so a promoted queue is back at
  level 3 and its overdue ratio, built up over hours, no longer beats a just-due upkeep task (two
  promoted queues whose steps never pause starved upkeep between them). A queue's "wanted for" on
  the Status page counts from then. Rule 5 also waits, in calls at most 30 s apart, when a task not
  wanted falls due (`dueAt`) within 15 minutes, the schedule's tick, and the wants are read again
  once that time passes: once the queues are empty, an upkeep task runs within a slice of its due
  time, not up to 15 minutes later at the schedule's next call. With the recheck due every 15
  minutes, a run with the StashDB key saved seldom ends.
  *As built (#116):* tasks asking ThePornDB share its one pace, a request each 3 s. A step the pace
  refused comes back when the turn comes, ahead of the task that took the last one (ready a gap
  after its request ended); it does not make or keep its task the one in hand; and within a level
  the task refused longest ago goes first; one that has waited over two minutes counts as level 1, so
  two level-1 tasks do not take every turn between them. So a level-1 task's requests alternate with those of a
  lower level: New releases and the sync run during a first import that takes hours.
- **Wants are read** on a run's first call and then at most once a minute, not on every call: some
  `…Schedule` bodies read several keys or queue work.
  *As built:* also when a task's step answers done, since what its want reads has just changed
  (else the next task waited up to a minute, or the run ended for want of a fresh reading). A task
  whose step has not answered done stays wanted until it does, so its run ends with its closing
  line: the Favourites searches' queue empties at the last search, a step before the one that
  ends the run. A task whose run ended is not stepped again for a minute, or for 15 minutes when
  its step failed (its work still in KV kept it wanted, and it was called again at once, without
  end; the schedule's next call was the retry before). Run now lifts that wait.
- **The job's state** (each task's `wantedSince`, `lastRanAt`, `notBefore`, and the task in hand with
  its slice start) is one KV record, written each call. *As built:* `work/state`, with each task's
  last-read level, its Owner-run flag and whether its run is under way. It outlives a dropped run; the
  continuation holds only the tallies.
- **The schedule** (`every: 15m`) answers the job when any task is wanted and nothing otherwise.
  Every other place that answers a job today (the catalogue button, Scan now, the Local library's
  rescans, the folders-changed event) sets what that task's `wanted` already reads (the build
  asked for, the scan's run) and answers this job; a button pressed while the job runs says the
  work comes next.
- **Run now** is one action, `run-task`, with the task's name in its `params`, drawn as an
  `ether.actionButton` in a `repeat` over the tasks on the Status page. Each task has a
  `runNow(host, now)` that makes its `wanted` true at once, through the state it already keeps (the
  feed's and recheck's last run cleared, the harvest's next pass made due, the scan's run asked
  for, the catalogue's sync owed); a queue with nothing waiting answers "nothing to do". A task run
  by the Owner goes ahead of everything at the job's next call, without waiting for the slice of
  the task in hand, until its step answers done; then it goes back to its level. If the job is
  not running, the action's answer starts it at once, outside any schedule tick; if it is
  running, the next call (at most 30 s away, rule 5) takes the Owner's task. The
  action answers Background work's job and a toast: "<task> runs next", "<task> is running", or
  "<task>: nothing to do". The catalogue button and Scan now become Run now for their tasks, kept
  where they are.
  *As built (ticket 05):* the action's `params` are `{task: <id>}`; an unknown id is an error
  toast. "is running" is said while the task's run is under way (stepped, not yet done), with the
  job answered so a dropped run is taken up. A press is written to the task's own key, `work/run-now/<id>`
  (`{at}`), not to `work/state`: the job writes its state at the end of each call, so a press
  landing during a call was lost. The job takes a press newer than the last it took (`pressedAt`)
  at the start of each call; a press of a task with no want by then is dropped, so it does not put
  the task ahead of everything whenever it is next wanted.
  *As built (review fixes):* an Owner's run of a level-3 want (a catalogue rewrite, a queue) lifts
  its pause and goes first for one slice, counted from the press, then back at level 3 in its turn
  (else a press put hours of work ahead of everything); of a level-1 or 2 want, first until its
  step answers done, as before.
- *As built (ticket 06), Run now's own job* (`src/work/run-now.ts`, `/ether/job/run-now`,
  labelled "Run now"; grilling notes item 4). Ether v0.3.30 (`490cf348b`) runs a job an action
  starts as interactive: its calls never wait for playback, are foreground (a `usenet_check` spends
  the Play limit), and an action answering a running job promotes that run. So no action answers
  Background work's job: the Status page's Run now, the catalogue button, Scan now, restore and the
  held loss's confirm answer the Run now job with the toasts above (Clear learned words starts no
  job). This departs from the `ether-0330` spec's Run now section (branch `ether-0330`), which this
  supersedes; its VR part stands.
  - The Run now job steps only the pressed tasks, in press order, each until its step answers done,
    and ends when none is left. It reads each press (`work/run-now/<id>`) at every call, so a press
    while it runs joins its queue: "<task> runs next", or "<task> is running" once in hand. A task
    with no want when it reaches the head is dropped. A level-3 want gets one slice from when it is
    taken in hand, then is left to Background work at its level (else a press ran hours of a
    rewrite through playback). Its own pause between steps is kept; Background work's pause after
    a run is not (the Owner pressed).
  - While it runs it holds Ether's second job place, so story 15's free place is taken while the
    Owner's press runs.
  - **One claim** (`src/work/claim.ts`). Each job writes only its own keys: Background work
    `work/state` and `work/stepping` (its mark while a step is under way), the Run now job
    `work/run-now-state` (its queue, and per task its last step, its last run's end and whether
    its run goes on), so neither loses the other's writes. Background work skips every task in
    the queue while the Run now job is alive; before a step it writes its mark, then reads the
    queue again, and leaves the task if it was taken meanwhile. The Run now job writes its queue,
    then reads the mark, and waits (5 s calls) while Background work is mid-step on its task. A mark
    older than 10 minutes is a dropped step; the Run now job's claim lasts through its own step for
    as long (from review: it lasted two minutes, and a slower step was stepped by both jobs).
  - **What the Run now job did** reaches Background work at its next call (`absorbRunNow`), the
    later step telling: a run under way there carries on in Background work once released; a run
    ended there ends Background work's run of it too (its tally dropped, its pause after the run
    kept), so each closing line is written once, by the step that ends the run. The Status page
    and Needs attention read the two records merged (`readWorkFacts`), and so does the Run now job
    when it asks whether a pressed task with no want is under way (from review). A run's tally is
    each job's own: a run that passes between them counts in its closing line only what was done
    since it last passed.
  - **Run now on a task under way in Background work** presses it without the task's own
    `runNow` (which would owe a second run, the catalogue's sync asked for): "<task> is running",
    and the Run now job carries the run on, between two of Background work's steps. Scan now while
    a scan runs does the same.
  - **An Ether restart or an install drops the Run now job.** Its claim is alive until two minutes
    after its next call was due (`RUN_NOW_GRACE_MS`), or twelve when it was dropped mid-step; then it is released, and Background work
    takes the presses it left as the Owner's runs ("Run now" above), yielding. A press is also the
    Run now job's alone for those two minutes, so Background work takes a press only when that job
    never started. A new run of the Run now job takes up what the dropped one left, less what
    Background work took meanwhile.
  - The catalogue button for a first build or a rewrite answers no job ("Catalogue sync starts
    within a few minutes"): Background work takes it when it next reads the wants (its run, with
    the key saved, seldom ends), else at its schedule's next call.
  - A press landing as the Run now job's run ends is read again before the end; one landing after
    its last read waits for Background work, two minutes on.
- **The progress line** reads "<task>: <its own progress> · next: <task>", within Ether's 1,024
  bytes. The job's label in Background jobs is "Background work".
  *As built:* "next" is the first other wanted task in the order they would be stepped, left out
  when none is; while the job waits it reads "Waiting <n> s · next: <task>".
- *As built (ticket 01), the forum's two tasks:* the harvest (level 2, 60 min) and the Favourites
  searches (level 3, 15 min). The searches' want no longer holds the 60 s pace (the step answers it
  as a wait), nor the harvest's turn: while the harvest has work, a search not yet begun this run
  waits 30 s, and a run under way ends with its line as before. Run now on the harvest makes its
  next pass due and lifts a stop for the day after a forum error; on the searches it lifts a pause
  after a forum error, and answers "nothing to do" when no Favourite waits. Once a run has ended,
  the hourly pass starts at the schedule's first call after it falls due (rule 5), up to 15
  minutes later, as before. (From review: the run now waits for the pass's due time instead, and
  starts it within a slice of it; rule 5.)
- *As built (ticket 02), upkeep's four tasks:* New releases (`feed`, 30 min), recheck (15),
  Performers update (`performers`, 50; gone since, with the Performers library, 627df45) and folder scan (`local-scan`), each level 2, in
  `playback/work-tasks.ts`, `catalogue/performers-task.ts` and `local/work-task.ts`. Each
  `…Schedule` became a `…Wanted` answering yes or no; the Performers' "still going" check went (one
  job never starts a second copy). The folder scan's period is the Owner's interval (from review:
  it was the default hour, so a 15-minute interval read as overdue only after two hours). Run now:
  New releases' last read and recheck's and the Performers' last run forgotten; the scan asked for
  (`asked` in its state, cleared when a run starts). Scan now is Run now for the scan
  (`local/scan-now.ts`): "Folder scan runs next" with the job, or "Folder scan is running" while
  its run is under way; restore's and the held loss's buttons ask for the scan as Run now does
  (`runScanNow`: `askForScan`, the one writer of `asked`, then the press), so a hold after a run
  ended is lifted (from review: they left the scan waiting up to a minute, or 15 after a failed
  scan), and answer the job with "Folder scan runs next". A restore whose files need a scan when no
  folder is picked says they are read again once one is, and does not count them as restored.
  Ether reads only `ack` from an event's answer, so the folders-changed event starts nothing: the
  picks it records (and the schedule's own reading of them) make the scan wanted at the next call.
- *As built (ticket 03), the queues' three tasks:* Prepared ahead (`prepared-ahead`), Favourites'
  Packs (`pack-favourites`), both in `playback/queue-tasks.ts`, and Learned words (`words`,
  `words/work-task.ts`), each period 15 min. `prewarmSchedule`, `packFavouritesSchedule` and
  `wordsSchedule` became `preparedAheadWanted` ("opened", level 1; "waiting", level 3), `packFavouritesWanted`
  and `wordsWanted`. A Scene a Viewer opened goes ahead of the Scene Prepared ahead has in hand,
  which is set aside (`aside` in its state, its run kept, not counted again against the day, and
  its time aside not counted towards giving up on it) and taken up again once the opened one is done; else a level-1 Prepared ahead would hold the job for
  up to 15 minutes on a Scene nobody opened. Run now on Prepared ahead and the Packs answers
  "nothing to do" when nothing waits (neither lifts the day's limit nor today's NZB listings); on
  Learned words it lifts the 6-hour rest after the model refused. Learned words' run still ends at
  8 questions, and the next starts a minute later (the job's pause), not at the next schedule; a
  refusal or a second rate limit ends it as failed, so it rests 15 minutes, as the schedule did.
  The night test shows each upkeep task within one slice of its period while the queues run; once
  they are done the run waits for the next upkeep task's due time (from review: the run ended, and
  the schedule's next call, up to 15 minutes on, started the next).
- **Moving in, one batch at a time** (expand–contract): the job and the chooser come with the
  forum's two tasks first, since the forum's mark is the cause of the harm; then upkeep; then the
  queues; then the catalogue, which removes the marks. Until the catalogue moves in, the job ends
  its run at its next call while the catalogue's mark stands, as the forum's jobs do today, and
  each remaining schedule keeps its old route. Each batch removes its jobs' schedules and routes
  from the manifest and `plugin.ts`.
- **What goes away at the end:** `catalogue/priority.ts` (the marks, `waitedFor`, `STOPPED_FOR`),
  `standDown`, `otherSchedule`, the forum's special schedule branch, the per-job labels except
  the Play's, and eight of nine manifest schedules.
  *As built (ticket 04):* gone as listed: `catalogue/priority.ts`, `otherSchedule`, the
  catalogue's schedule (`/ether/schedule/sync`) and job (`/ether/job/catalogue`) routes, the string
  `jobCatalogue`, and the Status page's `status/sync-schedule` note. The manifest has the one
  schedule. A catalogue job running when the build is installed ends at its next call (the route
  is gone); the task carries its run on from `catalogue/state`.
- *As built (ticket 04), the catalogue's task* (`catalogue`, "Catalogue sync", "StashDB sync" since #40, period 60 min,
  `catalogue/work-task.ts`): `catalogueWanted` answers "sync" (level 1: due, owed, or a sync's run
  under way), "first" (level 1, from issue #76: no build has finished yet) or "rebuild" (level 3: a walk of every Scene for an older item
  shape, What to import changed, the import limit raised or the Scene counts missing). A sync owed
  is `catalogue/sync-asked` (`{at}`), written by Run now and the catalogue button and cleared when a
  run finishes (from review: cleared at a run's start, a press while a stopped run waited to be
  tried again owed a second sync after it). A run that ends with `lastError` set (StashDB or Ether trouble after its retries)
  ends as failed, so it is tried again 15 minutes on, as the schedule did. Its closing line is new:
  "Catalogue: <the run's last line>" in the plugin's log (the job wrote none; Ether's job history
  had it), so `live-plog` shows each sync. The catalogue button (`catalogue/sync-now.ts`): without
  the key an error toast; while the task's run is under way "Catalogue sync is running" with the
  job; else it asks for the build, notes set-up step 2, and is Run now ("Catalogue sync runs
  next"), except when what is wanted is a first build or a rewrite: then it answers the job with
  "Catalogue sync starts within a few minutes" and no Owner's run (from review: an Owner's run goes
  ahead of everything until done, hours for a build, and the build is to give way to upkeep at
  each slice). Run now on the Status page's row is the Owner's run as for any task, a rewrite
  included (one slice for a rewrite, from review: see "Run now"). Run now on the Status page's row answers "nothing to do" until the first build is asked
  for. The Status page's next sync: "Due now" while the task is wanted or once `SYNC_DUE_MS` has
  passed since the last finished, else that time. Left as it was: a recount of the Scene counts
  between runs (about half an hour, rare) steps at the sync's level 1.
  Since #147 one with no sync owed is wanted as "recount", level 2 (`stash/counts.ts`).
- **The Status page** gets a "Background work" section: each task with its last run (relative,
  as the catalogue's last sync is shown today) and, when wanted, since when. A task wanted for more
  than twice its period without a step is a Needs attention reason naming it. The catalogue's
  "next scheduled sync" reads from the task's state.
  *As built (ticket 05, `src/work/status.ts`):* a table (`data.work`, one row per task in the
  registry, keyed by its id) whose third column is the Run now button, an `ether.actionButton`
  widget cell bound to the row, not a `repeat`. A row reads "Last run 10 minutes ago" or "Not run
  yet", plus "; wanted for 5 minutes" while wanted. The panel is drawn once set-up is finished, or
  before that once the job has run. "Without a step" counts from the later of its want and its
  last step (`steppedAt`), so a long queue that keeps stepping is not overdue. The reason
  ("Background work": "<task> has waited 2 hours to run, …") is in the one list behind Needs
  attention, so health and Test say it too. Only what the job has seen is judged: wants are read
  by the job, so a job that never runs leaves nothing to judge.

## Testing Decisions

- Test external behaviour at the `handle` seam with `MemoryHost` and the fakes in `src/testing/`
  (StashDB, the forum, Ether's indexers), the clock mocked with `node:test` timers: what the
  schedule answers, what each `POST` of the job does to KV and the log. Plus the pure chooser
  tested directly, including a property test over random task sets.
- **The night as a test:** three simulated hours with 43 Favourites searches waiting, Scenes
  waiting to be Prepared ahead, the feed due, the folder scan and Performers update due: New
  releases runs every 30 minutes (within one slice), the folder scan and Performers update by
  their due times, the harvest hourly, the Favourites searches at their 60 s pace, and Prepared
  ahead keeps advancing.
- A due catalogue sync gets the next step within one slice, whatever is in hand.
- Run now on each task: the task is stepped next, the toast says so, and a queue with nothing
  waiting says "nothing to do" and starts nothing.
- No ready task waits longer than its period plus the promotion bound (property test).
- A run dropped mid-task resumes from KV at the next start and does not redo finished work.
- Each task's closing log line is written once, when its own work ends.
- Prior art: `test/catalogue-priority.test.ts` (driving schedules and jobs through `handle` with
  Date mocked), `test/job-labels.test.ts`, `test/job-lines.test.ts`, `test/forum-favourites.test.ts`
  (`panelRows`, timers), `test/manifest.test.ts`.
- On live, each ticket's install is followed by a night's `live-plog`: every task's runs against
  its period, and no `plugin schedule: start job` refusal in `live-log`.

## Out of Scope

- A Play's preparation job and the pending-resolve path.
- A second lane (two dispatcher jobs). One place is enough while most of the plugin's job time is
  waits; a second lane is its own spec if a task is shown overdue on the Status page for lack of
  time.
- Changing what any task does inside its step, or its pace (the forum's search wait, the
  Performers request gap).
- Ether changes: an upstream ask to queue refused schedule starts is not part of this.
- Older Ethers or older plugin data (no compatibility code before v1).

## Further Notes

- Background pause still applies: while a Viewer watches, Ether holds the job's calls. With one job
  that loses nothing extra: the job keeps its place and resumes.
- The chooser's numbers (2-minute slice, two periods to promote, 5-minute wait limit, wants read
  once a minute) are first guesses, tuned on live from the Status page and `live-plog`.
- `docs/research/job-scheduling.md` stays as the record of why.
