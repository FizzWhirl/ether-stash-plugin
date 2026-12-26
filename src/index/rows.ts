// Sets of a part's rows, and the loops over them. A row is a number below 65,536; a set is its rows
// in order (`Uint16Array`), or, for many, a bit each (`Uint32Array`), or every row.
//
// Ether's engine takes about 1 to 2 µs a turn of a loop, so what a page costs is turns: a bitmap of a
// full part is 2,048 words, and the sets of one question are taken together in one loop, not each in its own.

export const ALL = "all";
export type Rows = Uint16Array | Uint32Array | typeof ALL;

/** A set of more than one row in 16 is a bitmap: it is smaller, and one turn takes 32 rows. */
export const DENSE = 16;
export const isDense = (count: number, n: number): boolean => count * DENSE > n;
export const wordsFor = (n: number): number => (n + 31) >>> 5;
export const NONE = new Uint16Array(0);
export const isList = (rows: Rows): rows is Uint16Array => rows instanceof Uint16Array;

/** Set bits of each 11-bit number: a word is three of them. A table of 16 bits takes 70 ms to make in a new instance. */
const POP = new Uint8Array(2048);
for (let w = 1; w < 2048; w *= 2) for (let i = 0; i < w; i++) POP[w + i] = POP[i]! + 1;

export function countBits(bits: Uint32Array, from = 0, to = bits.length): number {
  const P = POP;
  let count = 0;
  for (let i = from; i < to; i++) {
    const w = bits[i]!;
    if (w) count += P[w & 2047]! + P[(w >>> 11) & 2047]! + P[w >>> 22]!;
  }
  return count;
}

export const countRows = (rows: Rows, n: number): number => (rows === ALL ? n : isList(rows) ? rows.length : countBits(rows));

/** The first `end` rows, as bits. */
export function firstBits(end: number, n: number): Uint32Array {
  const bits = new Uint32Array(wordsFor(n));
  bits.fill(0xffffffff, 0, end >>> 5);
  if (end & 31) bits[end >>> 5] = 2 ** (end & 31) - 1;
  return bits;
}

/** The rows `from` to `to`, `to` not among them. */
export function span(from: number, to: number, n: number): Rows {
  if (to <= from) return NONE;
  if (from === 0 && to === n) return ALL;
  if (!isDense(to - from, n)) {
    const rows = new Uint16Array(to - from);
    for (let i = 0; i < rows.length; i++) rows[i] = from + i;
    return rows;
  }
  const bits = firstBits(to, n);
  bits.fill(0, 0, from >>> 5);
  if (from & 31) bits[from >>> 5]! &= ~(2 ** (from & 31) - 1);
  return bits;
}

export function setBits(bits: Uint32Array, rows: Uint16Array): void {
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    bits[r >>> 5]! |= 1 << (r & 31);
  }
}

export function toBits(rows: Rows, n: number): Uint32Array {
  if (rows === ALL) return firstBits(n, n);
  if (!isList(rows)) return rows;
  const bits = new Uint32Array(wordsFor(n));
  setBits(bits, rows);
  return bits;
}

/** The rows in any of the sets. */
export function union(sets: Rows[], n: number): Rows {
  if (sets.includes(ALL)) return ALL;
  const some = (sets as (Uint16Array | Uint32Array)[]).filter((s) => s.length > 0);
  if (some.length <= 1) return some[0] ?? NONE;
  let total = 0;
  for (const s of some) total += isList(s) ? s.length : n;
  if (!isDense(total, n)) {
    const all = new Uint16Array(total);
    let at = 0;
    for (const s of some) {
      all.set(s, at);
      at += s.length;
    }
    all.sort();
    let kept = 1;
    for (let i = 1; i < total; i++) if (all[i] !== all[i - 1]) all[kept++] = all[i]!;
    return all.subarray(0, kept);
  }
  const at = some.findIndex((s) => !isList(s));
  const bits = at < 0 ? new Uint32Array(wordsFor(n)) : (some[at] as Uint32Array).slice();
  some.forEach((s, i) => {
    if (i === at) return;
    if (isList(s)) setBits(bits, s);
    else for (let w = 0; w < bits.length; w++) bits[w]! |= (s as Uint32Array)[w]!;
  });
  return bits;
}

/** Of a list, the rows a bitmap has (`want` 1) or has not (0). */
function kept(rows: Uint16Array, bits: Uint32Array, want: 0 | 1): Uint16Array {
  const out = new Uint16Array(rows.length);
  let c = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (((bits[r >>> 5]! >>> (r & 31)) & 1) === want) out[c++] = r;
  }
  return out.subarray(0, c);
}

/** Of a list, the rows another has (`want` true) or has not: both in order. */
function merged(rows: Uint16Array, other: Uint16Array, want: boolean): Uint16Array {
  const out = new Uint16Array(rows.length);
  let c = 0;
  let j = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    while (j < other.length && other[j]! < r) j++;
    if ((other[j] === r) === want) out[c++] = r;
  }
  return out.subarray(0, c);
}

export interface Counted {
  rows: Rows;
  count: number;
}

/** `both`, where nobody asks how many: a set alone is not counted. */
export function among(all: Rows[], none: Rows[], n: number): Rows {
  const must = all.filter((s) => s !== ALL);
  return must.length <= 1 && none.every((s) => s.length === 0) ? (must[0] ?? ALL) : both(all, none, n).rows;
}

/** The rows in each of `all` and in none of `none`, counted. */
export function both(all: Rows[], none: Rows[], n: number): Counted {
  if (none.includes(ALL)) return { rows: NONE, count: 0 };
  const must = all.filter((s) => s !== ALL) as (Uint16Array | Uint32Array)[];
  const not = (none as (Uint16Array | Uint32Array)[]).filter((s) => s.length > 0);
  if (must.length + not.length === 0) return { rows: ALL, count: n };
  if (must.some((s) => s.length === 0)) return { rows: NONE, count: 0 };
  if (must.length === 1 && not.length === 0) return { rows: must[0]!, count: countRows(must[0]!, n) };
  const lists = must.filter(isList).sort((a, b) => a.length - b.length);
  let small = lists[0];
  if (small) {
    for (const s of must) if (s !== small && s !== lists[0]) small = isList(s) ? (s.length > 1024 ? kept(small, toBits(s, n), 1) : merged(small, s, true)) : kept(small, s, 1);
    for (const s of not) small = isList(s) ? (s.length > 1024 ? kept(small, toBits(s, n), 0) : merged(small, s, false)) : kept(small, s, 0);
    return { rows: small, count: small.length };
  }
  const ands = must as Uint32Array[];
  // What is left out goes into one bitmap when it is not one already.
  const nots: Uint32Array[] = (not.filter((s) => !isList(s)) as Uint32Array[]).slice();
  const out = new Uint32Array(wordsFor(n));
  const few = not.filter(isList);
  if (few.length > 0) {
    const base = nots.length > 0 ? nots.pop()!.slice() : new Uint32Array(out.length);
    for (const s of few) setBits(base, s);
    nots.push(base);
  }
  if (ands.length === 0) ands.push(firstBits(n, n));
  // At most three sets and two left out in the counting loop; the rest are folded in before it.
  while (ands.length > 3) ands.splice(0, 3, meet(ands[0]!, ands[1]!, ands[2]!));
  while (nots.length > 2) nots.splice(0, 2, join(nots[0]!, nots[1]!));
  return { rows: out, count: counted(out, ands, nots) };
}

function meet(a: Uint32Array, b: Uint32Array, c: Uint32Array): Uint32Array {
  const out = new Uint32Array(a.length);
  for (let i = 0; i < out.length; i++) out[i] = a[i]! & b[i]! & c[i]!;
  return out;
}
function join(a: Uint32Array, b: Uint32Array): Uint32Array {
  const out = new Uint32Array(a.length);
  for (let i = 0; i < out.length; i++) out[i] = a[i]! | b[i]!;
  return out;
}

/** One loop for each number of sets: a word taken once, and none for a set that is not there. */
function counted(out: Uint32Array, ands: Uint32Array[], nots: Uint32Array[]): number {
  const P = POP;
  const len = out.length;
  const [a, b, c] = ands as [Uint32Array, Uint32Array, Uint32Array];
  const [x, y] = nots as [Uint32Array, Uint32Array];
  let count = 0;
  let w = 0;
  switch (ands.length * 3 + nots.length) {
    case 3:
      for (let i = 0; i < len; i++) if ((w = a[i]!)) count += P[(out[i] = w) & 2047]! + P[(w >>> 11) & 2047]! + P[w >>> 22]!;
      break;
    case 4:
      for (let i = 0; i < len; i++) if ((w = (a[i]! & ~x[i]!) >>> 0)) count += P[(out[i] = w) & 2047]! + P[(w >>> 11) & 2047]! + P[w >>> 22]!;
      break;
    case 5:
      for (let i = 0; i < len; i++) if ((w = (a[i]! & ~(x[i]! | y[i]!)) >>> 0)) count += P[(out[i] = w) & 2047]! + P[(w >>> 11) & 2047]! + P[w >>> 22]!;
      break;
    case 6:
      for (let i = 0; i < len; i++) if ((w = (a[i]! & b[i]!) >>> 0)) count += P[(out[i] = w) & 2047]! + P[(w >>> 11) & 2047]! + P[w >>> 22]!;
      break;
    case 7:
      for (let i = 0; i < len; i++) if ((w = (a[i]! & b[i]! & ~x[i]!) >>> 0)) count += P[(out[i] = w) & 2047]! + P[(w >>> 11) & 2047]! + P[w >>> 22]!;
      break;
    case 8:
      for (let i = 0; i < len; i++) if ((w = (a[i]! & b[i]! & ~(x[i]! | y[i]!)) >>> 0)) count += P[(out[i] = w) & 2047]! + P[(w >>> 11) & 2047]! + P[w >>> 22]!;
      break;
    case 9:
      for (let i = 0; i < len; i++) if ((w = (a[i]! & b[i]! & c[i]!) >>> 0)) count += P[(out[i] = w) & 2047]! + P[(w >>> 11) & 2047]! + P[w >>> 22]!;
      break;
    case 10:
      for (let i = 0; i < len; i++) if ((w = (a[i]! & b[i]! & c[i]! & ~x[i]!) >>> 0)) count += P[(out[i] = w) & 2047]! + P[(w >>> 11) & 2047]! + P[w >>> 22]!;
      break;
    default:
      for (let i = 0; i < len; i++) if ((w = (a[i]! & b[i]! & c[i]! & ~(x[i]! | y[i]!)) >>> 0)) count += P[(out[i] = w) & 2047]! + P[(w >>> 11) & 2047]! + P[w >>> 22]!;
  }
  return count;
}

/** How many of `rows` a set has. */
export function overlap(rows: Rows, count: number, set: Rows, n: number): number {
  if (set === ALL) return count;
  if (rows === ALL) return countRows(set, n);
  return both([rows, set], [], n).count;
}

/** Every row of a set, in order. */
export function listed(rows: Rows, count: number, n: number): Uint16Array {
  if (rows !== ALL && isList(rows)) return rows;
  const out = new Uint16Array(count);
  let c = 0;
  if (rows === ALL) {
    for (; c < n; c++) out[c] = c;
    return out;
  }
  for (let i = 0; i < rows.length; i++) {
    let w = rows[i]!;
    while (w) {
      const low = w & -w;
      out[c++] = i * 32 + 31 - Math.clz32(low);
      w ^= low;
    }
  }
  return out;
}

/** The row at a place of a set, places counted from 0 in row order. */
export function rowAt(rows: Rows, place: number): number {
  if (rows === ALL) return place;
  if (isList(rows)) return rows[place]!;
  let left = place;
  for (let i = 0; ; i++) {
    let w = rows[i]!;
    if (!w) continue;
    const here = POP[w & 2047]! + POP[(w >>> 11) & 2047]! + POP[w >>> 22]!;
    if (left >= here) {
      left -= here;
      continue;
    }
    while (left-- > 0) w &= w - 1;
    return i * 32 + 31 - Math.clz32(w & -w);
  }
}
