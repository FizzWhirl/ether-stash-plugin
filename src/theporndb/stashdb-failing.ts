// StashDB asked which ThePornDB Scenes it holds (`stashDbHolds`), when it may fail every time on one
// Studio's day (or on pairing one Studio) while it answers for the rest. Asked together, that one fails
// them all, so on a failure each Studio's day is asked about by itself, and the failing one's Scenes are
// left out of the Merge (`left-out.ts`) after its tries, with StashDB answering for another day.
//
// - **The Merge** (`merge.ts`) goes on without them; its next daily check asks again.
// - **A keep and the sync** (`holdsUnlessFailing`) then take them for Scenes StashDB does not hold: one shown
//   twice beats a day of new Scenes never imported. They stand among those the Merge left out, so it asks about each
//   again before a daily check, whatever its day, and Merges what StashDB turns out to hold.
// - **StashDB down** leaves nothing out: the error is thrown, and the caller waits.

import type { CatalogueSource } from "../catalogue/source.ts";
import type { Host } from "../host.ts";
import type { StashScene } from "../stashdb/client.ts";
import type { TaskStep } from "../work/task.ts";
import { stashDbBeside, stashDbHolds, type HowAsked, type StashDbHolds } from "./gap-fill.ts";
import { leaveOut, leftOut, resting, RETRY_MS, STASHDB_FAILING } from "./left-out.ts";

/** An id StashDB has nothing under. */
export const NO_ID = "00000000-0000-4000-8000-000000000000";
/** Asking this long, it goes on in a later step: a Studio's day StashDB never answers for takes a whole time-out. */
const LONG_MS = 30_000;

/** Whether StashDB answers for a Studio's day at all: one with no Scenes. */
async function answersADay(stashdb: CatalogueSource): Promise<boolean> {
  await stashdb.studioScenesOn!([{ studioId: NO_ID, date: "1990-01-01" }]);
  return true;
}

/** What StashDB said, day by day. */
export interface HoldsByDay {
  holds: StashDbHolds;
  /** Those left out, with why. */
  out: { scene: StashScene; why: unknown }[];
  /** Some are still being tried: the step that asks again, and why. */
  again?: { step: TaskStep; why: unknown };
}

/** The title and day a left-out Scene is known by (`mayBeTwin`), and how the Owner reads it. */
type Named = (scene: StashScene) => { title: string | null; again: Record<string, unknown> };

/**
 * StashDB's answer on these Scenes, without those of a Studio's day it always fails on. `known`: Scenes
 * left out lately, not asked about again. Throws while StashDB answers for nothing.
 */
export async function holdsByDay(host: Host, scenes: StashScene[], now: number, stashdb: CatalogueSource, how: HowAsked, named: Named, known: () => Promise<Set<string>> = async () => new Set()): Promise<HoldsByDay> {
  try {
    return { holds: await stashDbHolds(host, scenes, now, stashdb, how), out: [] };
  } catch (caught) {
    if (!STASHDB_FAILING.failedOnIt(caught)) throw caught;
    const startedAt = Date.now();
    const holds: StashDbHolds = { scenes: new Set(), matches: new Map(), studios: new Map(), unchecked: new Set() };
    const got: HoldsByDay = { holds, out: [] };
    const lately = await known();
    const days = new Map<string, StashScene[]>();
    for (const s of scenes) days.set(`${s.studio?.id} ${s.release_date}`, [...(days.get(`${s.studio?.id} ${s.release_date}`) ?? []), s]);
    for (const theirs of days.values()) {
      if (theirs.every((s) => lately.has(s.id))) {
        got.out.push(...theirs.map((scene) => ({ scene, why: caught })));
        continue;
      }
      if (Date.now() - startedAt > LONG_MS) {
        got.again ??= { step: { done: false, progress: "StashDB failed on some Scenes; asking about the others.", continueInMs: RETRY_MS }, why: caught };
        break;
      }
      let why: unknown = caught;
      if (days.size > 1) {
        try {
          const { scenes: held, matches, studios } = await stashDbHolds(host, theirs, now, stashdb, how);
          for (const id of held) holds.scenes.add(id);
          for (const [id, found] of matches) holds.matches.set(id, found);
          for (const [id, ids] of studios) holds.studios.set(id, ids);
          continue;
        } catch (failed) {
          why = failed;
        }
      }
      for (const scene of theirs) {
        const { title, again } = named(scene);
        // Counted by Studio: one of them may have hundreds of Scenes.
        const asked = { id: scene.id, what: `the Studio's day on StashDB of "${title ?? scene.id}"`, again, ...(scene.studio ? { group: scene.studio.id } : {}) };
        const step = await leaveOut(host, "merge", asked, why, now, () => (scene === theirs[0] ? answersADay(stashdb) : Promise.resolve(true)), STASHDB_FAILING);
        if (step === null) throw why;
        if (step === "out") got.out.push({ scene, why });
        else got.again ??= { step, why };
      }
    }
    return got;
  }
}

/**
 * `stashDbHolds` for a keep or the sync: Scenes of a Studio's day StashDB always fails on count as not
 * held, once left out. Throws, as `stashDbHolds` does, while they are still being tried or StashDB is down.
 */
export async function holdsUnlessFailing(host: Host, scenes: StashScene[], now: number, beside?: CatalogueSource | null): Promise<StashDbHolds> {
  const stashdb = beside === undefined ? await stashDbBeside(host) : beside;
  if (!stashdb) return stashDbHolds(host, scenes, now, null);
  const named: Named = (s) => ({ title: s.title, again: { ...(s.title ? { title: s.title } : {}), ...(s.release_date ? { day: s.release_date } : {}) } });
  // Left out within the day: the Merge asks about them daily, and the walk need not wait for StashDB to fail again.
  const got = await holdsByDay(host, scenes, now, stashdb, {}, named, async () => resting((await leftOut(host.kv, "merge")).filter((e) => e.group !== undefined), now));
  if (got.again) throw got.again.why;
  return got.holds;
}
