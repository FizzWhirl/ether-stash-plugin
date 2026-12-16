// A library of Scenes written and counted as a sync does, answered through StashFlow's
// `FindScenes`, and one check that a filter lists the same Scenes whichever way its list is paged.
//
// `paging.ts` answers a list in several ways: Ether's own browse, a walk of the library with the
// filter applied here, random dates, a read-once shuffle. A filter tested on one of them can be
// wrong on another: on 2026-11-30 a list with an Age in the Scene counted the whole library in
// random order and listed nothing, after seven reviews, because its one random test ran on eight
// Scenes (the read-once shuffle). And a fix that passed on 61 Scenes still listed nothing on
// 3,000: a few rows read at random dates only miss a filter that is rare.

import assert from "node:assert/strict";

import { ITEM_SHAPE, sceneToItem } from "../catalogue/item.ts";
import { emptyState, STATE_KEY } from "../catalogue/job.ts";
import { TRENDING_KEY } from "../catalogue/trending.ts";
import type { EtherBrowseQuery, KindItemInput } from "../host.ts";
import { localSceneItem, withLocalFile } from "../local/scenes.ts";
import { countLibrary, forgetCounts } from "../stash/counts.ts";
import { answer } from "../stash/graphql.ts";
import { walkFromForTest } from "../stash/paging.ts";
import type { StashScene } from "../stashdb/client.ts";
import { etherBrowse } from "./ether-browse.ts";
import { FakeStashDB, T0 } from "./fake-stashdb.ts";
import { MemoryHost } from "./memory-host.ts";

type Result = { data?: Record<string, any>; errors?: { message: string }[] };

let n = 0;
/**
 * A Scene whose cast is given as gender and Age in the Scene (none: an unknown age). Each Scene
 * made is of another month of the years 2000 to 2024, as a library's are spread, so a random order
 * reads at random dates; the birth dates are worked back from it.
 */
export function castScene(title: string, ...cast: [gender: string | null, age?: number][]): StashScene {
  const s = FakeStashDB.scene(++n, T0 - n * 60_000);
  const year = 2000 + (n % 25);
  s.title = title;
  s.tags = [];
  s.release_date = `${year}-${String(1 + (n % 12)).padStart(2, "0")}-15`;
  s.performers = cast.map(([gender, age], i) => ({
    as: null,
    performer: { id: `p-${n}-${i}`, name: `Performer ${n}-${i}`, disambiguation: null, gender, deleted: false, merged_into_id: null, aliases: [], birth_date: age === undefined ? null : `${year - age}-01-01` },
  })) as StashScene["performers"];
  return s;
}

/** The same Scene with these Tags. */
export const tagged = (s: StashScene, ...tags: string[]): StashScene => ({ ...s, tags: tags.map((name) => ({ id: `t-${name}`, name })) }) as StashScene;

/** What a Viewer did before a list is asked, by Scene id (a StashDB one, a UUID): a rating out of 100, a play each. */
export interface ViewerHistory {
  rated?: Record<string, number>;
  played?: string[];
}

/** A Local Scene of a library: its title, the Performers, Tags and Studio it was given, by name, and its file's MD5 where a test asks by its id. */
export interface LocalSceneOf {
  title: string;
  performers?: string[];
  tags?: string[];
  studio?: string;
  md5?: string;
}

/** The Scenes of a library that are not StashDB's alone: its Local Scenes, and the StashDB Scenes (by title) with a Local file. */
export interface LocalFiles {
  scenes?: LocalSceneOf[];
  matched?: string[];
}

let files = 0;
/** A Local Scene's item, as the scan writes one from its first Local file and its details (`localSceneItem`). */
function localItem({ title, performers = [], tags = [], studio, md5 = (++files).toString(16).padStart(32, "0") }: LocalSceneOf): KindItemInput {
  const named = (kind: string, name: string) => ({ id: `${kind}-${name}`, name });
  return localSceneItem(
    { root: "/clips", path: `${title}.mp4`, size: 1, state: "unmatched", md5, sceneId: `local-${md5}`, seenAt: T0 },
    { title, performers: performers.map((n) => named("p", n)), tags: tags.map((n) => named("t", n)), ...(studio ? { studio: named("st", studio) } : {}), guessed: [] },
  );
}

/** The Viewer a library with a history is asked as. */
const VIEWER = "7";

/**
 * A library whose Performers screens list these genders (none: everyone), written and counted with
 * them listed. With a `history`, a Viewer rated and played those Scenes first and asks every list.
 * With `local`, its Local Scenes are in it too, and the StashDB Scenes named have a Local file.
 * With `trending`, StashDB's trending list kept is those Scenes (by title), most trending first:
 * the Trending Group and the "trending" search and sort.
 */
export async function sceneLibrary(list: string[], scenes: StashScene[], history?: ViewerHistory, local: LocalFiles = {}, trending?: string[]) {
  const matched = new Set(local.matched ?? []);
  const items = [
    ...scenes.map((s) => sceneToItem(s, true, { keep: [], drop: [], list })).map((item) => (matched.has(item.title) ? withLocalFile(item) : item)),
    ...(local.scenes ?? []).map(localItem),
  ];
  const host = new MemoryHost();
  (host as unknown as { settings: unknown }).settings = { get: () => ({ listGenders: list }) };
  await host.kv.put(STATE_KEY, JSON.stringify({ ...emptyState(), itemShape: ITEM_SHAPE }));
  await countLibrary(host.kv, items);
  if (trending) {
    const ids = trending.map((title) => scenes.find((s) => s.title === title)?.id ?? assert.fail(`no Scene ${title}`));
    await host.kv.put(TRENDING_KEY, JSON.stringify({ at: 1, tried: 1, ids }));
  }
  const ether = etherBrowse(items);
  (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: ether.browse };
  const db = new FakeStashDB();
  db.scenes = scenes;
  const options = { stashdb: db, ...(history ? { viewer: VIEWER } : {}) };
  // A history is kept for a StashDB id only: such a library's Scenes have UUIDs for ids.
  const did = async (operationName: string, variables: Record<string, unknown>) => {
    const r = (await answer(host, { operationName, variables }, options)) as Result;
    assert.equal(r.errors, undefined, r.errors?.[0]?.message);
  };
  for (const [id, rating] of Object.entries(history?.rated ?? {})) await did("UpdateSceneRating", { id, rating });
  for (const id of history?.played ?? []) await did("SceneAddPlay", { id });
  const find = async (scene_filter: Record<string, unknown>, filter: Record<string, unknown> = {}) => {
    const r = (await answer(host, { operationName: "FindScenes", variables: { filter: { per_page: 50, ...filter }, scene_filter } }, options)) as Result;
    assert.equal(r.errors, undefined, r.errors?.[0]?.message);
    return { count: r.data!.findScenes.count as number, titles: (r.data!.findScenes.scenes as { title: string }[]).map((s) => s.title) };
  };
  const listed = async (scene_filter: Record<string, unknown>) => (await find(scene_filter)).titles.sort();
  return { find, listed, asked: () => ether.asked.map((a) => a.query as EtherBrowseQuery) };
}

/** Enough Scenes that a filter few of them pass is rare: rows read at random dates miss it. */
const SPARSE_FROM = 1000;
/** A Tag on every Scene: beside it, the filter is one a walk applies itself. */
const EVERY = "On every Scene";
/** The Studio of every Scene, for a filter on the Tags themselves (their number, or having none). */
const EVERY_STUDIO = { id: "st-every", name: "Every Scene's Studio", parent: null };

export interface EveryRoute {
  /** The genders the Performers screens list (none: everyone). */
  list: string[];
  /** The library: at least 1,000 Scenes, of which `want` are a few (at most 40). */
  scenes: StashScene[];
  /** StashFlow's `scene_filter`. */
  filter?: Record<string, unknown>;
  /** The search typed with it. */
  q?: string;
  /** What the Viewer asking did first (a history filter needs one); absent, no Viewer asks. */
  history?: ViewerHistory;
  /** The library's Local Scenes, and which of `scenes` (by title) have a Local file. */
  local?: LocalFiles;
  /** StashDB's trending list kept, by title, most trending first (`sceneLibrary`). */
  trending?: string[];
  /**
   * What every Scene has, for the filter to be asked beside: a Tag, or, for a filter on the Tags
   * themselves (the Tag would be one more of each Scene's), a Studio in place of each Scene's own.
   */
  every?: "tag" | "studio";
  /** The titles the filter lists. */
  want: string[];
  /**
   * StashFlow sorts to list in instead of newest first, oldest first and two random orders: a new
   * sort calls this with its own. Each lists `want` in the same order on every route.
   */
  sorts?: Record<string, unknown>[];
}

/**
 * The filter lists `want`, and counts as many, on every route a list can take: Ether's browse and
 * a walk (the walk threshold above the library and far below it), newest first, oldest first and
 * two random orders, alone and beside a Tag every Scene has (`every`: or a Studio). A new filter,
 * or a new thing a query can carry, calls this once. Returns the order each of `sorts` lists in.
 */
export async function sameOnEveryRoute({ list, scenes, filter = {}, q, history, local = {}, trending, every = "tag", want, sorts }: EveryRoute): Promise<string[][]> {
  assert.ok(scenes.length >= SPARSE_FROM, `a library of ${scenes.length} Scenes is too small to tell a rare filter from a common one: give at least ${SPARSE_FROM}`);
  assert.ok(want.length > 0 && want.length <= 40, "list a few Scenes: one page of 50 holds them, and they stay rare");
  const byStudio = every === "studio";
  const all = byStudio ? scenes.map((s) => ({ ...s, studio: EVERY_STUDIO }) as StashScene) : scenes.map((s) => tagged(s, ...(s.tags ?? []).map((t) => t.name), EVERY));
  const files: LocalFiles = { ...local, scenes: (local.scenes ?? []).map((l) => (byStudio ? { ...l, studio: EVERY_STUDIO.name } : { ...l, tags: [...(l.tags ?? []), EVERY] })) };
  const expected = [...want].sort();
  const everyScene = byStudio ? { studios: { modifier: "INCLUDES", value: [EVERY_STUDIO.id] } } : { tags: { modifier: "INCLUDES_ALL", value: [`t-${EVERY}`] } };
  const beside = (byStudio ? filter.studios : filter.tags) === undefined ? [filter, { ...filter, ...everyScene }] : [filter];
  const orders: Record<string, unknown>[] = sorts ?? [{}, { sort: "date", direction: "ASC" }, { sort: "random_1" }, { sort: "random_7" }];
  const firstOrder = new Map<Record<string, unknown>, string[]>();
  for (const walkFrom of [scenes.length * 10, 100]) {
    for (const asked of beside) {
      for (const order of orders) {
        forgetCounts();
        walkFromForTest(walkFrom);
        const { find } = await sceneLibrary(list, all, history, files, trending);
        const got = await find(asked, { ...order, ...(q === undefined ? {} : { q }) });
        const route = `walk from ${walkFrom}, ${asked === filter ? "alone" : `beside a ${byStudio ? "Studio" : "Tag"} every Scene has`}, ${order.sort ? `${String(order.sort)}${order.direction ? ` ${String(order.direction).toLowerCase()}` : ""}` : "newest first"}`;
        if (sorts) {
          const first = firstOrder.get(order);
          if (first) assert.deepEqual(got.titles, first, `the order: ${route}`);
          else firstOrder.set(order, got.titles);
        }
        assert.deepEqual([...got.titles].sort(), expected, `the Scenes listed: ${route}`);
        assert.equal(got.count, expected.length, `the count: ${route}`);
      }
    }
  }
  walkFromForTest(undefined);
  return orders.map((o) => firstOrder.get(o) ?? []);
}

/** Whether a browse is a page of a walk: rows of the library itself, nothing asked of their fields (`libraryOf` and a random order's date span ask one row). */
const walkPage = (b: EtherBrowseQuery): boolean =>
  (b.limit ?? 0) > 1 && [b.facets, b.allFacets, b.excludeFacets, b.empty].every((m) => Object.keys(m ?? {}).length === 0) && (b.anyGroups ?? []).length === 0 && !b.query && !b.excludeQuery;

/**
 * A sort lists a large filtered list (more than `WALK_FROM` would leave to Ether) in the same
 * order, every page to the end, whether Ether's browse answers it or the list is walked: the walk
 * pages by the sort's own column (`sortParts`), a field sort's included. Returns the order. The
 * list is walked only while a page of `perPage` costs less walked than asked of Ether
 * (`chooseWalk`): checked, so a filter said to be tested on the walk is.
 */
export async function sameOrderWalked({
  list,
  scenes,
  filter,
  sort,
  local,
  perPage = 200,
}: {
  list: string[];
  scenes: StashScene[];
  filter: Record<string, unknown>;
  sort: Record<string, unknown>;
  local?: LocalFiles;
  perPage?: number;
}): Promise<string[]> {
  const orders: string[][] = [];
  for (const walkFrom of [scenes.length * 10, 100]) {
    forgetCounts();
    walkFromForTest(walkFrom);
    const { find, asked } = await sceneLibrary(list, scenes, undefined, local);
    const titles: string[] = [];
    for (let page = 1; ; page++) {
      const got = await find(filter, { ...sort, page, per_page: perPage });
      titles.push(...got.titles);
      if (got.titles.length < perPage) break;
    }
    assert.equal(asked().some(walkPage), walkFrom === 100, walkFrom === 100 ? "the list was walked" : "Ether answered the list");
    orders.push(titles);
  }
  walkFromForTest(undefined);
  assert.equal(new Set(orders[0]).size, orders[0]!.length, "each Scene listed once");
  assert.deepEqual(orders[1], orders[0], "the walk lists in Ether's order");
  return orders[0]!;
}
