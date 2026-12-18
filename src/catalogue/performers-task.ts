// The Performers update (`performers.ts`) as a task of the Background work job (`work/job.ts`):
// regular upkeep (level 2), a sync every 50 minutes once the import is done.

import { UPKEEP } from "../work/chooser.ts";
import { stopped, wantedAs, type Task } from "../work/task.ts";
import { performersDueAt, performersStep, performersWanted, runPerformersNow, SYNC_EVERY_MS } from "./performers.ts";

export const performersTask: Task = {
  id: "performers",
  name: "Performers update",
  sources: ["stashdb"],
  periodMs: SYNC_EVERY_MS,
  wanted: wantedAs(UPKEEP, performersWanted),
  nextDueAt: performersDueAt,
  step: (host, now) => performersStep(host, now).catch(stopped("Importing Performers")),
  runNow: runPerformersNow,
};
