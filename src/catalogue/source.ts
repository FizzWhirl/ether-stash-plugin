// A Catalogue source: what the Catalogue, the recent-release feed, Favourites work and Local files
// ask of StashDB or ThePornDB for Scenes (ADR-0008, spec "A source seam").
//
// **One interface, one adapter per source.** StashDB's is `src/stashdb/source.ts`, ThePornDB's
// `src/theporndb/source.ts`; an install's are chosen by id in `sources.ts`. Both answer `StashScene`-shaped records, so matching reads the same Scene facts
// (`matching/facts.ts`) whichever source a Scene came from. What only StashDB has (its edits, its
// trending list, its Performer, Studio and Tag directory for StashFlow, the import scope's
// filters) stays on the StashDB client.
//
// **An id names its source** (`sourceOfId`): an adapter answers only its own ids, so a ThePornDB id
// is never asked of StashDB, nor a StashDB one of ThePornDB.

import type { FingerprintQuery, NamedPerformer, ScenePage, SceneScope, StashScene, WordStudio } from "../stashdb/client.ts";

export type CatalogueSourceName = "stashdb" | "theporndb";

export interface CatalogueSource {
  readonly name: CatalogueSourceName;
  /** Whether a Scene, Performer, Studio or Tag id is this source's own (`scene-id.ts`). */
  owns(id: string): boolean;
  /**
   * The Scenes released on `date` (`YYYY-MM-DD`) with any of these Performers (this source's ids),
   * newest first, at most `perPage`: a release name's date and lead Performer (`playback/feed.ts`,
   * `local/identify.ts`). Absent where the source cannot ask by date and Performer.
   */
  scenesOn?(date: string, performerIds: string[], perPage: number): Promise<StashScene[]>;
  /** The ids of Performers known exactly by `name` (their name or an alias, any case). */
  performersNamed(name: string): Promise<string[]>;
  /**
   * One page of a Studio's Scenes, its child Studios' too, oldest created first (an order an edit
   * does not change, so a walk across calls reads each once). Pages start at 1. Deleted Scenes left out.
   */
  studioScenes(studioId: string, page: number, perPage: number): Promise<ScenePage>;
  /** One page of a Performer's Scenes, as `studioScenes`. */
  performerScenes(performerId: string, page: number, perPage: number): Promise<ScenePage>;
  /** One Scene by id, a deleted one too (`deleted: true`); null when unknown or another source's id. */
  scene(id: string): Promise<StashScene | null>;
  /**
   * One Scene by the source's own number for it (ThePornDB's `_id`, which a Hint provider's
   * catalogue names it by: `porndb:<number>`); null when unknown. Absent where a source has none.
   */
  sceneByNumber?(n: number): Promise<StashScene | null>;
  /** The source's own Scene search for `term`, best first, at most `perPage`. May include deleted Scenes. */
  search(term: string, perPage: number): Promise<StashScene[]>;
  /**
   * The Scenes holding any of each file's hashes (a pHash, an oshash): one list per file, in
   * order, each Scene's fingerprints with their hash, algorithm and duration (`local/fingerprint.ts`).
   */
  scenesByHashes(files: FingerprintQuery[][]): Promise<StashScene[][]>;
  /**
   * One page of the Scenes changed since `since` (ISO), most recently changed first, within the
   * import `scope` where the source can filter by it. A page may run past `since`: the caller
   * stops at the first Scene changed before it. Pages start at 1.
   */
  changesSince(since: string, page: number, perPage: number, scope?: SceneScope): Promise<ScenePage>;
  /** Studios a Local file name's words may name: by name, alias, parent's name or web address. */
  studiosByWord?(text: string): Promise<WordStudio[]>;
  /** Studios that may be the one another source names `name` at `url` (StashDB's `studiosLike`): ThePornDB's Studios paired. */
  studiosLike?(name: string, url?: string | null, fits?: (s: WordStudio) => boolean): Promise<WordStudio[]>;
  /** Performers whose name or an alias holds `name`, with their birthday and web addresses: who a ThePornDB Performer may be. */
  performersByName?(name: string): Promise<NamedPerformer[]>;
  /** Performers by id, in order, saying whether deleted or merged (null: unknown): whom a ThePornDB Performer's StashDB link names, and a pairing's upkeep. */
  performersById?(ids: string[]): Promise<(NamedPerformer | null)[]>;
  /** These Studios' Scenes dated from two days before `date` on, oldest first, at most `perPage`. */
  studioScenesNear?(date: string, studioIds: string[], perPage: number): Promise<StashScene[]>;
  /** One page of these Studios' Scenes dated `date` or later, oldest first; pages start at 1. */
  studioScenesFrom?(date: string, studioIds: string[], page: number, perPage: number): Promise<ScenePage>;
}
