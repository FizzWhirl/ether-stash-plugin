// Titles and words as a part keeps them: in order, each as how much of the one before it starts with
// and the rest, and in that rest one byte for each common piece of English (`PIECES`). A title's sort
// key takes 18 bytes so, where it has 32 letters after that start (titles of recorded searches, 2026-12-26).

import { utf8Encode } from "../sources/bytes.ts";
import { textOf } from "./bytes.ts";

/** Pieces of two to five letters, most of them the commonest of those titles. Their places are in what is stored: none may move. */
const PIECES = (" a| and| b| c| d| f| g| h| in | l| m|ver| o| p| r| s| t| the| w|a |ab|ac|al|an|and |ar|as|at|be|bi|bl|ch|all|ck|co|d |de|di|e |ea|ed|ee|el|en|er|es|et|you|fo|fu|g |ge|gh|her |ho|ers|ent|ic|ie|il|in|ing|ing |ion|ir|is|ist|it" +
  "|ith |jo|k |ke|ki|l |la|le|li|ll|lo|m |ma|me|my |n |na|ne|ng|o |oc|of|om|on|oo|or|ot|ou|r |ra|re|er |ri|ro|ed |s |sa|se|sh|ss|st|ay|t |ta|te|th|the |ti|to|ts|uc|un|ur|us|ut|ve|out|with|y ").split("|");
const FIRST_PIECE = 128;
/** The rest of the text is UTF-8. */
const PLAIN = 255;
/** What a byte says, but for `PLAIN`. */
const SAYS = Array.from({ length: PLAIN }, (_, i) => (i < FIRST_PIECE ? String.fromCharCode(i) : (PIECES[i - FIRST_PIECE] ?? "")));
/** Pieces by their first two letters (`first * 128 + second`), the longest first. */
const STARTING: ([piece: string, code: number][] | undefined)[] = new Array(128 * 128);
PIECES.map((p, i): [string, number] => [p, FIRST_PIECE + i]).sort((a, b) => b[0].length - a[0].length).forEach((p) => {
  const start = p[0].charCodeAt(0) * 128 + p[0].charCodeAt(1);
  STARTING[start] = [...(STARTING[start] ?? []), p];
});

/** Bytes as they are gathered. */
export class Bytes {
  data = new Uint8Array(1024);
  size = 0;
  room(more: number): void {
    if (this.size + more <= this.data.length) return;
    const larger = new Uint8Array(Math.max(this.size + more, this.data.length * 2));
    larger.set(this.data.subarray(0, this.size));
    this.data = larger;
  }
  add(more: Uint8Array): void {
    this.room(more.length);
    this.data.set(more, this.size);
    this.size += more.length;
  }
  number(v: number): void {
    this.room(5);
    let left = v;
    while (left > 127) {
      this.data[this.size++] = (left & 127) | 128;
      left >>>= 7;
    }
    this.data[this.size++] = left;
  }
  /** The part of `text` the one before it does not start with, and how much it does. */
  text(text: string, before: string): void {
    let same = 0;
    const most = Math.min(text.length, before.length);
    while (same < most && text.charCodeAt(same) === before.charCodeAt(same)) same++;
    // Never between the two halves of one letter.
    if (same > 0 && (text.charCodeAt(same - 1) & 0xfc00) === 0xd800) same--;
    this.number(same);
    const own = lettersOf(text, same);
    this.number(own.length);
    this.add(own);
  }
}

const letters = new Uint8Array(4096);
/** The rest of a text from a place on, as its bytes: good until the next is asked. */
function lettersOf(text: string, from: number): Uint8Array {
  const { length } = text;
  let count = 0;
  let c = text.charCodeAt(from);
  for (let i = from; i < length; ) {
    if (c > 127 || count > 4000) {
      const rest = utf8Encode(text.slice(i));
      const all = new Uint8Array(count + 1 + rest.length);
      all.set(letters.subarray(0, count));
      all[count] = PLAIN;
      all.set(rest, count + 1);
      return all;
    }
    const second = text.charCodeAt(i + 1);
    const pieces = second < 128 ? STARTING[c * 128 + second] : undefined;
    let code = c;
    let size = 1;
    if (pieces) {
      for (const [piece, own] of pieces) {
        if (piece.length > 2 && !text.startsWith(piece, i)) continue;
        code = own;
        size = piece.length;
        break;
      }
    }
    letters[count++] = code;
    i += size;
    c = size === 1 ? second : text.charCodeAt(i);
  }
  return letters.subarray(0, count);
}

/** The texts `Bytes.text` wrote, one after another. */
export class Texts {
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
      if (c === PLAIN) {
        rest += textOf(data.slice(i + 1, end));
        break;
      }
      rest += SAYS[c]!;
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
