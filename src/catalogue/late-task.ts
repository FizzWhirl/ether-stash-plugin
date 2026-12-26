// The Scenes Ether did not write in time, tried again on their own (`late-scenes.ts`) as a task of
// Background work: one a step, fetched again from its Catalogue source and kept as a lookup keeps a
// Scene, so what is written is the Scene as it is now, if What to import still keeps it.

import { noteLookedUp } from "../scope/seen.ts";
import type { Host } from "../host.ts";
import type { StashScene } from "../stashdb/client.ts";
import { keepThePornDBScenes } from "../theporndb/keep.ts";
import { noteOutdated } from "../theporndb/outdated.ts";
import { refused } from "../theporndb/refusals.ts";
import { UPKEEP } from "../work/chooser.ts";
import { stopped, type Task, type TaskStep } from "../work/task.ts";
import { count } from "../numbers.ts";
import { readFilters } from "./filters.ts";
import { keepStashDbScenes, withoutScopeDate } from "./keep-stashdb.ts";
import { heldSceneItem } from "./held-item.ts";
import { dueScenes, forgetLate, lateScenes, noteLate } from "./late-scenes.ts";
import { sourceOfId } from "./scene-id.ts";
import { installSources } from "./sources.ts";
import { EtherWritesNothing } from "./write-scenes.ts";

const DOING = "Saving Scenes again";

export async function lateScenesStep(host: Host, now: number): Promise<TaskStep> {
  const listed = await lateScenes(host.kv);
  const [id] = dueScenes(listed, now);
  if (id === undefined) return { done: true, progress: "No Scene to save again." };
  const { list } = listed[id]!;
  const sources = await installSources(host, list ? { listOf: async () => list } : {});
  // Its key removed: nothing brings it now; the key saved again, its source's walks do.
  const scene = sources.forId(id) ? () => sources.scene(id) : async () => null;
  try {
    await keepAgain(host, id, await scene(), now);
  } catch (caught) {
    // Its try was put off, not counted (`noteHeld`).
    if (caught instanceof EtherWritesNothing) return { done: true, failed: true, progress: `${DOING}: Ether saves no Scene in time now.` };
    const later = refused(caught, DOING);
    if (later && !later.failed) return later;
    // Its source fails on this one: one of its tries, so it does not keep the others waiting.
    const givenUp = await noteLate(host.kv, { written: [], late: [{ id }], untried: [] }, now);
    if (givenUp.length > 0) host.log?.(`Gave up saving the Scene ${id} again: ${caught instanceof Error ? caught.message : String(caught)}`);
    if (later) return later;
    throw caught;
  }
  // Neither written nor late again: gone from its source, or left out now.
  if (dueScenes(await lateScenes(host.kv), now).includes(id)) await forgetLate(host.kv, [id]);
  const left = dueScenes(await lateScenes(host.kv), now).length;
  return left === 0 ? { done: true, progress: "Saved again the Scenes that were due." } : { done: false, progress: `${DOING}: ${count(left, "Scene")} to go.`, continueInMs: 0 };
}

/** Keeps the Scene as its source gives it now; one new to the Catalogue starts its Rolling window, as one looked up does. */
async function keepAgain(host: Host, id: string, scene: StashScene | null, now: number): Promise<void> {
  if (!scene) return;
  const isNew = (await heldSceneItem(host, id)) === null;
  let written: string[];
  if (sourceOfId(id) === "theporndb") {
    const kept = await keepThePornDBScenes(host, [scene], now, { newScenes: true });
    await noteOutdated(host, [scene], kept.written);
    written = kept.written.map((i) => i.id);
  } else written = await keepStashDbScenes(host, [scene], withoutScopeDate(await readFilters(host)), now);
  if (isNew) await noteLookedUp(host, written, now);
}

const anyDue = async (host: Host, now: number) => dueScenes(await lateScenes(host.kv), now).length > 0;

export const lateScenesTask: Task = {
  id: "late-scenes",
  name: "Scenes to save again",
  does: "Saves the Scenes Ether was too slow to save before",
  periodMs: 60 * 60_000,
  wanted: async (host, now) => ((await anyDue(host, now)) ? UPKEEP : null),
  nextDueAt: async (host) => {
    const due = Object.values(await lateScenes(host.kv)).flatMap((l) => (l.due === undefined ? [] : [l.due]));
    return due.length > 0 ? Math.min(...due) : null;
  },
  step: (host, now) => lateScenesStep(host, now).catch(stopped(DOING)),
  runNow: anyDue,
};
