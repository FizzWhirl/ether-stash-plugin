// A part of the Scene index, read (`part-write.ts` says what it holds): its head once an instance,
// a column or a list when it is asked. What later parts say of its rows is the state's to know
// (`state.ts`): here a row is there and has the marks it was written with, unless `marked` says else.

import type { Host } from "../host.ts";
import { FileReader, readColumn, textOf, type Column, type ColumnAt } from "./bytes.ts";
import { idKey, idOfBytes, ODD, SPAN, type Shape } from "./ids.ts";
import { keptColumns, type Kept } from "./kept.ts";
import { Texts, textsOf } from "./letters.ts";
import { dayOf } from "./part-build.ts";
import { BITMAP, COUNT_BITS, EVERY, ID_BYTES, LONG, NAME_BLOCK, TERM_STEP, TERM_WORDS, TITLE_BLOCK, type Changes, type HeadRef, type MarkedRow, type Names, type NumberAt, type PartHead, type TwinRows, type TwinSide, yearOf } from "./part-write.ts";
import { ALL, among, both, isDense, NONE, span, union, wordsFor, type Rows } from "./rows.ts";
import type { ListedField } from "./scene-index.ts";
import { HIGH, type Term } from "./terms.ts";

/** A term's record in a part. */
interface Found {
  code: number;
  at: number;
}

/** The numbers of one field, by row. */
export type NumberOf = (row: number) => number;

const yearStart = (y: number): number => Date.UTC(y, 0, 1) / 1000;

export class Part {
  readonly head: PartHead;
  readonly n: number;
  private readonly file: FileReader;
  private steps?: Uint32Array;
  private firsts?: { words: string[]; starts: Uint32Array };
  private changed?: Changes;
  /** The terms any set of marks here has: of them alone can a later mark change the rows. */
  private readonly markTerms: Set<Term>;
  private readonly name: string;
  private readonly kept: Kept<ArrayBufferView>;

  constructor(host: Host, [blob, offset, length]: HeadRef) {
    this.head = JSON.parse(textOf(new FileReader(host, { blobs: [blob], size: length }).read(offset, length))) as PartHead;
    this.n = this.head.n;
    const blobs = this.head.blobs.length > 0 ? this.head.blobs : [blob];
    this.file = new FileReader(host, { blobs, size: this.head.size });
    this.markTerms = new Set(this.head.markSets.flat());
    this.name = blob;
    this.kept = keptColumns(host);
  }

  /** Something of every row, read once while memory has room for it. */
  private whole<T extends ArrayBufferView>(name: string, read: () => T): T {
    const key = `${this.name}/${name}`;
    let own = this.kept.get(key) as T | undefined;
    if (!own) this.kept.set(key, (own = read()));
    return own;
  }
  private column(name: string, at: ColumnAt): Column {
    const [, , , base, unit] = at;
    return { raw: this.whole(name, () => readColumn(this.file, at).raw), base, unit };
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

  /** Terms looked for before, those not there too. */
  private readonly looked = new Map<Term, Found | null>();
  private find(term: Term): Found | null {
    let found = this.looked.get(term);
    if (found === undefined) this.looked.set(term, (found = this.search(term)));
    return found;
  }
  /** Find many terms at once: those near each other in the list are read together. */
  look(terms: Term[]): void {
    const { count, list, steps } = this.head.terms;
    if (this.looked.size > MOST_LOOKED) this.looked.clear();
    const asked = terms.filter((t) => !this.looked.has(t));
    if (asked.length < 2 || count === 0) return;
    const firsts = (this.steps ??= this.ints(steps, Math.ceil(count / TERM_STEP)));
    const wanted = [...new Set(asked)].sort((a, b) => a - b).map((term) => ({ term, step: Math.max(0, lowerBound(firsts, Math.floor(term / HIGH) + 1) - 1) }));
    for (let i = 0; i < wanted.length; ) {
      let to = i + 1;
      while (to < wanted.length && (wanted[to]!.step - wanted[to - 1]!.step) * TERM_STEP * TERM_WORDS * 4 <= NEAR) to++;
      const from = wanted[i]!.step * TERM_STEP;
      const recs = this.ints(list + from * TERM_WORDS * 4, (Math.min(count, (wanted[to - 1]!.step + 1) * TERM_STEP) - from) * TERM_WORDS);
      for (; i < to; i++) {
        const { term, step } = wanted[i]!;
        // A term whose upper half also ends the step before may be there: that one is searched for by itself.
        if (firsts[step] !== Math.floor(term / HIGH)) this.looked.set(term, foundIn(recs, term, step * TERM_STEP - from, Math.min(recs.length / TERM_WORDS, (step + 1) * TERM_STEP - from)));
      }
    }
  }
  private search(term: Term): Found | null {
    const { count, list, steps } = this.head.terms;
    if (count === 0) return null;
    const firsts = (this.steps ??= this.ints(steps, Math.ceil(count / TERM_STEP)));
    const high = Math.floor(term / HIGH);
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
      const found = foundIn(recs, term, 0, own);
      if (found) return found;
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
  /** The rows with each of some terms: lists near each other are read together. */
  terms(asked: Term[]): Map<Term, Rows> {
    this.look(asked);
    const out = new Map<Term, Rows>();
    const lists: { term: Term; found: Found; at: number; size: number }[] = [];
    for (const term of new Set(asked)) {
      const found = this.find(term);
      if (!found) out.set(term, NONE);
      else if (found.code <= 2 || found.code === LONG) out.set(term, this.listOf(found));
      else lists.push({ term, found, at: found.at * 2, size: found.code === BITMAP ? wordsFor(this.n) * 4 : found.code * 2 });
    }
    lists.sort((a, b) => a.at - b.at);
    for (let i = 0; i < lists.length; ) {
      let to = i + 1;
      let end = lists[i]!.at + lists[i]!.size;
      while (to < lists.length && lists[to]!.at - end <= NEAR) end = Math.max(end, lists[to]!.at + lists[to++]!.size);
      const from = lists[i]!.at - (lists[i]!.at % 4);
      const { buffer } = this.file.read(this.head.terms.rows + from, end - from);
      for (; i < to; i++) {
        const { term, found, at, size } = lists[i]!;
        out.set(term, found.code === BITMAP ? new Uint32Array(buffer as ArrayBuffer, at - from, size / 4) : new Uint16Array(buffer as ArrayBuffer, at - from, size / 2));
      }
    }
    return out;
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

  /**
   * The rows with a word, or with one that starts so: in the title, and in a name that is no Tag's.
   * `full`: the words whose Tags' rows are among those. The whole answer is the state's to give (`IndexState.word`).
   */
  word(word: string, starts: boolean): { inTitle: Rows; elsewhere: Rows; full: Set<string> } {
    const v = this.head.vocabulary;
    const full = new Set<string>();
    if (v.blocks === 0) return { inTitle: NONE, elsewhere: NONE, full };
    const { words, starts: at } = (this.firsts ??= { words: textOf(this.bytes(v.firsts, v.firstsSize)).split("\n"), starts: this.ints(v.starts, (v.blocks + 1) * 2) });
    let lo = 0;
    let hi = words.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (words[mid]! <= word) lo = mid + 1;
      else hi = mid;
    }
    const first = Math.max(0, lo - 1);
    let last = first;
    while (starts && last + 1 < v.blocks && words[last + 1]!.startsWith(word)) last++;
    // The blocks of the words that start so are one read, and so are their rows, which lie in the order of the words.
    const data = this.bytes(v.data + at[first * 2]!, at[last * 2 + 2]! - at[first * 2]!);
    const inTitle: Rows[] = [];
    const elsewhere: Rows[] = [];
    const lists: { to: Rows[]; at: number; size: number; bits: boolean }[] = [];
    for (let b = first; b <= last; b++) {
      const reader = new WordBlock(this, data.subarray(at[b * 2]! - at[first * 2]!, at[b * 2 + 2]! - at[first * 2]!), at[b * 2 + 1]!);
      while (reader.next()) {
        if (reader.word < word) continue;
        if (reader.word !== word && !(starts && reader.word.startsWith(word))) break;
        if (reader.full) full.add(reader.word);
        for (const [which, to] of [[0, inTitle], [1, elsewhere]] as const) {
          const placed = reader.placed(which);
          if (placed) lists.push({ to, ...placed });
          else to.push(reader.few(which));
        }
      }
    }
    for (let i = 0; i < lists.length; ) {
      let to = i + 1;
      while (to < lists.length && (lists[to]!.at - lists[to - 1]!.at - lists[to - 1]!.size) * 2 <= NEAR) to++;
      const from = lists[i]!.at - (lists[i]!.at % 2);
      const { buffer } = this.shorts(this.head.terms.rows + from * 2, lists[to - 1]!.at + lists[to - 1]!.size - from);
      for (; i < to; i++) {
        const l = lists[i]!;
        l.to.push(l.bits ? new Uint32Array(buffer as ArrayBuffer, (l.at - from) * 2, l.size / 2) : new Uint16Array(buffer as ArrayBuffer, (l.at - from) * 2, l.size));
      }
    }
    return { inTitle: union(inTitle, this.n), elsewhere: union(elsewhere, this.n), full };
  }

  // ---- numbers ----

  /** A field's column by row, all of it: NaN for a row without the number. */
  numbers(field: string): NumberOf {
    const { head } = this;
    if (field === "released") return byRow(this.column("released", head.released), false);
    if (field === "words") return byRow(this.column("words", head.words.column), false);
    if (head.follows.includes(field)) {
      if (field === "lengthMinutes") {
        const length = this.numbers("duration");
        return (r) => Math.floor(length(r) / 60);
      }
      if (field === "index") {
        const length = this.numbers("duration");
        return (r) => length(r) || 0;
      }
      const released = this.numbers("released");
      return (r) => yearOf(released(r));
    }
    const at = head.numbers[field];
    if (!at) return () => (field === "index" ? 0 : NaN);
    if (at.byRow) return byRow(this.column(field, at.column), at.count < this.n);
    // Few rows have one: spread into a column by row.
    const [, , , base, unit] = at.column;
    const raw = this.whole(field, () => {
      const own = readColumn(this.file, at.column).raw;
      const order = this.order(at, 0, at.count);
      const all = new (own.constructor as Uint8ArrayConstructor)(this.n);
      for (let i = 0; i < order.length; i++) all[order[i]!] = own[i]!;
      return all;
    });
    return byRow({ raw, base, unit }, true);
  }
  /** The field whose numbers a field's follow from, and how. */
  numberAt(field: string): { at: NumberAt | undefined; seconds: number } {
    const follows = this.head.follows.includes(field) && field !== "year";
    return { at: this.head.numbers[follows ? "duration" : field], seconds: follows && field === "lengthMinutes" ? 60 : 1 };
  }
  /** Gives the rows with so many words, by id. A text search asks for them from the fewest on, so the first are read at once. */
  ofWords(): (words: number) => Uint16Array {
    const { words } = this.head;
    const { at } = words.steps;
    const start = this.order(words, 0, Math.min(words.count, 4096));
    return (count) => {
      const k = at.findIndex(([v]) => v === count);
      if (k < 0) return NONE;
      const [from, to] = [at[k]![1], at[k + 1]?.[1] ?? words.count];
      return to <= start.length ? start.subarray(from, to) : this.order(words, from, to);
    };
  }
  /** The rows in the order of a field's number (then of the id), those `from` to `to`. */
  order(at: NumberAt, from: number, to: number): Uint16Array {
    return this.shorts(at.order + from * 2, to - from);
  }
  /** The rows with a number of a field from `lo` to `hi`, both ends in. */
  range(field: string, lo: number, hi: number): Rows {
    if (lo > hi) return NONE;
    if (field === "year" && this.head.follows.includes(field)) return hi < 100 ? NONE : this.releasedFrom(lo < 100 ? -Infinity : yearStart(lo), hi > 9999 ? Infinity : yearStart(hi + 1) - 1);
    const { at, seconds } = this.numberAt(field);
    if (!at) return NONE;
    const [from, to] = seconds === 1 ? [lo, hi + 1] : [lo * seconds, (hi + 1) * seconds];
    const n = this.n;
    const own = seconds === 60 || (field === "index" && at === this.head.numbers.duration) ? "duration" : field;
    const a = this.before(own, at, from);
    const b = this.before(own, at, to);
    if (b <= a) return NONE;
    if (b - a === n) return ALL;
    if (!isDense(b - a, n)) return this.order(at, a, b).sort();
    const over = this.fromPlace(at, a);
    return b === at.count ? over : among([over], [this.fromPlace(at, b)], n);
  }
  /** How many rows have a smaller number than `v`. */
  private before(field: string, at: NumberAt, v: number): number {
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
    const column = at.byRow ? this.column(field, at.column) : readColumn(this.file, at.column);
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
    const { raw, base, unit } = this.column("released", this.head.released);
    while (a < b) {
      const mid = (a + b) >>> 1;
      if (raw[mid]! * unit + base > date) a = mid + 1;
      else b = mid;
    }
    return a;
  }
  /** The rows released from `lo` to `hi`, both in: they lie together. */
  releasedFrom(lo: number, hi: number): Rows {
    return span(this.firstReleased(hi), this.firstReleased(lo - 1), this.n);
  }
  releasedAt(row: number): number {
    const { raw, base, unit } = this.column("released", this.head.released);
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
  private rowsById(): Uint16Array {
    return this.whole("byId", () => this.shorts(this.head.byId, this.n));
  }
  private high(): Uint32Array {
    return this.whole("high", () => this.ints(this.head.high, this.n));
  }
  /** The first eight digits and the start of each row's id, as `idKey` has them. */
  idKeys(): NumberOf {
    const high = this.high();
    const [, uuids, locals] = this.head.zones;
    if (uuids === this.n) return (r) => high[r]!;
    if (uuids === 0 && locals === 0) return (r) => high[r]! + 2 * SPAN;
    const start = new Uint8Array(this.n);
    const byId = this.rowsById();
    for (let i = uuids!; i < this.n; i++) start[byId[i]!] = i < locals! ? 1 : 2;
    return (r) => high[r]! + start[r]! * SPAN;
  }
  private readonly texts = new Map<number, string>();
  id(row: number): string {
    let id = this.texts.get(row);
    if (id !== undefined) return id;
    const shape = readColumn(this.file, this.head.shapes, row, row + 1);
    const kind = (shape.raw[0]! * shape.unit + shape.base) as Shape;
    id = kind === ODD ? this.head.odd.find(([r]) => r === row)![1] : idOfBytes(kind, this.high()[row]!, this.bytes(this.head.low + row * 12, 12), 0);
    if (this.texts.size > 5000) this.texts.clear();
    this.texts.set(row, id);
    return id;
  }
  /** The rows of some ids, each with its place in `ids`; `keys` are the ids' `idKey`, in order. */
  findIds(ids: string[], keys: number[], found: (at: number, row: number) => void): void {
    const [high, byId] = [this.high(), this.rowsById()];
    for (let i = 0; i < ids.length; i++) {
      const start = Math.floor(keys[i]! / SPAN);
      const [lo, hi] = [this.head.zones[start]!, this.head.zones[start + 1]!];
      if (lo === hi) continue;
      const want = keys[i]! % SPAN;
      // Ids are spread evenly: looked for around where it would be.
      const near = lo + Math.floor(((hi - lo) * want) / SPAN);
      let [a, b] = [lo, hi];
      for (let step = 256; ; step *= 4) {
        const [from, to] = [near - step, near + step];
        if (from > a && high[byId[from]!]! < want) a = from + 1;
        if (to < b && high[byId[to]!]! >= want) b = to;
        if ((a > lo || from <= lo) && (b < hi || to >= hi)) break;
      }
      while (a < b) {
        const mid = (a + b) >>> 1;
        if (high[byId[mid]!]! < want) a = mid + 1;
        else b = mid;
      }
      // Those that begin alike are in order of the whole id: mostly there is one, but ids counted up all do.
      const like = (at: number): boolean => at < hi && high[byId[at]!] === want;
      if (like(a + 1)) {
        let end = hi;
        while (a < end) {
          const mid = (a + end) >>> 1;
          if (high[byId[mid]!]! <= want && this.id(byId[mid]!) < ids[i]!) a = mid + 1;
          else end = mid;
        }
      }
      if (like(a) && this.id(byId[a]!) === ids[i]) found(i, byId[a]!);
    }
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
  private readonly titleBlocks = new Map<number, { keys: string[]; rows: Uint16Array }>();
  private titleStarts?: Uint32Array;
  /** The key of the title at a place of that order, and its row. */
  titleAt(place: number): { key: string; row: number } {
    const block = Math.floor(place / TITLE_BLOCK);
    let own = this.titleBlocks.get(block);
    if (!own) {
      const { keys: at, starts, blocks } = this.head.titles;
      const from = (this.titleStarts ??= this.ints(starts, blocks + 1));
      own = { keys: textsOf(this.bytes(at + from[block]!, from[block + 1]! - from[block]!)), rows: this.byTitle(block * TITLE_BLOCK, Math.min(this.n, (block + 1) * TITLE_BLOCK)) };
      if (this.titleBlocks.size > 8) this.titleBlocks.clear();
      this.titleBlocks.set(block, own);
    }
    const k = place % TITLE_BLOCK;
    return { key: own.keys[k]!, row: own.rows[k]! };
  }

  // ---- twins and names ----

  twins(side: TwinSide): TwinRows {
    const { count, hashes, rows } = this.head.twins[side];
    return { hashes: this.ints(hashes, count), rows: this.shorts(rows, count) };
  }
  /** The rows of one side that have some twin keys (`twinKeyOf`, in order), each with the key's place in `keys`. */
  findTwins(side: TwinSide, keys: number[], found: (at: number, row: number) => void): void {
    const { count, rows } = this.head.twins[side];
    if (count === 0) return;
    const list = this.twinHashes(side);
    const sorted = new Sorted((i) => list[i]!);
    for (let i = 0; i < keys.length; i++) {
      const want = Math.floor(keys[i]! / 65_536);
      for (let at = sorted.first(want, 0, count); at < count && list[at] === want; at++) {
        const row = this.shorts(rows + at * 2, 1)[0]!;
        if (dayOf(this.releasedAt(row)) === keys[i]! % 65_536) found(i, row);
      }
    }
  }
  private twinHashes(side: TwinSide): Uint32Array {
    const { count, hashes } = this.head.twins[side];
    return this.whole(side, () => this.ints(hashes, count));
  }
  /** The twin keys of some rows, as `findTwins` takes them. */
  twinKeysOf(side: TwinSide, asked: number[]): Map<number, number[]> {
    const out = new Map<number, number[]>();
    const { count, rows } = this.head.twins[side];
    if (count === 0 || asked.length === 0) return out;
    const [list, all] = [this.twinHashes(side), this.shorts(rows, count)];
    for (const row of asked) {
      const own: number[] = [];
      for (let at = all.indexOf(row); at >= 0; at = all.indexOf(row, at + 1)) own.push(list[at]! * 65_536 + dayOf(this.releasedAt(row)));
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
    const data = this.bytes(at.data + starts[0]!, starts[end - first]! - starts[0]!);
    if (at.ids) for (let i = 0; i < data.length; i += ID_BYTES) names.push(idOfBytes(data[i] as Shape, data[i + 1]! * 2 ** 24 + (data[i + 2]! << 16) + (data[i + 3]! << 8) + data[i + 4]!, data, i + 5));
    else for (let k = 0; k < end - first; k++) names.push(...(JSON.parse(textOf(data.subarray(starts[k]! - starts[0]!, starts[k + 1]! - starts[0]!))) as string[]));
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
    // A list shared with an earlier term is behind: it is read by itself, as the next will be ahead again.
    if (at < this.from) return this.part.shorts(this.start + at * 2, count);
    if (at + count > this.from + this.data.length) {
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

/** Terms looked for that a part remembers. */
const MOST_LOOKED = 2000;
/** What lies at most this many bytes apart is read at once: a read costs as much as 20 KB more of one. */
const NEAR = 16_384;

/** A term among records from one place to another. */
function foundIn(recs: Uint32Array, term: Term, from: number, to: number): Found | null {
  const high = Math.floor(term / HIGH);
  const low = term - high * HIGH;
  let a = from;
  let b = to;
  while (a < b) {
    const mid = (a + b) >>> 1;
    if (recs[mid * TERM_WORDS]! < high) a = mid + 1;
    else b = mid;
  }
  for (; a < to && recs[a * TERM_WORDS] === high; a++) {
    const second = recs[a * TERM_WORDS + 1]!;
    if (Math.floor(second / COUNT_BITS) === low) return { code: second % COUNT_BITS, at: recs[a * TERM_WORDS + 2]! };
  }
  return null;
}

/** Numbers of 32 bits in order, spread evenly as ids and hashes are. */
class Sorted {
  readonly at: (i: number) => number;
  constructor(at: (i: number) => number) {
    this.at = at;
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

/** The words of a block, one after another, with the rows of each. */
export class WordBlock extends Texts {
  word = "";
  /** The rows that have it elsewhere have those of its Tags among them. */
  full = false;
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
    this.counts[0] = this.number();
    const elsewhere = this.number();
    this.full = elsewhere % 2 === 1;
    this.counts[1] = Math.floor(elsewhere / 2);
    for (let i = 0; i < 2; i++) {
      const count = this.counts[i]!;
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
}

/** Ids in the order of their keys, for `findIds`. */
export function inKeyOrder(ids: string[]): { ids: string[]; keys: number[] } {
  const pairs = ids.map((id) => [idKey(id), id] as const).sort((a, b) => a[0] - b[0]);
  return { ids: pairs.map(([, id]) => id), keys: pairs.map(([key]) => key) };
}
