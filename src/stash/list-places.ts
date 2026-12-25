// Pages of a list whose rows are left out after they are read: StashDB's Performers of several
// genders or with no Scene, Tags with no Scene here, the rows after a Viewer's rated ones,
// ThePornDB's Performers of the genders shown, a Favourite that is gone.
//
// StashFlow takes a short page as the list's last (`docs/research/phone-clients.md`), so each page
// is filled from as many of the source's batches as it needs. Where a page starts in the source
// depends on the rows left out before it, so each batch read notes how many rows were kept before
// it (**places**), and the next page goes on from there: a page at any depth costs the batches it
// shows. Read from the first batch each time, a list would end at the most batches one answer reads.
//
// **A page far past the places known** (a jump, or places forgotten) starts where the share of rows
// kept so far puts it, and the pages after it go on from there: right to within a few rows.
// Places are kept `PLACES_KEEP_MS`; page 1 begins them again after `PLACES_AGAIN_MS`, as the
// source's own order moves on. They are numbers alone, under a hash of the list asked for.
//
// **Fewest Scenes first**, the thousand StashDB pages of Performers with none come before the first
// one shown (`leftOutFirst`). Where they end is looked for by halves, about ten requests, which a
// slow StashDB does not answer in one page's time: how far the search got is kept like the places,
// also when a request fails, and the next page asked goes on from there. Begun again, it looks first
// where they ended last time. **A page the time ran out on before its first row is `unfinished`**,
// for the caller to say (`answeredPage`): an empty page would tell the app that the list has ended.

import type { Host } from "../host.ts";
import { fnvBucket } from "../local/store.ts";
import { sha256Hex } from "../playback/sha256.ts";
import { readJSON } from "../storage.ts";

export const PLACES_PREFIX = "stash/places/";
/** Lists whose places one of the 16 keys holds, the longest unused dropped. */
const LISTS_A_KEY = 4;
const PLACES_KEEP_MS = 24 * 3600_000;
const PLACES_AGAIN_MS = 10 * 60_000;

/** A list read a batch at a time, some of its rows left out. */
export interface ListSource<R, T> {
  /** Rows a batch holds. */
  size: number;
  /** A batch (from 1) and the source's count of all its rows; null when it cannot be read now. */
  read: (batch: number) => Promise<{ rows: R[]; total: number } | null>;
  /** The rows of a batch the list shows, in order. */
  keep: (rows: R[]) => T[] | Promise<T[]>;
  /** Whether a row is one of those left out that all come first: where they end is looked for by halves. */
  leftOutFirst?: (row: R) => boolean;
  /** The most batches one answer reads. */
  most: number;
  /** When an answer stops reading more (ms). */
  deadlineMs: number;
}

/** Batches read one after another from `first`: the rows kept before each, and before the next. */
interface Stretch {
  first: number;
  kept: number[];
  /** The source ended with the last batch. */
  end?: true;
}

interface ListPlaces {
  /** When they were begun, and last used. */
  at: number;
  used: number;
  total: number;
  /** From the list's first row. */
  start: Stretch;
  /** After a jump past `start`. */
  jump?: Stretch;
  /** The first batch known to hold more than the rows left out first (`leftOutFirst`), or to be past the last. */
  some?: number;
}

/** A page of a list, and the list's count. */
export interface ListPage<T> {
  count: number;
  list: T[];
  /** The time or the batches ran out before the page's first row was found. */
  unfinished?: true;
}

/** A page that was not found in one answer's time, said to the Viewer; asked again, it goes on. */
export class PageNotFoundYet extends Error {
  constructor() {
    super("This page took too long to find. Try again: the search goes on from where it stopped.");
    this.name = "PageNotFoundYet";
  }
}

/** The page, unless its time ran out before its first row. */
export function answeredPage<T>(page: ListPage<T>): ListPage<T> {
  if (page.unfinished && page.list.length === 0) throw new PageNotFoundYet();
  return page;
}

type Bucket = Record<string, ListPlaces>;

const keyOf = (list: string) => sha256Hex(list).slice(0, 32);
const bucketOf = (key: string) => `${PLACES_PREFIX}${fnvBucket(key)[0]}`;
const readBucket = async (host: Host, key: string): Promise<Bucket> =>
  (await readJSON<Bucket>(host.kv, bucketOf(key), (v) => typeof v === "object" && !Array.isArray(v)).catch(() => null)) ?? {};

const keptSoFar = (s: Stretch) => s.kept[s.kept.length - 1]!;
const nextBatch = (s: Stretch) => s.first + s.kept.length - 1;
const covers = (s: Stretch, from: number) => from >= s.kept[0]! && from <= keptSoFar(s);

/** Rows left out of the batches read from the start. */
const leftOut = (p: ListPlaces, size: number) => Math.max(0, Math.min(p.total, (nextBatch(p.start) - 1) * size) - keptSoFar(p.start));

/** The list's count: exact once read from its start to its end, else the source's less the rows known left out. */
const countOf = (p: ListPlaces, size: number) => (p.start.end ? keptSoFar(p.start) : Math.max(0, p.total - leftOut(p, size)));

async function readListPlaces(host: Host, list: string): Promise<ListPlaces | null> {
  const key = keyOf(list);
  const p = (await readBucket(host, key))[key];
  return p && Date.now() - p.at < PLACES_KEEP_MS ? p : null;
}

async function keepListPlaces(host: Host, list: string, places: ListPlaces): Promise<void> {
  const key = keyOf(list);
  try {
    const now = Date.now();
    const others = Object.entries(await readBucket(host, key))
      .filter(([k, p]) => k !== key && now - p.at < PLACES_KEEP_MS)
      .sort(([, a], [, b]) => b.used - a.used)
      .slice(0, LISTS_A_KEY - 1);
    await host.kv.put(bucketOf(key), JSON.stringify(Object.fromEntries([...others, [key, { ...places, used: now }]])));
  } catch {
    // Storage full or busy: the next page finds its place again.
  }
}

/** How many rows a list has, as far as its pages have told: `all` when none was read. */
export async function knownCount(host: Host, list: string, all: number, size: number): Promise<number> {
  const p = await readListPlaces(host, list);
  return p ? countOf(p, size) : all;
}

/**
 * `want` rows of a list from its row `from` (0 the first), and its count. `list` names the list:
 * everything its rows and their order depend on, less the page.
 */
export async function rowsFrom<R, T>(host: Host, list: string, source: ListSource<R, T>, from: number, want: number): Promise<ListPage<T>> {
  const { size, leftOutFirst } = source;
  const now = Date.now();
  const known = await readListPlaces(host, list);
  const again = known !== null && from === 0 && now - known.at > PLACES_AGAIN_MS;
  const places: ListPlaces = known && !again ? known : { at: now, used: now, total: 0, start: { first: 1, kept: [0] } };
  const out: T[] = [];
  let reads = 0;
  const more = () => reads === 0 || (reads < source.most && Date.now() < source.deadlineMs);
  /** The last batch the search for the first rows found some in, which the page then starts with. */
  let found: { n: number; got: { rows: R[]; total: number } } | undefined;

  /** Reads one batch of a stretch, noting the place after it; null when it cannot be read now. */
  async function batch(s: Stretch, i: number): Promise<T[] | null> {
    const n = s.first + i;
    let got = found?.n === n ? found.got : null;
    if (!got) {
      reads++;
      got = await source.read(n);
    }
    if (!got) return null;
    places.total = got.total;
    const kept = await source.keep(got.rows);
    if (i === s.kept.length - 1) {
      s.kept.push(keptSoFar(s) + kept.length);
      if (got.rows.length === 0 || n * size >= got.total) s.end = true;
    }
    return kept;
  }

  /**
   * Moves the start to the last batch of nothing but rows left out first, as far as the time goes:
   * whether it was found.
   */
  async function findStart(leftOut: (row: R) => boolean): Promise<boolean> {
    // Every batch up to `none` holds only rows left out first; `some` holds others, or is past the last.
    let none = nextBatch(places.start) - 1;
    let some = places.some ?? Math.ceil(places.total / size) + 1;
    // Where they ended last time, then a little to either side.
    const last = again ? known!.start.first : 0;
    const near = last > 1 ? [last, last + 1, last - 1, last + 4, last - 4, known!.some ?? 0] : [];
    while (some - none > 1) {
      if (!more()) return false;
      const middle = near.find((n) => n > none && n < some) ?? Math.floor((none + some) / 2);
      reads++;
      const got = await source.read(middle);
      if (!got) return false;
      if (got.rows.length > 0 && got.rows.every(leftOut)) {
        none = middle;
        places.start = { first: none, kept: [0, 0] };
        delete places.jump;
      } else {
        some = places.some = middle;
        found = { n: middle, got };
      }
    }
    return true;
  }

  let stretch: Stretch | null = null;
  let unfinished = false;
  try {
    // The first batch says what share is kept, for a page past the places known.
    let first: T[] | null | undefined;
    if (nextBatch(places.start) === 1) first = await batch(places.start, 0);
    if (first !== null) {
      if (leftOutFirst && keptSoFar(places.start) === 0 && !places.start.end) unfinished = !(await findStart(leftOutFirst));
      if (!unfinished) stretch = stretchFor(places, from, size, source.most);
    }
    if (stretch) {
      let i = 0;
      while (i + 1 < stretch.kept.length && stretch.kept[i + 1]! <= from) i++;
      let skip = from - stretch.kept[i]!;
      if (first && stretch === places.start && stretch.first === 1 && i === 0) {
        out.push(...first.slice(skip));
        skip = Math.max(0, skip - first.length);
        i++;
      }
      for (; out.length < want; i++) {
        if (i === stretch.kept.length - 1 && stretch.end) break;
        if (found?.n !== stretch.first + i && !more()) {
          unfinished = true;
          break;
        }
        const kept = await batch(stretch, i);
        if (!kept) break;
        out.push(...kept.slice(skip));
        skip = Math.max(0, skip - kept.length);
      }
    }
  } finally {
    // Also when StashDB fails midway: what was read so far is not asked again.
    if (nextBatch(places.start) > 1) await keepListPlaces(host, list, places);
  }
  const rows = out.slice(0, want);
  return {
    count: Math.max(countOf(places, size), rows.length > 0 ? from + rows.length : 0),
    list: rows,
    ...(unfinished && rows.length === 0 ? { unfinished: true as const } : {}),
  };
}

/** The stretch a page is read from: one that holds its first row, or can be read on to it, else a new jump; null past the list's end. */
function stretchFor(places: ListPlaces, from: number, size: number, most: number): Stretch | null {
  const { start, jump } = places;
  if (covers(start, from) || start.end) return start;
  if (jump && covers(jump, from)) return jump;
  // None kept so far says nothing of the rest: as if all were.
  const share = keptSoFar(start) / ((nextBatch(start) - start.first) * size) || 1;
  /** Whether half an answer's batches reach the row, the rest left to fill the page. */
  const near = (s: Stretch) => (from - keptSoFar(s)) / (share * size) <= most / 2;
  if (near(start)) return start;
  if (jump && !jump.end && from > keptSoFar(jump) && near(jump)) return jump;
  const batch = Math.floor(from / (share * size)) + 1;
  if ((batch - 1) * size >= places.total) return null;
  places.jump = { first: batch, kept: [from] };
  return places.jump;
}
