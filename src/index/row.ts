// What the index keeps of a Scene: every value its Ether item can be filtered, searched or sorted
// by, apart from any setting. A value that depends on the genders the Performers screens list
// (`featured`, `ages`, the looks, `debuts`) is kept for each gender, and put together as a list is
// asked (`fieldsOf`). Read by the functions the item itself is built with (`catalogue/item.ts`), so
// the two cannot disagree.

import { NO_FILTERS, type CatalogueFilters } from "../catalogue/filters.ts";
import { AGE_FIELDS, ageAt, itemTitle, performerLooks, performerPeople, releasedAt, sceneDate, sceneDuration, sceneFields, withoutControls } from "../catalogue/item.ts";
import type { KindItemInput } from "../host.ts";
import type { StashScene } from "../stashdb/client.ts";
import type { SceneToIndex } from "./scene-index.ts";

/** The gender of a Performer who has none on their source. */
export const NO_GENDER = "NONE";
/** Whose looks a row made from an item alone has: always shown, as the item says them. */
export const AS_ITS_ITEM = "ITEM";

/** The fields of a held Scene that its item alone has: nothing its source gives says them. `held` is the index's own: "yes" on a Scene Ether holds an item of. */
export const ITEM_ONLY = ["availability", "localFile", "localScene", "guessed", "held"] as const;

/** The fields whose values are kept as they are written, so that `values` can list them. */
export const LISTED_FIELDS = ["studio", "network", "tags", "performerIds"] as const;
export type ListedField = (typeof LISTED_FIELDS)[number];

/** The item's list fields that say what its Featured Performers are like. */
export const LOOKS = ["featured", "ages", "hair", "eyes", "ethnicity", "country", "breasts"] as const;
export const DEBUTS = "debuts";

/**
 * Two number fields and a text one the index has and an item has not, for What to import, which
 * judges a Performer without a gender too, and one born after the Scene (`inScope`).
 */
export const NO_GENDER_AGES = { youngest: "youngestNoGender", oldest: "oldestNoGender" } as const;
export const BORN_AFTER = "bornAfter";
/** Each gender's youngest and oldest age fields, a Performer's without one among them. */
export const ALL_AGE_FIELDS: Record<string, { youngest: string; oldest: string }> = { ...AGE_FIELDS, [NO_GENDER]: NO_GENDER_AGES };

export interface GenderLooks {
  values: Partial<Record<(typeof LOOKS)[number], string[]>>;
  debut: boolean;
}

export interface IndexRow {
  id: string;
  title: string;
  /** Unix seconds; 0 with no date, as Ether stores it. */
  released: number;
  /** 0 with no date. A Scene of 1970-01-01 has this year and a `released` of 0. */
  year: number;
  /** When its source recorded it, in Unix seconds; 0 when not known. */
  added: number;
  /** The item's `index`: its length in seconds; 0 when not known. */
  length: number;
  /** The item's fields that no setting changes. */
  fields: Record<string, unknown>;
  /** By StashDB's gender (`NO_GENDER`), or `AS_ITS_ITEM`. */
  looks: Map<string, GenderLooks>;
  /** Whether its item has a `debuts` at all: a Local Scene's has none, neither "yes" nor "no". */
  saysDebuts: boolean;
}

const seconds = (time: string | null | undefined): number => {
  const ms = time ? Date.parse(time) : NaN;
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
};
const names = (v: unknown): string[] => (Array.isArray(v) ? v : []).map((x) => (typeof x === "object" && x !== null ? String((x as { name?: unknown }).name ?? "") : String(x)));

/** The looks among an item's fields. */
function looksIn(fields: Record<string, unknown>): GenderLooks {
  const values: GenderLooks["values"] = {};
  for (const key of LOOKS) if (fields[key] !== undefined) values[key] = names(fields[key]);
  return { values, debut: fields[DEBUTS] === "yes" };
}

function withoutLooks(fields: Record<string, unknown>): Record<string, unknown> {
  const out = { ...fields };
  for (const key of [...LOOKS, DEBUTS]) delete out[key];
  return out;
}

export const idOf = (given: SceneToIndex): string => ("scene" in given ? given.scene.id : given.id);

export function rowOf(given: SceneToIndex): IndexRow {
  if ("level" in given) {
    const fields = given.fields ?? {};
    return {
      id: given.id,
      title: given.title,
      released: given.released ?? 0,
      year: given.year ?? 0,
      added: seconds(given.etag),
      length: given.index ?? 0,
      fields: withoutLooks(fields),
      looks: new Map([[AS_ITS_ITEM, looksIn(fields)]]),
      saysDebuts: fields[DEBUTS] !== undefined,
    };
  }
  const scene = withoutControls("scene" in given ? given.scene : given);
  const date = sceneDate(scene);
  const released = releasedAt(date);
  const looks = new Map<string, GenderLooks>();
  for (const gender of new Set(scene.performers.map(({ performer }) => performer.gender || NO_GENDER))) {
    const theirs = { ...scene, performers: scene.performers.filter(({ performer }) => (performer.gender || NO_GENDER) === gender) };
    looks.set(gender, looksIn({ featured: performerPeople(theirs), ...performerLooks(theirs, date, NO_FILTERS) }));
  }
  return {
    id: scene.id,
    title: itemTitle(scene),
    released: released ?? 0,
    year: released === undefined ? 0 : new Date(released * 1000).getUTCFullYear(),
    added: seconds(scene.created),
    length: sceneDuration(scene) ?? 0,
    fields: { ...withoutLooks(sceneFields(scene)), ...("scene" in given ? withoutLooks(given.fields) : {}), ...agesForImport(scene, date) },
    looks,
    saysDebuts: true,
  };
}

/** A row with these marks in place of those it had. */
export function withMarks(row: IndexRow, marks: Record<string, unknown>): IndexRow {
  const fields = { ...row.fields };
  for (const key of ITEM_ONLY) {
    if (marks[key] === undefined) delete fields[key];
    else fields[key] = marks[key];
  }
  return { ...row, fields };
}

/** The index's own fields (`NO_GENDER_AGES`, `BORN_AFTER`). */
function agesForImport(scene: StashScene, date: string | null): Record<string, unknown> {
  if (!date) return {};
  const ages: number[] = [];
  const bornAfter = new Set<string>();
  for (const { performer: p } of scene.performers) {
    const age = p.birth_date ? ageAt(p.birth_date, date) : null;
    if (age === null) continue;
    if (age < 0) bornAfter.add(p.gender || NO_GENDER);
    else if (!p.gender) ages.push(age);
  }
  return {
    ...(ages.length > 0 ? { [NO_GENDER_AGES.youngest]: Math.min(...ages), [NO_GENDER_AGES.oldest]: Math.max(...ages) } : {}),
    ...(bornAfter.size > 0 ? { [BORN_AFTER]: [...bornAfter] } : {}),
  };
}

/** Whether a gender's looks show when these genders are listed (`listsPerformer`). */
export const showsLooks = (gender: string, listed: CatalogueFilters["list"]): boolean => gender === AS_ITS_ITEM || listed.length === 0 || listed.includes(gender);

/** A row's fields as its item has them with these genders listed. */
export function fieldsOf(row: IndexRow, listed: CatalogueFilters["list"]): NonNullable<KindItemInput["fields"]> {
  const out = { ...row.fields };
  const shown = [...row.looks].filter(([gender]) => showsLooks(gender, listed)).map(([, looks]) => looks);
  for (const key of LOOKS) {
    const values = [...new Set(shown.flatMap((l) => l.values[key] ?? []))];
    if (values.length > 0) out[key] = values;
  }
  if (row.saysDebuts) out[DEBUTS] = shown.some((l) => l.debut) ? "yes" : "no";
  return out;
}
