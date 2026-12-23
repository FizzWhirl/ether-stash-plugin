// Product codes (`MIDE-709`, `SAVR-01242`): a label's letters, a dash, its number. One reading for
// every place that reads one: rule (f)'s code shortcut and Play's search (a code at a title's
// start), and ThePornDB's JAV titles (`theporndb/jav-movies.ts`: the code in `external_id`, a JAV
// title's copy among its movies, and a release named by one).
//
// The same code is written with more or fewer leading zeros (`SAVR-242`, `SAVR-0242`, `SAVR-00242`
// a catalogue pads to five digits), so two codes are compared as `normalCode` writes them.

const LABEL = "[A-Za-z]{2,6}";
const NUMBER = "\\d{3,6}";

/** A code at a title's start (`MIDE-709: (It's 1 in the Morning) …`), the number not run on into a word. */
const TITLE_CODE = new RegExp(`^(${LABEL})-(${NUMBER})(?![A-Za-z0-9])`);
/** A code alone (`savr-01242`, `savr00242`): ThePornDB's `external_id` of a JAV title. */
const BARE_CODE = new RegExp(`^(${LABEL})-?(${NUMBER})$`);
/** A code a release name starts with, after a bracketed tag or not, its number followed by a space or the end. */
const RELEASE_CODE = new RegExp(`^(?:\\[[^\\]]*\\]\\s*)?(${LABEL})-(${NUMBER})(?=\\s|$)`);

/** A code as releases write it: the label upper case, the number without leading zeros, three digits at least (`savr-01242` → `SAVR-1242`). */
export const normalCode = (label: string, number: string): string => `${label.toUpperCase()}-${number.replace(/^0+/, "").padStart(3, "0")}`;

/** The code a title starts with, as the title writes it (`MIDE-709`); null when none. */
export function titleCode(title: string): string | null {
  return TITLE_CODE.exec(title.trim())?.[0] ?? null;
}

/** A code given alone (`savr-01242`), or else the one a title starts with, as `normalCode` writes it; null when neither has one. */
export function productCode(code: string | null | undefined, title: string | null | undefined): string | null {
  const m = BARE_CODE.exec((code ?? "").trim()) ?? TITLE_CODE.exec((title ?? "").trim());
  return m ? normalCode(m[1]!, m[2]!) : null;
}

/** The code a release name starts with (`SAVR-242 …`, `[FHD] MIDE-709 …`), its label and number as written; null when none. */
export function releaseCodeParts(release: string): { label: string; number: string } | null {
  const m = RELEASE_CODE.exec(release.trim());
  return m ? { label: m[1]!, number: m[2]! } : null;
}

/** Whether two codes are the same code, however many leading zeros each writes (`SAVR-0242` and `SAVR-00242`). */
export function sameProductCode(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = productCode(a, null);
  return x !== null && x === productCode(b, null);
}
