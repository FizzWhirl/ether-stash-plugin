// Names and titles as the add-on compares them across sources (ThePornDB's with StashDB's): a
// Studio's or Tag's name and a Scene's title with case, accents and punctuation aside (`plain`), a
// Performer's with their words kept apart (`personName`). The older matching code keeps its own
// (`stash/understand.ts` `fold`, the `squash` copies), which this does not change.

/** A name with case, accents, spaces and punctuation aside: `Only-BBC` is `onlybbc`. */
export const plain = (s: string | null | undefined) =>
  (s ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * A Studio's name without the web ending it is written with (`Nubiles.net` is `Nubiles`). Only one after a
 * dot: `rule-f.ts` also reads names with the dot gone (`NubilesNet`), beside a date and a title that bear it out.
 */
export const withoutWebEnding = (name: string) => name.replace(/\.(?:com|net)$/i, "");

/** Letters Unicode does not split into a letter and an accent: `Łucja` is `lucja`, `Bjørk` is `bjork`. */
const UNSPLIT: Record<string, string> = { ł: "l", ø: "o", æ: "ae", œ: "oe", ß: "ss", đ: "d", ð: "d", þ: "th", ı: "i", ħ: "h", ŧ: "t" };

/**
 * A Performer's name as compared: case and accents aside (`UNSPLIT` too), an apostrophe or dot
 * inside a word dropped (`O'Neil` is `oneil`, `J.Lo` is `jlo`), other punctuation a word break,
 * words kept apart (`Sisi-Rose` is `sisi rose`; `Ann Abel` is not `Anna Bel`).
 */
export const personName = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[łøæœßđðþıħŧ]/g, (c) => UNSPLIT[c] ?? c)
    .replace(/(?<=[\p{L}\p{N}])['’.](?=[\p{L}\p{N}])/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Whether two titles are the same, case, accents, spaces and punctuation aside: words and numbers count ("Part 2" is not "Part 1"). */
export const sameTitle = (a: string | null | undefined, b: string | null | undefined): boolean => plain(a) !== "" && plain(a) === plain(b);
