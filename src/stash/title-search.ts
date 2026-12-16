// A Scene's title typed into StashFlow's search box finds that Scene (live miss, 2026-11-22).
//
// The search box is read for names (`understand.ts`), and what it names is ANDed with the words
// left over. A title is a sentence, and its words collide with names: "Play Nice or Watch Him Fuck
// Her" read "watch" and "fuck" as Tags, and "Hotel Vixen Late Checkout" read Hotel as a Tag (which
// its Scene lacks) and Vixen as its Studio, so neither title found its Scene. Stop words and title
// verbs beside them now stay words (`understand.ts`), and when the reading changed the query
// (`ScenePlan.plain` holds the query as typed) this module decides which list answers:
//
// 1. **Title first.** A search of at least `TITLE_WORDS` words that left words as text, or holds a
//    stop word, may be a title. Its words as typed are searched once (`PROBE` Scenes, Ether's
//    text search over the kind's titles), and the Scenes whose title it is (`isTitleOf`) come
//    first, then the reading's own list without them (an `excludeFacets.stashId` of their ids, so
//    Ether's count and paging stay exact). When the reading has nothing else, the rest of the
//    probe follows instead.
// 2. **Fallback.** Otherwise the reading answers; when it finds no Scene, the words as typed do
//    (from the probe when it holds the whole list, else one more browse).
//
// A reading that named only looks, Tags, ages or years and left one word ("blonde milff kitchen")
// is taken for no title: it asks no probe (2026-11-22, test/search-cost.test.ts).
//
// Whichever answers, it answers every page of that search the same way, so the count stays the
// same from page to page and no Scene repeats. Cost (measured with the test library): a search the
// rules read whole asks nothing more; a title-like search asks one probe browse more, and a second
// page of the rest only when a page straddles two of its pages; a reading that finds nothing asks
// one browse more (none when the probe holds the list).

import { ageValueCount } from "./age-query.ts";
import { KIND } from "../catalogue/kind.ts";
import type { Host, KindBrowseQuery, KindItemInput } from "../host.ts";
import type { SceneCounts } from "./counts.ts";
import { exactCount, findScenes, findScenesInOrder, MAX_PER_PAGE } from "./paging.ts";
import { forEther } from "./browse-match.ts";
import { ageBuckets, ALL_AGES } from "./age-sort.ts";
import { bucketPage } from "./buckets.ts";
import { MAX_FACET_VALUES } from "./paging.ts";
import type { ScenePlan } from "./scenes.ts";
import { fold, isQuietWord } from "./understand.ts";
import { LOCAL_SCENE_FIELD } from "../local/scenes.ts";

export type Item = KindItemInput & { unavailable?: unknown };

/** Words a search needs, at least, to be taken for a title. */
export const TITLE_WORDS = 3;
/** Scenes the title probe reads: a title's words as typed are in few titles. */
export const PROBE = 200;
/** Scenes put first as the search's title, at most (each is a facet value excluded from the rest). */
export const MAX_TITLE_FIRST = 25;

/** Which list answered a search: the reading, the words as typed, or a title with the reading after it. */
export type AnsweredBy = "read" | "typed" | "title";

/** A list a page can be cut from: Stash's 1-based page and its size. */
type Source = (page: number, perPage: number) => Promise<{ count: number; items: Item[] }>;

const words = (s: string) => fold(s).split(" ").filter(Boolean);

/**
 * Whether a search is this title, or nearly: at least `TITLE_WORDS` words, found in the title in
 * a row ("Hotel Vixen Late Checkout" in "Hotel Vixen: Late Checkout"), or in order and most of
 * the title's words. Case, accents and punctuation do not count.
 */
export function isTitleOf(q: string, title: string): boolean {
  const qw = words(q);
  const tw = words(title);
  if (qw.length < TITLE_WORDS || tw.length === 0) return false;
  for (let i = 0; i + qw.length <= tw.length; i++) if (qw.every((w, k) => tw[i + k] === w)) return true;
  let at = 0;
  for (const w of qw) {
    at = tw.indexOf(w, at);
    if (at < 0) return false;
    at++;
  }
  return qw.length / tw.length >= 0.6;
}

/**
 * Whether a search may be a title: enough words, and a stop word, or words the rules left unless
 * the reading says it is no title (`ScenePlan.notTitle`: looks, Tags, ages or years and one word,
 * "blonde milff kitchen"; that search then asks no probe, 2026-11-22).
 */
export function mayBeTitle(typed: string, leftText: boolean, notTitle = false): boolean {
  const all = typed.split(/\s+/).filter(Boolean);
  if (all.length < TITLE_WORDS) return false;
  if (all.some((w) => isQuietWord(fold(w)))) return true;
  return leftText && !notTitle;
}

const facetValues = (q: KindBrowseQuery) =>
  [q.facets, q.allFacets, q.excludeFacets].reduce((n, m) => n + Object.values(m ?? {}).reduce((k, v) => k + v.length, 0), 0) + ageValueCount(q.ages ?? []);

/** A plan without these Scenes: Ether leaves them out, so its count and pages stay exact. */
function without(plan: ScenePlan, ids: string[]): ScenePlan {
  const excludeFacets = { ...(plan.query.excludeFacets ?? {}) };
  excludeFacets.stashId = [...(excludeFacets.stashId ?? []), ...ids];
  return { ...plan, query: { ...plan.query, excludeFacets } };
}

/** A list read whole, as a source. */
const listed = (all: Item[]): Source => async (page, perPage) => {
  const start = (Math.max(1, page) - 1) * perPage;
  return { count: all.length, items: all.slice(start, start + perPage) };
};

/** `count` items of a source from `offset`, in at most two of its pages, and its count. */
async function windowOf(source: Source, offset: number, count: number, limit: number): Promise<{ count: number; items: Item[] }> {
  const page = Math.floor(offset / limit) + 1;
  const skip = offset % limit;
  const first = await source(page, limit);
  let items = first.items.slice(skip);
  if (items.length < count && skip > 0 && first.items.length === limit) {
    // The later page's count: a walked list's estimate grows as it is listed, and its end is exact.
    const second = await source(page + 1, limit);
    return { count: second.count, items: items.concat(second.items).slice(0, count) };
  }
  return { count: first.count, items: items.slice(0, count) };
}

/**
 * The Local Scenes the words as typed find (live trial 2026-11-27). A Local Scene is named after
 * its file and has few Tags, so a word of its title read as a Tag ("beach": StashDB's Tag Beach)
 * left it out of the search. One browse of the add-on's own Scenes (`localScene`, a small facet),
 * asked only when the reading changed the search and the library has Local Scenes.
 */
async function localScenesTyped(host: Host, plain: ScenePlan, random: boolean, hasLocalScenes: (() => Promise<boolean>) | undefined): Promise<Item[]> {
  if (random || plain.empty || !plain.query.query || !host.kinds?.browse || !hasLocalScenes) return [];
  if (!(await hasLocalScenes().catch(() => false))) return [];
  const facets = { ...(plain.query.facets ?? {}), [LOCAL_SCENE_FIELD]: ["yes"] };
  const got = await host.kinds.browse.call(host.kinds, KIND, forEther({ ...plain.query, facets, limit: MAX_TITLE_FIRST, total: "none" }));
  return got.items;
}

/**
 * One page of a Scene search, from the reading's plan or the words as typed (see above). `seed`
 * is a random order's (`randomSeed`); `counts` gives the Scene counts for a query's fields, for
 * `findScenes` to tell a list it should walk; `featured` the genders whose ages those counts hold.
 */
export async function findSearchedScenes(
  host: Host,
  plan: ScenePlan,
  page: number,
  perPage: number,
  options: { seed: number | null; counts: (q: KindBrowseQuery) => Promise<SceneCounts | null>; localScenes?: () => Promise<boolean>; hiding?: string; featured?: string[] },
): Promise<{ count: number; items: Item[]; answeredBy: AnsweredBy }> {
  const run = (p: ScenePlan): Source => async (pg, pp) => {
    if (p.empty) return { count: 0, items: [] };
    if (p.order) return findScenesInOrder(host, p.query, p.order, pg, pp);
    return findScenes(host, p.query, pg, pp, { counts: await options.counts(p.query), seed: options.seed, hiding: options.hiding, ...(options.featured ? { featured: options.featured } : {}) });
  };
  const plain = plan.plain;
  const limit = Math.max(1, Math.min(MAX_PER_PAGE, perPage < 0 ? MAX_PER_PAGE : perPage || 25));
  // Sorted by the Viewer's own rating (or plays): those first, in that order, then the rest.
  if (plan.order && plan.rest) {
    const start = (Math.max(1, page) - 1) * limit;
    const firsts = await windowOf(run(plan), start, limit, limit);
    const need = limit - firsts.items.length;
    const restPlan: ScenePlan = { query: plan.rest, empty: false };
    const others = await windowOf(run(restPlan), Math.max(0, start - firsts.count), Math.max(need, 0), limit);
    return { count: firsts.count + others.count, items: [...firsts.items, ...(need > 0 ? others.items : [])], answeredBy: "read" };
  }
  // Sorted by the Performers' Age in the Scene with two or more Featured genders: the list in
  // buckets (`age-sort.ts`), its count the whole list's. One Featured gender is a field sort, paged as any sort.
  if (plan.byAge && !plan.empty && !plan.order) {
    const ages = (await options.counts({ facets: { ages: [] } }).catch(() => null))?.keys("ages") ?? [];
    const buckets = ageBuckets(plan.query, ages.length > 0 ? ages : ALL_AGES, plan.byAge);
    const [whole, items] = await Promise.all([
      run(plan)(1, 1),
      bucketPage(buckets, page, limit, (q) => exactCount(host, q), (q, offset, need) => windowOf(run({ query: q, empty: false }), offset, need, limit)),
    ]);
    return { count: whole.count, items, answeredBy: "read" };
  }
  // A history order is the Viewer's own list: answered as it is.
  if (!plain || plan.order) return { ...(await run(plan)(page, perPage)), answeredBy: "read" };
  const random = options.seed !== null;

  // 1. Title first: the words as typed, once, and the Scenes whose title they are; and with them
  // the Local Scenes the words as typed find (`localScenesTyped`).
  let probe: Item[] | null = null;
  let titled: Item[] = [];
  if (!random && !plain.empty && plain.query.query && mayBeTitle(plan.typed ?? "", plan.leftText ?? false, plan.notTitle ?? false) && host.kinds?.browse) {
    const got = await host.kinds.browse.call(host.kinds, KIND, forEther({ ...plain.query, limit: PROBE, total: "none" }));
    const whole = !got.nextCursor && got.items.length < PROBE;
    if (whole) probe = got.items;
    titled = got.items.filter((i) => isTitleOf(plan.typed ?? "", i.title));
  }
  const local = await localScenesTyped(host, plain, random, options.localScenes);
  const room = MAX_FACET_VALUES - facetValues(plan.query);
  const heads = [...titled, ...local.filter((i) => !titled.some((t) => t.id === i.id))].slice(0, Math.max(0, Math.min(MAX_TITLE_FIRST, room)));
  if (heads.length > 0) {
    const ids = heads.map((i) => i.id);
    const start = (Math.max(1, page) - 1) * limit;
    const shown = heads.slice(start, start + limit);
    const offset = Math.max(0, start - heads.length);
    const need = limit - shown.length;
    let rest = await windowOf(run(without(plan, ids)), offset, need, limit);
    if (rest.count === 0) {
      // The reading has nothing but the title: the rest of the words as typed follows.
      const others = probe ? listed(probe.filter((i) => !ids.includes(i.id))) : run(without(plain, ids));
      rest = await windowOf(others, offset, need, limit);
    }
    return { count: heads.length + rest.count, items: [...shown, ...rest.items], answeredBy: "title" };
  }

  // 2. The reading; when it finds nothing, the words as typed.
  const read = await run(plan)(page, perPage);
  if (read.count > 0 || read.items.length > 0) return { ...read, answeredBy: "read" };
  const typed = probe ? await listed(probe)(page, limit) : await run(plain)(page, perPage);
  return { ...typed, answeredBy: "typed" };
}
