// The install's Catalogue sources (ADR-0008): StashDB's adapter with a StashDB key, ThePornDB's
// with a ThePornDB token, both with both. A Scene, Studio or Performer is asked of the source its
// id names (`sourceOfId`), so a caller holding an id never chooses: `scene(id)` reads a StashDB
// Scene from StashDB, a ThePornDB one from ThePornDB, and answers null for a source the install
// (or the caller) has not handed in, or a Local Scene.
//
// A caller that may only reach StashDB (a job whose StashDB client a test hands in) builds
// `catalogueSources({ stashdb })`; one that reads the install's keys calls `installSources`.
// ThePornDB's adapter is paced (`theporndb/client.ts`): its calls may throw `paced` or
// `cooling_down`, which a caller that reads Scene by Scene takes as "not now".

import type { Host } from "../host.ts";
import type { StashDB, StashScene } from "../stashdb/client.ts";
import { stashdbSource } from "../stashdb/source.ts";
import type { ThePornDB } from "../theporndb/client.ts";
import { readThePornDBKey, thePornDBFor } from "../theporndb/key.ts";
import { keptListOf } from "../theporndb/keep.ts";
import { kvIds, memoryIds, thePornDBSource, type ThePornDBIds, type ThePornDBSourceOptions } from "../theporndb/source.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { sourceOfId } from "./scene-id.ts";
import type { CatalogueSource } from "./source.ts";

export interface CatalogueSources {
  /** Every source handed in: StashDB's first, the Catalogue of record when both are. */
  readonly list: CatalogueSource[];
  readonly stashdb: CatalogueSource | null;
  readonly theporndb: CatalogueSource | null;
  /** The source an id names, when it was handed in. */
  forId(id: string): CatalogueSource | null;
  /** One Scene by id from its own source; null when unknown, a Local Scene, or its source is absent. */
  scene(id: string): Promise<StashScene | null>;
}

export function catalogueSources(parts: { stashdb?: StashDB | null; theporndb?: ThePornDB | null; ids?: ThePornDBIds; listOf?: ThePornDBSourceOptions["listOf"] }): CatalogueSources {
  const stashdb = parts.stashdb ? stashdbSource(parts.stashdb) : null;
  const theporndb = parts.theporndb ? thePornDBSource(parts.theporndb, parts.ids ?? memoryIds(), { listOf: parts.listOf }) : null;
  const forId = (id: string) => {
    const source = sourceOfId(id);
    return source === "stashdb" ? stashdb : source === "theporndb" ? theporndb : null;
  };
  return {
    list: [stashdb, theporndb].filter((s): s is CatalogueSource => s !== null),
    stashdb,
    theporndb,
    forId,
    scene: (id) => forId(id)?.scene(id) ?? Promise.resolve(null),
  };
}

/**
 * The sources the install's saved keys give; a StashDB client handed in (tests) stands for StashDB's
 * key, and `stashdb: null` for none. `listOf`: ThePornDB's list of a Scene the Catalogue does not hold.
 */
export async function installSources(host: Host, given: { stashdb?: StashDB | null; listOf?: ThePornDBSourceOptions["listOf"] } = {}): Promise<CatalogueSources> {
  const stashKey = given.stashdb !== undefined ? null : await readApiKey(host);
  const tpdbKey = await readThePornDBKey(host);
  return catalogueSources({
    stashdb: given.stashdb ?? (stashKey ? stashdbFor(host, stashKey) : null),
    theporndb: tpdbKey ? thePornDBFor(host, tpdbKey) : null,
    ids: kvIds(host.kv),
    // A kept JAV title or movie is read by id from its own list (`listOfItem`).
    listOf: given.listOf ?? ((id) => keptListOf(host, id)),
  });
}
