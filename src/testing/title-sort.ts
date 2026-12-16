// Ether's sort title (`core.TitleSortKey`, `internal/core/sort_title.go` at 9e06f652a), the key
// Ether orders titles by (`sort_title`, compared byte-wise): lower case, invisible format
// characters dropped, leading punctuation and a leading English article ("the", "a", "an")
// dropped, Latin diacritics and ligatures folded to ASCII, and each run of digits padded to ten
// places so numbers sort as numbers (2 before 10).
//
// The double compares the keys as JS strings, by UTF-16 code units, where Ether compares UTF-8
// bytes: the two orders differ only between a character above U+FFFF and one in U+E000–U+FFFF,
// which no test title holds.

const NUMBER_WIDTH = 10;
const FORMAT = /\p{Cf}/gu;
const ALNUM = /[\p{L}\p{N}]/u;
const MARK = /\p{M}/u;
const LATIN = /\p{Script=Latin}/u;
const FOLDS: Record<string, string> = { æ: "ae", œ: "oe", ß: "ss", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i" };

function stripLeadingNonAlnum(s: string): string {
  const at = [...s].findIndex((ch) => ALNUM.test(ch));
  return at < 0 ? "" : [...s].slice(at).join("");
}

function stripLeadingArticle(l: string): string {
  for (const article of ["the", "a", "an"]) {
    if (!l.startsWith(article) || l.length <= article.length) continue;
    if (!/^\s/u.test(l.slice(article.length))) continue;
    const rest = l.slice(article.length + 1).trim();
    if (rest === "") return l;
    return stripLeadingNonAlnum(rest) || rest;
  }
  return l;
}

function fold(s: string): string {
  let out = "";
  let lastLatin = false;
  for (const ch of s) {
    if (lastLatin && MARK.test(ch)) continue;
    const folded = FOLDS[ch];
    if (folded !== undefined) {
      out += folded;
      lastLatin = true;
    } else if (LATIN.test(ch)) {
      out += ch.normalize("NFD").replace(/\p{M}/gu, "");
      lastLatin = true;
    } else {
      out += ch;
      lastLatin = false;
    }
  }
  return out;
}

const padNumbers = (s: string) => s.replace(/\d+/g, (run) => (run.replace(/^0+/, "") || "0").padStart(NUMBER_WIDTH, "0"));

// Ether stores each item's key (`sort_title`); the double keeps each title's once, as a sort asks it
// on every comparison (2026-12-04: the paging invariant's title sorts spent 285 s of the check here).
const KEY_OF_TITLE = new Map<string, string>();

/** The key Ether sorts a title by. */
export function titleSortKey(title: string): string {
  let key = KEY_OF_TITLE.get(title);
  if (key === undefined) KEY_OF_TITLE.set(title, (key = computeKey(title)));
  return key;
}

function computeKey(title: string): string {
  let l = title.replace(FORMAT, "").trim().toLowerCase();
  if (l === "") return "";
  l = stripLeadingNonAlnum(l) || l;
  l = stripLeadingArticle(l);
  return padNumbers(fold(l.replace(FORMAT, "").trim().toLowerCase()));
}
