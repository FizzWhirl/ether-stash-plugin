// A number range in a browse, as Ether reads one: the one reader for the walk (`paging.ts`), the
// saved-filter check (`prewarm-filters.ts`), the ranges an age is asked beside (`age-query.ts`)
// and the shared browse double (`testing/memory-host.ts`), so that none can disagree with another.
//
// `lo..hi`, `lo..` or `..hi`, both ends included (`ParseIntRange`,
// `internal/libraryfilter/plugin_facets.go`, Ether 50d70b575; the plugin writes no other form).
// A range matches a number a field holds, never a text value, and never an item without the field
// (`EXISTS` on `plugin_item_fields`), in `excludeFacets` too.
//
// **A stored 0 is a number like any other**: a range that includes 0 finds it, and "has a value"
// counts it. Ether keeps `f.v_int <> 0` only for a range that cannot hold 0 (`ExcludesZero`,
// `buildIntFieldDisjuncts` in `internal/pluginitems/browse.go`); for one that can, the row of a
// number (its text empty) is read. On live, 2026-11-30: `facets: {tagCount: ["0..0"]}` listed
// Scenes with no Tag, and adding `excludeFacets: {tagCount: ["..3"]}` listed none of them.

/** A number range's ends, either of them open. */
export interface NumberRange {
  lo: number;
  hi: number;
}

const RANGE = /^(-?\d+)?\.\.(-?\d+)?$/;
const WHOLE = /^-?\d+$/;

/** The range a facet value names; null when it is a plain value (`..` alone is one too). */
export function readRange(value: string): NumberRange | null {
  const m = RANGE.exec(value);
  if (!m || (m[1] === undefined && m[2] === undefined)) return null;
  return { lo: m[1] === undefined ? -Infinity : Number(m[1]), hi: m[2] === undefined ? Infinity : Number(m[2]) };
}

/** A range as a facet value. */
export const writeRange = (lo: number, hi: number): string => `${Number.isFinite(lo) ? lo : ""}..${Number.isFinite(hi) ? hi : ""}`;

/** Whether one of a field's values is what a facet value asks for: a number in its range, or the value itself. */
export function holds(have: string[], want: string): boolean {
  const range = readRange(want);
  if (!range) return have.includes(want);
  return have.some((v) => WHOLE.test(v) && Number(v) >= range.lo && Number(v) <= range.hi);
}
