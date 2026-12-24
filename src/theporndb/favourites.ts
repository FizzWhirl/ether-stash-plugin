// Favourite ThePornDB Studios and Performers (#8): while any Viewer favours one, its whole ThePornDB
// history is walked into the Catalogue (`history.ts`); once none does, the walk stops and what it
// kept stays. Called after a Viewer stars or unstars a `tpdb-` Studio or Performer in StashFlow,
// or a StashDB Studio: with both keys, the same Studio on ThePornDB has its gaps walked
// (`history.ts`, `gap-fill.ts`), so Favouriting either covers both. A StashDB Performer's
// ThePornDB twins (`performer-pairs.ts`) are walked while it is favoured; a Favourite of a paired
// ThePornDB Performer is read as StashDB's (`stash/viewer-state.ts`). No walk is wanted while no
// ThePornDB token is saved (`wantHistory`): the sync's upkeep wants each Favourite's once one is
// (`upkeepFavouriteWalks`).

import { isThePornDbId, sourceOfId } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import { allFavourites } from "../stash/viewer-state.ts";
import { readApiKey } from "../stashdb/key.ts";
import { unwantHistory, walksWantedFor, wantHistory, type HistoryOf } from "./history.ts";
import { twinsOfPerformer } from "./performer-pair-store.ts";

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
 * A Performer starred or unstarred: every id that is them (`twinsOfPerformer`: a paired ThePornDB
 * Performer's StashDB one, a StashDB Performer's ThePornDB twins, one StashDB merged into another)
 * has its ThePornDB history walked while any Viewer favours any of those ids.
 */
async function performerFavouriteChanged(host: Host, id: string, now: number): Promise<void> {
  const ids = await twinsOfPerformer(host.kv, id);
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
 * The walks the Favourites want and those wanted that no Favourite holds any more: a Favourite
 * ThePornDB Studio's, a Favourite StashDB Studio's (its gaps on ThePornDB; with a StashDB key),
 * and the ThePornDB Performers that are a Favourite StashDB Performer (`twinsOfPerformer`).
 */
async function favouriteWalks(host: Host): Promise<{ want: HistoryOf[]; stop: HistoryOf[] }> {
  const favourites = await allFavourites(host.kv);
  const stashKey = (await readApiKey(host)) !== null;
  const want: HistoryOf[] = [];
  for (const id of favourites.studio) if (isThePornDbId(id) || (stashKey && sourceOfId(id) === "stashdb")) want.push({ kind: "studio", id: id.toLowerCase() });
  for (const id of favourites.performer) {
    if (sourceOfId(id) !== "stashdb") continue;
    for (const tpdb of (await twinsOfPerformer(host.kv, id)).filter(isThePornDbId)) want.push({ kind: "performer", id: tpdb.toLowerCase() });
  }
  const stop: HistoryOf[] = [];
  const studios = new Set([...favourites.studio].map((f) => f.toLowerCase()));
  for (const walk of await walksWantedFor(host, "studio", FAVOURITE)) if (!studios.has(walk.id.toLowerCase())) stop.push(walk);
  for (const walk of await walksWantedFor(host, "performer", FAVOURITE)) if (!favouredAmong(favourites.performer, await twinsOfPerformer(host.kv, walk.id))) stop.push(walk);
  return { want, stop };
}

/**
 * Whether the sync's upkeep has anything to do (`sync.ts` runs for it): a Favourite whose walk is
 * not wanted yet (one made before the ThePornDB token was saved, or a pairing made after the
 * star), or a walk wanted for a Favourite that is gone.
 */
export async function favouriteWalksDue(host: Host): Promise<boolean> {
  const { want, stop } = await favouriteWalks(host);
  if (stop.length > 0) return true;
  const wanted = new Set([...(await walksWantedFor(host, "studio", FAVOURITE)), ...(await walksWantedFor(host, "performer", FAVOURITE))].map((w) => `${w.kind}/${w.id.toLowerCase()}`));
  return want.some((w) => !wanted.has(`${w.kind}/${w.id}`));
}

/**
 * The sync's upkeep of Favourites' walks (`sync.ts`), each run: a Favourite ThePornDB Studio has
 * its history walked and a Favourite StashDB Studio its gaps on ThePornDB (a Favourite made before
 * the token was saved too); the ThePornDB Performers that are a Favourite StashDB Performer have
 * theirs walked (a pairing made after the star too); and a walk whose Favourite is gone (an unstar
 * while a run wanted it) stops.
 */
export async function upkeepFavouriteWalks(host: Host, now = Date.now()): Promise<void> {
  const { want } = await favouriteWalks(host);
  for (const walk of want) await wantHistory(host, walk, FAVOURITE, now);
  // Read again: a star taken back while the walks above were wanted is seen here, or by the next run.
  for (const walk of (await favouriteWalks(host)).stop) await unwantHistory(host, walk, FAVOURITE);
}
