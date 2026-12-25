// A Scene list in random order, the same for the same seed: `randomPage` reads one page of it, and
// `drawn` orders a list that grows as it is scrolled. `randomSeed` is the seed a Stash sort asks for.
// The random order of Performers, Studios and Tags is `random-order.ts`.

import { changedSince } from "../catalogue/scene-writes.ts";
import type { Host, KindBrowseQuery, KindPage } from "../host.ts";
import { instanceMemory } from "../instance-memory.ts";
import { LOCAL_FILE_FIELD } from "../local/file-marks.ts";
import { fnv1a } from "../local/store.ts";
import { agesCounted, asksAge, countsKnowAge } from "./age-query.ts";
import { matcher } from "./browse-match.ts";
import { readPlaces, type LibraryPlaces, type SceneCounts } from "./counts.ts";
import { inTime, ListTooLong } from "./criteria.ts";
import { countKey, estimateScenes, etherOnly, exactCount, positiveTerms, releasedRanges, visibleScenes, walkCount, type Library } from "./estimates.ts";
import { knownCount, viewerScope } from "./exact.ts";
import { readPlace } from "./places.ts";
import { forget, keep, recall, type Position, type Remembered } from "./positions.ts";
import { browser, byIds, cursors, excludedHits, learnRefPrefix, lessLeftOut, listsWith, MAX_BROWSE, refusedCursor, seekCursor, textRows, type Browse, type Item, type LeftOut } from "./scene-browse.ts";
import { placesWithin, stretchesOf } from "./stretches.ts";

/** What a random order takes of a page's options (`PageOptions`, `paging.ts`, says what each is). */
export interface RandomOptions {
  featured?: string[];
  hiding?: string;
  leftOut?: LeftOut;
  answerBy?: number;
  scroll?: string;
}

/** A small seeded generator (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(list: T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** These ids in a random order of the seed's in which each one's place beside the others stays as more come: for a list that grows as it is scrolled (`scroll.ts`). */
export function drawn(ids: string[], seed: number): string[] {
  const at = new Map(ids.map((id) => [id, seeded((fnv1a(id) ^ seed) >>> 0)()]));
  return [...ids].sort((a, b) => at.get(a)! - at.get(b)! || (a < b ? -1 : 1));
}

/**
 * The seed of a Stash random sort: `random_123` → 123. Plain `random` has one for each hour, so an
 * app that pages through it meets the same order; but a first page of one Scene is an app asking for
 * any Scene (StashFlow's Random Scene button, which asks up to three times for one that is not the
 * Scene open), so each such ask has a seed of its own.
 */
export function randomSeed(sort: string | null | undefined, page: { page: number; perPage: number }, now = Date.now()): number | null {
  if (!sort || !/^random(_\d+)?$/.test(sort)) return null;
  const m = /^random_(\d+)$/.exec(sort);
  if (m) return Number(m[1]) % 2 ** 32;
  return page.page <= 1 && page.perPage === 1 ? Math.floor(Math.random() * 2 ** 32) : Math.floor(now / 3_600_000);
}

/**
 * A list this small is shuffled whole; of a larger one that is not walked, as many Scenes are
 * drawn from all its dates. About 1.5 s to read on live (2026-12-25: 1,000 rows took 0.48 s), once
 * an instance (`shuffles`).
 */
export const SHUFFLE_ALL_UPTO = 3000;
/** The stretches of a larger list those Scenes are drawn from, each from a random place. */
const DRAWS = 4;

/** The Scenes a random order shuffles, by id, as an instance read them: the whole list, or (`seed`) those drawn for one order. */
interface Shuffled {
  at: number;
  ids: string[];
  seed?: number;
  /** Ether's count of the list then; absent where it was asked none. */
  total?: number;
}
/** Lists held for their random pages, at most, and for how long: a page asks only its own Scenes then. */
const SHUFFLES = 8;
const SHUFFLE_TTL_MS = 5 * 60_000;
const shuffles = instanceMemory(() => new Map<string, Shuffled>());

/**
 * The Scenes a random order of this list shuffles: all of them up to `SHUFFLE_ALL_UPTO`, else that
 * many drawn from `DRAWS` places of the library (`places.ts`), each stretch going on from the newest
 * when it meets the list's end, so that no date is left to chance less than another. Of a text search those of the first 1,000, which is all
 * Ether gives (`textPage`); of a list with an age the newest 1,000, as Ether is asked no total of one.
 * Scenes left out here are read past, not counted among them.
 */
async function toShuffle(host: Host, browse: Browse, base: KindBrowseQuery, seed: number, aged: boolean, { leftOut, answerBy }: RandomOptions): Promise<{ items: Item[]; drawn: boolean; total?: number }> {
  const listed = listsWith(leftOut);
  const page = async (q: KindBrowseQuery): Promise<KindPage> => {
    if (leftOut) inTime(answerBy, leftOut.ids.size);
    const got = await browse({ ...base, ...q });
    return { ...got, items: got.items.filter(listed) };
  };
  if (base.query && leftOut) return { items: await textRows(browse, base, leftOut, answerBy), drawn: false };
  const first = await page({ limit: MAX_BROWSE, total: aged ? "none" : "exact" });
  const rest = async (cursor: string | undefined, most: number): Promise<Item[]> => {
    const out: Item[] = [];
    while (cursor && out.length < most) {
      const got = await page({ limit: leftOut ? MAX_BROWSE : Math.min(MAX_BROWSE, most - out.length), cursor, total: "none" });
      out.push(...got.items);
      cursor = got.nextCursor;
    }
    return out.slice(0, most);
  };
  const total = first.total === undefined ? {} : { total: first.total };
  const newest = async (most: number) => ({ items: [...first.items, ...(await rest(first.nextCursor, most - first.items.length))], drawn: false, ...total });
  if (base.query || !first.nextCursor) return { items: first.items, drawn: false, ...total };
  if (aged) return newest(MAX_BROWSE);
  if ((lessLeftOut(first.total, leftOut) ?? 0) <= SHUFFLE_ALL_UPTO || !cursors(host).seeking) return newest(SHUFFLE_ALL_UPTO);
  const spread = await placesToRead(host, browse);
  if (!spread) return newest(SHUFFLE_ALL_UPTO);
  const random = seeded(seed);
  const found = new Map<string, Item>();
  const each = SHUFFLE_ALL_UPTO / DRAWS;
  try {
    for (let i = 0; i < DRAWS; i++) {
      const at = readPlace(spread.places[Math.floor(random() * spread.places.length)]!);
      const stretch = await rest(spread.cursor(at.released, at.id), each);
      if (stretch.length < each) stretch.push(...first.items.slice(0, each - stretch.length));
      for (const item of stretch) found.set(item.id, item);
    }
  } catch (caught) {
    if (!refusedCursor(caught)) throw caught;
    cursors(host).seeking = false;
    return newest(SHUFFLE_ALL_UPTO);
  }
  return { items: [...found.values()], drawn: true, ...total };
}

/**
 * A page of a list's Scenes read once and shuffled: every page of one seed is a slice of the same
 * order, and the count is what can be paged. With no library stamp (`stamped`), a page that reaches the end
 * of what was read asks Ether's count of the list first, and a list that grew is read again, its order kept (`drawn`). So is one scrolled (`options.scroll`),
 * once a Scene was written since it was read.
 */
async function shuffledPage(host: Host, browse: Browse, base: KindBrowseQuery, page: number, limit: number, seed: number, aged: boolean, stamp: string, stamped: boolean, options: RandomOptions): Promise<{ count: number; items: Item[] }> {
  const start = (Math.max(1, page) - 1) * limit;
  const grows = options.scroll !== undefined;
  const slice = (ids: string[]) => (grows || !stamped ? drawn(ids, seed) : shuffle(ids, seeded(seed))).slice(start, start + limit);
  const held = shuffles(host);
  const key = JSON.stringify([viewerScope(host), base, stamp, options.leftOut?.key ?? ""]);
  const mine = held.get(key);
  const unchanged = async ({ total }: Shuffled) => total === undefined || (await browse({ ...base, limit: 1, total: "exact" })).total === total;
  if (mine && Date.now() - mine.at < SHUFFLE_TTL_MS && (mine.seed === undefined || mine.seed === seed) && (!grows || start + limit < mine.ids.length || !(await changedSince(host, mine.at))) && (stamped || start + limit < mine.ids.length || (await unchanged(mine)))) {
    const items = await byIds(browse, slice(mine.ids), base.sort);
    // One gone since: the list is read again.
    if (items) return { count: mine.ids.length, items };
  }
  const { items: all, drawn: ofSeed, total } = await toShuffle(host, browse, base, seed, aged, options);
  held.delete(key);
  if (held.size >= SHUFFLES) held.delete(held.keys().next().value!);
  const byId = new Map(all.map((i) => [i.id, i]));
  const ids = all.map((i) => i.id);
  held.set(key, { at: Date.now(), ids, ...(ofSeed ? { seed } : {}), ...(total !== undefined ? { total } : {}) });
  return { count: all.length, items: slice(ids).map((id) => byId.get(id)!) };
}

/**
 * Whether all a query asks is that Scenes be left out by mark or id (the hidden ones,
 * `local/hidden.ts`; those a Viewer played, for "never played"): the library but for those, not a
 * filtered list.
 */
const onlyLeavesOut = (q: KindBrowseQuery): boolean =>
  Object.entries(q.excludeFacets ?? {}).every(([field, values]) => field === "stashId" || (field === LOCAL_FILE_FIELD && values.join() === "no")) &&
  Object.keys(q.facets ?? {}).length + Object.keys(q.allFacets ?? {}).length === 0;

/** The library's places, and the cursors that start at one; null when it has none, or Ether takes no cursor written here. */
interface Spread extends LibraryPlaces {
  cursor: (released: number, id?: string) => string;
}
async function placesToRead(host: Host, browse: Browse): Promise<Spread | null> {
  const known = cursors(host);
  if (!known.seeking) return null;
  const held = await readPlaces(host).catch(() => null);
  if (!held) return null;
  if (known.refPrefix === null) {
    const one = await browse({ sort: "released:desc", limit: 1, total: "none" });
    learnRefPrefix(host, one.nextCursor, one.items.at(-1));
  }
  const prefix = known.refPrefix;
  if (prefix === null) return null;
  return { ...held, cursor: (released, id) => seekCursor(true, released, id === undefined ? " " : prefix + id) };
}

/**
 * Where a share is tried, and how many Scenes at each: some 0.1 s, once a list. A list by age has only
 * this to go by, as Ether is asked no total of one: 0.7 s.
 */
const TRIES = 8;
const TRIES_AGED = 64;
const TRY_ROWS = 10;

/**
 * The share of these places' Scenes that `passes` keeps, for a filter the Scene counts say nothing
 * of (a number of Performers): what it keeps of a few Scenes at places evenly apart. Remembered with
 * the list, whatever the seed, so that every page of it is read the same way.
 */
async function triedShare(host: Host, browse: Browse, spread: Spread, places: string[], list: string, stamp: string, tries: number, passes: (item: Item) => boolean): Promise<number> {
  const r: Remembered = (await recall(host, list, stamp, 1)) ?? { stamp, known: [], total: 0, pages: new Map() };
  if (r.share !== undefined) return r.share;
  let read = 0;
  let kept = 0;
  for (let i = 0; i < tries; i++) {
    const at = readPlace(places[Math.floor(((i + 0.5) * places.length) / tries)]!);
    const { items } = await browse({ sort: "released:desc", limit: TRY_ROWS, cursor: spread.cursor(at.released, at.id), total: "none" });
    read += items.length;
    kept += items.filter(passes).length;
  }
  r.share = read > 0 ? kept / read : 0;
  await keep(host, list, r, true);
  return r.share;
}

/**
 * Ether's count of a list, asked once while the library is unchanged: null when Ether failed to give
 * it. In a library of `many` Scenes that is noted before it is asked, as a count past the time an
 * answer has ends the whole answer.
 */
async function countOnce(host: Host, query: KindBrowseQuery, lib: Library, hiding: string, many: boolean): Promise<number | null> {
  const list = JSON.stringify({ uncounted: query });
  const stamp = `${lib.stamp ?? ""}|${hiding}`;
  const known = lib.stamp ? (await knownCount(host, lib.stamp, countKey(query, hiding))).n : undefined;
  if (known !== undefined) return known;
  if (await recall(host, list, stamp, 1)) return null;
  const note = () => keep(host, list, { stamp, known: [], total: 0, pages: new Map() }, true);
  if (many) await note();
  const n = await exactCount(host, query);
  if (n === null && !many) await note();
  if (n !== null && many) await forget(host, list, stamp);
  return n;
}

/** The stretches shuffled together, and the fewest Scenes one is made of. */
const STRETCHES = 4;
const STRETCH_LEAST = 10;
/** Stretches are cut for this much of a page: with a few Scenes of them left out, most pages still need no more than one lot. */
const STRETCH_FOR = 1.1;
/**
 * The least share of the library, or of its dates, a list read this way keeps: one Scene in 50 as the
 * user guide says, and somewhat less since how many Scenes a range of dates holds is told by its places.
 */
const SPREAD_MIN_SHARE = 1 / 60;
/** A page this many past the last one remembered is read from about where it starts, not through those between. */
const READ_THROUGH = 3;

/** Orders of stretches an instance holds, by seed and number: of 32,768 one takes about 0.2 s to make. */
const ORDERS = 4;
const orders = instanceMemory(() => new Map<string, number[]>());
function stretchOrder(host: Host, seed: number, count: number): number[] {
  const held = orders(host);
  const key = `${seed}|${count}`;
  const order = held.get(key) ?? shuffle(Array.from({ length: count }, (_, i) => i), seeded(seed));
  held.delete(key);
  if (held.size >= ORDERS) held.delete(held.keys().next().value!);
  held.set(key, order);
  return order;
}

/** A list as `spreadPage` reads it. */
interface SpreadList {
  /** Its places: the library's, or those of its dates. */
  places: string[];
  dates: [number, number] | undefined;
  /** Scenes the Viewer sees from one of them to the next, and the share of those the list keeps. */
  apart: number;
  share: number;
  keeps: (item: Item) => boolean;
  /** Its count, and whether it is Ether's own, not an estimate. */
  count: number;
  counted: boolean;
  /** What its pages are remembered by; with Scenes left out by id, as those played are from "never played", also the list by any such ids, and by none. */
  key: string;
  without?: { some: string; none: string };
  stamp: string;
}

/**
 * A page of a random order of the library, or of a list that keeps a good share of it. Its places
 * cut it into stretches (`stretches.ts`), about as long as gives a page from `STRETCHES` of them.
 * The seed puts the stretches in order; they are read whole, a lot of `STRETCHES` at a time, and
 * those shuffled together. So every Scene comes once, and a page reads about its own rows whatever
 * the library's size. Where a page ends is remembered (`Position`), as are the ids its lot has
 * left, since what is left out, or came since the places were taken, makes some stretches shorter
 * or longer than others. A page asked before those above it starts as far down the lots as it is
 * down the list (`Position.about`). One read to its end is counted by that. A page there is no time
 * to fill is refused (`ListTooLong`), never short; what was read of it is kept, for when it is asked
 * again (`Remembered.sofar`). The stretches stay as they were cut for the list's first page, though
 * its count, by which they are cut, changes: Scenes are looked up and played while it is scrolled.
 */
async function spreadPage(host: Host, browse: Browse, spread: Spread, of: SpreadList, page: number, limit: number, seed: number, answerBy: number | undefined): Promise<{ count: number; items: Item[] }> {
  const { places, dates, apart, share, keeps, count, counted, key, without, stamp } = of;
  const blank = (): Remembered => ({ stamp, known: [], total: count, pages: new Map() });
  const r: Remembered = (await recall(host, key, stamp, page)) ?? blank();
  if (r.step === undefined) {
    const fit = Math.max(1, Math.round(Math.max(STRETCH_LEAST, (limit * STRETCH_FOR) / STRETCHES / share) / apart));
    // Scrolled on after a play: as the list was cut before it. A list just begun is cut anew when much more, or less, is left out now.
    let was = without && (await recall(host, without.some, stamp, 1))?.step;
    if (without && page > 1) was ??= (await recall(host, without.none, stamp, 1))?.step;
    r.step = was !== undefined && (page > 1 || (fit < was * 2 && was < fit * 2)) ? was : fit;
    if (without && r.step !== was) await keep(host, without.some, { ...blank(), step: r.step }, true);
  }
  const { known, step } = r;
  // A stretch's length and how much that varies: not at all where the Viewer sees a Scene at every place.
  const batch = Math.min(MAX_BROWSE, Math.ceil(step * apart + Math.sqrt(step * apart * Math.abs(apart - 1))) + 2);
  const inTimeBrowse: Browse = (q) => {
    inTime(answerBy, count, "random");
    return browse(q);
  };
  const stretches = stretchesOf({ places, dates, step, batch, cursor: spread.cursor, browse: inTimeBrowse });
  const order = stretchOrder(host, seed, stretches.count);
  const lots = Math.ceil(order.length / STRETCHES);
  const lot = async (n: number): Promise<Item[]> => {
    const together: Item[] = [];
    for (const s of order.slice(n * STRETCHES, (n + 1) * STRETCHES)) together.push(...(await stretches.read(s)).filter(keeps));
    return shuffle(together, seeded((seed ^ Math.imul(n + 1, 0x9e3779b1)) >>> 0));
  };

  if (r.est !== count) {
    // Scenes came or went since: the end may be elsewhere.
    r.est = count;
    r.exact = false;
    while (known.at(-1) === null) known.pop();
  }
  known[0] = { cursor: "0", skip: 0, phase: 1 };
  // The end was read, and Ether counts more: some came to the parts read before.
  const total = () => (r.exact ? Math.max(r.total, counted ? count : 0) : count);

  let from = page;
  while (known[from - 1] === undefined) from--;
  let at = known[from - 1] ?? null;
  let items: Item[] = [];
  if (at && page - from > READ_THROUGH) {
    const start = (page - 1) * limit;
    if (start >= total()) return { count: total(), items: [] };
    from = page;
    if (r.sofar?.page === page) at = r.sofar.at;
    else {
      const down = (start / total()) * lots;
      const n = Math.floor(down);
      const scenes = await lot(n);
      const skip = Math.floor(scenes.length * (down - n));
      at = { cursor: String(n), skip, phase: 1, about: true };
      r.pages.set(page, scenes.slice(skip).map((i) => i.id));
    }
  }
  /** What a page refused for time had found, and where it goes on. */
  const resumed = async (start: Position): Promise<{ items: Item[]; read: number; up: number | undefined } | null> => {
    const so = r.sofar;
    if (so?.page !== from || so.at.cursor !== start.cursor || so.at.skip !== start.skip) return null;
    const found = await byIds(inTimeBrowse, so.ids, "released:desc");
    // One gone since: from the start.
    return found && { items: found, read: so.read, up: so.up };
  };
  for (; at && from <= page; from++) {
    const start: Position = at;
    const before = await resumed(start);
    items = before?.items ?? [];
    let read = before?.read ?? Number(at.cursor);
    let up = before?.up ?? Number(start.cursor);
    let skip = before ? 0 : at.skip;
    /** Reads on, or keeps what was read when there is no time to. */
    const orKeep = async <T>(reading: Promise<T>): Promise<T> => {
      try {
        return await reading;
      } catch (caught) {
        if (caught instanceof ListTooLong && (read > Number(start.cursor) || up < Number(start.cursor))) {
          r.sofar = { page: from, at: start, read, ...(up < Number(start.cursor) ? { up } : {}), ids: items.map((i) => i.id) };
          await keep(host, key, r, true);
        }
        throw caught;
      }
    };
    while (items.length < limit && read < lots) {
      // What the page above left of this lot, by id; read again when one is gone.
      let ids: string[] | undefined = items.length === 0 && skip > 0 ? r.pages.get(from) : undefined;
      let taken = ids ? await orKeep(byIds(inTimeBrowse, ids.slice(0, limit), "released:desc")) : null;
      if (!ids || !taken) {
        const rest = (await orKeep(lot(read))).slice(skip);
        taken = rest.slice(0, limit - items.length);
        ids = rest.map((i) => i.id);
      }
      items.push(...taken);
      if (taken.length < ids.length) {
        skip += taken.length;
        r.pages.set(from + 1, ids.slice(taken.length));
      } else {
        read++;
        skip = 0;
      }
    }
    if (start.about) {
      // The end where the count says it is; come sooner, the page is the list's last Scenes.
      const want = Math.min(limit, Math.max(0, total() - (from - 1) * limit));
      for (; read >= lots && up >= 0 && items.length < want; up--) {
        const scenes = await orKeep(lot(up));
        items.unshift(...(up === Number(start.cursor) ? scenes.slice(0, start.skip) : scenes).slice(-(want - items.length)));
      }
      items = items.slice(0, want);
    }
    at = read < lots ? { cursor: String(read), skip, phase: 1, ...(start.about ? { about: true as const } : {}) } : null;
    // Only a page read through from the first says where the list ends.
    if (at || !start.about) known[from] = at;
    if (!at && !start.about) {
      r.total = (from - 1) * limit + items.length;
      r.exact = true;
    }
  }
  if (from <= page) items = [];
  delete r.sofar;
  await keep(host, key, r, true);
  const shown = (page - 1) * limit + items.length;
  return { count: r.exact ? total() : Math.max(count, items.length > 0 ? shown + (at ? 1 : 0) : 0), items };
}

/**
 * A page in random order, the same for the same seed and page. The library, and a list that keeps
 * `SPREAD_MIN_SHARE` of it, or of the dates it asks, by `spreadPage`; any other is read once and
 * shuffled (`shuffledPage`). Neither repeats a Scene on a later page. A list with an age
 * that neither way answers in time is its own page `newest` first, shuffled.
 */
export async function randomPage(
  host: Host,
  query: KindBrowseQuery,
  page: number,
  limit: number,
  seed: number,
  counts: SceneCounts | null | undefined,
  lib: Library | undefined,
  walkFrom: number,
  options: RandomOptions,
  newest: () => Promise<{ count: number; items: Item[] }>,
): Promise<{ count: number; items: Item[] }> {
  const browse = browser(host);
  const { answerBy, featured, hiding, leftOut } = options;
  const base: KindBrowseQuery = { ...query, sort: "released:desc" };
  const aged = asksAge(query);
  // The query as the Scene counts know it: an age that is the Featured Performers' is estimated
  // and counted from the tally, as any facet is; another's narrows no estimate, so its share is not known.
  const counted = agesCounted(query, featured);
  const tallied = !aged || countsKnowAge(query, featured);
  const filtered = aged || Object.keys(query.anyGroups ?? {}).length > 0 || !onlyLeavesOut(query);
  const least = Math.min(walkFrom, SHUFFLE_ALL_UPTO);
  const stamp = `${lib?.stamp ?? ""}|${hiding ?? ""}`;
  // Few enough to be read whole, as far as the counts tell: a range of dates they know by the year alone.
  const upper = lib && tallied ? estimateScenes({ ...counted, facets: { ...counted.facets, released: [] } }, counts, lib) : null;
  const few = filtered && upper !== null && (upper <= least || upper / lib!.scenes < SPREAD_MIN_SHARE);
  const spread = etherOnly(query) || few || (filtered && !lib) ? null : await placesToRead(host, browse);
  /** Sized by a trial: Ether is asked no total of it, here or as it is shuffled. */
  let guessed = false;
  /** Ether's own count of it. */
  let ethers = !filtered;
  if (spread) {
    const visible = filtered ? lib!.scenes : await visibleScenes(host);
    const ranges = releasedRanges(query);
    const dates: [number, number] | undefined = ranges ? [Math.min(...ranges.map((r) => r[0])), Math.max(...ranges.map((r) => r[1]))] : undefined;
    const places = dates ? placesWithin(spread.places, dates) : spread.places;
    const apart = visible / spread.places.length;
    const among = places.length * apart;
    const passes = matcher(query);
    const near = `${hiding ?? ""}|${spread.stamp}`;
    const tried = async (tries: number) => among * (await triedShare(host, browse, spread, places, JSON.stringify({ tried: query }), near, tries, passes));
    let all = visible;
    let leastShare = SPREAD_MIN_SHARE;
    if (filtered && among > 0) {
      if (upper !== null && !ranges) all = await walkCount(counted, counts!, lib!, (q) => exactCount(host, q), walkFrom);
      else if (aged) {
        // A trial may say half of what a list keeps, seldom less. A small list goes this way too: read whole it would be cut at its newest 1,000 (`toShuffle`).
        all = Math.round(await tried(TRIES_AGED));
        guessed = true;
      } else {
        // Counted by Ether unless it reads too many rows for it, those a Rule hides among them: a trial
        // cannot tell 3,000 Scenes from 4,000, nor one in 50 from one in 80.
        const many = counts!.scenes > walkFrom;
        const tooMany = many && ((await tried(TRIES)) / among) * counts!.scenes > walkFrom;
        const n = tooMany ? null : await countOnce(host, query, lib!, hiding ?? "", many);
        all = n ?? Math.round(await tried(TRIES));
        guessed = n === null;
        ethers = n !== null;
      }
      if (guessed) leastShare /= 2;
      // Few enough to be read whole.
      else if (all <= least) all = 0;
    }
    const count = lessLeftOut(Math.max(0, all - (await excludedHits(browse, query))), leftOut);
    const share = among > 0 ? Math.min(1, count / among) : 0;
    if (all > 0 && share >= leastShare) {
      const listed = listsWith(leftOut);
      const { stashId = [], ...excludeFacets } = query.excludeFacets ?? {};
      const none = JSON.stringify({ random: seed, query: { ...query, excludeFacets }, limit });
      const some = stashId.length > 0 || leftOut !== undefined;
      const key = some ? JSON.stringify({ random: seed, query, limit, leftOut: leftOut?.key }) : none;
      const of: SpreadList = { places, dates, apart, share, keeps: (item) => listed(item) && passes(item), count, counted: ethers, key, ...(some ? { without: { none, some: `${none}|some` } } : {}), stamp: near };
      try {
        return await spreadPage(host, browse, spread, of, page, limit, seed, answerBy);
      } catch (caught) {
        if (!refusedCursor(caught)) throw caught;
        cursors(host).seeking = false;
      }
    }
  }
  // An age beside a Tag, Performer or Studio of many Scenes is one Ether does not list in time
  // (`sceneList`): the list's own page.
  if (aged && lib && positiveTerms(query).length > 0 && (estimateScenes(agesCounted(query), counts, lib) ?? 0) > walkFrom) {
    // No random order to be had in time: the page the list has newest first, its Scenes shuffled.
    const { count, items } = await newest();
    return { count, items: shuffle(items, seeded((seed ^ Math.imul(page, 0x9e3779b1)) >>> 0)) };
  }
  return shuffledPage(host, browse, base, page, limit, seed, aged || guessed, stamp, lib?.stamp !== undefined, options);
}
