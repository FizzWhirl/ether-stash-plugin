// Scenes the Scene index lists and Ether does not hold, fetched by id from the source that has them
// and kept, for a Viewer's page (`stash/index-list.ts`) and for the one after it (`fetch-ahead.ts`).
//
// - **StashDB** answers them with `findScene` under aliases, `SCENES_BY_ID` a request (`scenesById`), the
//   requests sent side by side.
// - **ThePornDB** answers `GRAPH_SCENES` in one request (`theporndb/scenes-by-id.ts`), at a Viewer's place in its pace
//   (`viewerThePornDB`), sent with StashDB's first in one round.
//
// A ThePornDB Scene the index lists is kept as it is: it asked StashDB nothing when it was indexed
// either, and one that is surely StashDB's too is not listed (`index/twins.ts`) or is Merged later
// (`theporndb/merge.ts`). So a page costs no check of each Scene with StashDB, as a lookup's does.

import { readFilters } from "../catalogue/filters.ts";
import { stashdbOn } from "../catalogue/integration.ts";
import { withoutScopeDate } from "../catalogue/keep-stashdb.ts";
import { maybeStored } from "../catalogue/index-held.ts";
import { sourceOfId, thePornDbId, thePornDBUuidOf } from "../catalogue/scene-id.ts";
import { writeScenes } from "../catalogue/write-scenes.ts";
import type { Host } from "../host.ts";
import { askTogether, inGroups, takingAlong } from "../http-many.ts";
import { noteLookedUp } from "../scope/seen.ts";
import { noteNamesOf } from "../stash/known-names.ts";
import { SCENES_BY_ID, type StashDB, type StashScene } from "../stashdb/client.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { siteDirectory } from "../theporndb/index-studios.ts";
import { withKnownPairs } from "../theporndb/index-walk.ts";
import { noteThePornDBHeld } from "../theporndb/keep.ts";
import { readThePornDBKey, thePornDBFor, thePornDBOn } from "../theporndb/key.ts";
import { mergedInto } from "../theporndb/merged.ts";
import { viewerThePornDB } from "../theporndb/on-demand.ts";
import { GRAPH_SCENES, graphScenes, sceneFromGraph } from "../theporndb/scenes-by-id.ts";
import { withKnownStashDbTags } from "../theporndb/tags.ts";
import { boundedBy, withHttp } from "./lookups.ts";

type ById = Map<string, StashScene | null>;
const none = (ids: string[]): ById => new Map(ids.map((id) => [id, null]));

/** The Scenes of these ids as their source gives them now, null for one it no longer has, or whose source is asked nothing now (`heldOnlySources`); an id it did not answer by `until` is absent. Never throws. */
export async function fetchById(host: Host, ids: string[], until: number, given?: StashDB): Promise<ById> {
  const [ours, theirs] = [ids.filter((id) => sourceOfId(id) === "stashdb"), ids.filter((id) => sourceOfId(id) === "theporndb")];
  if (theirs.length === 0) return fromStashDB(host, ours, until, given);
  if (ours.length === 0) return fromThePornDB(host, theirs, until);
  const along = takingAlong(host.http);
  const asked = fromThePornDB(withHttp(host, { ...host.http, fetch: along.fetch }), theirs, until);
  await Promise.race([along.given, asked]);
  const found = await fromStashDB(withHttp(host, along.http), ours, until, given);
  await along.send();
  return new Map([...found, ...(await asked)]);
}

async function fromStashDB(host: Host, asked: string[], until: number, given?: StashDB): Promise<ById> {
  const out: ById = new Map();
  if (asked.length === 0) return out;
  try {
    const key = given || !(await stashdbOn(host)) ? null : await readApiKey(host);
    const db = given ?? (key ? stashdbFor(boundedBy(host, until), key) : null);
    if (!db) return none(asked);
    if (!db.scenesById) return out;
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

async function fromThePornDB(host: Host, asked: string[], until: number): Promise<ById> {
  const out: ById = new Map();
  try {
    const key = await readThePornDBKey(host);
    if (!key || !(await thePornDBOn(host))) return none(asked);
    const tpdb = viewerThePornDB(thePornDBFor(host, key), until);
    const directory = siteDirectory(host);
    for (const group of inGroups(asked, GRAPH_SCENES)) {
      const { found, gone, failed } = await graphScenes(tpdb, group.map(thePornDBUuidOf), { whole: true });
      for (const s of found) {
        const site = s.studio && (await directory(s.studio.id));
        out.set(thePornDbId(s.id), sceneFromGraph(s, site && site !== "creators" ? site : null));
      }
      // One it alone fails on is passed over as well: it may fail every time.
      for (const uuid of [...gone, ...failed]) out.set(thePornDbId(uuid), null);
    }
  } catch {
    // Paced, cooling down, slow or failing: the rest are not answered.
  }
  return out;
}

/**
 * Keeps these Scenes as looked up today. What to import is not asked: the list that names them was
 * asked with it, and it lists a Scene the Viewer touched whatever it says. Throws when Ether writes nothing.
 */
export async function keepFetched(host: Host, scenes: StashScene[], now: number): Promise<void> {
  if (scenes.length === 0) return;
  const [ours, given] = [scenes.filter((s) => sourceOfId(s.id) !== "theporndb"), scenes.filter((s) => sourceOfId(s.id) === "theporndb")];
  // One Merged since the list was cut is never written again.
  const merged = given.length > 0 ? await mergedInto(host.kv, given.map((s) => s.id)) : new Map<string, string>();
  const theirs = given.filter((s) => !merged.has(s.id.toLowerCase()));
  const written = await writeScenes(host, [...ours, ...(await withKnownPairs(host, await withKnownStashDbTags(host, theirs)))], {
    filters: withoutScopeDate(await readFilters(host)),
    stored: await maybeStored(host, scenes.map((s) => s.id)),
  });
  const ids = new Set(written.map((i) => i.id));
  await noteNamesOf(host, ours, now);
  if (theirs.some((s) => ids.has(s.id))) await noteThePornDBHeld(host, theirs.filter((s) => ids.has(s.id)));
  await noteLookedUp(host, [...ids], now);
}
