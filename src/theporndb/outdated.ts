// The held ThePornDB Scenes whose items have an older Studio or day than ThePornDB gives them now
// (`theporndb/merge/outdated`). A Scene StashDB holds is not kept again when ThePornDB changes it, so its
// item stays as it was, and the Merge run, which reads items first (`merge.ts`, "Whom the run asks
// about"), would take it for one that could have no twin. ThePornDB's sync and its days' walk note it here, and the run
// asks about every one noted. A note goes once the item is right: ThePornDB changed back, one of them kept
// the Scene again, or the Scene was removed or Merged.
//
// One key, read and written back: they and the removal may step at once, and one could lose the
// other's note. The run's look by title (`merge.ts`) is there for a Scene nobody noted.

import { THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import type { Host, KindItemInput, KvService } from "../host.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import type { StashScene } from "../stashdb/client.ts";
import { keptThePornDBItem } from "./keep.ts";

const OUTDATED_KEY = "theporndb/merge/outdated";
/** By id: the Merge run that last asked about it (`Pass.startedAt`), `NOT_ASKED` when none has since it was noted. */
const kept = kvRecords<Record<string, number>>(isKeyed, () => ({}));
const NOT_ASKED = 0;

/** The Scenes noted, by id. */
export const outdatedScenes = (kv: Pick<KvService, "get">): Promise<Record<string, number>> => kept.read(kv, OUTDATED_KEY);

/** Whether the item has the Studio and day ThePornDB's Scene has; one with neither Studio nor day is asked about as it is. */
function agrees(item: KindItemInput, scene: StashScene): boolean {
  const { date, stash } = (item.hints ?? {}) as { date?: string | null; stash?: { studio?: { id: string } | null } };
  return !date || !stash?.studio || (date === scene.release_date && stash.studio.id === scene.studio?.id);
}

/** Set these notes, and drop those given null. */
async function write(kv: KvService, notes: Map<string, number | null>): Promise<void> {
  if (notes.size === 0) return;
  await kept.change(kv, OUTDATED_KEY, (had) => {
    const next = { ...had };
    for (const [id, note] of notes) {
      if (note === null) delete next[id];
      else next[id] = note;
    }
    return Object.keys({ ...had, ...next }).every((id) => had[id] === next[id]) ? null : next;
  });
}

/** Held ThePornDB Scenes the sync or a day's walk fetched, `written` those kept again: the others are noted while their items are out of date. */
export async function noteOutdated(host: Host, scenes: StashScene[], written: { id: string }[]): Promise<void> {
  const notes = new Map<string, number | null>(written.map((i) => [i.id, null]));
  for (const scene of scenes) {
    if (notes.has(scene.id)) continue;
    const item = await keptThePornDBItem(host, scene.id);
    notes.set(scene.id, item && !agrees(item, scene) ? NOT_ASKED : null);
  }
  await write(host.kv, notes);
}

/** The Merge run `run` asked ThePornDB about a held Scene; `scene` null when ThePornDB has none. */
export async function askedAboutOutdated(kv: KvService, run: number, item: KindItemInput, scene: StashScene | null): Promise<void> {
  if (scene && !agrees(item, scene)) return write(kv, new Map([[item.id, run]]));
  if (scene) return write(kv, new Map([[item.id, null]]));
  if ((await outdatedScenes(kv))[item.id] !== undefined) await write(kv, new Map([[item.id, run]]));
}

/** These Scenes are no longer held, or are Merged. */
export async function forgetOutdated(kv: KvService, ids: string[]): Promise<void> {
  await write(kv, new Map(ids.filter((id) => id.startsWith(THEPORNDB_PREFIX)).map((id) => [id, null])));
}
