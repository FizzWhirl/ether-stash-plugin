// Scenes as a new part of the Scene index: each as its terms, numbers and words (`Draft`), then all
// of them in the part's order.

import { searchedWords } from "../stash/browse-match.ts";
import { digitsOf, idKey, ODD, shapeOf, type Shape } from "./ids.ts";
import { sortedBy, sortedById, type Changes, type PartContent, type TwinRows, type TwinSide } from "./part-write.ts";
import { AS_ITS_ITEM, DEBUTS, ITEM_ONLY, LISTED_FIELDS, LOOKS, rowOf, type ListedField } from "./row.ts";
import type { IndexSource, SceneToIndex } from "./scene-index.ts";
import { sortTitle } from "./sort-title.ts";
import { sourceOfId } from "../catalogue/scene-id.ts";
import { twinKeys } from "./twins.ts";
import { forGender, genderKept, HIGH, NUMBERS, OWN_STASH_ID_NOT, personKept, termOf, Terms, TEXTS, type Term } from "./terms.ts";

export interface Draft {
  id: string;
  released: number;
  title: string;
  words: { inTitle: string[]; elsewhere: string[]; count: number };
  terms: Term[];
  /** In order. */
  marks: Term[];
  numbers: Map<string, number>;
  /** `twinKeys`, as a part takes them. */
  twins: number[];
  names: Map<Term, [ListedField, string]>;
  /** The same for the same Scene, its marks apart. */
  sign: number;
}

const textsOf = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).map((v) => (typeof v === "object" && v !== null ? String((v as { name?: unknown }).name ?? "") : String(v ?? "")));

/** The terms of a text field's values, and that it has any. */
function textTerms(terms: Terms, field: string, value: unknown, kept: (v: string) => string = (v) => v): Term[] {
  const values = textsOf(value).filter((v) => v !== "");
  return values.length === 0 ? [] : [terms.of("any", field), ...values.map((v) => terms.of(field, kept(v)))];
}

const ownMarks: ReadonlySet<string> = new Set(ITEM_ONLY);
export const markTerms = (fields: Record<string, unknown>): Term[] => [...new Set(ITEM_ONLY.flatMap((key) => (fields[key] === undefined ? [] : textTerms(new Terms(), key, fields[key]))))].sort((a, b) => a - b);

/** `known`: the terms of the Scenes put with it. */
export function draftOf(given: SceneToIndex, known = new Terms()): Draft {
  const row = rowOf(given);
  const { fields } = row;
  const terms = new Set<Term>();
  const add = (list: Term[]) => list.forEach((t) => terms.add(t));
  const names: Draft["names"] = new Map();
  const numbers = new Map<string, number>([["added", row.added], ["index", row.length]]);
  if (row.year) numbers.set("year", row.year);
  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined || value === null || ownMarks.has(field)) continue;
    if (NUMBERS.has(field)) {
      const n = Number(value);
      if (Number.isFinite(n)) numbers.set(field, n);
    } else if (field === "stashId") {
      // Every Scene the plugin writes has its own id there, which its id finds.
      terms.add(known.of("any", field));
      if (value !== row.id) add([OWN_STASH_ID_NOT, termOf(field, String(value))]);
    } else if (TEXTS.has(field)) {
      add(textTerms(known, field, value));
      if (isListed(field)) for (const v of textsOf(value)) if (v !== "") names.set(known.of(field, v), [field, v]);
    }
  }
  for (const [given, looks] of row.looks) {
    const gender = genderKept(given);
    for (const key of LOOKS) if (looks.values[key]) add(textTerms(known, forGender(key, gender), looks.values[key], key === "featured" ? personKept : undefined));
    if (looks.debut) terms.add(known.of(forGender(DEBUTS, gender), "yes"));
    // Of a Scene the Featured Performers of all genders are its Performers; an item may say otherwise.
    if (given === AS_ITS_ITEM) add(textTerms(known, "performers", fields.performers, personKept));
  }
  if (row.saysDebuts) terms.add(known.of("any", DEBUTS));
  const inTitle = searchedWords({ title: row.title });
  const had = new Set([...inTitle, ...searchedWords({ title: "", fields: { tags: fields.tags } })]);
  // A word of a Tag is had from the Tag (`tag-words.ts`).
  const named = searchedWords({ title: "", fields: { ...fields, tags: undefined } }).filter((w) => !had.has(w));
  const count = had.size + named.length;
  let sign = termOf("title", row.title) % 0x7fffffff | 0;
  const mix = (high: number, low: number) => (sign = (sign + Math.imul(high, 0x9e3779b1) + Math.imul(low ^ (low >>> 15), 0x85ebca6b)) | 0);
  for (const t of terms) mix(Math.floor(t / HIGH), t % HIGH);
  // Each number with its field's own multiplier, so that two that trade places do not come to the same.
  const number = (field: string, v: number) => {
    const by = known.of("number", field) % HIGH | 1;
    mix(Math.imul(v % 2 ** 32, by), Math.imul(Math.floor(v / 2 ** 32) + 1, by));
  };
  for (const [field, v] of numbers) number(field, v);
  number("released", row.released);
  return { id: row.id, released: row.released, title: sortTitle(row.title), words: { inTitle, elsewhere: named, count }, terms: [...terms], marks: markTerms(fields), numbers, twins: twinKeys(row).map((key) => twinKeyOf(key, row.released)), names, sign: sign >>> 0 };
}

const isListed = (field: string): field is ListedField => (LISTED_FIELDS as readonly string[]).includes(field);

/** Twin keys by whose rows they are, in the order a part keeps them. */
export function twinRows(hashes: Uint32Array, rows: Uint16Array): TwinRows {
  const n = hashes.length;
  const sort = new Float64Array(n);
  for (let i = 0; i < n; i++) sort[i] = hashes[i]! * 65_536 + rows[i]!;
  sort.sort();
  const out = { hashes: new Uint32Array(n), rows: new Uint16Array(n) };
  for (let i = 0; i < n; i++) {
    out.hashes[i] = Math.floor(sort[i]! / 65_536);
    out.rows[i] = sort[i]! % 65_536;
  }
  return out;
}
/** A day as 16 bits, from its time in Unix seconds. */
export const dayOf = (released: number): number => Math.floor(released / 86_400) & 65_535;
/** What is kept of a twin key: 32 bits of it and the day, which is part of what it says. Two of the few million keys are the same by chance for about two Scenes. */
export const twinKeyOf = (key: string, released: number): number => parseInt(key.slice(0, 8), 16) * 65_536 + dayOf(released);
/** Whose Scene an id is, of the two a twin is of: a StashDB Scene may be only held until the walk comes to it. */
export const twinSide = (id: string): TwinSide => (sourceOfId(id) === "theporndb" ? "theporndb" : "stashdb");

function twinsOf(drafts: Draft[], side: TwinSide): TwinRows {
  const keys = drafts.flatMap((d, row) => (twinSide(d.id) === side ? d.twins.map((key) => [Math.floor(key / 65_536), row] as const) : []));
  return twinRows(Uint32Array.from(keys, (k) => k[0]), Uint16Array.from(keys, (k) => k[1]));
}
function namesOf(drafts: Draft[]): PartContent["names"] {
  const all = new Map<Term, [ListedField, string]>(drafts.flatMap((d) => [...d.names]));
  return new Map(LISTED_FIELDS.map((field) => {
    const own = [...all].filter(([, [f]]) => f === field).sort((a, b) => a[0] - b[0]);
    return [field, { terms: Float64Array.from(own, ([term]) => term), names: own.map(([, [, name]]) => name) }] as const;
  }));
}

/** The order of a part's rows: newest first, those with no date last, then by id. */
export function dateOrder(released: Float64Array, byId: Uint16Array): Uint16Array {
  const values = new Float64Array(released.length);
  for (let r = 0; r < values.length; r++) values[r] = released[r] === 0 ? 2 ** 36 : -released[r]!;
  return sortedBy(values, byId);
}
/** The rows in the order of their ids, by their new places: `order` is the old row at each. */
export function renumbered(byId: Uint16Array, order: Uint16Array): Uint16Array {
  const place = new Uint16Array(order.length);
  for (let i = 0; i < order.length; i++) place[order[i]!] = i;
  const out = new Uint16Array(byId.length);
  for (let i = 0; i < byId.length; i++) out[i] = place[byId[i]!]!;
  return out;
}

const EMPTY: Term[] = [];
/** The number of each row's set of marks, 0 being none. */
export class MarkSets {
  readonly sets: Term[][] = [EMPTY];
  private readonly at = new Map<string, number>([["", 0]]);
  of(marks: Term[]): number {
    const key = marks.join();
    let at = this.at.get(key);
    if (at === undefined) {
      this.at.set(key, (at = this.sets.length));
      this.sets.push(marks);
    }
    return at;
  }
}

function rowsBy<K>(drafts: Draft[], of: (d: Draft) => K[]): Map<K, number[]> {
  const out = new Map<K, number[]>();
  drafts.forEach((d, row) => {
    for (const key of of(d)) {
      const rows = out.get(key);
      if (rows) rows.push(row);
      else out.set(key, [row]);
    }
  });
  return out;
}

/** What a part of these Scenes holds, each id once. */
export function contentOf(source: IndexSource, given: Draft[], changes: Changes): PartContent {
  const n = given.length;
  const firstKeys = Float64Array.from(given, (d) => idKey(d.id));
  const firstById = sortedById(firstKeys, (r) => given[r]!.id);
  const order = dateOrder(Float64Array.from(given, (d) => d.released), firstById);
  const drafts = Array.from(order, (r) => given[r]!);
  const byId = renumbered(firstById, order);
  const shapes = Uint8Array.from(drafts, (d) => shapeOf(d.id));
  const low = new Uint8Array(n * 12);
  const odd = new Map<number, string>();
  drafts.forEach((d, row) => {
    const shape = shapes[row] as Shape;
    if (shape === ODD) return void odd.set(row, d.id);
    const digits = digitsOf(d.id, shape);
    for (let i = 0; i < 12; i++) low[row * 12 + i] = parseInt(digits.slice(8 + i * 2, 10 + i * 2), 16);
  });
  const fields = new Set(drafts.flatMap((d) => [...d.numbers.keys()]));
  const numbers = new Map([...fields].sort().map((f) => [f, Float64Array.from(drafts, (d) => d.numbers.get(f) ?? NaN)] as const));
  const place = new Uint16Array(n);
  byId.forEach((row, i) => (place[row] = i));
  const byTitle = Uint16Array.from([...drafts.keys()].sort((a, b) => (drafts[a]!.title < drafts[b]!.title ? -1 : drafts[a]!.title > drafts[b]!.title ? 1 : place[a]! - place[b]!)));
  const sets = new MarkSets();
  const marks = Uint16Array.from(drafts, (d) => sets.of(d.marks));

  const terms = rowsBy(drafts, (d) => d.terms);
  const termOrder = Float64Array.from(terms.keys()).sort();
  const inTitle = rowsBy(drafts, (d) => d.words.inTitle);
  const elsewhere = rowsBy(drafts, (d) => d.words.elsewhere);
  const words = [...new Set([...inTitle.keys(), ...elsewhere.keys()])].sort();
  let t = 0;
  let w = 0;
  return {
    source, n, shapes, low, odd, byId, numbers, byTitle, marks, changes,
    keys: Float64Array.from(order, (r) => firstKeys[r]!),
    released: Float64Array.from(drafts, (d) => d.released),
    signs: Uint32Array.from(drafts, (d) => d.sign),
    words: Uint16Array.from(drafts, (d) => d.words.count),
    markSets: sets.sets,
    twins: { stashdb: twinsOf(drafts, "stashdb"), theporndb: twinsOf(drafts, "theporndb") },
    names: namesOf(drafts),
    titleAt: (at) => drafts[byTitle[at]!]!.title,
    nextTerm: () => {
      if (t === termOrder.length) return null;
      const term = termOrder[t++]!;
      return { term, rows: Uint16Array.from(terms.get(term)!) };
    },
    nextWord: () => {
      if (w === words.length) return null;
      const word = words[w++]!;
      return { word, inTitle: Uint16Array.from(inTitle.get(word) ?? []), elsewhere: Uint16Array.from(elsewhere.get(word) ?? []), full: false };
    },
  };
}
