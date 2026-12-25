// Product codes (`MIDE-709`, `SAVR-01242`): a label, a dash, its number. One reading for every
// place that reads one: rule (f)'s code shortcut and Play's search (a code at a title's start), and
// ThePornDB's JAV titles (`theporndb/jav-movies.ts`: the code in `external_id`, a JAV title's copy
// among its movies, and a release named by one).
//
// Read by shape, never by a list of labels:
// - a label is letters, or letters with digits before (`3DSVR`) or after them (`T28`), or two
//   groups whose first ends in digits (`FC2-PPV`);
// - letters straight after the number (`RMD-633AI`, `SGKI-104A`) and a part number of two digits
//   (`JKSR751-06`) belong to the code: with and without them are different titles. A `C` there marks
//   subtitles, so a title's is not read. `AI` set apart in a release name (`RMD-633 AI`) may
//   be the remaster, an edit of the plain title or a Performer's name: it is read as both titles',
//   and only in capitals, as `Ai` is a first name;
// - ThePornDB splits some of its five-digit numbers with a dash (`SW-01-078` is SW-01078,
//   `SAVR-012-02` SAVR-01202, between its neighbours' numbers): a dashed number of five digits
//   starting with 0. Only ThePornDB's `external_id` and title are read so (`productCode`): in
//   StashDB's code or a release name `-02` is a part.
// Not read, as a shop's own number looks the same: a number of one or two digits (`HUSR21-3`), a
// digit inside the label (`J99P-138`, as the shop's `h113sl-014`), digits before a label whose
// number is padded to five (`15ald-00730`), a label of one letter.
//
// The same code is written with more or fewer leading zeros (`SAVR-242`, `SAVR-0242`, `SAVR-00242`
// a catalogue pads to five digits), so two codes are compared as `writtenCode` writes them.

/** A code taken apart: `letters` after its number and its `part`, each "" when it has none. */
interface CodeParts { label: string; number: string; letters: string; part: string }

/** Where a code is read: a title's start, where a longer word is likelier than a label; a code given alone; a release name's start. */
type Place = "title" | "alone" | "release";

const LETTERS = "[Aa][Ii]|[ABD-Habd-h]";
const labelOf = (place: Place): string => `[A-Za-z]{2,${place === "title" ? 6 : 8}}`;
/** `AI` set apart from the number, in capitals. */
const AI_APART = "[-_ ]AI(?![A-Za-z0-9])";
const END: Record<Place, string> = { title: "(?![A-Za-z0-9]|-\\d)", alone: "$", release: `(?=\\s|$|${AI_APART})` };

function shapesOf(place: Place) {
  const label = labelOf(place), end = END[place];
  return {
    split: new RegExp(`^(\\d?${label})-(0\\d*)-(\\d+)${end}`),
    part: new RegExp(`^(\\d{0,3}${label})-?(\\d{3,6})-(\\d{2})${end}`),
    plain: new RegExp(`^(\\d{0,3}${label}|[A-Za-z]{1,6}\\d{1,3})-(\\d{3,6})(${LETTERS})?${end}`),
    grouped: new RegExp(`^([A-Za-z]{1,6}\\d{1,3}-[A-Za-z]{2,6})-(\\d{3,8})${end}`),
    joined: new RegExp(`^(${label})(\\d{3,6})(${LETTERS})?${end}`),
  };
}
const SHAPES = { title: shapesOf("title"), alone: shapesOf("alone"), release: shapesOf("release") };

/** `splits`: a number split with a dash is joined, as ThePornDB's own. */
function readCode(text: string, place: Place, splits = false): { code: CodeParts; written: string } | null {
  const shapes = SHAPES[place];
  const split = splits ? shapes.split.exec(text) : null;
  if (split && split[2]!.length + split[3]!.length === 5) {
    const number = split[2]! + split[3]!;
    return { code: { label: split[1]!, number, letters: "", part: "" }, written: `${split[1]}-${number}` };
  }
  const part = shapes.part.exec(text);
  if (part) return { code: { label: part[1]!, number: part[2]!, letters: "", part: part[3]! }, written: part[0] };
  // A code with no dash is one only where nothing else can stand.
  const m = shapes.plain.exec(text) ?? shapes.grouped.exec(text) ?? (place === "alone" ? shapes.joined.exec(text) : null);
  if (!m || (/^\d/.test(m[1]!) && /^0\d{4}/.test(m[2]!))) return null;
  return { code: { label: m[1]!, number: m[2]!, letters: m[3] ?? "", part: "" }, written: m[0] };
}

const AFTER_CODE_AI = new RegExp(`^${AI_APART}`);

const significant = (number: string): string => number.replace(/^0+/, "");

/**
 * A code as releases write it: upper case, the number without leading zeros, three digits at least
 * (`savr-01242` → `SAVR-1242`). One with a part has no dash before its number (`JKSR751-06`), so it
 * is never read as a split number.
 */
function writtenCode({ label, number, letters, part }: CodeParts): string {
  const digits = significant(number).padStart(3, "0");
  return part ? `${label.toUpperCase()}${digits}-${part}` : `${label.toUpperCase()}-${digits}${letters.toUpperCase()}`;
}

/** The code a title starts with, as the title writes it (`MIDE-709`); null when none. */
export function titleCode(title: string): string | null {
  return readCode(title.trim(), "title")?.written ?? null;
}

/** ThePornDB's code of a JAV title: one given alone (`savr-01242`), or else the one a title starts with, as `writtenCode` writes it; null when neither has one. */
export function productCode(code: string | null | undefined, title: string | null | undefined): string | null {
  const read = readCode((code ?? "").trim(), "alone", true) ?? readCode((title ?? "").trim(), "title", true);
  return read ? writtenCode(read.code) : null;
}

/**
 * The codes a release name starts with (`SAVR-242 …`, `[FHD] MIDE-709 …`), after a bracketed tag or
 * not, as `writtenCode` writes them, and the number as the name does; null when none. More than one
 * only with `AI` set apart: the plain code, then the remaster's.
 */
export function releaseCodes(release: string): { codes: string[]; number: string } | null {
  const name = release.trim().replace(/^\[[^\]]*\]\s*/, "");
  const read = readCode(name, "release");
  if (!read) return null;
  const { code, written } = read;
  const both = !code.letters && !code.part && AFTER_CODE_AI.test(name.slice(written.length));
  return { codes: [writtenCode(code), ...(both ? [writtenCode({ ...code, letters: "AI" })] : [])], number: code.number };
}

/** Whether two codes are the same code, however many leading zeros each writes (`SAVR-0242` and `SAVR-00242`). */
export function sameProductCode(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = productCode(a, null);
  return x !== null && x === productCode(b, null);
}

/** A part number after a code in a release name (`-06`), not the start of a date (`-26-05-10`) or a disc of one digit. */
const PART_AFTER = "[-_]\\d{2}(?![A-Za-z0-9]|[-_.]\\d{2}(?!\\d))";

/**
 * Whether a release name carries a dashed product code, padded with any zeros, its part and letters
 * the same; null when `code` is not one (the caller compares its words then). A `file`'s part number
 * (`ABC-123-01`) is a piece of the whole title, as `-A` and `-CD1` are.
 */
export function nameCarriesCode(code: string, release: string, file = false): boolean | null {
  const read = /-/.test(code) ? readCode(code.trim(), "alone")?.code : null;
  if (!read) return null;
  const { label, number, letters, part } = read;
  const anyCase = (s: string) => s.replace(/[A-Za-z]/g, (c) => `[${c.toUpperCase()}${c.toLowerCase()}]`);
  let after = `${anyCase(letters)}(?![A-Za-z0-9]${file ? "" : `|${PART_AFTER}`})`;
  if (part) after = `[-_. ]${part}(?![A-Za-z0-9]|[-_. ]\\d{2}(?!\\d))`;
  else if (/^ai$/i.test(letters)) after = `(?:${anyCase(letters)}(?![A-Za-z0-9])|${AI_APART})`;
  return new RegExp(`(?<![A-Za-z0-9])${anyCase(label).replace("-", "[^A-Za-z0-9]*")}[^A-Za-z0-9]*(?=\\d{3})0*${significant(number)}${after}`).test(release);
}
