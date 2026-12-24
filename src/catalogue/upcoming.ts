// Scenes StashDB dates after today, kept back until their release date (2026-12-11, as Ether keeps
// an unreleased film out of its own lists until its date passes). StashDB lists a few Scenes ahead
// of release (4 of 997,425 on 2026-12-10, a JAV release a week out the first in a newest-first
// list), and none can play yet.
//
// - A Scene dated after today (UTC) is not written: the latest StashDB copy of it is kept here
//   (`catalogue/upcoming`, a few KiB each), and it is removed from Ether in case an earlier write
//   listed it. Its Viewers have no history of it, as nothing could play it.
// - Each write step of the Catalogue job's Scene walk hands over the kept Scenes whose date has
//   come, with the page's own Scenes, so they arrive within the hour of their date; a later StashDB copy (the
//   Scene edited meanwhile) replaces the kept one, and a Scene StashDB deletes leaves the list.
// - The kept list is stored when the step is done, after Ether has taken its Scenes (`store`): a
//   step Ether refuses or one stopped partway is done again from its page, and finds the due Scenes
//   still kept. One Ether did not take (refused as an item, or too slow to write even alone), or
//   one the import limit left no room for, stays kept, and the next run of the job hands it over
//   again: not a later step of the same run, where one Ether cannot write would cost every page of
//   a walk the time of its failure (30 s for one too slow).
// - A Scene with a Local file is never kept back: the Owner has it.
// - The setting "List Scenes before their release date" (`showUpcoming`) turns this off, and the
//   next step of the Scene walk hands every kept Scene over. Turning it off again keeps back the Scenes written
//   from then on; one already listed stays until StashDB next changes it.

import type { Host, KvService } from "../host.ts";
import type { StashScene } from "../stashdb/client.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import { readJSON } from "../storage.ts";
import { readSettings } from "./scope.ts";

export const UPCOMING_KEY = "catalogue/upcoming";
export const SHOW_UPCOMING_SETTING = "showUpcoming";

/** The kept Scenes by id, each StashDB's latest copy. */
type Kept = Record<string, StashScene>;
/** Nothing else brings a kept Scene back on its day, so a list that cannot be read stops the write step. */
const keptScenes = kvRecords<Kept>(isKeyed, () => ({}), { dropEmpty: true });

/** Today in UTC, as StashDB writes a date (`YYYY-MM-DD`). */
export const todayOf = (nowMs: number) => new Date(nowMs).toISOString().slice(0, 10);

/**
 * Whether StashDB dates the Scene after `today`. A partial date (`2027`, `2027-01`) compares as
 * written: a year or month still to come is after today, the current one (a prefix of today) is not.
 */
export function isUpcoming(scene: Pick<StashScene, "release_date">, today: string): boolean {
  return (scene.release_date ?? "") > today;
}

/** Whether the Owner lists Scenes before their release date (off unless set). */
export async function readShowUpcoming(host: Host): Promise<boolean> {
  return (await readSettings(host))[SHOW_UPCOMING_SETTING] === true;
}

/** How a write step treats Scenes dated after today. */
export interface UpcomingRule {
  /** Today in UTC (`todayOf`). */
  today: string;
  /** The Owner lists Scenes before their release date: none is kept back. */
  showAll: boolean;
  /** A step of the Scene walk: kept Scenes whose date has come join its write (and its counts). */
  releaseDue: boolean;
  /** Kept Scenes whose date has come that this run of the job has already failed to write (`store`): not handed over again by it. */
  leftKept: readonly string[];
}

export interface UpcomingSplit {
  /** The page's Scenes to write now, with the kept ones whose date has come. */
  write: StashScene[];
  /** The page's Scenes kept back: to remove from Ether in case an earlier write listed them. */
  keptBack: string[];
  /**
   * Stores the kept list as the step leaves it, once Ether holds the step's Scenes and not before:
   * a step Ether refuses, or one stopped partway, is done again from its page, and a kept Scene
   * whose date has come is in no page, only here. `unwritten` names the Scenes of `write` Ether
   * does not hold after the step (refused as an item, too slow to write, or left no room by the
   * import limit): those that were kept stay kept, and are the answer, for the run to leave them
   * to the next one (`UpcomingRule.leftKept`). Stores only a list that changed.
   */
  store(unwritten: string[]): Promise<string[]>;
}

/**
 * Splits a write step's Scenes into those to write and those kept back: dated after `today`
 * (unless `showAll`, or the Scene has a Local file). The kept ones now due join the write on a
 * step of the Scene walk (`releaseDue`), and Scenes StashDB deleted leave the kept list. Stores
 * nothing itself: the caller does, after its write (`store`).
 */
export async function splitUpcoming(kv: KvService, upserts: StashScene[], deletes: string[], local: Set<string>, { today, showAll, releaseDue, leftKept }: UpcomingRule): Promise<UpcomingSplit> {
  const before = await keptScenes.read(kv, UPCOMING_KEY);
  const kept: Kept = { ...before };
  let changed = false;
  const write: StashScene[] = [];
  const keptBack: string[] = [];
  // The kept Scenes this step writes, each as the copy it writes: they leave the list with `store`.
  const leaving = new Map<string, StashScene>();
  for (const scene of upserts) {
    if (!showAll && !local.has(scene.id) && isUpcoming(scene, today)) {
      kept[scene.id] = scene;
      keptBack.push(scene.id);
      changed = true;
    } else {
      write.push(scene);
      if (scene.id in kept) leaving.set(scene.id, scene);
    }
  }
  for (const id of deletes) {
    if (id in kept) {
      delete kept[id];
      changed = true;
    }
  }
  for (const [id, scene] of releaseDue ? Object.entries(kept) : []) {
    if (keptBack.includes(id) || leaving.has(id) || leftKept.includes(id)) continue;
    if (showAll || !isUpcoming(scene, today)) {
      write.push(scene);
      leaving.set(id, scene);
    }
  }
  const store = async (unwritten: string[]) => {
    const missed = new Set(unwritten);
    const staying: string[] = [];
    for (const [id, scene] of leaving) {
      const stays = missed.has(id);
      if (stays) staying.push(id);
      if (stays && kept[id] === scene) continue;
      if (stays) kept[id] = scene;
      else delete kept[id];
      changed = true;
    }
    if (!changed) return staying;
    await keptScenes.change(kv, UPCOMING_KEY, () => kept);
    return staying;
  };
  return { write, keptBack, store };
}

/** How many Scenes are kept back now (Diagnostics). */
export async function upcomingCount(kv: Pick<KvService, "get">): Promise<number> {
  const kept = await readJSON<Kept>(kv, UPCOMING_KEY).catch(() => null);
  return kept ? Object.keys(kept).length : 0;
}
