// New releases (`feed.ts`) and the recheck (`recheck.ts`) as tasks of the Background work job
// (`work/job.ts`): regular upkeep (level 2), every 30 and 15 minutes.

import { UPKEEP } from "../work/chooser.ts";
import { stopped, wantedAs, type Task } from "../work/task.ts";
import { FEED_EVERY_MS, feedDueAt, feedStep, feedWanted, runFeedNow } from "./feed.ts";
import { RECHECK_PERIOD_MS, recheckDueAt, recheckStep, recheckWanted, runRecheckNow } from "./recheck.ts";

export const feedTask: Task = {
  id: "feed",
  name: "New releases",
  does: "Matches the newest Releases to Scenes",
  periodMs: FEED_EVERY_MS,
  wanted: wantedAs(UPKEEP, feedWanted),
  nextDueAt: feedDueAt,
  step: (host, now) => feedStep(host, now).catch(stopped("Reading recent releases")),
  runNow: runFeedNow,
};

export const recheckTask: Task = {
  id: "recheck",
  name: "Recheck",
  does: "Checks that Available Scenes can still play",
  periodMs: RECHECK_PERIOD_MS,
  wanted: wantedAs(UPKEEP, recheckWanted),
  nextDueAt: recheckDueAt,
  step: (host, now) => recheckStep(host, now).catch(stopped("Rechecking Available Scenes")),
  runNow: runRecheckNow,
};
