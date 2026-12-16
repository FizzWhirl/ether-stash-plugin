// A browse's facets as Ether applies them to one item: the test doubles' own statement of the rule,
// written from Ether's source and from none of the add-on's code. `stash/browse-match.ts` is the
// add-on's model of the same rule, for the lists it walks itself; a double built on that model
// agrees with a walk whatever either says, so a wrong rule passed on both sides (#205).
//
// Read at Ether v0.4.1:
//   - `collectBrowseFieldClauses`, `buildBrowseFacetClause`, `buildIntFieldDisjuncts`,
//     `appendClauseExistsSQL`, `checkFacetValueBound` (internal/pluginitems/browse.go);
//   - `AppendPluginFacetClauses`, `ParseIntRange`, `ExcludesZero`, `ParseDateYearBucket`
//     (internal/libraryfilter/plugin_facets.go);
//   - `appendBrowseEmptyPlan`, `activeAnyGroupAlts` (internal/pluginitems/browse_filters.go);
//   - what an item's field stores, `validateItem` and `validateFieldValue`
//     (internal/pluginitems/limits.go), and a person's id, `PluginPersonID`
//     (internal/core/ratingkey.go).
//
// **What a value asks depends on the field's declared type** (the manifest's):
//   - a text field (`string`, `strings`, `enum`, `bool`): the stored text itself, to the letter.
//     `1..3` there is the text "1..3", never a range;
//   - a number field (`int`, `date`): a range (`lo..hi`, `lo..`, `..hi`, `<n`, `<=n`, `>n`, `>=n`)
//     or a whole number, and a stored 0 is a number like any other (on live, 2026-11-30,
//     `tagCount: ["0..0"]` listed the Scenes with no Tag); a `date` field takes a year too
//     (`2024`), which a date of 0 is never in. A value that reads as none of these is passed over;
//   - a people field: a person, by name whatever its case and spacing (the id is of the name
//     lower-cased, its spaces run together);
//   - `released` and `year`, columns of the item: as a number field, except that an item without
//     one (the column is 0) is in no range, only in the plain value `0`; `released` takes a year;
//   - a field the kind does not declare holds nothing: Ether drops its value when the item is
//     written. A declared one is kept, and asked by its type, `indexed` or not.
//
// A field's list with nothing readable in it matches no item in `facets`, `allFacets` and a group,
// and leaves no item out in `excludeFacets`. Values are trimmed, blank ones dropped, and a list
// left empty asks nothing.
//
// `facets` needs any listed value per field, `allFacets` every one (two values of a field that
// holds one are never both there), `excludeFacets` none; each `anyGroups` entry is one more any-of,
// of one field or across several; `empty` asks a field to have no value (true) or some (false): a
// text field's blank text is no value, a stored 0 is one, and an item's `released` or `year` of 0
// is none. All of them AND together.
//
// Not modelled, and refused loudly: a `float` or `duration` field (the manifest declares none),
// `rating`, the decade facets, a person asked by id, a fraction asked of `released` or `year`, and
// `empty` on the columns `summary`, `recording`, `parentId` and `index`.
//
// From Ether's source alone, but for the stored 0: nothing else here was asked of a live Ether.

import type { KindItemInput } from "../host.ts";
import { MANIFEST } from "./manifest.ts";

/** Ether's bound on facet values in one browse (`MaxKindBrowseFacetValues`, internal/plugins/host_kinds.go). */
export const MAX_BROWSE_FACET_VALUES = 256;
/** Ether's bound on any-of groups in one browse (`MaxKindBrowseAnyGroups`, the same file). */
export const MAX_BROWSE_ANY_GROUPS = 32;

/** The facets of a browse, in Ether's shape. */
export interface EtherFacets {
  facets?: Record<string, string[]>;
  allFacets?: Record<string, string[]>;
  excludeFacets?: Record<string, string[]>;
  anyGroups?: unknown;
  empty?: Record<string, boolean>;
}

type Alt = { field: string; values: string[] };
type Group = Partial<Alt> & { any?: Alt[] };
type Values = (item: KindItemInput, field: string) => string[];
type Test = (item: KindItemInput) => boolean;

/** Every declared field's type, by its key. */
const DECLARED = new Map<string, string>();
for (const kind of MANIFEST.ether.contributes.mediaKinds) {
  for (const f of kind.fields) {
    const seen = DECLARED.get(f.key);
    if (seen !== undefined && seen !== f.type) throw new Error(`the manifest declares ${f.key} as ${seen} and as ${f.type}: ether-facets.ts reads a field's type by its key alone`);
    DECLARED.set(f.key, f.type);
  }
}

const WHOLE = /^[+-]?\d+$/;
const whole = (s: string): number | null => (WHOLE.test(s) ? Number(s) : null);

/** A range of whole numbers, an end left open being infinite. */
interface IntRange {
  lo: number;
  loIn: boolean;
  hi: number;
  hiIn: boolean;
}

/** `ParseIntRange`: null for what is no range (a plain number among them, and a range whose ends cross). */
export function etherIntRange(value: string): IntRange | null {
  const v = value.trim();
  const end = (text: string, strict: string): { n: number; inside: boolean } | null => {
    const t = text.trim();
    const inside = !t.startsWith(strict) || t.startsWith(`${strict}=`);
    const n = whole(t.startsWith(`${strict}=`) ? t.slice(2).trim() : t.startsWith(strict) ? t.slice(1).trim() : t);
    return n === null ? null : { n, inside };
  };
  const at = v.indexOf("..");
  if (at >= 0) {
    const left = v.slice(0, at).trim();
    const right = v.slice(at + 2).trim();
    if (left === "" && right === "") return null;
    const lo = left === "" ? { n: -Infinity, inside: true } : end(left, ">");
    const hi = right === "" ? { n: Infinity, inside: true } : end(right, "<");
    if (!lo || !hi) return null;
    if (lo.n > hi.n || (lo.n === hi.n && (!lo.inside || !hi.inside))) return null;
    return { lo: lo.n, loIn: lo.inside, hi: hi.n, hiIn: hi.inside };
  }
  if (v.startsWith("<")) {
    const hi = end(v, "<");
    return hi && { lo: -Infinity, loIn: true, hi: hi.n, hiIn: hi.inside };
  }
  if (v.startsWith(">")) {
    const lo = end(v, ">");
    return lo && { lo: lo.n, loIn: lo.inside, hi: Infinity, hiIn: true };
  }
  return null;
}

const within = (r: IntRange, n: number): boolean => (n > r.lo || (r.loIn && n === r.lo)) && (n < r.hi || (r.hiIn && n === r.hi));
/** `ExcludesZero`: 0 lies outside the range. */
const leavesOutZero = (r: IntRange): boolean => !within(r, 0);

/** `ParseDateYearBucket`: a four-digit year as its seconds, first to last. */
function yearOf(value: string): [number, number] | null {
  if (!/^\d{4}$/.test(value) || Number(value) < 1000) return null;
  const y = Number(value);
  return [Date.UTC(y, 0, 1) / 1000, Date.UTC(y + 1, 0, 1) / 1000 - 1];
}

/** What a number field's values ask of one stored number, each value a test (`buildIntFieldDisjuncts`); none when no value reads. */
function numberTests(type: string, values: string[]): ((n: number) => boolean)[] {
  const tests: ((n: number) => boolean)[] = [];
  for (const v of values) {
    const year = type === "date" ? yearOf(v) : null;
    const range = etherIntRange(v);
    const plain = whole(v);
    if (year) tests.push((n) => n !== 0 && n >= year[0] && n <= year[1]);
    else if (range) tests.push((n) => within(range, n));
    else if (plain !== null) tests.push((n) => n === plain);
  }
  return tests;
}

/** The same of an item's `released` or `year`, 0 when it has none (`AppendPluginFacetClauses`, the envelope columns). */
function columnTests(column: "released" | "year", values: string[]): ((n: number) => boolean)[] {
  const tests: ((n: number) => boolean)[] = [];
  for (const v of values) {
    const year = column === "released" ? yearOf(v) : null;
    const range = etherIntRange(v);
    const plain = whole(v);
    // What is no whole number or range of them Ether reads as a float next.
    if (!year && !range && plain === null && /\d\.\d|\de[+-]?\d/i.test(v)) return refuse(`${column} asked a fraction, "${v}"`);
    if (year) tests.push((n) => n !== 0 && n >= year[0] && n <= year[1]);
    // A range that could hold "none" (0, and for a year anything below 1) finds no item without one.
    else if (range && column === "released") tests.push((n) => (leavesOutZero(range) || n !== 0) && within(range, n));
    else if (range) tests.push((n) => (range.lo > 0 || (range.lo === 0 && !range.loIn) || n > 0) && within(range, n));
    else if (plain !== null) tests.push((n) => n === plain);
  }
  return tests;
}

/** A person's name as `PluginPersonID` folds it: lower case, each run of spaces one space. */
const person = (name: string): string => name.toLowerCase().split(/\s+/).filter(Boolean).join(" ");

const clean = (values: string[] | undefined): string[] => [...new Set((values ?? []).map((v) => v.trim()).filter((v) => v !== ""))];
const numbers = (have: string[]): number[] => have.filter((v) => WHOLE.test(v)).map(Number);
const refuse = (what: string): never => {
  throw new Error(`ether-facets.ts does not model ${what}: read Ether's browse.go and add it`);
};

/**
 * One field's values, any of them, as a test of an item (`buildBrowseFacetClause`); null when no
 * value in the list reads as anything the field can hold.
 */
function anyOf(field: string, values: string[], have: Values): Test | null {
  if (field === "released" || field === "year") {
    const tests = columnTests(field, values);
    return tests.length === 0 ? null : (item) => tests.some((t) => t(numbers(have(item, field))[0] ?? 0));
  }
  const type = DECLARED.get(field) ?? "";
  if (field === "rating" || field === "decade" || field.endsWith("-decade") || type === "float" || type === "duration") return refuse(`a facet on ${field}`);
  if (type === "") return () => false;
  if (type === "int" || type === "date") {
    const tests = numberTests(type, values);
    return tests.length === 0 ? null : (item) => numbers(have(item, field)).some((n) => tests.some((t) => t(n)));
  }
  if (type === "people") {
    // A value that is a number in the people ids' own range is taken as an id (`parsePeopleFacetIDs`).
    if (values.some((v) => WHOLE.test(v) && Number(v) > 4e12 && Number(v) < 5e12)) return refuse("a person asked by id");
    const wanted = new Set(values.map(person));
    return (item) => have(item, field).some((name) => wanted.has(person(name)));
  }
  return (item) => have(item, field).some((text) => values.includes(text));
}

/** An any-of group's alternatives with something to ask (`Alternatives`, `activeAnyGroupAlts`). */
function alternatives(group: Group): Alt[] {
  const single = (group.field ?? "").trim() !== "" && (group.values ?? []).length > 0 ? [{ field: group.field!, values: group.values! }] : [];
  return [...single, ...(group.any ?? [])].map((alt) => ({ field: alt.field.trim(), values: clean(alt.values) })).filter((alt) => alt.field !== "" && alt.values.length > 0);
}

/** `checkFacetValueBound`: past a bound the browse fails. */
function checkBounds(q: EtherFacets, groups: Group[]): void {
  if (groups.length > MAX_BROWSE_ANY_GROUPS) throw new Error(`pluginitems: facet anyGroups exceed ${MAX_BROWSE_ANY_GROUPS} per query`);
  const tooMany = new Error(`pluginitems: facet values exceed ${MAX_BROWSE_FACET_VALUES} per query`);
  let total = [q.facets, q.allFacets, q.excludeFacets].flatMap((m) => Object.values(m ?? {})).reduce((n, v) => n + v.length, 0);
  if (total > MAX_BROWSE_FACET_VALUES) throw tooMany;
  let alts = 0;
  for (const g of groups) {
    total += (g.values ?? []).length + (g.any ?? []).reduce((n, alt) => n + alt.values.length, 0);
    alts += (g.any ?? []).length;
    if (alts > MAX_BROWSE_FACET_VALUES) throw new Error(`pluginitems: facet anyGroups alternatives exceed ${MAX_BROWSE_FACET_VALUES} per query`);
    if (total > MAX_BROWSE_FACET_VALUES) throw tooMany;
  }
}

/** Whether an item has a value of a field, as `empty` asks it (`appendBrowseEmptyPlan`). */
function hasValue(field: string, have: Values): Test {
  if (field === "released") return (item) => (numbers(have(item, field))[0] ?? 0) !== 0;
  if (field === "year") return (item) => (numbers(have(item, field))[0] ?? 0) > 0;
  const type = DECLARED.get(field);
  if (type === undefined) {
    if (["rating", "summary", "recording", "parentId", "index", "decade"].includes(field) || field.endsWith("-decade")) return refuse(`empty on ${field}`);
    throw new Error(`pluginitems: unknown browse field "${field}"`);
  }
  const textOnly = type === "string" || type === "strings" || type === "enum";
  return (item) => have(item, field).some((v) => !textOnly || v !== "");
}

/**
 * A browse's facets, groups and `empty` as Ether's test of one item. `have` gives an item's values
 * for a field as text: a people field's names, a number as its digits, `released` and `year` from
 * the item (none, or 0, when it has none). Throws past Ether's bounds, and on a field `empty`
 * cannot name, as Ether does. Text (`query`, `excludeQuery`) is the caller's.
 */
export function etherFacetTest(q: EtherFacets, have: Values): Test {
  if (q.anyGroups !== undefined && !Array.isArray(q.anyGroups)) throw new Error("pluginitems: anyGroups must be a list of {field, values} or {any: [...]}");
  const groups = (q.anyGroups ?? []) as Group[];
  checkBounds(q, groups);
  const NOTHING: Test = () => false;
  const tests: Test[] = [];
  const fields = (m: Record<string, string[]> | undefined) =>
    Object.keys(m ?? {})
      .filter((k) => k.trim() !== "")
      .map((k) => [k, clean(m![k])] as [string, string[]])
      .filter(([, v]) => v.length > 0);

  for (const [field, values] of fields(q.facets)) tests.push(anyOf(field, values, have) ?? NOTHING);
  for (const [field, values] of fields(q.allFacets)) {
    // `isSingleValuedTextType`: an item holds one value of such a field, never two asked at once.
    if (values.length > 1 && ["string", "enum", "bool"].includes(DECLARED.get(field) ?? "")) tests.push(NOTHING);
    for (const v of values) tests.push(anyOf(field, [v], have) ?? NOTHING);
  }
  for (const group of groups) {
    const alts = alternatives(group);
    if (alts.length === 0) continue;
    const readable = alts.map((alt) => anyOf(alt.field, alt.values, have)).filter((t): t is Test => t !== null);
    tests.push(readable.length === 0 ? NOTHING : (item) => readable.some((t) => t(item)));
  }
  for (const [field, values] of fields(q.excludeFacets)) {
    const listed = anyOf(field, values, have);
    if (listed) tests.push((item) => !listed(item));
  }
  for (const [field, isEmpty] of Object.entries(q.empty ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const has = hasValue(field, have);
    tests.push((item) => has(item) !== isEmpty);
  }
  return (item) => tests.every((t) => t(item));
}
