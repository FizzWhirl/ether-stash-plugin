// Stash filter criteria, as StashFlow sends them (`lib/core/data/graphql/criterion_mapping.dart`),
// turned into what the add-on can ask: Ether facets, the Viewer's own history, or StashDB inputs.
//
// **Ether's `kinds.browse` takes facets** (`pluginitems/browse.go`): exact values, with `lo..hi`
// ranges on number, date and duration fields and on the item's `released`, `year` and `rating`.
// `facets` needs any listed value per field; since v0.3.17 (#626) `allFacets` needs every one and
// `excludeFacets` none. Fields and the three maps AND together, and one browse carries at most
// 256 values in all (`MaxBrowseFacetValues`). So:
//
// - Performer, Studio and Tag criteria become name facets: INCLUDES any of, INCLUDES_ALL all of,
//   EXCLUDES / NOT_EQUALS and Kodi's `excludes` list none of. "Has none" or "has any" (IS_NULL,
//   NOT_NULL) cannot be asked and is refused.
// - Date, duration and similar criteria become ranges, a NOT one as two ranges.
// - Personal criteria (rating, play count, O-count, resume point, last played) are the Viewer's
//   history: the matching Scenes' ids become an `stashId` facet. One that also matches Scenes the
//   Viewer never touched ("play count is 0") excludes the touched Scenes that fail it instead, and
//   is refused when more of those than the 256 bound leaves room for.
//
// **A criterion the add-on cannot answer is refused with an error naming it**, never ignored:
// silently showing every Scene for "rated 3 stars or more" looked like a broken filter.

/** A criterion StashFlow sent that the add-on cannot answer. */
export class UnsupportedFilter extends Error {
  readonly code: string;
  /** `sort`: a sort the server cannot answer, said as such (2026-11-25). */
  constructor(what: string, sort = false) {
    super(sort ? `This server can't ${what}.` : `This server can't filter by ${what}.`);
    this.name = "UnsupportedFilter";
    this.code = sort ? "UNSUPPORTED_SORT" : "UNSUPPORTED_FILTER";
  }
}

/** What makes a list too long: a Viewer's history, the names picked, or a random order. */
type TooLongOf = "history" | "names" | "random";

/** A list over more Scenes than can be read before the app stops waiting (`by-ids.ts`, `LeftOut` in `scene-browse.ts`): refused, never answered short. */
export class ListTooLong extends Error {
  readonly code = "LIST_TOO_LONG";
  constructor(scenes: number, of: TooLongOf = "history") {
    super(
      of === "random"
        ? "This list takes longer to read in random order than the app waits. Sort it another way, or narrow its filter."
        : of === "history"
        ? `This list reads your history of ${scenes} Scenes, too many to list before the app stops waiting. Narrow it by rating, play count or last played.`
        : `This list has more than ${scenes} Scenes of the names picked, too many to list before the app stops waiting. Pick fewer names.`,
    );
    this.name = "ListTooLong";
  }
}

/** Kept back from the answer's time for building the reply once the Scenes are found. */
const REPLY_MS = 1_000;

/** Refuses a list that `answerBy` leaves no time to read on; asked before each browse of one. */
export function inTime(answerBy: number | undefined, scenes: number, of?: TooLongOf): void {
  if (answerBy !== undefined && Date.now() > answerBy - REPLY_MS) throw new ListTooLong(scenes, of);
}

/** Stash's modifiers in the words a filter screen shows, for a refusal a Viewer reads. */
const MODIFIER_WORDS: Record<string, string> = {
  EQUALS: "is",
  NOT_EQUALS: "is not",
  GREATER_THAN: "is greater than",
  LESS_THAN: "is less than",
  BETWEEN: "between",
  NOT_BETWEEN: "not between",
  IS_NULL: "is empty",
  NOT_NULL: "is set",
  INCLUDES: "includes",
  INCLUDES_ALL: "includes all",
  EXCLUDES: "excludes",
  MATCHES_REGEX: "matches regex",
  NOT_MATCHES_REGEX: "does not match regex",
};

/** A filter named with its modifier in words (`title with "matches regex"`); alone when it has none. */
export function withModifier(what: string, modifier: string | null | undefined): string {
  if (!modifier) return what;
  return `${what} with "${MODIFIER_WORDS[modifier] ?? modifier.toLowerCase().replaceAll("_", " ")}"`;
}

export interface IntCriterion {
  value?: number | null;
  value2?: number | null;
  modifier?: string;
}

export interface StringCriterion {
  value?: string | null;
  modifier?: string;
}

export interface DateCriterion {
  value?: string | null;
  value2?: string | null;
  modifier?: string;
}

/** Whether StashFlow actually set a criterion (it sends unset ones as null, lists as []). */
export function isSet(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

/**
 * A list criterion that asks nothing: no values, no `excludes`, and a modifier that needs values
 * (not IS_NULL or NOT_NULL). StashFlow keeps one when only its modifier was changed
 * (`filter_widgets.dart`: "Modifier changes keep an empty list so nullary modifiers still apply"),
 * and sends it with every filter after (#145).
 */
export function asksNothing(c: unknown): boolean {
  if (!c || typeof c !== "object" || Array.isArray(c)) return false;
  const { value, modifier, excludes } = c as { value?: unknown; modifier?: unknown; excludes?: unknown };
  if (!Array.isArray(value) || value.length > 0) return false;
  if (Array.isArray(excludes) && excludes.length > 0) return false;
  return modifier !== "IS_NULL" && modifier !== "NOT_NULL";
}

/** Ids of a multi criterion: plain strings, or `{id}` objects as the Stash web UI sends. */
export function idsOf(c: unknown): string[] {
  const v = (c as { value?: unknown } | undefined)?.value;
  const list = Array.isArray(v) ? v : (v as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(list)) return [];
  return list.flatMap((x) => (typeof x === "string" ? [x] : typeof (x as { id?: unknown })?.id === "string" ? [(x as { id: string }).id] : []));
}

const BIG = 1e15;

/**
 * An int criterion as Ether ranges (OR'd), within [min, max]. `span` widens each value to cover
 * a whole unit (86,399 makes a day of seconds), so "after the 3rd" starts on the 4th.
 */
export function rangesOf(c: IntCriterion, what: string, min = -BIG, max = BIG, span = 0): string[] {
  const v = c.value;
  const v2 = c.value2;
  const r = (lo: number, hi: number) => `${lo}..${hi}`;
  if (typeof v !== "number") throw new UnsupportedFilter(what);
  switch (c.modifier ?? "EQUALS") {
    case "EQUALS":
      return [r(v, v + span)];
    case "NOT_EQUALS":
      return [r(min, v - 1), r(v + span + 1, max)];
    case "GREATER_THAN":
      return [r(v + span + 1, max)];
    case "LESS_THAN":
      return [r(min, v - 1)];
    case "BETWEEN":
      if (typeof v2 !== "number") throw new UnsupportedFilter(what);
      return [r(Math.min(v, v2), Math.max(v, v2) + span)];
    case "NOT_BETWEEN":
      if (typeof v2 !== "number") throw new UnsupportedFilter(what);
      return [r(min, Math.min(v, v2) - 1), r(Math.max(v, v2) + span + 1, max)];
    default:
      throw new UnsupportedFilter(withModifier(what, c.modifier));
  }
}

/** Seconds since 1970 at the start of a `YYYY-MM-DD` (or `YYYY-MM-DD HH:MM`) day, UTC. */
export function dayStart(value: string | null | undefined, what: string): number {
  const m = value ? /^(\d{4})-(\d{2})-(\d{2})/.exec(value) : null;
  if (!m) throw new UnsupportedFilter(what);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 1000;
}

/** A date criterion as ranges of seconds, each day counted whole. */
export function dateRanges(c: DateCriterion, what: string): string[] {
  if (c.modifier === "IS_NULL" || c.modifier === "NOT_NULL") throw new UnsupportedFilter(`${what} being empty or set`);
  const v = dayStart(c.value, what);
  const v2 = c.value2 ? dayStart(c.value2, what) : undefined;
  return rangesOf({ value: v, value2: v2, modifier: c.modifier }, what, -BIG, BIG, 86_399);
}

/** Whether a number passes an int criterion (`null` is "not set", as in Stash's SQL). */
export function passes(c: IntCriterion, n: number | null): boolean {
  const v = c.value ?? 0;
  const v2 = c.value2 ?? v;
  switch (c.modifier ?? "EQUALS") {
    case "IS_NULL":
      return n === null;
    case "NOT_NULL":
      return n !== null;
  }
  if (n === null) return false;
  switch (c.modifier ?? "EQUALS") {
    case "EQUALS":
      return n === v;
    case "NOT_EQUALS":
      return n !== v;
    case "GREATER_THAN":
      return n > v;
    case "LESS_THAN":
      return n < v;
    case "BETWEEN":
      return n >= Math.min(v, v2) && n <= Math.max(v, v2);
    case "NOT_BETWEEN":
      return n < Math.min(v, v2) || n > Math.max(v, v2);
    default:
      return false;
  }
}
