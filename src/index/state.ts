// One state of the Scene index: the parts it has, and what the later of them say of the rows of the
// others. Each change makes a part or takes some out, and is a revision of the one record that lists
// them; a part taken out stays in it for a while, so an earlier revision can still be read.

import type { Host } from "../host.ts";
import { instanceMemory } from "../instance-memory.ts";
import { changesOf } from "./part-merge.ts";
import type { HeadRef } from "./part-write.ts";
import { inKeyOrder, Part } from "./part.ts";
import { both, countRows, NONE, setBits, union, wordsFor, type Rows } from "./rows.ts";
import type { IndexSource } from "./scene-index.ts";
import { TWIN, type Term } from "./terms.ts";

/** A part as the list of parts names it. */
export interface PartEntry {
  /** Its number, which what later parts say of its rows names; none is used twice. */
  p: number;
  source: IndexSource;
  n: number;
  head: HeadRef;
  bytes: number;
  /** How many rows of others it says something of. */
  says: number;
  /** The revision it came with. */
  from: number;
}
/** A part no longer in the index: the revision it left with, and until when (ms) earlier ones are read. */
export interface LeftEntry extends PartEntry {
  to: number;
  until: number;
}
/** The list of parts, as one revision has it. */
export interface PartList {
  rev: number;
  /** The number the next part gets. */
  next: number;
  parts: PartEntry[];
  left: LeftEntry[];
  /** The earliest revision whose parts are all still there. */
  floor: number;
}

/** The parts of a revision; null when some are deleted, or may be from now on. */
export function partsAt(list: PartList, rev: number): PartEntry[] | null {
  if (!(rev >= list.floor && rev <= list.rev)) return null;
  const left = list.left.filter((p) => p.from <= rev && p.to > rev);
  if (left.some((p) => p.until <= Date.now())) return null;
  return [...list.parts.filter((p) => p.from <= rev), ...left].sort((a, b) => a.p - b.p);
}

/** Later marks of a part's rows: the rows, and those that have a term now. */
interface Marked {
  rows: Uint16Array;
  byRow: Map<number, Term[]>;
  byTerm: Map<Term, Uint16Array>;
  /** Which parts say so. */
  key: string;
}
interface Gone {
  /** The parts that say so, in order. */
  by: PartEntry[];
  bits: Uint32Array;
  count: number;
}

const partsRead = instanceMemory(() => new Map<string, Part>());
const goneRead = instanceMemory(() => new Map<string, Gone>());
const placesRead = instanceMemory(() => new Map<string, { head: string; row: number }>());
const PLACES_KEPT = 40_000;

export function readPart(host: Host, entry: PartEntry): Part {
  const parts = partsRead(host);
  let part = parts.get(entry.head[0]);
  if (!part) parts.set(entry.head[0], (part = new Part(host, entry.head)));
  return part;
}
/** Forget what is held in memory of parts that are in no state any more. */
export function forgetParts(host: Host, list: PartList): void {
  const known = new Set([...list.parts, ...list.left].map((p) => p.head[0]));
  for (const memory of [partsRead(host), goneRead(host)]) for (const key of memory.keys()) if (!known.has(key)) memory.delete(key);
}

export class IndexState {
  readonly rev: number;
  readonly entries: PartEntry[];
  readonly parts: Part[];
  /** The rows of all of them, those gone too. */
  readonly size: number;
  private readonly host: Host;
  private readonly says = new Map<number, PartEntry[]>();
  private readonly marks = new Map<number, Marked | null>();
  private readonly gones: (Gone | null | undefined)[] = [];

  constructor(host: Host, rev: number, entries: PartEntry[]) {
    this.host = host;
    this.rev = rev;
    this.entries = entries;
    this.parts = entries.map((e) => readPart(host, e));
    this.size = entries.reduce((n, e) => n + e.n, 0);
    entries.forEach((entry, i) => {
      if (entry.says === 0) return;
      const { gone, marked } = this.parts[i]!.head;
      for (const [part] of gone) this.saidOf(this.says, part, entry);
      for (const [part] of marked) this.saidOf(this.markedBy, part, entry);
    });
  }
  private readonly markedBy = new Map<number, PartEntry[]>();
  private saidOf(map: Map<number, PartEntry[]>, part: number, by: PartEntry): void {
    const have = map.get(part);
    if (have) have.push(by);
    else map.set(part, [by]);
  }

  /** The rows of a part that are gone; null when none is. */
  gone(i: number): Gone | null {
    const known = this.gones[i];
    if (known !== undefined) return known;
    const entry = this.entries[i]!;
    const by = this.says.get(entry.p);
    if (!by) return (this.gones[i] = null);
    // Mostly one part more says so than when it was last looked at.
    const memory = goneRead(this.host);
    const before = memory.get(entry.head[0]);
    const goesOn = before && before.by.length <= by.length && before.by.every((e, at) => e.p === by[at]!.p);
    if (goesOn && before.by.length === by.length) return (this.gones[i] = before);
    const bits = goesOn ? before.bits.slice() : new Uint32Array(wordsFor(entry.n));
    for (const e of goesOn ? by.slice(before.by.length) : by) setBits(bits, readPart(this.host, e).changes.gone.get(entry.p)!);
    const gone = { by, bits, count: both([bits], [], entry.n).count };
    memory.set(entry.head[0], gone);
    return (this.gones[i] = gone);
  }
  isGone(i: number, row: number): boolean {
    const gone = this.gone(i);
    return gone !== null && ((gone.bits[row >>> 5]! >>> (row & 31)) & 1) === 1;
  }
  private readonly offs: { rows: Rows; count: number }[] = [];
  /** The rows of a part no list has: those gone, and those listed as their StashDB twin. */
  unlisted(i: number): { rows: Rows; count: number } {
    const known = this.offs[i];
    if (known) return known;
    const { n } = this.entries[i]!;
    const [gone, twins] = [this.gone(i), this.term(i, TWIN)];
    if (gone && twins === NONE) return (this.offs[i] = { rows: gone.bits, count: gone.count });
    const rows = union([gone?.bits ?? NONE, twins], n);
    return (this.offs[i] = { rows, count: countRows(rows, n) });
  }
  /** The marks later parts gave a part's rows; null when none has any. */
  marked(i: number): Marked | null {
    const known = this.marks.get(i);
    if (known !== undefined) return known;
    const { p } = this.entries[i]!;
    const by = this.markedBy.get(p);
    let marked: Marked | null = null;
    if (by) {
      const { marked: rows } = changesOf(by.map((e) => ({ gone: new Map(), marked: new Map([[p, readPart(this.host, e).changes.marked.get(p)!]]) })), () => true);
      const own = rows.get(p)!;
      const byTerm = new Map<Term, number[]>();
      for (const { row, marks } of own) for (const term of marks) this.add(byTerm, term, row);
      marked = {
        rows: Uint16Array.from(own, (m) => m.row),
        byRow: new Map(own.map((m) => [m.row, m.marks])),
        byTerm: new Map([...byTerm].map(([term, list]) => [term, Uint16Array.from(list)])),
        key: by.map((e) => e.p).join("."),
      };
    }
    this.marks.set(i, marked);
    return marked;
  }
  private add(map: Map<Term, number[]>, term: Term, row: number): void {
    const have = map.get(term);
    if (have) have.push(row);
    else map.set(term, [row]);
  }

  /** The rows of a part with a term, later marks taken in; those gone are still among them. */
  term(i: number, term: Term): Rows {
    const part = this.parts[i]!;
    const own = part.term(term);
    const marked = this.marked(i);
    if (!marked || !(part.mayBeMarked(term) || marked.byTerm.has(term))) return own;
    return union([both([own], [marked.rows], part.n).rows, marked.byTerm.get(term) ?? NONE], part.n);
  }
  /** The marks a row has now. */
  marksOf(i: number, row: number): Term[] {
    return this.marked(i)?.byRow.get(row) ?? this.parts[i]!.marksOf(row);
  }

  /** Every row of these ids that is not gone, as `found(place in ids, part, row)`. */
  find(ids: string[], found: (at: number, i: number, row: number) => void): void {
    if (ids.length === 0) return;
    const at = new Map<string, number>(ids.map((id, i) => [id, i]));
    const { ids: sorted, keys } = inKeyOrder([...at.keys()]);
    this.parts.forEach((part, i) => part.findIds(sorted, keys, (k, row) => this.isGone(i, row) || found(at.get(sorted[k]!)!, i, row)));
  }
  /** Where some ids are, by part, as rows in order: those an instance has looked up before are not looked up again. */
  places(ids: string[]): Map<number, number[]> {
    const memory = placesRead(this.host);
    const parts = new Map(this.entries.map((e, i) => [e.head[0], i]));
    const out = new Map<number, number[]>();
    const add = (i: number, row: number) => {
      const rows = out.get(i);
      if (rows) rows.push(row);
      else out.set(i, [row]);
    };
    const unknown: string[] = [];
    for (const id of new Set(ids)) {
      const place = memory.get(id);
      const i = place && parts.get(place.head);
      if (i !== undefined && !this.isGone(i, place!.row)) add(i, place!.row);
      else unknown.push(id);
    }
    if (memory.size > PLACES_KEPT) memory.clear();
    this.find(unknown, (at, i, row) => {
      add(i, row);
      memory.set(unknown[at]!, { head: this.entries[i]!.head[0], row });
    });
    for (const rows of out.values()) rows.sort((a, b) => a - b);
    return out;
  }
}
