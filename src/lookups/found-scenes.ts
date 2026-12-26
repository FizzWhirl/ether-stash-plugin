// A Viewer's Scene list (FindScenes) looked up on each Catalogue source within the request
// (`lookUpFoundScenes`): StashDB first (`stashdb/lookups.ts`: on every Scope but the whole), then
// ThePornDB (`theporndb/on-demand.ts`, with a StashDB Studio's or Performer's twin, or a StashDB
// Tag's paired ThePornDB Tags, beside it), so
// ThePornDB's keep finds StashDB's Scenes already held.
//
// **A list answered from the Scene index** (`stash/index-list.ts`) asks StashDB nothing, whose every Scene
// is in it, and ThePornDB only for what the index lacks of the list (`thePornDBBesideIndex`): while its walk is not
// finished, any search or page; after that what the walk leaves out (`theporndb/index-walk.ts`), when the Owner
// keeps it: creator sites' Scenes, and for a search JAV titles and movies. A Studio the walk read whole is not asked for.

import type { Host } from "../host.ts";
import { sourceOfId, thePornDBUuidOf } from "../catalogue/scene-id.ts";
import { idsOf } from "../stash/criteria.ts";
import { trendingWord } from "../stash/scenes.ts";
import { stashDbLookups } from "../stashdb/lookups.ts";
import { siteDirectory } from "../theporndb/index-studios.ts";
import { thePornDBWalked } from "../theporndb/index-state.ts";
import { listsKept } from "../theporndb/jav-movies.ts";
import { readCreatorSites } from "../theporndb/keep.ts";
import { readThePornDBKey, thePornDBOn } from "../theporndb/key.ts";
import { thePornDBLookups } from "../theporndb/on-demand.ts";
import { thePornDBTwinOf } from "../theporndb/stashdb-lists.ts";
import { leaveFoundScenes, lookUpFoundScenes, viewerAnswerBy, type FoundScenesAsked, type Held, type LookupAdapter } from "./lookups.ts";

/** Each source's lookups for a FindScenes: its search's words, the Studios and Performers its criteria name, and a Tag alone. Never throws. */
export function askForFoundScenes(
  host: Host,
  filter: { q?: string | null; page?: number | null; per_page?: number | null },
  criteria: Record<string, unknown>,
  answerBy = viewerAnswerBy(undefined, Date.now()),
  held?: Held,
  now = Date.now(),
): Promise<FoundScenesAsked> {
  // "trending" alone is a list's name, as the built-in saved filter sends it, not a word to look up:
  // that list is what is held of it (`catalogue/trending.ts`). Among other words it may be a title's.
  const { trending, rest } = trendingWord(filter.q ?? "");
  if (trending && rest === "") return Promise.resolve({ grew: false, total: null });
  return lookUpFoundScenes(host, [stashDbLookups, thePornDBLookups], filter, criteria, answerBy, now, held);
}

/** ThePornDB, asked for a list answered from the Scene index. */
export interface BesideIndex {
  /** Within the answer, for a page the index does not fill. */
  now(answerBy: number, held: Held): Promise<FoundScenesAsked>;
  /** By Background work, for one it does. */
  later(): Promise<void>;
}

/** ThePornDB for what the Scene index may lack of this list; null when it lacks none, or ThePornDB is not asked. Never throws. */
export async function thePornDBBesideIndex(host: Host, filter: { q?: string | null; page?: number | null; per_page?: number | null }, criteria: Record<string, unknown>): Promise<BesideIndex | null> {
  try {
    const { trending, rest } = trendingWord(filter.q ?? "");
    if ((trending && rest === "") || !(await readThePornDBKey(host)) || !(await thePornDBOn(host))) return null;
    let adapter: LookupAdapter = thePornDBLookups;
    if (await thePornDBWalked(host)) {
      const creators = (await readCreatorSites(host)) !== "off";
      const others = (filter.q ?? "").trim() !== "" && (await listsKept(host)).some((list) => list !== "scenes");
      if (!creators && !others) return null;
      adapter = await withoutWholeStudios(host, criteria);
    }
    return {
      now: (answerBy, held) => lookUpFoundScenes(host, [adapter], filter, criteria, answerBy, Date.now(), held),
      later: () => leaveFoundScenes(host, adapter, filter, criteria),
    };
  } catch {
    return null;
  }
}

/** ThePornDB's lookups, but for the Studios of these criteria the walk read whole: those its list of sites has as nobody's own. */
async function withoutWholeStudios(host: Host, criteria: Record<string, unknown>): Promise<LookupAdapter> {
  const { owns, besideList, besideLater } = thePornDBLookups;
  const directory = siteDirectory(host);
  const isWhole = async (id: string) => {
    const known = await directory(thePornDBUuidOf(id));
    return known !== undefined && known !== "creators";
  };
  const whole = new Set<string>();
  for (const id of idsOf(criteria.studios)) if (sourceOfId(id) === "theporndb" && (await isWhole(id))) whole.add(id);
  const twinIsWhole = async (list: Parameters<NonNullable<typeof besideLater>>[1]) => {
    const twin = list.kind === "studio" ? await thePornDBTwinOf(host.kv, { kind: "studio", id: list.id }) : null;
    return twin !== null && (await isWhole(twin));
  };
  return {
    ...thePornDBLookups,
    owns: (id) => owns(id) && !whole.has(id),
    besideList: async (of, list, answerBy, now) => ((await twinIsWhole(list)) ? null : besideList!(of, list, answerBy, now)),
    besideLater: async (of, list) => ((await twinIsWhole(list)) ? null : besideLater!(of, list)),
  };
}
