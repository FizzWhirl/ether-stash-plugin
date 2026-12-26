// A part of the Scene index, read (`part-write.ts` says what it holds): its head once an instance,
// a column or a list when it is asked. What later parts say of its rows is the state's to know
// (`state.ts`): here a row is there and has the marks it was written with, unless `marked` says else.

import type { Host } from "../host.ts";
import { FileReader, readColumn, textOf, type Column } from "./bytes.ts";
import { idKey, idOfBytes, ODD, SPAN, type Shape } from "./ids.ts";
import { BITMAP, COUNT_BITS, EVERY, LONG, NAME_BLOCK, TERM_STEP, TERM_WORDS, TITLE_BLOCK, type Changes, type HeadRef, type MarkedRow, type Names, type NumberAt, type PartHead, type TwinRows, type TwinSide } from "./part-write.ts";
import { ALL, both, isDense, NONE, span, union, wordsFor, type Rows } from "./rows.ts";
import type { ListedField } from "./scene-index.ts";
import { HIGH, type Term } from "./terms.ts";

/** A term's record in a part. */
interface Found {
  code: number;
  at: number;
}

/** The numbers of one field, by row. */
export type NumberOf = (row: number) => number;

export class Part {
  readonly head: PartHead;
  readonly n: number;
  private readonly file: FileReader;
  private steps?: Uint32Array;
  private firsts?: { words: string[]; starts: Uint32Array };
  private changed?: Changes;
  /** The terms any set of marks here has: of them alone can a later mark change the rows. */
  private readonly markTerms: Set<Term>;

  constructor(host: Host, [blob, offset, length]: HeadRef) {
    this.head = JSON.parse(textOf(new FileReader(host, { blobs: [blob], size: length }).read(offset, length))) as PartHead;
    this.n = this.head.n;
    const blobs = this.head.blobs.length > 0 ? this.head.blobs : [blob];
    this.file = new FileReader(host, { blobs, size: this.head.size });
    this.markTerms = new Set(this.head.markSets.flat());
  }

  bytes(offset: number, length: number): Uint8Array {
    return this.file.read(offset, length);
  }
  shorts(offset: number, count: number): Uint16Array {
    return new Uint16Array(this.file.read(offset, count * 2).buffer as ArrayBuffer);
  }
  ints(offset: number, count: number): Uint32Array {
    return new Uint32Array(this.file.read(offset, count * 4).buffer as ArrayBuffer);
  }

  // ---- terms ----

  private find(term: Term): Found | null {
    const { count, list, steps } = this.head.terms;
    if (count === 0) return null;
    const firsts = (this.steps ??= this.ints(steps, Math.ceil(count / TERM_STEP)));
    const high = Math.floor(term / HIGH);
    const low = term - high * HIGH;
    // The last step not after it. Two terms with one upper half can lie on either side of a step.
    let lo = 0;
    let hi = firsts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (firsts[mid]! <= high) lo = mid + 1;
      else hi = mid;
    }
    for (let s = lo - 1; s >= 0; s--) {
      const from = s * TERM_STEP;
      const own = Math.min(TERM_STEP, count - from);
      const recs = this.ints(list + from * TERM_WORDS * 4, own * TERM_WORDS);
      let a = 0;
      let b = own;
      while (a < b) {
        const mid = (a + b) >>> 1;
        if (recs[mid * TERM_WORDS]! < high) a = mid + 1;
        else b = mid;
      }
      for (; a < own && recs[a * TERM_WORDS] === high; a++) {
        const second = recs[a * TERM_WORDS + 1]!;
        if (Math.floor(second / COUNT_BITS) === low) return { code: second % COUNT_BITS, at: recs[a * TERM_WORDS + 2]! };
      }
      if (firsts[s] !== high) return null;
    }
    return null;
  }
  private listOf({ code, at }: Found): Rows {
    if (code === EVERY) return ALL;
    if (code === 1) return Uint16Array.of(at);
    if (code === 2) return Uint16Array.of(at & 65_535, at >>> 16);
    const place = this.head.terms.rows + at * 2;
    if (code === BITMAP) return this.ints(place, wordsFor(this.n));
    return this.shorts(place, code === LONG ? this.ints(place - 4, 1)[0]! : code);
  }
  /** The rows with a term, of what the part itself says. */
  term(term: Term): Rows {
    const found = this.find(term);
    return found ? this.listOf(found) : NONE;
  }
  /** How many rows have a term, without reading them. */
  termCount(term: Term): number {
    const found = this.find(term);
    if (!found) return 0;
    if (found.code === EVERY) return this.n;
    return found.code < LONG ? found.code : this.ints(this.head.terms.rows + found.at * 2 - 4, 1)[0]!;
  }
  /** Of the terms from `lo` to `hi`, how many of some rows have each (`has`: their bits, null for every row): `found` for each that has any. */
  countTerms(lo: number, hi: number, has: Uint32Array | null, count: number, found: (term: Term, count: number) => void): void {
    const { count: all, list, steps, rows } = this.head.terms;
    if (all === 0) return;
    const firsts = (this.steps ??= this.ints(steps, Math.ceil(all / TERM_STEP)));
    const from = Math.max(0, lowerBound(firsts, Math.floor(lo / HIGH)) - 1) * TERM_STEP;
    const to = Math.min(all, lowerBound(firsts, Math.floor((hi - 1) / HIGH) + 1) * TERM_STEP);
    const recs = this.ints(list + from * TERM_WORDS * 4, (to - from) * TERM_WORDS);
    // The rows of terms in order are in order too, so one read has those of many.
    const lists = new RowWindow(this, rows);
    const one = (r: number): number => (has ? (has[r >>> 5]! >>> (r & 31)) & 1 : 1);
    for (let i = 0; i < recs.length; i += TERM_WORDS) {
      const second = recs[i + 1]!;
      const term = recs[i]! * HIGH + Math.floor(second / COUNT_BITS);
      if (term < lo || term >= hi) continue;
      const code = second % COUNT_BITS;
      const at = recs[i + 2]!;
      let n = 0;
      if (code === EVERY) n = count;
      else if (code === 1) n = one(at);
      else if (code === 2) n = one(at & 65_535) + one(at >>> 16);
      else {
        const many = code < LONG ? code : lists.long(at);
        if (!has) n = many;
        else if (code === BITMAP) n = both([has, lists.bits(at, wordsFor(this.n))], [], this.n).count;
        else {
          const own = lists.get(at, many);
          for (let k = 0; k < many; k++) {
            const r = own[k]!;
            n += (has[r >>> 5]! >>> (r & 31)) & 1;
          }
        }
      }
      if (n > 0) found(term, n);
    }
  }
  mayBeMarked(term: Term): boolean {
    return this.markTerms.has(term);
  }

  // ---- words ----

  /** The rows with a word, or with one that starts so: in the title, and anywhere. */
  word(word: string, starts: boolean): { inTitle: Rows; anywhere: Rows } {
    const v = this.head.vocabulary;
    if (v.blocks === 0) return { inTitle: NONE, anywhere: NONE };
    const { words, starts: at } = (this.firsts ??= { words: textOf(this.bytes(v.firsts, v.firstsSize)).split("\n"), starts: this.ints(v.starts, (v.blocks + 1) * 2) });
    let lo = 0;
    let hi = words.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (words[mid]! <= word) lo = mid + 1;
      else hi = mid;
    }
    const inTitle: Rows[] = [];
    const elsewhere: Rows[] = [];
    for (let b = Math.max(0, lo - 1); b < v.blocks; b++) {
      const reader = new WordBlock(this, this.bytes(v.data + at[b * 2]!, at[b * 2 + 2]! - at[b * 2]!), at[b * 2 + 1]!);
      while (reader.next()) {
        if (reader.word < word) continue;
        if (reader.word !== word && !(starts && reader.word.startsWith(word))) return this.found(inTitle, elsewhere);
        inTitle.push(reader.rows(0));
        elsewhere.push(reader.rows(1));
      }
    }
    return this.found(inTitle, elsewhere);
  }
  private found(inTitle: Rows[], elsewhere: Rows[]): { inTitle: Rows; anywhere: Rows } {
    const title = union(inTitle, this.n);
    return { inTitle: title, anywhere: union([title, ...elsewhere], this.n) };
  }

  // ---- numbers ----

  /** A field's column by row, all of it: NaN for a row without the number. */
  numbers(field: string): NumberOf {
    const { head } = this;
    if (field === "released") return byRow(readColumn(this.file, head.released), false);
    if (field === "words") return byRow(readColumn(this.file, head.words), false);
    if (head.follows.includes(field)) {
      if (field === "lengthMinutes") {
        const length = this.numbers("duration");
        return (r) => Math.floor(length(r) / 60);
      }
      if (field === "index") {
        const length = this.numbers("duration");
        return (r) => length(r) || 0;
      }
    }
    const at = head.numbers[field];
    if (!at) return () => (field === "index" ? 0 : NaN);
    const column = readColumn(this.file, at.column);
    if (at.byRow) return byRow(column, at.count < this.n);
    const order = this.shorts(at.order, at.count);
    const own = new Map<number, number>();
    for (let i = 0; i < order.length; i++) own.set(order[i]!, column.raw[i]! * column.unit + column.base);
    return (r) => own.get(r) ?? NaN;
  }
  /** The field whose numbers a field's follow from, and how. */
  numberAt(field: string): { at: NumberAt | undefined; seconds: number } {
    const follows = this.head.follows.includes(field) && field !== "year";
    return { at: this.head.numbers[follows ? "duration" : field], seconds: follows && field === "lengthMinutes" ? 60 : 1 };
  }
  /** The rows in the order of a field's number (then of the id), those `from` to `to`. */
  order(at: NumberAt, from: number, to: number): Uint16Array {
    return this.shorts(at.order + from * 2, to - from);
  }
  /** The rows with a number of a field from `lo` to `hi`, both ends in. */
  range(field: string, lo: number, hi: number): Rows {
    const { at, seconds } = this.numberAt(field);
    if (!at || lo > hi) return NONE;
    const [from, to] = seconds === 1 ? [lo, hi + 1] : [lo * seconds, (hi + 1) * seconds];
    const n = this.n;
    const a = this.before(at, from);
    const b = this.before(at, to);
    if (b <= a) return NONE;
    if (b - a === n) return ALL;
    if (!isDense(b - a, n)) return this.order(at, a, b).sort();
    const over = this.fromPlace(at, a);
    return b === at.count ? over : both([over], [this.fromPlace(at, b)], n).rows;
  }
  /** How many rows have a smaller number than `v`. */
  private before(at: NumberAt, v: number): number {
    if (v === Infinity) return at.count;
    const steps = at.steps.at;
    let lo = 0;
    let hi = steps.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (steps[mid]![0] < v) lo = mid + 1;
      else hi = mid;
    }
    const next = steps[lo]?.[1] ?? at.count;
    if (at.steps.every || steps[lo]?.[0] === v || (lo === 0 && steps.length > 0)) return next;
    // Between two steps: the numbers themselves are looked at.
    const from = steps[lo - 1]?.[1] ?? 0;
    const rows = this.order(at, from, next);
    const column = readColumn(this.file, at.column);
    let a = 0;
    let b = rows.length;
    while (a < b) {
      const mid = (a + b) >>> 1;
      if (column.raw[at.byRow ? rows[mid]! : from + mid]! * column.unit + column.base < v) a = mid + 1;
      else b = mid;
    }
    return from + a;
  }
  /** The rows from a place of the field's order on, as bits: the nearest bitmap, and the few rows between. */
  private fromPlace(at: NumberAt, place: number): Rows {
    if (place >= at.count) return NONE;
    if (place === 0 && at.count === this.n) return ALL;
    let near: [number, number] = [at.count, 0];
    for (const [, before, bitmap] of at.steps.at) if (bitmap && Math.abs(before - place) < Math.abs(near[0] - place)) near = [before, bitmap];
    const bits = near[1] ? this.ints(near[1], wordsFor(this.n)) : new Uint32Array(wordsFor(this.n));
    const rows = this.order(at, Math.min(place, near[0]), Math.max(place, near[0]));
    // Those between are in one and not in the other.
    for (let i = 0; i < rows.length; i++) bits[rows[i]! >>> 5]! ^= 1 << (rows[i]! & 31);
    return bits;
  }

  /** The first row released at `date` (Unix seconds) or before: rows are newest first, those with no date after them all. */
  firstReleased(date: number): number {
    let a = 0;
    let b = this.head.dated;
    while (a < b) {
      const mid = (a + b) >>> 1;
      if (this.releasedAt(mid) > date) a = mid + 1;
      else b = mid;
    }
    return a;
  }
  /** The rows released from `lo` to `hi`, both in: they lie together. */
  releasedFrom(lo: number, hi: number): Rows {
    return span(this.firstReleased(hi), this.firstReleased(lo - 1), this.n);
  }
  private dates?: Column;
  releasedAt(row: number): number {
    const { raw, base, unit } = (this.dates ??= readColumn(this.file, this.head.released));
    return raw[row]! * unit + base;
  }
  get undated(): Rows {
    return span(this.head.dated, this.n, this.n);
  }

  // ---- ids ----

  /** The rows in the order of their ids. */
  byId(from: number, to: number): Uint16Array {
    return this.shorts(this.head.byId + from * 2, to - from);
  }
  /** The first eight digits and the start of each row's id, as `idKey` has them. */
  idKeys(): NumberOf {
    const high = this.ints(this.head.high, this.n);
    const [, uuids, locals] = this.head.zones;
    if (uuids === this.n) return (r) => high[r]!;
    if (uuids === 0 && locals === 0) return (r) => high[r]! + 2 * SPAN;
    const start = new Uint8Array(this.n);
    const byId = this.shorts(this.head.byId, this.n);
    for (let i = uuids!; i < this.n; i++) start[byId[i]!] = i < locals! ? 1 : 2;
    return (r) => high[r]! + start[r]! * SPAN;
  }
  private readonly texts = new Map<number, string>();
  id(row: number): string {
    let id = this.texts.get(row);
    if (id !== undefined) return id;
    const shape = readColumn(this.file, this.head.shapes, row, row + 1);
    const kind = (shape.raw[0]! * shape.unit + shape.base) as Shape;
    id = kind === ODD ? this.head.odd.find(([r]) => r === row)![1] : idOfBytes(kind, this.ints(this.head.high + row * 4, 1)[0]!, this.bytes(this.head.low + row * 12, 12), 0);
    if (this.texts.size > 5000) this.texts.clear();
    this.texts.set(row, id);
    return id;
  }
  /**
   * The rows of some ids, each with its place in `ids`; `keys` are the ids' `idKey`, in order. A few
   * are found by reading a little for each, many by reading the list of ids once.
   */
  findIds(ids: string[], keys: number[], found: (at: number, row: number) => void): void {
    const list = this.sorted(this.head.sorted, this.n, ids.length);
    for (let i = 0; i < ids.length; i++) {
      const start = Math.floor(keys[i]! / SPAN);
      const [lo, hi] = [this.head.zones[start]!, this.head.zones[start + 1]!];
      if (lo === hi) continue;
      const want = keys[i]! % SPAN;
      for (let at = list.first(want, lo, hi); at < hi && list.at(at) === want; at++) {
        const row = this.byId(at, at + 1)[0]!;
        if (this.id(row) === ids[i]) found(i, row);
      }
    }
  }
  private sorted(offset: number, count: number, asked: number): SortedColumn {
    return new SortedColumn((from, to) => this.ints(offset + from * 4, to - from), count, asked > 40);
  }
  sign(row: number): number {
    return this.ints(this.head.signs + row * 4, 1)[0]!;
  }
  /** Each row's place in the head's `markSets`. */
  markSetOf(): NumberOf {
    return byRow(readColumn(this.file, this.head.marks), false);
  }
  marksOf(row: number): Term[] {
    const at = readColumn(this.file, this.head.marks, row, row + 1);
    return this.head.markSets[at.raw[0]! * at.unit + at.base]!;
  }

  // ---- titles ----

  /** Each row's place in the order of the titles. */
  titlePlaces(): Uint16Array {
    return this.shorts(this.head.titles.place, this.n);
  }
  byTitle(from: number, to: number): Uint16Array {
    return this.shorts(this.head.titles.order + from * 2, to - from);
  }
  private numbersOfTitles?: Float64Array;
  /** `titleNumber` of the first title of each block of `TITLE_BLOCK`. */
  titleNumbers(): Float64Array {
    const { numbers, blocks } = this.head.titles;
    return (this.numbersOfTitles ??= new Float64Array(this.bytes(numbers, blocks * 8).buffer as ArrayBuffer));
  }
  private readonly titleBlocks = new Map<number, string[]>();
  private titleStarts?: Uint32Array;
  /** The key of the title at a place of that order. */
  titleKey(place: number): string {
    const block = Math.floor(place / TITLE_BLOCK);
    let keys = this.titleBlocks.get(block);
    if (!keys) {
      const { keys: at, starts, blocks } = this.head.titles;
      const from = (this.titleStarts ??= this.ints(starts, blocks + 1));
      keys = textsOf(this.bytes(at + from[block]!, from[block + 1]! - from[block]!));
      if (this.titleBlocks.size > 8) this.titleBlocks.clear();
      this.titleBlocks.set(block, keys);
    }
    return keys[place % TITLE_BLOCK]!;
  }

  // ---- twins and names ----

  twins(side: TwinSide): TwinRows {
    const { count, high, low, rows } = this.head.twins[side];
    return { high: this.ints(high, count), low: this.shorts(low, count), rows: this.shorts(rows, count) };
  }
  /** The rows of one side that have some twin keys, each with the key's place in `keys`: the 48 bits of each as one number, in order. */
  findTwins(side: TwinSide, keys: number[], found: (at: number, row: number) => void): void {
    const { count, high, low, rows } = this.head.twins[side];
    if (count === 0) return;
    const list = this.sorted(high, count, keys.length);
    for (let i = 0; i < keys.length; i++) {
      const [want, rest] = [Math.floor(keys[i]! / 65_536), keys[i]! % 65_536];
      for (let at = list.first(want, 0, count); at < count && list.at(at) === want; at++) {
        if (this.shorts(low + at * 2, 1)[0] === rest) found(i, this.shorts(rows + at * 2, 1)[0]!);
      }
    }
  }
  /** The twin keys of some rows, as `findTwins` takes them. */
  twinKeysOf(side: TwinSide, asked: number[]): Map<number, number[]> {
    const out = new Map<number, number[]>();
    const { count, high, low, rows } = this.head.twins[side];
    if (count === 0 || asked.length === 0) return out;
    const all = this.shorts(rows, count);
    for (const row of asked) {
      const own: number[] = [];
      for (let at = all.indexOf(row); at >= 0; at = all.indexOf(row, at + 1)) own.push(this.ints(high + at * 4, 1)[0]! * 65_536 + this.shorts(low + at * 2, 1)[0]!);
      if (own.length > 0) out.set(row, own);
    }
    return out;
  }
  nameTerms(field: ListedField): Float64Array {
    const at = this.head.names[field];
    return at ? new Float64Array(this.bytes(at.terms, at.count * 8).buffer as ArrayBuffer) : new Float64Array(0);
  }
  /** Of the listed values of a field, those whose terms are from `from` to `to`. */
  names(field: ListedField, from = 0, to = Infinity): Names {
    const at = this.head.names[field];
    const terms = this.nameTerms(field);
    if (!at) return { terms, names: [] };
    const [a, b] = [lowerBound(terms, from), lowerBound(terms, to)];
    if (a === b) return { terms: terms.slice(0, 0), names: [] };
    const [first, end] = [Math.floor(a / NAME_BLOCK), Math.ceil(b / NAME_BLOCK)];
    const starts = this.ints(at.starts + first * 4, end - first + 1);
    const names: string[] = [];
    for (let k = 0; k < end - first; k++) names.push(...(JSON.parse(textOf(this.bytes(at.data + starts[k]!, starts[k + 1]! - starts[k]!))) as string[]));
    return { terms: terms.slice(a, b), names: names.slice(a - first * NAME_BLOCK, b - first * NAME_BLOCK) };
  }

  // ---- what it says of older parts ----

  get changes(): Changes {
    if (this.changed) return this.changed;
    const { head } = this;
    const total = (of: [number, number][]) => of.reduce((n, [, c]) => n + c, 0);
    const gone = new Map<number, Uint16Array>();
    const all = this.shorts(head.goneRows, total(head.gone));
    let at = 0;
    for (const [part, count] of head.gone) gone.set(part, all.subarray(at, (at += count)));
    const marked = new Map<number, MarkedRow[]>();
    const count = total(head.marked);
    if (count > 0) {
      const rows = this.shorts(head.markedRows, count);
      const when = this.ints(head.markedAt, count);
      const set = this.shorts(head.markedSet, count);
      let i = 0;
      for (const [part, many] of head.marked) {
        const own: MarkedRow[] = [];
        for (const end = i + many; i < end; i++) own.push({ row: rows[i]!, at: when[i]!, marks: head.changedSets[set[i]!]! });
        marked.set(part, own);
      }
    }
    return (this.changed = { gone, marked });
  }
}

/** The rows of terms or words read a window at a time, asked in order. Places are counted in rows. */
export class RowWindow {
  private data: Uint16Array = new Uint16Array(0);
  private from = 0;
  private readonly part: Part;
  private readonly start: number;
  constructor(part: Part, start: number) {
    this.part = part;
    this.start = start;
  }
  get(at: number, count: number): Uint16Array {
    if (at < this.from || at + count > this.from + this.data.length) {
      const most = Math.floor((this.part.head.size - this.start) / 2) - at;
      this.data = this.part.shorts(this.start + at * 2, Math.min(most, Math.max(count, 65_536)));
      this.from = at;
    }
    return this.data.subarray(at - this.from, at - this.from + count);
  }
  bits(at: number, words: number): Uint32Array {
    return new Uint32Array(this.get(at, words * 2).slice().buffer as ArrayBuffer);
  }
  /** How many rows a long list or a bitmap has: the number before it. */
  long(at: number): number {
    const [low, high] = this.get(at - 2, 2);
    return low! + high! * 65_536;
  }
}

/** A column of 32-bit numbers in order, spread evenly as ids and hashes are: read whole, or only around what is asked. */
class SortedColumn {
  private readonly read: (from: number, to: number) => Uint32Array;
  private readonly count: number;
  private window: Uint32Array;
  private from = 0;
  constructor(read: (from: number, to: number) => Uint32Array, count: number, whole: boolean) {
    this.read = read;
    this.count = count;
    this.window = whole || count < 1024 ? read(0, count) : new Uint32Array(0);
  }
  at(i: number): number {
    if (i < this.from || i >= this.from + this.window.length) {
      this.from = Math.max(0, i - 256);
      this.window = this.read(this.from, Math.min(this.count, i + 256));
    }
    return this.window[i - this.from]!;
  }
  /** The first place from `lo` to `hi` with `want` or more: looked for around where it would be. */
  first(want: number, lo: number, hi: number): number {
    let [a, b] = [lo, hi];
    let at = Math.min(hi - 1, lo + Math.floor(((hi - lo) * want) / SPAN));
    for (let step = 8; ; step *= 4) {
      if (this.at(at) < want) {
        a = at + 1;
        if (b < hi || a === hi) break;
        at = Math.min(hi - 1, at + step);
      } else {
        b = at;
        if (a > lo || b === lo) break;
        at = Math.max(lo, at - step);
      }
    }
    while (a < b) {
      const mid = (a + b) >>> 1;
      if (this.at(mid) < want) a = mid + 1;
      else b = mid;
    }
    return a;
  }
}

/** The first place in a list in order whose number is `v` or more. */
export function lowerBound(list: Float64Array | Uint32Array, v: number, from = 0, to = list.length): number {
  let [lo, hi] = [from, to];
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid]! < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function byRow({ raw, base, unit }: Column, missing: boolean): NumberOf {
  if (missing) return (r) => (raw[r] ? raw[r]! * unit + base : NaN);
  if (base === 0 && unit === 1) return (r) => raw[r]!;
  return (r) => raw[r]! * unit + base;
}

/** Texts each written as how much of the one before they start with, and the rest. */
class Texts {
  protected readonly data: Uint8Array;
  protected at = 0;
  text = "";
  constructor(data: Uint8Array) {
    this.data = data;
  }
  get done(): boolean {
    return this.at >= this.data.length;
  }
  number(): number {
    let v = 0;
    for (let shift = 0; ; shift += 7) {
      const b = this.data[this.at++]!;
      v |= (b & 127) << shift;
      if (b < 128) return v;
    }
  }
  read(): string {
    const same = this.number();
    const len = this.number();
    const { data } = this;
    const end = this.at + len;
    let rest = "";
    for (let i = this.at; i < end; i++) {
      const c = data[i]!;
      if (c > 127) {
        rest = textOf(data.slice(this.at, end));
        break;
      }
      rest += String.fromCharCode(c);
    }
    this.at = end;
    return (this.text = same === 0 ? rest : this.text.slice(0, same) + rest);
  }
}
export function textsOf(data: Uint8Array): string[] {
  const from = new Texts(data);
  const out: string[] = [];
  while (!from.done) out.push(from.read());
  return out;
}

/** The words of a block, one after another, with the rows of each. */
export class WordBlock extends Texts {
  word = "";
  private readonly part: Part;
  private place: number;
  private readonly counts = [0, 0];
  /** Where each list is: a place among the lists, or, for one or two rows, in the block. */
  private readonly lists = [0, 0];
  constructor(part: Part, data: Uint8Array, place: number) {
    super(data);
    this.part = part;
    this.place = place;
  }
  next(): boolean {
    if (this.done) return false;
    this.word = this.read();
    for (let i = 0; i < 2; i++) {
      const count = (this.counts[i] = this.number());
      if (count <= 2) {
        this.lists[i] = this.at;
        this.at += count * 2;
      } else if (isDense(count, this.part.n)) {
        this.place += this.place % 2;
        this.lists[i] = this.place;
        this.place += wordsFor(this.part.n) * 2;
      } else {
        this.lists[i] = this.place;
        this.place += count;
      }
    }
    return true;
  }
  count(which: 0 | 1): number {
    return this.counts[which]!;
  }
  /** The place of a list of more than two rows among the lists, and its size there. */
  placed(which: 0 | 1): { at: number; size: number; bits: boolean } | null {
    const count = this.counts[which]!;
    const bits = isDense(count, this.part.n);
    return count <= 2 ? null : { at: this.lists[which]!, size: bits ? wordsFor(this.part.n) * 2 : count, bits };
  }
  /** One or two rows, which are in the block. */
  few(which: 0 | 1): Uint16Array {
    const count = this.counts[which]!;
    const at = this.lists[which]!;
    const out = new Uint16Array(count);
    for (let i = 0; i < count; i++) out[i] = this.data[at + i * 2]! | (this.data[at + i * 2 + 1]! << 8);
    return out;
  }
  rows(which: 0 | 1): Rows {
    const count = this.counts[which]!;
    if (count <= 2) return this.few(which);
    const place = this.part.head.terms.rows + this.lists[which]! * 2;
    if (count === this.part.n) return ALL;
    return isDense(count, this.part.n) ? this.part.ints(place, wordsFor(this.part.n)) : this.part.shorts(place, count);
  }
}

/** Ids in the order of their keys, for `findIds`. */
export function inKeyOrder(ids: string[]): { ids: string[]; keys: number[] } {
  const pairs = ids.map((id) => [idKey(id), id] as const).sort((a, b) => a[0] - b[0]);
  return { ids: pairs.map(([, id]) => id), keys: pairs.map(([key]) => key) };
}
