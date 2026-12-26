// A browse query asked of the parts of the Scene index: written once as sets of rows to take
// together (`Plan`), then taken in each part. The rules are Ether's (`testing/ether-facets.ts` says them in full).

import type { BrowseFacetAlt, Host, KindBrowseQuery } from "../host.ts";
import { instanceMemory } from "../instance-memory.ts";
import { etherShape, soughtWords, type SoughtWord } from "../stash/browse-match.ts";
import { AS_ITS_ITEM, DEBUTS, LISTED_FIELDS, showsLooks, type ListedField } from "./row.ts";
import { ALL, both, NONE, overlap, toBits, union, type Counted, type Rows } from "./rows.ts";
import type { IndexAsk } from "./scene-index.ts";
import type { IndexState } from "./state.ts";
import { anyOf, DATES, forGender, LISTED_SPAN, LOOK_GENDERS, NUMBERS, OWN_STASH_ID_NOT, PEOPLE, personKept, saysByGender, termOf, TEXTS, type Term } from "./terms.ts";

/** Rows of a part that one value asks for. */
type Atom =
  | { is: "term"; term: Term }
  /** The rows with a term and none of others. */
  | { is: "without"; term: Term; others: Term[] }
  | { is: "range"; field: string; lo: number; hi: number }
  | { is: "released"; lo: number; hi: number }
  | { is: "undated" }
  | { is: "year"; lo: number; hi: number }
  | { is: "ids"; ids: string[] }
  | { is: "words"; words: SoughtWord[] }
  | { is: "not"; any: Atom[] };

/** Rows that have one of each of `all`, and none of `none`. */
interface Plan {
  all: Atom[][];
  none: Atom[];
  /** What the answer is kept in memory by; none for a long list of ids, which is as quick to ask again. */
  key?: string;
}

interface Range {
  lo: number;
  hi: number;
}
/** A range as Ether writes one (`ParseIntRange`): `lo..hi` with an end left open, `<n`, `<=n`, `>n`, `>=n`. */
export function askedRange(value: string): Range | null {
  const whole = (s: string) => (/^[+-]?\d+$/.test(s) ? Number(s) : NaN);
  const end = (text: string, sign: "<" | ">", open: number): number => {
    const t = text.trim();
    if (t === "") return open;
    if (t.startsWith(`${sign}=`)) return whole(t.slice(2).trim());
    if (t.startsWith(sign)) return whole(t.slice(1).trim()) + (sign === "<" ? -1 : 1);
    return whole(t);
  };
  const v = value.trim();
  const at = v.indexOf("..");
  let range: Range | undefined;
  if (at >= 0) {
    if (v === "..") return null;
    range = { lo: end(v.slice(0, at), ">", -Infinity), hi: end(v.slice(at + 2), "<", Infinity) };
  } else if (v.startsWith("<")) range = { lo: -Infinity, hi: end(v, "<", NaN) };
  else if (v.startsWith(">")) range = { lo: end(v, ">", NaN), hi: Infinity };
  return range && range.lo <= range.hi ? range : null;
}
/** What a value asks of a number: a range, or the number itself; with `dates`, a year is all its seconds. Null when it reads as neither. */
function numberAsked(value: string, dates: boolean): (Range & { plain?: true; year?: true }) | null {
  if (dates && /^[1-9]\d{3}$/.test(value)) return { lo: Date.UTC(+value, 0, 1) / 1000, hi: Date.UTC(+value + 1, 0, 1) / 1000 - 1, year: true };
  const range = askedRange(value);
  if (range) return range;
  return /^[+-]?\d+$/.test(value) ? { lo: Number(value), hi: Number(value), plain: true } : null;
}

const clean = (values: string[] | undefined): string[] => [...new Set((values ?? []).map((v) => v.trim()).filter((v) => v !== ""))];

/** The genders whose looks show. */
const shownGenders = (listed: string[]): string[] => LOOK_GENDERS.filter((g) => showsLooks(g, listed));

/** What each value of a field asks; null for a list with nothing in it the field can hold. */
function atomsOf(field: string, values: string[], listed: string[]): Atom[] | null {
  const term = (f: string, v: string): Atom => ({ is: "term", term: termOf(f, v) });
  if (field === "released" || field === "year") {
    const asked = values.flatMap((v) => numberAsked(v, field === "released") ?? []);
    if (asked.length === 0) return null;
    return asked.flatMap(({ lo, hi, plain }): Atom[] => {
      // A row without one has 0 there, which only the number itself finds.
      const none: Atom[] = plain && lo === 0 ? [field === "released" ? { is: "undated" } : { is: "not", any: [{ is: "year", lo: 1, hi: Infinity }] }] : [];
      return [...none, field === "released" ? { is: "released", lo, hi } : { is: "year", lo: plain ? lo : Math.max(lo, 1), hi }];
    });
  }
  if (NUMBERS.has(field)) {
    const asked = values.flatMap((v) => numberAsked(v, DATES.has(field)) ?? []);
    return asked.length === 0 ? null : asked.map(({ lo, hi }) => ({ is: "range", field, lo, hi }));
  }
  if (PEOPLE.has(field)) {
    const genders = field === "featured" ? shownGenders(listed) : LOOK_GENDERS.filter((g) => g !== AS_ITS_ITEM);
    return values.flatMap((v) => {
      const name = personKept(v);
      return [...genders.map((g) => term(forGender("featured", g), name)), ...(field === "performers" ? [term("performers", name)] : [])];
    });
  }
  if (field === "stashId") return [{ is: "ids", ids: values }];
  if (field === DEBUTS) {
    const debuts = shownGenders(listed).map((g) => termOf(forGender(DEBUTS, g), "yes"));
    return values.flatMap((v): Atom[] => (v === "yes" ? debuts.map((t) => ({ is: "term", term: t })) : v === "no" ? [{ is: "without", term: anyOf(DEBUTS), others: debuts }] : []));
  }
  if (saysByGender(field)) return values.flatMap((v) => shownGenders(listed).map((g) => term(forGender(field, g), v)));
  return TEXTS.has(field) ? values.map((v) => term(field, v)) : [];
}

/** The rows that have a value of a field. */
function anyAtoms(field: string, listed: string[]): Atom[] {
  const any = (f: string): Atom => ({ is: "term", term: anyOf(f) });
  if (field === "released") return [{ is: "released", lo: -Infinity, hi: Infinity }];
  if (field === "year") return [{ is: "year", lo: 1, hi: Infinity }];
  if (NUMBERS.has(field)) return [{ is: "range", field, lo: -Infinity, hi: Infinity }];
  if (field === "performers") return [...LOOK_GENDERS.filter((g) => g !== AS_ITS_ITEM).map((g) => any(forGender("featured", g))), any("performers")];
  if (field !== DEBUTS && saysByGender(field)) return shownGenders(listed).map((g) => any(forGender(field, g)));
  if (!TEXTS.has(field)) throw new Error(`the Scene index has no field "${field}"`);
  return [any(field)];
}

const MANY_IDS = 50;

export function planOf(query: KindBrowseQuery, listed: string[] = []): Plan {
  const { query: text, excludeQuery, sort: _s, desc: _d, cursor: _c, limit: _l, total: _t, ...asked } = query;
  const q = etherShape(asked);
  const plan: Plan = { all: [], none: [] };
  const fields = (m: Record<string, string[]> | undefined) => Object.entries(m ?? {}).map(([f, v]) => [f.trim(), clean(v)] as const).filter(([f, v]) => f !== "" && v.length > 0);
  for (const [field, values] of fields(q.facets)) plan.all.push(atomsOf(field, values, listed) ?? []);
  for (const [field, values] of fields(q.allFacets)) for (const v of values) plan.all.push(atomsOf(field, [v], listed) ?? []);
  for (const group of q.anyGroups ?? []) {
    const alts = ("any" in group ? group.any : [group as BrowseFacetAlt]).map((alt) => [alt.field, clean(alt.values)] as const).filter(([, v]) => v.length > 0);
    if (alts.length > 0) plan.all.push(alts.flatMap(([field, values]) => atomsOf(field, values, listed) ?? []));
  }
  for (const [field, values] of fields(q.excludeFacets)) plan.none.push(...(atomsOf(field, values, listed) ?? []));
  for (const [field, empty] of Object.entries(q.empty ?? {})) {
    if (empty) plan.none.push(...anyAtoms(field, listed));
    else plan.all.push(anyAtoms(field, listed));
  }
  for (const word of soughtWords(text ?? "")) plan.all.push([{ is: "words", words: [word] }]);
  const without = soughtWords(excludeQuery ?? "");
  if (without.length > 0) plan.none.push({ is: "words", words: without });
  const ids = [...plan.all.flat(), ...plan.none].reduce((n, a) => n + (a.is === "ids" ? a.ids.length : 0), 0);
  if (ids <= MANY_IDS) plan.key = JSON.stringify([asked, text, excludeQuery, [...listed].sort()]);
  return plan;
}

const yearStart = (y: number): number => Date.UTC(y, 0, 1) / 1000;

function rowsOf(state: IndexState, i: number, atom: Atom, places: Places): Rows {
  const part = state.parts[i]!;
  const { n } = part;
  switch (atom.is) {
    case "term":
      return state.term(i, atom.term);
    case "without":
      return both([state.term(i, atom.term)], atom.others.map((t) => state.term(i, t)), n).rows;
    case "range":
      return part.range(atom.field, atom.lo, atom.hi);
    case "released":
      return part.releasedFrom(atom.lo, atom.hi);
    case "undated":
      return part.undated;
    case "year":
      if (!part.head.follows.includes("year")) return part.range("year", atom.lo, atom.hi);
      return atom.lo > atom.hi || atom.hi < 100 ? NONE : part.releasedFrom(atom.lo < 100 ? -Infinity : yearStart(atom.lo), atom.hi > 9999 ? Infinity : yearStart(atom.hi + 1) - 1);
    case "words":
      return both(atom.words.map(({ word, starts }) => part.word(word, starts).anywhere), [], n).rows;
    case "ids": {
      const own = Uint16Array.from(places(atom.ids).get(i) ?? []);
      const not = part.term(OWN_STASH_ID_NOT);
      // Of rows whose `stashId` is another than their own id, the field itself is asked.
      return not === NONE ? own : union([both([own], [not], n).rows, ...atom.ids.map((id) => part.term(termOf("stashId", id)))], n);
    }
    case "not":
      return both([], atom.any.map((a) => rowsOf(state, i, a, places)), n).rows;
  }
}
type Places = (ids: string[]) => Map<number, number[]>;

/** The rows a part gives for a question, kept by the question: a part does not change. At most this many bytes an instance. */
const KEPT_BYTES = 24 << 20;
class Answers {
  private readonly kept = new Map<string, Rows>();
  private bytes = 0;
  get(key: string): Rows | undefined {
    const rows = this.kept.get(key);
    if (rows !== undefined) {
      this.kept.delete(key);
      this.kept.set(key, rows);
    }
    return rows;
  }
  set(key: string, rows: Rows): void {
    this.kept.set(key, rows);
    this.bytes += sizeOf(key, rows);
    for (const [oldest, was] of this.kept) {
      if (this.bytes <= KEPT_BYTES) break;
      this.kept.delete(oldest);
      this.bytes -= sizeOf(oldest, was);
    }
  }
}
const sizeOf = (key: string, rows: Rows): number => key.length * 2 + 100 + (rows === ALL ? 0 : rows.byteLength);
const answers = instanceMemory(() => new Answers());

/** The rows of a part that pass a plan, those gone among them. */
function passing(host: Host, state: IndexState, i: number, plan: Plan, places: Places): Rows {
  const memory = answers(host);
  const key = plan.key && `${state.entries[i]!.head[0]}/${state.marked(i)?.key ?? ""}/${plan.key}`;
  const known = key && memory.get(key);
  if (known) return known;
  const { n } = state.parts[i]!;
  // One set after another is read, so a part where nothing is left is done with at once.
  const all: Rows[] = [];
  let rows: Rows | undefined;
  for (const any of plan.all) {
    const one = union(any.map((a) => rowsOf(state, i, a, places)), n);
    if (one !== ALL && one.length === 0) {
      rows = NONE;
      break;
    }
    all.push(one);
  }
  rows ??= both(all, plan.none.map((a) => rowsOf(state, i, a, places)), n).rows;
  // A copy: a set may be a view of a larger buffer.
  if (rows !== ALL && rows.byteLength < rows.buffer.byteLength) rows = rows.slice();
  if (key) memory.set(key, rows);
  return rows;
}

/** The rows of each part of a state that a list has, and how many in all. */
export interface Matches {
  parts: Counted[];
  count: number;
}

export function matchesOf(host: Host, state: IndexState, ask: IndexAsk): Matches {
  const known = new Map<string[], Map<number, number[]>>();
  const places: Places = (ids) => {
    let at = known.get(ids);
    if (!at) known.set(ids, (at = state.places(ids)));
    return at;
  };
  const listed = ask.listed ?? [];
  const plan = planOf(ask.query, listed);
  const own = new Map(Object.entries(ask.sources ?? {}).map(([source, any]) => [source, any!.map((q) => planOf(q, listed))]));
  let count = 0;
  const parts = state.parts.map((part, i): Counted => {
    const of = ask.sources ? own.get(state.entries[i]!.source) : [];
    const off = state.unlisted(i);
    if (!of || part.n === off.count) return { rows: NONE, count: 0 };
    const all: Rows[] = [passing(host, state, i, plan, places)];
    if (all[0] !== ALL && all[0]!.length === 0) return { rows: NONE, count: 0 };
    if (of.length > 0) all.push(union(of.map((p) => passing(host, state, i, p, places)), part.n));
    const found = both(all, [off.rows], part.n);
    count += found.count;
    return found;
  });
  return { parts, count };
}

/** For each group of values, how many of the list's rows have any of them. */
export function countsOf(state: IndexState, matches: Matches, groups: BrowseFacetAlt[][], listed: string[] = []): number[] {
  const asked = groups.map((any) => any.flatMap(({ field, values }) => atomsOf(field, clean(values), listed) ?? []));
  const counts = groups.map(() => 0);
  const places: Places = (ids) => state.places(ids);
  matches.parts.forEach(({ rows, count }, i) => {
    if (count === 0) return;
    const part = state.parts[i]!;
    asked.forEach((any, at) => {
      if (any.length === 0) return;
      const [one] = any;
      if (rows === ALL && any.length === 1 && one!.is === "term" && !state.marked(i)) counts[at]! += part.termCount(one!.term);
      else counts[at]! += overlap(rows, count, union(any.map((a) => rowsOf(state, i, a, places)), part.n), part.n);
    });
  });
  return counts;
}

/** The terms of a listed field are gone through in this many shares; a call takes as many as it has time for. */
const SHARES = 64;
const SHARE_MS = 1500;

/** The values of a listed field that a list's rows have, with how many: those of the shares from `from` on. */
export function valuesOf(state: IndexState, matches: Matches, field: ListedField, from: number): { values: string[]; counts: number[]; next: number | null } {
  const base = LISTED_FIELDS.indexOf(field) * LISTED_SPAN;
  const until = Date.now() + SHARE_MS;
  const [values, counts]: [string[], number[]] = [[], []];
  const wanted = matches.parts.flatMap(({ rows, count }, i) => (count === 0 ? [] : [{ part: state.parts[i]!, has: rows === ALL ? null : toBits(rows, state.parts[i]!.n), count }]));
  let share = from;
  for (; share < SHARES && (share === from || Date.now() < until); share++) {
    const [lo, hi] = [base + (share * LISTED_SPAN) / SHARES, base + ((share + 1) * LISTED_SPAN) / SHARES];
    const found = new Map<Term, number>();
    for (const { part, has, count } of wanted) part.countTerms(lo, hi, has, count, (term, n) => found.set(term, (found.get(term) ?? 0) + n));
    if (found.size === 0) continue;
    // A name is kept in one or a few of the parts.
    for (const part of state.parts) {
      const { terms, names } = part.names(field, lo, hi);
      for (let i = 0; i < names.length; i++) {
        const n = found.get(terms[i]!);
        if (n === undefined) continue;
        values.push(names[i]!);
        counts.push(n);
        found.delete(terms[i]!);
      }
    }
  }
  return { values, counts, next: share < SHARES ? share : null };
}
