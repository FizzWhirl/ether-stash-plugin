// Scenes the Scene index lists and Ether does not hold, fetched by id from the source that has them
// and kept, for a Viewer's page (`stash/index-list.ts`) and for the one after it (`fetch-ahead.ts`).
//
// StashDB answers them with `findScene` under aliases, `SCENES_BY_ID` a request (`scenesById`), the
// requests sent side by side. ThePornDB's come the same way with its walk (#224): its GraphQL takes
// `findScene(id:)` under up to 100 aliases (docs/scene-index/spec.md, "Measured").

import { readFilters } from "../catalogue/filters.ts";
import { withoutScopeDate } from "../catalogue/keep-stashdb.ts";
import { maybeStored } from "../catalogue/index-held.ts";
import { sourceOfId } from "../catalogue/scene-id.ts";
import { writeScenes } from "../catalogue/write-scenes.ts";
import type { Host } from "../host.ts";
import { askTogether, inGroups } from "../http-many.ts";
import { noteLookedUp } from "../scope/seen.ts";
import { noteNamesOf } from "../stash/known-names.ts";
import { SCENES_BY_ID, type StashDB, type StashScene } from "../stashdb/client.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { boundedBy } from "./lookups.ts";

/** The Scenes of these ids as their source gives them now, null for one it no longer has; an id it did not answer by `until` is absent. */
export async function fetchById(host: Host, ids: string[], until: number, given?: StashDB): Promise<Map<string, StashScene | null>> {
  const out = new Map<string, StashScene | null>();
  const asked = ids.filter((id) => sourceOfId(id) === "stashdb");
  if (asked.length === 0) return out;
  try {
    const key = given ? null : await readApiKey(host);
    const db = given ?? (key ? stashdbFor(boundedBy(host, until), key) : null);
    if (!db?.scenesById) return out;
    await askTogether(
      inGroups(asked, SCENES_BY_ID),
      (group) => db.scenesById!(group),
      (group, scenes) => group.forEach((id, i) => out.set(id, scenes[i] && !scenes[i]!.deleted ? scenes[i]! : null)),
    );
  } catch {
    // Its key cannot be read now: as if it did not answer.
  }
  return out;
}

/**
 * Keeps these Scenes as looked up today. What to import is not asked: the list that names them was
 * asked with it, and it lists a Scene the Viewer touched whatever it says. Throws when Ether writes nothing.
 */
export async function keepFetched(host: Host, scenes: StashScene[], now: number): Promise<void> {
  if (scenes.length === 0) return;
  const written = await writeScenes(host, scenes, { filters: withoutScopeDate(await readFilters(host)), stored: await maybeStored(host, scenes.map((s) => s.id)) });
  await noteNamesOf(host, scenes, now);
  await noteLookedUp(host, written.map((i) => i.id), now);
}
