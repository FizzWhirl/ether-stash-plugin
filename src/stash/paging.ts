// Pages of Scenes from Ether that stay within the plugin's 30 s call limit on a library of a
// million Scenes (plan §7, "Large lists"; decided 2026-11-21).
//
// **What Ether makes cheap and what it does not** (`pluginitems/browse.go`, v0.3.17, measured on
// the live 886,527-Scene library through a 105 GB write-ahead log):
//
// - A browse with **no facets** reads its total from Ether's tally (instant) and its page from
//   the sort's index: cheap at any depth.
// - A browse **by field values** fetches every matching row twice, once for its exact total and
//   once to sort the page: the Tag Big Tits (182,457 Scenes) took 30–35 s for each. Cost grows
//   with the matches, about 0.16 ms a Scene warm and far more cold.
// - A **keyset cursor** is a seek in the sort's index, whatever it points at.
// - A browse gives its total only when it is free (no facets, or a count Ether holds) unless it
//   asks `total: "exact"` (ether#682). So every browse here says what it needs: `"exact"` where the count is reported
//   (`exactCount`, a list Ether answers, the library's size), `"none"` where only items matter.
//
// So a list Ether would answer slowly is **walked**: pages of the whole library, newest first (or
// as sorted), with no facets, the filter applied here to each item's fields. A list is walked
// when the Scene counts (`counts.ts`) put it above `WALK_FROM` Scenes and at least
// `WALK_MIN_SHARE` of the Scenes walked; smaller lists, and the unfiltered library, go to Ether
// with its exact total. A walk's count is an estimate from the counts' shares (`walkCount`,
// `estimates.ts`), exact once the walk reaches the end.
//
// **Seeking.** Ether's cursors are its keyset in base64 JSON (`browseCursor`, v0.3.17). The
// plugin writes one itself to start a walk at a date (a year's Scenes, newest first, without
// walking the years after it), to put undated Scenes last when sorting oldest first and Scenes of
// unknown length last when sorting shortest first (Ether sorts both as 0), to start a page right
// after the last Scene of the one before it (`afterScene`), and to start a random
// page at places of the library (`random-scenes.ts`). If Ether ever refuses such a cursor,
// the plugin stops writing them and pages as Ether does.

import type { BrowseTotal, Host, KindBrowseQuery } from "../host.ts";
import { agesCounted, asksAge, countsKnowAge } from "./age-query.ts";
import { matcher } from "./browse-match.ts";
import { comparatorOf } from "./by-ids.ts";
import type { SceneCounts } from "./counts.ts";
import { inTime } from "./criteria.ts";
import { countKey, dropLibrary, estimateScenes, exactCount, libraryHolds, libraryOf, positiveTerms, releasedRanges, scenesBetween, walkCount, WALK_FROM, type Library } from "./estimates.ts";
import { rememberCount, saveExact } from "./exact.ts";
import { fieldSortColumn, parseFieldSort } from "./field-sort.ts";
import { forget, keep, nearestPlace, recall, recallPlaces, scrollStamp, type Mode, type Position, type Remembered } from "./positions.ts";
import { randomPage } from "./random-scenes.ts";
import { browser, byIds, cursorAfter, cursors, excludedHits, learnRefPrefix, lessLeftOut, listsWith, MAX_BROWSE, refusedCursor, seekCursor, textRoom, textRows, unbase64url, type Browse, type Item, type LeftOut } from "./scene-browse.ts";

/** The most Scenes one page may hold; Stash's `per_page: -1` ("all") is capped here too. */
export const MAX_PER_PAGE = 1000;

/** A list above `WALK_FROM` is walked only when at least this share of the Scenes walked matches (else a page walks too far). */
export const WALK_MIN_SHARE = 0.02;

// ---------------------------------------------------------------------------------------------
// Paging
//
// **Every page is full until the list ends** (live 2026-11-22: "stokings redhed" counted 2,582
// and gave 18 Scenes on page 2, "petit brunete outdoors" counted 89 and gave none, and StashFlow
// stops at a short page). A walk read at most 6,000 rows a call and answered with what it had;
// now it reads on until the page is full or the list ends, within `MAX_WALK_ROWS` and
// `WALK_BUDGET_MS` (only an estimate wrong many times over reaches them). A list too sparse to walk
// is answered by Ether instead (`chooseWalk`), with its exact count. Where each page starts is
// shared by every instance (`positions.ts`), so page N costs one page of rows on any instance.

/** A way to page one list. */
interface Paging {
  /** The browse each batch asks, without cursor and limit. */
  base: KindBrowseQuery;
  /** Items of a batch the list keeps (all, when Ether filtered). */
  keep: (item: Item) => boolean;
  /** Batch size. */
  batch: number;
  /** Where the first page starts. */
  start: () => Position;
  /** True for the first item past the list's end in this order (a walk past its dates). */
  pastEnd: (item: Item, phase: 1 | 2) => boolean;
  /** Oldest first with undated last (shortest first with unknown lengths last): after the dated ones run out, list the undated from the top. */
  undatedLast: boolean;
  /** The count, when Ether's total is not the list's. */
  count?: number;
  /** The sort's column and direction: a page ends on a cursor written after its last Scene. */
  sort: { col: string; desc: boolean };
  /** A walk: rows one call reads before Ether finishes the page (`finish`). */
  maxRows?: number;
  /** A walk: the list's own browse (its facets), to finish a page the walk could not fill cheaply. */
  finish?: KindBrowseQuery;
  /** Scenes left out here, more than one browse can leave out (`LeftOut`); `keep` leaves them out too. */
  leftOut?: LeftOut;
  /** The places reached in the library as it was before are gone on from (`recallPlaces`): not of a scroll, or a list with no stamp. */
  carries?: boolean;
  /** When the answer is due: a list with Scenes left out is read on until its page is full, and refused past this. */
  answerBy?: number;
}

/** Rows one call walks for a page, at most, before answering with what it found. */
export const MAX_WALK_ROWS = 30_000;
/** …and milliseconds (host calls are synchronous: a call is the sum of its browses). */
const WALK_BUDGET_MS = 8_000;

/**
 * The costs the choice uses, measured live 2026-11-22 (Ether 0.3.17, ~990k Scenes) by forcing each
 * way on the same searches, every page a fresh request:
 *   - a walk costs ~0.37 ms a row read, and reads ~`limit / share` rows a page: "redhead lesbian"
 *     (0.7% of the library) 2.3–2.7 s a page, "stokings redhed" (0.3%) 3.5–4.7 s, "redhead"
 *     alone (6%) 0.4 s;
 *   - Ether's facet browse costs about what it sorts, the list's own Scenes, not the rows of each
 *     facet value: "redhead lesbian" (6,774 Scenes) 1.6 s then 0.5 s, "stokings redhed" (3,029)
 *     0.9 s then 0.35 s, but "redhead" (59,794) 6.3 s and "lesbian" (60,830) 7.9 s on page 1.
 * So Ether answers narrow lists made of several facets, and the walk broad ones. (Walked counts
 * are also estimates until the walk ends: Ether's are exact, 6,774 where the walk said 3,674.)
 */
const WALK_READ_MS = 0.37;
const ETHER_BASE_MS = 300;
const ETHER_MATCH_MS = 0.12;

/** What Ether's browse of a list of about `count` Scenes costs on its first page (ms). */
const etherMs = (count: number) => ETHER_BASE_MS + Math.max(0, count) * ETHER_MATCH_MS;

/** The walk threshold for lists asked without `PageOptions.walkFrom` (tests of a small library). */
let testWalkFrom: number | undefined;
export function walkFromForTest(n: number | undefined) {
  testWalkFrom = n;
}

/**
 * Where a page ends: right after its last Scene (a cursor of its sort value and ref), so the next page
 * reads no row of this one again, and starts there whatever left, moved or came meanwhile. Null when
 * no such cursor can be written: by the date added, which Ether does not give with a Scene, or by
 * Ether's own cursors alone (`cursors`).
 */
function afterScene(host: Host, p: Paging, at: Position, last: Item): Position | null {
  const { refPrefix, seeking } = cursors(host);
  const cursor = refPrefix !== null && seeking ? cursorAfter(p.sort, last, refPrefix) : null;
  return cursor === null ? null : { cursor, skip: 0, phase: at.phase };
}

/**
 * Where a page ends part-way through a batch: after its last Scene, else the batch's cursor and how
 * many of its matches were taken, which a Scene that leaves or joins that stretch puts out by one.
 */
const after = (host: Host, p: Paging, at: Position, last: Item, taken: number): Position => afterScene(host, p, at, last) ?? { ...at, skip: at.skip + taken };

/**
 * One page from a position: batches from Ether, the list's items kept, until the page is full,
 * the list ends, or `MAX_WALK_ROWS` / `WALK_BUDGET_MS` were spent. With Scenes left out here
 * (`leftOut`) those may be the next thousands of the list (the newest Scenes, played), so after a
 * batch that did not fill the page a larger one is read, and only the answer's own time ends
 * it: a short page would be taken for the list's end (`ListTooLong`). Returns the page, the next
 * page's position (null at the end) and Ether's total, asked of the dated batches as `want` says
 * (ether#682).
 */
async function collect(host: Host, browse: Browse, p: Paging, from: Position, limit: number, want: BrowseTotal): Promise<{ items: Item[]; next: Position | null; total: number | undefined; finished?: number }> {
  const items: Item[] = [];
  let at = from;
  let read = 0;
  const until = Date.now() + WALK_BUDGET_MS;
  const maxRows = Math.min(p.maxRows ?? MAX_WALK_ROWS, MAX_WALK_ROWS);
  let total: number | undefined;
  let finished: number | undefined;
  const { leftOut } = p;
  const listed = listsWith(leftOut);
  const answerBy = p.answerBy ?? until;
  let { batch } = p;
  for (;;) {
    if (leftOut) inTime(answerBy, leftOut.ids.size);
    if (p.finish && at.phase === 1 && at.skip === 0 && items.length < limit && (read >= maxRows || Date.now() > until)) {
      // The walk has cost what Ether would: Ether lists the rest of the page from here, by the
      // list's facets (its matches after this cursor are the walk's), and counts the list.
      const need = limit - items.length;
      const f = await browse({ ...p.finish, limit: leftOut ? MAX_BROWSE : need, ...(at.cursor ? { cursor: at.cursor } : {}), total: "exact" });
      const got = f.items.filter((i) => !p.pastEnd(i, 1));
      const usable = got.filter(listed);
      items.push(...usable.slice(0, need));
      finished = lessLeftOut(f.total, leftOut);
      if (usable.length > need) return { items, next: after(host, p, at, items.at(-1)!, need), total, finished };
      if (got.length === f.items.length && f.nextCursor) {
        at = { cursor: f.nextCursor, skip: 0, phase: 1 };
        // Scenes left out here leave room: Ether is asked on for it.
        if (items.length < limit) continue;
        return { items, next: at, total, finished };
      }
      if (!p.undatedLast) return { items, next: null, total, finished };
      // Oldest first: the undated Scenes (few) are walked after the dated ones.
      at = { cursor: "", skip: 0, phase: 2 };
      if (items.length >= limit) return { items, next: at, total, finished };
      continue;
    }
    const page = await browse({ ...p.base, limit: batch, ...(at.cursor ? { cursor: at.cursor } : {}), total: at.phase === 1 && total === undefined ? want : "none" });
    if (at.phase === 1 && page.total !== undefined && want !== "none") total = lessLeftOut(page.total, leftOut);
    if (leftOut) batch = Math.min(MAX_BROWSE, Math.max(100, batch * 5));
    learnRefPrefix(host, page.nextCursor, page.items.at(-1));
    read += page.items.length;
    let ended = !page.nextCursor;
    const kept: Item[] = [];
    for (const item of page.items) {
      if (p.pastEnd(item, at.phase)) {
        ended = true;
        break;
      }
      if (p.keep(item)) kept.push(item);
    }
    const usable = kept.slice(at.skip);
    const take = Math.min(limit - items.length, usable.length);
    items.push(...usable.slice(0, take));
    if (take < usable.length) return { items, next: after(host, p, at, items.at(-1)!, take), total };
    if (ended) {
      if (at.phase === 1 && p.undatedLast) {
        at = { cursor: "", skip: 0, phase: 2 };
        if (items.length >= limit) return { items, next: at, total };
        continue;
      }
      return { items, next: null, total };
    }
    // Full with the batch's last match: the rows after it are read again, for a Scene that comes among them.
    if (!leftOut && take > 0 && items.length >= limit && items.at(-1) !== page.items.at(-1)) {
      const next = afterScene(host, p, at, items.at(-1)!);
      if (next) return { items, next, total };
    }
    // A batch smaller than the one that wrote the position may hold fewer than it skips.
    at = { cursor: page.nextCursor!, skip: Math.max(0, at.skip - kept.length), phase: at.phase };
    if (items.length >= limit) return { items, next: at, total };
    if (!leftOut && !(p.finish && at.phase === 1) && (read >= maxRows || Date.now() > until)) return { items, next: at, total };
  }
}

/** Where `scenesCame` starts for the Scenes Ether added from this moment (seconds) on. */
export const cameAfter = (seconds: number): string => seekCursor(false, seconds, " ", "added_at");

/** What came to a list after a moment, a stretch of it. */
export interface CameSince {
  items: Item[];
  /** Where the next stretch starts, and when what is there was added (seconds); null at the end. */
  next: { cursor: string; at: number } | null;
}

/**
 * The next `limit` Scenes of a list that Ether added after a moment (`cameAfter`, then `next`), first
 * to last. Ether reads them within the list's own filter (its keyset is one more condition beside the
 * facets, `Browse`, `pluginitems/browse.go`, v0.4.2-beta.10), so what else a sync adds costs nothing;
 * a Scene written again keeps its time (`upsert_chunk.go`).
 */
export async function scenesCame(host: Host, query: KindBrowseQuery, after: string, limit: number, without: string[] = []): Promise<CameSince> {
  const page = await browser(host)({ ...query, sort: "added:asc", cursor: after, limit, total: "none" });
  const out = new Set(without);
  const cursor = page.nextCursor;
  const next = cursor ? { cursor, at: (JSON.parse(unbase64url(cursor)) as { iv?: number }).iv ?? 0 } : null;
  return { items: page.items.filter((i) => !out.has(i.id)), next };
}

/**
 * A page showed that the library is not the one its stamp names: a remembered page's Scenes are no
 * longer all there, or a walk's end is not where Ether's count puts it. Most often a Rule the
 * owner just saved or removed (Ether gives the plugin no word of it), within the minute an
 * instance holds the library for (`libraryOf`).
 */
class LibraryChanged extends Error {
  constructor() {
    super("the library changed under a remembered list");
  }
}

/**
 * A walk's end this far below its estimate is checked with Ether's count of the list before it is
 * kept as the count: one `total: "exact"` browse, once per list and library.
 */
const END_CHECK_BELOW = 0.5;

/** Requests that kept Scenes into the lists they read (`listsGrew`); the host object is per request. */
const grown = new WeakSet<object>();

/**
 * Says whether this request kept Scenes into the lists it reads (a ThePornDB Studio's next page,
 * fetched within the request, `lookups/lookups.ts`): a remembered end before the page asked
 * is then read again, as is a remembered page. Without it, a page past a list's end asks nothing.
 */
export function listsGrew(host: Host, grew: boolean): void {
  if (grew) grown.add(host);
  else grown.delete(host);
}

/** Browses a page may take before the places it reached are saved, so that one refused on the way goes on from there. */
const SAVE_EVERY = 5;

/**
 * From the nearest place known to where the page asked starts, in as large reads as Ether gives, for
 * a list Ether answers with nothing left out here: its rows are the list's. Stops short of the
 * list's last page, which is read as any other.
 */
async function skipTo(browse: Browse, p: Paging, r: Remembered, page: number, limit: number, save: () => Promise<void>): Promise<void> {
  const { known } = r;
  let at = nearestPlace(known, page);
  let most = Math.floor(MAX_BROWSE / limit);
  let ends = false;
  for (let reads = 1; at >= 0; reads++) {
    const from = known[at]!;
    const pages = Math.min(most, page - 1 - at);
    // One page more is read as any other, with its count.
    if (pages < (ends ? 1 : 2) || from.skip > 0 || from.phase !== 1) return;
    const got = await browse({ ...p.base, limit: pages * limit, ...(from.cursor ? { cursor: from.cursor } : {}), total: "none" });
    if (got.items.length < pages * limit || !got.nextCursor) {
      // The list ends in these: up to its last page.
      const whole = Math.ceil(got.items.length / limit) - 1;
      if (ends || whole < 1) return;
      ends = true;
      most = whole;
      continue;
    }
    at += pages;
    known[at] = { cursor: got.nextCursor, skip: 0, phase: 1 };
    if (ends) return;
    if (reads % SAVE_EVERY === 0) await save();
  }
}

/**
 * A page of a list by its count as it is now, for one with no library stamp, or with places reached
 * before the library changed (`Remembered.older`): `total` as Ether gives it (null: Ether is asked no total of such a list, `Paging.count`). Its places are Ether's cursors,
 * each right after a Scene, so Scenes that came in before them leave the pages after with fewer than the count says,
 * and a remembered end short of it. Read back from the end, as many Scenes as the page starts before
 * it; from the list's top when no place that far back is known.
 */
async function pageByCount(host: Host, browse: Browse, p: Paging, known: Remembered["known"], page: number, limit: number, total: number | null): Promise<{ items: Item[]; total: number | null }> {
  const offset = (page - 1) * limit;
  // A walked list is Ether's to answer once Ether counted it.
  const { finish, ...own } = p;
  const whole: Paging = { ...own, batch: MAX_BROWSE, ...(finish ? { base: finish } : {}) };
  if (total !== null) {
    const want = total - offset;
    if (want <= 0) return { items: [], total };
    const end = known.indexOf(null);
    let back = end - 1;
    while (back > 0 && (!known[back] || (end - 1 - back) * limit < want)) back--;
    if (back > 0) {
      const { items, next } = await collect(host, browse, whole, known[back]!, Infinity, "none");
      if (next === null && items.length >= want) return { items: items.slice(items.length - want).slice(0, limit), total };
    }
  }
  const { items, next } = await collect(host, browse, whole, p.start(), offset + limit, "none");
  return { items: items.slice(offset), total: total ?? items.length + (next ? 1 : 0) };
}

/**
 * The page asked, from the nearest remembered position (this instance's, or another's in KV).
 * `holds` is asked before a count far below the estimate, or Ether's, is kept as exact, and when a
 * remembered page lost Scenes: it
 * throws `LibraryChanged` when the library is not the stamp's.
 */
async function pageOf(host: Host, browse: Browse, list: string, stamp: string, p: Paging, page: number, limit: number, mode: Mode, holds: () => Promise<void>): Promise<{ count: number; items: Item[]; ether: boolean }> {
  let r: Remembered = (await recall(host, list, stamp, page)) ?? (p.carries ? await recallPlaces(host, list, stamp, page) : undefined) ?? { stamp, known: [], total: 0, pages: new Map() };
  // Read from the top again, the list is as it is now, each page after the one before it.
  if (page <= 1 && r.older) r = { stamp, known: [], total: 0, pages: new Map() };
  // No library stamp (a list with no facets, or no Scene counts): Ether's own cursors hold whatever
  // the library does, and its count is asked again with every page; a page is never served from
  // its remembered ids (a new Scene would not show).
  if (!stamp) r.pages = new Map();
  if (r.mode !== "plain" || mode !== "walk") r.mode = mode;
  if (p.count !== undefined && r.est === undefined) r.est = p.count;
  const known = r.known;
  known[0] = p.start();
  // The list grew in this request: the page that ended it is read again, and its count asked again.
  const end = known.indexOf(null);
  if (grown.has(host) && end > 0 && end < page) {
    known.length = end;
    r.pages = new Map();
    r.exact = false;
    r.ether = false;
  }
  let changed = false;
  /** Whether this call read the list: its end, and Ether's total, are then as they are now. */
  let current = false;
  let result: Item[] | null = null;
  const seen = r.pages.get(page);
  // The page a list ended on is read again, at the cost of reading it by its Scenes: what came at the end shows.
  const lastAgain = seen !== undefined && seen.length < limit && p.count === undefined && Boolean(known[page - 1]);
  if (seen && !lastAgain && (known[page] !== undefined || seen.length < limit)) {
    result = await byIds(browse, seen, p.base.sort);
    // A Scene removed reads the page again; a Rule changed reads the library again.
    if (result === null) await holds();
  }
  if (result === null) {
    const save = () => keep(host, list, r, true);
    if (r.mode !== "walk" && mode !== "walk" && !p.leftOut) await skipTo(browse, p, r, page, limit, save);
    let start = Math.max(1, page);
    while (start > 1 && known[start - 1] === undefined) start--;
    result = [];
    for (let at = start; at <= page; at++) {
      const from = known[at - 1];
      if (from === null || from === undefined) {
        result = [];
        break;
      }
      // Ether's total (ether#682, v0.3.18): a walk reports its own count, so none; a list Ether
      // answers reports Ether's, asked exact until one is held, then only if it is free (a filtered
      // count Ether keeps across pages): the one held stands otherwise.
      const want: BrowseTotal = p.count !== undefined ? "none" : r.ether && stamp ? "cheap" : "exact";
      const got = await collect(host, browse, p, from, limit, want);
      current = true;
      if (got.finished !== undefined) {
        // Ether finished the page: the list is Ether's from now on, with its exact count.
        await holds();
        r.total = got.finished;
        r.exact = true;
        r.ether = true;
        r.mode = "plain";
        changed = true;
      }
      if (got.total !== undefined && p.count === undefined && (got.total !== r.total || !r.ether)) {
        r.total = got.total;
        r.ether = true;
        changed = true;
      }
      if (known[at] !== got.next) changed = true;
      known[at] = got.next;
      result = got.items;
      // The end reached: the count is what was listed, from now on (a later page is empty). Far
      // below the estimate (a library held from before a Rule hid Scenes is one way), the library
      // is checked first, and Ether counts the list: with the library confirmed, its count is the
      // list's, and differs from what was listed only when earlier pages were walked in another
      // library (a Rule saved and removed between).
      if (got.next === null && p.count !== undefined && !r.exact) {
        const listed = (at - 1) * limit + got.items.length;
        r.total = listed;
        const short = listed < (r.est ?? p.count) * END_CHECK_BELOW;
        if (short || r.older) {
          if (short) await holds();
          if (p.finish) {
            const { sort: _s, cursor: _c, ...facets } = p.finish;
            const all = (await browse({ ...facets, limit: 1, total: "exact" })).total;
            const n = lessLeftOut(all, p.leftOut);
            if (n !== undefined && n !== listed) r.ether = true;
            r.total = n ?? listed;
          } else if (mode !== "walk") {
            // Ether is asked no total of it: counted by reading it.
            const all = await collect(host, browse, { ...p, batch: MAX_BROWSE }, p.start(), Infinity, "none");
            if (!all.next) r.total = all.items.length;
          }
        }
        r.exact = true;
        changed = true;
      }
      if (at < page && (at - start + 1) % SAVE_EVERY === 0) await save();
    }
    if (lastAgain && (result.length !== seen.length || result.some((i, at) => i.id !== seen[at]))) {
      await holds();
      r.pages.delete(page);
    }
    if (!stamp && page > 1 && result.length < limit) {
      // Nothing says the library changed since the end was remembered: Ether's count of the list does.
      if (!current && p.count === undefined) {
        const { sort: _s, cursor: _c, ...facets } = p.base;
        r.total = lessLeftOut((await browse({ ...facets, limit: 1, total: "exact" })).total, p.leftOut) ?? r.total;
      }
      if (p.count === undefined ? (page - 1) * limit + result.length < r.total : !current) {
        const now = await pageByCount(host, browse, p, known, page, limit, p.count === undefined ? r.total : null);
        if (now.items.length > result.length) result = now.items;
        if (now.total !== null) r.total = now.total;
      }
    } else if (page > 1 && result.length < limit && (r.ether || r.exact) && (page - 1) * limit + result.length < r.total) {
      // Ether counts more than lie before the end: they came above places reached before they did.
      const now = await pageByCount(host, browse, p, known, page, limit, r.total);
      if (now.items.length > result.length) result = now.items;
    }
    if (result.length > 0 && !r.pages.has(page)) {
      r.pages.set(page, result.map((i) => i.id));
      changed = true;
    }
  }
  let total = r.total;
  if (r.exact && r.ether) {
    // Ether's count (a page Ether finished): exact whatever the walk estimated.
  } else if (p.count !== undefined && !r.exact) {
    // A walk's estimate, never less than what has been shown plus one more page while the walk
    // goes on (StashFlow asks for the next page only while the count says there is one).
    total = Math.max(r.est ?? p.count, (page - 1) * limit + result.length + (known[page] ? 1 : 0));
  } else if (p.count === undefined && result.length > 0) total = Math.max(total, (page - 1) * limit + result.length);
  await keep(host, list, r, changed);
  return { count: total, items: result, ether: Boolean(r.ether) && (p.count === undefined || r.mode === "plain") };
}

/** The sort a query asks: the column (a field sort whole, `field:tagCount`) and whether newest (or Z, or most) first. */
function sortParts(q: KindBrowseQuery): { col: string; desc: boolean } {
  const field = parseFieldSort(q.sort);
  if (field) return { col: fieldSortColumn(field.key), desc: field.desc };
  const [col, dir] = (q.sort ?? "released:desc").split(":");
  return { col: col || "released", desc: dir === "desc" };
}

/** A place in a list newest first: a release day (seconds), its first Scene; none, the list's own first; or where a read stopped. */
export type Place = number | Position | undefined;

/** What `findScenes` may use besides the query. */
export interface PageOptions {
  /** The Scene counts, to tell a list Ether would answer slowly (`counts.ts`); absent, Ether answers all. */
  counts?: SceneCounts | null;
  /** A random order with this seed (Stash's `random_<seed>`). */
  seed?: number | null;
  /** The size above which a list is walked (`WALK_FROM`; tests use a small library). */
  walkFrom?: number;
  /** The library the counts stand for; read from Ether and the catalogue state when absent. */
  library?: Library;
  /**
   * The genders the Performers screens list (StashDB's words; every gender when they list all):
   * the Scene counts hold their ages, so they count a list whose age is theirs (`countsKnowAge`).
   * Absent: no age is counted from them.
   */
  featured?: string[];
  /**
   * The stamp of which items are hidden (`local/hidden.ts`, ticket 27): part of what a list's
   * remembered pages are checked against, so a Scene hidden or shown again is in the next list.
   */
  hiding?: string;
  /** Scenes left out beyond what the query itself can leave out. */
  leftOut?: LeftOut;
  /** When the answer is due (`Paging.answerBy`). */
  answerBy?: number;
  /**
   * The scroll the page belongs to (`scroll.ts`): its places hold for as long as it lasts, though the
   * library grows as a source is asked, so a page starts where the one before it ended.
   */
  scroll?: string;
  /** Newest first, `rows` Scenes from a place on, whatever is remembered of the list's pages (`Place`). */
  from?: { place: Place; rows: number };
  /** The library was just read again after a page showed it changed (`LibraryChanged`): not again. */
  settled?: boolean;
}

/**
 * One page of a Stash Scene list, with Stash's 1-based page and total count: from Ether's browse
 * of the query when that is cheap, else walked (above). Oldest first lists undated Scenes last.
 */
export async function findScenes(host: Host, query: KindBrowseQuery, page: number, perPage: number, options: PageOptions = {}): Promise<{ count: number; items: Item[]; next?: Place | null }> {
  let out = await sceneList(host, query, page, perPage, options);
  // Nothing on a later page: its end may be remembered from before the library changed, which an
  // instance learns within a minute (`libraryOf`). A scrolled list shows what came at its end itself.
  if (out.items.length === 0 && page > 1 && out.lib?.stamp && !options.scroll && !(await libraryHolds(host, out.lib))) {
    dropLibrary(host);
    out = await sceneList(host, query, page, perPage, { ...options, library: undefined, settled: true });
  }
  // A list Ether counted: its count is what a Tag's or Studio's row shows (`directory.ts`), so it
  // is remembered, free, for the next Tags page.
  if (out.ether && out.lib?.stamp && !query.query && !query.excludeQuery && !query.level && !options.leftOut && !options.scroll) await rememberCount(host, out.lib.stamp, countKey(query, options.hiding ?? ""), out.count);
  await saveExact(host);
  return { count: out.count, items: out.items, ...(out.next !== undefined ? { next: out.next } : {}) };
}


/**
 * Whether walking a list costs less than asking Ether for it: a walked page reads about
 * `limit / share` rows (at most the rows in scope); Ether reads every Scene of each facet value.
 */
export function chooseWalk(count: number, scope: number, limit: number): boolean {
  const share = count / Math.max(1, scope, count);
  const walkRows = share > 0 ? Math.min(scope, limit / share) : scope;
  return walkRows * WALK_READ_MS <= etherMs(count);
}

async function sceneList(host: Host, query: KindBrowseQuery, page: number, perPage: number, options: PageOptions): Promise<{ count: number; items: Item[]; next?: Place | null; ether?: boolean; lib?: Library }> {
  const browse = browser(host);
  const limit = Math.max(1, Math.min(MAX_PER_PAGE, perPage < 0 ? MAX_PER_PAGE : perPage || 25));
  const walkFrom = options.walkFrom ?? testWalkFrom ?? WALK_FROM;
  const counts = options.counts;
  // A list with no facets is Ether's cheapest: its total from Ether's tally, its page by index.
  const aged = asksAge(query);
  const filtered = aged || positiveTerms(query).length > 0 || Object.values(query.excludeFacets ?? {}).some((v) => v.length > 0);
  const lib = counts && filtered && !query.query ? (options.library ?? (await libraryOf(host, counts))) : undefined;
  if (options.seed !== undefined && options.seed !== null) {
    const newest = () => sceneList(host, { ...query, sort: "released:desc" }, page, perPage, { ...options, seed: null });
    return { ...(await randomPage(host, query, page, limit, options.seed, counts, lib, walkFrom, options, newest)), ...(lib ? { lib } : {}) };
  }
  if (query.query && options.from) return textFrom(browse, query, options.from, options);
  if (query.query) return { ...(await textPage(browse, query, page, limit, options)), ether: false };
  // Positions are shared between instances while the library is unchanged (a list with no facets, or
  // with no Scene counts, keeps only Ether's own cursors, which need no stamp: its count comes with
  // every page, and tells when its end has moved, `pageByCount`). A scroll's are its own.
  const holdsFor = options.scroll ? scrollStamp(options.scroll) : lib ? (lib.stamp ?? "given") : "";
  const stamp = holdsFor && `${holdsFor}${options.hiding ? `|${options.hiding}` : ""}`;
  const carries = Boolean(stamp) && !options.scroll;
  const { col, desc } = sortParts(query);
  const ranges = releasedRanges(query);
  const { seeking } = cursors(host);
  // The query as the Scene counts know it: an age that is not the Featured Performers' narrows no estimate.
  const counted = agesCounted(query, options.featured);
  const est = lib ? estimateScenes(counted, counts, lib) : null;
  const library = lib?.scenes ?? 0;
  // A walk sorted by date reads only the dates asked for.
  const seekRange = seeking && col === "released" && ranges !== null && Boolean(lib);
  const scope = seekRange ? Math.max(1, scenesBetween(counts!, Math.min(...ranges!.map((r) => r[0])), Math.max(...ranges!.map((r) => r[1])), lib)) : library;
  // Dates in date order without a seek would walk every later year first: Ether answers instead.
  const unseekable = col === "released" && ranges !== null && !seekRange;
  // Ether sorts a Scene of unknown length as 0, so shortest first would open on them (7,700 in the
  // live library, 2026-11-29). Undated Scenes it lists last itself, either way (v0.4.1-beta.4,
  // ether 1ec271e9e): a cursor past the zeros there now reads nothing (#128).
  const undatedLast = seeking && col === "index" && !desc && !ranges;
  const pastZeros = () => seekCursor(false, 0, "~", "idx");
  const known = (item: Item) => Boolean(col === "index" ? item.index : item.released);
  // A list's remembered positions are those of the way it is paged: one that begins past the zeros
  // must not take up positions kept from before it did (a length sort's, until 2026-11-29).
  // And a date list oldest first, kept as empty before Ether listed undated Scenes last (#128, #130).
  const { leftOut, answerBy } = options;
  const kept = listsWith(leftOut);
  const list = JSON.stringify({ query, limit, seeking, ...(leftOut ? { leftOut: leftOut.key } : {}), ...(col === "index" && undatedLast ? { pastZeros: true } : {}), ...(col === "released" && !desc ? { undatedLast: "ether" } : {}) });
  // Whether the library is still the one this list's stamp names (no stamp, nothing is kept by it;
  // just read again, it is).
  const holds = async () => {
    if (lib?.stamp && !options.settled && !(await libraryHolds(host, lib))) throw new LibraryChanged();
  };
  const { from } = options;
  const run = async (p: Paging, mode: Mode): Promise<{ count: number; items: Item[]; next?: Place | null; ether?: boolean; lib?: Library }> => {
    try {
      if (from) {
        const { place, rows } = from;
        const at: Position = typeof place === "object" ? place : { cursor: place !== undefined && seeking ? seekCursor(true, place) : "", skip: 0, phase: 1 };
        const got = await collect(host, browse, { ...p, batch: Math.max(p.batch, Math.min(rows, MAX_BROWSE)), ...(leftOut ? { leftOut } : {}), ...(answerBy !== undefined ? { answerBy } : {}) }, at, rows, "none");
        return { count: 0, items: got.items, next: got.next };
      }
      return { ...(await pageOf(host, browse, list, stamp, { ...p, carries, ...(leftOut ? { leftOut } : {}), ...(answerBy !== undefined ? { answerBy } : {}) }, page, limit, mode, holds)), lib };
    } catch (caught) {
      if (caught instanceof LibraryChanged) {
        // Read the Viewer's library again, and the page under it, from the places reached.
        await forget(host, list, stamp);
        dropLibrary(host);
        return sceneList(host, query, page, perPage, { ...options, library: undefined, settled: true });
      }
      if (!cursors(host).seeking || !refusedCursor(caught) || mode === "plain") throw caught;
      // Ether refused a cursor the plugin wrote: page as Ether does from now on.
      cursors(host).seeking = false;
      return sceneList(host, query, page, perPage, options);
    }
  };
  // A list that asks an age of the Performers' numbers (`age-query.ts`, whose header has the live
  // timings of 2026-11-30). Ether took over 30 s to count one, so it is never asked for its total:
  // the count is the tally's, as a walked list's is, when the tally knows the age (the Featured
  // Performers'); else what has been shown and one more while more follow. With nothing beside the
  // age Ether lists it in well under a second. With a Tag, Performer or Studio beside it Ether
  // lists a small one in up to a few seconds and a large one not in 30 s: so it is routed by the
  // tally of what is beside the age alone, and above `walkFrom` always walked, the age applied here.
  const ownCount = async (): Promise<number> => {
    const rest = counted.excludeFacets?.stashId ? { ...counted, excludeFacets: Object.fromEntries(Object.entries(counted.excludeFacets).filter(([f]) => f !== "stashId")) } : counted;
    return lessLeftOut(Math.max(0, (await walkCount(rest, counts!, lib!, (q) => exactCount(host, q), walkFrom)) - (await excludedHits(browse, query))), leftOut);
  };
  const beside = aged && lib ? estimateScenes(agesCounted(query), counts, lib) : null;
  // Ages left out (the age filter's "is empty" leaves out every one): Ether lists them in well
  // under a second with no total, and took over 30 s to count them (live, 2026-12-09), so such a
  // list is counted as a walked one is, from the tally, and never finished by Ether.
  const ownTotal = aged || (query.excludeFacets?.ages ?? []).some((v) => v.trim() !== "");
  const walkable = !unseekable && library > 0;
  let count: number | undefined;
  let walk: boolean;
  if (aged) {
    walk = walkable && positiveTerms(query).length > 0 && beside !== null && beside > walkFrom;
    count = est !== null && lib && countsKnowAge(query, options.featured) ? await ownCount() : 0;
  } else {
    walk = walkable && est !== null && est > walkFrom && est / Math.max(scope, est) >= WALK_MIN_SHARE;
    if (walk) {
      // How this list was paged before (any instance), else its estimate and the cheaper way.
      const before = (await recall(host, list, stamp, page)) ?? (carries ? await recallPlaces(host, list, stamp, page) : undefined);
      if (before?.mode === "walk" && before.est !== undefined) count = before.est;
      else if (before?.mode === "plain" || before?.mode === "undated-last") walk = false;
      else {
        count = await ownCount();
        walk = chooseWalk(count, scope, limit);
      }
    }
    if (ownTotal && count === undefined) count = est !== null && lib ? await ownCount() : 0;
  }
  if (walk) {
    const lo = seekRange ? Math.min(...ranges!.map((r) => r[0])) : 0;
    const hi = seekRange ? Math.max(...ranges!.map((r) => r[1])) : 0;
    const passes = matcher(query);
    const keep = (item: Item) => kept(item) && passes(item);
    // Batches sized by the routing bound (the fewest any one facet allows). Sizing them by the
    // list's own, smaller share instead (fewer, larger browses: up to 1,000 rows) was tried on
    // 2026-11-22 and measured live at ~3 s a page for "redhead lesbian" and "stokings redhed",
    // against ~0.4–1.2 s before: a large browse costs more inside Ether and in the guest (every item
    // read is parsed, and #699 keeps its strings) than the extra trips it saves.
    const bound = aged ? beside! : est!;
    const share = bound / Math.max(scope, bound);
    const batch = Math.min(MAX_BROWSE, Math.max(limit, Math.ceil((limit / share) * 1.25)));
    return run(
      {
        base: { sort: query.sort },
        keep,
        batch,
        start: () => ({ cursor: seekRange ? seekCursor(desc, desc ? hi : lo) : undatedLast ? pastZeros() : "", skip: 0, phase: 1 }),
        pastEnd: (item, phase) => {
          if (phase === 2) return known(item);
          if (!seekRange) return false;
          const r = item.released ?? 0;
          // Undated Scenes come after every dated one, either way (v0.4.1-beta.4).
          return desc ? r < lo : r > hi || r === 0;
        },
        undatedLast,
        count,
        sort: { col, desc },
        // Walk until the page has cost what Ether's browse of the list would, then let Ether finish
        // it. Not a list with an age: Ether's browse of it is the slow one, and counts it slower.
        ...(ownTotal ? {} : { maxRows: Math.max(4 * batch, Math.ceil(etherMs(count ?? est ?? library) / WALK_READ_MS)), finish: query }),
      },
      "walk",
    );
  }
  if (undatedLast) {
    return run(
      {
        base: query,
        keep: kept,
        batch: limit,
        start: () => ({ cursor: pastZeros(), skip: 0, phase: 1 }),
        pastEnd: (item, phase) => phase === 2 && known(item),
        undatedLast: true,
        ...(ownTotal ? { count } : {}),
        sort: { col, desc },
      },
      "undated-last",
    );
  }
  return run({ base: query, keep: kept, batch: limit, start: () => ({ cursor: "", skip: 0, phase: 1 }), pastEnd: () => false, undatedLast: false, ...(ownTotal ? { count } : {}), sort: { col, desc } }, "plain");
}

/** Newest first, the order whose Scenes past a browse's 1,000 `newestText` can ask for. */
const isNewest = (query: KindBrowseQuery): boolean => sortParts(query).col === "released" && sortParts(query).desc;

/** A text search's Scenes in the order the query's sort asks, which Ether does not give them in. */
const sorted = (query: KindBrowseQuery, items: Item[]): Item[] => [...items].sort(comparatorOf(query.sort ?? "released:desc", undefined));

/**
 * A page of a text search. Ether answers one best first whatever sort is asked, at most 1,000 Scenes and with no cursor
 * (`adapterKindBrowse`, `internal/app/frontend_adapter.go`, v0.4.2-beta.10, passes its search neither `sort` nor `cursor`),
 * so every Scene it gives is read and put in order here, then the page is cut. Of more than 1,000, the best are listed;
 * newest first, the newest. The count says no more than can be reached (it was Ether's whole total, with page 2 empty).
 * With Scenes left out here (`leftOut`) those are dropped first.
 *
 * Ether is asked for no total: its count for a word with "under 25" took 30 s on live and failed the search while the
 * page came back in 0.35 to 0.52 s (2026-11-30, 74b185d).
 */
async function textPage(browse: Browse, query: KindBrowseQuery, page: number, limit: number, { leftOut, answerBy }: PageOptions): Promise<{ count: number; items: Item[] }> {
  const start = (Math.max(1, page) - 1) * limit;
  if (start >= MAX_BROWSE) return { count: MAX_BROWSE, items: [] };
  let all: Item[];
  let count: number;
  if (isNewest(query) && !leftOut) {
    const got = await newestText(browse, query, undefined, Math.min(MAX_BROWSE, start + limit), FIRST_LOOK);
    all = [...got.items, ...got.best].slice(0, MAX_BROWSE);
    count = got.ended ? all.length : MAX_BROWSE;
  } else {
    all = sorted(query, leftOut ? await textRows(browse, query, leftOut, answerBy) : (await browse({ ...query, limit: MAX_BROWSE, total: "none" })).items);
    count = all.length;
  }
  return { count, items: all.slice(start, start + limit) };
}

/** Before any release day, and after any (seconds). */
const [NO_DAY, LAST_DAY] = [-99_999_999_999, 99_999_999_999];

/** The facets of a list asked only for the Scenes released from `lo` to `hi`, without `lo` those without a day too; null when a date it asks leaves none. */
function releasedWithin(query: KindBrowseQuery, lo: number | null, hi = LAST_DAY): KindBrowseQuery["facets"] | null {
  const [from, to] = [lo ?? NO_DAY, hi || NO_DAY];
  const asked = releasedRanges(query);
  // An undated Scene has 0 for its day, which no range finds (`pluginitems/browse.go`, v0.4.2-beta.10).
  const released = asked
    ? asked.flatMap(([a, b]) => (a <= to && b >= from ? [`${Math.max(a, from)}..${Math.min(b, to)}`] : []))
    : [...(hi ? [`${from}..${to}`] : []), ...(lo === null ? ["0"] : [])];
  return released.length > 0 ? { ...query.facets, released } : null;
}

/** Text browses one stretch of a search takes at most: every match, and with thousands of them the three or four ranges of days that hold the newest 1,000; one more for a range that held too many. */
const MOST_TEXT_READS = 5;
/** Matches a range of days is meant to hold: fewer than a browse gives, as how many there are is reckoned from a sample. */
const RANGE_AIM = 700;
/** Scenes of the sample the first range goes down to: a list's page (700 of 14,000 matches), and a scroll's at most. */
const [FIRST_LOOK, MOST_LOOK] = [50, 200];

/**
 * A text search's Scenes newest first, at least `rows` of them from a day (seconds) back, that day's among them; all that
 * follow when `ended`. Ether gives them best first alone, so every one is read and put in order here: the first `rows` it
 * gives are not the newest, and which they are changes as Scenes are kept (2026-12-26, #208). Of more than a browse holds,
 * the best 1,000 are a sample of the days, and the newest are asked for by range of days, one after the other: down to
 * the sample's `look`th, then as far as the range before says about `RANGE_AIM` more go. Not beside an age, which Ether is
 * slow to list with a range of days (`age-query.ts`): those are the best 1,000, in order.
 *
 * After `MOST_TEXT_READS` the best of the older ones follow (`best`), in order: fewer than there are, none twice. A list's
 * pages are cut from the same Scenes when they give the same `look`.
 */
async function newestText(browse: Browse, query: KindBrowseQuery, from: number | undefined, rows: number, look: number): Promise<{ items: Item[]; best: Item[]; ended: boolean }> {
  const read = async (lo: number | null, hi: number | undefined): Promise<Item[]> => {
    const facets = lo === null && hi === undefined ? query.facets : releasedWithin(query, lo, hi);
    return facets === null ? [] : sorted(query, (await browse({ ...query, ...(facets ? { facets } : {}), limit: MAX_BROWSE, total: "none" })).items);
  };
  // The Scenes a full browse gave of the days from `least` on, those of them in `items` (`at`), and how many matches those were (`held`).
  let sample = await read(null, from);
  if (sample.length < MAX_BROWSE || asksAge(query) || textRoom(query) === 0) return { items: sample, best: [], ended: true };
  let [least, at, held]: [number | null, number, number] = [null, 0, 0];
  const items: Item[] = [];
  let hi = from;
  for (let reads = 1; reads < MOST_TEXT_READS && (items.length < rows || items.at(-1)!.released === from); reads++) {
    const upTo = at + (at > 0 ? Math.max(1, Math.floor((RANGE_AIM * at) / held)) : look);
    // The days from `least` on held too many. Undated Scenes come last, and no range finds them alone: from the first of them on, the rest is asked for whole.
    const day = sample.slice(at, upTo).filter((i) => i.released && i.released !== least).at(-1)?.released;
    const lo: number | null = upTo < sample.length && day ? day : least;
    const got = await read(lo, hi);
    const full = got.length >= MAX_BROWSE;
    if (full && !day && lo === null) return { items: [...items, ...got], best: [], ended: true };
    if (full && got[0]!.released !== lo) {
      if (at > 0) look = MAX_BROWSE / 2;
      [sample, least, at, held] = [got, lo, 0, 0];
      continue;
    }
    // Of a day with more than a browse holds, the best.
    items.push(...got);
    if (lo === null) return { items, best: [], ended: true };
    held += got.length;
    at = sample.findIndex((i) => (i.released ?? 0) < lo);
    if (at < 0) at = sample.length;
    hi = lo - 1;
  }
  return { items, best: sample.slice(at), ended: false };
}

/** A text search newest first from a place on. It has no cursor to go on by: the next read begins again with the last Scene's day. */
async function textFrom(browse: Browse, query: KindBrowseQuery, { place, rows }: { place: Place; rows: number }, { leftOut, answerBy }: PageOptions): Promise<{ count: number; items: Item[]; next: Place | null }> {
  const from = typeof place === "number" ? place : undefined;
  if (leftOut) {
    const facets = from === undefined ? query.facets : releasedWithin(query, null, from);
    if (facets === null) return { count: 0, items: [], next: null };
    return { count: 0, items: sorted(query, await textRows(browse, { ...query, ...(facets ? { facets } : {}) }, leftOut, answerBy)), next: null };
  }
  const { items, best, ended } = await newestText(browse, query, from, rows, Math.min(rows, MOST_LOOK));
  if (ended) return { count: 0, items, next: null };
  // None whole past the place: the best go on from it.
  const all = items.length > 0 && items.at(-1)!.released !== from ? items : [...items, ...best];
  const next = all.at(-1)?.released ?? 0;
  return { count: 0, items: all, next: all.length > 0 && next !== from ? next : null };
}

/**
 * A page of Scenes in the order a plan gives (`ScenePlan.order`), few enough for one browse (by
 * `stashId`: at most 256 less the filter's other facet values; more go by `pageAmong`): Ether
 * returns them, the rest of the filter applied, and they are put back in that order here.
 */
export async function findScenesInOrder(host: Host, query: KindBrowseQuery, order: string[], page: number, perPage: number): Promise<{ count: number; items: Item[] }> {
  const browse = browser(host);
  const result = await browse({ ...query, limit: MAX_PER_PAGE, total: "none" });
  const byId = new Map(result.items.map((i) => [i.id, i]));
  const all = order.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const limit = Math.max(1, Math.min(MAX_PER_PAGE, perPage < 0 ? MAX_PER_PAGE : perPage || 25));
  const start = (Math.max(1, page) - 1) * limit;
  return { count: all.length, items: all.slice(start, start + limit) };
}
