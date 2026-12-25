// StashFlow's Groups: lists of Scenes the add-on makes, shown on StashFlow's Groups tab (hidden by
// default: Settings → Interface → Customize Tabs).
//
// StashFlow (v1.42/1.43) asks `FindGroups($filter, $group_filter)` and `FindGroup($id)` for
// `id name date rating100 director synopsis scene_count sub_group_count`, and lists a Group's
// Scenes with an ordinary `FindScenes` whose `scene_filter.groups` is
// `{value: [id], modifier: INCLUDES, depth?}`. It cannot create or change a Group, so every Group
// here is the add-on's own:
//
// | Id | Group | Scenes, in this order |
// |---|---|---|
// | `trending` | Trending on StashDB | StashDB's trending list (`catalogue/trending.ts`), most trending first; listed only with a StashDB key |
// | `prepared` | Newly prepared | Scenes lately made Available (`playback/prepared.ts`, then the prewarm job's finished ids), newest first, Available only |
// | `fav-newest` | Your favourites' newest | the newest Scenes with the Viewer's favourite Performers or Studios (a Studio alone, not its sub-studios), newest first; listed only to a Viewer with favourites |
// | `unmatched` | Unmatched: every Local Scene (`local/scenes.ts`), newest first; listed once a folder is picked for the local library |
// | `matched` | Matched files: every Scene of a Catalogue source with a Local file, newest first; listed as Unmatched is |
//
// The first three are **listed** Groups: at most `GROUP_SCENES_MAX` Scene ids, answered as the
// trending search is (`ScenePlan.order`: one browse by id, in the list's order), so the count is
// exact and pages are full. Unmatched is a **criteria** Group: it can outgrow any list, so it is the
// add-on's own criterion `local_scene` (the indexed `localScene` field, `sceneQuery`), put into the
// request's criteria. **A listed Group's own order wins** over the request's sort (StashFlow sends
// its usual Scene sort with a Group); the request's other criteria still narrow the Group.
//
// **Cost.** Listing Groups reads a few small keys (trending, prepared, the local library's) and,
// for each Group on the page asked, its count and newest date, which costs what its Scene list
// costs (one browse for a listed Group; the favourites' Group adds up to three browses to find
// its Scenes). Both are kept in memory for a few minutes per Viewer, and a page of Groups stops
// counting after `COUNT_BUDGET_MS`, showing 0 for the rest until the next ask.

import { KIND } from "../catalogue/kind.ts";
import { readTrending } from "../catalogue/trending.ts";
import type { Host, KindItemInput } from "../host.ts";
import { knownLocalRoots } from "../local/roots.ts";
import { LocalFileStore } from "../local/store.ts";
import { readPrepared } from "../playback/prepared.ts";
import { readPrewarmState } from "../playback/prewarm-queue.ts";
import { isSaved } from "../secret.ts";
import { readApiKey } from "../stashdb/key.ts";
import { idsOf, isSet, UnsupportedFilter } from "./criteria.ts";
import { MAX_FACET_VALUES } from "./scene-browse.ts";
import { type FindFilter, type NameLookup } from "./scenes.ts";
import { isoDate, toStashScene } from "./stash-scene.ts";
import type { Favourites } from "./viewer-state.ts";
import { instanceMemory } from "../instance-memory.ts";

type Item = KindItemInput & { unavailable?: unknown };

export const TRENDING_GROUP = "trending";
export const PREPARED_GROUP = "prepared";
export const FAVOURITES_GROUP = "fav-newest";
/** Every Local Scene (local library, ticket 05; grilling decision 20). */
export const UNMATCHED_GROUP = "unmatched";
/** Every Scene of a Catalogue source with a Local file (#123): the add-on's `local_matched` criterion. */
export const MATCHED_GROUP = "matched";
/** A listed Group holds at most this many Scenes (Ether's bound on one browse's ids is 256). */
export const GROUP_SCENES_MAX = 200;
/** A Group's count and newest date are kept this long. */
export const STATS_TTL_MS = 10 * 60_000;
/** The favourites' Group's Scene ids are kept this long, so its pages stay put while browsed. */
export const FAVOURITES_TTL_MS = 5 * 60_000;
/**
 * One `FindGroups` counts afresh only this long; Groups not reached show their stored counts
 * (`STATS_KEY`), so a cold start answers at once (measured 2026-11-22: counting all four Groups
 * cold took 5.1 s) and the stored counts are brought up to date over the next asks.
 */
export const COUNT_BUDGET_MS = 1_500;
/** Every Group's last count, newest date and cover, per Viewer, kept across restarts. */
export const STATS_KEY = "groups/stats";
/** Stored counts kept, newest first. */
const STORED_MAX = 200;

/** One Group. */
export interface Group {
  id: string;
  name: string;
  synopsis: string;
  /** A listed Group's Scene ids, in its order. */
  list?: () => Promise<string[]>;
  /** Only Available Scenes. */
  available?: boolean;
  /** The add-on's own criteria for its Scenes, and for the Scenes outside it (Unmatched; Matched files refuses it). */
  criteria?: { within: Record<string, unknown>; outside: Record<string, unknown> };
}

/** What Groups are made from: the Viewer's favourites, names for their ids, and a browse. */
export interface GroupContext {
  host: Host;
  viewer: string | null;
  favourites: Favourites;
  names: NameLookup;
  /** A StashDB client was handed in (the tests'), which stands for a saved key. */
  stashdb?: boolean;
}

const hasFavourites = (f: Favourites) => f.performer.length > 0 || f.studio.length > 0;

/**
 * Every Group this Viewer has, in the default order: Trending (with a StashDB key only: the list is
 * StashDB's), Newly prepared, favourites' newest, Unmatched, Matched files.
 */
export async function listGroups(ctx: GroupContext): Promise<Group[]> {
  const { kv } = ctx.host;
  const groups: Group[] = [];
  if (ctx.stashdb || (await isSaved(readApiKey(ctx.host)))) {
    groups.push({
      id: TRENDING_GROUP,
      name: "Trending on StashDB",
      synopsis: "What is trending on StashDB this week, most trending first. Refreshed daily.",
      list: async () => (await readTrending(kv)).ids.slice(0, GROUP_SCENES_MAX),
    });
  }
  groups.push({
    id: PREPARED_GROUP,
    name: "Newly prepared",
    synopsis: "Scenes made ready to play lately, by a Play or ahead of time, newest first.",
    available: true,
    list: () => preparedIds(ctx.host),
  });
  if (hasFavourites(ctx.favourites)) {
    groups.push({
      id: FAVOURITES_GROUP,
      name: "Your favourites' newest",
      synopsis: "The newest Scenes with your favourite Performers and Studios, newest first.",
      list: () => favouritesNewest(ctx),
    });
  }
  if (await hasLocalScenes(ctx.host)) {
    groups.push({
      id: UNMATCHED_GROUP,
      name: "Unmatched",
      synopsis: "Your own files that no Catalogue source knows, as Local Scenes, newest first.",
      criteria: { within: { local_scene: true }, outside: { local_scene: false } },
    });
    groups.push({
      id: MATCHED_GROUP,
      name: "Matched files",
      synopsis: "Scenes from a Catalogue source that you have a file of in your own folders, newest first.",
      criteria: { within: { local_matched: true }, outside: { local_matched: false } },
    });
  }
  return groups;
}

/**
 * Whether the Unmatched Group is listed: while a folder is picked, and while any Scene is in the
 * library through a Local file (two storage listings, no browse), so unpicking the folder does not
 * hide the Local Scenes still there.
 */
export async function hasLocalScenes(host: Host): Promise<boolean> {
  if ((await knownLocalRoots(host)).length > 0) return true;
  return new LocalFileStore(host.kv).anyInLibrary().catch(() => false);
}

export async function groupById(ctx: GroupContext, id: string): Promise<Group | null> {
  return (await listGroups(ctx)).find((g) => g.id === id) ?? null;
}

/** Scenes lately made Available, newest first: the prepared list, then the prewarm job's finished ids. */
async function preparedIds(host: Host): Promise<string[]> {
  const [prepared, prewarm] = await Promise.all([readPrepared(host.kv), readPrewarmState(host.kv).catch(() => null)]);
  const ids = [...prepared.entries.map((e) => e.id).reverse(), ...[...(prewarm?.done ?? [])].reverse()];
  return [...new Set(ids)].slice(0, GROUP_SCENES_MAX);
}

const favouriteCacheOf = instanceMemory(() => new Map<string, { at: number; ids: string[] }>());

/**
 * The newest Scenes with any favourite Performer or Studio (that Studio's own Scenes, not its
 * sub-studios', #151): one browse a field, newest first, each its newest `GROUP_SCENES_MAX`, merged
 * newest first. Not one browse with an any-of group across the fields: Ether never drives a browse from an any-of group of several
 * fields (`pickBrowseDriver`, Ether 460655c6b), so it walked the whole catalogue newest first,
 * testing each Scene, until 200 matched: 16–26 s on a real library with a cold cache (#136). A
 * single field's values are a facet Ether drives from its tally.
 */
async function favouritesNewest(ctx: GroupContext): Promise<string[]> {
  const favouriteCache = favouriteCacheOf(ctx.host);
  const key = JSON.stringify([ctx.viewer, ctx.favourites.performer, ctx.favourites.studio]);
  const now = Date.now();
  const kept = favouriteCache.get(key);
  if (kept && now - kept.at < FAVOURITES_TTL_MS) return kept.ids;
  const browse = ctx.host.kinds?.browse;
  if (!browse) return [];
  const [performers, studios] = await Promise.all([
    ctx.favourites.performer.length ? ctx.names("performer", ctx.favourites.performer) : Promise.resolve([]),
    ctx.favourites.studio.length ? ctx.names("studio", ctx.favourites.studio) : Promise.resolve([]),
  ]);
  const reads = [
    { field: "performers", values: performers },
    { field: "studio", values: studios },
  ].flatMap(({ field, values }) =>
    // More Favourites than Ether takes in one browse are asked in parts.
    Array.from({ length: Math.ceil(values.length / MAX_FACET_VALUES) }, (_, i) => ({ field, values: values.slice(i * MAX_FACET_VALUES, (i + 1) * MAX_FACET_VALUES) })),
  );
  if (reads.length === 0) return [];
  const found = new Map<string, number>();
  for (const r of reads) {
    const page = await browse.call(ctx.host.kinds, KIND, { facets: { [r.field]: r.values }, sort: "released:desc", limit: GROUP_SCENES_MAX, total: "none" });
    for (const i of page.items) found.set(i.id, i.released ?? 0);
  }
  const ids = [...found]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, GROUP_SCENES_MAX)
    .map(([id]) => id);
  if (favouriteCache.size > 100) favouriteCache.clear();
  favouriteCache.set(key, { at: now, ids });
  return ids;
}

/**
 * The Groups a Scene filter names (`groups`, or Stash's older `movies`), and whether a Scene must be in all of them (`INCLUDES_ALL`,
 * `EQUALS`) or any (`INCLUDES`, StashFlow's default when several are ticked; 2026-11-25). Null
 * when none; Stash's other modifiers are refused.
 */
export function groupsAsked(sceneFilter: Record<string, unknown>): { ids: string[]; all: boolean; mode: GroupMode } | null {
  const key = isSet(sceneFilter.groups) ? "groups" : isSet(sceneFilter.movies) ? "movies" : null;
  if (!key) return null;
  const c = sceneFilter[key] as { modifier?: string; excludes?: unknown };
  const modifier = c.modifier ?? "INCLUDES";
  const ids = [...new Set(idsOf(c))];
  const excluded = [...new Set(idsOf({ value: c.excludes }))];
  if (modifier === "IS_NULL") return { ids: [], all: false, mode: "in-none" };
  if (modifier === "NOT_NULL") return { ids: [], all: false, mode: "in-any" };
  if (modifier === "EXCLUDES" || modifier === "NOT_EQUALS") return { ids: [...new Set([...ids, ...excluded])], all: false, mode: "out" };
  if (!["INCLUDES", "INCLUDES_ALL", "EQUALS"].includes(modifier)) throw new UnsupportedFilter(`groups (${modifier})`);
  if (excluded.length > 0) throw new UnsupportedFilter("some groups while leaving others out");
  return ids.length > 0 ? { ids, all: modifier !== "INCLUDES", mode: "in" } : null;
}

/**
 * `in`: the Groups named; `out`: Scenes in none of them; `in-any` / `in-none`: in any listed
 * Group, or in none (StashFlow's "not empty" and "empty"; 2026-11-25).
 */
export type GroupMode = "in" | "out" | "in-any" | "in-none";

/**
 * The Scenes a Group criterion that is not "in these Groups" asks for (2026-11-25): those to leave
 * out (`unlisted`), or the only ones to show (`listed`). Only listed Groups (Trending, Newly
 * prepared, the favourites' newest) have members; leaving Unmatched out is its own criteria, and
 * "in any" or "in none" counts only the listed Groups. Ether's bound on one
 * browse's ids keeps the first 256, taken from each Group in turn.
 */
export async function groupMembers(
  mode: Exclude<GroupMode, "in">,
  named: (Group | null)[],
  every: Group[],
): Promise<{ listed?: string[]; unlisted?: string[]; criteria?: Record<string, unknown> }> {
  const groups = mode === "out" ? named.filter((g): g is Group => g !== null) : every.filter((g) => !g.criteria);
  // Leaving out a criteria Group (Unmatched): its criteria for the Scenes outside it.
  const criteria = Object.assign({}, ...groups.map((g) => g.criteria?.outside ?? {})) as Record<string, unknown>;
  const ids = inTurn(await Promise.all(groups.map(async (g) => (g.list ? await g.list() : []))));
  const more = Object.keys(criteria).length > 0 ? { criteria } : {};
  return mode === "in-any" ? { listed: ids, ...more } : { unlisted: ids, ...more };
}

/** A Scene from each list in turn, each once. */
function inTurn(lists: string[][]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < Math.max(0, ...lists.map((l) => l.length)); i++) {
    for (const l of lists) {
      const id = l[i];
      if (id !== undefined && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

/**
 * A Scene query within several Groups (2026-11-25). Listed Groups' Scenes are joined (any of them), or kept where every Group has them (all of them); Ether's bound on
 * one browse's ids then keeps the first 256, taken from each Group in turn. A criteria Group's
 * (Unmatched) criteria can be ANDed with the rest, not ORed, so it joins other Groups only when a
 * Scene must be in all of them. Null when
 * no Scene can match (a Group unknown, all of them asked).
 */
export async function withinGroups(
  found: (Group | null)[],
  all: boolean,
  filter: FindFilter,
  sceneFilter: Record<string, unknown>,
  newest = false,
): Promise<{ filter: FindFilter; sceneFilter: Record<string, unknown>; listed?: string[] } | null> {
  if (all && found.some((g) => g === null)) return null;
  const groups = found.filter((g): g is Group => g !== null);
  if (groups.length === 0) return null;
  if (groups.length === 1) return withinGroup(groups[0]!, filter, sceneFilter, newest);
  // A criteria Group (Unmatched, Matched files) joins others in all of them only, its criteria ANDed.
  const criteria = groups.filter((g) => g.criteria);
  if (criteria.length > 0 && !all) throw new UnsupportedFilter(`${criteria[0]!.name} or another group (ask for Scenes in all of them instead)`);
  let out: { filter: FindFilter; sceneFilter: Record<string, unknown> } = { filter, sceneFilter };
  if (criteria.length > 0) {
    out = await withinGroup(criteria[0]!, filter, sceneFilter, newest);
    for (const g of criteria.slice(1)) out.sceneFilter = { ...out.sceneFilter, ...g.criteria!.within };
    // Criteria Groups alone: no list narrows them.
    if (criteria.length === groups.length) return out;
  } else {
    const { groups: _g, movies: _m, ...rest } = sceneFilter;
    out = { filter, sceneFilter: rest };
  }
  const lists = await Promise.all(groups.filter((g) => !g.criteria).map(async (g) => (g.list ? await g.list() : [])));
  let listed: string[];
  if (all) {
    const sets = lists.slice(1).map((l) => new Set(l));
    listed = (lists[0] ?? []).filter((id) => sets.every((s) => s.has(id)));
    // Newly prepared is Available only: so is a Scene that must be in it.
    if (groups.some((g) => g.available)) out.sceneFilter = { ...out.sceneFilter, organized: true };
  } else listed = inTurn(lists);
  return { ...out, listed };
}

/**
 * A Scene query within a Group: the request's filter and criteria with the Group's put in, and a
 * listed Group's ids. `newest` sorts a criteria Group newest first (for its date).
 */
export async function withinGroup(
  group: Group,
  filter: FindFilter,
  sceneFilter: Record<string, unknown>,
  newest = false,
): Promise<{ filter: FindFilter; sceneFilter: Record<string, unknown>; listed?: string[] }> {
  const { groups: _g, movies: _m, ...rest } = sceneFilter;
  if (group.criteria) return { filter: newest ? { ...filter, sort: "date", direction: "DESC" } : filter, sceneFilter: { ...rest, ...group.criteria.within } };
  const listed = group.list ? await group.list() : [];
  return { filter, sceneFilter: group.available ? { ...rest, organized: true } : rest, listed };
}

/** What a Group shows besides its name: how many Scenes, the newest's date and cover. */
export interface GroupStats {
  count: number;
  date: string | null;
  cover: string | null;
}

/** Runs a Scene query as `FindScenes` does (`graphql.ts`), `newest` as `withinGroup` takes it. */
export type SceneRunner = (filter: FindFilter, sceneFilter: Record<string, unknown>, newest: boolean) => Promise<{ count: number; items: Item[] }>;

const statsCacheOf = instanceMemory(() => new Map<string, { at: number; stats: GroupStats }>());

/**
 * Whether a count kept since `at` may answer. A criteria Group (Unmatched) is counted afresh each
 * time: a scan, an edit or an Ignore changes it at any moment, from another instance, and its
 * count is one small facet browse (live trial 2026-11-27: counted before the first scan, it showed
 * 0 Scenes for ten minutes). The others are kept `STATS_TTL_MS`.
 */
const keptFresh = (group: Group, at: number) => !group.criteria && Date.now() - at < STATS_TTL_MS;


async function statsKey(ctx: GroupContext, group: Group): Promise<string> {
  const signature = group.criteria ? JSON.stringify(group.criteria.within) : (await group.list?.())?.join(",") ?? "";
  return `${ctx.viewer ?? ""}|${group.id}|${signature}`;
}

/** The counts stored by earlier asks, by Viewer and Group (any age), for a cold start. */
async function readStored(ctx: GroupContext): Promise<Record<string, { at: number; stats: GroupStats }>> {
  try {
    const raw = await ctx.host.kv.get(STATS_KEY);
    return raw ? (JSON.parse(raw) as Record<string, { at: number; stats: GroupStats }>) : {};
  } catch {
    return {};
  }
}

async function writeStored(ctx: GroupContext, fresh: Record<string, { at: number; stats: GroupStats }>): Promise<void> {
  if (Object.keys(fresh).length === 0) return;
  try {
    const all = { ...(await readStored(ctx)), ...fresh };
    const kept = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, STORED_MAX);
    await ctx.host.kv.put(STATS_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Storage full: counts are worked out again.
  }
}

/**
 * A Group's count, exactly as `FindScenes` reports it for the Group alone, and its newest Scene.
 * A listed Group is read whole (at most `GROUP_SCENES_MAX`, one browse); a criteria Group is
 * asked for its newest Scene. `key` is `statsKey`'s, when the caller has it.
 */
export async function groupStats(ctx: GroupContext, group: Group, run: SceneRunner, key?: string): Promise<GroupStats> {
  const statsCache = statsCacheOf(ctx.host);
  const sceneFilter = { groups: { value: [group.id], modifier: "INCLUDES" } };
  const k = key ?? (await statsKey(ctx, group));
  const kept = statsCache.get(k);
  if (kept && keptFresh(group, kept.at)) return kept.stats;
  const found = group.criteria
    ? await run({ page: 1, per_page: 1 }, sceneFilter, true)
    : await run({ page: 1, per_page: GROUP_SCENES_MAX }, sceneFilter, false);
  const newest = found.items.reduce<Item | undefined>((best, i) => (!best || (i.released ?? 0) > (best.released ?? 0) ? i : best), undefined);
  const stats: GroupStats = { count: found.count, date: isoDate(newest?.released), cover: newest ? toStashScene(newest).paths.screenshot : null };
  if (statsCache.size > 500) statsCache.clear();
  statsCache.set(k, { at: Date.now(), stats });
  return stats;
}

/** One Group in Stash's shape. */
export function toStashGroup(group: Group, stats: GroupStats) {
  return {
    __typename: "Group",
    id: group.id,
    name: group.name,
    aliases: null,
    duration: null,
    date: stats.date,
    rating100: null,
    director: null,
    synopsis: group.synopsis,
    scene_count: stats.count,
    sub_group_count: 0,
    performer_count: 0,
    front_image_path: stats.cover,
    back_image_path: null,
    studio: null,
    tags: [],
    urls: [],
    containing_groups: [],
    sub_groups: [],
  };
}

const NO_STATS: GroupStats = { count: 0, date: null, cover: null };

/** Whether a criterion by ids asks for what has one of them, not for what lacks them. */
function asksForOnesWith(criterion: unknown): boolean {
  const { modifier = "INCLUDES" } = (criterion ?? {}) as { modifier?: string };
  return idsOf(criterion).length > 0 && ["INCLUDES", "INCLUDES_ALL"].includes(modifier);
}

/**
 * `FindGroups`: the Groups whose name holds `filter.q`, by name when sorted so, else in the default
 * order, one page of them. `criteria` (`group_filter`): the add-on's Groups have no Tags, Performers or
 * Studio of their own, so asked for those of one (StashFlow's Tag, Performer and Studio pages) there are
 * none. Its other criteria are not read.
 */
export async function findGroups(ctx: GroupContext, filter: FindFilter, run: SceneRunner, criteria: Record<string, unknown> = {}) {
  const statsCache = statsCacheOf(ctx.host);
  let groups = ["tags", "performers", "studios"].some((key) => asksForOnesWith(criteria[key])) ? [] : await listGroups(ctx);
  const q = filter.q?.trim().toLowerCase();
  if (q) groups = groups.filter((g) => g.name.toLowerCase().includes(q));
  const sign = filter.direction === "DESC" ? -1 : 1;
  if (filter.sort === "name") groups = [...groups].sort((a, b) => sign * a.name.localeCompare(b.name));
  // By their newest Scene's date or their count (2026-11-25: StashFlow's sorts were ignored), from
  // the counts already kept, so sorting costs no counting; the page's counts are fresh below.
  else if (filter.sort === "date" || filter.sort === "scenes_count") {
    const kept = await readStored(ctx);
    const known = await Promise.all(groups.map(async (g) => {
      const k = await statsKey(ctx, g);
      return statsCache.get(k)?.stats ?? kept[k]?.stats ?? NO_STATS;
    }));
    const value = (i: number) => (filter.sort === "date" ? known[i]!.date ?? "" : known[i]!.count);
    groups = groups.map((g, i) => ({ g, i })).sort((a, b) => {
      const x = value(a.i), y = value(b.i);
      return sign * (x < y ? -1 : x > y ? 1 : 0) || a.i - b.i;
    }).map(({ g }) => g);
  } else if (filter.sort?.startsWith("random")) {
    const seed = Number(filter.sort.split("_")[1] ?? 0) || 1;
    const hash = (id: string) => [...id].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, seed >>> 0);
    groups = [...groups].sort((a, b) => hash(a.id) - hash(b.id));
  }
  const perPage = filter.per_page == null || filter.per_page === 0 ? 25 : filter.per_page < 0 ? groups.length : filter.per_page;
  const start = (Math.max(1, filter.page ?? 1) - 1) * perPage;
  const page = groups.slice(start, start + perPage);
  // Fresh counts while the budget lasts, the stalest first; the rest from storage.
  const until = Date.now() + COUNT_BUDGET_MS;
  const stored = await readStored(ctx);
  const keys = await Promise.all(page.map((g) => statsKey(ctx, g)));
  const age = (k: string) => statsCache.get(k)?.at ?? stored[k]?.at ?? 0;
  const order = page.map((_, i) => i).sort((a, b) => age(keys[a]!) - age(keys[b]!));
  const stats: GroupStats[] = page.map(() => NO_STATS);
  const fresh: Record<string, { at: number; stats: GroupStats }> = {};
  for (const i of order) {
    const k = keys[i]!;
    const memo = statsCache.get(k);
    if (memo && keptFresh(page[i]!, memo.at)) stats[i] = memo.stats;
    else if (Date.now() < until) {
      const counted = await groupStats(ctx, page[i]!, run, k).catch(() => null);
      if (counted) fresh[k] = { at: Date.now(), stats: (stats[i] = counted) };
      else stats[i] = stored[k]?.stats ?? NO_STATS;
    } else stats[i] = stored[k]?.stats ?? NO_STATS;
  }
  await writeStored(ctx, fresh);
  return { __typename: "FindGroupsResultType", count: groups.length, groups: page.map((g, i) => toStashGroup(g, stats[i]!)) };
}

/** `FindGroup`: one Group by id, null when there is none. */
export async function findGroup(ctx: GroupContext, id: string, run: SceneRunner) {
  const group = await groupById(ctx, id);
  if (!group) return null;
  return toStashGroup(group, await groupStats(ctx, group, run).catch(() => NO_STATS));
}
