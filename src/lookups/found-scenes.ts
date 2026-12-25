// A Viewer's Scene list (FindScenes) looked up on each Catalogue source within the request
// (`lookUpFoundScenes`): StashDB first (`stashdb/lookups.ts`: on every Scope but the whole), then
// ThePornDB (`theporndb/on-demand.ts`, with a StashDB Studio's or Performer's twin, or a StashDB
// Tag's paired ThePornDB Tags, beside it), so
// ThePornDB's keep finds StashDB's Scenes already held.

import type { Host } from "../host.ts";
import { lookUpFoundScenes, viewerAnswerBy, type FoundScenesAsked, type HeldDay } from "./lookups.ts";
import { trendingWord } from "../stash/scenes.ts";
import { stashDbLookups } from "../stashdb/lookups.ts";
import { thePornDBLookups } from "../theporndb/on-demand.ts";

/** Each source's lookups for a FindScenes: its search's words, the Studios and Performers its criteria name, and a Tag alone. Never throws. */
export function askForFoundScenes(
  host: Host,
  filter: { q?: string | null; page?: number | null; per_page?: number | null },
  criteria: Record<string, unknown>,
  answerBy = viewerAnswerBy(undefined, Date.now()),
  heldDay?: HeldDay,
  now = Date.now(),
): Promise<FoundScenesAsked> {
  // "trending" alone is a list's name, as the built-in saved filter sends it, not a word to look up:
  // that list is what is held of it (`catalogue/trending.ts`). Among other words it may be a title's.
  const { trending, rest } = trendingWord(filter.q ?? "");
  if (trending && rest === "") return Promise.resolve({ grew: false, total: null });
  return lookUpFoundScenes(host, [stashDbLookups, thePornDBLookups], filter, criteria, answerBy, now, heldDay);
}
