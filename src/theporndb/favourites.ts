// Favourite ThePornDB Studios and Performers (#8): while any Viewer favours one, its whole ThePornDB
// history is walked into the Catalogue (`history.ts`); once none does, the walk stops and what it
// kept stays. Called after a Viewer stars or unstars a `tpdb-` Studio or Performer in StashFlow,
// or a StashDB Studio: with both keys, the same Studio on ThePornDB has its gaps walked
// (`history.ts`, `gap-fill.ts`), so Favouriting either covers both. A StashDB Performer's
// ThePornDB twins (`performer-pairs.ts`) are walked while it is favoured; a Favourite of a paired
// ThePornDB Performer is read as StashDB's (`stash/viewer-state.ts`).

import { isThePornDbId, sourceOfId } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import { allFavourites } from "../stash/viewer-state.ts";
import { unwantHistory, walksWantedFor, wantHistory } from "./history.ts";
import { performerTwins } from "./performer-pair-store.ts";

/** A walk's reason while a Viewer favours it. */
export const FAVOURITE = "favourite";

/**
 * After a star or unstar: walks this ThePornDB Studio's history or a StashDB Studio's ThePornDB
 * gaps while any Viewer favours it; for a Performer, the history of every ThePornDB Performer that
 * is them (`performerFavouriteChanged`).
 */
export async function favouriteHistoryChanged(host: Host, kind: "studio" | "performer", id: string, now = Date.now()): Promise<void> {
  if (kind === "performer") return performerFavouriteChanged(host, id, now);
  if (!isThePornDbId(id) && sourceOfId(id) !== "stashdb") return;
  const favoured = [...(await allFavourites(host.kv)).studio].some((f) => f.toLowerCase() === id.toLowerCase());
  if (favoured) await wantHistory(host, { kind, id }, FAVOURITE, now);
  else await unwantHistory(host, { kind, id }, FAVOURITE);
}

/**
 * A Performer starred or unstarred: every id that is them (`performerTwins`: a paired ThePornDB
 * Performer's StashDB one, a StashDB Performer's ThePornDB twins, one StashDB merged into another)
 * has its ThePornDB history walked while any Viewer favours any of those ids.
 */
async function performerFavouriteChanged(host: Host, id: string, now: number): Promise<void> {
  const ids = await performerTwins(host.kv, [id]);
  const walked = ids.filter(isThePornDbId);
  if (walked.length === 0) return;
  const favoured = favouredAmong((await allFavourites(host.kv)).performer, ids);
  for (const tpdb of walked) {
    if (favoured) await wantHistory(host, { kind: "performer", id: tpdb }, FAVOURITE, now);
    else await unwantHistory(host, { kind: "performer", id: tpdb }, FAVOURITE);
  }
}

const favouredAmong = (favourites: Set<string>, ids: string[]) => {
  const all = new Set([...favourites].map((f) => f.toLowerCase()));
  return ids.some((i) => all.has(i.toLowerCase()));
};

/**
 * The sync's upkeep of Performer Favourites' walks (`sync.ts`), each run: the ThePornDB Performers
 * that are a Favourite StashDB Performer have their histories walked (a pairing made after the star
 * too), and a Performer's walk whose Favourite is gone (an unstar while a run wanted it) stops.
 */
export async function upkeepFavouritePerformerWalks(host: Host, now = Date.now()): Promise<void> {
  const favourites = (await allFavourites(host.kv)).performer;
  for (const id of favourites) {
    if (sourceOfId(id) !== "stashdb") continue;
    for (const tpdb of (await performerTwins(host.kv, [id])).filter(isThePornDbId)) await wantHistory(host, { kind: "performer", id: tpdb }, FAVOURITE, now);
  }
  // Read again: a star taken back while the walks above were wanted is seen here, or by the next run.
  const still = (await allFavourites(host.kv)).performer;
  for (const walk of await walksWantedFor(host, "performer", FAVOURITE)) {
    if (!favouredAmong(still, await performerTwins(host.kv, [walk.id]))) await unwantHistory(host, walk, FAVOURITE);
  }
}
