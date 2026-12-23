# Spec: what Ether v0.3.30 asks of the add-on

Labels: `ready-for-agent`
Branch: `ether-0330` (the Run now part builds on Background work, on `main`: see Further Notes)
Sources: [review](review.md) (read in Ether's source at v0.3.30, `8bb11541f`, 2026-12-06; Release
names measured on live). No grilling: the Owner asked for this spec straight from the review.
Tickets: `.scratch/ether-0330/issues/`.

## Problem Statement

Ether v0.3.30 changes two things the add-on relies on, and live will run it soon:

- **A VR Scene may not play on Direct.** Ether now leaves out of every automatic Play any Release
  it reads as 3D: by its name (SBS, OU, 3D… beside other release tags, or at the end of a file
  name) or by what its probe found in the file (an MP4's spherical-video marker). Only a Release
  named on purpose plays. A Viewer who presses Direct on a VR Scene whose Releases all read as 3D
  is told there is nothing to play, though their VR player could show any of them; the same Scene
  plays from the stream menu. None of live's 3,132 stored names reads as 3D today, but each Usenet
  length check of a VR file with that marker teaches Ether the file is 3D, so the number only grows.
- **Run now would make Background work ignore playback.** Ether now runs a job that a console
  button starts without waiting for playback, for the whole of that run, and a press while the job
  is running promotes the run under way. Background work runs every task in one job, so one press
  of Run now would carry every task of that run (later the catalogue's own work, a night for a
  rewrite) through a Viewer's playback. Background work's spec promised the opposite: background
  work keeps yielding to a Viewer's playback.

## Solution

As built since #126 (Ether v0.4.2): Direct names no first choice for a VR Scene; the resolver's reply
allows 3D sources (`allowStereo`), so an unnamed Play opens them.

- **Direct names the Scene's first choice for a VR Scene.** For a Scene StashDB tags as VR
  (Virtual Reality, a field of view such as 180° or 360°, Fisheye, 3D Available, Augmented
  Reality), Direct's link names what Play would try first (the best Local file, else the first
  Release in Play's order) and lets Ether fall back to the others. The named one plays whatever
  Ether reads it as; the rest behave as now. Other Scenes are unchanged.
- **Run now runs the Owner's task, not the whole run, through playback.** Run now starts Background
  work only when it is not running; when it is, the job's next call (at most 30 s away) takes the
  Owner's task as it already does, and the run under way keeps yielding. A run that Run now started
  ends once the Owner's task is done, so the next run starts from the schedule and yields as before.

## User Stories

VR Scenes on Direct

1. As a Viewer, I want Direct on a VR Scene to play, so that I need not open the stream menu for
   every VR Scene.
2. As a Viewer, I want Direct on a VR Scene to play the same Release it would have played before
   Ether v0.3.30, so that what plays does not change under me.
3. As a Viewer, I want Direct on a VR Scene with a Local file to play that file, so that my own
   copy still comes first.
4. As a Viewer, I want Direct on a VR Scene to fall back to its other Releases when the first
   fails to open, so that one bad Release does not stop the Scene.
5. As a Viewer, I want a VR Scene I picked a version of to keep playing that version first, so that
   my remembered pick still wins.
6. As a Viewer, I want Direct on a Scene that is not VR to behave exactly as now, so that Ether's
   own ranking and its measured speeds still choose for it.
7. As a Viewer, I want the file details StashFlow shows for a VR Scene to name the Release Direct
   names, so that what I see is what plays.
8. As a Viewer, I want Direct on a VR Scene with no stored Release to search and play as now, so
   that the first Play of a VR Scene is not worse.
9. As a Viewer in Kodi, I want Direct on a VR Scene to work as in StashFlow, so that either app
   plays it.
10. As a Viewer, I want a VR Scene's stream menu unchanged, so that every Release is still offered
    by its own label.
11. As an Owner, I want the rule for a VR Scene to come from StashDB's own Tag, not from words the
    add-on guesses, so that it is right for every Studio and never needs a list kept.
12. As an Owner, I want no rewrite of the Catalogue for this, so that live is not down for a night.

Run now and playback

13. As a Viewer, I want my playback never slowed by the add-on's background work, so that watching
    is smooth whatever the Owner presses.
14. As an Owner, I want Run now to start the task I chose even while someone is watching, so that
    the button does what it says.
15. As an Owner, I want Run now pressed while Background work is running to leave that run yielding
    to playback, so that one press does not promote every task in it.
16. As an Owner, I want the task I ran to be taken at the job's next call, within 30 s, so that Run
    now pressed during a run is as quick as before.
17. As an Owner, I want a run that Run now started to end once my task is done, so that the other
    tasks wait for a run that yields to playback.
18. As an Owner, I want the other tasks that were wanted to run at the schedule's next call after
    that, so that nothing is dropped.
19. As an Owner, I want Run now's toast unchanged ("runs next", "is running", "nothing to do"), so
    that I read it as before.
20. As an Owner, I want the catalogue's button and Scan now, once they are Run now for their tasks,
    to follow the same rule, so that a rewrite started from a button does not run through playback
    beyond its own task.
21. As an Owner, I want each task's closing line in the log unchanged, so that the logs I read still
    mean what they did.
22. As an Owner, I want a run that Run now started and Ether restarted to carry on as a scheduled
    run, so that a restart never leaves a run that ignores playback.

## Implementation Decisions

- **A VR Scene** is a Scene whose Tags (the item's tag names, as the Catalogue stores them) include
  any of StashDB's VR Tags: **Virtual Reality, 180°, 190°, 200°, 220°, 360°, Fisheye, 3D Available,
  Augmented Reality** (the Owner's yes, 2026-12-06). One predicate, in the catalogue's Scene
  helpers, named for what it reads; the list is one constant with its measurement beside it. No
  Studio names, no release-name or title words.
  *Measured on live's Catalogue (995,987 Scenes), 2026-12-06:* Virtual Reality 37,584 Scenes; the
  others add 1,913 more (39,497 in all), almost all from VR Studios (YanksVR, FAP VR, ChinChinVR,
  VRSUN…); share of each Tag's Scenes also tagged Virtual Reality: 180° 95%, 190° 96%, 200° 97%,
  220° 86%, 360° 81%, Fisheye 96%, 3D Available 90% (most of the rest a Studio's 3D versions, which
  Ether reads as 3D too), Augmented Reality 93%. Left out, as they are not about the picture:
  Reality Porn (0.1% Virtual Reality), Virtual Sex (0.4%), Virtual Date, Side-by-Side (a position,
  3%), Spatial Audio. StashDB has no SRS Tag (SLR is a VR Studio network, covered by its Tags).
  Titles are not used: "VR" and "180"/"360" in titles are as often a theme or a number ("#180",
  "WANZ-180") as the format.
- **Direct's link for a VR Scene** is a ticket naming one source with `fallback: true`, the shape a
  remembered pick already uses (`ticketURL` with a source). The source is, in order: the Viewer's
  remembered pick when there is one (unchanged); else the first Local file Play would hand over;
  else the first Release in Play's order (`handOrder` through the same "first Release" the file
  details already read, away-aware). With none of these, Direct's link stays unscoped, as now, so
  a first Play still searches.
- The choice is made where Direct's link is minted today, for FindScene and SceneStreams alike, and
  for Kodi's absolute links. The file details (`withReleaseFile`/`withLocalFileDetails`) already
  name the same first choice; they read the same value, not a second lookup.
- The stream menu, the route's `media` replies and the resolver are unchanged: the named source
  reaches `resolve` as `source`, as a remembered pick does, and `resolve` already answers a
  `source` with that Release and lets Ether fall back.
- **Run now** (the `run-task` action of Background work's spec): answers Background work's job
  only when no run is under way; while a run is under way it answers the toast alone and the job's
  next call takes the Owner's task (rule 5, at most 30 s), so Ether never promotes the run under
  way.
- **A run Run now started** is marked in the job's state (beside the Owner-run flag) when the
  action starts it. When the Owner's task's step answers done in such a run, the run ends at that
  call with its closing lines, whatever else is wanted. The mark is cleared when the run ends and
  is ignored by a run the schedule starts, so a restart never carries it on.
- The run's end after the Owner's task leaves the other wanted tasks to the schedule's next call
  (or within 5 s when a tick fell due while it ran, as today): at most one schedule period later.
- Every other job answer in the add-on (the schedule, Play's preparation job, events) is unchanged:
  Ether keeps them yielding.

## Testing Decisions

- Test through the two existing seams only, by what a client or Ether sees:
  - **StashFlow's adapter route** on the in-memory host: FindScene and SceneStreams for a VR Scene
    and for another Scene, reading the options Direct's ticket was minted with (the source it
    names, `fallback`), and the file details. Prior art: `test/release-choice.test.ts` (it
    captures `frontend.streamURL`'s options) and `test/stash.test.ts`.
  - **Background work's action and job routes**: the `run-task` action's answer (job or not) with
    and without a run under way, and the job's calls after it (the Owner's task taken, the run
    ended once it is done, the other tasks left to the next run, a restarted run unmarked). Prior
    art: `test/background-work.test.ts` (clocked job calls through the plugin entry).
- A good test names the behaviour in a story's words and asserts only the reply (ticket options,
  action body, job progress and continuation), never the job state's shape.
- No test of Ether's 3D reading: it is Ether's; the review records the measurement.

## Out of Scope

- The global search setting and Vela's per-level presentation (review §3): only if the Owner
  publishes Scenes to another app.
- Upstream issues (a kind's opt-in for 3D copies, `fallback` on an adapter's `media` reply): each
  only with the Owner's yes. When the opt-in lands, the VR rule above is removed.
- Counting an untagged Scene as VR by its Studio's share of VR Scenes (Further Notes: a backup
  idea if needed).
- Telling a VR Scene by its Releases' names or probes: Ether's reading is not the add-on's to copy.

## Further Notes

- **The VR Tags were confirmed by the Owner** (2026-12-06) after the measurement above. A Scene
  with none of them is not VR, whatever its Studio (the Owner, 2026-12-06).
- **Backup idea, not built: untagged Scenes of VR Studios.** Only if untagged VR Scenes are seen
  failing on Direct. Measured: 782 Scenes carry no VR Tag in Studios where at least
  80% of Scenes do (VRHush 113 of 765, SexBabesVR 66 of 648, Reality Lovers 30 of 325…); a further
  ~370 in VR Studios between 50% and 80% (Czech VR Fetish 212 of 535). A rule by Studio share
  (not by Studio name) would catch the first group; Studios that publish both (Kawaii, Only Tease,
  American Daydreams) sit below 40% and would stay out.
- **Order of work:** Background work's `run-task` action is not built yet (its spec, ticket 05).
  The Run now decisions here are for whoever builds it on `main`; build them there, or land this
  branch after that ticket and build them here. The VR part has no dependency.
- **Live:** swap to v0.3.30 (`live-swap 8bb11541f v0.3.30`) before installing, then check: Direct on
  a VR Scene, Direct on a Scene with a Release missing middle articles (Ether's mid-play fail-over,
  ether#1069), and Run now during playback.

**What naming the first choice skips, from review (2026-12-06):** a VR Scene's Direct reaches
`resolve` with a `source`, the remembered-pick way, so while the named Release opens, the whole-Scene
steps do not run: a torrent nobody holds is not
answered `pending` with the prepare job, and the revisit's debrid check and `servedAt` are skipped.
Accepted: each matters only once the named Release fails, and then Ether's fall-back asks `resolve`
for the whole Scene (no `source`, the named id in `exclude`, `OpenKindPartSourceWithFallback` at
v0.3.30), which runs them all.
