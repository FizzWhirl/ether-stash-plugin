// When the Owner last let more in: a Tag, Studio or gender no longer left out, creator sites no
// longer Off, JAV titles, movies or upcoming Scenes switched on. A lookup's stored answer
// (`lookups.ts`, kept a day) was made without those Scenes, so one asked before that is asked afresh.
//
// Written by a settings save, before Ether stores it, as the Scope's is (`scope/removal.ts`,
// `noteScopeBeforeSave`). A choice that lets less in stands: what is held is all it can show.

import { filtersIn, mayKeepMore, withoutScopeDate } from "../catalogue/filters.ts";
import { readSettings } from "../catalogue/scope.ts";
import { SHOW_UPCOMING_SETTING } from "../catalogue/upcoming.ts";
import type { Host } from "../host.ts";
import { CREATOR_SITES_SETTING } from "../theporndb/keep.ts";
import { JAV_SETTING, MOVIES_SETTING } from "../theporndb/jav-movies.ts";

export const WIDENED_AT_KEY = "lookups/widened-at";

/** Whether a lookup may keep a Scene under `now` that it left out under `before`. */
function letsMoreIn(before: Record<string, unknown>, now: Record<string, unknown>): boolean {
  const switchedOn = (key: string) => now[key] === true && before[key] !== true;
  return (
    // A lookup keeps Scenes of any date, so the Scope's lets nothing in or out of it.
    mayKeepMore(withoutScopeDate(filtersIn(before)), withoutScopeDate(filtersIn(now))) ||
    (before[CREATOR_SITES_SETTING] === "false" && now[CREATOR_SITES_SETTING] !== "false") ||
    [JAV_SETTING, MOVIES_SETTING, SHOW_UPCOMING_SETTING].some(switchedOn)
  );
}

/** A settings save, before Ether stores it. Never throws: a save never fails for it. */
export async function noteWidenedBeforeSave(host: Host, incoming: Record<string, unknown>): Promise<void> {
  try {
    if (letsMoreIn(await readSettings(host), incoming)) await host.kv.put(WIDENED_AT_KEY, String(Date.now()));
  } catch {
    // Storage or settings failing: the stored answers stand for their day.
  }
}

/** When the Owner last let more in (ms); 0 when never, or not known. */
export const widenedAt = async (host: Host): Promise<number> => Number(await Promise.resolve(host.kv.get(WIDENED_AT_KEY)).catch(() => null)) || 0;
