// A Scene's, Performer's, Studio's or Tag's `stash_ids` as StashFlow reads them: the stash-box
// endpoint it is from and its id there. The add-on's id names its source (`scene-id.ts`): a bare
// UUID is StashDB's, `tpdb-<uuid>` ThePornDB's (its stash-box address, with the bare UUID), a
// Local Scene's none.

import { isStashDbId, isThePornDbId, sourceOfId, THEPORNDB_PREFIX, thePornDbId } from "../catalogue/scene-id.ts";
import { STASHDB_URL } from "../stashdb/client.ts";

/** ThePornDB's stash-box endpoint, as Stash names it in a `StashID`. */
export const THEPORNDB_URL = "https://theporndb.net/graphql";

export interface StashId {
  endpoint: string;
  stash_id: string;
}

/** The `StashID` an id of the add-on's is at its source; null for a Local Scene's or an unknown shape. */
export function stashIdOf(id: string): StashId | null {
  if (isThePornDbId(id)) return { endpoint: THEPORNDB_URL, stash_id: id.slice(THEPORNDB_PREFIX.length).toLowerCase() };
  if (isStashDbId(id)) return { endpoint: STASHDB_URL, stash_id: id };
  return null;
}

/**
 * The add-on's id for a `stash_id` at `endpoint` (none: StashDB's, as StashFlow sends it), or null
 * when the endpoint is no source of the add-on's. A `tpdb-` or `local-` id is never StashDB's.
 */
export function idAtEndpoint(endpoint: string | null | undefined, stashId: string): string | null {
  if (!endpoint || endpoint === STASHDB_URL) return sourceOfId(stashId) === "stashdb" ? stashId : null;
  if (endpoint === THEPORNDB_URL) return sourceOfId(stashId) === "theporndb" ? stashId.toLowerCase() : thePornDbId(stashId);
  return null;
}
