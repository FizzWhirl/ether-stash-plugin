// A part of the Scene index, written: up to 65,536 rows of one source, with everything a list asks
// of them. A part is never changed. What later parts say of its rows (gone, or marked anew) is
// kept in those (`Changes`), until the part is written again without them.
//
// Rows are numbered newest first by release date, those with no date last, then by id: the order
// lists are asked for most is the rows' own. Its sections:
//   - ids: the first four bytes, the other twelve, and the rows in the order of the ids;
//   - number fields: a column by row, and the rows in the order of the number (then of the id), with
//     bitmaps at some of its numbers (`Steps`), so a range is two bitmaps and a few hundred rows;
//   - terms (`terms.ts`): each one's rows, a list or a bitmap (`rows.ts`), found by the term's number;
//   - words, in order, each with the rows that have it in the title, and those that have it only in
//     another name. Not those that have it in a Tag: the Tag's own rows say so, and which Tags have a
//     word is known from their names (`tag-words.ts`). For a word of many Tags they are all there (`full`);
//   - titles in order, as the key they are sorted by, and each row's place among them.
// `part.ts` reads it.

import type { Host } from "../host.ts";
import { FileWriter, jsonBytes, writeColumn, type BlobRef, type ColumnAt } from "./bytes.ts";
import { digitsOf, ODD, shapeOf, SPAN } from "./ids.ts";
import { Bytes } from "./letters.ts";
import { isDense, listed, NONE, union, countRows, wordsFor } from "./rows.ts";
import type { IndexSource, ListedField } from "./scene-index.ts";
import type { TagWords } from "./tag-words.ts";
import { titleNumber } from "./sort-title.ts";
import { HIGH, LISTED_SPAN, type Term } from "./terms.ts";
import { LISTED_FIELDS } from "./row.ts";
import { utf8Encode } from "../sources/bytes.ts";

export const PART_ROWS = 65_536;
/** Terms a step of the list the terms are searched by, words a block, and titles a block. */
export const TERM_STEP = 128;
export const WORD_BLOCK = 32;
export const TITLE_BLOCK = 32;
export const NAME_BLOCK = 256;
export const ID_BYTES = 17;

/** A term's record: the upper half of its number, the lower with how many rows it has, and its rows or where they are. */
export const TERM_WORDS = 3;
export const COUNT_BITS = 2048;
/** More rows than the record can say: the count is before them. */
export const LONG = 2046;
export const BITMAP = 2047;
/** Every row has it: nothing is kept. */
export const EVERY = 0;

/** What a part says of rows in older parts: which are gone, and which have other marks now. By part, rows in order. */
export interface Changes {
  gone: Map<number, Uint16Array>;
  marked: Map<number, MarkedRow[]>;
}
/** `at`: the revision that said so; the newest holds. */
export interface MarkedRow {
  row: number;
  at: number;
  marks: Term[];
}
export const noChanges = (): Changes => ({ gone: new Map(), marked: new Map() });
export const countChanges = (c: Changes): number => [...c.gone.values(), ...c.marked.values()].reduce((n, rows) => n + rows.length, 0);

/** The rows of one term or word as they come: `rows` is only good until the next. */
export interface TermRows {
  term: Term;
  rows: Uint16Array;
}
export interface WordRows {
  word: string;
  inTitle: Uint16Array;
  elsewhere: Uint16Array;
  /** `elsewhere` has the rows of some part's Tags with the word already, so it is to have all of them. */
  full: boolean;
}

/** What a part is written from. Its rows are in the part's order already. */
export interface PartContent {
  source: IndexSource;
  n: number;
  /** `idKey` of each row, its shape, and the twelve bytes after the first four. */
  keys: Float64Array;
  shapes: Uint8Array;
  low: Uint8Array;
  odd: Map<number, string>;
  /** The rows in the order of their ids. */
  byId: Uint16Array;
  released: Float64Array;
  /** Tells a Scene that has not changed: of everything of a row but its marks. */
  signs: Uint32Array;
  words: Uint16Array;
  /** Each row's place in `markSets`. */
  marks: Uint16Array;
  markSets: Term[][];
  /** The number fields, with `year`, `added` and `index` among them; NaN for a row without. */
  numbers: Map<string, Float64Array>;
  /** The rows in the order of their titles, and the key of the title at a place, asked in order. */
  byTitle: Uint16Array;
  titleAt(place: number): string;
  /** Every term but the marks', in order; null after the last. */
  nextTerm(): TermRows | null;
  nextWord(): WordRows | null;
  /** The keys of ThePornDB's rows and of StashDB's (`twins.ts`), by whose row it is. */
  twins: Record<TwinSide, TwinRows>;
  /** The values of the listed fields as they are written, in the order of their terms. */
  names: Map<ListedField, Names>;
  /** Every Tag the index knows, by the words of its name; not needed of a part too small to have any word's Tags in it. */
  tags?: TagWords;
  changes: Changes;
}

export const TWIN_SIDES = ["stashdb", "theporndb"] as const;
export type TwinSide = (typeof TWIN_SIDES)[number];
/** Rows' twin keys: 32 bits of each, in order, and the row, whose day is the rest of the key. */
export interface TwinRows {
  hashes: Uint32Array;
  rows: Uint16Array;
}
export interface Names {
  terms: Float64Array;
  names: string[];
}

/** A number field in a part's head. */
export interface NumberAt {
  /** How many rows have it. */
  count: number;
  /** The number by row, or, when few rows have one, by place in `order`. */
  column: ColumnAt;
  byRow: boolean;
  /** The rows that have it, by number, then id. */
  order: number;
  steps: Steps;
}
/**
 * Some of a field's numbers in order, each with how many rows have a smaller one, and the bitmap of
 * the rows with it or a larger one (0: none kept). `every`: no number of the field is left out.
 */
export interface Steps {
  at: [number: number, before: number, bitmap: number][];
  every: boolean;
}

export interface PartHead {
  v: 1;
  source: IndexSource;
  n: number;
  blobs: BlobRef[];
  size: number;
  /** Where each kind of id starts in the order of the ids: UUIDs, `local-`, `tpdb-`. */
  zones: number[];
  shapes: ColumnAt;
  odd: [row: number, id: string][];
  high: number;
  low: number;
  byId: number;
  released: ColumnAt;
  /** Rows with a date: those before this one. */
  dated: number;
  signs: number;
  words: NumberAt;
  marks: ColumnAt;
  markSets: Term[][];
  numbers: Record<string, NumberAt>;
  /** Fields that follow from another in every row: `lengthMinutes` and `index` from `duration`, `year` from the date. */
  follows: string[];
  /** `numbers`: `titleNumber` of the first title of each block. */
  titles: { order: number; place: number; keys: number; starts: number; numbers: number; blocks: number };
  terms: { count: number; list: number; steps: number; rows: number };
  vocabulary: { blocks: number; firsts: number; firstsSize: number; starts: number; data: number };
  twins: Record<TwinSide, { count: number; hashes: number; rows: number }>;
  /** By listed field, in blocks of `NAME_BLOCK`, each a JSON list; or, of ids alone, each its shape and 16 bytes. */
  names: Partial<Record<ListedField, { count: number; terms: number; starts: number; data: number; ids: boolean }>>;
  gone: [part: number, count: number][];
  goneRows: number;
  marked: [part: number, count: number][];
  markedRows: number;
  markedAt: number;
  markedSet: number;
  changedSets: Term[][];
}

/** Where a part is: its head's blob, place and length. */
export type HeadRef = [blob: BlobRef, offset: number, length: number];

/** Rows of a field in the order of a number: `value * 65536 + place by id`, sorted natively. */
export function sortedBy(values: Float64Array, byId: Uint16Array): Uint16Array {
  const n = byId.length;
  const keys = new Float64Array(n);
  let count = 0;
  let whole = true;
  for (let place = 0; place < n; place++) {
    const v = values[byId[place]!]!;
    if (v !== v) continue;
    if (whole && !Number.isSafeInteger(v * 65_536)) whole = false;
    keys[count++] = v * 65_536 + place;
  }
  const out = new Uint16Array(count);
  if (!whole) {
    const rows = [...byId].filter((r) => !Number.isNaN(values[r]!));
    out.set(rows.sort((a, b) => values[a]! - values[b]!));
    return out;
  }
  const own = keys.subarray(0, count).sort();
  for (let i = 0; i < count; i++) {
    const k = own[i]!;
    out[i] = byId[k - Math.floor(k / 65_536) * 65_536]!;
  }
  return out;
}

/** The rows of a part in the order of their ids: by `idKey`, and by the text of those with one key. */
export function sortedById(keys: Float64Array, idAt: (row: number) => string): Uint16Array {
  const n = keys.length;
  const sort = new Float64Array(n);
  for (let r = 0; r < n; r++) sort[r] = keys[r]! * 65_536 + r;
  sort.sort();
  const out = new Uint16Array(n);
  for (let i = 0; i < n; i++) out[i] = sort[i]! % 65_536;
  for (let i = 1, from = 0; i <= n; i++) {
    if (i < n && keys[out[i]!] === keys[out[from]!]) continue;
    if (i - from > 1) out.set([...out.subarray(from, i)].map((r) => [idAt(r), r] as const).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, r]) => r), from);
    from = i;
  }
  return out;
}

/** The rows of terms and words, one after another. Places are counted in rows (two bytes). */
class RowLists {
  private readonly file: FileWriter;
  private buffer = new Uint16Array(32_768);
  private used = 0;
  private done = 0;
  private readonly n: number;
  constructor(file: FileWriter, n: number) {
    this.file = file;
    this.n = n;
  }
  get at(): number {
    return this.done + this.used;
  }
  private async room(more: number): Promise<void> {
    if (this.used + more <= this.buffer.length) return;
    await this.flush();
    if (more > this.buffer.length) this.buffer = new Uint16Array(more);
  }
  async flush(): Promise<void> {
    await this.file.write(this.buffer.subarray(0, this.used));
    this.done += this.used;
    this.used = 0;
  }
  /** Room for a list this long is a place whose bytes any typed array can start at. */
  private even(): void {
    if (this.at % 2 === 1) this.buffer[this.used++] = 0;
  }
  async list(rows: Uint16Array, counted = false): Promise<number> {
    await this.room(rows.length + 3);
    if (counted) {
      this.even();
      this.buffer[this.used++] = rows.length & 65_535;
      this.buffer[this.used++] = rows.length >>> 16;
    }
    const at = this.at;
    this.buffer.set(rows, this.used);
    this.used += rows.length;
    return at;
  }
  private readonly known = new Map<number, number>();
  /** `list`, or the place of the same one before: a Performer's rows are those of its name and of its id. */
  async shared(rows: Uint16Array): Promise<number> {
    let a = rows.length;
    let b = 0x9e3779b1;
    for (let i = 0; i < rows.length; i++) {
      a = Math.imul(a ^ rows[i]!, 16777619);
      b = Math.imul(b + rows[i]!, 0x5bd1e995) ^ (b >>> 15);
    }
    const key = (a >>> 0) * 2 ** 21 + (b >>> 11);
    let at = this.known.get(key);
    if (at === undefined) this.known.set(key, (at = await this.list(rows)));
    return at;
  }
  async bitmap(rows: Uint16Array, counted = false): Promise<number> {
    const size = wordsFor(this.n) * 2;
    await this.room(size + 3);
    this.even();
    if (counted) {
      this.buffer[this.used++] = rows.length & 65_535;
      this.buffer[this.used++] = rows.length >>> 16;
    }
    const at = this.at;
    const from = this.used;
    const b = this.buffer;
    b.fill(0, from, from + size);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      b[from + (r >>> 4)]! |= 1 << (r & 15);
    }
    this.used += size;
    return at;
  }
}

/** Lengths are asked by whole minutes. */
const LENGTH_STEP = 60;
/** A word of more Tags than this has their rows itself. */
const FEW_TAGS = 4;
const TAG_TERMS = LISTED_FIELDS.indexOf("tags") * LISTED_SPAN;
/** A field with at most this many numbers has them all in its steps. */
const FEW_NUMBERS = 130;
const FEW_ROWS = 4096;
const UNASKED: ReadonlySet<string> = new Set(["added", "year", "index"]);

async function writeNumber(file: FileWriter, field: string, values: Float64Array, byId: Uint16Array): Promise<NumberAt | null> {
  const n = byId.length;
  const order = sortedBy(values, byId);
  const count = order.length;
  if (count === 0) return null;
  const byRow = isDense(count, n * 2);
  let column: ColumnAt;
  if (byRow) column = await writeColumn(file, values, n, count < n);
  else {
    const own = new Float64Array(count);
    for (let i = 0; i < count; i++) own[i] = values[order[i]!]!;
    // Never 0 there, so that it can be spread into a column by row in which 0 is none.
    column = await writeColumn(file, own, count, true);
  }
  const at = await file.align();
  await file.write(order);
  const steps: Steps = { at: [], every: true };
  // In a small part the numbers themselves are looked through.
  if (UNASKED.has(field) || (n < FEW_ROWS && field !== "words")) return { count, column, byRow, order: at, steps: { at: [], every: false } };
  // The first place of each number, or of each minute's lengths.
  let last = NaN;
  for (let i = 0; i < count; i++) {
    const v = values[order[i]!]!;
    if (v === last) continue;
    last = v;
    steps.at.push([v, i, 0]);
  }
  // Each number of words is asked for by itself.
  if (field === "words") return { count, column, byRow, order: at, steps };
  if (steps.at.length > FEW_NUMBERS) {
    const all = steps.at;
    steps.every = false;
    steps.at = [];
    let next = -Infinity;
    for (const [v, before] of all) {
      if (v < next || steps.at.length >= FEW_NUMBERS) continue;
      const step = Math.floor(v / LENGTH_STEP) * LENGTH_STEP;
      // No number is between a step and the first that is over it, so the step itself can be asked.
      steps.at.push([v % LENGTH_STEP === 0 || steps.at.length === 0 ? v : step, before, 0]);
      next = step + LENGTH_STEP;
    }
  }
  if (!isDense(count, n)) return { count, column, byRow, order: at, steps };
  // A bitmap where enough rows lie between it and the last one kept; from the largest number down.
  const bits = new Uint32Array(wordsFor(n));
  let set = count;
  let kept = count;
  for (let s = steps.at.length - 1; s >= 0; s--) {
    const step = steps.at[s]!;
    const before = step[1];
    if (kept - before < n / 20 && s > 0) continue;
    if (s === 0 && count === n) break;
    for (; set > before; ) {
      const r = order[--set]!;
      bits[r >>> 5]! |= 1 << (r & 31);
    }
    kept = before;
    step[2] = await file.align();
    await file.write(bits);
  }
  return { count, column, byRow, order: at, steps };
}

const same = (a: Float64Array | undefined, of: (row: number) => number, n: number): boolean => {
  for (let r = 0; r < n; r++) if (!Object.is(a ? a[r] : NaN, of(r))) return false;
  return true;
};
export const yearOf = (released: number): number => (released === 0 ? NaN : new Date(released * 1000).getUTCFullYear());

/** Writes a part. `made` is told of each blob as it is stored; the part is not the index's until its head is in the list of parts. */
export async function writePart(host: Host, c: PartContent, made: (ref: BlobRef) => Promise<void> = async () => {}): Promise<{ head: HeadRef; bytes: number }> {
  const { n } = c;
  const file = new FileWriter(host, made);
  const put = async (data: ArrayBufferView): Promise<number> => {
    const at = await file.align();
    await file.write(data);
    return at;
  };
  // Asked of every list, so together at the start.
  const released = await writeColumn(file, c.released);
  let dated = n;
  while (dated > 0 && c.released[dated - 1] === 0) dated--;
  const high = new Uint32Array(n);
  for (let r = 0; r < n; r++) high[r] = c.keys[r]! % SPAN;
  const zones = [0, 0, 0, n];
  for (let i = 0; i < n; i++) {
    const r = c.byId[i]!;
    const zone = Math.floor(c.keys[r]! / SPAN);
    if (zone === 0) zones[1] = i + 1;
    if (zone <= 1) zones[2] = i + 1;
  }
  const head: PartHead = {
    v: 1, source: c.source, n, blobs: [], size: 0,
    zones, shapes: await writeColumn(file, c.shapes), odd: [...c.odd].filter(([r]) => c.shapes[r] === ODD),
    high: await put(high), low: await put(c.low), byId: await put(c.byId),
    released, dated, signs: await put(c.signs), words: (await writeNumber(file, "words", Float64Array.from(c.words), c.byId)) ?? { count: 0, column: [0, 0, 0, 0, 1], byRow: true, order: 0, steps: { at: [], every: true } },
    marks: await writeColumn(file, c.marks), markSets: c.markSets,
    numbers: {}, follows: [],
    titles: { order: await put(c.byTitle), place: 0, keys: 0, starts: 0, numbers: 0, blocks: 0 },
    terms: { count: 0, list: 0, steps: 0, rows: 0 },
    vocabulary: { blocks: 0, firsts: 0, firstsSize: 0, starts: 0, data: 0 },
    twins: { stashdb: { count: 0, hashes: 0, rows: 0 }, theporndb: { count: 0, hashes: 0, rows: 0 } }, names: {},
    gone: [], goneRows: 0, marked: [], markedRows: 0, markedAt: 0, markedSet: 0, changedSets: [],
  };
  await writeNumbers(file, c, head);
  await writeTitles(c, head, put);
  await writeTerms(file, c, head, put);
  await writeTwins(c, head, put);
  await writeNames(c, head, put);
  await writeChanges(c.changes, head, put);
  // The head names the body's blobs, so it is one of its own; but for a body that fills none, which it is put after.
  if (file.isShort) {
    const at = await file.align();
    head.size = at;
    const json = jsonBytes(head);
    await file.write(json);
    const { blobs: [blob], size } = await file.end();
    return { head: [blob!, at, json.length], bytes: size };
  }
  const { blobs, size } = await file.end();
  Object.assign(head, { blobs, size });
  const own = new FileWriter(host, made);
  await own.write(jsonBytes(head));
  const { blobs: [blob], size: length } = await own.end();
  return { head: [blob!, 0, length], bytes: size + length };
}

async function writeTwins(c: PartContent, head: PartHead, put: (data: ArrayBufferView) => Promise<number>): Promise<void> {
  for (const side of TWIN_SIDES) {
    const { hashes, rows } = c.twins[side];
    head.twins[side] = { count: rows.length, hashes: await put(hashes), rows: await put(rows) };
  }
}

async function writeNames(c: PartContent, head: PartHead, put: (data: ArrayBufferView) => Promise<number>): Promise<void> {
  for (const [field, { terms, names }] of c.names) {
    if (names.length === 0) continue;
    const data = new Bytes();
    const starts: number[] = [];
    const ids = field === "performerIds" && names.every((id) => shapeOf(id) !== ODD);
    for (let i = 0; i < names.length; i += NAME_BLOCK) {
      starts.push(data.size);
      const own = names.slice(i, i + NAME_BLOCK);
      if (ids) own.forEach((id) => data.add(idBytes(id)));
      else data.add(jsonBytes(own));
    }
    starts.push(data.size);
    head.names[field] = { count: names.length, terms: await put(terms), starts: await put(Uint32Array.from(starts)), data: await put(data.data.subarray(0, data.size)), ids };
  }
}

/** An id's shape and its 16 bytes. */
function idBytes(id: string): Uint8Array {
  const shape = shapeOf(id);
  const digits = digitsOf(id, shape);
  return Uint8Array.from({ length: ID_BYTES }, (_, i) => (i === 0 ? shape : parseInt(digits.slice(i * 2 - 2, i * 2), 16)));
}

async function writeNumbers(file: FileWriter, c: PartContent, head: PartHead): Promise<void> {
  const { n, numbers } = c;
  const length = numbers.get("duration");
  const follow: Record<string, (row: number) => number> = {
    lengthMinutes: (r) => (length ? Math.floor(length[r]! / 60) : NaN),
    index: (r) => (length ? length[r]! || 0 : 0),
    year: (r) => yearOf(c.released[r]!),
  };
  for (const [field, values] of numbers) {
    const of = follow[field];
    if (of && same(values, of, n)) {
      head.follows.push(field);
      continue;
    }
    const at = await writeNumber(file, field, values, c.byId);
    if (at) head.numbers[field] = at;
  }
}

async function writeTitles(c: PartContent, head: PartHead, put: (data: ArrayBufferView) => Promise<number>): Promise<void> {
  const place = new Uint16Array(c.n);
  const starts: number[] = [];
  const numbers: number[] = [];
  const keys = new Bytes();
  let before = "";
  for (let i = 0; i < c.n; i++) {
    place[c.byTitle[i]!] = i;
    const key = c.titleAt(i);
    if (i % TITLE_BLOCK === 0) {
      starts.push(keys.size);
      numbers.push(titleNumber(key));
      before = "";
    }
    keys.text(key, before);
    before = key;
  }
  starts.push(keys.size);
  head.titles = { order: head.titles.order, place: await put(place), keys: await put(keys.data.subarray(0, keys.size)), starts: await put(Uint32Array.from(starts)), numbers: await put(Float64Array.from(numbers)), blocks: numbers.length };
}

async function writeTerms(file: FileWriter, c: PartContent, head: PartHead, put: (data: ArrayBufferView) => Promise<number>): Promise<void> {
  const { n } = c;
  const rowsAt = await file.align();
  const lists = new RowLists(file, n);
  let list = new Uint32Array(1024 * TERM_WORDS);
  let count = 0;
  const steps: number[] = [];
  const add = async ({ term, rows }: TermRows): Promise<void> => {
    const many = rows.length;
    if (many === 0) return;
    let code = many;
    let at = 0;
    if (many === n) code = EVERY;
    else if (many === 1) at = rows[0]!;
    else if (many === 2) at = rows[0]! + rows[1]! * 65_536;
    else if (isDense(many, n)) {
      code = BITMAP;
      at = await lists.bitmap(rows, true);
    } else if (many >= LONG) {
      code = LONG;
      at = await lists.list(rows, true);
    } else at = await lists.shared(rows);
    const o = count * TERM_WORDS;
    if (o === list.length) {
      const larger = new Uint32Array(list.length * 2);
      larger.set(list);
      list = larger;
    }
    const high = Math.floor(term / HIGH);
    if (count % TERM_STEP === 0) steps.push(high);
    list[o] = high;
    list[o + 1] = (term - high * HIGH) * COUNT_BITS + code;
    list[o + 2] = at;
    count++;
  };
  /** The rows of the Tags, for the words that are to have them. */
  const tagRows = new Map<Term, Uint16Array>();
  const isTag = (term: Term): boolean => term >= TAG_TERMS && term < TAG_TERMS + LISTED_SPAN;
  const marks = markRows(c);
  let m = 0;
  for (let next = c.nextTerm(); next; next = c.nextTerm()) {
    while (m < marks.length && marks[m]!.term < next.term) await add(marks[m++]!);
    await add(next);
    if (c.tags && isTag(next.term)) tagRows.set(next.term, next.rows.slice());
  }
  while (m < marks.length) await add(marks[m++]!);

  const data = new Bytes();
  const starts: number[] = [];
  const firsts: string[] = [];
  let before = "";
  let words = 0;
  const nextWord = withTagged(c);
  for (let next = nextWord(); next; next = nextWord()) {
    const tags = c.tags?.of(next.word) ?? [];
    const full = next.full || (n >= FEW_ROWS && tags.length > FEW_TAGS);
    let elsewhere = next.elsewhere;
    if (full) {
      const all = union([elsewhere, ...tags.map((t) => tagRows.get(t) ?? NONE)], n);
      elsewhere = listed(all, countRows(all, n), n);
    }
    if (next.inTitle.length + elsewhere.length === 0) continue;
    if (words % WORD_BLOCK === 0) {
      starts.push(data.size, lists.at);
      firsts.push(next.word);
      before = "";
    }
    words++;
    data.text(next.word, before);
    before = next.word;
    data.number(next.inTitle.length);
    data.number(elsewhere.length * 2 + (full ? 1 : 0));
    for (const rows of [next.inTitle, elsewhere]) {
      if (rows.length <= 2) {
        data.room(4);
        for (let i = 0; i < rows.length; i++) {
          data.data[data.size++] = rows[i]! & 255;
          data.data[data.size++] = rows[i]! >>> 8;
        }
      } else if (isDense(rows.length, n)) await lists.bitmap(rows);
      else await lists.list(rows);
    }
  }
  starts.push(data.size, lists.at);
  await lists.flush();
  head.terms = { count, rows: rowsAt, list: await put(list.subarray(0, count * TERM_WORDS)), steps: await put(Uint32Array.from(steps)) };
  const text = utf8Encode(firsts.join("\n"));
  head.vocabulary = { blocks: firsts.length, firsts: await put(text), firstsSize: text.length, starts: await put(Uint32Array.from(starts)), data: await put(data.data.subarray(0, data.size)) };
}

/** A part's words, and with them those of many Tags that no other name has. */
function withTagged(c: PartContent): () => WordRows | null {
  const tagged = c.tags && c.n >= FEW_ROWS ? c.tags.ofMany(FEW_TAGS) : [];
  if (tagged.length === 0) return c.nextWord;
  let at = 0;
  // Asked only once the one before is done with: its rows are good until then.
  let own: WordRows | null | undefined;
  return () => {
    if (own === undefined) own = c.nextWord();
    if (at < tagged.length && (!own || tagged[at]! < own.word)) return { word: tagged[at++]!, inTitle: NONE, elsewhere: NONE, full: false };
    if (own && tagged[at] === own.word) at++;
    const given = own;
    if (given) own = undefined;
    return given;
  };
}

/** The marks' terms, from each row's set of them. */
function markRows(c: PartContent): TermRows[] {
  const rows = new Map<Term, number[]>();
  if (c.markSets.length > 1) {
    for (let r = 0; r < c.n; r++) {
      for (const term of c.markSets[c.marks[r]!]!) {
        const have = rows.get(term);
        if (have) have.push(r);
        else rows.set(term, [r]);
      }
    }
  }
  return [...rows].sort((a, b) => a[0] - b[0]).map(([term, list]) => ({ term, rows: Uint16Array.from(list) }));
}

async function writeChanges(changes: Changes, head: PartHead, put: (data: ArrayBufferView) => Promise<number>): Promise<void> {
  const gone = [...changes.gone].filter(([, rows]) => rows.length > 0);
  if (gone.length > 0) {
    head.gone = gone.map(([part, rows]) => [part, rows.length]);
    const all = new Uint16Array(gone.reduce((n, [, rows]) => n + rows.length, 0));
    let at = 0;
    for (const [, rows] of gone) {
      all.set(rows, at);
      at += rows.length;
    }
    head.goneRows = await put(all);
  }
  const marked = [...changes.marked].filter(([, rows]) => rows.length > 0);
  if (marked.length > 0) {
    const all = marked.flatMap(([, rows]) => rows);
    const sets = new Map<string, number>();
    const set = all.map(({ marks }) => {
      const key = marks.join();
      if (!sets.has(key)) {
        sets.set(key, sets.size);
        head.changedSets.push(marks);
      }
      return sets.get(key)!;
    });
    head.marked = marked.map(([part, rows]) => [part, rows.length]);
    head.markedRows = await put(Uint16Array.from(all, (m) => m.row));
    head.markedAt = await put(Uint32Array.from(all, (m) => m.at));
    head.markedSet = await put(Uint16Array.from(set));
  }
}
