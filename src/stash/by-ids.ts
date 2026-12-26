// A list of Scenes named by their ids, however many: the ones a Viewer's history picks ("rated 4
// stars or more", or sorted by last played). Ether takes at most 256 facet values a browse
// (`MaxKindBrowseFacetValues`, `internal/plugins/host_kinds.go`, v0.4.2-beta.10), so the ids go in
// parts, each its own browse with the list's other criteria, and the parts are put together here.
//
// **Cost** (live 2026-12-25, 16,179 Scenes, 250 ids a part, with or without a Tag beside them): a
// part counted, or its first 40 rows, takes 50 to 130 ms, and all 250 rows 200 to 290 ms. So a part
// is read only as far as the page needs, and otherwise only counted: a first page over 5,000
// Scenes is about 2 s. No page is kept: Ether answers each request on another instance, and a
// history changes with every play. A list that would outlast the answer is refused (`ListTooLong`),
// never cut short.

import type { Host, KindBrowseQuery, KindItemInput } from "../host.ts";
import type { AgeOrder } from "./age-sort.ts";
import { itemValues, matcher, valuesSent } from "./browse-match.ts";
import { inTime } from "./criteria.ts";
import { instanceMemory } from "../instance-memory.ts";
import { viewerScope } from "./exact.ts";
import { parseFieldSort } from "./field-sort.ts";
import { browser, MAX_BROWSE, MAX_FACET_VALUES } from "./scene-browse.ts";

type Item = KindItemInput & { unavailable?: unknown };

/** Ids one browse should have room for, at least: fewer and a history of a thousand Scenes takes tens of browses. */
export const MIN_IDS = 64;

/**
 * A query as its parts are asked. Beside a long any-of list (200 Favourite Performers) few ids fit a
 * browse, so that list is left out of what Ether is asked, and `keep` checks it here on the rows:
 * those of the ids alone, never all the Scenes of the names.
 */
function forParts(query: KindBrowseQuery, ids: string[]): { query: KindBrowseQuery; keep?: (item: Item) => boolean } {
  const room = MAX_FACET_VALUES - valuesSent(query);
  if (room >= Math.min(MIN_IDS, ids.length)) return { query };
  const [longest] = Object.entries(query.facets ?? {}).sort((a, b) => b[1].length - a[1].length);
  if (!longest || longest[1].length < MIN_IDS) return { query };
  const { [longest[0]]: _, ...facets } = query.facets!;
  return { query: { ...query, facets }, keep: matcher({ facets: { [longest[0]]: longest[1] } }) };
}

/** The ids in parts that fit one browse beside the query's own values. */
function partsOf(query: KindBrowseQuery, ids: string[]): string[][] {
  const size = Math.max(1, MAX_FACET_VALUES - valuesSent(query));
  return Array.from({ length: Math.ceil(ids.length / size) }, (_, i) => ids.slice(i * size, (i + 1) * size));
}

/** The parts, and one part's browse: at most `limit` of its Scenes that the query lists, and how many it lists in all. */
function partReader(host: Host, asked: KindBrowseQuery, ids: string[], answerBy: number | undefined, of?: "history" | "names") {
  const browse = browser(host);
  const { query, keep } = forParts(asked, ids);
  const read = async (part: string[], limit: number): Promise<{ count: number; items: Item[] }> => {
    inTime(answerBy, ids.length, of);
    if (keep) {
      const got = await browse({ ...query, facets: { ...query.facets, stashId: part }, limit: part.length, total: "none" });
      const items = got.items.filter(keep);
      return { count: items.length, items: items.slice(0, limit) };
    }
    const got = await browse({ ...query, facets: { ...query.facets, stashId: part }, limit: Math.max(1, limit), total: "exact" });
    return { count: got.total ?? got.items.length, items: limit > 0 ? got.items : [] };
  };
  return { parts: partsOf(query, ids), read };
}

/** How long an instance keeps the Scenes of a long list of names, as it keeps the library's size (`estimates.ts`): its pages follow one another. */
const NAMED_TTL_MS = 60_000;
const namedScenes = instanceMemory(() => new Map<string, { at: number; ids: string[] }>());

/**
 * The Scenes with any of these values of a field, newest first: more values than one browse takes
 * (a Viewer with 300 Favourite Performers). A Scene may have values of several parts, so no parts'
 * counts add up: each part is read whole, 1,000 rows in 0.6 to 1.3 s (live 2026-12-25, 256 Performers of 2,491 Scenes).
 */
export async function scenesWithAny(host: Host, field: string, values: string[], answerBy?: number): Promise<string[]> {
  const held = namedScenes(host);
  const key = JSON.stringify([viewerScope(host), field, values]);
  const kept = held.get(key);
  if (kept && Date.now() - kept.at < NAMED_TTL_MS) return kept.ids;
  const browse = browser(host);
  const found = new Map<string, number>();
  for (let i = 0; i < values.length; i += MAX_FACET_VALUES) {
    const part = { facets: { [field]: values.slice(i, i + MAX_FACET_VALUES) }, sort: "released:desc", limit: MAX_BROWSE, total: "none" as const };
    let cursor: string | undefined;
    do {
      inTime(answerBy, found.size, "names");
      const page = await browse({ ...part, ...(cursor ? { cursor } : {}) });
      for (const item of page.items) found.set(item.id, item.released ?? 0);
      cursor = page.nextCursor;
    } while (cursor);
  }
  const ids = [...found].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0])).map(([id]) => id);
  if (held.size >= 8) held.clear();
  held.set(key, { at: Date.now(), ids });
  return ids;
}

/** How many of these Scenes the query lists. */
export async function countAmong(host: Host, query: KindBrowseQuery, ids: string[], answerBy?: number): Promise<number> {
  const { parts, read } = partReader(host, query, ids, answerBy);
  let count = 0;
  for (const part of parts) count += (await read(part, 0)).count;
  return count;
}

const cmp = (a: number | string, b: number | string) => (a < b ? -1 : a > b ? 1 : 0);
const byId = (a: Item, b: Item) => cmp(a.id, b.id);
/** By a number, the items with none last whichever way. */
const byNumber = (of: (item: Item) => number | null, desc: boolean) => (a: Item, b: Item) => {
  const x = of(a);
  const y = of(b);
  if (x === null || y === null) return Number(x === null) - Number(y === null);
  return desc ? y - x : x - y;
};
const releasedOf = (item: Item) => item.released || null;
/** The title as Ether sorts it, which it gives with each item it lists (`core.KindItem.SortTitle`). */
const titleOf = (item: Item) => item.sortTitle ?? item.title.toLowerCase();

/**
 * The order of a query's sort, as Ether lists it (`browse.go`, `browse_field_sort.go`,
 * `release_browse.go`): ties by the item's ref, whose only part that differs is the id.
 */
export function comparatorOf(sort: string, byAge: AgeOrder | undefined): (a: Item, b: Item) => number {
  if (byAge) {
    // The buckets of `age-sort.ts`: by the youngest age (or the oldest), newest first within one.
    const age = (item: Item) => {
      const ages = itemValues(item, "ages").map(Number).filter(Number.isFinite);
      return ages.length > 0 ? (byAge === "youngest" ? Math.min(...ages) : Math.max(...ages)) : null;
    };
    const ages = byNumber(age, byAge === "oldest");
    const newest = byNumber(releasedOf, true);
    return (a, b) => ages(a, b) || newest(a, b) || byId(a, b);
  }
  const field = parseFieldSort(sort);
  if (field) {
    const valueOf = (item: Item) => {
      const v = item.fields?.[field.key];
      return typeof v === "number" ? v : null;
    };
    const values = byNumber(valueOf, field.desc);
    return (a, b) => values(a, b) || (valueOf(a) === null ? cmp(titleOf(a), titleOf(b)) || byId(a, b) : field.desc ? byId(b, a) : byId(a, b));
  }
  const [column, direction] = sort.split(":");
  const desc = direction === "desc";
  if (column === "title") return (a, b) => (desc ? cmp(titleOf(b), titleOf(a)) : cmp(titleOf(a), titleOf(b))) || byId(a, b);
  const numbers = byNumber(column === "index" ? (item) => item.index || null : releasedOf, desc);
  return (a, b) => numbers(a, b) || byId(a, b);
}

/**
 * A page of the Scenes among `ids` that the query lists, and how many there are. `inOrder`: as the
 * ids come; else by the query's sort, or by `byAge`. "Date added" is by release date: Ether does
 * not say when it added an item. A text search's own ranking holds within a part only, so its
 * Scenes go by the sort.
 */
export async function pageAmong(
  host: Host,
  asked: KindBrowseQuery,
  ids: string[],
  { page, limit, inOrder, byAge, answerBy, of }: { page: number; limit: number; inOrder: boolean; byAge?: AgeOrder; answerBy?: number; of?: "history" | "names" },
): Promise<{ count: number; items: Item[] }> {
  const sort = (asked.sort ?? "released:desc").replace(/^added:/, "released:");
  const query = { ...asked, sort };
  const { parts, read } = partReader(host, query, ids, answerBy, of);
  const start = (Math.max(1, page) - 1) * limit;
  const end = start + limit;
  let count = 0;
  let found: Item[] = [];
  if (inOrder) {
    // `found` holds the page alone: a part is read only when the page may reach into it.
    for (const part of parts) {
      const reaches = count < end && count + part.length > start;
      const got = await read(part, reaches ? part.length : 0);
      if (reaches) {
        const items = new Map(got.items.map((i) => [i.id, i]));
        const listed = part.flatMap((id) => (items.has(id) ? [items.get(id)!] : []));
        found.push(...listed.slice(Math.max(0, start - count), Math.max(0, end - count)));
      }
      count += got.count;
    }
    return { count, items: found };
  }
  const compare = comparatorOf(sort, byAge);
  // Where Ether's own order of a part is not this one (its text ranking, an age's buckets, unknown
  // lengths first), the whole part is read.
  const whole = Boolean(query.query) || byAge !== undefined || sort === "index:asc";
  for (const part of parts) {
    const got = await read(part, whole ? part.length : Math.min(part.length, end));
    count += got.count;
    found = found.concat(got.items).sort(compare).slice(0, end);
  }
  return { count, items: found.slice(start) };
}
