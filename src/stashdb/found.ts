// What StashDB finds for a search, newest first. StashDB answers a search best match first and takes no order
// (`searchScenes(term, page, per_page)`; `queryScenes`, which sorts by date, looks in titles alone), so its answer is
// read to the end before a list by date is cut from it: each Scene's names and date only, several pages at once,
// about a tenth of whole Scenes. Those whose names answer the words (`SearchWords.answers`) are kept with the search's
// ask, by id and date, and whole Scenes are asked for by id as the pages of the list need them (`lookups.ts`).
//
// An answer read in part, as StashDB is slow, is gone on with by the next ask.

import { FOUND_PREFIX } from "../lookups/lookups.ts";
import type { SearchWithin, SearchWords } from "../lookups/lookups.ts";
import type { Host } from "../host.ts";
import { askTogether } from "../http-many.ts";
import { readJSON } from "../storage.ts";
import { StashDBError, type SearchedScene, type StashDB } from "./client.ts";

/** Scenes a page of the search's answer. */
const FOUND_PAGE = 100;
/** Pages of it read at most: Ether's text search gives 1,000 Scenes, and the best come first. */
const MOST_PAGES = 10;
/** Pages asked in the first call, before their number is known: of ten, the others then fit one call more. */
const FIRST_PAGES = 4;
/** Scenes in a row at a page's end that do not answer the words, after which none does. */
const DRY_AFTER = 25;

/** A Scene found: its id, and its release day ("" for none). */
export type FoundScene = [id: string, date: string];

/** The Scenes a search found, as its ask of `askedAt` read them. */
export interface Found {
  askedAt: number;
  /** The pages of StashDB's answer read, and how many there are to read. */
  pages: number;
  of: number;
  /** They are all there are, or as many as are read. */
  whole: boolean;
  /** Those that answer the words and pass the filter, newest first, those without a day last. */
  scenes: FoundScene[];
}

const newestFirst = ([, a]: FoundScene, [, b]: FoundScene) => (a === b ? 0 : a > b ? -1 : 1);

/** The search an ask is of. */
export interface FoundAsk {
  key: string;
  term: string;
  within?: SearchWithin | undefined;
  askedAt: number;
}

/** Whether a Scene passes what of the filter the search is asked by: whole Scenes asked for by id only to be left out took a page's time (2026-12-26, #208). */
const passes = (s: SearchedScene, { tag, longerThan }: SearchWithin = {}): boolean => (tag === undefined || s.tags.some((t) => t.id === tag)) && (longerThan === undefined || (s.duration ?? 0) > longerThan);

/**
 * What StashDB finds for the search of this ask, read now as far as it is not kept (`foundKey`). What the words name is asked in the same
 * moment as the first pages. Throws when StashDB does not answer for that; a later page it fails on is left for the next ask.
 */
export async function foundFor(host: Host, db: StashDB, { key, term, within, askedAt }: FoundAsk, words: SearchWords): Promise<Found> {
  const ask = async (page: number) => {
    if (!db.searchedScenes) throw new StashDBError("bad_response", "This StashDB client cannot page a search");
    return db.searchedScenes(term, page, FOUND_PAGE);
  };
  const kept = await readJSON<Found>(host.kv, foundKey(key), (v) => Array.isArray((v as Found | null)?.scenes)).catch(() => null);
  const out: Found = kept?.askedAt === askedAt ? kept : { askedAt, pages: 0, of: MOST_PAGES, whole: false, scenes: [] };
  if (out.whole) return out;
  const take = async (page: number, got: { count: number; scenes: SearchedScene[] }) => {
    // One of the pages asked together failed: those after it are read again.
    if (out.whole || page !== out.pages + 1) return;
    const scenes = got.scenes.filter((s) => !s.deleted);
    const answering = await words.answers(scenes, true);
    const known = new Set(out.scenes.map(([id]) => id));
    out.scenes.push(...scenes.filter((s) => answering.has(s.id) && passes(s, within) && !known.has(s.id)).map((s): FoundScene => [s.id, s.release_date ?? ""]));
    out.pages = page;
    out.of = Math.min(MOST_PAGES, Math.ceil(got.count / FOUND_PAGE));
    // Those with more of the words come first: once the last in a row do not answer, those after them do not either.
    out.whole = page >= out.of || !got.scenes.slice(-DRY_AFTER).some((s) => answering.has(s.id));
  };
  if (out.pages === 0) {
    // What the words name is asked as one call with it: the answer reads them next.
    const beside = await words.beside();
    const [first, ...more] = await Promise.allSettled([...Array.from({ length: FIRST_PAGES }, (_, i) => ask(i + 1)), beside?.(db)]);
    if (first!.status === "rejected") throw first!.reason;
    for (const [i, got] of [first!, ...more.slice(0, -1)].entries()) if (got.status === "fulfilled") await take(i + 1, got.value as Awaited<ReturnType<typeof ask>>);
  }
  if (!out.whole) {
    const rest = Array.from({ length: Math.max(0, out.of - out.pages) }, (_, i) => out.pages + 1 + i);
    await askTogether(rest, ask, take);
  }
  out.scenes.sort(newestFirst);
  await Promise.resolve(host.kv.put(foundKey(key), JSON.stringify(out))).catch(() => undefined);
  return out;
}

/** Where what an ask found is kept, by the ask's key. */
const foundKey = (askKey: string) => FOUND_PREFIX + askKey.split("/").pop()!;
