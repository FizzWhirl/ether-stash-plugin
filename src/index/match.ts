// A browse query asked of the parts of the Scene index: written once as sets of rows to take
// together (`Plan`), then taken in each part. The rules are Ether's (`testing/ether-facets.ts` says them in full).

import type { BrowseFacetAlt, Host, KindBrowseQuery } from "../host.ts";
import { etherShape, soughtWords, type SoughtWord } from "../stash/browse-match.ts";
import { keptAnswers } from "./kept.ts";
import { AS_ITS_ITEM, DEBUTS, LISTED_FIELDS, showsLooks, type ListedField } from "./row.ts";
import { ALL, among, both, NONE, overlap, toBits, union, type Counted, type Rows } from "./rows.ts";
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

type Places = (ids: string[]) => Map<number, number[]>;
/** A part as one question asks it: `own` has the rows of the question's terms, as the part itself says them. */
interface Asked {
  state: IndexState;
  i: number;
  own: Map<Term, Rows>;
  places: Places;
}

function rowsOf(asked: Asked, atom: Atom): Rows {
  const { state, i, own, places } = asked;
  const part = state.parts[i]!;
  const { n } = part;
  const term = (t: Term): Rows => state.term(i, t, own.get(t));
  switch (atom.is) {
    case "term":
      return term(atom.term);
    case "without":
      return among([term(atom.term)], atom.others.map(term), n);
    case "range":
      return part.range(atom.field, atom.lo, atom.hi);
    case "released":
      return part.releasedFrom(atom.lo, atom.hi);
    case "undated":
      return part.undated;
    case "year":
      return part.range("year", atom.lo, atom.hi);
    case "words":
      return among(atom.words.map((w) => state.word(i, w).anywhere), [], n);
    case "ids": {
      const rows = Uint16Array.from(places(atom.ids).get(i) ?? []);
      const not = part.term(OWN_STASH_ID_NOT);
      // Of rows whose `stashId` is another than their own id, the field itself is asked.
      return not === NONE ? rows : union([among([rows], [not], n), ...part.terms(atom.ids.map((id) => termOf("stashId", id))).values()], n);
    }
    case "not":
      return among([], atom.any.map((a) => rowsOf(asked, a)), n);
  }
}
/** Every term some atoms ask for. */
const termsIn = (atoms: Atom[]): Term[] => atoms.flatMap((a) => (a.is === "term" ? [a.term] : a.is === "without" ? [a.term, ...a.others] : a.is === "not" ? termsIn(a.any) : []));

/** The rows of a part that pass a plan, as the sets to take together, those gone among them; null for none. The terms first, as a part that lacks one is done with before anything else is read. */
function setsOf(state: IndexState, i: number, plan: Plan, places: Places): { all: Rows[]; none: Rows[] } | null {
  const part = state.parts[i]!;
  // Ids are a few rows, looked up already: most parts have none of them.
  if (plan.all.some((any) => any.length === 1 && any[0]!.is === "ids" && part.term(OWN_STASH_ID_NOT) === NONE && !places(any[0]!.ids).has(i))) return null;
  const terms = termsIn([...plan.all.flat(), ...plan.none]);
  part.look(terms);
  if (plan.all.some((any) => any.every((a) => a.is === "term" && !state.hasTerm(i, a.term)))) return null;
  const asked: Asked = { state, i, places, own: part.terms(terms) };
  const all: Rows[] = [];
  for (const any of plan.all) {
    const one = union(any.map((a) => rowsOf(asked, a)), part.n);
    if (one !== ALL && one.length === 0) return null;
    all.push(one);
  }
  return { all, none: plan.none.map((a) => rowsOf(asked, a)) };
}
function passing(state: IndexState, i: number, plan: Plan, places: Places): Rows {
  const sets = setsOf(state, i, plan, places);
  return sets ? among(sets.all, sets.none, state.parts[i]!.n) : NONE;
}
/** What `make` gives of a part, kept by the question: a part does not change, and `said` names what later ones say of it. */
function keptAnswer(host: Host, state: IndexState, i: number, question: string | undefined, make: () => Counted): Counted {
  if (question === undefined) return make();
  const memory = keptAnswers(host);
  const key = `${state.entries[i]!.head[0]}/${state.said(i)}/${question}`;
  let answer = memory.get(key);
  if (!answer) {
    answer = make();
    const { rows, count } = answer;
    // A copy: a set may be a view of a larger buffer.
    if (rows !== ALL && rows.byteLength < rows.buffer.byteLength) answer = { rows: rows.slice(), count };
    memory.set(key, answer);
  }
  return answer;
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
  const isAll = plan.all.length + plan.none.length === 0;
  let count = 0;
  const parts = state.parts.map((part, i): Counted => {
    const of = ask.sources ? own.get(state.entries[i]!.source) : [];
    if (!of || part.n === 0) return { rows: NONE, count: 0 };
    const question = plan.key !== undefined && of.every((p) => p.key !== undefined) ? [plan, ...of].map((p) => p.key).join("|") : undefined;
    const found = isAll && of.length === 0 ? state.shown(i) : keptAnswer(host, state, i, question, () => {
      const sets = setsOf(state, i, plan, places);
      if (!sets) return { rows: NONE, count: 0 };
      const { all, none } = sets;
      // What a source's rows must pass is the same for list after list.
      if (of.length > 0) all.push(union(of.map((p) => keptAnswer(host, state, i, p.key, () => ({ rows: passing(state, i, p, places), count: 0 })).rows), part.n));
      return both(all, [...none, state.unlisted(i)], part.n);
    });
    count += found.count;
    return found;
  });
  return { parts, count };
}

const GROUPS_AT_ONCE = 200;
/** For each group of values, how many of the list's rows have any of them. */
export function countsOf(state: IndexState, matches: Matches, groups: BrowseFacetAlt[][], listed: string[] = []): number[] {
  const asked = groups.map((any) => any.flatMap(({ field, values }) => atomsOf(field, clean(values), listed) ?? []));
  const counts = groups.map(() => 0);
  const places: Places = (ids) => state.places(ids);
  matches.parts.forEach(({ rows, count }, i) => {
    if (count === 0) return;
    const part = state.parts[i]!;
    // All that are asked for by terms alone are read at once, some hundreds at a time.
    for (let from = 0; from < asked.length; from += GROUPS_AT_ONCE) {
      const groups = asked.slice(from, from + GROUPS_AT_ONCE);
      const simple = (any: Atom[]): boolean => rows === ALL && any.length === 1 && any[0]!.is === "term" && !state.marked(i);
      part.look(groups.flatMap(termsIn));
      const own = part.terms(groups.flatMap((any) => (simple(any) ? [] : termsIn(any))));
      groups.forEach((any, at) => {
        if (any.length === 0) return;
        const [one] = any;
        if (simple(any) && one!.is === "term") counts[from + at]! += part.termCount(one!.term);
        else counts[from + at]! += overlap(rows, count, union(any.map((a) => rowsOf({ state, i, own, places }, a)), part.n), part.n);
      });
    }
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
