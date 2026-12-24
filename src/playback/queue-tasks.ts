// Prepared ahead (`prewarm.ts`) and Favourites' Packs (`pack-favourites.ts`) as tasks of the
// Background work job (`work/job.ts`): long queues (level 3), each checked every 15 minutes.
// Prepared ahead is level 1 while a Scene a Viewer opened waits: someone is looking at it now.

import { FIRST, QUEUE } from "../work/chooser.ts";
import { fromJobStep, QUEUE_PERIOD_MS, stopped, wantedAs, type Task } from "../work/task.ts";
import { packFavouritesStep, packFavouritesWanted } from "./pack-favourites.ts";
import { prewarmStep, preparedAheadWanted } from "./prewarm.ts";

export const preparedAheadTask: Task = {
  id: "prepared-ahead",
  name: "Prepared ahead",
  does: "Looks for Releases of new Scenes before anyone plays them",
  periodMs: QUEUE_PERIOD_MS,
  wanted: async (host, now) => {
    const want = await preparedAheadWanted(host, now);
    return want === "opened" ? FIRST : want === "waiting" ? QUEUE : null;
  },
  step: (host, now) => prewarmStep(host, now).catch(stopped("Preparing Scenes ahead")),
  runNow: async (host, now) => (await preparedAheadWanted(host, now)) !== null,
};

export const packFavouritesTask: Task = {
  id: "pack-favourites",
  name: "Favourites' Packs",
  does: "Reads the Packs of Favourite Studios and Performers",
  periodMs: QUEUE_PERIOD_MS,
  wanted: wantedAs(QUEUE, packFavouritesWanted),
  step: async (host, now, carried) => {
    const step = fromJobStep(await packFavouritesStep(host, now, undefined, carried === undefined ? {} : { continuation: carried }).catch(stopped("Favourites' Packs")));
    // Its own lines name it already ("Favourites' Packs: …"), as its log lines need; the job's line names the task.
    return { ...step, progress: step.progress.replace(/^Favourites' Packs: /, "") };
  },
  runNow: packFavouritesWanted,
};
