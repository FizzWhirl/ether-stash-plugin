// A term: a field and one value of it, as a number of 53 bits (50 bits of hash for a field whose
// values are listed, 52 for the others). Two values of one number could not be told apart: among
// 300,000 Performers that two are is one chance in 25,000.

import { GENDERS, LENGTH_MINUTES_FIELD } from "../catalogue/item.ts";
import { ALL_AGE_FIELDS, AS_ITS_ITEM, BORN_AFTER, DEBUTS, ITEM_ONLY, LISTED_FIELDS, LOOKS, NO_GENDER, type ListedField } from "./row.ts";

export type Term = number;
/** The upper 32 bits of a term's number, which a part's list of terms is searched by. */
export const HIGH = 2 ** 21;

/** Hashes of a field's name, which its values' go on from. */
const begun = new Map<string, [a: number, b: number, span: number, shift: number]>();
function begin(field: string): [number, number, number, number] {
  let a = 0x811c9dc5;
  let b = 0x9e3779b1;
  for (let i = 0; i < field.length; i++) {
    const c = field.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b ^ c, 0x5bd1e995);
    b ^= b >>> 15;
  }
  const listed = LISTED_FIELDS.indexOf(field as ListedField);
  return [Math.imul(a ^ 0xffff, 16777619), Math.imul(b ^ 0xffff, 0x5bd1e995), listed < 0 ? 0x80000000 : listed * 0x20000000, listed < 0 ? 1 : 3];
}

/** FNV and a second stream over the same letters, each mixed at the end. */
export function termOf(field: string, value: string): Term {
  let start = begun.get(field);
  if (!start) begun.set(field, (start = begin(field)));
  let [a, b] = start;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b ^ c, 0x5bd1e995);
    b ^= b >>> 15;
  }
  a = Math.imul(a ^ (a >>> 16) ^ b, 0x85ebca6b);
  b = Math.imul(b ^ (b >>> 13) ^ a, 0xc2b2ae35);
  const high = (a ^ (a >>> 13)) >>> 0;
  return (start[2] + (high >>> start[3])) * HIGH + ((b ^ (b >>> 16)) >>> 11);
}
/** `termOf`, remembered: Scenes put together have most of their Tags, genders and looks from a few. */
export class Terms {
  private readonly known = new Map<string, Map<string, Term>>();
  of(field: string, value: string): Term {
    let values = this.known.get(field);
    if (!values) this.known.set(field, (values = new Map()));
    let term = values.get(value);
    if (term === undefined) values.set(value, (term = termOf(field, value)));
    return term;
  }
}
/** The terms of a field whose values can be listed are together, before all others, so `values` can go through them alone: 2^50 for each field. */
export const LISTED_SPAN = 2 ** 50;

/** The item's number fields, of the kind's `int` and `date` ones (`manifest.json`), and the index's own. */
export const DATES: ReadonlySet<string> = new Set(["production"]);
export const NUMBERS: ReadonlySet<string> = new Set([
  "duration", LENGTH_MINUTES_FIELD, "production", "performerCount", "tagCount",
  ...Object.values(ALL_AGE_FIELDS).flatMap(({ youngest, oldest }) => [youngest, oldest]),
]);
/** Its text fields, and the index's own. A field in neither set holds nothing: Ether drops its value as an item is written. */
export const TEXTS: ReadonlySet<string> = new Set([
  "studio", "tags", ...ITEM_ONLY, "genders", "network", "stashId", "ages", "hair", "eyes", "ethnicity", "country", "breasts", DEBUTS,
  "performerIds", "unknownAgeGenders", "sceneType", BORN_AFTER,
]);
export const PEOPLE: ReadonlySet<string> = new Set(["performers", "featured"]);

/** A Performer's gender StashDB does not name: shown only when every Performer is. */
const OTHER = "OTHER";
export const LOOK_GENDERS: readonly string[] = [...Object.keys(GENDERS), NO_GENDER, OTHER, AS_ITS_ITEM];
export const genderKept = (gender: string): string => (LOOK_GENDERS.includes(gender) ? gender : OTHER);

const BY_GENDER: ReadonlySet<string> = new Set([...LOOKS, DEBUTS]);
export const saysByGender = (field: string): boolean => BY_GENDER.has(field);
/** A field as it is kept for the Performers of one gender. */
export const forGender = (field: string, gender: string): string => `${field}@${gender}`;

/** Ether finds a person by name whatever its case and spacing. */
export const personKept = (name: string): string => name.toLowerCase().split(/\s+/).filter(Boolean).join(" ");

/** The term of a row that has any value of a field. */
export const anyOf = (field: string): Term => termOf("any", field);
/** The rows whose `stashId` is not their own id: none, of what the plugin writes. */
export const OWN_STASH_ID_NOT = termOf("odd", "stashId");
/** A mark no item has: a ThePornDB row that is a StashDB row's twin, and not listed for it (`twins.ts`). */
export const TWIN = termOf("twin", "yes");
/** The marks a twin is listed for all the same (`listedAllTheSame`). */
export const LISTED_ALL_THE_SAME: readonly Term[] = [termOf("availability", "yes"), termOf("localFile", "yes")];
