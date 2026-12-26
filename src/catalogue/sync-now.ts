// The catalogue button on the Status page (Build the Catalogue, then Sync now): it asks for the
// first build, and is then Run now for the catalogue (background-work spec, "Run now"). It answers
// the Run now job, which Ether starts, or hands back when it runs; a first build or a rewrite
// answers no job (no action answers Background work's, which yields to playback). On a ThePornDB-only
// install it is Run now on ThePornDB's Recent days (`theporndb/widening.ts`, "ThePornDB's days to import",
// 30 unless the Owner set otherwise): Run now's job walks them at once (level 1 until they are
// walked), the newest first, so the first Scenes are kept within a minute.

import type { Host } from "../host.ts";
import { noteSetup } from "../status/setup.ts";
import { runTaskAnswer, taskUnderWay, type RunNowAnswer } from "../work/status.ts";
import { KEY_PLACE, OFF_TEXT, stashdbOn } from "./integration.ts";
import { askForBuild, catalogueWanted } from "./job.ts";
import { readApiKey } from "../stashdb/key.ts";
import { catalogueTask } from "./work-task.ts";
import { thePornDBAlone, thePornDBWideningTask } from "../theporndb/widening.ts";
import { readThePornDBKey, THEPORNDB_KEY_PLACE } from "../theporndb/key.ts";
import { FIRST_BUILD_STARTS, NO_NEW_DAYS, readThePornDBRecentDays, stashDbScopeMissing } from "./scope.ts";

/** A ThePornDB token saved, and ThePornDB the install's one source (`thePornDBAlone`). */
export const thePornDBOnlyInstall = async (host: Host): Promise<boolean> => (await readThePornDBKey(host)) !== null && (await thePornDBAlone(host));

/** Build the Catalogue on a ThePornDB-only install: Run now on ThePornDB's Recent days. */
export async function newScenesAction(host: Host, now = Date.now()): Promise<RunNowAnswer> {
  if ((await readThePornDBRecentDays(host)) === 0) return { toast: { text: NO_NEW_DAYS, kind: "info" } };
  await noteSetup(host, "newScenesAsked", now);
  return runTaskAnswer(host, thePornDBWideningTask, now);
}

export async function syncNowAction(host: Host, now = Date.now()): Promise<RunNowAnswer> {
  if (await thePornDBOnlyInstall(host)) return newScenesAction(host, now);
  if ((await readApiKey(host)) === null) {
    const needs = (await readThePornDBKey(host)) !== null ? `your StashDB API key on ${KEY_PLACE}` : `a StashDB API key on ${KEY_PLACE}, or a ThePornDB API token on ${THEPORNDB_KEY_PLACE},`;
    return { toast: { text: `Add ${needs} first.`, kind: "error" } };
  }
  if (!(await stashdbOn(host))) return { toast: { text: OFF_TEXT, kind: "info" } };
  const scopeMissing = await stashDbScopeMissing(host);
  if (scopeMissing !== null) return { toast: { text: scopeMissing, kind: "error" } };
  await askForBuild(host);
  // Set-up step 2 is done once the first build is asked for (`status/setup.ts`).
  await noteSetup(host, "buildStarted");
  // A first build or a rewrite runs for hours, so neither gets the Owner's slice that Run now gives,
  // through playback. The first build is Background work's first task (nothing else has a Catalogue
  // to work on, issue #76); a rewrite takes its turn among the long queues, giving way to upkeep at
  // each slice. Background work takes either when it next reads the wants (within a minute: with the
  // key saved its run seldom ends), else at its schedule's next call (within 15 minutes). While its
  // run is under way, Run now's answer says "is running" instead.
  const want = await catalogueWanted(host, now);
  if ((want === "first" || want === "rebuild") && !(await taskUnderWay(host, catalogueTask.id))) {
    return { toast: { text: want === "first" ? FIRST_BUILD_STARTS : `${catalogueTask.name} starts within 15 minutes`, kind: "info" }, refresh: true };
  }
  return runTaskAnswer(host, catalogueTask, now);
}
