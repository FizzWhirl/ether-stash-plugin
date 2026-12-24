// The catalogue (`job.ts`) as a task of the Background work job (`work/job.ts`): level 1 for a
// sync (due hourly, owed, or under way) and for the first build, so they go first (nothing else
// has a Catalogue to work on before the first build: as a long queue it got about 10 minutes in 12
// hours beside upkeep that never ran out, issue #76); level 2 for a recount of the Scenes in Ether
// (`stash/counts.ts`); level 3 for a rewrite of every Scene of a built Catalogue, which runs for
// hours and gives way to upkeep at each slice.

import { logJobRun } from "../job-reply.ts";
import { FIRST, QUEUE, UPKEEP } from "../work/chooser.ts";
import { fromJobStep, stopped, type Task } from "../work/task.ts";
import { publishStatus, stashdbOn } from "./integration.ts";
import { askForSync, buildWanted, catalogueStep, catalogueWanted, syncDueAt } from "./job.ts";
import { readState } from "./state.ts";
import { readApiKey } from "../stashdb/key.ts";
import { stashDbScopeUnchosen } from "./scope.ts";

/** How often a sync is meant to run (`SYNC_DUE_MS` makes it due a little sooner). */
export const CATALOGUE_PERIOD_MS = 60 * 60_000;

export const catalogueTask: Task = {
  // Schedules and last runs are kept by the id, so it stays as the name changes.
  id: "catalogue",
  name: "StashDB sync",
  does: "Brings in StashDB's new and changed Scenes",
  sources: ["stashdb"],
  periodMs: CATALOGUE_PERIOD_MS,
  wanted: async (host, now) => {
    const want = await catalogueWanted(host, now);
    return want === "sync" || want === "first" ? FIRST : want === "recount" ? UPKEEP : want === "rebuild" ? QUEUE : null;
  },
  nextDueAt: syncDueAt,
  step: async (host) => {
    const step = await catalogueStep(host).then(fromJobStep, stopped("Syncing the catalogue"));
    if (!step.done) return step;
    // Its run's last line, for the add-on's log ("Catalogue: Synced StashDB: …"); a run that
    // stopped on StashDB or Ether trouble keeps its run, and is tried again `FAILED_PAUSE_MS` on (`work/job.ts`).
    logJobRun(host, "Catalogue", step.progress);
    const state = await readState(host).catch(() => null);
    const failed = step.failed === true || state?.lastError != null;
    // A step that threw (`stopped`) wrote no status: the card says so too.
    if (step.failed === true) await publishStatus(host, "error", state?.lastFinished ?? null);
    return { ...step, ...(failed ? { failed: true } : {}) };
  },
  runNow: async (host, now) => {
    if ((await readApiKey(host)) === null || !(await stashdbOn(host)) || !(await buildWanted(host)) || (await stashDbScopeUnchosen(host))) return false;
    await askForSync(host, now);
    return true;
  },
};
