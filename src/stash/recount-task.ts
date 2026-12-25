// The Scene counts (`counts.ts`) taken from Ether where no sync of StashDB's does it (`stashDbCounts`,
// `catalogue/job.ts`), as a task of Background work: with ThePornDB alone, and with both keys while
// StashDB is not built, is turned off, has no Scope or keeps failing. Without them a random order over more than
// 3,000 Scenes could not reach them all, and the lists of Studios and Tags had no Scene counts.
//
// One recount serves both tasks: its place is kept in `counts/meta`, so when StashDB's sync takes over
// it carries on the one under way, and neither counts again what the other just did. With no
// source's key saved nothing comes in, and the counts stay as they were last taken.

import { recountProgress, stashDbCounts } from "../catalogue/job.ts";
import { KIND, kindsOf } from "../catalogue/kind.ts";
import type { Host } from "../host.ts";
import { asJobHost } from "../job-host.ts";
import { logJobRun } from "../job-reply.ts";
import { readThePornDBKey } from "../theporndb/key.ts";
import { UPKEEP } from "../work/chooser.ts";
import { stopped, wantedAs, type Task, type TaskStep } from "../work/task.ts";
import { dropOrphanTally, readMeta, recountDue, recountStep } from "./counts.ts";

const heldInEther = async (host: Host) => (await kindsOf(host).items(KIND, "", 1)).total;

async function due(host: Host, now: number): Promise<boolean> {
  if ((await readThePornDBKey(host)) === null) return false;
  const stashDb = await stashDbCounts(host, now);
  if (stashDb.counts) return false;
  // One a build of StashDB's began and will not finish would keep every recount from starting.
  if (!stashDb.running) await dropOrphanTally(host);
  return recountDue(await readMeta(host.kv), now, await heldInEther(host), true);
}

async function step(given: Host, now: number): Promise<TaskStep> {
  const host = asJobHost(given);
  const kinds = kindsOf(host);
  const inEther = await heldInEther(host);
  const recount = await recountStep(host, async (cursor, limit) => kinds.items(KIND, cursor, limit), new Date(now).toISOString(), { inEther, fromNothing: true });
  if (!recount) return { done: true, progress: "The Scene counts are current." };
  const progress = recountProgress(recount);
  if (!recount.done && recount.error === undefined) return { done: false, progress, continueInMs: 0 };
  logJobRun(host, "Scene counts", progress);
  return { done: true, progress, ...(recount.error !== undefined ? { failed: true } : {}) };
}

export const sceneCountsTask: Task = {
  id: "scene-counts",
  name: "Scene counts",
  does: "Counts the Catalogue's Scenes by Tag, Studio and age",
  sources: ["theporndb"],
  unlessSaved: "stashdb",
  periodMs: 60 * 60_000,
  wanted: wantedAs(UPKEEP, due),
  step: (host, now) => step(host, now).catch(stopped("Counting the Catalogue's Scenes")),
  runNow: due,
};
