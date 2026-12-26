// A StashDB Scene as an Ether item of kind `scene`.
//
// - **The id is StashDB's UUID**, which already fits Ether's external-id rule
//   (`^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$`, `internal/plugins/host_kinds.go`).
// - **Artwork is a link, not a copy.** Ether stores the URL (`plugin_item_art`) and fetches the
//   image through its own caching proxy when something shows it (`artwork/service/read.go`), so
//   viewers never contact StashDB and only viewed images take cache space.
// - **Every write replaces the item's fields** (`DELETE FROM plugin_item_fields`,
//   `internal/pluginitems/store.go`). `available` and `hinted` are absent until Phase 2, which
//   must supply them from its own store on every write, including re-fetches.

import { listsPerformer, NO_FILTERS, type CatalogueFilters } from "./filters.ts";
import type { KindItemInput } from "../host.ts";
import { creditedAs, performerNames, studioAliases } from "../matching/facts.ts";
import { countryName } from "./countries.ts";
import type { StashScene } from "../stashdb/client.ts";

export const SCENE_LEVEL = "scene";

/** Unix seconds for a StashDB date (`2023-10-01`, or partial `2023-10` / `2023`). */
export function releasedAt(date: string | null): number | undefined {
  const m = date ? /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(date) : null;
  if (!m) return undefined;
  return Date.UTC(+m[1]!, m[2] ? +m[2] - 1 : 0, m[3] ? +m[3] : 1) / 1000;
}

/** The image to show: the widest landscape one, else the first. */
function poster(scene: StashScene) {
  const landscape = scene.images.filter((i) => i.width >= i.height);
  const pool = landscape.length > 0 ? landscape : scene.images;
  let best = pool[0];
  for (const image of pool) if (best && image.width > best.width) best = image;
  return best;
}

/** A `people` field value: each Performer once by name, with their portrait when StashDB has one. */
export function performerPeople(scene: StashScene, include: (gender: string | null) => boolean = () => true): { name: string; thumb?: string }[] {
  const byName = new Map<string, { name: string; thumb?: string }>();
  for (const { performer } of scene.performers) {
    if (!include(performer.gender)) continue;
    const name = performer.name.trim();
    if (name === "") continue;
    const entry = byName.get(name) ?? { name };
    const thumb = performer.images?.[0]?.url;
    if (!entry.thumb && thumb && /^https?:\/\//i.test(thumb)) entry.thumb = thumb;
    byName.set(name, entry);
  }
  return [...byName.values()];
}

/** The image id at the end of a StashDB image URL (`https://stashdb.org/images/<id>`). */
export function stashImageId(url: string | undefined): string | undefined {
  const m = url ? /^https:\/\/stashdb\.org\/images\/([0-9a-f-]{36})$/i.exec(url) : null;
  return m ? m[1]!.toLowerCase() : undefined;
}

/**
 * What the Stash adapter needs that Ether's fields don't carry: the StashDB ids of the Studio,
 * Performers and Tags (StashFlow navigates by them) and their image ids. Opaque to Ether, and
 * returned with each item by `kinds.browse`.
 */
export interface StashHints {
  /** Its Studio, and the Studio's parent's id (StashDB's parent, ThePornDB's parent or network), which the removal task reads for a Favourite parent Studio (`scope/touched.ts`). */
  studio: { id: string; name: string; parent?: string } | null;
  performers: { id: string; name: string; image?: string }[];
  urls: string[];
  director: string | null;
  image?: string;
  /** A Local Scene's last edit (ISO), Stash's `updated_at`; StashDB Scenes use the etag. */
  updatedAt?: string;
}

export function stashHints(scene: StashScene): StashHints {
  const seen = new Set<string>();
  const performers: StashHints["performers"] = [];
  for (const { performer } of scene.performers) {
    if (seen.has(performer.id)) continue;
    seen.add(performer.id);
    const image = stashImageId(performer.images?.[0]?.url);
    performers.push({ id: performer.id, name: performer.name, ...(image ? { image } : {}) });
  }
  const image = stashImageId(poster(scene)?.url);
  return {
    studio: scene.studio ? { id: scene.studio.id, name: scene.studio.name, ...(scene.studio.parent?.id ? { parent: scene.studio.parent.id } : {}) } : null,
    performers,
    urls: scene.urls.map((u) => u.url),
    director: scene.director,
    ...(image ? { image } : {}),
  };
}

/** Control characters StashDB sometimes has in a name ("Shanda Fay\u0000", 9 Scenes, 2026-11-24). */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/**
 * The Scene with control characters taken out of every string; the same object when its names
 * have none. Only the strings the item is built from are tested, each with one regex: turning
 * every Scene into JSON to look made a rewrite's items 4× slower in Ether (8 ms a Scene, 2026-11-24).
 */
export function withoutControls(scene: StashScene): StashScene {
  const dirty = (v: string | null | undefined) => typeof v === "string" && CONTROL.test(v);
  const named = (n: { name: string; aliases?: string[] | null } | null | undefined) => !!n && (dirty(n.name) || (n.aliases ?? []).some(dirty));
  const clean =
    !dirty(scene.title) && !dirty(scene.details) && !dirty(scene.code) && !dirty(scene.director) &&
    !named(scene.studio) && !named(scene.studio?.parent) && !scene.tags.some((t) => dirty(t.name)) &&
    !scene.performers.some((p) => dirty(p.as) || named(p.performer)) && !scene.urls.some((u) => dirty(u.url));
  if (clean) return scene;
  return JSON.parse(JSON.stringify(scene), (_k, v) => (typeof v === "string" && CONTROL.test(v) ? v.replace(CONTROLS, "") : v)) as StashScene;
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter((v) => v.trim() !== ""))];
}

/**
 * The shape of the items `sceneToItem` writes. Raise it whenever a field is added or changes
 * meaning: the next catalogue run then rewrites every Scene (`Run.full`), since a sync only
 * rewrites Scenes StashDB changed. 2: performer genders, network and sites (2026-11-20).
 * 3: `featured`, the Performers tab's field without the genders lists hide (2026-11-20).
 * 4: the featured Performers' `ages`, `hair`, `eyes`, `ethnicity`, `country`, `breasts` and
 * `debut` (`performerLooks`, 2026-11-21). 5 (2026-11-23): `availability`, `debuts` and `ageKnown`
 * as yes/no pick lists (Ether cannot change a field's type, so `available` and `debut` became new
 * keys), `production` (StashDB's production date), the tags' `categories`, `tagAliases` for
 * Ether's own search, and a `backdrop` image (StashDB's link). 6 (2026-11-23): every tag alias, and
 * every recorded age from 18 up (no upper cut-off). 7 and 8 (2026-11-24): no tag aliases. Ether
 * keeps a row per field value, indexes each twice and counts each distinct one: the `tagAliases`
 * list was 97 of a Scene's 137 rows (115 GB of field rows over the library), and one `aliasText`
 * value still about 7 KB a Scene (8 GB); on PostgreSQL a value over 2,704 bytes also fails the
 * write. StashFlow's search reads aliases itself (StashDB's `findTagOrAlias`, `understand.ts`) and
 * the owner's language model learns other words (`words/`), so only Ether's own search lost them.
 * 9 (2026-11-24): no `sites` and no tag `categories` (Rules and Ether's console filter only, 7 rows
 * a Scene; Rules by Studio use `studio` and `network`), and no Tags in the hints (their ids, 58% of
 * the hints, come from one shared list, `stash/tag-ids.ts`); control characters left out of names.
 * 10 (2026-11-25): `performerIds`, `agesAll` and ages under 18 (`PERFORMER_IDS_SHAPE`).
 * 11 (2026-11-29): the length in the item's `index` column, and `performerCount` and `tagCount`,
 * for three Stash Scene sorts (Ether sorts by an item's own columns only, so `duration` could not
 * be sorted on; the counts are indexed numbers, to be read in ranges as `performer_age` reads its
 * buckets, `stash/age-sort.ts`). A single-level kind shown only through an adapter shows its
 * `index` nowhere (`pluginitems/project.go`: it is a season or episode number, for those levels).
 * The same rewrite brings each Scene of a Studio named after its parent its sister Studios' names
 * (`studioAliases`, docs/research/release-matching.md).
 * 12 (2026-11-30): for an Owner's Rules, the youngest and the oldest Age in the Scene per gender,
 * the genders with a Performer of unknown age, and the length in minutes (`agesByGender`,
 * `LENGTH_MINUTES_FIELD`; docs/rules-ages/spec.md); `agesAll` is not written.
 * 13 (v1's fresh install, docs/v1/spec.md): no `ageKnown` (the age filter and sort read `ages`),
 * and the manifest declares none of the fields no longer written.
 */
export const ITEM_SHAPE = 13;

/**
 * The item shape that adds `performerIds`, each credited Performer's StashDB id, and ages under 18
 * in `ages`. A Performer filter by name also finds a namesake's Scenes (Charli Rose: 4 of 37 on
 * live); by id it finds only theirs. The manifest's scene kind declares `performerIds` (indexed
 * `strings`; `test/performer-ids.test.ts` keeps the two together). Until the rewrite finishes, the
 * filters ask by name (`SceneContext.performerIds`). Whether a Featured Performer's age is unknown
 * is in `unknownAgeGenders`; `agesAll` is only a term of the estimate (`agesCounted`, `estimates.ts`),
 * never a field.
 */
export const PERFORMER_IDS_SHAPE = 10;


/** Ether refuses an item whose hints exceed 16 KiB ("hints are larger than 16 KiB", v0.3.16). */
export const MAX_HINT_BYTES = 15 * 1024;

const ASCII = /^[\x00-\x7f]*$/;

/**
 * UTF-8 length without TextEncoder, which the hosted runtime may lack. Counted by native code
 * (a regex test, `encodeURIComponent`): QuickJS walking a string one character at a time in
 * JavaScript was 94% of building an item (3.8 of 4.1 ms a Scene, measured 2026-11-21).
 * `encodeURIComponent` writes each byte past ASCII's unreserved characters as `%XX`, so the bytes
 * are its length less two per `%`; it throws on a lone surrogate, counted by hand as 3 bytes.
 */
export function utf8Length(s: string): number {
  if (ASCII.test(s)) return s.length;
  try {
    const encoded = encodeURIComponent(s);
    return encoded.length - 2 * (encoded.length - encoded.replace(/%/g, "").length);
  } catch {
    let n = 0;
    for (const ch of s) {
      const c = ch.codePointAt(0)!;
      n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    }
    return n;
  }
}

/**
 * Hints that fit under Ether's limit. Found on the first full import (2026-11-20): a compilation
 * with 105 Performers carried 21 KB of hints and Ether refused the whole batch. Only such Scenes
 * are trimmed: the name variants used for matching first, then the Performer list the adapter
 * shows (the first ones are kept; the field `performers` still lists everyone).
 *
 * A UTF-16 unit is at most 3 UTF-8 bytes, so hints of up to a third of the limit in characters
 * (nearly every Scene: 3 KB is typical) fit without counting bytes.
 */
export function fitHints<T extends { performerNames: string[]; stash: StashHints }>(hints: T): T {
  const first = JSON.stringify(hints);
  if (first.length * 3 <= MAX_HINT_BYTES) return hints;
  const size = () => utf8Length(JSON.stringify(hints));
  while (size() > MAX_HINT_BYTES && hints.performerNames.length > 0) {
    hints.performerNames = hints.performerNames.slice(0, Math.floor(hints.performerNames.length / 2));
  }
  while (size() > MAX_HINT_BYTES && hints.stash.performers.length > 1) {
    hints.stash.performers = hints.stash.performers.slice(0, Math.ceil(hints.stash.performers.length / 2));
  }
  return hints;
}

/** Ether refuses a summary longer than 20,000 characters (v0.3.16; seen on the full import, 2026-11-21). */
export const MAX_SUMMARY_CHARS = 20_000;

/** A summary within Ether's limit, cut at a word where it can be, with an ellipsis. */
export function fitSummary(text: string): string {
  // Characters never outnumber UTF-16 units: most summaries need no splitting.
  if (text.length <= MAX_SUMMARY_CHARS) return text;
  const chars = [...text];
  if (chars.length <= MAX_SUMMARY_CHARS) return text;
  const cut = chars.slice(0, MAX_SUMMARY_CHARS - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space > MAX_SUMMARY_CHARS - 500 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** StashDB's gender values as an owner reads them in Ether's Rules editor. */
export const GENDERS: Record<string, string> = {
  FEMALE: "Female",
  MALE: "Male",
  TRANSGENDER_FEMALE: "Trans woman",
  TRANSGENDER_MALE: "Trans man",
  INTERSEX: "Intersex",
  NON_BINARY: "Non-binary",
};

const DATE = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/;

/**
 * Whole years from a birth date to a Scene's date. StashDB gives either as a day, a month or a
 * year (15 of 229 Performers' birth dates were a year alone, 2026-11-21); a missing month or day
 * is taken as the first, as `releasedAt` does. Null when either is not a date.
 */
export function ageAt(birth: string, date: string): number | null {
  const b = DATE.exec(birth);
  const d = DATE.exec(date);
  if (!b || !d) return null;
  const [by, bm, bd] = [+b[1]!, +(b[2] ?? 1), +(b[3] ?? 1)];
  const [dy, dm, dd] = [+d[1]!, +(d[2] ?? 1), +(d[3] ?? 1)];
  return dy - by - (dm < bm || (dm === bm && dd < bd) ? 1 : 0);
}

/**
 * The Ages in the Scene a search or a filter can name: from `MIN_AGE` to `MAX_AGE`. Every age
 * StashDB's dates give is kept as recorded (`ageInScene`), one under `MIN_AGE` or over `MAX_AGE`
 * too: it comes from a wrong birth or Scene date, passes no age that is asked for, and so keeps
 * its Scene off every such list.
 */
export const MIN_AGE = 18;
export const MAX_AGE = 120;

/**
 * Every age `ages` may hold, as it spells them ("0" to "120"): "any of them" is a Scene with a
 * Featured Performer of known age, "none of them" one with none (the age filter's "is set" and
 * "is empty", the age sort's last bucket). 121 values of Ether's 256 a browse.
 */
export const EVERY_AGE: readonly string[] = Array.from({ length: MAX_AGE + 1 }, (_, i) => String(i));

/**
 * A Performer's Age in the Scene, as every age field writes it; null when it is not known (no
 * birth date, no Scene date, or a birth after the Scene). Every age is kept, under 18 too (the
 * owner's choice, 2026-11-25): one under 18 comes from a wrong date on StashDB, and an age search
 * for every Performer then rules the Scene out on it instead of counting the age as unknown.
 */
export function ageInScene(birth: string | null | undefined, date: string | null): number | null {
  if (!birth || !date) return null;
  const age = ageAt(birth, date);
  return age !== null && age >= 0 ? age : null;
}

/** StashDB's enum words as Ether shows them, as the Stash adapter does: `MIDDLE_EASTERN` → "Middle eastern". */
export const readable = (v: string) => v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, " ");

/** StashDB's breast types; `NA` (not applicable) is left out. As StashFlow shows them. */
export const BREAST_TYPES: Record<string, string> = { NATURAL: "Natural", FAKE: "Augmented" };

/**
 * What the featured Performers (the genders the owner's lists show, as `featured`) look like and
 * how old they were, as indexed fields (`ITEM_SHAPE` 4, decided 2026-11-21 for searches like
 * "lesbian scenes with girls under 30" or "redhead"). Ether has no many-valued number field
 * (`int` takes one value, `pluginitems/limits.go`), so ages are strings of two digits, which sort
 * and compare as numbers do; a range is asked as its list of ages.
 *
 * - `ages`: each one's age at the Scene's date (needs both dates).
 * - `hair`, `eyes`, `ethnicity`, `breasts`: StashDB's words, readable ("Red", "Middle eastern").
 * - `country`: the country's name ("Japan"), or StashDB's code when not a known one.
 * - `debuts`: "yes" when the Scene is from a Performer's first career year or before, else "no".
 *
 * Height and cup size are not kept: one number per Scene cannot say which Performer it is, and
 * StashDB's Tags ("Petite", "Big Tits") already cover the usual searches.
 */
export function performerLooks(scene: StashScene, date: string | null, filters: CatalogueFilters): Record<string, string[] | string> {
  const ages = new Set<string>();
  const hair = new Set<string>();
  const eyes = new Set<string>();
  const ethnicity = new Set<string>();
  const country = new Set<string>();
  const breasts = new Set<string>();
  let debut = false;
  const year = date ? +date.slice(0, 4) : NaN;
  for (const { performer: p } of scene.performers) {
    if (!listsPerformer(p.gender, filters)) continue;
    const age = ageInScene(p.birth_date, date);
    if (age !== null) ages.add(String(age));
    if (p.hair_color) hair.add(readable(p.hair_color));
    if (p.eye_color) eyes.add(readable(p.eye_color));
    if (p.ethnicity) ethnicity.add(readable(p.ethnicity));
    if (p.country?.trim()) country.add(countryName(p.country.trim()));
    if (p.breast_type && BREAST_TYPES[p.breast_type]) breasts.add(BREAST_TYPES[p.breast_type]!);
    if (p.career_start_year && year <= p.career_start_year) debut = true;
  }
  const out: Record<string, string[] | string> = {};
  const put = (key: string, set: Set<string>) => {
    if (set.size > 0) out[key] = [...set].slice(0, MAX_LIST_VALUES);
  };
  put("ages", ages);
  put("hair", hair);
  put("eyes", eyes);
  put("ethnicity", ethnicity);
  put("country", country);
  put("breasts", breasts);
  out.debuts = debut ? "yes" : "no";
  return out;
}

/**
 * The two number fields of each of StashDB's genders: the youngest and the oldest Age in the Scene
 * of its Performers. Declared in the manifest's scene kind, where a field can never be removed or
 * retyped once installed.
 */
export const AGE_FIELDS: Record<string, { youngest: string; oldest: string }> = {
  FEMALE: { youngest: "youngestFemale", oldest: "oldestFemale" },
  MALE: { youngest: "youngestMale", oldest: "oldestMale" },
  TRANSGENDER_FEMALE: { youngest: "youngestTransFemale", oldest: "oldestTransFemale" },
  TRANSGENDER_MALE: { youngest: "youngestTransMale", oldest: "oldestTransMale" },
  INTERSEX: { youngest: "youngestIntersex", oldest: "oldestIntersex" },
  NON_BINARY: { youngest: "youngestNonBinary", oldest: "oldestNonBinary" },
};

/** The genders with a Performer of unknown age, spelled as `genders` spells them (`GENDERS`). */
export const UNKNOWN_AGE_GENDERS_FIELD = "unknownAgeGenders";

/** A ThePornDB JAV title's or movie's kind ("JAV", "Movie"), an `enum` field the manifest declares; a Scene has none. */
export const SCENE_TYPE_FIELD = "sceneType";

/** The length in whole minutes, for an Owner's Rules and Vela's length sort; StashFlow's sort reads the item's `index` and its length filter `duration`. */
export const LENGTH_MINUTES_FIELD = "lengthMinutes";

/** A Scene's Ages in the Scene by gender, as `agesByGender` works them out. */
export interface AgesByGender {
  /** Each gender's youngest and oldest known age, under its two field keys (`AGE_FIELDS`). */
  numbers: Record<string, number>;
  /** The genders with a Performer whose age is not known, as `GENDERS` spells them. */
  unknown: string[];
}

/**
 * The Ages in the Scene by gender, for an Owner's Rules ("hide when Oldest man's age is greater
 * than 50"): over every credited Performer of a gender, whatever the Performers screens list, the
 * youngest and the oldest known Age in the Scene. A gender with none known has no numbers, and a
 * Rule on them then leaves the Scene alone (a field condition matches only an item that has the
 * field, `internal/libraryfilter/plugin_facets.go`); a gender with a Performer whose age is not
 * known is named in the unknown-age list, for the Owner who wants no gaps. A Performer without a
 * gender is in neither.
 */
export function agesByGender(scene: StashScene, date: string | null): AgesByGender {
  const numbers: Record<string, number> = {};
  const unknown = new Set<string>();
  for (const { performer: p } of scene.performers) {
    const keys = p.gender ? AGE_FIELDS[p.gender] : undefined;
    if (!keys) continue;
    const age = ageInScene(p.birth_date, date);
    if (age === null) {
      unknown.add(GENDERS[p.gender!]!);
      continue;
    }
    const youngest = numbers[keys.youngest];
    const oldest = numbers[keys.oldest];
    if (youngest === undefined || age < youngest) numbers[keys.youngest] = age;
    if (oldest === undefined || age > oldest) numbers[keys.oldest] = age;
  }
  return { numbers, unknown: [...unknown] };
}

/**
 * A Scene's length in seconds: StashDB's own, else what the files people matched to it say
 * (about 20% of Scenes have no length of their own, most from before 2010; measured 2026-11-22).
 * Each file's length counts as often as it was submitted, less its reports, and the middle value
 * is taken, so one odd file (a trailer, a cut) cannot set it. Null when neither says.
 */
export function sceneDuration(scene: Pick<StashScene, "duration" | "fingerprints">): number | null {
  if (scene.duration != null && scene.duration > 0) return Math.round(scene.duration);
  const votes: [number, number][] = [];
  for (const f of scene.fingerprints ?? []) {
    const weight = (f?.submissions ?? 0) - (f?.reports ?? 0);
    if (typeof f?.duration === "number" && f.duration > 0 && weight > 0) votes.push([f.duration, weight]);
  }
  if (votes.length === 0) return null;
  votes.sort((a, b) => a[0] - b[0]);
  const total = votes.reduce((sum, [, w]) => sum + w, 0);
  let seen = 0;
  for (const [duration, weight] of votes) {
    seen += weight;
    if (seen * 2 >= total) return Math.round(duration);
  }
  return Math.round(votes[votes.length - 1]![0]);
}

/** Ether refuses a `strings` field with more values than this (`validateFieldValue`, pluginitems/limits.go). */
export const MAX_LIST_VALUES = 256;

/** A Scene item's title when its Scene has none: its code, else this. */
export const UNTITLED_SCENE = "Untitled scene";

/** The title a Scene's item has. */
export const itemTitle = (scene: Pick<StashScene, "title" | "code">): string => scene.title?.trim() || scene.code?.trim() || UNTITLED_SCENE;

/** Whether an item's title is a stand-in (`sceneToItem`) rather than its Scene's own. */
export const standInTitle = (title: string, code: string | null | undefined): boolean => title === UNTITLED_SCENE || (!!code?.trim() && title === code.trim());
const fitList = (values: string[]) => (values.length > MAX_LIST_VALUES ? values.slice(0, MAX_LIST_VALUES) : values);

/** The date a Scene is listed by: its release, else its production. */
export const sceneDate = (scene: Pick<StashScene, "release_date" | "production_date">): string | null => scene.release_date ?? scene.production_date;

/**
 * The fields of a Scene's item, of a Scene without control characters (`withoutControls`).
 * `available` is the plugin's own state (Phase 2), restated on every write because Ether replaces fields.
 */
export function sceneFields(scene: StashScene, available?: boolean, filters: CatalogueFilters = NO_FILTERS): Record<string, unknown> {
  const date = sceneDate(scene);
  const fields: Record<string, unknown> = {
    performers: performerPeople(scene),
    // Ether's Performers tab lists this field: only the genders the owner's lists show
    // (the `list…` toggles). `performers` keeps everyone, for filters, search and Rules.
    featured: performerPeople(scene, (g) => listsPerformer(g, filters)),
    tags: fitList(unique(scene.tags.map((t) => t.name))),
    ...(ITEM_SHAPE >= PERFORMER_IDS_SHAPE ? { performerIds: unique(scene.performers.map(({ performer }) => performer.id)) } : {}),
  };
  if (scene.studio) fields.studio = scene.studio.name;
  // The Stash adapter reads a Scene back by this (Ether has no get-by-id call).
  fields.stashId = scene.id;
  const duration = sceneDuration(scene);
  if (duration !== null) {
    fields.duration = duration;
    fields[LENGTH_MINUTES_FIELD] = Math.floor(duration / 60);
  }
  // Every Performer and Tag StashDB lists, as Stash's `performer_count` and `tag_count` count them.
  fields.performerCount = scene.performers.length;
  fields.tagCount = unique(scene.tags.map((t) => t.name)).length;
  if (available !== undefined) fields.availability = available ? "yes" : "no";
  const production = releasedAt(scene.production_date);
  if (production !== undefined) fields.production = production;
  // For the owner's library Rules (decided 2026-11-20): every field Rules can use must be indexed.
  const genders = unique(scene.performers.flatMap(({ performer }) => (performer.gender ? [GENDERS[performer.gender] ?? performer.gender] : [])));
  if (genders.length > 0) fields.genders = genders;
  if (scene.studio?.parent?.name) fields.network = scene.studio.parent.name;
  // A ThePornDB JAV title or movie says so, for the Owner's Rules; a Scene has no value (so no
  // rewrite of the Catalogue's Scenes came with the field, `theporndb/jav-movies.ts`).
  if (scene.sceneType) fields[SCENE_TYPE_FIELD] = scene.sceneType;
  // StashDB's `site.name` on a Scene link is the link's type ("Studio"), so the site is its domain.
  const ages = agesByGender(scene, date);
  Object.assign(fields, performerLooks(scene, date, filters), ages.numbers);
  if (ages.unknown.length > 0) fields[UNKNOWN_AGE_GENDERS_FIELD] = ages.unknown;
  return fields;
}

export function sceneToItem(given: StashScene, available?: boolean, filters: CatalogueFilters = NO_FILTERS): KindItemInput {
  const scene = withoutControls(given);
  const date = sceneDate(scene);
  const released = releasedAt(date);
  const image = poster(scene);
  const duration = sceneDuration(scene);
  const fields = sceneFields(scene, available, filters);

  const item: KindItemInput = {
    id: scene.id,
    level: SCENE_LEVEL,
    playable: true,
    title: itemTitle(scene),
    fields,
    // Opaque to Ether and echoed to the resolver: what rule (f) needs that fields don't carry.
    hints: fitHints({
      date,
      code: scene.code,
      studioAliases: studioAliases(scene),
      performerNames: performerNames(scene),
      creditedAs: creditedAs(scene),
      stash: stashHints(scene),
    }),
    etag: scene.updated,
  };
  // The length again, where Ether can sort by it for StashFlow's length sort (`index`, not declared: Vela would list it with no name).
  if (duration !== null) item.index = duration;
  if (scene.details?.trim()) item.summary = fitSummary(scene.details.trim());
  if (released !== undefined) {
    item.released = released;
    item.year = new Date(released * 1000).getUTCFullYear();
  }
  if (image) {
    const art = { url: image.url, width: image.width, height: image.height };
    item.art = [{ role: "poster", ...art }, { role: "thumb", ...art }];
    // Another of the Scene's images as the backdrop, linked as the poster is (shape 5): never a
    // portrait, which Vela would cut to a strip across the page.
    const other = scene.images.find((i) => i.url !== image.url && i.width >= i.height);
    if (other) item.art.push({ role: "backdrop", url: other.url, width: other.width, height: other.height });
  }
  return item;
}
