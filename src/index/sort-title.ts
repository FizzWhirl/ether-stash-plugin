// The key Ether sorts a title by (`core.TitleSortKey`, `internal/core/sort_title.go`, v0.4.2-beta.10):
// lower case, invisible format characters dropped, leading punctuation and a leading English article
// dropped, Latin letters without their marks, and each run of digits made ten long so that 2 comes
// before 10. The test double has its own reading of the same source (`testing/title-sort.ts`).
//
// Keys are compared as JavaScript strings, by UTF-16 unit, where Ether compares UTF-8 bytes: they
// differ only for a character above U+FFFF beside one from U+E000 on.

const PLAIN = /^[\x20-\x7e]*$/;
const ARTICLE = /^(?:the|an|a)\s/;
const FOLDS: Record<string, string> = { æ: "ae", œ: "oe", ß: "ss", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i" };

const padded = (s: string): string => (/\d/.test(s) ? s.replace(/\d+/g, (run) => (run.replace(/^0+/, "") || "0").padStart(10, "0")) : s);

export function sortTitle(title: string): string {
  // Most titles; the rest of the work is by letter, which is dear in Ether's engine.
  const plain = PLAIN.test(title);
  const lower = (plain ? title : title.replace(/\p{Cf}/gu, "")).trim().toLowerCase();
  const unled = (s: string) => s.replace(plain ? /^[^a-z0-9]+/ : /^[^\p{L}\p{N}]+/u, "");
  let key = unled(lower) || lower;
  if (ARTICLE.test(key)) {
    const rest = key.replace(/^\S+\s/, "").trim();
    if (rest !== "") key = unled(rest) || rest;
  }
  return padded(plain ? key.trim() : folded(key.replace(/\p{Cf}/gu, "").trim().toLowerCase()));
}

/** Latin letters without their marks; a mark after any other letter stays. */
function folded(s: string): string {
  let out = "";
  let latin = false;
  for (const ch of s) {
    if (latin && /\p{M}/u.test(ch)) continue;
    const fold = FOLDS[ch];
    latin = fold !== undefined || /\p{Script=Latin}/u.test(ch);
    out += fold ?? (latin ? ch.normalize("NFD").replace(/\p{M}/gu, "") : ch);
  }
  return out;
}

const [LETTER_A, LETTER_Z] = [97, 122];
/**
 * The start of a key as a number, never more for one key than for another that comes after it. Nine
 * characters, up to the first that is no digit, letter or space: of those only the side of the letters counts.
 */
export function titleNumber(key: string): number {
  let number = 0;
  let at = 0;
  for (; at < 9; at++) {
    const c = key.charCodeAt(at);
    if (c !== c) break;
    if (c === 32) number = number * 41 + 2;
    else if (c >= 48 && c <= 57) number = number * 41 + c - 44;
    else if (c >= LETTER_A && c <= LETTER_Z) number = number * 41 + c - 83;
    else {
      number = number * 41 + (c < 32 ? 1 : c < 48 ? 3 : c < LETTER_A ? 13.5 : 40);
      at++;
      break;
    }
  }
  return number * 41 ** (9 - at);
}
