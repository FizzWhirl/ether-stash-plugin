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
// 3. **Few Scenes with the Tag.** A word read as a Tag or a look is as often a title's ("garden hose":
//    the Tag Garden, on 8 Scenes, while 36 have both words in their text). When a reading that names
//    one beside other words, or by a phrase, does not fill the pages to the one asked, its Scenes come first
//    and the words as typed follow without them (`ScenePlan.typedToo`). Else a search would lose Scenes the
//    moment the first with the Tag is kept, or end where the Tag's do. The count grows on that page.
//    **Scrolled newest first** while a source is asked, the two are one list by date from its first page (`asOne`), so
//    the order asked holds all the way, for a browse or two more a page beside the source's requests.
//
// A reading that named only looks, Tags, ages or years and left one word ("blonde milff kitchen")
// is taken for no title: it asks no probe (2026-11-22, test/search-cost.test.ts).
//
// Whichever answers, it answers every page of that search the same way, so the count stays the
// same from page to page and no Scene repeats. Cost (measured with the test library): a search the
// rules read whole asks nothing more; a title-like search asks one probe browse more, and a second
// page of the rest only when a page straddles two of its pages; a reading that finds nothing asks
// one browse more (none when the probe holds the list), as does one that names a Tag or a look, from the
// page it does not fill (two on a later page, which reads its Scenes again to leave them out; more of them than
// Ether takes, 256 with the filter's values, are read with the words as typed and dropped here).

import { ageValueCount } from "./age-query.ts";
import { KIND } from "../catalogue/kind.ts";
import type { Host, KindBrowseQuery, KindItemInput } from "../host.ts";
import type { SceneCounts } from "./counts.ts";
import { comparatorOf, countAmong, MIN_IDS, pageAmong, scenesWithAny } from "./by-ids.ts";
import { exactCount } from "./estimates.ts";
import { findScenes, findScenesInOrder, MAX_PER_PAGE, type PageOptions, type Place } from "./paging.ts";
import { drawn, seeded, shuffle } from "./random-scenes.ts";
import { leftOutOf, lessLeftOut, MAX_BROWSE, textRoom, type LeftOut } from "./scene-browse.ts";
import { forEther, matcher, queryMatches, valuesSent } from "./browse-match.ts";
import { inTime, ListTooLong, UnsupportedFilter } from "./criteria.ts";
import { ageBuckets, ALL_AGES } from "./age-sort.ts";
import { bucketPage } from "./buckets.ts";
import { MAX_FACET_VALUES } from "./scene-browse.ts";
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

/** The plan whose list answered: the words as typed, or the reading. */
export const answering = (plan: ScenePlan, by: AnsweredBy): ScenePlan => (by === "typed" ? (plan.plain ?? plan) : plan);

/** A page of a search. `next`: where a read from a place stopped (`PageOptions.from`), null at the list's end. */
interface FoundPage {
  count: number;
  items: Item[];
  answeredBy: AnsweredBy;
  fromTop?: true;
  asTyped?: true;
  next?: Place | null;
}

/** A list a page can be cut from: Stash's 1-based page and its size. */
type Source = (page: number, perPage: number) => Promise<{ count: number; items: Item[]; next?: Place | null }>;

/** Whether a plan's pages are cut from the top of one text search (`textPage`, `paging.ts`). */
const textual = (p: ScenePlan): { fromTop?: true } => (p.query.query && !p.order && !p.among && !p.byAge ? { fromTop: true } : {});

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

/** Ether's bound kept for a long history's ids beside the title Scenes left out: each browse carries as many as fit (`by-ids.ts`). */
const HISTORY_ROOM = 100;

/** The Scenes a plan's history lets through, when the query itself cannot say (`ScenePlan.among`, `without`). */
function historyKeeps(plan: ScenePlan): (item: Item) => boolean {
  const among = plan.among && new Set(plan.among);
  const without = plan.without && new Set(plan.without);
  return (item) => (!among || among.has(item.id)) && !without?.has(item.id);
}

/** A stretch of a list newest first: from where, and how many Scenes (`PageOptions.from`). */
type StretchAsked = NonNullable<PageOptions["from"]>;
interface Stretch {
  items: Item[];
  next: Place | null;
}

/** Where a Scene stands in a list newest first: one without a day last. */
const dayOf = ({ released }: Pick<Item, "released">): number => released || -Infinity;

/** Two lists newest first as one, each Scene once. */
function byDate(some: Item[], others: Item[]): Item[] {
  const known = new Set(some.map((i) => i.id));
  return [...some, ...others.filter((i) => !known.has(i.id))].sort((a, b) => (dayOf(a) === dayOf(b) ? 0 : dayOf(b) - dayOf(a)));
}

/** Two stretches as one, down to where both are read; on from there, that day again. */
function joinedByDay(one: Stretch, other: Stretch): Stretch {
  const items = byDate(one.items, other.items);
  const ends = [one, other].flatMap(({ items, next }) => (next === null ? [] : [dayOf(items.at(-1)!)]));
  if (ends.length === 0) return { items, next: null };
  const end = Math.max(...ends);
  return { items: items.filter((i) => dayOf(i) >= end), next: Number.isFinite(end) ? end : 0 };
}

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
  return got.items.filter(historyKeeps(plain));
}

/**
 * One page of a Scene search, from the reading's plan or the words as typed (see above). `seed`
 * is a random order's (`randomSeed`); `counts` gives the Scene counts for a query's fields, for
 * `findScenes` to tell a list it should walk; `featured` the genders whose ages those counts hold;
 * `answerBy` when the answer is due, which a long history's list must meet.
 */
export async function findSearchedScenes(
  host: Host,
  plan: ScenePlan,
  page: number,
  perPage: number,
  options: { seed: number | null; counts: (q: KindBrowseQuery) => Promise<SceneCounts | null>; localScenes?: () => Promise<boolean>; hiding?: string; featured?: string[]; answerBy?: number; scroll?: string; from?: PageOptions["from"] },
): Promise<FoundPage> {
  const { answerBy, seed } = options;
  // Counted once an answer: a page is often cut from two of a list's.
  const leftOut = new Map<string, Promise<LeftOut>>();
  const leftOutOfList = (query: KindBrowseQuery, ids: string[]) => {
    const key = JSON.stringify(query);
    if (!leftOut.has(key)) leftOut.set(key, countAmong(host, query, ids, answerBy).then((hits) => leftOutOf(ids, hits)));
    return leftOut.get(key)!;
  };
  const run = (p: ScenePlan, from?: StretchAsked): Source => async (pg, pp) => {
    if (p.empty) return { count: 0, items: [] };
    if (p.among) {
      const ids = p.order || seed === null ? p.among : options.scroll ? drawn(p.among, seed) : shuffle([...p.among].sort(), seeded(seed));
      const size = Math.max(1, Math.min(MAX_PER_PAGE, pp < 0 ? MAX_PER_PAGE : pp || 25));
      return pageAmong(host, p.query, ids, { page: pg, limit: size, inOrder: ids !== p.among || p.order !== undefined, of: p.ofNames ? "names" : "history", ...(p.byAge ? { byAge: p.byAge } : {}), ...(answerBy !== undefined ? { answerBy } : {}) });
    }
    if (p.order) return findScenesInOrder(host, p.query, p.order, pg, pp);
    return findScenes(host, p.query, pg, pp, {
      counts: await options.counts(p.query),
      seed,
      hiding: options.hiding,
      ...(options.featured ? { featured: options.featured } : {}),
      ...(options.scroll ? { scroll: options.scroll } : {}),
      ...(from ? { from } : {}),
      ...(p.without ? { leftOut: await leftOutOfList(p.query, p.without) } : {}),
      ...(answerBy !== undefined ? { answerBy } : {}),
    });
  };
  /**
   * A list's count without its page: the Scenes left out are not read past for a page nobody shows.
   * A text search is read: it counts what it can reach, and which of those are left out only its rows say.
   */
  const countOf = async ({ without: ids, ...p }: ScenePlan, pp = 1): Promise<number> => {
    if (ids && p.query.query) return (await run({ ...p, without: ids })(1, pp)).count;
    const { count } = await run(p)(1, pp);
    return ids ? lessLeftOut(count, await leftOutOfList(p.query, ids)) : count;
  };
  /** A text search found nothing: refused when the Scenes it can reach (`MAX_BROWSE`) are all left out, and others may follow them. */
  const notAllLeftOut = async (p: ScenePlan) => {
    if (!p.empty && p.without && p.query.query) {
      const { hits } = await leftOutOfList(p.query, p.without);
      if (hits >= MAX_BROWSE + textRoom(p.query)) throw new ListTooLong(p.without.length);
    }
  };
  const plain = plan.plain;
  /**
   * Scrolled newest first, a reading by a Tag or a look and the words as typed are one list by date (3. above): one after the
   * other, the second would begin again with its newest. So too when the reading finds more than a text search gives: a list
   * that was the reading's alone from the 1,001st on left out Scenes it had shown before, as more were kept (2026-12-26, #208).
   */
  const asOne = Boolean(options.scroll !== undefined && plain && plan.typedToo && !plan.empty && !plain.empty && plain.query.query && seed === null && !plan.order && plan.query.sort === "released:desc");
  /** Scenes of a plan's list newest first from a place on. */
  const stretch = async (p: ScenePlan, from: StretchAsked): Promise<Stretch> => {
    if (p.empty) return { items: [], next: null };
    if (!p.among && !p.order) {
      for (let rows = from.rows; ; rows *= 2) {
        const { items, next = null } = await run(p, { ...from, rows })(1, limit);
        // Two lists read as one go on from a day, so a stretch of it alone would never end.
        if (!asOne || next === null || rows >= MAX_BROWSE || typeof from.place !== "number" || dayOf(items.at(-1)!) !== dayOf({ released: from.place })) return { items, next };
      }
    }
    // Scenes named one by one are read from the top.
    const below = (i: Item) => typeof from.place !== "number" || dayOf(i) <= dayOf({ released: from.place });
    for (let most = Math.min(MAX_BROWSE, from.rows); ; most = Math.min(MAX_BROWSE, 2 * most)) {
      const { items: all } = await run(p)(1, most);
      const items = all.filter(below);
      const ended = all.length < most || most === MAX_BROWSE;
      if (ended || items.length >= from.rows) return { items, next: ended ? null : (all.at(-1)!.released ?? 0) };
    }
  };
  const fromPlace = async (from: StretchAsked): Promise<FoundPage> => {
    const read = await stretch(plan, from);
    const count = plain && read.items.length === 0 && !plan.empty ? (await run(plan)(1, 1)).count : 0;
    const readsNone = plain !== undefined && read.items.length === 0 && count === 0;
    if (!plain || (!readsNone && !asOne)) return { count: 0, ...read, answeredBy: "read", ...textual(plan), ...(!plain && plan.query.query ? { asTyped: true as const } : {}) };
    const typed = await stretch(plain, from);
    const found = readsNone ? typed : joinedByDay(read, typed);
    return { count: 0, ...found, answeredBy: readsNone ? "typed" : "read", ...textual(plain), asTyped: true };
  };
  const limit = Math.max(1, Math.min(MAX_PER_PAGE, perPage < 0 ? MAX_PER_PAGE : perPage || 25));
  // Sorted by the Viewer's own rating (or plays): those first, in that order, then the rest.
  if (plan.order && plan.rest) {
    const start = (Math.max(1, page) - 1) * limit;
    const firsts = await windowOf(run(plan), start, limit, limit);
    const need = limit - firsts.items.length;
    // The Scenes left out of the rest are those first, already counted under the same criteria.
    if (plan.without) leftOut.set(JSON.stringify(plan.rest), Promise.resolve(leftOutOf(plan.without, firsts.count)));
    const restPlan: ScenePlan = { query: plan.rest, empty: false, ...(plan.without ? { without: plan.without } : {}) };
    if (need <= 0 && plan.without) return { count: firsts.count + (await countOf(restPlan, limit)), items: firsts.items, answeredBy: "read" };
    const others = await windowOf(run(restPlan), Math.max(0, start - firsts.count), Math.max(need, 0), limit);
    return { count: firsts.count + others.count, items: [...firsts.items, ...(need > 0 ? others.items : [])], answeredBy: "read" };
  }
  /** The age sort by the Scenes of the plan's longest any-of list (`scenesWithAny`), put in order here. */
  const byNames = async (): Promise<{ count: number; items: Item[]; answeredBy: AnsweredBy }> => {
    const [longest] = Object.entries(plan.query.facets ?? {}).filter(([f]) => f !== "stashId").sort((a, b) => b[1].length - a[1].length);
    if (!longest || longest[1].length < MIN_IDS) throw new UnsupportedFilter("sort by Age in the Scene beside this many Performers, Studios and Tags", true);
    const { [longest[0]]: _, ...facets } = plan.query.facets!;
    const left = new Set(plan.without);
    const ids = (await scenesWithAny(host, longest[0], longest[1], answerBy)).filter((id) => !left.has(id));
    const { count, items } = await pageAmong(host, { ...plan.query, facets }, ids, { page, limit, inOrder: false, byAge: plan.byAge!, of: "names", ...(answerBy !== undefined ? { answerBy } : {}) });
    return { count, items, answeredBy: "read" };
  };
  // Sorted by the Performers' Age in the Scene with two or more Featured genders: the list in
  // buckets (`age-sort.ts`), its count the whole list's. One Featured gender is a field sort, paged as any sort.
  if (plan.byAge && !plan.empty && !plan.order && !plan.among) {
    const ages = (await options.counts({ facets: { ages: [] } }).catch(() => null))?.keys("ages") ?? [];
    const buckets = ageBuckets(plan.query, ages.length > 0 ? ages : ALL_AGES, plan.byAge);
    const tooMany = (q: KindBrowseQuery) => valuesSent(q) > MAX_FACET_VALUES;
    // No age known to the counts: most buckets would be empty, and the page likely in the last.
    if (ages.length === 0 && buckets.some(tooMany)) return byNames();
    if (plan.without) {
      // Read once, and each bucket's counted here: Ether would be asked for every part of them at every age.
      const ids = plan.without;
      const { items } = await pageAmong(host, plan.query, ids, { page: 1, limit: ids.length, inOrder: true, ...(answerBy !== undefined ? { answerBy } : {}) });
      const all = leftOutOf(ids, items.length);
      for (const q of [plan.query, ...buckets]) leftOut.set(JSON.stringify(q), Promise.resolve({ ...all, hits: items.filter(matcher(q)).length }));
    }
    // Its later buckets leave out every age before them, which beside 200 names is more than Ether
    // takes: a page that reaches one is read by the names' Scenes instead.
    let reached = false;
    const fits = (q: KindBrowseQuery) => {
      reached ||= tooMany(q);
      return !reached;
    };
    const [count, items] = await Promise.all([
      countOf(plan),
      bucketPage(
        buckets,
        page,
        limit,
        async (q) => {
          if (!fits(q)) return 0;
          if (plan.without) inTime(answerBy, plan.without.length);
          const n = await exactCount(host, q);
          return plan.without ? lessLeftOut(n, await leftOutOfList(q, plan.without)) : n;
        },
        async (q, offset, need) => (fits(q) ? windowOf(run({ query: q, empty: false, ...(plan.without ? { without: plan.without } : {}) }), offset, need, limit) : { count: 0, items: [] }),
      ),
    ]);
    if (reached) return byNames();
    return { count, items, answeredBy: "read" };
  }
  // A list scrolled newest first is read on from a day.
  if (options.from) return fromPlace(options.from);
  // A history order is the Viewer's own list: answered as it is.
  if (!plain || plan.order) {
    const read = await run(plan)(page, perPage);
    if (read.count === 0) await notAllLeftOut(plan);
    return { ...read, answeredBy: "read", ...textual(plan), ...(plan.query.query ? { asTyped: true as const } : {}) };
  }
  const random = seed !== null;

  // 1. Title first: the words as typed, once, and the Scenes whose title they are; and with them
  // the Local Scenes the words as typed find (`localScenesTyped`).
  let probe: Item[] | null = null;
  let titled: Item[] = [];
  if (!random && !plain.empty && plain.query.query && mayBeTitle(plan.typed ?? "", plan.leftText ?? false, plan.notTitle ?? false) && host.kinds?.browse) {
    const got = await host.kinds.browse.call(host.kinds, KIND, forEther({ ...plain.query, limit: PROBE, total: "none" }));
    const whole = !got.nextCursor && got.items.length < PROBE;
    const items = got.items.filter(historyKeeps(plain));
    // Ether gives a text search best first, whatever is asked (`newestText`, `paging.ts`).
    if (whole) probe = [...items].sort(comparatorOf(plain.query.sort ?? "released:desc", undefined));
    titled = items.filter((i) => isTitleOf(plan.typed ?? "", i.title));
  }
  const local = await localScenesTyped(host, plain, random, options.localScenes);
  const roomBeside = (p: ScenePlan) => MAX_FACET_VALUES - facetValues(p.query) - (p.among || p.without ? HISTORY_ROOM : 0);
  const room = roomBeside(plan);
  const heads = [...titled, ...local.filter((i) => !titled.some((t) => t.id === i.id))].slice(0, Math.max(0, Math.min(MAX_TITLE_FIRST, room)));
  /** A list without these Scenes: the words as typed from the probe when it holds them all. */
  const others = (after: ScenePlan, firsts: Item[]): Source => {
    const ids = new Set(firsts.map((i) => i.id));
    if (after === plain && probe) return listed(probe.filter((i) => !ids.has(i.id)));
    if (ids.size <= roomBeside(after)) return run(without(after, [...ids]));
    // More than Ether leaves out: read with them and dropped here, as a text search has no place to go on from.
    return async (pg, pp) => {
      const { count, items } = await run(after)(1, Math.min(MAX_BROWSE, pg * pp + ids.size));
      const rest = items.filter((i) => !ids.has(i.id));
      const start = (pg - 1) * pp;
      return { count: Math.max(rest.length, count - ids.size), items: rest.slice(start, start + pp) };
    };
  };
  /** These Scenes, then those of `after` without them: the page asked of both, and how many follow. */
  const followed = async (firsts: Item[], after: ScenePlan) => {
    const start = (Math.max(1, page) - 1) * limit;
    const shown = firsts.slice(start, start + limit);
    const offset = Math.max(0, start - firsts.length);
    const need = limit - shown.length;
    return { shown, offset, need, rest: await windowOf(others(after, firsts), offset, need, limit) };
  };
  /** These Scenes, then the reading's and the words' as one list newest first (`asOne`). */
  const oneList = async (firsts: Item[], read: Awaited<ReturnType<Source>>): Promise<FoundPage> => {
    const top = Math.max(1, page) * limit;
    const typed = probe ? { count: probe.length, items: probe.slice(0, top) } : await run(plain!)(1, top);
    // Those both find: told here when every Scene of either is, else counted by Ether.
    const [some, others] = read.items.length >= read.count ? [read.items, plain!] : typed.items.length >= typed.count ? [typed.items, plan] : [];
    const twice = some ? some.filter((i) => queryMatches(others!.query, i)).length : (await run({ ...plan, query: { ...plan.query, query: plain!.query.query! } })(1, 1)).count;
    const ids = new Set(firsts.map((i) => i.id));
    const items = [...firsts, ...byDate(read.items, typed.items).filter((i) => !ids.has(i.id))].slice(top - limit, top);
    return { count: Math.max(read.count + typed.count - twice, top - limit + items.length), items, answeredBy: firsts.length > 0 ? "title" : "read", ...textual(plain!), asTyped: true };
  };
  /** The reading's Scenes past `heads`, when they do not fill a page and the words as typed follow them; null when they do not follow. */
  const fewRead = async (asked: ScenePlan, first?: { count: number; items: Item[] }): Promise<Item[] | null> => {
    if (!plan.typedToo || random || plain.empty || !plain.query.query) return null;
    const read = first ?? (await run(asked)(1, limit));
    // A page that is not full is the reading's last, whatever its number: a scroll's places move as Scenes come in ahead.
    const ranOut = read.items.length < limit;
    const filled = (n: number) => !ranOut && heads.length + n >= Math.max(1, page) * limit;
    if (filled(read.count) || read.count > MAX_BROWSE - heads.length) return null;
    if (read.items.length === read.count) return read.items;
    // The count of a walked list is an estimate until its end: a list with more than it says has not run out.
    const most = ranOut ? MAX_BROWSE : Math.min(MAX_BROWSE, Math.max(limit, read.count + 1));
    const { items } = await run(asked)(1, most);
    return items.length >= most || filled(items.length) ? null : items;
  };
  if (asOne && page * limit <= MAX_BROWSE) {
    const read = await run(plan)(1, Math.max(1, page) * limit);
    if (read.count > 0) return oneList(heads, read);
  }
  if (heads.length > 0) {
    const few = await fewRead(without(plan, heads.map((i) => i.id)));
    if (few) {
      const { shown, rest } = await followed([...heads, ...few], plain);
      return { count: heads.length + few.length + rest.count, items: [...shown, ...rest.items], answeredBy: "title", ...textual(plain), asTyped: true };
    }
    const found = await followed(heads, plan);
    const { shown, offset, need } = found;
    let { rest } = found;
    // The reading has nothing but the title: the rest of the words as typed follows.
    const onlyTitled = rest.count === 0;
    if (onlyTitled) rest = await windowOf(others(plain, heads), offset, need, limit);
    return { count: heads.length + rest.count, items: [...shown, ...rest.items], answeredBy: "title", ...textual(plan), ...(onlyTitled ? { asTyped: true as const } : {}) };
  }

  // 2. The reading; when it finds nothing, the words as typed.
  const read = await run(plan)(page, perPage);
  if (read.count > 0 || read.items.length > 0) {
    const few = await fewRead(plan, read);
    if (!few) return { ...read, answeredBy: "read", ...textual(plan) };
    const { shown, rest } = await followed(few, plain);
    return { count: few.length + rest.count, items: [...shown, ...rest.items], answeredBy: "read", ...textual(plain), asTyped: true };
  }
  await notAllLeftOut(plan);
  const typed = probe ? await listed(probe)(page, limit) : await run(plain)(page, perPage);
  if (typed.count === 0) await notAllLeftOut(plain);
  return { ...typed, answeredBy: "typed", ...textual(plain), asTyped: true };
}
