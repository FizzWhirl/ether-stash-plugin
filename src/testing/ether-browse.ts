// `kinds.browse` as Ether v0.3.18 pages it (`pluginitems/browse.go`): a sort with its direction
// in the name (`released:desc`), keyset cursors in Ether's own encoding (base64url JSON
// `{s, d, iv|sv, r}`, the plugin writes some itself: `scene-browse.ts`), ties broken by item ref, facets
// as Ether applies them, and a text `query` answered best first, on one page (Ether's cursor for more is left out: the plugin asks for none). The total comes
// as ether#682 decided: when `total: "exact"` was asked, or, by default (`"cheap"`), when it is
// free; never for `"none"`. Every browse is recorded, with how many matching rows Ether counted.
//
// A field sort (`field:<key>[:asc|:desc]`, ether#948, v0.3.28) as `browse_field_sort.go` answers
// it: refused unless the kind in `manifest.json` declares it on an indexed number field; ascending
// unless `:desc` or `desc: true` (a suffix wins); ties by ref in the same direction; a stored 0 a
// number like any other; then the items with no value, by Ether's sort title (`title-sort.ts`) and
// ref, either way. Its cursor
// names the sort and direction, and one written for another is refused.
//
// A library Rule (`rule`) is inside every browse and every total, as Ether puts the Viewer's
// visibility into each browse's WHERE (`appendVisibilityForViewer`, internal/pluginitems/
// visibility.go:49, from `buildBrowsePlan`, browse.go:515, v0.3.28): a hidden item is in no page
// and no total. Nothing tells the plugin a Rule changed. Checked on live 2026-12-01: with an Owner
// Rule Ether's total for the owner was 167,427 of 993,703.

import { searchedWords, searchTokens, textMatches } from "../stash/browse-match.ts";
import type { EtherBrowseQuery, KindBrowseQuery, KindItemInput, KindPage } from "../host.ts";
import { fieldSortColumn, parseFieldSort, type FieldSort } from "../stash/field-sort.ts";
import { MANIFEST } from "./manifest.ts";
import { addedAtOf, facetFilter } from "./memory-host.ts";
import { titleSortKey } from "./title-sort.ts";

/**
 * Whether a browse's page carries its total. `"cheap"` is modelled at its least: free only with no facets and no text search (Ether's tally), so a plugin that needs a
 * filtered count and does not ask `"exact"` is caught.
 */
export function givesTotal(q: KindBrowseQuery | EtherBrowseQuery): boolean {
  const want = q.total ?? "cheap";
  if (want === "exact") return true;
  if (want === "none") return false;
  const facets = [q.facets, q.allFacets, q.excludeFacets].some((m) => Object.values(m ?? {}).some((v) => v.length > 0));
  const more = Object.keys(q.anyGroups ?? {}).length > 0 || Object.keys(q.empty ?? {}).length > 0 || !!q.excludeQuery;
  return !facets && !more && !q.query;
}

const ref = (item: KindItemInput) => `pk:test:scene:${item.id}`;
const cmp = (a: number | string, b: number | string) => (a < b ? -1 : a > b ? 1 : 0);
const byRef = (a: KindItemInput, b: KindItemInput) => cmp(ref(a), ref(b));

/** Whether the kind declares `field:<key>` on an indexed number field (`IndexedSortField`). */
function declaresFieldSort(kind: string, key: string): boolean {
  const decl = MANIFEST.ether.contributes.mediaKinds.find((k) => k.key === kind);
  const field = decl?.fields.find((f) => f.key === key);
  return Boolean(decl?.browse.sorts.includes(fieldSortColumn(key)) && field?.indexed && ["int", "float", "date", "duration"].includes(field.type));
}

/** A cursor as Ether encodes it: the sort, its direction, the last item's sort value and ref. */
type Cursor = { s: string; d?: boolean; p?: number; sp?: boolean; iv?: number; sv?: string; r: string };

function decode(cursor: string): Cursor {
  const b64 = cursor.replace(/-/g, "+").replace(/_/g, "/");
  const json = Buffer.from(b64 + "=".repeat((4 - (b64.length % 4)) % 4), "base64").toString("utf8");
  try {
    const c = JSON.parse(json) as Cursor;
    if (!c.r && !c.sp) throw new Error("pluginitems: cursor missing item_ref");
    return c;
  } catch (caught) {
    if (caught instanceof Error && caught.message.includes("cursor")) throw caught;
    throw new Error("pluginitems: invalid cursor payload");
  }
}

const encode = (c: object) => Buffer.from(JSON.stringify(c)).toString("base64url");

const values = (item: KindItemInput, field: string): string[] => {
  if (field === "released") return item.released ? [String(item.released)] : [];
  if (field === "year") return item.year ? [String(item.year)] : [];
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

export interface EtherBrowse {
  browse: (kind: string, q: KindBrowseQuery | EtherBrowseQuery) => KindPage;
  /** Every browse asked, with the rows Ether counted for its total (0 when no facets: its tally; 0 when it gave none). */
  asked: { query: KindBrowseQuery | EtherBrowseQuery; counted: number }[];
  /** Refuse cursors the plugin wrote (an Ether whose cursor encoding changed). */
  refuseForeignCursors?: boolean;
  /** The Viewer's library Rules: the items they leave visible (absent: every item). */
  rule?: (item: KindItemInput) => boolean;
}

export function etherBrowse(items: KindItemInput[]): EtherBrowse {
  const handed = new Set<string>();
  const out: EtherBrowse = {
    asked: [],
    // Ether gives each item with the title it sorts by (`core.KindItem.SortTitle`, scanned in
    // `pluginitems/store.go`, v0.4.2-beta.10).
    browse: (kind, q) => {
      const page = pageOf(kind, q);
      return { ...page, items: page.items.map((i) => ({ ...i, sortTitle: titleSortKey(i.title) })) };
    },
  };
  const pageOf: EtherBrowse["browse"] = (_kind, q) => {
    const facets = [q.facets, q.allFacets, q.excludeFacets].some((m) => Object.values(m ?? {}).some((v) => v.length > 0));
    let list = items.filter((i) => !out.rule || out.rule(i)).filter(facetFilter(q, values));
    // The items the same text search finds, unless it has no word (`appendBrowseExcludeQuery`, `pluginitems/browse_filters.go`, v0.4.2-beta.10).
    if (searchTokens(q.excludeQuery ?? "").length > 0) list = list.filter((i) => !textMatches(q.excludeQuery!, i));
    const counts = givesTotal(q);
    const totalOf = (n: number) => (counts ? { total: n } : {});
    out.asked.push({ query: q, counted: facets && counts ? list.length : 0 });
    const limit = Math.min(1000, q.limit ?? 200);
    const field = parseFieldSort(q.sort, q.desc);
    if (field && !declaresFieldSort(_kind, field.key)) throw new Error("validation: sort: must name a field sort declared in browse.sorts");
    if (q.query) {
      list = bestFirst(list.filter((i) => textMatches(q.query!, i)), q.query);
      return { items: list.slice(0, limit), ...totalOf(list.length) };
    }
    if (field) return fieldSorted(list, field, q.cursor, limit, totalOf, handed);
    const [sortName, sortDir] = (q.sort ?? "").split(":");
    if (sortName === "released") return releasedSorted(list, sortDir !== "asc", q.cursor, limit, totalOf, handed, out.refuseForeignCursors);
    const [name = "title", dir] = (q.sort ?? "title").split(":");
    const { col, desc, key } = columnOf(name, dir);
    list = byColumn(list, name, dir);
    const total = list.length;
    if (q.cursor) {
      if (out.refuseForeignCursors && !handed.has(q.cursor)) throw new Error("validation: cursor: invalid cursor");
      const c = decode(q.cursor);
      const v = col === "title" ? (c.sv ?? "") : col === "rating" ? ((c as { fv?: number }).fv ?? 0) : (c.iv ?? 0);
      // Ether's keyset predicate: ASC `col >= v AND (col > v OR ref > r)`; DESC `col <= v AND (col < v OR ref > r)`.
      list = list.filter((i) => {
        const k = key(i);
        return desc ? cmp(k, v) <= 0 && (cmp(k, v) < 0 || ref(i) > c.r) : cmp(k, v) >= 0 && (cmp(k, v) > 0 || ref(i) > c.r);
      });
    }
    const page = list.slice(0, limit);
    let nextCursor: string | undefined;
    if (list.length > limit) {
      const last = page.at(-1)!;
      const column = col === "title" ? "sort_title" : col === "added" ? "added_at" : col === "index" ? "idx" : col;
      nextCursor = encode({ s: column, ...(desc ? { d: true } : {}), ...(col === "title" ? { sv: key(last) } : col === "rating" ? { fv: key(last) } : { iv: key(last) }), r: ref(last) });
      handed.add(nextCursor);
    }
    return { items: page, ...totalOf(total), ...(nextCursor ? { nextCursor } : {}) };
  };
  return out;
}

/** The column a sort names, its direction, and an item's value there (`parseBrowseSort`). */
function columnOf(name: string, dir: string | undefined) {
  const col = ["added", "released", "year", "rating", "index"].includes(name) ? name : "title";
  const desc = dir ? dir === "desc" : col !== "title" && col !== "index";
  const key = (i: KindItemInput): number | string =>
    col === "title" ? titleSortKey(i.title) : col === "added" ? addedAtOf(i) : col === "year" ? (i.year ?? 0) : col === "rating" ? (i.rating ?? 0) : col === "index" ? (i.index ?? 0) : (i.released ?? 0);
  return { col, desc, key };
}

function byColumn(list: KindItemInput[], name: string, dir: string | undefined): KindItemInput[] {
  const { desc, key } = columnOf(name, dir);
  return [...list].sort((a, b) => (desc ? cmp(key(b), key(a)) : cmp(key(a), key(b))) || byRef(a, b));
}

/**
 * What a text search finds, best first whatever `sort` was asked: Ether gives its search neither the browse's sort nor its cursor
 * (`adapterKindBrowse`, `internal/app/frontend_adapter.go`, v0.4.1 to v0.4.2-beta.10). Those with every word in the title come first,
 * then the shorter text, by title among equals (`searchSQLite`, `pluginitems/search_sqlite.go`).
 */
function bestFirst(list: KindItemInput[], query: string): KindItemInput[] {
  const rank = (i: KindItemInput) => [textMatches(query, { title: i.title }) ? 0 : 1, searchedWords(i).length] as const;
  return list
    .map((item) => ({ item, rank: rank(item) }))
    .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || cmp(titleSortKey(a.item.title), titleSortKey(b.item.title)) || byRef(a.item, b.item))
    .map(({ item }) => item);
}

/**
 * A page by release date as Ether v0.4.1-beta.4 pages it (`release_browse.go`, ether 1ec271e9e):
 * in three segments, dated after 1970, dated before it, then undated, for newest first; before,
 * after, undated for oldest first; each by date in the asked direction, ties by ref. A cursor's
 * date names the segment it resumes in (0: the undated one, after its ref); no ref: that segment
 * from its start.
 */
function releasedSorted(
  list: KindItemInput[],
  desc: boolean,
  cursor: string | undefined,
  limit: number,
  totalOf: (n: number) => { total?: number },
  handed: Set<string>,
  refuseForeign?: boolean,
): KindPage {
  const total = list.length;
  const date = (i: KindItemInput) => i.released ?? 0;
  const segmentOf = (v: number) => (v > 0 ? ">0" : v < 0 ? "<0" : "=0");
  const order = desc ? [">0", "<0", "=0"] : ["<0", ">0", "=0"];
  const sorted = order.flatMap((seg) => list.filter((i) => segmentOf(date(i)) === seg).sort((a, b) => (desc ? date(b) - date(a) : date(a) - date(b)) || byRef(a, b)));
  let rest = sorted;
  if (cursor) {
    if (refuseForeign && !handed.has(cursor)) throw new Error("validation: cursor: invalid cursor");
    const c = decode(cursor);
    const v = c.iv ?? 0;
    const at = order.indexOf(segmentOf(v));
    rest = sorted.filter((i) => {
      const s = order.indexOf(segmentOf(date(i)));
      if (s !== at) return s > at;
      if (c.r === "") return true;
      if (v === 0) return ref(i) > c.r;
      const d = date(i);
      return d === v ? ref(i) > c.r : desc ? d < v : d > v;
    });
  }
  const page = rest.slice(0, limit);
  let nextCursor: string | undefined;
  if (rest.length > limit) {
    const last = page.at(-1)!;
    nextCursor = encode({ s: "released", ...(desc ? { d: true } : {}), ...(date(last) !== 0 ? { iv: date(last) } : {}), r: ref(last) });
    handed.add(nextCursor);
  }
  return { items: page, ...totalOf(total), ...(nextCursor ? { nextCursor } : {}) };
}

/** A page of a field sort: the items with a value, then those without (`browseIndexedField`). */
function fieldSorted(
  list: KindItemInput[],
  field: FieldSort,
  cursor: string | undefined,
  limit: number,
  totalOf: (n: number) => { total?: number },
  handed: Set<string>,
): KindPage {
  const total = list.length;
  const name = fieldSortColumn(field.key);
  const valueOf = (i: KindItemInput): number | null => {
    const v = (i.fields ?? {})[field.key];
    return typeof v === "number" ? v : null;
  };
  const sign = field.desc ? -1 : 1;
  const valued = list.filter((i) => valueOf(i) !== null).sort((a, b) => sign * (valueOf(a)! - valueOf(b)!) || sign * byRef(a, b));
  const title = (i: KindItemInput) => titleSortKey(i.title);
  const missing = list.filter((i) => valueOf(i) === null).sort((a, b) => cmp(title(a), title(b)) || byRef(a, b));
  let rest = [...valued, ...missing];
  if (cursor) {
    const c = decode(cursor);
    if (c.s !== name || Boolean(c.d) !== field.desc) throw new Error(`pluginitems: invalid cursor for sort "${name}"`);
    if (c.p === 1) {
      rest = c.sp ? missing : missing.filter((i) => title(i) > (c.sv ?? "") || (title(i) === (c.sv ?? "") && ref(i) > c.r));
    } else {
      const v = c.iv ?? 0;
      rest = [...valued.filter((i) => sign * (valueOf(i)! - v) > 0 || (valueOf(i) === v && sign * cmp(ref(i), c.r) > 0)), ...missing];
    }
  }
  const page = rest.slice(0, limit);
  let nextCursor: string | undefined;
  if (rest.length > limit) {
    const last = page.at(-1)!;
    const d = field.desc ? { d: true } : {};
    const lastValue = valueOf(last);
    const next = rest[limit]!;
    nextCursor =
      lastValue !== null
        ? valueOf(next) !== null
          ? encode({ s: name, ...d, ...(lastValue !== 0 ? { iv: lastValue } : {}), r: ref(last) })
          : encode({ s: name, ...d, p: 1, sp: true, r: "" })
        : encode({ s: name, ...d, p: 1, sv: title(last), r: ref(last) });
    handed.add(nextCursor);
  }
  return { items: page, ...totalOf(total), ...(nextCursor ? { nextCursor } : {}) };
}
