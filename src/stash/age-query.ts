// An Age in the Scene asked of a Scene's Performers, as the browse Ether answers quickly.
//
// Every Scene carries each gender's youngest and oldest Age in the Scene as numbers (`AGE_FIELDS`,
// item shape 12). "Every Performer of these genders with a known age is between lo and hi" is then:
// the Scene has a number of one of the genders, no gender's youngest is under lo, and none's
// oldest is over hi. A range never matches an item without the field (`EXISTS` on
// `plugin_item_fields`, Ether 50d70b575), so a gender the Scene does not have rules nothing out.
//
// **Asked as "has a value" with exclusions, never as a range in `facets` and never with an exact
// total.** Measured on the live test Ether (PostgreSQL, 992,804 Scenes, newest first, 40 rows, no
// total, 2026-11-30, on `performerCount`, `tagCount`, `duration`, `ages` and `genders` as
// stand-ins; docs/rules-ages/grilling-notes.md has the table these add to):
//   - `empty: {f: false}`, a range of `f` and a range of a second number field excluded: 90 ms;
//   - with a text field's values excluded too (the unknown-age list, the ages left out): 74 ms;
//   - an any-of group of "has a value" (`0..`) over two number fields, their ranges excluded:
//     37 ms when the answer is common, 1.8 s when it is rare; over three fields, six ranges and
//     a text value excluded: 71 ms;
//   - a small Tag in `facets` (395 Scenes) with the one-gender shape and `total: "exact"`: 0.9 s.
// A range many Scenes hold in `facets` took 21 s to over 30 s, `facets` with `excludeFacets` 19 s,
// and an exact total with exclusions over 30 s.
//
// **A search can ask several of these at once, and the opposite** (`noAgeWithin`: "no men over
// 50"), which is exclusions alone. Measured the same way, same day, on `performerCount` and `tagCount`:
//   - "has a value" of two number fields, three ranges excluded (two genders asked): 40 ms when
//     the answer is common, 4.2 s when it is rare;
//   - ranges excluded and nothing else, one of them closed (`2..3`) and two on one field: 39 ms;
//   - "has a value" with its own ranges, a closed one, and another field's range excluded: 31 ms.
//
// **And a gender left out altogether** (`noneCredited`: "no men"), which is one more exclusion, of
// the text field `genders`. Measured on live the same way (2026-11-30, 40 rows, no total):
//   - `genders` "Male" left out and nothing else: 74 ms; "Male" and "Trans man": 38 ms; "Trans
//     woman": 28 ms; **"Female": no answer in 30 s** (few Scenes are without a woman, and nothing
//     else narrows the list: Ether reads on until it has found 40);
//   - with "has a value" and two ranges beside it (a gender's age, on stand-ins): 0.15 s;
//   - with leftover text: "massage" 1.1 s, "anal" 4.5 s;
//   - beside a Tag in `facets`: Orgy (4,818 Scenes) 0.15 s without "Male", 2.1 s without "Trans
//     woman"; Threesome (36,977) 13.7 s without "Male".
// So it travels as an age does (`AgesAsked.atAll`) and is routed as one: never with an exact total,
// and beside a Tag, Performer or Studio by the tally of what is beside it.
//
// **Beside something else** (2026-11-30, same library and stand-ins, 40 rows, no total; "the age"
// is "has a value" with two ranges excluded, "the opposite" two ranges excluded and nothing else):
//   - leftover text (`query`): "massage" (15,520 Scenes by the text alone) with the age 1.2 s, with
//     the opposite 0.7 s, 1,000 rows 0.9 s, and 1.1 s with an exact total; "anal" (134,896) 1.4 s
//     either way, 6.7 s when the age is rare; a text nothing has, 3 ms. So `textPage` asks Ether;
//   - a Tag of 12 to 110 Scenes: 16–70 ms; of 4,586: 1.6 s the age, 0.09 s the opposite; of 11,265:
//     3.6 s and 0.18 s; two such Tags, any of them: 4.7 s; a Performer or a Studio: 0.05–0.35 s;
//   - a Tag of 60,905 Scenes: 17 s both ways; of about 182,000: no answer in 30 s, both ways.
// So a list with an age and a Tag, Performer or Studio beside it is routed by the tally of what is
// beside the age (`paging.ts`): up to `WALK_FROM` Scenes Ether lists it, with no total; above, the
// library is walked and the age applied here (`matcher` reads the numbers). The Scene counts hold
// only the Featured Performers' text ages, so they route and count by the age only when it is
// theirs (`countsKnowAge`); another gender's and an opposite question narrow no estimate.
//
// **Beside a number range** (2026-11-30, same library and stand-ins, 40 rows, no total; the common
// age as above, the rare one "has a value" with all but the 11-and-up left out):
//   - a year of release dates in `facets` (`released`, a column of the item): 0.10 s with the age,
//     3.7 s with the rare age, 0.03 s with the opposite; asked as exclusions of the dates outside
//     it instead: 0.03 s and 0.12 s. Fast enough as it is, so it stays in `facets`;
//   - a length many Scenes have in `facets` (`duration`, a field: 600 to 1200 s): no answer in
//     30 s with the age, the rare age or the opposite; a length few have (7200 to 9000 s): 3.2 s;
//   - the same lengths asked as the age is, "has a value" and what lies outside left out: 0.19 s
//     with the age, 0.03 s with the opposite, 2.5 s for the length few have, and 25 s with the
//     rare age (two "has a value" and a rare answer: the slowest shape this module sends).
// So a field's number range beside an age is never in `facets` when Ether is asked
// (`rangesAsExclusions`, applied by `forEther` in `browse-match.ts`).

import { AGE_FIELDS, GENDERS, MAX_AGE, MIN_AGE, UNKNOWN_AGE_GENDERS_FIELD } from "../catalogue/item.ts";
import type { BrowseFacetAlt, KindBrowseQuery } from "../host.ts";
import { readRange, writeRange } from "./number-range.ts";

/**
 * An Age in the Scene asked of the Performers of some genders: what a list asks, before it is
 * written as a browse. A query carries these as they were asked (`KindBrowseQuery.ages`), and
 * everything that needs them reads them from there: `writeAges` for Ether, the walk and the
 * saved-filter check, `agesCounted` for the Scene counts. Nothing reads an age back out of the
 * ranges written for Ether, so a question cannot be asked here that the counts do not know of.
 */
export interface AgesAsked {
  /** StashDB's genders (`AGE_FIELDS`' keys) whose Performers are asked. */
  genders: string[];
  /** Every one with a known age is at least `lo` and at most `hi`, and the Scene has one of them with a known age. */
  lo: number;
  hi: number;
  /**
   * The opposite question ("no men over 50"): none is known to be `lo` to `hi`, and a Scene
   * without the genders passes. `holes` and `strict` do not apply.
   */
  not?: boolean;
  /**
   * With `not`, a gender left out altogether ("no men"): the Scene credits no Performer of these
   * genders, whatever the age and whether or not it is known. `lo` and `hi` are not read.
   */
  atAll?: boolean;
  /**
   * Ages between `lo` and `hi` that none may have ("not between", "not equals"). Two numbers a
   * gender cannot say who is between them, so these are asked of the text `ages`: the ages of the
   * Featured Performers, whatever `genders` says.
   */
  holes?: number[];
  /** A Scene with a Performer of these genders whose age is not known is left out. */
  strict?: boolean;
}

/** What an age adds to a browse; each part is merged into the query's own. */
interface AgeParts {
  empty: Record<string, boolean>;
  anyOf: BrowseFacetAlt[][];
  excludeFacets: Record<string, string[]>;
}

/** "Has a value" as an any-of alternative, which takes values only; a stored 0 is one (`number-range.ts`). */
const HAS_VALUE = "0..";

const fieldsOf = (genders: string[]) => genders.flatMap((g) => (AGE_FIELDS[g] ? [AGE_FIELDS[g]] : []));

/**
 * The browse parts for "every Performer of these genders with a known age is in range".
 *
 * One gender: its numbers are there (`empty`). Several: any one's are, as an any-of group of "has
 * a value". With all six genders (the Performers screens listing everyone) that group has six
 * terms and twelve ranges are left out; timed on live (2026-11-30, 40 rows, no total, on
 * `performerCount`, `tagCount`, `duration`, `production` and the first two again as stand-ins,
 * two ranges of each left out): 51 ms for a common answer, and for a rare one 0.9 s the first
 * time and 0.12 to 0.13 s after. The single "has a value" of the text `ages` beside the same
 * exclusions took 18 ms, and 1.3 s the first time and 0.08 s after: no faster, so the group
 * stays, and a Scene is listed by its genders' numbers alone.
 */
function everyAgeWithin(asked: AgesAsked): AgeParts {
  const fields = fieldsOf(asked.genders);
  const parts: AgeParts = { empty: {}, anyOf: [], excludeFacets: {} };
  if (fields.length === 1) parts.empty[fields[0]!.youngest] = false;
  else parts.anyOf.push(fields.map((f) => ({ field: f.youngest, values: [HAS_VALUE] })));
  for (const f of fields) {
    parts.excludeFacets[f.youngest] = [writeRange(-Infinity, asked.lo - 1)];
    // Above the top too when it is the oldest age a filter can name (`MAX_AGE`): an older one is
    // recorded as it is (a birth date of 1850), and "over 40" lists no one recorded as 174.
    parts.excludeFacets[f.oldest] = [writeRange(asked.hi + 1, Infinity)];
  }
  if (asked.holes?.length) parts.excludeFacets.ages = asked.holes.map(String);
  if (asked.strict) parts.excludeFacets[UNKNOWN_AGE_GENDERS_FIELD] = asked.genders.flatMap((g) => (GENDERS[g] ? [GENDERS[g]] : []));
  return parts;
}

/**
 * The browse parts for the opposite question: no Performer of these genders is known to be `lo` to
 * `hi`. A Scene without the genders passes, so nothing is asked to be there: exclusions alone.
 * Up to the oldest age a search can name, a gender's oldest alone says it (one of them is `lo` or
 * over). Between two ages, the Scene is left out when the gender's youngest or its oldest is one
 * of them: two numbers cannot say who is between them, so three of a gender aged below, inside and
 * above the range pass. No age (lo > hi) leaves nothing out.
 */
function noAgeWithin(asked: AgesAsked): AgeParts {
  const parts: AgeParts = { empty: {}, anyOf: [], excludeFacets: {} };
  if (asked.lo > asked.hi) return parts;
  const toTheTop = asked.hi >= MAX_AGE;
  for (const f of fieldsOf(asked.genders)) {
    parts.excludeFacets[f.oldest] = [writeRange(asked.lo, toTheTop ? Infinity : asked.hi)];
    if (!toTheTop) parts.excludeFacets[f.youngest] = [writeRange(asked.lo, asked.hi)];
  }
  return parts;
}

/**
 * The browse parts for a gender left out altogether: the Scene's `genders` (every credited
 * Performer's gender, as `GENDERS` spells it) holds none of them. One exclusion of a text field.
 */
function noneCredited(asked: AgesAsked): AgeParts {
  return { empty: {}, anyOf: [], excludeFacets: { genders: asked.genders.flatMap((g) => (GENDERS[g] ? [GENDERS[g]] : [])) } };
}

/** Whether a query asks an Age in the Scene of a gender's numbers, or leaves a gender out altogether (`AgesAsked.atAll`). */
export const asksAge = (q: KindBrowseQuery): boolean => (q.ages?.length ?? 0) > 0;

/** How many facet values a query's ages add to a browse, toward Ether's bound on them. */
export function ageValueCount(asks: AgesAsked[]): number {
  const written = writeAges({ ages: asks });
  return Object.values(written.excludeFacets ?? {}).flat().length + (written.anyOf ?? []).flat().flatMap((alt) => alt.values).length;
}

/**
 * A query with its ages written as Ether is asked them (the header's fast form): each as "has a
 * value", an any-of group and exclusions, merged into the query's own. For Ether (`forEther`), and
 * for the add-on's own model of Ether's browse (`browse-match.ts`). The query itself when it asks no age.
 */
export function writeAges(q: KindBrowseQuery): KindBrowseQuery {
  const { ages = [], ...rest } = q;
  if (ages.length === 0) return q;
  const empty = { ...rest.empty };
  const anyOf = [...(rest.anyOf ?? [])];
  const excludeFacets = Object.fromEntries(Object.entries(rest.excludeFacets ?? {}).map(([f, v]) => [f, [...v]]));
  for (const asked of ages) {
    const parts = asked.not && asked.atAll ? noneCredited(asked) : asked.not ? noAgeWithin(asked) : everyAgeWithin(asked);
    Object.assign(empty, parts.empty);
    anyOf.push(...parts.anyOf);
    for (const [field, values] of Object.entries(parts.excludeFacets)) {
      const have = (excludeFacets[field] ??= []);
      for (const v of values) if (!have.includes(v)) have.push(v);
    }
  }
  return { ...rest, ...(Object.keys(excludeFacets).length > 0 ? { excludeFacets } : {}), ...(Object.keys(empty).length > 0 ? { empty } : {}), ...(anyOf.length > 0 ? { anyOf } : {}) };
}

/**
 * Whether the Scene counts can say how many Scenes the Ages in the Scene a query asks leave
 * (`counts.ts` counts the Featured Performers' text `ages` and their spans): only when each is asked of the Featured
 * Performers and nothing else, which is the genders the Performers screens list (`featured`), all
 * of them, and not the opposite question. Another gender's age, one listed gender of several and
 * a gender left out altogether (`atAll`, which is an opposite question) are not in the counts. A
 * query that asks no age: true.
 */
export function countsKnowAge(q: KindBrowseQuery, featured: string[] | undefined): boolean {
  const listed = new Set(featured ?? []);
  return (q.ages ?? []).every((asked) => !asked.not && listed.size > 0 && asked.genders.length === listed.size && asked.genders.every((g) => listed.has(g)));
}

/**
 * A query that asks an Age in the Scene, as the Scene counts know it, for `estimates.ts` to estimate
 * and count. When the counts know its ages (`countsKnowAge`): as the text `ages` that pass (`facets`) and those that do not
 * (`excludeFacets`), and `agesAll` for a strict one, which is how the counts hold the Featured
 * Performers' ages. Otherwise only what is beside the ages: they narrow nothing in the estimate.
 * The query itself when it asks no age.
 */
export function agesCounted(q: KindBrowseQuery, featured?: string[]): KindBrowseQuery {
  const { ages = [], ...beside } = q;
  if (ages.length === 0) return q;
  if (!countsKnowAge(q, featured)) return beside;
  const lo = Math.max(MIN_AGE, ...ages.map((a) => a.lo));
  const hi = Math.min(MAX_AGE, ...ages.map((a) => a.hi));
  const holes = new Set(ages.flatMap((a) => a.holes ?? []));
  const inside: string[] = [];
  const outside: string[] = [];
  for (let a = 0; a <= MAX_AGE; a++) (a >= lo && a <= hi && !holes.has(a) ? inside : outside).push(String(a));
  const facets: Record<string, string[]> = { ...beside.facets, ages: beside.facets?.ages ? beside.facets.ages.filter((a) => inside.includes(a)) : inside };
  if (ages.some((a) => a.strict)) facets.agesAll = ["yes"];
  return { ...beside, facets, excludeFacets: { ...beside.excludeFacets, ages: outside } };
}

/** Number ranges Ether reads from a column of the item, not from its fields (`pluginitems/browse.go`): fast in `facets` beside exclusions. */
const ITEM_COLUMNS = new Set(["released", "year", "rating"]);
/** A bound this far out is no bound (`criteria.ts` writes "over N" as N+1 to 10^15). */
const UNBOUNDED = 1e15;

/**
 * A query that asks an age, as Ether is asked it: every number range of a field in `facets` (the
 * app's length filter, its production date) as the age itself is asked, "has a value" and what
 * lies outside the ranges left out. A range of a field in `facets` beside an age's exclusions got
 * no answer in 30 s on live (header); so asked, 0.2 s. The release date is a column of the item,
 * answered in 0.03 to 3.7 s as it is, and stays. The query itself when it asks no age or has no
 * such range. For Ether only: the Scene counts estimate, and a walk matches, the query as it was.
 */
export function rangesAsExclusions(q: KindBrowseQuery): KindBrowseQuery {
  if (!asksAge(q)) return q;
  const facets: Record<string, string[]> = {};
  const empty = { ...q.empty };
  const excludeFacets = { ...q.excludeFacets };
  for (const [field, values] of Object.entries(q.facets ?? {})) {
    const spans = values.map(readRange);
    if (ITEM_COLUMNS.has(field) || values.length === 0 || spans.some((r) => r === null)) {
      facets[field] = values;
      continue;
    }
    const bound = (end: number, open: number) => (Math.abs(end) >= UNBOUNDED ? open : end);
    const asked = spans.map((r) => [bound(r!.lo, -Infinity), bound(r!.hi, Infinity)] as const).sort((a, b) => a[0] - b[0]);
    // What lies outside: below the first range, between two, above the last.
    const outside: string[] = [];
    let next = -Infinity;
    for (const [lo, hi] of asked) {
      if (lo > next) outside.push(`${next === -Infinity ? "" : next}..${lo - 1}`);
      next = Math.max(next, hi + 1);
    }
    if (next !== Infinity) outside.push(`${next}..`);
    empty[field] = false;
    if (outside.length > 0) excludeFacets[field] = [...(excludeFacets[field] ?? []), ...outside];
  }
  if (Object.keys(facets).length === Object.keys(q.facets ?? {}).length) return q;
  const { facets: _f, ...rest } = q;
  return { ...rest, ...(Object.keys(facets).length > 0 ? { facets } : {}), empty, excludeFacets };
}
