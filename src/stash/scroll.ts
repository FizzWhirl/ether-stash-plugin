// A list scrolled page by page while a source still adds Scenes to it: a search, and a Studio's,
// Performer's or Tag's page in any order, random order among them.
//
// Each page fetches the source's next Scenes within its own request (`lookups/lookups.ts`), and in
// the app's sort some belong ahead of the pages shown. Counted from the top, page 2 would then
// repeat Scenes of page 1 and pass over the new ones. So each Viewer's list remembers which Scenes
// each of its pages showed, and:
//
// - **Page 1 begins again**, sorted as the list is now.
// - **A page asked again answers the Scenes it showed**, those the Viewer can still see, in whatever
//   order the pages are asked; one that lost Scenes, or was short, is filled up.
// - **Any other page** goes on from where the page before it ended, passing over what other pages
//   showed; and once the list has ended there, it shows what came since page 1 and no page showed yet
//   (`scenesCame`), the first to come first. So the sort holds for what was held as it was passed,
//   and what belongs further up comes at the list's end.
//
// **Newest first**, a search and a list of one Studio, Performer or Tag have a rule of their own
// (`byDay`). Each source knows it down to a day (`lookups/lookups.ts`), and a page past the first shows no
// Scene released before the least far of them, so what a source adds later belongs below it. It goes on from
// the day the page before it is whole to (`Shown.day`), not from a place, which Scenes added ahead would move. The list ends
// once each source is at its end. A page not full before that is not found yet (`PageNotFoundYet`).
//
// **A source that is down** takes no part from then on in the scroll (`takingPart`), whatever the order, so the
// other's Scenes are shown to their end. It is asked again there, and what it then has comes last.
//
// A page costs a few reads of its own size, however deep. A **text search** is the exception: Ether
// gives it no cursor and at most 1,000 Scenes, so a page is read from the top, as `textPage` reads any
// (`paging.ts`): it is the first Scenes no other page showed, and what belongs further up comes next.
//
// **In random order** the list is read in the seed's order (`random-scenes.ts`), of what is held as each
// page is asked, and at its end comes every Scene of it no page showed, whenever it was added: the
// order holds 3,000 Scenes of a long list, and a plain `random` has another seed each hour. So it is
// scrolled this way with no source asked, too (`mayScroll`): Scenes that come have their places all over the order,
// and a recount cuts it anew. What came is looked for only when the list holds more than was shown, or a Scene
// was written since (`changedSince`): the last page of an unchanged Catalogue costs no read more.
//
// **A ThePornDB Scene Merged into StashDB's meanwhile** (`theporndb/merge.ts`) was shown as that
// one: its twin is passed over, and stands in its place on a page asked again.
//
// **The scroll before the last is kept too**: page 1 asked again while an app scrolls on (a second
// tab, a screen returned to) begins another, and each later page goes to the one that holds the
// page before it.
//
// **What it does not promise:** two later pages asked at the same moment, as Scenes come in ahead,
// may show some twice; a scroll longer than `MOST_SCENES`, or not used for a day, forgets its oldest
// pages; and Scenes that leave the list meanwhile may move a few unseen, until page 1 is asked again. A first
// page shows what is held though a source did not get as far: newest first, the second may then begin with newer Scenes.

import { releasedAt } from "../catalogue/item.ts";
import { changedSince } from "../catalogue/scene-writes.ts";
import type { Host } from "../host.ts";
import { knownFrom, type Known, type SourceAsked } from "../lookups/lookups.ts";
import { sha256Hex } from "../playback/sha256.ts";
import { readJSON } from "../storage.ts";
import { mergesSince } from "../theporndb/merge.ts";
import { viewerScope } from "./exact.ts";
import { PageNotFoundYet } from "./list-places.ts";
import { cameAfter, MAX_PER_PAGE, type CameSince, type Place } from "./paging.ts";
import { base64url, heldScenes, MAX_BROWSE, unbase64url } from "./scene-browse.ts";
import type { FoundScenes, InScroll } from "./scene-finder.ts";
import { trendingWord, type FindFilter } from "./scenes.ts";
import { isoDate } from "./stash-scene.ts";

const PREFIX = "stash/scroll/";
/** When each scroll's record was last used, and its size: what `makeRoom` drops by. */
const INDEX = "stash/scroll-index";
const KEPT_MS = 24 * 3600_000;
/** Records kept, and their bytes together (the one in hand aside): the longest unused go first. */
const MOST_LISTS = 64;
const MOST_BYTES = 2 * 1024 * 1024;
/** A record's size is told to the index anew each time it grew by this. */
const SIZE_STEP = 64 * 1024;
/** Scenes one scroll remembers: past ThePornDB's 10,000 a list. */
const MOST_SCENES = 20_000;
/** Reads one page takes at most, of the list and of what came since page 1. */
const MOST_READS = 40;
/** Kept back from the answer's end for the record; the Scenes' details take what is left (`filledIn`). A source that hangs leaves 2 s, in which a list must be read to its end. */
const REST_MS = 1_000;
/** Pages asked at once, page 1 among them, begin one scroll. */
const AT_ONCE_S = 15;
/** What came is read from this much earlier than known: Ether's clock says when, and notes it before a slow write is done. */
const EARLIER_S = 30;

/**
 * A page as shown: its Scenes (`packed`, joined by commas), and where the next goes on: after the last page of the
 * list it read to its end, or newest first from its `day`, the release day (seconds) no older than which every Scene
 * is shown; none, from the list's first.
 */
interface Shown {
  ids: string;
  end: number;
  day?: number;
}

/** One scroll of a list, from its page 1. */
interface Scroll {
  id: string;
  /** When it began (seconds). */
  began: number;
  pages: Record<string, Shown>;
  /** The list's count as last read. */
  count: number;
  /** A text search, read from its top. */
  text?: true;
  /** The sources that take no part any more (`takingPart`), and the asks in a row that got none further. */
  out?: string[];
  stalls?: number;
  /** What came is shown up to here (seconds); when absent from `began`, or in random order from the first Scene (`scenesCame`). */
  came?: number;
}

/** A list's last two scrolls, the newest first. */
interface ScrollRecord {
  scrolls: Scroll[];
  /** When its first page was last said to be not found yet (seconds; `mayWaitForFirst`). */
  waited?: number;
}

/** The list as `scrolledPage` reads it. */
export interface ScrolledList {
  /** A page of it as sorted now. `scroll`: whose places in the list it goes by, or where it is read from. */
  find(filter: FindFilter, scroll: InScroll): Promise<FoundScenes>;
  /** What came after a moment to the list as `find` last read it (`scenesCame`). */
  came(after: string, limit: number): Promise<CameSince>;
  /** It is read newest first (`isNewestFirst`). */
  newestFirst: boolean;
  /** When the answer is due. */
  answerBy?: number;
  /** What each source asked for this page did (`FoundScenesAsked.sources`). */
  sources?: SourceAsked[];
}

/** A page of a scroll, and how far the list is known from the sources that take part in it. */
export type ScrolledPage = FoundScenes & { known: Known };

const isRandom = (filter: FindFilter): boolean => filter.sort?.startsWith("random") === true;

/** Whether a list needs its scroll remembered: Scenes a source adds may belong ahead of what was shown. */
export function mayShift(filter: FindFilter): boolean {
  const { q, sort, direction, per_page: size } = filter;
  if ((size ?? 25) < 1 || (size ?? 25) > MAX_PER_PAGE) return false;
  // One Scene of a plain `random` is any Scene, asked anew each time (`randomSeed`).
  if (isRandom(filter)) return !(sort === "random" && size === 1);
  return Boolean(q?.trim()) || direction === "ASC" || !(sort === "date" || !sort);
}

/** Newest first; not "trending" or a Group, lists in their own order whatever is asked. */
export const isNewestFirst = ({ q, sort, direction }: FindFilter, { groups, movies }: Record<string, unknown> = {}): boolean =>
  direction !== "ASC" && (sort === "date" || !sort) && !trendingWord(q ?? "").trending && !groups && !movies;

/** Whether a list is scrolled so: with a source asked for it (`asked`), random order without one too. `sources`: it is one Studio's, Performer's or Tag's, whose sources add Scenes of a day a page ended on. */
export const mayScroll = (filter: FindFilter, asked: boolean, sources = false): boolean =>
  (mayShift(filter) && (asked || isRandom(filter))) || (sources && asked && isNewestFirst(filter) && (filter.per_page ?? 25) >= 1 && (filter.per_page ?? 25) <= MAX_PER_PAGE);

/**
 * The count an app is shown while a source still has Scenes for the list: what the source seems to
 * find when that is known (`Known.found`), and one more than shown at least, as an app that pages by the count would
 * stop. A page that is not full counts what is held: the app ends the list there. A text search
 * ends at the most Ether gives.
 */
export function countWhileAdding(found: FoundScenes, asked: Known, page: number, size: number): number {
  const { count, items, fromTop } = found;
  if (!asked.more || items.length === 0 || items.length < size) return count;
  const coming = Math.max(asked.found ?? 0, (page - 1) * size + items.length + 1);
  return Math.max(count, fromTop ? Math.min(coming, MAX_BROWSE) : coming);
}

/** The record of a Viewer's list, whatever the page. */
function keyFor(host: Host, filter: FindFilter, criteria: Record<string, unknown>): string {
  const { page: _page, ...unpaged } = filter;
  return `${PREFIX}${sha256Hex(JSON.stringify([viewerScope(host), unpaged, criteria])).slice(0, 32)}`;
}

/**
 * Whether the Viewer scrolled this list while a source was asked for it: its pages showed Scenes out of
 * the list's own order, so with the source no longer asked, only the scroll knows which were not shown.
 */
export const wasScrolled = async (host: Host, filter: FindFilter, criteria: Record<string, unknown>): Promise<boolean> => (await readRecord(host, keyFor(host, filter, criteria))).scrolls.length > 0;

/** A page of a list a source may still be adding Scenes to (`mayShift`), or was while it was scrolled (`wasScrolled`). */
export async function scrolledPage(host: Host, filter: FindFilter, criteria: Record<string, unknown>, list: ScrolledList): Promise<ScrolledPage> {
  const page = Math.max(1, filter.page ?? 1);
  const key = keyFor(host, filter, criteria);
  const begun = page === 1 ? undefined : scrollOf((await readRecord(host, key)).scrolls, page);
  const now = Math.floor(Date.now() / 1000);
  const scroll: Scroll = begun ?? { id: `${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`, began: now, pages: {}, count: 0 };
  const before = scroll.pages[page];
  const [{ out, stalls }, known] = [scroll, takingPart(scroll, page, list.newestFirst, list.sources ?? [])];
  // Newest first, a later page stops at the frontier whether or not its scroll is known.
  const found = begun || (page > 1 && list.newestFirst) ? await nextPage(host, scroll, page, filter, list, known) : await firstPage(scroll, page, filter, list, known);
  if (scroll.pages[page] !== before || scroll.out !== out || scroll.stalls !== stalls) await keepPage(host, key, scroll, page);
  // A short page would tell the app that the list has ended. Asked again, it goes on from what is kept.
  if (found === null) throw new PageNotFoundYet();
  return { ...found, known };
}

/** Asks in a row that get no source further, after which those that are not far enough take no part. */
const MOST_STALLS = 2;

/**
 * How far the list is known from the sources that take part in this scroll. One that refuses takes none from then on,
 * nor one that is only slow once `MOST_STALLS` asks in a row got no source further: else the others' Scenes could not
 * be scrolled past where it stopped. It is asked again when the others have no more (`SourceAsked.last`): what it
 * then has comes at the list's end, and the list ends once `MOST_STALLS` such asks in a row got nothing. Known by then
 * down to where the scroll is, it takes part again, as nothing of it was passed. The list opened again has all in order.
 */
function takingPart(scroll: Scroll, page: number, newestFirst: boolean, sources: SourceAsked[]): Known {
  const before = scroll.out ?? [];
  const at = newestFirst ? dayBefore(scroll, page) : undefined;
  const isBack = (s: SourceAsked) => s.last === true && s.moved === true && (at === undefined || oldestShown(s) <= at);
  const stalls = sources.some((s) => s.stalled) && !sources.some((s) => s.moved) ? (scroll.stalls ?? 0) + 1 : 0;
  if (stalls > 0) scroll.stalls = stalls;
  else delete scroll.stalls;
  const leaves = (s: SourceAsked) => !before.includes(s.source) && (s.refused === true || (s.stalled === true && stalls >= MOST_STALLS));
  const out = [...before.filter((source) => !sources.some((s) => s.source === source && isBack(s))), ...sources.filter(leaves).map((s) => s.source)];
  if (out.join() !== before.join()) scroll.out = out;
  // One that just left has its tries as the last from here.
  if (sources.some(leaves)) delete scroll.stalls;
  const known = knownFrom(sources.filter((s) => !out.includes(s.source)));
  // A page that is not full without them is worth asking for again: one that just left is then asked as the last.
  const maybeMore = page > 1 && sources.some((s) => (s.more || s.unheard) && (leaves(s) || (s.last && (s.moved || (s.stalled && stalls < MOST_STALLS)))));
  return maybeMore ? { ...known, more: true, unreached: true } : known;
}

/** The sources that take no part any more in the scroll a page belongs to. */
export async function outOf(host: Host, filter: FindFilter, criteria: Record<string, unknown>): Promise<string[]> {
  return scrollOf((await readRecord(host, keyFor(host, filter, criteria))).scrolls, Math.max(1, filter.page ?? 1))?.out ?? [];
}

/** Whether a list's first page may be said to be not found yet: once a day, and it shows what there is from then on. Notes that it was. */
export async function mayWaitForFirst(host: Host, filter: FindFilter, criteria: Record<string, unknown>): Promise<boolean> {
  const key = keyFor(host, filter, criteria);
  const record = await readRecord(host, key);
  if (record.waited) return false;
  try {
    await host.kv.put(key, JSON.stringify({ ...record, waited: Math.floor(Date.now() / 1000) }));
    return true;
  } catch {
    // It could not be noted: it would be said each time.
    return false;
  }
}

/** The scroll a later page belongs to: the newest that holds it or the page before it, else the newest. */
const scrollOf = (scrolls: Scroll[], page: number): Scroll | undefined => scrolls.find((s) => s.pages[page - 1] || s.pages[page]) ?? scrolls[0];

/** The page as the list has it now, and the scroll begun with it. */
async function firstPage(scroll: Scroll, page: number, filter: FindFilter, list: ScrolledList, known: Known): Promise<FoundScenes> {
  const found = await list.find({ ...filter, page }, { id: scroll.id });
  scroll.count = found.count;
  if (found.fromTop) scroll.text = true;
  // It shows what is held though a source did not get as far: the next page begins where the sources are.
  const day = Math.max(found.items.at(-1)?.released ?? 0, oldestShown(known));
  scroll.pages[page] = { ids: found.items.map((i) => packed(i.id)).join(), end: page, ...(list.newestFirst && !known.unheard ? { day } : {}) };
  return found;
}

/** The oldest release day (seconds) a page newest first may show. */
const oldestShown = ({ frontier }: Known): number => (frontier === undefined ? 0 : (releasedAt(frontier) ?? 0));

/** A page of a scroll under way: what it showed before, then what no page showed. Null when it is not full yet and there is more to read. */
async function nextPage(host: Host, scroll: Scroll, page: number, filter: FindFilter, list: ScrolledList, known: Known): Promise<FoundScenes | null> {
  const reading = await readingOf(host, scroll, page, filter, list);
  const { size, items } = reading;
  let answeredBy: FoundScenes["answeredBy"] = "read";
  let more = false;
  let asTyped = false;
  /** The Scenes of all its pages, when they are the whole list. */
  let all = 0;
  if (items.length < size) {
    const read = list.newestFirst ? await byDay(reading, known) : ((scroll.text ? await fromTop(reading) : null) ?? (await onFrom(reading)));
    answeredBy = read.answeredBy;
    more = read.more;
    asTyped = read.asTyped === true;
    scroll.pages[page] = { ids: items.map((i) => packed(i.id)).join(), end: read.end, ...(read.day !== undefined ? { day: read.day } : {}) };
    if (read.unfinished) return null;
    // Every Scene of it is shown.
    if (list.newestFirst && !more && items.length > 0) scroll.count = (page - 1) * size + items.length;
    // The page before was full, and the last: with every page before it shown, they are the list.
    if (!more && items.length === 0 && Object.keys(scroll.pages).length === page) all = scroll.count = new Set(Object.values(scroll.pages).flatMap(idsOf)).size;
  }
  const upTo = items.length > 0 ? (page - 1) * size + items.length + (more ? 1 : 0) : all;
  const count = Math.max(scroll.count, upTo);
  return { count: scroll.text ? Math.max(Math.min(count, MAX_BROWSE), upTo) : count, items, answeredBy, ...(scroll.text ? { fromTop: true as const } : {}), ...(asTyped ? { asTyped: true as const } : {}) };
}

/** The page to be filled, with what it showed before. */
async function readingOf(host: Host, scroll: Scroll, page: number, filter: FindFilter, list: ScrolledList): Promise<Reading> {
  const twins = await twinsShown(host, scroll);
  const items = scroll.pages[page] ? await heldScenes(host, asNow(scroll, page, twins).map(unpacked)) : [];
  const shown = new Set([...Object.values(scroll.pages).flatMap(idsOf), ...twins.values()]);
  return { host, scroll, page, size: filter.per_page ?? 25, filter, list, shown, items, until: (list.answerBy ?? Infinity) - REST_MS };
}

/** A day no Scene is released after: of one a page showed already, which it shows again. */
const SHOWN_DAY = "9999-12-31";

/** The release days of the Scenes a page of a list newest first would show by what is held now, however far down the sources know it (`Held.days`). */
export async function pageDays(host: Host, filter: FindFilter, criteria: Record<string, unknown>, list: ScrolledList, atEnd = false): Promise<string[]> {
  const page = Math.max(1, filter.page ?? 1);
  const scroll = page === 1 ? undefined : scrollOf((await readRecord(host, keyFor(host, filter, criteria))).scrolls, page);
  const reading = await readingOf(host, scroll ?? { id: "", began: 0, pages: {}, count: 0 }, page, filter, list);
  const { rows } = await unseenByDay(reading, reading.size - reading.items.length);
  const days = [...reading.items.map(() => SHOWN_DAY), ...rows.map((i) => isoDate(i.released) ?? "")];
  if (!atEnd || days.length >= reading.size) return days;
  take(reading, rows);
  await cameSince(reading, reading.scroll.began, () => Date.now() < reading.until, () => undefined);
  return [...days, ...reading.items.slice(days.length).map(() => SHOWN_DAY)];
}

/** The StashDB Scenes that ThePornDB Scenes this scroll showed were Merged into since it began, by those (`packed`). */
async function twinsShown(host: Host, scroll: Scroll): Promise<Map<string, string>> {
  const shown = new Set(Object.values(scroll.pages).flatMap(idsOf).filter((id) => id.startsWith("t")));
  if (shown.size === 0) return new Map();
  // Not to be read now: at worst a twin is shown.
  const merges = await mergesSince(host.kv, scroll.began * 1000).catch(() => new Map<string, string>());
  return new Map([...merges].map(([from, to]) => [packed(from), packed(to)] as const).filter(([from]) => shown.has(from)));
}

/** What a page showed, each Merged Scene as its twin, unless a page showed that too. */
function asNow(scroll: Scroll, page: number, twins: Map<string, string>): string[] {
  const mine = idsOf(scroll.pages[page]!);
  if (!mine.some((id) => twins.has(id))) return mine;
  const shown = new Set(Object.values(scroll.pages).flatMap(idsOf));
  return mine.flatMap((id) => {
    const twin = twins.get(id);
    return twin === undefined ? [id] : shown.has(twin) ? [] : [twin];
  });
}

/** A page being filled: `items` so far, and what the scroll's pages showed (`shown`, `items` among them). */
interface Reading {
  host: Host;
  scroll: Scroll;
  page: number;
  size: number;
  filter: FindFilter;
  list: ScrolledList;
  shown: Set<string>;
  items: FoundScenes["items"];
  until: number;
}

interface ReadOn {
  answeredBy: FoundScenes["answeredBy"];
  /** As the list last read says (`FoundScenes.asTyped`). */
  asTyped?: boolean;
  /** The page's `Shown.end`, or `day`. */
  end: number;
  day?: number;
  /** A Scene no page shows is known to follow. */
  more: boolean;
  /** The time or the reads ran out first. */
  unfinished?: true;
}

/** Takes the Scenes no page showed until the page is full; how many of `from` were not needed. */
function take(r: Reading, from: FoundScenes["items"]): number {
  const unseen = from.filter((i) => !r.shown.has(packed(i.id)));
  for (const item of unseen.splice(0, r.size - r.items.length)) {
    r.items.push(item);
    r.shown.add(packed(item.id));
  }
  return unseen.length;
}

/** A text search's page: the first Scenes from its top no page showed, past those of pages not asked yet. Null when the search is no text search now. */
async function fromTop(r: Reading): Promise<ReadOn | null> {
  const { scroll, page, size } = r;
  const before = Object.entries(scroll.pages).reduce((n, [p, shown]) => n + (Number(p) < page ? idsOf(shown).length : 0), 0);
  const skip = scroll.pages[page] ? 0 : Math.max(0, (page - 1) * size - before);
  const limit = Math.min(MAX_BROWSE, r.shown.size + skip + size - r.items.length);
  const found = await r.list.find({ ...r.filter, page: 1, per_page: limit }, { id: scroll.id });
  if (!found.fromTop) {
    delete scroll.text;
    return null;
  }
  scroll.count = found.count;
  const left = take(r, found.items.filter((i) => !r.shown.has(packed(i.id))).slice(skip));
  return { answeredBy: found.answeredBy, asTyped: found.asTyped === true, end: page, more: left > 0 };
}

/** Any other list's page: on from where the nearest page before it ended, then what came since page 1. */
async function onFrom(r: Reading): Promise<ReadOn> {
  const { scroll, page, size, list } = r;
  const own = scroll.pages[page];
  const before = pageBefore(scroll, page);
  // The pages between, not asked yet, are left as many Scenes.
  let at = own ? own.end + 1 : (scroll.pages[before]?.end ?? 0) + (page - before);
  let reads = 0;
  let answeredBy: FoundScenes["answeredBy"] = "read";
  let asRead: FoundScenes["items"] = [];
  let asTyped = false;
  const inTime = () => reads === 0 || (reads < MOST_READS && Date.now() < r.until);
  for (; ; at++) {
    if (!inTime()) return { answeredBy, asTyped, end: at - 1, more: true, unfinished: true };
    let found = await list.find({ ...r.filter, page: at }, { id: scroll.id });
    reads++;
    // Scenes left the list: what follows moved up, so it goes on from as much earlier.
    const gone = reads === 1 && found.count < scroll.count ? Math.min(at - 1, 3, Math.ceil((scroll.count - found.count) / size)) : 0;
    if (gone > 0) {
      at -= gone;
      found = await list.find({ ...r.filter, page: at }, { id: scroll.id });
      reads++;
    }
    // A reading ran out here, and the words as typed follow it (`title-search.ts`): a text search from now on.
    if (found.fromTop && !scroll.text) {
      scroll.text = true;
      const top = await fromTop(r);
      if (top) return top;
    }
    scroll.count = found.count;
    answeredBy = found.answeredBy;
    asTyped = found.asTyped === true;
    if (at === page) asRead = found.items;
    const left = take(r, found.items);
    const ended = found.items.length < size;
    // A page read in part, or the list's last, is read again by the next.
    if (r.items.length >= size) return { answeredBy, asTyped, end: left > 0 || ended ? at - 1 : at, more: left > 0 };
    if (ended) break;
  }
  const end = at - 1;
  if (isRandom(r.filter) && !(await changedSince(r.host, scroll.began * 1000))) {
    // Those of the pages before that were not asked, or are forgotten, are not missed.
    let elsewhere = 0;
    for (let p = 1; p < page; p++) if (!scroll.pages[p]) elsewhere += size;
    // Asked before the pages above it, a page starts about where it should (`Position.about`), and may repeat some of its neighbour's.
    if (elsewhere > 0 && r.items.length < asRead.length) r.items.splice(0, Infinity, ...asRead);
    if (scroll.count <= Math.max(r.shown.size + elsewhere, (page - 1) * size + r.items.length)) return { answeredBy, asTyped, end, more: false };
  }
  const { unfinished, more } = await cameSince(r, isRandom(r.filter) ? 0 : scroll.began, inTime, () => reads++);
  return { answeredBy, asTyped, end, more, ...(unfinished ? { unfinished } : {}) };
}

/** Fills the page of a list at its end with what came to it since `began` (seconds) and no page showed. */
async function cameSince(r: Reading, began: number, inTime: () => boolean, read: () => void): Promise<Pick<ReadOn, "more" | "unfinished">> {
  const { scroll } = r;
  // Read once whatever the time, so that a page asked again gets further.
  for (let from = cameAfter(Math.max(0, (scroll.came ?? began) - EARLIER_S)); ; ) {
    const { items, next } = await r.list.came(from, MAX_BROWSE);
    read();
    const left = take(r, items);
    if (left === 0 && next) scroll.came = next.at;
    if (r.items.length >= r.size || !next) return { more: left > 0 || next !== null };
    if (!inTime()) return { more: true, unfinished: true };
    from = next.cursor;
  }
}

/**
 * A page of a list newest first: on from the day the page before it is whole to, the Scenes no page showed down to
 * where the sources know the list (`Known.frontier`), so what they add later is always below it; once every source
 * is at its end, what came further up since page 1 (`cameSince`).
 */
async function byDay(r: Reading, known: Known): Promise<ReadOn> {
  const { scroll, page, size } = r;
  const need = size - r.items.length;
  const { rows, stopped } = await unseenByDay(r, need + 1);
  const oldest = oldestShown(known);
  take(r, rows.filter((i) => (i.released ?? 0) >= oldest).slice(0, need));
  const day = r.items.length > 0 ? (r.items.at(-1)!.released ?? 0) : dayBefore(scroll, page);
  const out: ReadOn = { answeredBy: "read", end: page, more: rows.length > need, ...(day !== undefined ? { day } : {}) };
  if (r.items.length >= size) return out;
  if (stopped || known.frontier !== undefined || known.unheard) return { ...out, more: true, unfinished: true };
  let reads = 1;
  // What came to a text search Ether does not say: it is read again from its top.
  const came = scroll.text ? await unseenFromTop(r) : await cameSince(r, scroll.began, () => reads < MOST_READS && Date.now() < r.until, () => reads++);
  return { ...out, ...came, ...(known.more && r.items.length < size ? { more: true, unfinished: true as const } : {}) };
}

/** Fills the page of a text search at its end with those of its first Scenes no page showed. */
async function unseenFromTop(r: Reading): Promise<Pick<ReadOn, "more">> {
  // Those of a page not asked yet are not missed.
  for (let p = 1; p < r.page; p++) if (!r.scroll.pages[p]) return { more: false };
  const found = await r.list.find({ ...r.filter, page: 1, per_page: Math.min(MAX_BROWSE, r.shown.size + r.size) }, { id: r.scroll.id });
  return { more: take(r, found.items) > 0 };
}

/** Where a page of a list newest first goes on from: its own Scenes, else the nearest page before it. */
const dayBefore = (scroll: Scroll, page: number): number | undefined => (scroll.pages[page] ?? scroll.pages[pageBefore(scroll, page)])?.day;

/** The nearest page before this one that was asked; 0 when none was. */
const pageBefore = (scroll: Scroll, page: number): number => Math.max(0, ...Object.keys(scroll.pages).map(Number).filter((p) => p < page));

/** The first `most` Scenes a page of a list newest first has not shown and no other did, those of pages before it not asked yet passed over. `stopped`: the time ran out first. */
async function unseenByDay(r: Reading, most: number): Promise<{ rows: FoundScenes["items"]; stopped?: true }> {
  const { scroll, page, size } = r;
  const before = pageBefore(scroll, page);
  let skip = scroll.pages[page] ? 0 : (page - 1 - before) * size;
  const rows: FoundScenes["items"] = [];
  const read = new Set<string>();
  let place: Place = dayBefore(scroll, page);
  for (let reads = 0; rows.length < most; reads++) {
    if (reads > 0 && (reads >= MOST_READS || Date.now() >= r.until)) return { rows, stopped: true };
    // Those of its first day are among those shown.
    const found = await r.list.find({ ...r.filter, page: 1 }, { id: scroll.id, from: { place, rows: Math.min(MAX_BROWSE, most + skip + (page > 1 ? size : 0)) } });
    if (found.fromTop) scroll.text = true;
    // A text search goes on from a day, and repeats that day's.
    for (const item of found.items) if (!r.shown.has(packed(item.id)) && !read.has(item.id) && --skip < 0) rows.push(item);
    for (const item of found.items) read.add(item.id);
    skip = Math.max(0, skip);
    if (!found.next) break;
    place = found.next;
  }
  return { rows: rows.slice(0, most) };
}

// ---------------------------------------------------------------------------------------------
// The record

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TPDB = "tpdb-";

/** A Scene's id in 23 characters: its source's letter and its UUID's 16 bytes. Any other id as it is, after "=". */
function packed(id: string): string {
  const uuid = id.startsWith(TPDB) ? id.slice(TPDB.length) : id;
  if (!UUID.test(uuid)) return `=${id}`;
  const bytes = uuid.replace(/-/g, "").replace(/../g, (hex) => String.fromCharCode(parseInt(hex, 16)));
  return (uuid === id ? "s" : "t") + base64url(bytes);
}

function unpacked(id: string): string {
  if (id.startsWith("=")) return id.slice(1);
  const hex = [...unbase64url(id.slice(1))].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  return (id.startsWith("t") ? TPDB : "") + hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

const idsOf = (shown: Shown): string[] => (shown.ids === "" ? [] : shown.ids.split(","));

async function readRecord(host: Host, key: string): Promise<ScrollRecord> {
  const record = await readJSON<ScrollRecord>(host.kv, key, (v) => Array.isArray((v as ScrollRecord | null)?.scrolls)).catch(() => null);
  const from = (Date.now() - KEPT_MS) / 1000;
  return { scrolls: (record?.scrolls ?? []).filter((s) => s.began >= from), ...(record?.waited && record.waited >= from ? { waited: record.waited } : {}) };
}

/**
 * Keeps the page in its scroll's record, read again just before and looked at after: KV has no
 * compare-and-set, and an app may ask for several pages at once. Pages asked at once before the
 * scroll was known, page 1 among them, join the one written first. Never throws: with storage full
 * or busy, the next page may repeat a Scene of this one.
 */
async function keepPage(host: Host, key: string, scroll: Scroll, page: number): Promise<void> {
  try {
    const shown = scroll.pages[page];
    const atOnce = (s: Scroll) => !s.pages[page] && Math.abs(s.began - scroll.began) <= AT_ONCE_S;
    let { id } = scroll;
    let bytes = 0;
    for (let tries = 0; tries < 6; tries++) {
      const { scrolls, ...rest } = await readRecord(host, key);
      const into = scrolls.find((s) => s.id === id) ?? scrolls.find(atOnce);
      if (tries > 0 && into?.id === id && into.pages[page]?.ids === shown?.ids && into.out?.join() === scroll.out?.join()) break;
      id = into?.id ?? scroll.id;
      const { text: _text, out: _out, stalls: _stalls, ...kept } = into ?? scroll;
      const next = trimmed({ ...kept, count: scroll.count, pages: { ...kept.pages, ...(shown ? { [page]: shown } : {}) }, ...(scroll.out ? { out: scroll.out } : {}), ...(scroll.stalls ? { stalls: scroll.stalls } : {}), ...(scroll.came ? { came: scroll.came } : {}), ...(scroll.text ? { text: true } : {}) });
      const value = JSON.stringify({ ...rest, scrolls: into ? scrolls.map((s) => (s === into ? next : s)) : [next, ...scrolls].slice(0, 2) });
      bytes = value.length;
      await host.kv.put(key, value);
    }
    await makeRoom(host, key, bytes, page === 1);
  } catch {
    // As if the page was not remembered.
  }
}

/** The scroll without its first pages past `MOST_SCENES`. */
function trimmed(scroll: Scroll): Scroll {
  const pages = Object.entries(scroll.pages).sort(([a], [b]) => Number(a) - Number(b));
  let scenes = pages.reduce((n, [, shown]) => n + idsOf(shown).length, 0);
  while (scenes > MOST_SCENES && pages.length > 1) scenes -= idsOf(pages.shift()![1]).length;
  return { ...scroll, pages: Object.fromEntries(pages) };
}

/** Notes the record used, as a scroll begins or its record has grown, and drops those past the bounds. */
async function makeRoom(host: Host, key: string, bytes: number, begun: boolean): Promise<void> {
  const index = (await readJSON<Record<string, [number, number]>>(host.kv, INDEX, (v) => typeof v === "object" && !Array.isArray(v)).catch(() => null)) ?? {};
  if (!begun && index[key] && bytes < index[key][1] + SIZE_STEP) return;
  delete index[key];
  const now = Date.now();
  let room = MOST_BYTES;
  const kept = Object.entries(index)
    .sort(([, a], [, b]) => b[0] - a[0])
    .filter(([, [used, size]], i) => now - used < KEPT_MS && i < MOST_LISTS - 1 && (room -= size) >= 0);
  const left = new Set([key, ...kept.map(([k]) => k)]);
  for (const held of begun ? await host.kv.list(PREFIX) : Object.keys(index)) if (!left.has(held)) await host.kv.delete(held);
  await host.kv.put(INDEX, JSON.stringify(Object.fromEntries([[key, [now, bytes]], ...kept])));
}
