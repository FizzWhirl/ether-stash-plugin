// Parts of the Scene index written as one, from what they hold themselves: the rows gone are left
// out, and marks changed since are put in. Lists of rows are copied through, a window at a time, so
// memory holds the columns and titles of one part's rows and no more.

import { ODD, SPAN } from "./ids.ts";
import { dateOrder, MarkSets, renumbered, twinRows } from "./part-build.ts";
import { BITMAP, COUNT_BITS, EVERY, LONG, sortedById, TERM_WORDS, type Changes, type MarkedRow, type PartContent, type TermRows, type TwinRows, type TwinSide, type WordRows } from "./part-write.ts";
import { textsOf } from "./letters.ts";
import { lowerBound, RowWindow, WordBlock, type Part } from "./part.ts";
import { wordsFor } from "./rows.ts";
import { LISTED_FIELDS } from "./row.ts";
import type { IndexSource } from "./scene-index.ts";
import type { TagWords } from "./tag-words.ts";
import { HIGH, type Term } from "./terms.ts";

/** A part to be written again: which rows are gone (bits), and the marks later parts gave some. */
export interface MergeInput {
  part: Part;
  gone: Uint32Array | null;
  marked: Map<number, Term[]> | null;
}

/** The new row of each old one, by input; -1 for one left out. */
export type RowMaps = Int32Array[];

/** Rows of the new part gathered from several, each list in order. */
class Gathered {
  private readonly rows: Uint16Array;
  private count = 0;
  private lists = 0;
  constructor(n: number) {
    this.rows = new Uint16Array(n);
  }
  add(list: Uint16Array, map: Int32Array): void {
    const { rows } = this;
    let c = this.count;
    for (let i = 0; i < list.length; i++) {
      const r = map[list[i]!]!;
      if (r >= 0) rows[c++] = r;
    }
    if (c > this.count) this.lists++;
    this.count = c;
  }
  addBits(halves: Uint16Array, map: Int32Array): void {
    const { rows } = this;
    let c = this.count;
    for (let i = 0; i < halves.length; i++) {
      let w = halves[i]!;
      while (w) {
        const low = w & -w;
        const r = map[i * 16 + 31 - Math.clz32(low)]!;
        if (r >= 0) rows[c++] = r;
        w ^= low;
      }
    }
    if (c > this.count) this.lists++;
    this.count = c;
  }
  addAll(map: Int32Array): void {
    let c = this.count;
    for (let i = 0; i < map.length; i++) if (map[i]! >= 0) this.rows[c++] = map[i]!;
    if (c > this.count) this.lists++;
    this.count = c;
  }
  /** What was gathered, in order; the next starts empty. */
  take(): Uint16Array {
    const own = this.rows.subarray(0, this.count);
    if (this.lists > 1) own.sort();
    this.count = 0;
    this.lists = 0;
    return own;
  }
}

/** What later marks and rows gone say, together: the newest marks of a row, and none of a row gone. */
export function changesOf(all: Changes[], still: (part: number) => boolean): Changes {
  const gone = new Map<number, Uint16Array>();
  const marked = new Map<number, MarkedRow[]>();
  for (const c of all) {
    for (const [part, rows] of c.gone) {
      if (!still(part)) continue;
      const have = gone.get(part);
      if (!have) gone.set(part, rows);
      else gone.set(part, Uint16Array.from(new Set([...have, ...rows])).sort());
    }
  }
  for (const part of new Set(all.flatMap((c) => [...c.marked.keys()]))) {
    if (!still(part)) continue;
    const out = new Set(gone.get(part) ?? []);
    const newest = new Map<number, MarkedRow>();
    for (const c of all) for (const m of c.marked.get(part) ?? []) if (!out.has(m.row) && !(newest.get(m.row)?.at! > m.at)) newest.set(m.row, m);
    if (newest.size > 0) marked.set(part, [...newest.values()].sort((a, b) => a.row - b.row));
  }
  return { gone, marked };
}

export function mergedContent(source: IndexSource, inputs: MergeInput[], changes: Changes, tags: TagWords): { content: PartContent; maps: RowMaps } {
  // The rows kept, one input after another, then in the new part's order.
  let n = 0;
  const starts: number[] = [];
  const first = inputs.map(({ part, gone }) => {
    starts.push(n);
    const map = new Int32Array(part.n);
    for (let r = 0; r < part.n; r++) map[r] = gone && (gone[r >>> 5]! >>> (r & 31)) & 1 ? -1 : n++;
    return map;
  });
  const oldKeys = new Float64Array(n);
  const oldReleased = new Float64Array(n);
  const oldOdd = new Map<number, string>();
  inputs.forEach(({ part }, i) => {
    const map = first[i]!;
    const key = part.idKeys();
    const released = part.numbers("released");
    for (let r = 0; r < map.length; r++) {
      const to = map[r]!;
      if (to < 0) continue;
      oldKeys[to] = key(r);
      oldReleased[to] = released(r);
    }
    for (const [r, id] of part.head.odd) if (map[r]! >= 0) oldOdd.set(map[r]!, id);
  });
  const idAt = (old: number): string => {
    let i = inputs.length - 1;
    while (starts[i]! > old) i--;
    return inputs[i]!.part.id(first[i]!.indexOf(old));
  };
  const oldById = sortedById(oldKeys, idAt);
  const order = dateOrder(oldReleased, oldById);
  const byId = renumbered(oldById, order);
  const place = new Int32Array(n);
  for (let i = 0; i < n; i++) place[order[i]!] = i;
  const maps = first.map((map) => map.map((to) => (to < 0 ? -1 : place[to]!)));

  const keys = new Float64Array(n);
  const released = new Float64Array(n);
  for (let r = 0; r < n; r++) {
    keys[r] = oldKeys[order[r]!]!;
    released[r] = oldReleased[order[r]!]!;
  }
  const odd = new Map([...oldOdd].map(([old, id]) => [place[old]!, id] as const));
  const shapes = new Uint8Array(n);
  for (let r = 0; r < n; r++) shapes[r] = Math.floor(keys[r]! / SPAN);
  for (const r of odd.keys()) shapes[r] = ODD;

  const low = new Uint32Array(n * 3);
  const signs = new Uint32Array(n);
  const words = new Uint16Array(n);
  const marks = new Uint16Array(n);
  const sets = new MarkSets();
  inputs.forEach(({ part, marked }, i) => {
    const map = maps[i]!;
    const { head } = part;
    const ownLow = part.ints(head.low, part.n * 3);
    const ownSigns = part.ints(head.signs, part.n);
    const count = part.numbers("words");
    const set = part.markSetOf();
    const at = head.markSets.map((s) => sets.of(s));
    for (let r = 0; r < map.length; r++) {
      const to = map[r]!;
      if (to < 0) continue;
      low[to * 3] = ownLow[r * 3]!;
      low[to * 3 + 1] = ownLow[r * 3 + 1]!;
      low[to * 3 + 2] = ownLow[r * 3 + 2]!;
      signs[to] = ownSigns[r]!;
      words[to] = count(r);
      marks[to] = at[set(r)]!;
    }
    for (const [r, terms] of marked ?? []) if (map[r]! >= 0) marks[map[r]!] = sets.of(terms);
  });
  const { byTitle, titles } = titlesOf(inputs, maps, byId, n);
  const rows = new Gathered(n);
  return {
    maps,
    content: {
      source, n, keys, shapes, low: new Uint8Array(low.buffer), odd, byId, released, signs, words, marks, markSets: sets.sets, byTitle, changes, tags,
      numbers: numbersOf(inputs, maps, n),
      twins: { stashdb: twinsOf(inputs, maps, "stashdb"), theporndb: twinsOf(inputs, maps, "theporndb") },
      names: namesOf(inputs),
      titleAt: (at) => titles[at]!,
      nextTerm: termsOf(inputs, maps, rows),
      nextWord: wordsOf(inputs, maps, rows, new Gathered(n)),
    },
  };
}

function numbersOf(inputs: MergeInput[], maps: RowMaps, n: number): Map<string, Float64Array> {
  const fields = new Set(inputs.flatMap(({ part }) => [...Object.keys(part.head.numbers), ...part.head.follows]));
  // Every row has these, as they are 0 where they are not known.
  fields.add("index").add("added");
  const out = new Map<string, Float64Array>();
  for (const field of [...fields].sort()) {
    const values = new Float64Array(n).fill(NaN);
    let any = false;
    inputs.forEach(({ part }, i) => {
      const map = maps[i]!;
      const at = part.head.numbers[field];
      if (!at && !part.head.follows.includes(field) && field !== "index") return;
      const of = part.numbers(field);
      if (at && !at.byRow) {
        for (const r of part.order(at, 0, at.count)) if (map[r]! >= 0) values[map[r]!] = of(r);
      } else for (let r = 0; r < map.length; r++) if (map[r]! >= 0) values[map[r]!] = of(r);
      any = true;
    });
    if (any) out.set(field, values);
  }
  return out;
}

function twinsOf(inputs: MergeInput[], maps: RowMaps, side: TwinSide): TwinRows {
  const lists = inputs.map(({ part }) => part.twins(side));
  const most = lists.reduce((n, l) => n + l.rows.length, 0);
  const [hashes, rows] = [new Uint32Array(most), new Uint16Array(most)];
  let count = 0;
  lists.forEach((l, i) => {
    const map = maps[i]!;
    for (let k = 0; k < l.rows.length; k++) {
      const row = map[l.rows[k]!]!;
      if (row < 0) continue;
      hashes[count] = l.hashes[k]!;
      rows[count++] = row;
    }
  });
  return twinRows(hashes.subarray(0, count), rows.subarray(0, count));
}

/** Every name of the inputs once. A name with no row left stays: another part may count on this one for it. */
function namesOf(inputs: MergeInput[]): PartContent["names"] {
  return new Map(LISTED_FIELDS.map((field) => {
    const lists = inputs.map(({ part }) => part.names(field)).filter((l) => l.names.length > 0);
    if (lists.length === 1) return [field, lists[0]!];
    const all = new Map<Term, string>();
    for (const { terms, names } of lists) for (let i = 0; i < names.length; i++) all.set(terms[i]!, names[i]!);
    const terms = Float64Array.from(all.keys()).sort();
    return [field, { terms, names: Array.from(terms, (t) => all.get(t)!) }];
  }));
}

/**
 * Of a new part's names, those no other large part has: one part has each name, or a few small ones
 * do. A name leaves only with a part whose names go into the one made of it, so it is never lost.
 */
export function withoutKnown(names: PartContent["names"], others: Part[]): PartContent["names"] {
  return new Map([...names].map(([field, own]) => {
    const lists = others.map((part) => part.nameTerms(field));
    const known = new Float64Array(lists.reduce((n, l) => n + l.length, 0));
    let at = 0;
    for (const l of lists) {
      known.set(l, at);
      at += l.length;
    }
    known.sort();
    const kept: number[] = [];
    for (let i = 0; i < own.terms.length; i++) if (known[lowerBound(known, own.terms[i]!)] !== own.terms[i]) kept.push(i);
    return [field, { terms: Float64Array.from(kept, (i) => own.terms[i]!), names: kept.map((i) => own.names[i]!) }];
  }));
}

function titlesOf(inputs: MergeInput[], maps: RowMaps, byId: Uint16Array, n: number): { byTitle: Uint16Array; titles: string[] } {
  const place = new Uint16Array(n);
  for (let i = 0; i < n; i++) place[byId[i]!] = i;
  const readers = inputs.map(({ part }, i) => new TitleReader(part, maps[i]!)).filter((r) => r.next());
  const byTitle = new Uint16Array(n);
  const titles = new Array<string>(n);
  for (let at = 0; at < n; at++) {
    let best = 0;
    for (let i = 1; i < readers.length; i++) {
      const [a, b] = [readers[i]!, readers[best]!];
      if (a.key < b.key || (a.key === b.key && place[a.row]! < place[b.row]!)) best = i;
    }
    const from = readers[best]!;
    byTitle[at] = from.row;
    titles[at] = from.key;
    if (!from.next()) readers.splice(best, 1);
  }
  return { byTitle, titles };
}

/** A part's titles in order, those of the rows kept. */
class TitleReader {
  key = "";
  row = 0;
  private at = 0;
  private block = -1;
  private keys: string[] = [];
  private readonly order: Uint16Array;
  private readonly starts: Uint32Array;
  private readonly data: Uint8Array;
  private readonly map: Int32Array;
  constructor(part: Part, map: Int32Array) {
    const { titles } = part.head;
    this.map = map;
    this.order = part.byTitle(0, part.n);
    this.starts = part.ints(titles.starts, titles.blocks + 1);
    this.data = part.bytes(titles.keys, this.starts[titles.blocks]!);
  }
  next(): boolean {
    while (this.at < this.order.length) {
      const at = this.at++;
      const row = this.map[this.order[at]!]!;
      if (row < 0) continue;
      const block = at >>> 5;
      if (block !== this.block) {
        this.block = block;
        this.keys = textsOf(this.data.subarray(this.starts[block]!, this.starts[block + 1]!));
      }
      this.key = this.keys[at & 31]!;
      this.row = row;
      return true;
    }
    return false;
  }
}

function termsOf(inputs: MergeInput[], maps: RowMaps, out: Gathered): () => TermRows | null {
  const lists = inputs.map(({ part }) => {
    const { count, list } = part.head.terms;
    const recs = part.ints(list, count * TERM_WORDS);
    const terms = new Float64Array(count);
    for (let i = 0; i < count; i++) terms[i] = recs[i * TERM_WORDS]! * HIGH + Math.floor(recs[i * TERM_WORDS + 1]! / COUNT_BITS);
    return { recs, terms, at: 0, rows: new RowWindow(part, part.head.terms.rows) };
  });
  const all = new Float64Array(lists.reduce((n, l) => n + l.terms.length, 0));
  let end = 0;
  for (const { terms } of lists) {
    all.set(terms, end);
    end += terms.length;
  }
  all.sort();
  let next = 0;
  return () => {
    while (next < all.length) {
      const term = all[next]!;
      while (next < all.length && all[next] === term) next++;
      for (let i = 0; i < lists.length; i++) {
        const l = lists[i]!;
        if (l.terms[l.at] !== term) continue;
        const at = l.at++;
        const { part } = inputs[i]!;
        // The marks' rows are made from the marks themselves.
        if (part.mayBeMarked(term)) continue;
        const map = maps[i]!;
        const code = l.recs[at * TERM_WORDS + 1]! % COUNT_BITS;
        const where = l.recs[at * TERM_WORDS + 2]!;
        if (code === EVERY) out.addAll(map);
        else if (code === 1) out.add(Uint16Array.of(where), map);
        else if (code === 2) out.add(Uint16Array.of(where & 65_535, where >>> 16), map);
        else if (code === BITMAP) out.addBits(l.rows.get(where, wordsFor(part.n) * 2), map);
        else out.add(l.rows.get(where, code === LONG ? l.rows.long(where) : code), map);
      }
      const rows = out.take();
      if (rows.length > 0) return { term, rows };
    }
    return null;
  };
}
/** The words of a part, block after block. */
class WordReader {
  block: WordBlock | null = null;
  private next = 0;
  private readonly part: Part;
  private readonly starts: Uint32Array;
  private readonly map: Int32Array;
  private readonly lists: RowWindow;
  constructor(part: Part, map: Int32Array) {
    this.part = part;
    this.map = map;
    this.lists = new RowWindow(part, part.head.terms.rows);
    const v = part.head.vocabulary;
    this.starts = part.ints(v.starts, v.blocks === 0 ? 0 : (v.blocks + 1) * 2);
    this.advance();
  }
  advance(): void {
    if (this.block?.next()) return;
    const v = this.part.head.vocabulary;
    if (this.next === v.blocks) return void (this.block = null);
    const b = this.next++;
    this.block = new WordBlock(this.part, this.part.bytes(v.data + this.starts[b * 2]!, this.starts[b * 2 + 2]! - this.starts[b * 2]!), this.starts[b * 2 + 1]!);
    this.block.next();
  }
  give(which: 0 | 1, out: Gathered): void {
    const block = this.block!;
    const placed = block.placed(which);
    if (!placed) return void (block.count(which) > 0 && out.add(block.few(which), this.map));
    const rows = this.lists.get(placed.at, placed.size);
    if (placed.bits) out.addBits(rows, this.map);
    else out.add(rows, this.map);
  }
}

function wordsOf(inputs: MergeInput[], maps: RowMaps, inTitle: Gathered, elsewhere: Gathered): () => WordRows | null {
  let readers: WordReader[] | undefined;
  return () => {
    readers ??= inputs.map(({ part }, i) => new WordReader(part, maps[i]!));
    for (;;) {
      let word: string | undefined;
      for (const { block } of readers) if (block && (word === undefined || block.word < word)) word = block.word;
      if (word === undefined) return null;
      let full = false;
      for (const reader of readers) {
        if (reader.block?.word !== word) continue;
        full ||= reader.block.full;
        reader.give(0, inTitle);
        reader.give(1, elsewhere);
        reader.advance();
      }
      const rows = { word, inTitle: inTitle.take(), elsewhere: elsewhere.take(), full };
      if (rows.inTitle.length + rows.elsewhere.length > 0) return rows;
    }
  };
}
