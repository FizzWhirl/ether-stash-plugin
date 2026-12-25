// Scenes asked of Ether's `kinds.browse`: its bounds, the cursors the add-on writes for it, and the
// Scenes of a list left out here because they are more than one browse can leave out. How a list is
// paged is `paging.ts`; a random order of one, `random-scenes.ts`.

import type { Host, KindBrowseQuery, KindItemInput, KindPage } from "../host.ts";
import { KIND } from "../catalogue/kind.ts";
import { instanceMemory } from "../instance-memory.ts";
import { fnv1a } from "../local/store.ts";
import { forEther, matcher, valuesSent } from "./browse-match.ts";
import { inTime } from "./criteria.ts";
import { parseFieldSort } from "./field-sort.ts";

export type Item = KindItemInput & { unavailable?: unknown };

/**
 * Ether's bound on facet values in one browse, across `facets`, `allFacets` and `excludeFacets`
 * (`MaxBrowseFacetValues`, `pluginitems/limits.go`, v0.3.17); past it the browse fails.
 */
export const MAX_FACET_VALUES = 256;

/** Ether's largest browse page (`MaxBrowseLimit`, `pluginitems/limits.go`). */
export const MAX_BROWSE = 1000;

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Base64url without padding (Go's `RawURLEncoding`) of an ASCII string; QuickJS may lack `btoa`. */
export function base64url(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i += 3) {
    const a = s.charCodeAt(i);
    const b = i + 1 < s.length ? s.charCodeAt(i + 1) : NaN;
    const c = i + 2 < s.length ? s.charCodeAt(i + 2) : NaN;
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | (Number.isNaN(b) ? 0 : b >> 4)];
    if (!Number.isNaN(b)) out += B64[((b & 15) << 2) | (Number.isNaN(c) ? 0 : c >> 6)];
    if (!Number.isNaN(c)) out += B64[c & 63];
  }
  return out;
}

/**
 * An Ether cursor that starts a `released` browse at a date: descending, the Scenes released at
 * or before `value`; ascending, those at or after it. `after` breaks ties by item ref: " " keeps
 * every Scene of that date, "~" none of them. `column` is Ether's own name for the sort's column
 * (`normalizeSortField`): `idx` for a browse sorted by `index`, a Scene's length; `added_at` (in seconds) by `added`.
 */
export function seekCursor(desc: boolean, value: number, after = " ", column: "released" | "idx" | "added_at" = "released"): string {
  return base64url(JSON.stringify({ s: column, ...(desc ? { d: true } : {}), iv: value, r: after }));
}

/** Ether's names of its integer sort columns, and the item's value each sorts by. */
const NUMBERS: Record<string, [column: string, value: (item: Item) => number | undefined]> = {
  released: ["released", (i) => i.released],
  index: ["idx", (i) => i.index],
  year: ["year", (i) => i.year],
};

/**
 * The cursor Ether would write after this Scene in a browse by this sort (`newBrowseCursor`,
 * `pluginitems/browse.go`; a field sort's, `browseIndexedField`, v0.4.2-beta.10), from what Ether gave
 * with it. Null for a sort whose value it does not give: when a Scene was added (`core.KindItem.AddedAt`).
 */
export function cursorAfter({ col, desc }: { col: string; desc: boolean }, item: Item, refPrefix: string): string | null {
  const cursor = (value: object) => {
    const json = JSON.stringify({ s: col === "title" ? "sort_title" : (NUMBERS[col]?.[0] ?? col), ...(desc ? { d: true } : {}), ...value, r: refPrefix + item.id });
    // A title may hold any letter; escaped, each is ASCII, as `base64url` needs.
    return base64url(json.replace(/[^\0-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`));
  };
  const byTitle = (phase: object) => (item.sortTitle === undefined ? null : cursor({ ...phase, sv: item.sortTitle }));
  if (col === "title") return byTitle({});
  const number = NUMBERS[col];
  if (number) return cursor({ iv: number[1](item) ?? 0 });
  const field = parseFieldSort(col);
  if (!field) return null;
  const value = item.fields?.[field.key];
  // The Scenes without the number come last, by title.
  if (value === undefined || value === null) return byTitle({ p: 1 });
  return Number.isInteger(value) ? cursor({ iv: value }) : null;
}

/**
 * What an instance has learned of Ether's cursors: whether Ether takes the plugin's own (false
 * after it refused one, then never again), and its item refs before the Scene id
 * (`pk:<plugin>:<kind>:`), read from a cursor Ether wrote.
 */
export const cursors = instanceMemory(() => ({ seeking: true, refPrefix: null as string | null }));

export const refusedCursor = (caught: unknown) => /cursor/i.test(caught instanceof Error ? caught.message : String(caught));

export type Browse = (q: KindBrowseQuery) => Promise<KindPage>;

export function browser(host: Host): Browse {
  const browse = host.kinds?.browse;
  // Ether refuses `kinds.browse` outside a viewer's request (in a job).
  if (!browse) throw new Error("kinds.browse is unavailable here: only a viewer's request may browse");
  return (q) => Promise.resolve(browse.call(host.kinds, KIND, forEther(q)));
}

const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

/** Decodes base64url (ASCII content; QuickJS may lack `atob`). */
export function unbase64url(s: string): string {
  let out = "";
  let bits = 0;
  let acc = 0;
  for (const c of s) {
    const v = B64_INDEX.get(c);
    if (v === undefined) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((acc >> bits) & 0xff);
    }
  }
  return out;
}

/** Learns Ether's item ref prefix from a cursor it wrote after `last`. */
export function learnRefPrefix(host: Host, cursor: string | undefined, last: Item | undefined) {
  const known = cursors(host);
  if (known.refPrefix !== null || !cursor || !last) return;
  try {
    const r = (JSON.parse(unbase64url(cursor)) as { r?: unknown }).r;
    if (typeof r === "string" && r.endsWith(":" + last.id) && r.startsWith("pk:")) known.refPrefix = r.slice(0, r.length - last.id.length);
  } catch {
    // Not Ether's encoding: pages carry on by skips.
  }
}

/**
 * A page's Scenes again, from their ids: a browse of those ids (cheap: Ether reads only them), one
 * for each 256 of them, Ether's bound (a page holds up to 1,000: #36).
 */
export async function byIds(browse: Browse, ids: string[], sort: string | undefined): Promise<Item[] | null> {
  const out = await present(browse, ids, sort);
  // A Scene gone (removed, or hidden by a Rule since): read the page again.
  return out.length === ids.length ? out : null;
}

/** Those of these Scenes the Viewer can see now, in the order given. */
export const heldScenes = (host: Host, ids: string[]): Promise<Item[]> => present(browser(host), ids, undefined);

async function present(browse: Browse, ids: string[], sort: string | undefined): Promise<Item[]> {
  const byId = new Map<string, Item>();
  for (let at = 0; at < ids.length; at += MAX_FACET_VALUES) {
    const part = ids.slice(at, at + MAX_FACET_VALUES);
    const got = await browse({ facets: { stashId: part }, ...(sort ? { sort } : {}), limit: part.length, total: "none" });
    for (const i of got.items) byId.set(i.id, i);
  }
  return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
}

/**
 * Scenes a list leaves out by id, more than Ether's bound of facet values lets it leave out itself:
 * those a Viewer's history does not pass ("never played", after a thousand plays). They are dropped
 * from each page here and taken off Ether's count of the list.
 */
export interface LeftOut {
  ids: ReadonlySet<string>;
  /** How many of them the list would hold (`countAmong`, `by-ids.ts`). */
  hits: number;
  /** Names the set in a list's key (`leftOutOf`). */
  key: string;
}

/** Ether's count of a list without the Scenes left out here. */
export const lessLeftOut = <T extends number | null | undefined>(n: T, leftOut: LeftOut | undefined): T => (typeof n === "number" ? (Math.max(0, n - (leftOut?.hits ?? 0)) as T) : n);

export const listsWith = (leftOut: LeftOut | undefined) => (item: Item) => !leftOut?.ids.has(item.id);

export const leftOutOf = (ids: string[], hits: number): LeftOut => ({ ids: new Set(ids), hits, key: `${ids.length}:${fnv1a([...ids].sort().join()).toString(36)}` });

/** Excluded Scene ids (a title put first, `title-search.ts`) that the rest of a walked list would hold. */
export async function excludedHits(browse: Browse, query: KindBrowseQuery): Promise<number> {
  const ids = query.excludeFacets?.stashId ?? [];
  if (ids.length === 0) return 0;
  const rest = { ...query, excludeFacets: { ...query.excludeFacets } };
  delete rest.excludeFacets.stashId;
  const keep = matcher(rest);
  const got = await browse({ facets: { stashId: ids }, limit: ids.length, total: "none" });
  return got.items.filter(keep).length;
}

/** How many Scenes left out here a text search can leave out itself. */
export const textRoom = (query: KindBrowseQuery): number => Math.max(0, MAX_FACET_VALUES - valuesSent(query));

/**
 * What a text search can reach of a list with Scenes left out here. When its 1,000 rows are full,
 * each one left out costs a Scene that would be listed: as many of those as fit are left out by
 * Ether in a second search, which then finds as many more. Only ids seen to match go there: any
 * other takes a value and gives nothing.
 */
export async function textRows(browse: Browse, query: KindBrowseQuery, leftOut: LeftOut, answerBy?: number): Promise<Item[]> {
  const rows = async (q: KindBrowseQuery) => {
    inTime(answerBy, leftOut.ids.size);
    return (await browse({ ...q, limit: MAX_BROWSE, total: "none" })).items;
  };
  let found = await rows(query);
  const dropped = found.filter((i) => leftOut.ids.has(i.id)).slice(0, textRoom(query)).map((i) => i.id);
  if (found.length >= MAX_BROWSE && dropped.length > 0) found = await rows({ ...query, excludeFacets: { ...query.excludeFacets, stashId: [...(query.excludeFacets?.stashId ?? []), ...dropped] } });
  return found.filter(listsWith(leftOut));
}
