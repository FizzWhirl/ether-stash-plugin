# How the add-on's background jobs share Ether's two places

Investigated 2026-12-06 against Ether v0.3.29 `b6a22ac22` (what live runs,
`~/.ether-test/src/live-wt-b6a22ac22`) and the add-on at `18215ff` (live since 07:41 that day;
the waiting marks as built in `0a26606`, live since 2026-12-05 21:19). Evidence: Ether's source,
live's stdout log (`live-log`), the add-on's own log (`live-plog`), and live's
`plugins_schedule_runs` and `plugins_kv` tables (read only).

> The forum's tasks named here belonged to a Release source removed on 2026-12-09; the rest stands.

## How Ether ticks schedules

`internal/plugins/events.go`, `Run` / `runOnce`:

- A ticker fires every **5 s**. Each pass walks the manifest's `schedule` in order; a schedule is
  due when `now >= nextRun`, where `nextRun = last dispatch + every` (`events.go:629-647`).
- A due schedule is **skipped without moving `nextRun`** while the job it started last is still
  running (`scheduleBusyLocked`, `events.go:457-474`, checked at `:659`). So such a schedule fires
  within 5 s of its own job ending. This is the only thing that ever pulls schedules apart: on
  live at 07:41 the feed was last dispatched 07:26:55, sync 07:28:25, words 07:28:30, and the
  other six at 07:28:40.566-.568, all in one pass.
- Otherwise the dispatch time is **saved first** (`markScheduleRun`, `:663`), then the call runs in
  its **own goroutine** (`go m.runScheduledCall`, `:680`). The schedules due in one pass are called
  at the same moment, not one after another; the manifest's order only decides who is handed to the
  instance pool first. Schedule calls are not background-pool paths (`BackgroundPoolPath`), have
  the default 30 s deadline, and with six or seven at once on a pool of 4 the later ones wait for an
  instance.
- When a call answers `{job}`, `startResolverJob` (`action_jobs.go:452-505`) counts the plugin's
  running non-resolver jobs and refuses at `ActionJobConcurrency = 2`
  (`"two background jobs are already running"`). The refusal is logged (`plugin schedule: start
  job`) and emitted as a `plugin.job.failed` bus event of kind `scheduled`, which only flows and
  automations see. **Nothing is owed**: the dispatch was already saved, so the schedule is next
  called `every` later. Whichever two calls answer first get the places.
- **A Play's preparation job does not take a place**: a resolver job (`suffix != ""`) counts
  against its own `ResolverJobConcurrency = 4` (`action_jobs.go:26`, `:486-494`). The
  `ether-plugins` skill's older note (#590) that a Play's job is refused while two Owner jobs run
  does not hold on v0.3.29.
- **Background pause**: every call of a non-resolver job first waits in `wasm.WaitBackground`
  (`action_jobs.go:552-555`) while Ether is busy (a playback session, live TV, CPU or GPU over
  85 %). The job keeps its place while it waits, so a long watch freezes both places and every
  schedule start in that time is refused.
- A job's run is a chain of calls; `continueInMs` (0-300 000) is the wait before the next call
  (`action_jobs.go:663-679`), and the run holds its place through the wait. A job cannot start
  another job; only schedule, action, event and pending-resolve answers can.

## The add-on's schedules and jobs

All schedules are routed in `src/plugin.ts:185-310`. `otherSchedule` returns `{}` whenever a
waiting mark stands; `standDown` ends a running job's run at its next call.

| Job (route) | Every | Asks for its job when | A run takes (live, 2026-12-05/06) | Stands down for |
| --- | --- | --- | --- | --- |
| Catalogue sync (`sync` → `catalogue`) | 15m | sync due hourly (`syncDue`), a run unfinished, the mark | 20 s - minutes; the first build or a rewrite hours | nothing |
| Learned words (`words`) | 15m | searches missed and a model is set | up to 8 model calls, minute-long rate waits | nothing |
| Prepared ahead (`prewarm`) | 15m | a Scene waits, a retry is due, or a Viewer asked for a Scene | minutes to hours (15 s between Scenes, up to 15 min a Scene) | either mark |
| New releases (`feed`) | 30m | the feed is due (30 min) or releases wait | 20-40 s | either mark |
| Favourites' Packs (`pack-favourites`) | 15m | a Favourite is due and today's grabs allow | minutes to hours | either mark |
| Recheck (`recheck`) | 15m | 14 min since its last call | 20 s - 1 min | either mark |
| Performers update (`performers`) | 15m | sync due (50 min), a fill or check due | under a minute (import: hours) | either mark |
| Folder scan (`local-scan`) | 15m | a scan is due (the Owner's interval), picks changed | seconds | nothing |
| Forum harvest / Favourites searches (`forum-harvest`) | 15m | the harvest hourly; else a Favourites search waits | harvest ~1 min; Favourites 4-20 min (5 searches, 60 s apart) | the catalogue mark |
| A Play's preparation (`prepare`) | — | a pending resolve | seconds to minutes | never; separate pool |

When a start is refused: for every job above, **lost until its schedule's next call** (15 or 30
min), except that the catalogue and the forum leave a mark so the next tick is theirs. Progress is
not lost: every job keeps its place in KV (`prewarm/state.current`, `forum/favourites.current`,
`catalogue/state.run`, `performers/state.page`, the recheck's bucket `next`), so a stopped run
carries on from the Scene, search or page in hand. What a stopped run loses is its per-run tally in
`continuation` (the counts in its last line) and the time until its next tick.

## What happened on live, 2026-12-05 21:19 → 2026-12-06 07:30

61 refusals in 10 hours: forum-harvest 20, local-scan 19, performers 8, Prepared ahead 7,
recheck 7. They fall only on the :12 and :42 ticks; the :27 and :57 ticks refuse nothing.
The add-on's own log shows why:

1. **:12 tick.** Recheck and Prepared ahead answer first and take both places; local-scan,
   performers and the forum are refused (e.g. 01:12:20). The forum's route set its mark *before*
   Ether refused it, so the mark stands. Prepared ahead's next call sees it and stops; recheck
   finishes (01:12:50). Both places are now **empty for 15 minutes**.
2. **:27 tick.** The mark still stands, so every other schedule returns `{}`, silently (no
   refusal, no log); the forum's job starts and clears the mark (Favourites searches
   01:27 → 01:31:24).
3. **:42 tick** repeats :12 (forum-harvest refused at 01:42:25 because the harvest is now due);
   **:57** repeats :27 (harvest 01:57 → 01:58:21).

Consequences measured in `live-plog`:

| Job | Last run before | Next run | Gap |
| --- | --- | --- | --- |
| New releases (due every 30 min) | 12-06 00:56 | 06:57 | **6 h** (its ticks at :26/:56 always fell while the mark stood) |
| Folder scan (due hourly) | 12-05 23:57 | not yet at 07:41 | **7 h+**, refused at every :12/:42, silent at :27/:57 |
| Performers update (due 50 min) | 00:27 | 05:13 | **4 h 45 min** |
| Prepared ahead (retries due) | 12-05 19:56 | 07:36 | refused 7 times; when it did start, stopped by the mark within seconds (inferred: a stopped run is not logged); its next finished run only after the backlog |
| Forum (harvest + 43 Favourites searches) | — | every 30 min | ran; the backlog emptied at 06:30 |

The feed came back at 06:57, half an hour after the Favourites backlog ended (06:30).
Before `0a26606` the same race starved the forum instead: 10 refusals of forum-harvest between
16:55 and 20:26 on 12-05, and no harvest ran from 15:40 to 17:58.

## Conflicts

- **Every schedule competes with every other** at the same instant each 15 minutes, and the
  winners are whoever's schedule call answers first: cheap checks (recheck, Prepared ahead) beat
  the forum's (it reads the harvest, the login and an 18 KB Favourites state). Manifest order
  barely matters.
- **The marks are set on every ask, not on a refusal.** A forum tick with a place free still stops
  Prepared ahead or the feed if their next call falls between the mark and the forum job's first
  call, and still makes concurrent schedules return `{}`.
- **A refused waiter idles both places for a tick.** Its mark ends the running jobs within seconds,
  but nothing can start the waiter until its own schedule's next call 15 min later; every other
  schedule is silenced meanwhile. The add-on gives up up to half its job time this way.
- **Alternating suppression starves a 30-minute schedule completely.** The feed is called at
  :26/:56, always inside the window a :12/:42 refusal opened; two 15-minute schedules that lose
  both races (folder scan, performers) are refused at one tick and silenced at the next,
  indefinitely, for as long as the forum has work.
- **A long queue at the forum keeps the mark coming back at every tick.** With 43 Favourites at 5
  a run, that was 9+ hours.
- **Two marks:** the catalogue's beats the forum's (`waitedFor`), the forum's schedule stays quiet
  while the catalogue waits, and the forum's jobs stand down for the catalogue: no deadlock. But a
  catalogue first build or rewrite (hours) never stands down, so while it runs the forum asks at
  every tick and the remaining place churns the same way.
- **A mark can outlive its reason.** `markWaiting` is never undone when the waiter's schedule
  stops asking (the forum's login fails, the harvest is stopped, the StashDB key is removed): the
  other schedules then start nothing for up to `WAITING_FORGOTTEN_MS` (2 h).
- **Not every job stands down.** Folder scan and Learned words ignore the marks; the catalogue job
  ignores the forum's. Each is short except the catalogue's build.
- **Playback** freezes both places (background pause), so every start while a Viewer watches is
  refused and lost; a Play's own preparation is unaffected.

## Missed runs and what the Owner sees

Every job can miss its due time silently. A refusal reaches only Ether's stdout and an automation
event; a schedule silenced by a mark leaves no trace at all; a stopped run's "Stopped so … can
start" line is visible only in Ether's Background jobs drawer, which keeps one entry per route and
forgets on restart. The Status page shows the catalogue's last and next sync
(`noteSyncScheduled`) but no other job's last run, and nothing says a job is overdue. The six-hour
feed gap and the seven-hour folder-scan gap above were found only by reading the add-on's log.

## Options

**A. Arbiter in the schedule calls.** Each schedule records "wanted since" in KV; every call ranks
the wants (priority, then how overdue) and answers `{job}` only if it is among the top
`2 - running`. Running jobs yield only to a want that outranks them when no place is free.
Fixes the race and starvation, but still bound to Ether's tick: a place freed by a yield stays
empty until the winner's next tick (up to 15 min), concurrent schedule calls rank from different
KV snapshots, and the add-on must track running jobs by heartbeat. Nine schedules remain.

**B. Stagger intervals.** Ether has no offset; only `every` can change (minimum 15m), and the
busy-skip drift re-aligns or scatters schedules unpredictably. Cheaper refusals, no guarantee;
long jobs still hold places.

**C. Mark only after an actual refusal.** The schedule notes "asked at T"; the next tick treats
an ask whose job never called as refused and only then marks (and clears the mark when the
schedule stops asking). Ends the needless stopping when a place was free and the 2-hour stale mark.
Small. Still loses a tick per refusal and still lets a long forum queue silence the rest.

**D. Run short work inline in the schedule call.** Schedule calls have a 30 s deadline and take
instances from Viewers' requests. Folder scan fits today (13 files) but grows; feed and recheck
take 20-60 s in many calls. Not safe as a rule (#589 is why schedules start jobs).

**E. One dispatcher job (recommended).** All background work becomes tasks run by one add-on job,
`/ether/job/work`, whose every call picks the task to step next. One schedule (every 15m) and the
Owner's actions start it; Ether returns the running job if it already runs
(`startResolverJob`, `action_jobs.go:479-481`), so starting it is idempotent. The add-on never
meets Ether's refusal again: it holds one place, leaving the second free for anything the Owner
starts. The waits that now hold places idle (60 s between Favourites searches, 15 s between
Scenes, rate waits) become time other tasks use. Cost: the biggest change; Ether's drawer shows one
job, so its progress line must name the task in hand; per-run tallies move from `continuation` to
the dispatcher's own continuation or KV.

## Recommendation: E, a dispatcher job

**Tasks.** Each existing job becomes a task with: `wanted(host, now)` (today's `xSchedule` body,
which already says whether there is work), `step(host, body)` (today's `xStep`), a class, and a
due period. Its state lives where it lives now.

**Choosing a step** (pure function `next(tasks, state, now)`, the deep module):

1. Ready tasks are wanted and past their `notBefore` (the `continueInMs` their last step answered).
2. Class first: (1) the catalogue sync, and a Scene a Viewer asked for (Prepared ahead's asked
   Scenes); (2) periodic upkeep — feed, recheck, performers, folder scan, forum harvest;
   (3) queues — Favourites searches, Favourites' Packs, Prepared ahead, Learned words, and the
   catalogue's first build or rewrite.
3. Within a class, the most overdue (`now - wantedSince` over its period) first.
4. Fairness: a task keeps the job for at most a slice (say 2 minutes of calls) while another ready
   task waits; then it goes to the back of its class. A class-3 task that has waited more than two
   of its periods is promoted to class 2, so nothing starves.
5. Nothing ready: answer `continueInMs` up to the earliest `notBefore` when that is within 5
   minutes; otherwise end the run. A run also ends before Ether's job deadline. The schedule (busy
   while the run lasted) starts it again within 5 s, or at its next tick.

**Wants are refreshed** at most once a minute and on the first call of a run, not every call
(`prewarmSchedule` queues trending, `forumSchedule` reads several keys). Owner actions (Sync now,
Scan now, Build the Catalogue) set a per-task KV flag and answer `{job: WORK_JOB}`.

**Visibility.** The dispatcher saves each task's `lastRunAt` and `wantedSince`; the Status page
lists a task wanted for more than twice its period as overdue under Needs attention. The progress
line reads "Recheck: 12 Scenes rechecked · next: New releases".

**What goes away.** `catalogue/priority.ts`, `standDown`, `otherSchedule`, the forum's special
schedule branch and eight of nine manifest schedules. A Play's preparation job is unchanged.

**Tests at the plugin.ts seam** (`handle` with `MemoryHost`, the fakes in `src/testing/`, Date
mocked by `node:test` timers):

- The manifest has one schedule; it answers `{job: WORK_JOB}` while any task is wanted and `{}`
  otherwise; an Owner action answers the same job.
- Drive `POST WORK_JOB` through three simulated hours with a 43-Favourite queue, Scenes waiting to
  be Prepared ahead and the feed due: the feed runs every 30 min (± one slice), folder scan and
  performers by their due times, the Favourites searches at their 60 s pace, Prepared ahead keeps
  advancing. This is the 2026-12-06 night as a test.
- A due catalogue sync gets the next step within one slice, whatever is in hand.
- No ready task waits longer than its period plus the promotion bound (property test over random
  task sets on the pure `next`).
- A run ended mid-task (Ether restart: the job is dropped) resumes from KV at the next start.
- Each task's per-run last line is still logged once when its own work ends.

**Interim, if E waits:** option C plus two one-line fixes: clear the forum's mark when its
schedule asks for nothing, and have a schedule silenced by a mark note that it was owed, so its job
starts at the first tick without a mark instead of its next own due time.
