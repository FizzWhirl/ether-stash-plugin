// The due list (spec docs/stashdb-scopes/spec.md, "The due list, paged (#68)"): the Scenes the
// removal task holds as about to go, so each Viewer's sweep reads their Ether state of them before
// they do (`ether-touches.ts`: Ether's state of a removed item never comes back).
//
// - **Pages of 500**, one `kinds.state` call each (Ether's most ids a call, `MaxKindStateIDs`), at
//   most `MOST_DUE_PAGES`: 50,000 Scenes a day, so a narrowing from the whole that leaves out a
//   million is removed over about 20 days, and an ordinary day's few hundred in one.
// - **A generation** is one pass's list: `scope/due/<gen>/<n>`, written as the pass walks, in its
//   order (Ether's `kinds.items`, by id), and published at the pass's end in `scope/due` (its
//   generation, UTC day and each page's last id). The next day's pass removes a Scene only when
//   that published list named it on a page every Viewer whose sweep ran within the week has read
//   (`ether-touches.ts` `pagesSweptByAll`); one it did not name (past the 50,000, never due, or due
//   only since), or named on a page a recent Viewer has not read, is listed again and waits a day.
//   A list that cannot be read names nothing; the pass's end writes a new one.
// - **A Scene listed for a Tag or Studio left out** is marked so on its page, with when the first
//   list to do so was published, carried from list to list: `removal.ts` removes it for that
//   24 hours after, whatever else it was listed for before.
// - **The pass reads the published pages in step with its walk**: a page whose ids start before
//   the step's last item is read (its last id says where it ends), and deleted once the walk is
//   past it. The ids are compared as JavaScript strings, which may order a few ids unlike Ether's
//   database; that only makes a Scene wait a day more (its page read too late, or deleted too
//   early), never removes one unlisted.
// - **A sweep pages through the published list over a Viewer's requests** (`sweepDuePages`): at
//   most `SWEEP_PAGES` pages a request, a call started only while `SWEEP_MS` and the answer's time
//   leave more than the slowest call took, so a Viewer's request waits a bounded time for it. Once
//   read through, a request reads only the Viewer's own record until the next day.

import type { Host, KvService } from "../host.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";

/** The published list: its generation, the UTC day its pass ended, and each page's last id. */
export const DUE_KEY = "scope/due";
/** Ids a page: Ether's most a `kinds.state` call. */
export const DUE_PAGE = 500;
/** Pages a list at most. */
export const MOST_DUE_PAGES = 100;
/** Pages a Viewer's request sweeps at most. */
export const SWEEP_PAGES = 10;
/** A Viewer's request sweeps no longer than this. */
export const SWEEP_MS = 1_000;

const pageKey = (gen: string, n: number) => `scope/due/${gen}/${n}`;
const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** Scenes listed for a Tag or Studio left out, and when the first list to do so was published (null: this one is the first). */
export type LeftOutSince = Record<string, number | null>;
/** A page: its ids, or with those listed for a Tag or Studio left out. */
type DuePage = string[] | { ids: string[]; leftOut: LeftOutSince };
const idsOf = (page: DuePage): string[] => (Array.isArray(page) ? page : page.ids);
const leftOutOf = (page: DuePage): LeftOutSince => (Array.isArray(page) ? {} : page.leftOut);

/** A published list. */
export interface DueList {
  v: 2;
  gen: string;
  /** The UTC day its pass ended. */
  day: number;
  /** Each page's last id, in the walk's order. */
  lasts: string[];
  /** When it was published (absent on one written before its pages marked what is left out). */
  at?: number;
}

/** A list being written by a pass: its generation, each full or open page's last id, and the open page's size. */
export interface DueDraft {
  gen: string;
  lasts: string[];
  /** Ids in the last page; `DUE_PAGE` when it is full. */
  open: number;
  /** Storage refused a page: the list takes no more. */
  full?: true;
}

/** The Scenes a draft lists. */
export const dueListed = (draft: DueDraft): number => (draft.lasts.length === 0 ? 0 : (draft.lasts.length - 1) * DUE_PAGE + draft.open);

export const newDraft = (startedAt: number): DueDraft => ({ gen: startedAt.toString(36), lasts: [], open: DUE_PAGE });

/** The published list, or null; one that cannot be read, or is damaged, throws (the pass removes nothing on it). */
export async function readDueList(kv: Pick<KvService, "get">): Promise<DueList | null> {
  const raw = await kv.get(DUE_KEY);
  if (!raw) return null;
  const v = JSON.parse(raw) as DueList;
  if (v?.v !== 2 || typeof v.gen !== "string" || typeof v.day !== "number" || !isList(v.lasts)) throw new Error("the due list cannot be read");
  return v;
}

const pagesKept = kvRecords<DuePage>((v) => isList(v) || (isList((v as { ids?: unknown }).ids) && isKeyed((v as { leftOut?: unknown }).leftOut)), () => []);
const readPage = (kv: Pick<KvService, "get">, gen: string, n: number): Promise<DuePage> => pagesKept.read(kv, pageKey(gen, n));

/**
 * One page of a list; a page gone (deleted by a pass under way) is empty. So is a damaged one: its
 * Scenes are not named, so none of them is removed, and they are listed again by the next pass.
 */
export async function readDuePage(kv: Pick<KvService, "get">, gen: string, n: number): Promise<string[]> {
  return idsOf(await readPage(kv, gen, n));
}

/**
 * Adds these ids, in the walk's order, to the pass's list: the open page filled, new pages after,
 * until `MOST_DUE_PAGES` are full (the rest wait for a later pass). A write storage refuses ends
 * the list there. `leftOut`: those of them listed for a Tag or Studio left out. Answers the draft as
 * it now is.
 */
export async function addDue(kv: KvService, draft: DueDraft, ids: string[], leftOut: LeftOutSince = {}): Promise<DueDraft> {
  const lasts = [...draft.lasts];
  let open = draft.open;
  let rest = ids;
  while (rest.length > 0) {
    if (draft.full || (open >= DUE_PAGE && lasts.length >= MOST_DUE_PAGES)) break;
    const n = open >= DUE_PAGE ? lasts.length : lasts.length - 1;
    const before = open >= DUE_PAGE ? [] : await readPage(kv, draft.gen, n);
    const had = idsOf(before);
    const added = rest.slice(0, DUE_PAGE - had.length);
    const page = [...had, ...added];
    const since = { ...leftOutOf(before), ...Object.fromEntries(added.filter((id) => id in leftOut).map((id) => [id, leftOut[id]!])) };
    try {
      await kv.put(pageKey(draft.gen, n), JSON.stringify(Object.keys(since).length > 0 ? { ids: page, leftOut: since } : page));
    } catch {
      return { gen: draft.gen, lasts, open: DUE_PAGE, full: true };
    }
    rest = rest.slice(page.length - had.length);
    lasts[n] = page.at(-1)!;
    open = page.length;
  }
  return { ...draft, lasts, open };
}

/**
 * Where a pass stands in the published list: the list, the first page its walk is not yet past,
 * and how many pages from the first every recently active Viewer's sweeps have read (`swept`): a
 * page past them names no Scene to remove, so its Scenes are listed again and wait a day.
 */
export interface DueCursor {
  list: DueList;
  page: number;
  swept: number;
}

/**
 * The published list at page `page`; one published `today` names nothing to remove yet, so none of
 * its pages counts as swept. Null when there is none, or it cannot be read: the step removes nothing
 * from it, and the pass's end writes a new one (`publishDue`).
 */
export async function openDue(kv: Pick<KvService, "get">, page: number, today: number, swept: (list: DueList) => Promise<number>): Promise<DueCursor | null> {
  const list = await readDueList(kv).catch(() => null);
  if (!list) return null;
  return { list, page, swept: list.day >= today ? 0 : Math.min(list.lasts.length, await swept(list)) };
}

/**
 * The ids of the published pages that a step's items may be in, from the cursor's page on: each
 * page whose ids start before the step's last item (`upTo`; null for the walk's last step, which
 * reads every page left). Answers those of the pages every recent Viewer has swept, since when each
 * listed for a Tag or Studio left out has been, swept or not, and the cursor at the first page the
 * walk is not yet past.
 */
export async function dueIdsUpTo(kv: Pick<KvService, "get">, cursor: DueCursor, upTo: string | null): Promise<{ ids: Set<string>; leftOut: Map<string, number>; next: DueCursor }> {
  const { list } = cursor;
  const ids = new Set<string>();
  const leftOut = new Map<string, number>();
  let n = cursor.page;
  while (n < list.lasts.length && (n === 0 || upTo === null || list.lasts[n - 1]! < upTo)) {
    const page = await readPage(kv, list.gen, n);
    if (n < cursor.swept) for (const id of idsOf(page)) ids.add(id);
    for (const [id, since] of Object.entries(leftOutOf(page))) if (since !== null || list.at !== undefined) leftOut.set(id, since ?? list.at!);
    if (upTo !== null && list.lasts[n]! > upTo) break;
    n++;
  }
  return { ids, leftOut, next: { ...cursor, page: n } };
}

/** Deletes the published pages the walk went past between two cursors. A delete that fails is left to the pass's end. */
export async function dropPassed(kv: KvService, from: DueCursor, to: DueCursor): Promise<void> {
  for (let n = from.page; n < to.page; n++) await Promise.resolve(kv.delete(pageKey(from.list.gen, n))).catch(() => undefined);
}

/**
 * Publishes the pass's list (none when it named no Scene), and deletes every other generation's
 * pages: the list it replaces, and any a pass left unfinished.
 */
export async function publishDue(kv: KvService, draft: DueDraft, day: number, at?: number): Promise<void> {
  if (draft.lasts.length > 0) await kv.put(DUE_KEY, JSON.stringify({ v: 2, gen: draft.gen, day, lasts: draft.lasts, ...(at !== undefined ? { at } : {}) } satisfies DueList));
  else await kv.delete(DUE_KEY);
  const keep = draft.lasts.length > 0 ? `scope/due/${draft.gen}/` : null;
  for (const key of (await kv.list("scope/due/")) ?? []) if (keep === null || !key.startsWith(keep)) await kv.delete(key);
}

/** How far a Viewer's sweeps have read a published list (`gen` "" and `of` 0: there was none). */
export interface DueRead {
  gen: string;
  pages: number;
  /** The list's pages. */
  of: number;
}

/** Whether a Viewer's sweeps have read the whole of the list they last found. */
export const readThrough = (read: DueRead | undefined): boolean => read !== undefined && read.pages >= read.of;

/**
 * The Viewer's sweep of the published list, from where their last request left it: a page a
 * `kinds.state` call, at most `SWEEP_PAGES` pages, within `SWEEP_MS` and before `answerBy`: a call
 * is started only while the time left is more than the slowest call so far took. Answers how far it
 * has now read and the ids each page's state says were played, rated or starred in Ether (Touched); a page
 * whose call fails is read again by the next request.
 */
export async function sweepDuePages(host: Host, read: DueRead | undefined, answerBy: number, state: (ids: string[]) => Promise<{ id: string; playCount: number; rating?: number; favorite: boolean }[]>): Promise<{ read: DueRead | undefined; touched: string[] }> {
  const list = await readDueList(host.kv).catch(() => undefined);
  if (list === undefined) return { read, touched: [] };
  if (list === null) return { read: { gen: "", pages: 0, of: 0 }, touched: [] };
  const until = Math.min(answerBy, Date.now() + SWEEP_MS);
  let pages = read?.gen === list.gen ? read.pages : 0;
  let slowest = 0;
  const touched: string[] = [];
  for (let k = 0; k < SWEEP_PAGES && pages < list.lasts.length; k++) {
    if (until - Date.now() <= slowest) break;
    const began = Date.now();
    try {
      const ids = await readDuePage(host.kv, list.gen, pages);
      const states = ids.length > 0 ? await state(ids) : [];
      for (const st of states) if (st.playCount > 0 || (st.rating ?? 0) > 0 || st.favorite) touched.push(st.id);
    } catch {
      break;
    }
    slowest = Math.max(slowest, Date.now() - began);
    pages++;
  }
  return { read: { gen: list.gen, pages, of: list.lasts.length }, touched };
}
