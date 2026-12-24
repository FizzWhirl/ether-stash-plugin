// Ether's browse, modelled on one item (#159): the one place that says whether an item is in a
// browse's list, as Ether's `pluginitems/browse.go` decides it. Ether stays the authority (ADR
// 0003); this is for the lists the add-on walks itself (`paging.ts`), the saved-filter check of
// newly written Scenes (`scene-finder.ts`) and the memory host's fake browse.
//
// A query reaches Ether in its own shape (`forEther`); the add-on's own lists match the query in
// that shape too (`etherShape`), but without `rangesAsExclusions`, which is for Ether's speed only
// and writes open ranges a match does not read.
//
// The rules: `facets` needs any listed value per field, `allFacets` every one, `excludeFacets`
// none; each `anyGroups` entry one more any-of (one field's, or `{any: [...]}` across fields);
// `empty` a field with no value (true) or some (false); all AND together. A value `lo..hi` is a
// range on a number (`number-range.ts`). Blank values are trimmed away and a list left empty is
// ignored, as is a group with no values.

import type { BrowseFacetAlt, EtherBrowseQuery, KindBrowseQuery, KindItemInput } from "../host.ts";
import { rangesAsExclusions, writeAges } from "./age-query.ts";
import { holds } from "./number-range.ts";
import { fold } from "./understand.ts";

/** What a test reads of an item: its title, columns and fields. */
export type BrowseItem = Pick<KindItemInput, "title" | "released" | "year" | "fields">;

/** An item's values for a field, as Ether indexes them: a people field by name, `released` and `year` from the item. */
export function itemValues(item: BrowseItem, field: string): string[] {
  if (field === "released") return item.released !== undefined ? [String(item.released)] : [];
  if (field === "year") return item.year !== undefined ? [String(item.year)] : [];
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined || v === null ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? String((x as { name?: unknown }).name ?? "") : String(x)));
}

/** The add-on's query in Ether's shape: ages written as fields (`writeAges`), its any-of groups as Ether's `anyGroups` list. */
export function etherShape(asked: KindBrowseQuery): EtherBrowseQuery {
  const q = writeAges(asked);
  const { anyGroups = {}, anyOf = [], ...rest } = q;
  const groups: NonNullable<EtherBrowseQuery["anyGroups"]> = Object.entries(anyGroups).flatMap(([field, gs]) => gs.filter((g) => g.length > 0).map((values) => ({ field, values })));
  for (const g of anyOf) {
    const any = g.filter((alt) => alt.values.length > 0);
    if (any.length > 0) groups.push({ any });
  }
  return groups.length > 0 ? { ...rest, anyGroups: groups } : rest;
}

/**
 * The query as Ether takes it: `etherShape`, and beside an age no field's number range stays in
 * `facets` (`rangesAsExclusions`): every browse of the add-on's goes through here, whatever put the
 * age or the range there.
 */
export function forEther(asked: KindBrowseQuery): EtherBrowseQuery {
  return etherShape(rangesAsExclusions(asked));
}

/** The people fields: Ether finds a person by name whatever its case and spacing (`PluginPersonID`, `internal/core/ratingkey.go`, v0.4.2-beta.10). */
const PEOPLE = new Set(["performers", "featured"]);
const person = (name: string) => name.toLowerCase().split(/\s+/).filter(Boolean).join(" ");
const asCompared = (field: string, values: string[]) => (PEOPLE.has(field) ? values.map(person) : values);

const kept = (values: string[]) => values.map((v) => v.trim()).filter((v) => v !== "");

/**
 * A query in Ether's shape as a test on one item: its facets, groups and `empty`, not its text
 * (`query`, `excludeQuery`). `values` reads an item's values for a field (`itemValues` unless a
 * test's fake indexes differently).
 */
export function facetTest<I extends BrowseItem>(q: EtherBrowseQuery, values: (item: I, field: string) => string[] = itemValues): (item: I) => boolean {
  const entries = (m?: Record<string, string[]>) => Object.entries(m ?? {}).map(([f, v]) => [f, asCompared(f, kept(v))] as [string, string[]]).filter(([, v]) => v.length > 0);
  const any = entries(q.facets);
  const all = entries(q.allFacets);
  const none = entries(q.excludeFacets);
  const groups = (q.anyGroups ?? [])
    .map((g) => ("any" in g ? g.any : [g as BrowseFacetAlt]).map((alt) => [alt.field, asCompared(alt.field, kept(alt.values))] as [string, string[]]).filter(([, v]) => v.length > 0))
    .filter((g) => g.length > 0);
  const blank = Object.entries(q.empty ?? {});
  const test = (item: I, f: string): ((want: string) => boolean) => {
    const have = asCompared(f, values(item, f));
    return (want) => holds(have, want);
  };
  return (item) =>
    any.every(([f, want]) => want.some(test(item, f))) &&
    all.every(([f, want]) => want.every(test(item, f))) &&
    none.every(([f, want]) => !want.some(test(item, f))) &&
    groups.every((g) => g.some(([f, want]) => want.some(test(item, f)))) &&
    blank.every(([f, isEmpty]) => (values(item, f).filter((v) => v !== "").length === 0) === isEmpty);
}

/** The add-on's query's facets as a test on one item, as the add-on asked it (`etherShape`). */
export function matcher(asked: KindBrowseQuery): (item: BrowseItem) => boolean {
  return facetTest(etherShape(asked));
}

/** How many facet values Ether counts in a query, as it is sent. */
export function valuesSent(query: KindBrowseQuery): number {
  const q = forEther(query);
  const maps = [q.facets, q.allFacets, q.excludeFacets].flatMap((m) => Object.values(m ?? {}));
  const groups = (q.anyGroups ?? []).flatMap((g) => ("any" in g ? g.any : [g]).map((alt) => alt.values));
  return [...maps, ...groups].reduce((n, v) => n + v.length, 0);
}

/**
 * Ether's text search, nearly: every word starts a word of the title, a Tag, a Performer's name or
 * the Studio (the kind's title, `searchFields` and people). Ether's own ranking and stemming are
 * not modelled.
 */
export function textMatches(text: string, item: BrowseItem): boolean {
  const words = fold(text).split(" ").filter(Boolean);
  if (words.length === 0) return true;
  const hay = fold([item.title, ...itemValues(item, "tags"), ...itemValues(item, "performers"), ...itemValues(item, "studio"), ...itemValues(item, "network")].join(" ")).split(" ");
  return words.every((w) => hay.some((h) => h.startsWith(w)));
}

/** Whether a browse lists the item: its facets (`matcher`) and its text, `query` and `excludeQuery`. */
export function queryMatches(asked: KindBrowseQuery, item: BrowseItem): boolean {
  if (!matcher(asked)(item)) return false;
  if (asked.query && !textMatches(asked.query, item)) return false;
  if (asked.excludeQuery && textMatches(asked.excludeQuery, item)) return false;
  return true;
}
