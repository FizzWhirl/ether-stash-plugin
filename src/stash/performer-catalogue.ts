// StashFlow's Performers screen answered from the `performer` kind (`catalogue/performers.ts`,
// 2026-11-25) instead of StashDB's `queryPerformers`: every criterion StashFlow sends that the
// items index becomes a facet, and the sorts Ether has columns for are Ether's.
//
// - Sorts: name (`title`), birth date (`released`), career start (`year`), height (`rating`, in
//   metres) and Scene count (`index`, StashDB's). One sorted by a value some Performers lack asks
//   only for those who have it, so the unknown do not lead.
// - Criteria: gender, country, ethnicity, hair and eye colour, breasts, cup size, height, band,
//   waist and hip size, birth year, age, birth and death date, career start and end, tattoos and
//   piercings (a location's word, or any or none), Scene count; a name or alias is Ether's text
//   search (title and `aliases`). Performers with no Scene in the library are always left out.
// - Anything else (a Studio, a Tag, someone they performed with, a random order, favourites or
//   your rating) returns null, and the screen asks StashDB as before.
//
// Pages: Ether pages by cursor, so page N follows the cursors from the first (at most
// `MAX_BROWSE` a browse; the Performers are a few tens of thousands), with an exact total.

import { countryName } from "../catalogue/countries.ts";
import { BREAST_TYPES, readable } from "../catalogue/item.ts";
import { PERFORMER_KIND } from "../catalogue/performers.ts";
import type { Host, KindBrowseQuery, KindItemInput } from "../host.ts";
import type { StashPerformer } from "../stashdb/client.ts";
import { dateRanges, isSet, rangesOf, UnsupportedFilter, type DateCriterion, type IntCriterion, type StringCriterion } from "./criteria.ts";
import { forEther } from "./browse-match.ts";

const MAX_BROWSE = 1000;
const BIG = 4_000_000_000;

type Facets = Record<string, string[]>;

/** Ether sorts for StashFlow's, with the field a Performer must have for the sort to place them. */
const SORTS: Record<string, { sort: string; needs?: [string, string] }> = {
  name: { sort: "title" },
  birthdate: { sort: "released", needs: ["birthYear", "1..9999"] },
  career_start: { sort: "year", needs: ["careerStart", "1..9999"] },
  height: { sort: "rating", needs: ["heightCm", "1..400"] },
  scenes_count: { sort: "index" },
};

/**
 * The browse for a Performers request, or null when the catalogue cannot answer it (the screen
 * then asks StashDB). `shown`: the genders the owner's lists show, when the request names none.
 * `hideMissing`: on the whole of StashDB, leave out Performers with no held Scene (`inLibrary: "no"`);
 * on a non-whole Scope, leave out only those with no Scenes on StashDB (`sceneCount: 0`).
 */
export function catalogueQuery(filter: { q?: string | null; sort?: string | null; direction?: string | null }, criteria: Record<string, unknown>, shown: string[], hideMissing = true): KindBrowseQuery | null {
  const facets: Facets = {};
  const none: Facets = {};
  // Fields asked empty (true) or set (false) (ether#807, Ether v0.3.22).
  const blank: Record<string, boolean> = {};
  const add = (map: Facets, field: string, values: string[]) => {
    if (values.length) map[field] = [...(map[field] ?? []), ...values];
  };
  const words: string[] = [];
  for (const [key, c] of Object.entries(criteria)) {
    if (!isSet(c)) continue;
    const s = c as StringCriterion;
    const text = (field: string, value: (v: string) => string) => {
      const m = s.modifier ?? "EQUALS";
      if (m === "IS_NULL" || m === "NOT_NULL") return (blank[field] = m === "IS_NULL"), true;
      if (!s.value?.trim() || !["EQUALS", "INCLUDES", "NOT_EQUALS", "EXCLUDES"].includes(m)) return false;
      add(m === "EQUALS" || m === "INCLUDES" ? facets : none, field, [value(s.value.trim())]);
      return true;
    };
    const ints = (field: string, what: string, lo = 0, hi = 9999) => {
      const i = c as IntCriterion;
      if (i.modifier === "NOT_NULL") return add(facets, field, [`${lo}..${hi}`]), true;
      if (i.modifier === "IS_NULL") return (blank[field] = true), true;
      add(facets, field, rangesOf(i, what, lo, hi));
      return true;
    };
    let ok = true;
    switch (key) {
      case "ignore_auto_tag":
        break;
      case "gender": {
        const g = c as { value?: unknown; value_list?: unknown[]; modifier?: string };
        const list = (g.value_list ?? (typeof g.value === "string" ? [g.value] : [])).map((v) => readable(String(v)));
        if (g.modifier === "IS_NULL" || g.modifier === "NOT_NULL") blank.gender = g.modifier === "IS_NULL";
        else if (list.length === 0) ok = false;
        else add(["EXCLUDES", "NOT_EQUALS"].includes(g.modifier ?? "") ? none : facets, "gender", list);
        break;
      }
      case "country":
        ok = text("pCountry", (v) => countryName(/^[a-z]{2}$/i.test(v) ? v.toUpperCase() : v));
        break;
      case "ethnicity":
        ok = text("pEthnicity", (v) => readable(v.toUpperCase().replace(/[\s-]+/g, "_")));
        break;
      case "hair_color":
        ok = text("pHair", (v) => readable(v.toUpperCase().replace(/[\s-]+/g, "_")));
        break;
      case "eye_color":
        ok = text("pEyes", (v) => readable(v.toUpperCase().replace(/[\s-]+/g, "_")));
        break;
      case "fake_tits":
        ok = text("pBreasts", (v) => (/natural|^no$/i.test(v) ? BREAST_TYPES.NATURAL! : BREAST_TYPES.FAKE!));
        break;
      case "measurements": {
        // "34D-26-36", or a cup size alone: the cup is asked; band, waist and hips by their own criteria.
        const m = /^\s*(\d{2})?\s*([A-K]{1,3})\b/i.exec(s.value ?? "");
        ok = !!m && ["EQUALS", "INCLUDES"].includes(s.modifier ?? "EQUALS");
        if (ok) add(facets, "cup", [m![2]!.toUpperCase()]);
        break;
      }
      case "height_cm":
        ok = ints("heightCm", "height", 1, 400);
        break;
      case "birth_year":
        ok = ints("birthYear", "birth year", 1, 9999);
        break;
      case "age": {
        // An age now is a birth year a year either side of now minus it: asked as birth dates.
        const a = c as IntCriterion;
        if (typeof a.value !== "number" || ["IS_NULL", "NOT_NULL"].includes(a.modifier ?? "")) {
          ok = a.modifier === "NOT_NULL" || a.modifier === "IS_NULL";
          if (a.modifier === "NOT_NULL") add(facets, "birthYear", ["1..9999"]);
          else if (a.modifier === "IS_NULL") blank.birthYear = true;
          break;
        }
        const now = new Date();
        const born = (age: number) => [Date.UTC(now.getUTCFullYear() - age - 1, now.getUTCMonth(), now.getUTCDate()) / 1000 + 86_400, Date.UTC(now.getUTCFullYear() - age, now.getUTCMonth(), now.getUTCDate()) / 1000] as const;
        const [lo1, hi1] = born(a.value);
        const v2 = typeof a.value2 === "number" ? a.value2 : a.value;
        const [lo2, hi2] = born(Math.max(a.value, v2));
        const [, hiMin] = born(Math.min(a.value, v2));
        const r = (x: number, y: number) => `${Math.round(x)}..${Math.round(y)}`;
        switch (a.modifier ?? "EQUALS") {
          case "EQUALS": add(facets, "birthdate", [r(lo1, hi1)]); break;
          case "NOT_EQUALS": add(facets, "birthdate", [r(-BIG, lo1 - 1), r(hi1 + 1, BIG)]); break;
          case "LESS_THAN": add(facets, "birthdate", [r(hi1 + 1, BIG)]); break;
          case "GREATER_THAN": add(facets, "birthdate", [r(-BIG, lo1 - 1)]); break;
          case "BETWEEN": add(facets, "birthdate", [r(lo2, hiMin)]); break;
          case "NOT_BETWEEN": add(facets, "birthdate", [r(-BIG, lo2 - 1), r(hiMin + 1, BIG)]); break;
          default: ok = false;
        }
        break;
      }
      case "birthdate":
      case "death_date": {
        const d = c as DateCriterion;
        const field = key === "birthdate" ? "birthdate" : "deathdate";
        if (d.modifier === "NOT_NULL") add(facets, field, [`${-BIG}..${BIG}`]);
        else if (d.modifier === "IS_NULL") blank[field] = true;
        else add(facets, field, dateRanges(d, key.replace("_", " ")));
        break;
      }
      case "career_start":
      case "career_end": {
        const d = c as DateCriterion;
        const field = key === "career_start" ? "careerStart" : "careerEnd";
        if (d.modifier === "NOT_NULL") { add(facets, field, ["1..9999"]); break; }
        if (d.modifier === "IS_NULL") { blank[field] = true; break; }
        const year = Number(String(d.value ?? "").slice(0, 4));
        const year2 = Number(String(d.value2 ?? "").slice(0, 4)) || undefined;
        if (!year || d.modifier === "IS_NULL") { ok = false; break; }
        add(facets, field, rangesOf({ value: year, value2: year2, modifier: d.modifier }, key.replace("_", " "), 1, 9999));
        break;
      }
      case "tattoos":
      case "piercings": {
        const flag = key === "tattoos" ? "tattooed" : "pierced";
        const m = s.modifier ?? "INCLUDES";
        if (m === "IS_NULL") add(facets, flag, ["no"]);
        else if (m === "NOT_NULL") add(facets, flag, ["yes"]);
        else if (s.value?.trim() && ["INCLUDES", "EQUALS"].includes(m)) add(facets, key, [s.value.trim().toLowerCase()]);
        else if (s.value?.trim() && ["EXCLUDES", "NOT_EQUALS"].includes(m)) add(none, key, [s.value.trim().toLowerCase()]);
        else ok = false;
        break;
      }
      case "scene_count":
        ok = ints("sceneCount", "Scene count", 0, 1_000_000);
        break;
      case "name":
      case "aliases": {
        // Ether's text search reads the title and `aliases`: "contains", as Stash's INCLUDES.
        const m = s.modifier ?? "INCLUDES";
        ok = !!s.value?.trim() && ["INCLUDES", "EQUALS"].includes(m);
        if (ok) words.push(s.value!.trim());
        break;
      }
      default:
        ok = false;
    }
    if (!ok) return null;
  }
  if (!facets.gender && blank.gender === undefined && shown.length > 0) facets.gender = shown.map(readable);
  const asked = filter.sort ?? "name";
  const sort = SORTS[asked];
  if (!sort) return null;
  const q = [filter.q?.trim(), ...words].filter(Boolean).join(" ");
  // A sort asked with a search: Ether's search ignores `sort`, so `cataloguePage` sorts its hits.
  const sorted = !q || !!filter.sort;
  if (sort.needs && sorted && !facets[sort.needs[0]] && blank[sort.needs[0]] === undefined) facets[sort.needs[0]] = [sort.needs[1]];
  const desc = filter.direction === "DESC";
  if (hideMissing) {
    // Performers with no Scene in the library are left out (`catalogue/performer-presence.ts`).
    none.inLibrary = [...(none.inLibrary ?? []), "no"];
  } else if (!facets.sceneCount && !none.sceneCount && blank.sceneCount === undefined) {
    // On a non-whole Scope, only Performers with no Scenes on StashDB are left out.
    facets.sceneCount = ["1..1000000"];
  }
  const query: KindBrowseQuery = {
    level: PERFORMER_KIND,
    ...(q ? { query: q } : {}),
    ...(sorted ? { sort: `${sort.sort}:${desc ? "desc" : "asc"}` } : {}),
    ...(Object.keys(facets).length ? { facets } : {}),
    ...(Object.keys(none).length ? { excludeFacets: none } : {}),
    ...(Object.keys(blank).length ? { empty: blank } : {}),
  };
  return query;
}

/**
 * A search's hits in the asked sort (#155): Ether's text search has no cursor and ignores `sort`
 * (`adapterKindBrowse`), so the first `MAX_BROWSE` hits are read and sorted here by the same item
 * column; those without a value go last, either way, then by name.
 */
async function sortedSearch(host: Host, browse: NonNullable<NonNullable<Host["kinds"]>["browse"]>, query: KindBrowseQuery, page: number, perPage: number): Promise<{ count: number; performers: StashPerformer[] }> {
  const [column, dir] = query.sort!.split(":") as [string, string];
  const search: KindBrowseQuery = { ...query };
  delete search.sort;
  const r = await browse.call(host.kinds, PERFORMER_KIND, forEther({ ...search, limit: MAX_BROWSE, total: "exact" }));
  const sign = dir === "desc" ? -1 : 1;
  const valueOf = (i: KindItemInput): string | number | undefined => {
    const v = (i as unknown as Record<string, unknown>)[column];
    return typeof v === "number" || (typeof v === "string" && v !== "") ? v : undefined;
  };
  const byName = (a: KindItemInput, b: KindItemInput) => a.title.localeCompare(b.title, "en", { sensitivity: "base" });
  const items = [...r.items].sort((a, b) => {
    const [x, y] = [valueOf(a), valueOf(b)];
    if (x === undefined || y === undefined) return x === y ? byName(a, b) : x === undefined ? 1 : -1;
    const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en", { sensitivity: "base" });
    return sign * c || byName(a, b);
  });
  const skip = Math.max(0, (page - 1) * perPage);
  return { count: Math.min(r.total ?? items.length, items.length), performers: items.slice(skip, skip + perPage).flatMap((i) => itemPerformer(i) ?? []) };
}

/** One page of the catalogue's Performers, following Ether's cursors to it, with the exact total. */
export async function cataloguePage(host: Host, query: KindBrowseQuery, page: number, perPage: number): Promise<{ count: number; performers: StashPerformer[] }> {
  const browse = host.kinds?.browse;
  if (!browse) throw new UnsupportedFilter("Performers from this server's catalogue here");
  if (query.query && query.sort) return sortedSearch(host, browse, query, page, perPage);
  const skip = Math.max(0, (page - 1) * perPage);
  let cursor: string | undefined;
  let seen = 0;
  let count = 0;
  const out: KindItemInput[] = [];
  for (;;) {
    const want = Math.min(MAX_BROWSE, skip + perPage - seen);
    const r = await browse.call(host.kinds, PERFORMER_KIND, forEther({ ...query, limit: want, ...(cursor ? { cursor } : {}), total: seen === 0 ? "exact" : "none" }));
    if (seen === 0) count = r.total ?? r.items.length;
    for (const item of r.items) {
      if (seen >= skip && out.length < perPage) out.push(item);
      seen++;
    }
    cursor = (r as { nextCursor?: string }).nextCursor;
    if (out.length >= perPage || !cursor || r.items.length === 0) break;
  }
  return { count, performers: out.flatMap((i) => itemPerformer(i) ?? []) };
}

/** The Performer an item keeps in its hints (`compactPerformer`). */
export function itemPerformer(item: KindItemInput): StashPerformer | null {
  const p = (item.hints as { performer?: StashPerformer } | undefined)?.performer;
  return p && typeof p.id === "string" ? p : null;
}
