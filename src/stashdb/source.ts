// StashDB as a Catalogue source (`catalogue/source.ts`): the client's Scene queries under the
// interface's names. A ThePornDB or Local Scene id is never sent to StashDB.
//
// Each call reads the client's method when made, not when the adapter is built, so a test that
// swaps a method on its fake after handing it over is still heard.

import { sourceOfId } from "../catalogue/scene-id.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import type { StashDB } from "./client.ts";

/** Performers asked of StashDB for one name: the exact one is near the top of a name search. */
const NAMED_PERFORMERS = 10;

const owns = (id: string) => sourceOfId(id) === "stashdb";

export function stashdbSource(db: StashDB): CatalogueSource {
  const source: CatalogueSource = {
    name: "stashdb",
    owns,
    async performersNamed(name) {
      const key = name.toLowerCase();
      const { performers } = await db.performers({ name, page: 1, per_page: NAMED_PERFORMERS, sort: "NAME", direction: "ASC" });
      return performers.filter((p) => [p.name, ...(p.aliases ?? [])].some((n) => n.toLowerCase() === key)).map((p) => p.id);
    },
    studioScenes: (id, page, perPage) => (owns(id) ? db.scenesByCreated(page, perPage, { by: "parentStudio", id }) : Promise.resolve({ count: 0, scenes: [] })),
    performerScenes: (id, page, perPage) => (owns(id) ? db.scenesByCreated(page, perPage, { by: "performers", ids: [id] }) : Promise.resolve({ count: 0, scenes: [] })),
    scene: (id) => (owns(id) ? db.scene(id) : Promise.resolve(null)),
    search: (term, perPage) => db.searchScenes(term, perPage),
    scenesByHashes: (files) => db.scenesByFingerprints(files),
    // StashDB cannot ask by time: newest updated first, and the caller stops at `since`.
    changesSince: (_since, page, perPage, scope) => db.scenesByUpdated(page, perPage, undefined, scope),
  };
  // The client's optional queries stay optional: a caller that finds one missing skips its step.
  if (db.scenesOn) {
    source.scenesOn = (date, performerIds, perPage) => {
      const ids = performerIds.filter(owns);
      return ids.length > 0 ? db.scenesOn!(date, ids, perPage) : Promise.resolve([]);
    };
  }
  if (db.studioScenesFrom) {
    source.studioScenesFrom = (date, studioIds, page, perPage) => {
      const ids = studioIds.filter(owns);
      return ids.length > 0 ? db.studioScenesFrom!(date, ids, page, perPage) : Promise.resolve({ count: 0, scenes: [] });
    };
  }
  if (db.studiosByWord) source.studiosByWord = (text) => db.studiosByWord!(text);
  if (db.studiosLike) source.studiosLike = (name, url, fits) => db.studiosLike!(name, url, fits);
  if (db.performersByName) source.performersByName = (name) => db.performersByName!(name);
  if (db.performersById) source.performersById = (ids) => db.performersById!(ids.filter(owns));
  if (db.studioScenesNear) {
    source.studioScenesNear = (date, studioIds, perPage) => {
      const ids = studioIds.filter(owns);
      return ids.length > 0 ? db.studioScenesNear!(date, ids, perPage) : Promise.resolve([]);
    };
  }
  return source;
}
