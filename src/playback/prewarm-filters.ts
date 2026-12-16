// Which new Scenes a Viewer's saved filter would list (saved filters 01, 2026-11-28), so the
// catalogue sync can queue them for prewarming beside the favourites' (`prewarm-queue.ts`).
//
// A Viewer saves a filter with StashFlow's Save filter (`presets/<viewer>`, `viewer-state.ts`).
// Each distinct Scene filter is read by the Scene query a search uses (`sceneQuery`), limited to
// the page's candidates (its `listed` ids), with no history (a Scene new to the library has been
// played and rated by no one). **The query is answered here, not by Ether**: Ether refuses
// `kinds.browse` in a job (`host_kinds.go` `KindBrowse`, needs an adapter viewer), so the plan's
// facets are checked against the items the sync just wrote, as Ether applies them, and its text
// against the title, Tags, Performers and Studio (`textMatches`). A Scene whose title the search is
// counts too (`title-search.ts` puts it first). Not modelled: the fallback to the words as typed
// when the reading finds nothing in the whole library (only Ether could tell), and the viewer's
// library Rules (prewarming is for the server).
//
// Left out of the check: `organized` (Available: a new Scene is not, yet), and a filter with
// `performer_favorite` (its Scenes are all from a favourite Performer, which the favourites' test
// already queues). A filter the query refuses (`UnsupportedFilter`, or any failure) is skipped.
//
// **Bound.** At most `PREWARM_FILTERS_PER_PAGE` filters a sync page, and none started after
// `PREWARM_FILTERS_BUDGET_MS`. The check itself is cheap (no Ether call); what costs is StashDB: a
// filter's Tag and Studio ids are named (one request per id an instance has not named yet) and its
// search text is read for names (one phrase request, cached and shared, up to 3 s). Ten filters
// keep a cold page to a few seconds of StashDB, and only pages with a new Scene released lately pay
// it. When a page stops before the last filter, the next page goes on from where it stopped, and
// starts over at the first after a full pass (`prewarm/filters-next`, written only by the
// catalogue job).

import type { Host, KvService } from "../host.ts";
import type { StashDB } from "../stashdb/client.ts";
import { nameLookup, searchReader } from "../stash/directory.ts";
import type { FindFilter } from "../stash/scenes.ts";
import { sceneFinder } from "../stash/scene-finder.ts";
import { isSet } from "../stash/criteria.ts";
import type { Preset } from "../stash/viewer-state.ts";
import type { WrittenScene } from "./prewarm-queue.ts";

/** Saved filters checked for one sync page, at most. */
export const PREWARM_FILTERS_PER_PAGE = 10;
/** No filter is started this long after a page's check began. */
export const PREWARM_FILTERS_BUDGET_MS = 5000;
/** Where the next page's check starts in the list of filters. */
export const FILTERS_NEXT_KEY = "prewarm/filters-next";

/** Which of these Scenes some Viewer's saved filter lists. */
export type SavedFilterCheck = (candidates: WrittenScene[]) => Promise<Set<string>>;

/** One distinct Scene filter: its search text and sort, and its criteria without `organized`. */
interface SceneFilter {
  find: FindFilter;
  criteria: Record<string, unknown>;
}

/** Every Viewer's own Scene filters, distinct, in a stable order (Viewer, then as saved). */
export async function viewersSceneFilters(kv: KvService): Promise<SceneFilter[]> {
  const keys = (await kv.list("presets/")).filter((k) => /^presets\/[0-9]+$/.test(k)).sort();
  const seen = new Set<string>();
  const out: SceneFilter[] = [];
  for (const key of keys) {
    let list: unknown;
    try {
      list = JSON.parse((await kv.get(key)) ?? "[]");
    } catch {
      continue;
    }
    if (!Array.isArray(list)) continue;
    for (const p of list as Preset[]) {
      if (!p || p.mode !== "SCENES") continue;
      const { organized: _o, ...criteria } = (p.object_filter && typeof p.object_filter === "object" ? p.object_filter : {}) as Record<string, unknown>;
      if (isTrue(criteria.performer_favorite)) continue;
      const f = (p.find_filter ?? {}) as FindFilter;
      const find: FindFilter = { ...(f.q ? { q: f.q } : {}), ...(f.sort ? { sort: f.sort } : {}), ...(f.direction ? { direction: f.direction } : {}) };
      // A filter that narrows nothing lists the whole library: no choice to prewarm for.
      if (!find.q?.trim() && find.sort !== "trending" && !Object.values(criteria).some(isSet)) continue;
      const id = JSON.stringify([find.q ?? "", find.sort ?? "", criteria]);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ find, criteria });
    }
  }
  return out;
}

const isTrue = (c: unknown): boolean => c === true || c === "true" || (typeof c === "object" && c !== null && isTrue((c as { value?: unknown }).value));

/** The check the catalogue job hands `queueForPrewarm`. */
export function savedFilterCheck(host: Host, db: StashDB, options: { performerIds: boolean; featured?: string[]; clock?: () => number }): SavedFilterCheck {
  const clock = options.clock ?? Date.now;
  return async (candidates) => {
    const found = new Set<string>();
    if (candidates.length === 0) return found;
    const filters = await viewersSceneFilters(host.kv).catch(() => [] as SceneFilter[]);
    if (filters.length === 0) return found;
    const start = Number(await quietly(() => host.kv.get(FILTERS_NEXT_KEY))) || 0;
    // No Viewer: nothing watched, no favourites; the search box read as StashFlow's is.
    const finder = sceneFinder(host, { names: nameLookup(host, db), history: async () => ({}), understand: searchReader(host, db) }, { performerIds: options.performerIds, ...(options.featured ? { featured: options.featured } : {}) });
    const items = candidates.map((c) => c.item);
    const began = clock();
    let checked = 0;
    while (checked < Math.min(filters.length, PREWARM_FILTERS_PER_PAGE) && (checked === 0 || clock() - began < PREWARM_FILTERS_BUDGET_MS)) {
      const filter = filters[(start + checked) % filters.length]!;
      checked++;
      try {
        for (const id of await finder.lists(filter.find, filter.criteria, items)) found.add(id);
      } catch {
        // `UnsupportedFilter`, or StashDB not answering: this filter is skipped.
      }
    }
    // The next page starts where this one stopped (the count or the time ran out), wrapping to
    // the first filter past the last; a page that checked every filter leaves the place as it is.
    const next = (start + checked) % filters.length;
    if (next !== start) await quietly(() => host.kv.put(FILTERS_NEXT_KEY, String(next)));
    return found;
  };
}

/** A storage call whose failure (or throw) is no answer: prewarming is extra. */
async function quietly<T>(call: () => T | Promise<T>): Promise<T | null> {
  try {
    return await call();
  } catch {
    return null;
  }
}

