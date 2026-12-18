// A ThePornDB Studio or Performer a Viewer opens in StashFlow (#7): answered from what kept Scenes
// name them (`theporndb/keep.ts`), never by asking ThePornDB while the Viewer waits, and their
// ThePornDB Scenes asked for in Background work (`theporndb/on-demand.ts`). StashDB's own answer
// these from StashDB (`directory.ts`).

import type { Host } from "../host.ts";
import { thePornDBNames } from "../theporndb/names.ts";
import { askThePornDB } from "../theporndb/on-demand.ts";

/**
 * StashFlow fails on a null `created_at` or `updated_at` (`Time!` in Stash); ThePornDB's are not
 * kept, so a fixed time stands in, the same on every answer.
 */
const KEPT_AT = "2000-01-01T00:00:00Z";

/** A ThePornDB Studio by its id, with its Scenes asked for; null when no kept Scene names it. */
export async function thePornDBStudio(host: Host, id: string, starred: string[]) {
  await askThePornDB(host, { kind: "studio", id });
  const name = (await thePornDBNames(host, "studio", [id])).get(id);
  return name ? { __typename: "Studio", id, name, created_at: KEPT_AT, updated_at: KEPT_AT, favorite: starred.includes(id) } : null;
}

/** A ThePornDB Performer by its id, with its Scenes asked for; null when no kept Scene names them. */
export async function thePornDBPerformer(host: Host, id: string, starred: string[]) {
  await askThePornDB(host, { kind: "performer", id });
  const name = (await thePornDBNames(host, "performer", [id])).get(id);
  return name ? { __typename: "Performer", id, name, created_at: KEPT_AT, updated_at: KEPT_AT, favorite: starred.includes(id) } : null;
}
