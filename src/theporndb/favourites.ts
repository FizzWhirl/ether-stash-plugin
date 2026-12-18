// Favourite ThePornDB Studios and Performers (#8): while any Viewer favours one, its whole ThePornDB
// history is walked into the Catalogue (`history.ts`); once none does, the walk stops and what it
// kept stays. Called after a Viewer stars or unstars a `tpdb-` Studio or Performer in StashFlow.

import { isThePornDbId } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import { allFavourites } from "../stash/viewer-state.ts";
import { unwantHistory, wantHistory } from "./history.ts";

/** A walk's reason while a Viewer favours it. */
export const FAVOURITE = "favourite";

/** After a star or unstar: walks this ThePornDB Studio's or Performer's history while any Viewer favours it. */
export async function favouriteHistoryChanged(host: Host, kind: "studio" | "performer", id: string, now = Date.now()): Promise<void> {
  if (!isThePornDbId(id)) return;
  const favoured = [...(await allFavourites(host.kv))[kind]].some((f) => f.toLowerCase() === id.toLowerCase());
  if (favoured) await wantHistory(host, { kind, id }, FAVOURITE, now);
  else await unwantHistory(host, { kind, id }, FAVOURITE);
}
