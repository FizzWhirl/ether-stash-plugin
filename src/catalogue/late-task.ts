// The Scenes Ether did not write in time, tried again on their own (`late-scenes.ts`) as a task of
// Background work: one a step, fetched again from its Catalogue source and kept as a lookup keeps a
// Scene, so what is written is the Scene as it is now, if What to import still keeps it.

import { noteLookedUp } from "../scope/seen.ts";
import type { Host } from "../host.ts";
import { keepThePornDBScenes } from "../theporndb/keep.ts";
import { noteOutdated } from "../theporndb/outdated.ts";
import { refused } from "../theporndb/refusals.ts";
import { UPKEEP } from "../work/chooser.ts";
import { stopped, type Task, type TaskStep } from "../work/task.ts";
import { count } from "../numbers.ts";
import { readFilters } from "./filters.ts";
import { keepStashDbScenes, withoutScopeDate } from "./keep-stashdb.ts";
import { dueScenes, forgetLate, lateScenes, noteLate } from "./late-scenes.ts";
import { sourceOfId } from "./scene-id.ts";
import { installSources } from "./sources.ts";
import { isTimeout } from "./write-scenes.ts";

const DOING = "Trying late Scenes again";

export async function lateScenesStep(host: Host, now: number): Promise<TaskStep> {
  const [id] = dueScenes(await lateScenes(host.kv), now);
  if (id === undefined) return { done: true, progress: "No late Scene to try again." };
  const sources = await installSources(host);
  // Its key removed: nothing brings it now; the key saved again, its source's walks do.
  if (!sources.forId(id)) await forgetLate(host.kv, [id]);
  else {
    let scene;
    try {
      scene = await sources.scene(id);
    } catch (caught) {
      const later = refused(caught, DOING);
      if (later && !later.failed) return later;
      // Its source fails on this one: one of its tries, so it does not keep the others waiting.
      await noteLate(host.kv, { written: [], late: [id], untried: [] }, now);
      throw caught;
    }
    try {
      let written: string[] = [];
      if (scene && sourceOfId(id) === "theporndb") {
        const kept = await keepThePornDBScenes(host, [scene], now, { newScenes: true });
        await noteOutdated(host, [scene], kept.written);
        written = kept.written.map((i) => i.id);
      } else if (scene) written = await keepStashDbScenes(host, [scene], withoutScopeDate(await readFilters(host)), now);
      await noteLookedUp(host, written, now);
    } catch (caught) {
      // Ether writes nothing: its try was put off, not counted.
      if (isTimeout(caught)) return { done: true, failed: true, progress: `${DOING}: Ether writes no Scene in time now.` };
      const later = refused(caught, DOING);
      if (later) return later;
      throw caught;
    }
    // Neither written nor late again: gone from its source, or left out now.
    if (dueScenes(await lateScenes(host.kv), now).includes(id)) await forgetLate(host.kv, [id]);
  }
  const left = dueScenes(await lateScenes(host.kv), now).length;
  return left === 0 ? { done: true, progress: "Tried the late Scenes again." } : { done: false, progress: `${DOING}: ${count(left, "Scene")} to go.`, continueInMs: 0 };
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
