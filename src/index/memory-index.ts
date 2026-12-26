// The Scene index in plain memory, for the tickets built beside the real one: the same answers from
// a list it reads through. To be replaced by the one in durable blobs behind the same interface.

import { AGE_FIELDS } from "../catalogue/item.ts";
import type { Host, KindBrowseQuery } from "../host.ts";
import { etherShape, facetTest, itemValues, searchedWords, searchTokens, textMatches, type BrowseItem } from "../stash/browse-match.ts";
import { parseFieldSort } from "../stash/field-sort.ts";
import { fieldsOf, idOf, rowOf, withMarks, type IndexRow } from "./row.ts";
import { MARK_KEPT_MS, type IndexAsk, type IndexSource, type IndexView, type PageAsk, type SceneIndex } from "./scene-index.ts";
import { shuffledPlace } from "./shuffle.ts";
import { sortTitle } from "./sort-title.ts";
import { twinsNotListed } from "./twins.ts";

type Held = { row: IndexRow; source: IndexSource };
type State = ReadonlyMap<string, Held>;
/** By the host's storage, as the real one is: an instance started again finds it. */
const stored = new WeakMap<object, { at: number; states: { mark: string; rows: State; until: number }[] }>();

export function memoryIndex(host: Host): SceneIndex {
  const place = (host.kinds ?? host.kv) as object;
  const index = stored.get(place) ?? { at: 0, states: [{ mark: "0", rows: new Map(), until: Infinity }] };
  stored.set(place, index);
  const newest = () => index.states.at(-1)!;
  const change = (make: (rows: Map<string, Held>) => void) => {
    const rows = new Map(newest().rows);
    make(rows);
    newest().until = Date.now() + MARK_KEPT_MS;
    index.states = [...index.states.filter((s) => s.until > Date.now()), { mark: String(++index.at), rows, until: Infinity }];
  };
  return {
    put: async (source, scenes) => change((rows) => scenes.forEach((s) => rows.set(idOf(s), { row: rowOf(s), source: source === "held" ? (rows.get(idOf(s))?.source ?? source) : source }))),
    mark: async (marks) =>
      change((rows) => {
        for (const [id, fields] of marks) {
          const held = rows.get(id);
          if (held) rows.set(id, { ...held, row: withMarks(held.row, fields) });
        }
      }),
    remove: async (ids, only) => change((rows) => ids.forEach((id) => (!only || rows.get(id)?.source === only) && rows.delete(id))),
    at: async (mark) => {
      const state = index.states.find((s) => s.mark === mark) ?? newest();
      return viewOf(state.mark, state.rows);
    },
    upkeep: async () => false,
    status: async () => {
      const rows: Record<IndexSource, number> = { stashdb: 0, theporndb: 0, held: 0 };
      for (const { source } of newest().rows.values()) rows[source as IndexSource]++;
      return { rows, bytes: 0 };
    },
  };
}

type Listed = BrowseItem & { id: string; row: IndexRow; youngest?: number; oldest?: number };

function viewOf(mark: string, state: State): IndexView {
  let twins: Set<string> | undefined;
  const matching = (ask: IndexAsk): Listed[] => {
    const test = (q: KindBrowseQuery) => {
      const facets = facetTest(etherShape(q), valuesOf);
      return (i: Listed) => facets(i) && (!q.query || textMatches(q.query, i)) && (searchTokens(q.excludeQuery ?? "").length === 0 || !textMatches(q.excludeQuery!, i));
    };
    const asked = test(ask.query);
    const more = Object.fromEntries(Object.entries(ask.sources ?? {}).map(([source, any]) => [source, any!.map(test)])) as Partial<Record<IndexSource, ((i: Listed) => boolean)[]>>;
    twins ??= twinsNotListed([...state.values()].map(({ row }) => row));
    return [...state.values()].flatMap(({ row, source }) => {
      if (twins!.has(row.id)) return [];
      const { id, title, released, year } = row;
      const item: Listed = { id, title, row, fields: fieldsOf(row, ask.listed ?? []), released, year, ...agesOf(row, ask.listed ?? []) };
      const theirs = ask.sources ? more[source] : [];
      return theirs && (theirs.length === 0 || theirs.some((t) => t(item))) && asked(item) ? [item] : [];
    });
  };
  return {
    mark,
    page: async (ask: PageAsk) => {
      const list = matching(ask).sort(ask.random === undefined ? orderOf(ask.query) : byId);
      const { offset, limit, random } = ask;
      const places = Array.from({ length: Math.max(0, Math.min(limit, list.length - offset)) }, (_, i) => (random === undefined ? offset + i : shuffledPlace(random, list.length, offset + i)));
      return { ids: places.map((at) => list[at]!.id), count: list.length };
    },
    counts: async (groups, ask) => {
      const list = matching(ask);
      return groups.map((any) => (any.some((alt) => alt.values.length > 0) ? list.filter(facetTest(etherShape({ anyOf: [any] }), valuesOf)).length : 0));
    },
    values: async (field, ask) => {
      const counts = new Map<string, number>();
      for (const item of matching(ask)) for (const v of new Set(itemValues(item, field))) counts.set(v, (counts.get(v) ?? 0) + 1);
      return { values: [...counts.keys()], counts: [...counts.values()] };
    },
    known: async (ids) =>
      new Map(ids.flatMap((id) => {
        const held = state.get(id);
        return held ? [[id, { source: held.source, released: held.row.released, duration: held.row.length }]] : [];
      })),
  };
}

/** The youngest and oldest known age in the Scene among the genders listed, all of them when none is. */
function agesOf({ fields }: IndexRow, listed: string[]): Pick<Listed, "youngest" | "oldest"> {
  const theirs = (listed.length > 0 ? listed : Object.keys(AGE_FIELDS)).flatMap((g) => AGE_FIELDS[g] ?? []);
  const known = (keys: string[]) => keys.flatMap((k) => (typeof fields[k] === "number" ? [fields[k] as number] : []));
  const [youngest, oldest] = [known(theirs.map((f) => f.youngest)), known(theirs.map((f) => f.oldest))];
  return { ...(youngest.length > 0 ? { youngest: Math.min(...youngest) } : {}), ...(oldest.length > 0 ? { oldest: Math.max(...oldest) } : {}) };
}

/** An item without a date has 0 in Ether's columns, which is no value. */
const valuesOf = (i: Listed, field: string): string[] => (field === "released" || field === "year" ? (i[field] ? [String(i[field])] : []) : itemValues(i, field));

type Order = (a: Listed, b: Listed) => number;
const cmp = (a: number | string, b: number | string): number => (a < b ? -1 : a > b ? 1 : 0);
const byId: Order = (a, b) => cmp(a.id, b.id);
const byTitle: Order = (a, b) => cmp(sortTitle(a.title), sortTitle(b.title)) || byId(a, b);

/** The order a query lists in, as Ether's (`testing/ether-browse.ts`); a text search without a sort, best first. */
function orderOf(q: KindBrowseQuery): Order {
  if (q.query && !q.sort) {
    const [inTitle, words] = [(i: Listed) => (textMatches(q.query!, { title: i.title }) ? 0 : 1), (i: Listed) => searchedWords(i).length];
    return (a, b) => inTitle(a) - inTitle(b) || words(a) - words(b) || byTitle(a, b);
  }
  const field = parseFieldSort(q.sort, q.desc);
  // The youngest or oldest of the genders listed, when each has a field of its own.
  const age = field?.key === "youngest" || field?.key === "oldest" ? field.key : null;
  if (field) {
    const value = (i: Listed) => (age ? i[age] : (i.fields![field.key] as number | undefined));
    const sign = field.desc ? -1 : 1;
    return (a, b) => {
      const [x, y] = [value(a), value(b)];
      if (x === undefined || y === undefined) return x === y ? byTitle(a, b) : x === undefined ? 1 : -1;
      return sign * (x - y || byId(a, b));
    };
  }
  const [name, dir] = (q.sort ?? "title").split(":");
  if (name === "released") {
    // Those with no date last, either way.
    const sign = dir === "asc" ? 1 : -1;
    const at = (i: Listed) => i.released ?? 0;
    return (a, b) => Number(at(a) === 0) - Number(at(b) === 0) || sign * (at(a) - at(b)) || byId(a, b);
  }
  const key = (i: Listed): number | string =>
    name === "added" ? i.row.added : name === "year" ? (i.year ?? 0) : name === "index" ? i.row.length : name === "rating" ? 0 : sortTitle(i.title);
  const desc = dir ? dir === "desc" : name === "added" || name === "year";
  return (a, b) => (desc ? -1 : 1) * cmp(key(a), key(b)) || byId(a, b);
}
