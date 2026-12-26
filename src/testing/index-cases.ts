// Made-up Scenes and queries for the Scene index's test, from a seed: few names and values, so that
// they meet often, and among them what a rule can trip over (no date, a date before 1970, equal
// titles and days, a name in another case, letters with marks, a Performer without a gender).

import { GENDER_VALUES, type CatalogueFilters } from "../catalogue/filters.ts";
import type { KindBrowseQuery, KindItemInput } from "../host.ts";
import type { StashScene } from "../stashdb/client.ts";
import { seeded } from "../stash/random-scenes.ts";
import { MANIFEST } from "./manifest.ts";

const TAGS = ["Blonde", "Red Hair", "Big Red", "Massage", "Outdoor", "Massage Room", "POV", "Café", "18+ Only", "Solo", "日本", "Hard-Core"];
const STUDIOS: [string, string | null][] = [["Red Door", null], ["Blue Lamp", "Red Door"], ["Massage Now", "Lamp Group"], ["Café Noir", "Lamp Group"], ["Solo", null], ["Lamp Group", null]];
const FIRST = ["Anna", "Bella", "Red", "Zoë", "Ivan", "Max", "Mia", "anna"];
const LAST = ["Stone", "Lee", "Massager", "O'Hara", "Müller", ""];
const WORDS = ["The", "A", "Red", "Door", "massage", "Massages", "in", "Café", "night", "2", "10", "Part", "solo", "日本の夜", "İstanbul", "of", "blonde", "Straße", "An"];
const HAIR = ["RED", "BLONDE", "BLACK"];
const COUNTRIES = ["US", "JP", "Neverland"];

export interface Chance {
  under(n: number): number;
  one<T>(list: readonly T[]): T;
  some<T>(list: readonly T[], most: number): T[];
  odds(p: number): boolean;
}
export function chance(seed: number): Chance {
  const next = seeded(seed);
  const under = (n: number) => Math.floor(next() * n);
  const one = <T>(list: readonly T[]) => list[under(list.length)]!;
  return { under, one, odds: (p) => next() < p, some: (list, most) => [...new Set(Array.from({ length: under(most + 1) }, () => one(list)))] };
}

const hex = (c: Chance, n: number) => Array.from({ length: n }, () => c.under(16).toString(16)).join("");
const uuid = (c: Chance) => `${hex(c, 8)}-${hex(c, 4)}-4${hex(c, 3)}-8${hex(c, 3)}-${hex(c, 12)}`;

interface Person { id: string; name: string; gender: string | null; birth: string | null; hair: string | null; country: string | null; breasts: string | null; career: number | null }
const people = (c: Chance): Person[] =>
  Array.from({ length: 24 }, () => ({
    id: uuid(c),
    name: `${c.one(FIRST)} ${c.one(LAST)}`.trim(),
    gender: c.odds(0.1) ? null : c.odds(0.8) ? c.one(["FEMALE", "MALE"]) : c.one(GENDER_VALUES),
    birth: c.odds(0.2) ? null : c.odds(0.04) ? "1850" : c.odds(0.05) ? "2021-05-05" : `${1960 + c.under(45)}${c.odds(0.7) ? "-0" + (1 + c.under(9)) : ""}`,
    hair: c.odds(0.3) ? null : c.one(HAIR),
    country: c.odds(0.5) ? null : c.one(COUNTRIES),
    breasts: c.odds(0.5) ? null : c.one(["NATURAL", "FAKE", "NA"]),
    career: c.odds(0.5) ? null : 2000 + c.under(24),
  }));

/** An id as a source, a file or a test spells it. */
function sceneIdFrom(c: Chance): string {
  if (c.odds(0.3)) return `tpdb-${uuid(c)}`;
  if (c.odds(0.08)) return `local-${hex(c, 32)}`;
  // Time-ordered ids share their beginning; a test's own are not UUIDs.
  if (c.odds(0.3)) return `0193${hex(c, 4)}-${hex(c, 4)}-7${hex(c, 3)}-8${hex(c, 3)}-${hex(c, 12)}`;
  if (c.odds(0.1)) return c.one(["scene-", "a", "abcdef01", "zz", "0193"]) + c.under(1e6);
  return uuid(c);
}

const dateFrom = (c: Chance): string | null =>
  c.odds(0.06) ? null : c.odds(0.03) ? "1965-03-04" : c.odds(0.02) ? "1970-01-01" : c.odds(0.1) ? `${2000 + c.under(5)}` : `20${10 + c.under(4)}-0${1 + c.under(3)}-1${c.under(6)}`;

export function sceneMaker(seed: number): (id?: string) => StashScene {
  const c = chance(seed);
  const cast = people(c);
  return (id = sceneIdFrom(c)) => {
    const studio = c.odds(0.05) ? null : c.one(STUDIOS);
    return {
      id,
      title: c.odds(0.05) ? null : Array.from({ length: 1 + c.under(4) }, () => c.one(WORDS)).join(c.odds(0.1) ? " - " : " "),
      details: null,
      release_date: dateFrom(c),
      production_date: c.odds(0.9) ? null : dateFrom(c),
      duration: c.odds(0.1) ? null : c.odds(0.05) ? 60 * c.under(3000) : 60 * c.under(70) + c.under(3) * 20,
      code: c.odds(0.9) ? null : "ABC-123",
      director: null,
      deleted: false,
      created: new Date(Date.UTC(2020, 0, 1 + c.under(40), c.under(2))).toISOString(),
      updated: "2026-01-01T00:00:00Z",
      urls: [],
      studio: studio && { id: `s-${studio[0]}`, name: studio[0], aliases: [], parent: studio[1] === null ? null : { id: `s-${studio[1]}`, name: studio[1], aliases: [] } },
      performers: c.some(cast, 4).map((p) => ({
        as: null,
        performer: { id: p.id, name: p.name, aliases: [], disambiguation: null, gender: p.gender, birth_date: p.birth, hair_color: p.hair, country: p.country, breast_type: p.breasts, career_start_year: p.career, eye_color: null, ethnicity: null, images: [] },
      })),
      tags: c.some(TAGS, 5).map((name) => ({ id: `t-${name}`, name })),
      images: [],
      ...(c.odds(0.03) ? { sceneType: c.one(["JAV", "Movie"] as const) } : {}),
    } as unknown as StashScene;
  };
}

/** The marks a Scene held may have on its item. */
export const marksFrom = (c: Chance): Record<string, unknown> => ({ availability: c.one(["yes", "no"]), ...(c.odds(0.3) ? { localFile: "yes" } : {}), ...(c.odds(0.1) ? { guessed: c.some(["Title", "Date"], 2) } : {}) });

const FIELDS = MANIFEST.ether.contributes.mediaKinds.find((k) => k.key === "scene")!.fields as { key: string; type: string }[];
const TYPE = new Map(FIELDS.map((f) => [f.key, f.type]));
const ASKED = [...TYPE.keys(), "released", "year", "tags", "tags", "studio", "performers", "duration", "ages", "genders"];
/** The sorts the kind declares, and the length's column, which a browse takes undeclared. */
export const SORTS: string[] = [...(MANIFEST.ether.contributes.mediaKinds.find((k) => k.key === "scene")!.browse.sorts as string[]), "index"];

/** A query of the kinds a list can ask, its values taken from the items. */
export function queryFrom(c: Chance, items: KindItemInput[]): KindBrowseQuery {
  const of = (field: string): string => {
    const item = c.one(items);
    const have = field === "released" ? item.released : field === "year" ? item.year : item.fields?.[field];
    const value = Array.isArray(have) ? (have.length > 0 ? c.one(have) : undefined) : have;
    const text = value === undefined ? (c.odds(0.5) ? "0" : "Nobody") : typeof value === "object" ? (value as { name: string }).name : String(value);
    const number = field === "released" || field === "year" || ["int", "date"].includes(TYPE.get(field)!);
    if (!number && c.odds(0.03)) return "1..3";
    if (!number) return field === "performers" && c.odds(0.2) ? ` ${text.toUpperCase().replace(" ", "  ")}` : text;
    const n = Number(text) || 0;
    const m = n + c.under(field === "released" || field === "production" ? 9e7 : field === "duration" ? 1500 : 6);
    return c.one([text, `${n}..${m}`, `${n}..`, `..${n}`, "0..", `>${n}`, `<=${n}`, ` ${m} .. ${n}`, `<${m}`, "2012", "..", "nonsense"]);
  };
  const map = (most: number) => Object.fromEntries(c.some(ASKED, most).map((f) => [f, Array.from({ length: 1 + c.under(2) }, () => of(f))]));
  const q: KindBrowseQuery = {};
  if (c.odds(0.4)) q.facets = map(2);
  if (c.odds(0.2)) q.allFacets = map(1);
  if (c.odds(0.3)) q.excludeFacets = map(2);
  if (c.odds(0.15)) q.anyGroups = Object.fromEntries(Object.entries(map(1)).map(([f, v]) => [f, [v, [of(f)]]]));
  if (c.odds(0.2)) q.anyOf = [Object.entries(map(3)).map(([field, values]) => ({ field, values }))];
  if (c.odds(0.2)) q.empty = Object.fromEntries(c.some(ASKED, 2).map((f) => [f, c.odds(0.5)]));
  if (c.odds(0.2)) {
    const lo = 18 + c.under(20);
    q.ages = [{ genders: c.one([["FEMALE"], ["FEMALE", "MALE"], [...GENDER_VALUES]]), lo, hi: lo + c.under(100), not: c.odds(0.3), atAll: c.odds(0.2), strict: c.odds(0.2), ...(c.odds(0.2) ? { holes: [lo + 1] } : {}) }];
  }
  if (c.odds(0.25)) q.query = Array.from({ length: 1 + c.under(2) }, () => c.one([...WORDS, "mass", "blo", "ann", "mull", "ston", "ha", "stras", "日本", "!"])).join(" ");
  if (c.odds(0.1)) q.excludeQuery = c.one([...WORDS, "mass", "anna lee", "?"]);
  if (c.odds(0.85)) q.sort = c.one(SORTS) + c.one(["", ":asc", ":desc"]);
  if (c.odds(0.1)) q.desc = true;
  return q;
}

/** An Owner's What to import, any of its choices. */
export const importFrom = (c: Chance): CatalogueFilters => {
  const keep = c.some(GENDER_VALUES, 2);
  return {
    keep: c.odds(0.5) ? keep : [],
    drop: c.odds(0.3) ? GENDER_VALUES.filter((g) => !keep.includes(g) && c.odds(0.4)) : [],
    list: [],
    ...(c.odds(0.4) ? { minAge: 18 + c.under(10) } : {}),
    ...(c.odds(0.4) ? { maxAge: 25 + c.under(30) } : {}),
    ...(c.odds(0.3) ? { noTags: c.some(TAGS, 2) } : {}),
    ...(c.odds(0.3) ? { noStudios: c.some(STUDIOS.map(([name]) => name), 2) } : {}),
    ...(c.odds(0.3) ? { minMinutes: 1 + c.under(40) } : {}),
  };
};
