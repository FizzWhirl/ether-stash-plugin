// Scene ids as 16 bytes: a UUID, ThePornDB's `tpdb-` before one, a Local Scene's `local-` before 32
// digits. An id of any other shape (a test's, another adapter's one day) is kept as its text.
//
// `idKey` is a number in the order of the ids as text, but for ties, so that most comparisons need no text.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LOCAL = /^[0-9a-f]{32}$/;
/** In the order of their text: a digit or a to f, then `l`, then `t`. */
const STARTS = ["", "local-", "tpdb-"] as const;
export type Shape = 0 | 1 | 2 | 3;
/** An id kept as text. */
export const ODD = 3;

export function shapeOf(id: string): Shape {
  if (id.startsWith("tpdb-")) return UUID.test(id.slice(5)) ? 2 : ODD;
  if (id.startsWith("local-")) return LOCAL.test(id.slice(6)) ? 1 : ODD;
  return UUID.test(id) ? 0 : ODD;
}

/** The 32 digits of an id of a known shape. */
export const digitsOf = (id: string, shape: Shape): string => (shape === 1 ? id.slice(6) : id.slice(STARTS[shape as 0]!.length).replace(/-/g, ""));

export const SPAN = 2 ** 32;
/** The first eight digits and which start it has: never more for one id than for another that comes after it. */
export function idKey(id: string): number {
  const start = id >= "tpdb-" ? 2 : id >= "local-" ? 1 : 0;
  const lead = STARTS[start]!;
  if (!id.startsWith(lead)) return start * SPAN + SPAN - 1;
  const first = id.slice(lead.length, lead.length + 8);
  if (/^[0-9a-f]{8}$/.test(first)) return start * SPAN + parseInt(first, 16);
  let digits = "";
  for (const c of first) {
    if (!/[0-9a-f]/.test(c)) {
      // What follows a letter that is no digit is as near as the digits on its side of it.
      if (c > "f") digits += "ffffffff";
      else if (c > "9") digits += "9ffffffff";
      break;
    }
    digits += c;
  }
  return start * SPAN + parseInt(digits.slice(0, 8).padEnd(8, "0"), 16);
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
/** An id from its first four bytes as a number and the other twelve. */
export function idOfBytes(shape: Shape, high: number, low: Uint8Array, at: number): string {
  const first = (high >>> 0).toString(16).padStart(8, "0");
  let s = "";
  for (let i = 0; i < 12; i++) s += HEX[low[at + i]!];
  if (shape === 1) return `local-${first}${s}`;
  return `${STARTS[shape as 0]}${first}-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}-${s.slice(12)}`;
}
