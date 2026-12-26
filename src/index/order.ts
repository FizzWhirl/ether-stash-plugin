// The page of a list: from the rows of each part that it has (`match.ts`), those at the places asked,
// in the order asked. Each part has its rows in every order (a `Run`), so a page is taken from the
// front of all of them. Two ways, whichever is fewer turns: go through the runs and pass over the
// rows the list has not (a long list), or take the number of every row it has (a short one).
//
// Rows are compared by one number, made of the sorted number and the start of the id; only those
// around the page are compared in full.

import { soughtWords } from "../stash/browse-match.ts";
import { parseFieldSort } from "../stash/field-sort.ts";
import type { Matches } from "./match.ts";
import type { NumberOf, Part } from "./part.ts";
import { TITLE_BLOCK } from "./part-write.ts";
import { ALL, both, countBits, listed, NONE, rowAt, toBits, type Counted, type Rows } from "./rows.ts";
import { ALL_AGE_FIELDS, showsLooks } from "./row.ts";
import type { PageAsk } from "./scene-index.ts";
import { shuffledPlace } from "./shuffle.ts";
import type { IndexState } from "./state.ts";

/** A row of a part, by the part's place in the state. */
type Place = [part: number, row: number];
/** A page, and how many rows of the list the whole of what was gone through has: only right when the page is not full. */
interface Taken {
  places: Place[];
  of: number;
}
type Take = (offset: number, limit: number) => Taken;

export function pageOf(state: IndexState, matches: Matches, ask: PageAsk): string[] {
  const { offset, random } = ask;
  const limit = Math.max(0, Math.min(ask.limit, matches.count - offset));
  if (limit === 0) return [];
  const places = random !== undefined ? shuffled(matches, random, offset, limit) : inOrder(state, matches, ask, offset, limit);
  return places.map(([i, row]) => state.parts[i]!.id(row));
}

function shuffled(matches: Matches, seed: number, offset: number, limit: number): Place[] {
  return Array.from({ length: limit }, (_, k) => {
    let at = shuffledPlace(seed, matches.count, offset + k);
    let i = 0;
    while (at >= matches.parts[i]!.count) at -= matches.parts[i++]!.count;
    return [i, rowAt(matches.parts[i]!.rows, at)];
  });
}

/** One list after another as one: a page of `first`, and what it lacks from the start of `then`. */
function followed(first: Taken, then: Take, offset: number, limit: number): Place[] {
  const lacks = limit - first.places.length;
  return lacks === 0 ? first.places : [...first.places, ...then(Math.max(0, offset - first.of), lacks).places];
}

function inOrder(state: IndexState, matches: Matches, { query: q, listed: genders = [] }: PageAsk, offset: number, limit: number): Place[] {
  if (q.query && !q.sort) return bestFirst(state, matches, q.query, offset, limit);
  const runs = (list: Matches, of: (part: Part, i: number) => Run[]): Run[] => state.parts.flatMap((part, i) => (list.parts[i]!.count === 0 ? [] : of(part, i)));
  /** The rows of the list whose number is not `lo` or more in any of these fields. */
  const without = (fields: string[], lo: number): Matches => narrowed(state, matches, [], (part) => fields.map((f) => part.range(f, lo, Infinity)));
  const field = parseFieldSort(q.sort, q.desc);
  if (field) {
    const { key, desc } = field;
    const ages = key === "youngest" || key === "oldest" ? listedAges(key, genders) : null;
    const own = runs(matches, (part, i) => (ages ? ageRuns(part, i, key as "youngest", ages, desc) : numberRun(part, i, key, desc)));
    return followed(byNumber(state, matches, own, desc, desc, offset, limit), (o, l) => byTitle(state, without(ages ?? [key], -Infinity), false, o, l), offset, limit);
  }
  const [name, dir] = (q.sort ?? "title").split(":");
  const byIds = (list: Matches): Take => (o, l) => byNumber(state, list, runs(list, (part, i) => [{ i, size: part.n, rows: (from, to) => part.byId(from, to), value: () => 0 }]), false, false, o, l);
  if (name === "released") {
    const desc = dir !== "asc";
    const dated = byNumber(state, matches, runs(matches, (part, i) => [datedRun(part, i, desc)]), desc, false, offset, limit, skipDates(state, matches, desc, offset));
    return followed(dated, (o, l) => byIds(narrowed(state, matches, [(part) => part.undated], () => []))(o, l), offset, limit);
  }
  if (name === "rating") return byIds(matches)(offset, limit).places;
  if (name === "added" || name === "year" || name === "index") {
    const desc = dir ? dir === "desc" : name !== "index";
    // A row without one has 0 there, which comes before every other number.
    const own: Take = (o, l) => byNumber(state, matches, runs(matches, (part, i) => numberRun(part, i, name, desc).map((run) => ({ ...run, value: (row) => run.value(row) || NaN, loose: desc }))), desc, false, o, l);
    if (desc) return followed(own(offset, limit), (o, l) => byIds(without([name], 1))(o, l), offset, limit);
    const zero = without([name], 1);
    const first = offset < zero.count ? byIds(zero)(offset, Math.min(limit, zero.count - offset)) : { places: [], of: 0 };
    return followed({ ...first, of: zero.count }, own, offset, limit);
  }
  return byTitle(state, matches, dir === "desc", offset, limit).places;
}

/** The rows of a list that are also in each of some sets, and in none of others. */
function narrowed(state: IndexState, { parts }: Matches, all: ((part: Part, i: number) => Rows)[], none: (part: Part, i: number) => Rows[]): Matches {
  const own = parts.map((m, i): Counted => (m.count === 0 ? m : both([m.rows, ...all.map((of) => of(state.parts[i]!, i))], none(state.parts[i]!, i), state.parts[i]!.n)));
  return { parts: own, count: own.reduce((n, m) => n + m.count, 0) };
}

/** Whether taking every row of the list is fewer turns than going through its parts, `size` places of them at most, until `need` rows are found. */
const isShort = (state: IndexState, count: number, need: number, size: number, lanes: number): boolean => count * 1.5 < Math.min(size, passed(state, count, need)) + 64 * lanes;
const passed = (state: IndexState, count: number, need: number): number => (need * state.size) / count;

// ---- by a number ----

/** A part's rows (or some of them) in the order of a number, then of the id. */
interface Run {
  i: number;
  size: number;
  rows: (from: number, to: number) => Uint16Array;
  /** NaN for a row the run is not to give. */
  value: NumberOf;
  /** Gone through from the last to the first. */
  back?: boolean;
  /** Its order is the rows' own, so those before the first of a list are passed over at once. */
  byRow?: boolean;
  /** The first number a row is met with is its own: a row met again has only a worse one. */
  firstIsOwn?: boolean;
  /** Rows of one number are not in the order asked: they are taken all together. */
  loose?: boolean;
  /** Of a row met in several runs: the number this run has it by, and whether this is the one that gives it. */
  own?: NumberOf;
  gives?: (row: number) => boolean;
}

function numberRun(part: Part, i: number, field: string, desc: boolean): Run[] {
  if (field === "year" && part.head.follows.includes(field)) return [{ ...datedRun(part, i, desc), value: part.numbers(field), loose: true }];
  const { at } = part.numberAt(field);
  // A field that follows from another has the order of that: the ids of one minute are in the order of its seconds.
  return at ? [{ i, size: at.count, rows: (from, to) => part.order(at, from, to), value: part.numbers(field), back: desc, loose: part.head.follows.includes(field) }] : [];
}

/** The rows with a date are a part's first, newest first. */
function datedRun(part: Part, i: number, desc: boolean): Run {
  const { dated } = part.head;
  const released = part.numbers("released");
  return { i, size: dated, byRow: true, rows: (from, to) => rowsFrom(from, to), value: (row) => (row < dated ? released(row) : NaN), back: !desc, loose: !desc };
}

function rowsFrom(from: number, to: number): Uint16Array {
  const rows = new Uint16Array(to - from);
  for (let k = 0; k < rows.length; k++) rows[k] = from + k;
  return rows;
}

/** The age fields of the genders listed. */
const listedAges = (which: "youngest" | "oldest", genders: string[]): string[] =>
  Object.entries(ALL_AGE_FIELDS).filter(([gender]) => showsLooks(gender, genders)).map(([, fields]) => fields[which]);

/** The youngest or oldest among some fields: each field's rows in its own order, a row given by the first field that has the age. */
function ageRuns(part: Part, i: number, which: "youngest" | "oldest", fields: string[], desc: boolean): Run[] {
  const known = fields.filter((f) => part.head.numbers[f]);
  if (known.length === 1) return numberRun(part, i, known[0]!, desc);
  // Of the youngest, youngest first, each run gives a row by its own age: the least of them is the row's, and is met first.
  if (desc === (which === "oldest")) return known.map((field) => ({ ...numberRun(part, i, field, desc)[0]!, firstIsOwn: true }));
  const ages = known.map((f) => part.numbers(f));
  const better = which === "youngest" ? (v: number, than: number) => v < than : (v: number, than: number) => v > than;
  const value: NumberOf = (row) => {
    let found = NaN;
    for (const age of ages) {
      const v = age(row);
      if (v === v && (found !== found || better(v, found))) found = v;
    }
    return found;
  };
  return known.map((field, g) => {
    const at = part.head.numbers[field]!;
    return { i, size: at.count, rows: (from, to) => part.order(at, from, to), value, back: desc, own: ages[g]!, gives: (row) => ages.findIndex((age) => age(row) === value(row)) === g };
  });
}

/** Rows as they are found, each with a number. */
class Found {
  keys = new Float64Array(1024);
  places = new Uint32Array(1024);
  count = 0;
  add(key: number, i: number, row: number): void {
    if (this.count === this.keys.length) {
      const [keys, places] = [new Float64Array(this.count * 2), new Uint32Array(this.count * 2)];
      keys.set(this.keys);
      places.set(this.places);
      [this.keys, this.places] = [keys, places];
    }
    this.keys[this.count] = key;
    this.places[this.count++] = i * 65_536 + row;
  }
  private readonly met = new Map<number, number>();
  /** Add a row, or, when it is there with a larger number, give it this one. */
  addLeast(key: number, i: number, row: number): void {
    const place = i * 65_536 + row;
    const at = this.met.get(place);
    if (at === undefined) {
      this.met.set(place, this.count);
      this.add(key, i, row);
    } else if (key < this.keys[at]!) this.keys[at] = key;
  }
  sorted(): Float64Array {
    return this.keys.slice(0, this.count).sort();
  }
}
/** The first row of a bitmap, and the last before `end`; past either end when there is none. */
function firstOf(bits: Uint32Array): number {
  let w = 0;
  while (w < bits.length && bits[w] === 0) w++;
  return w === bits.length ? w * 32 : w * 32 + 31 - Math.clz32(bits[w]! & -bits[w]!);
}
function lastOf(bits: Uint32Array, end: number): number {
  if (end === 0) return -1;
  let w = (end - 1) >>> 5;
  let own = end & 31 ? (bits[w]! & (2 ** (end & 31) - 1)) >>> 0 : (bits[w] ?? 0);
  while (own === 0 && w > 0) own = bits[--w]!;
  return own === 0 ? -1 : w * 32 + 31 - Math.clz32(own);
}
const placeOf = (at: number): Place => [Math.floor(at / 65_536), at % 65_536];

/** A number and the start of an id as one: the number, below 2^32, and 21 bits of `idKey`. */
const VALUE_STEP = 2 ** 21;
const ID_STEP = 2 ** 13;

/** Where a list asked far down is begun: how many of its rows are before that, and how many of each part's places. */
interface Skip {
  count: number;
  done: number[];
}

function byNumber(state: IndexState, matches: Matches, runs: Run[], desc: boolean, idDesc: boolean, offset: number, limit: number, skip: Skip | null = null): Taken {
  if (matches.count === 0 || runs.length === 0) return { places: [], of: 0 };
  const before = skip?.count ?? 0;
  const need = offset + limit - before;
  const found = new Found();
  const sign = desc ? -1 : 1;
  const ids = new Map<number, NumberOf>();
  const keyFor = ({ i, value }: Run) => {
    const id = ids.get(i) ?? state.parts[i]!.idKeys();
    ids.set(i, id);
    return idDesc ? (row: number) => sign * value(row) * VALUE_STEP + VALUE_STEP - 1 - Math.floor(id(row) / ID_STEP) : (row: number) => sign * value(row) * VALUE_STEP + Math.floor(id(row) / ID_STEP);
  };
  const size = runs.reduce((n, r) => n + r.size, 0);
  if (isShort(state, matches.count, need, size, runs.length)) {
    const known = new Set<number>();
    for (const run of runs) {
      const { i } = run;
      if (known.has(i) && !run.firstIsOwn) continue;
      known.add(i);
      const key = keyFor(run);
      const { rows, count } = matches.parts[i]!;
      const own = listed(rows, count, state.parts[i]!.n);
      for (let k = 0; k < own.length; k++) {
        const v = key(own[k]!);
        if (v !== v) continue;
        if (run.firstIsOwn) found.addLeast(v, i, own[k]!);
        else found.add(v, i, own[k]!);
      }
    }
    return sliced(state, found, idDesc, offset, limit, 0);
  }
  let lanes = runs.map((run) => {
    const { rows } = matches.parts[run.i]!;
    return { run, key: keyFor(run), has: rows === ALL ? null : toBits(rows, state.parts[run.i]!.n), done: skip?.done[run.i] ?? 0, front: -Infinity };
  });
  if (!skip) for (const l of lanes) if (l.run.byRow && l.has) l.done = Math.min(l.run.size, l.run.back ? l.run.size - 1 - lastOf(l.has, l.run.size) : firstOf(l.has));
  let step = Math.max(64, Math.min(8192, Math.ceil((passed(state, matches.count, need) * 1.3) / runs.length)));
  for (;;) {
    lanes = lanes.filter((l) => l.done < l.run.size);
    // Done when no row still to come can be before the last one needed.
    const last = found.count >= need ? found.sorted()[need - 1]! : Infinity;
    const active = lanes.filter((l) => l.front <= last);
    if (active.length === 0) break;
    if (last === Infinity && found.count > 0) step = Math.min(16_384, step * 2);
    for (const lane of active) {
      const { run, has, key } = lane;
      const to = Math.min(run.size, lane.done + step);
      const rows = run.back ? run.rows(run.size - to, run.size - lane.done) : run.rows(lane.done, to);
      lane.done = to;
      for (let k = 0; k < rows.length; k++) {
        const r = rows[k]!;
        if (has && ((has[r >>> 5]! >>> (r & 31)) & 1) === 0) continue;
        if (run.gives && !run.gives(r)) continue;
        const v = key(r);
        if (v !== v) continue;
        if (run.firstIsOwn) found.addLeast(v, run.i, r);
        else found.add(v, run.i, r);
      }
      const end = rows[run.back ? 0 : rows.length - 1]!;
      const front = run.loose || run.own ? sign * (run.own ?? run.value)(end) * VALUE_STEP : key(end);
      if (front === front) lane.front = front;
    }
  }
  return sliced(state, found, idDesc, offset - before, limit, before);
}

/** Of rows found with their numbers, those at the places asked: only those around them are compared in full. */
function sliced(state: IndexState, found: Found, idDesc: boolean, offset: number, limit: number, before: number): Taken {
  const of = before + found.count;
  const keys = found.sorted();
  if (offset >= keys.length) return { places: [], of };
  const first = keys[offset]!;
  const last = keys[Math.min(keys.length, offset + limit) - 1]!;
  const near: { key: number; id: string; at: number }[] = [];
  let less = 0;
  for (let k = 0; k < found.count; k++) {
    const key = found.keys[k]!;
    if (key < first) less++;
    else if (key <= last) near.push({ key, id: "", at: found.places[k]! });
  }
  near.sort((a, b) => a.key - b.key);
  // Ids are read only for those whose number another has.
  for (let k = 0; k < near.length; k++) {
    if (near[k - 1]?.key !== near[k]!.key && near[k + 1]?.key !== near[k]!.key) continue;
    const [i, row] = placeOf(near[k]!.at);
    near[k]!.id = state.parts[i]!.id(row);
  }
  const way = idDesc ? -1 : 1;
  near.sort((a, b) => a.key - b.key || (a.id < b.id ? -way : a.id > b.id ? way : 0));
  return { places: near.slice(offset - less, offset - less + limit).map(({ at }) => placeOf(at)), of };
}

// ---- far down by date ----

/** From here on a list by date is not gone through from its start. */
const FAR = 2000;
/** How many words of a bitmap are counted together. */
const TALLY = 32;

/**
 * Where to begin a list by date: at the furthest date with at most `offset` of its rows before it. Rows
 * are in that order, so those a part has before a date are counted by the word.
 */
function skipDates(state: IndexState, matches: Matches, desc: boolean, offset: number): Skip | null {
  if (offset < FAR) return null;
  const parts = state.parts.flatMap((part, i) => {
    const { rows, count } = matches.parts[i]!;
    if (count === 0) return [];
    const has = rows === ALL ? null : toBits(rows, part.n);
    const tally = [0];
    if (has) for (let w = 0; w < has.length; w += TALLY) tally.push(tally[tally.length - 1]! + countBits(has, w, Math.min(has.length, w + TALLY)));
    /** How many of the list's rows are among the part's first `end`. */
    const upTo = (end: number): number => {
      if (!has) return end;
      const w = end >>> 5;
      const rest = end & 31 ? countBits(Uint32Array.of((has[w]! & (2 ** (end & 31) - 1)) >>> 0)) : 0;
      return tally[Math.floor(w / TALLY)]! + countBits(has, w - (w % TALLY), w) + rest;
    };
    return [{ i, part, upTo, dated: part.head.dated, all: upTo(part.head.dated) }];
  });
  /** How many rows of a part come before those of a date: the newer ones, or the older. */
  const done = (p: (typeof parts)[number], date: number): number => (desc ? p.part.firstReleased(date) : p.dated - p.part.firstReleased(date - 1));
  const before = (date: number): number => parts.reduce((n, p) => n + (desc ? p.upTo(done(p, date)) : p.all - p.upTo(p.dated - done(p, date))), 0);
  let near = desc ? 2 ** 33 : -(2 ** 33);
  let far = -near;
  while (Math.abs(far - near) > 1) {
    const mid = Math.floor((near + far) / 2);
    if (before(mid) <= offset) near = mid;
    else far = mid;
  }
  const at: number[] = [];
  for (const p of parts) at[p.i] = done(p, near);
  return { count: before(near), done: at };
}

// ---- by title ----

/**
 * By title, then id. Of a row's title only the block it is in is looked at, which says between which
 * two numbers it lies; the titles themselves are read for the rows that may be on the page.
 */
function byTitle(state: IndexState, matches: Matches, desc: boolean, offset: number, limit: number): Taken {
  if (matches.count === 0) return { places: [], of: 0 };
  const need = offset + limit;
  // Each row by the most its title can be; `lows` has the least.
  const found = new Found();
  let lows = new Float64Array(1024);
  const add = (lo: number, hi: number, i: number, place: number): void => {
    if (found.count === lows.length) {
      const more = new Float64Array(lows.length * 2);
      more.set(lows);
      lows = more;
    }
    lows[found.count] = lo;
    found.add(hi, i, place);
  };
  const lanes = state.parts.flatMap((part, i) => {
    const { rows, count } = matches.parts[i]!;
    if (count === 0) return [];
    const numbers = part.titleNumbers();
    const after = (b: number): number => (b + 1 < numbers.length ? numbers[b + 1]! : Infinity);
    const least = desc ? (b: number) => -after(b) : (b: number) => numbers[b]!;
    const most = desc ? (b: number) => -numbers[b]! : after;
    return [{ i, part, rows, count, least, most, blocks: numbers.length, done: 0, front: -Infinity }];
  });
  if (isShort(state, matches.count, need, state.size, lanes.length)) {
    for (const { i, part, rows, count, least, most } of lanes) {
      const places = part.titlePlaces();
      const own = listed(rows, count, part.n);
      for (let k = 0; k < own.length; k++) {
        const place = places[own[k]!]!;
        const b = Math.floor(place / TITLE_BLOCK);
        add(least(b), most(b), i, place);
      }
    }
  } else {
    const has = new Map(lanes.map(({ i, part, rows }) => [i, rows === ALL ? null : toBits(rows, part.n)]));
    let step = Math.max(2, Math.min(256, Math.ceil((passed(state, matches.count, need) * 1.3) / lanes.length / TITLE_BLOCK)));
    for (;;) {
      const last = found.count >= need ? found.sorted()[need - 1]! : Infinity;
      const active = lanes.filter((l) => l.done < l.blocks && l.front <= last);
      if (active.length === 0) break;
      if (last === Infinity && found.count > 0) step = Math.min(512, step * 2);
      for (const lane of active) {
        const { i, part, blocks } = lane;
        const to = Math.min(blocks, lane.done + step);
        const [first, end] = desc ? [blocks - to, blocks - lane.done] : [lane.done, to];
        const from = first * TITLE_BLOCK;
        const rows = part.byTitle(from, Math.min(part.n, end * TITLE_BLOCK));
        const bits = has.get(i);
        for (let k = 0; k < rows.length; k++) {
          const r = rows[k]!;
          if (bits && ((bits[r >>> 5]! >>> (r & 31)) & 1) === 0) continue;
          const b = first + Math.floor(k / TITLE_BLOCK);
          add(lane.least(b), lane.most(b), i, from + k);
        }
        lane.done = to;
        lane.front = lane.most(desc ? first : end - 1);
      }
    }
  }
  const of = found.count;
  if (offset >= of) return { places: [], of };
  // Before the page for certain: those whose most is less than the least of all but `offset` rows. After it, likewise.
  const least = lows.slice(0, of).sort()[offset]!;
  const most = found.sorted()[Math.min(of, need) - 1]!;
  const near: { key: string; i: number; row: number; start: number }[] = [];
  let before = 0;
  for (let k = 0; k < of; k++) {
    if (found.keys[k]! < least) before++;
    else if (lows[k]! <= most) {
      const [i, place] = placeOf(found.places[k]!);
      const part = state.parts[i]!;
      near.push({ ...part.titleAt(place), i, start: 0 });
    }
  }
  const way = desc ? -1 : 1;
  near.sort((a, b) => (a.key < b.key ? -way : a.key > b.key ? way : 0));
  // Of one title many Scenes may have, ids are compared only when it is on the page.
  const [from, to] = [offset - before, Math.min(near.length, offset - before + limit)];
  const [first, last] = [near[from]!.key, near[to - 1]!.key];
  const start = near.findIndex((r) => r.key === first);
  let end = to;
  while (end < near.length && near[end]!.key === last) end++;
  const page = near.slice(start, end);
  const starts = new Map<number, NumberOf>();
  for (const row of page) {
    let start = starts.get(row.i);
    if (!start) starts.set(row.i, (start = state.parts[row.i]!.idKeys()));
    row.start = start(row.row);
  }
  page.sort((a, b) => (a.key < b.key ? -way : a.key > b.key ? way : a.start - b.start || (state.parts[a.i]!.id(a.row) < state.parts[b.i]!.id(b.row) ? -1 : 1)));
  return { places: page.slice(from - start, to - start).map(({ i, row }) => [i, row]), of };
}

// ---- a text search, best first ----

/** Those with every word in the title first, then those with fewer words in all, then by title. */
function bestFirst(state: IndexState, matches: Matches, text: string, offset: number, limit: number): Place[] {
  const words = soughtWords(text);
  const titled = (part: Part, i: number): Rows => both(words.map((w) => state.word(i, w).inTitle), [], part.n).rows;
  const first = byWords(state, narrowed(state, matches, [titled], () => []), offset, limit);
  return followed(first, (o, l) => byWords(state, narrowed(state, matches, [], (part, i) => [titled(part, i)]), o, l), offset, limit);
}

/** With at most this many Scenes found, each one's words are looked at. */
const FEW_FOUND = 20_000;

/** From the fewest words on, and by title among those of one number, until the page is full. */
function byWords(state: IndexState, matches: Matches, offset: number, limit: number): Taken {
  if (offset >= matches.count) return { places: [], of: matches.count };
  const withWords = matches.count < FEW_FOUND ? wordsOfEach(state, matches) : wordsInOrder(state, matches);
  const most = Math.max(...matches.parts.map(({ count }, i) => (count === 0 ? 0 : state.parts[i]!.head.words.steps.at.at(-1)![0])));
  const places: Place[] = [];
  let from = 0;
  for (let w = 0; w <= most && places.length < limit; w++) {
    const parts = withWords(w);
    const count = parts.reduce((n, p) => n + p.count, 0);
    if (from + count > offset) places.push(...byTitle(state, { parts, count }, false, Math.max(0, offset - from), limit - places.length).places);
    from += count;
  }
  return { places, of: matches.count };
}
/** A list's rows with so many words, by part. */
type WithWords = (words: number) => Counted[];

function wordsOfEach(state: IndexState, matches: Matches): WithWords {
  const known = matches.parts.map(({ rows, count }, i) => {
    const by = new Map<number, number[]>();
    if (count === 0) return by;
    const words = state.parts[i]!.numbers("words");
    for (const row of listed(rows, count, state.parts[i]!.n)) {
      const w = words(row);
      const have = by.get(w);
      if (have) have.push(row);
      else by.set(w, [row]);
    }
    return by;
  });
  return (w) => known.map((by) => ({ rows: Uint16Array.from(by.get(w) ?? []), count: by.get(w)?.length ?? 0 }));
}
function wordsInOrder(state: IndexState, matches: Matches): WithWords {
  const parts = matches.parts.map(({ rows, count }, i) => (count === 0 ? null : { ofWords: state.parts[i]!.ofWords(), has: rows === ALL ? null : toBits(rows, state.parts[i]!.n) }));
  return (w) => parts.map((p) => {
    if (!p) return { rows: NONE, count: 0 };
    const own = p.ofWords(w);
    const { has } = p;
    const rows = has ? own.filter((r) => ((has[r >>> 5]! >>> (r & 31)) & 1) === 1) : own.slice();
    return { rows: rows.sort(), count: rows.length };
  });
}
