// The owner's catalogue filters (decided 2026-11-20): which Scenes are imported at all, by their
// Performers' genders, and which genders the Performers screens list; and (2026-11-24) by release
// year, Tags and Studios left out, and a shortest length.
//
// StashDB cannot filter Scenes by gender (`SceneQueryInput` has none), but every Scene it returns
// already carries each Performer's gender, so the catalogue job checks Scenes as it walks them:
// a Scene that fails is not written, and one written before is removed. Changing a filter makes
// the next run walk every Scene again (`filterKey`), like a change of item shape.
//
// The year, Tags and Studios StashDB filters itself (`date`, `tags` and `studios` with EXCLUDES,
// `SceneScope`): Scenes left out are not even fetched, which shortens every walk. They are
// checked on each Scene too, as the length is, since other walks (re-fetches of a Tag's or a
// Performer's Scenes) do not carry them.

import type { Host, KindItemInput } from "../host.ts";
import type { StashDB, StashScene } from "../stashdb/client.ts";
import { ageAt, sceneDuration } from "./item.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { readThePornDBKey, thePornDBFor } from "../theporndb/key.ts";
import { readSettings, scopeIn, scopeNarrowed, settingsForViewer, type StashDbScope } from "./scope.ts";

/** StashDB's Performer genders, as the settings list them. */
export const GENDER_VALUES = ["FEMALE", "MALE", "TRANSGENDER_FEMALE", "TRANSGENDER_MALE", "INTERSEX", "NON_BINARY"] as const;

export interface CatalogueFilters {
  /** Keep a Scene only if at least one Performer has one of these. Empty: no such rule. */
  keep: string[];
  /** Skip a Scene if any Performer has one of these. */
  drop: string[];
  /** The Performers screens (StashFlow's and Ether's Performers tab) list only these. Empty: everyone. */
  list: string[];
  /** Only Scenes released (or produced) in this year or later; 0 or absent: any year. */
  fromYear?: number;
  /** Leave out Scenes with any of these Tags (StashDB names). */
  noTags?: string[];
  /** Leave out Scenes of these Studios, or of a Studio whose parent is one (StashDB names). */
  noStudios?: string[];
  /** Leave out Scenes shorter than this many minutes, when their length is known; 0 or absent: any. */
  minMinutes?: number;
  /**
   * Leave out Scenes where a Performer of a Required gender (`keep`; every Performer when none is
   * Required) with a known age was younger, or older, on the Scene's date; 0 or absent: any.
   */
  minAge?: number;
  maxAge?: number;
  /**
   * StashDB's Scope is Recent days only, this many days (`scope.ts`; 0: none). Its date rolls
   * forward each day, so only the days join the `filterKey`; the date is asked of StashDB
   * (`SceneScope.from`) and never removes a Scene through a walk: the removal task does (ADR-0009).
   */
  recentDays?: number;
}

export const NO_FILTERS: CatalogueFilters = { keep: [], drop: [], list: [] };

/** The settings the import's scope reads. */
export const SCOPE_SETTINGS = { fromYear: "importFromYear", noTags: "excludeTags", noStudios: "excludeStudios", minMinutes: "minMinutes", minAge: "minAge", maxAge: "maxAge" } as const;

/** Each gender's setting (2026-11-24): `required`, `allowed` (the default) or `excluded`. */
export const GENDER_SETTING = (g: (typeof GENDER_VALUES)[number]) => `gender${GENDER_KEYS[g]}`;

/** A text list as the settings form keeps it: an array, or one string of comma-separated names. */
function names(v: unknown): string[] {
  const raw = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
  return [...new Set(raw.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()))].sort();
}
const whole = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

/**
 * Each gender's suffix in settings: one dropdown per gender for the import, `genderFemale`
 * (required, allowed or excluded).
 */
export const GENDER_KEYS: Record<(typeof GENDER_VALUES)[number], string> = {
  FEMALE: "Female",
  MALE: "Male",
  TRANSGENDER_FEMALE: "TransFemale",
  TRANSGENDER_MALE: "TransMale",
  INTERSEX: "Intersex",
  NON_BINARY: "NonBinary",
};

/**
 * The setting for the Performers screens' list: the genders picked, as `GENDER_VALUES`. Left
 * empty, the screens list the Required genders, or everyone when none is Required: an Owner who
 * requires a gender nearly always wants that one listed, and the rule alone cannot tell two Allowed
 * genders apart, so the pick is there to overrule it.
 */
export const LIST_GENDERS_SETTING = "listGenders";

/** The genders the Performers screens list (empty: everyone), given the Required ones. */
function listedGenders(picked: unknown, required: string[]): string[] {
  const chosen = names(picked);
  const list = GENDER_VALUES.filter((g) => chosen.includes(g));
  return list.length > 0 ? list : required;
}

/** What to import, as the Owner set it. Throws when the settings cannot be read (`readSettings`). */
export const readFilters = async (host: Host): Promise<CatalogueFilters> => filtersIn(await readSettings(host));

/** What to import in these settings. */
export function filtersIn(s: Record<string, unknown>): CatalogueFilters {
  const chosen = (value: string) => GENDER_VALUES.filter((g) => s[GENDER_SETTING(g)] === value);
  const keep = chosen("required");
  const out: CatalogueFilters = { keep, drop: chosen("excluded"), list: listedGenders(s[LIST_GENDERS_SETTING], keep) };
  const minAge = whole(s[SCOPE_SETTINGS.minAge]);
  const maxAge = whole(s[SCOPE_SETTINGS.maxAge]);
  if (minAge) out.minAge = minAge;
  if (maxAge) out.maxAge = maxAge;
  // The year applies only on the Scope "From a year on".
  const scope = scopeIn(s);
  const fromYear = scope?.kind === "fromYear" ? scope.year : 0;
  if (scope?.kind === "recent") out.recentDays = scope.days;
  const minMinutes = whole(s[SCOPE_SETTINGS.minMinutes]);
  const noTags = names(s[SCOPE_SETTINGS.noTags]);
  const noStudios = names(s[SCOPE_SETTINGS.noStudios]);
  if (fromYear) out.fromYear = fromYear;
  if (minMinutes) out.minMinutes = minMinutes;
  if (noTags.length) out.noTags = noTags;
  if (noStudios.length) out.noStudios = noStudios;
  return out;
}

/** The genders a Viewer's Performers screens list; everyone when the settings were never read (`settingsForViewer`). */
export const listedForViewer = async (host: Host): Promise<string[]> => {
  const settings = await settingsForViewer(host);
  return settings ? filtersIn(settings).list : [];
};

/**
 * What to import without the Scope's date (the year or the Recent days): a lookup's, a Favourite's
 * history's or a trending Scene, and an edit to any Scene held, are kept whatever their date.
 */
export function withoutScopeDate(f: CatalogueFilters): CatalogueFilters {
  const out = { ...f };
  delete out.fromYear;
  delete out.recentDays;
  return out;
}

/** Whether any of the year, Recent days, Tag, Studio or length filters is set. */
export const hasScope = (f: CatalogueFilters) => !!(f.fromYear || f.recentDays !== undefined || f.minMinutes || f.minAge || f.maxAge || f.noTags?.length || f.noStudios?.length);

/** What decides which Scenes are in the catalogue; a change means walking every Scene again. */
export function filterKey(f: CatalogueFilters): string {
  const genders = f.keep.length === 0 && f.drop.length === 0 ? "" : `keep=${f.keep.join(",")};drop=${f.drop.join(",")}`;
  if (!hasScope(f)) return genders;
  // The Recent days only when set: the key of any other Scope does not name them.
  const scope = JSON.stringify({ y: f.fromYear ?? 0, m: f.minMinutes ?? 0, a: f.minAge ?? 0, b: f.maxAge ?? 0, t: f.noTags ?? [], s: f.noStudios ?? [], ...(f.recentDays !== undefined ? { r: f.recentDays } : {}) });
  return `${genders || "keep=;drop="};scope=${scope}`;
}

/**
 * The catalogue's key after a run that saw What to import change (#54): its pages were written
 * with more than one choice. No `filterKey` equals it, so the next sync walks every Scene, and
 * `filtersOfKey` reads it as no filters, the widest, so that walk removes whatever the current
 * choice leaves out.
 */
export const MIXED_FILTER_KEY = "mixed";

/** The filters a `filterKey` was made from; "" (or absent) is no filters, as is `MIXED_FILTER_KEY`. */
export function filtersOfKey(key: string | undefined): CatalogueFilters {
  const m = key ? /^keep=([^;]*);drop=([^;]*)(?:;scope=(.*))?$/.exec(key) : null;
  if (!m) return NO_FILTERS;
  const list = (s: string) => s.split(",").filter((v) => v !== "");
  const out: CatalogueFilters = { keep: list(m[1]!), drop: list(m[2]!), list: [] };
  if (m[3]) {
    try {
      const s = JSON.parse(m[3]) as { y?: number; m?: number; a?: number; b?: number; t?: string[]; s?: string[]; r?: number };
      if (s.y) out.fromYear = s.y;
      if (typeof s.r === "number") out.recentDays = s.r;
      if (s.m) out.minMinutes = s.m;
      if (s.a) out.minAge = s.a;
      if (s.b) out.maxAge = s.b;
      if (s.t?.length) out.noTags = s.t;
      if (s.s?.length) out.noStudios = s.s;
    } catch {
      // An unreadable scope: as none.
    }
  }
  return out;
}

/**
 * Whether StashDB, asked with `now`'s import scope (`scopeFor`: the year, Tags and Studios left
 * out), still answers with every Scene `before` kept that a walk could remove. When not, a walk that
 * must remove what `now` leaves out asks without a scope: StashDB would never answer with the Scenes
 * to remove (#54). The Scope's date (the year, the Recent days) removes nothing through a walk
 * (#68: the removal task removes what a narrower Scope leaves out, keeping Touched Scenes), so a
 * later year is safe to ask with.
 */
export function scopeKeepsAllOf(before: CatalogueFilters, now: CatalogueFilters): boolean {
  return (
    (now.noTags ?? []).every((t) => (before.noTags ?? []).includes(t)) &&
    (now.noStudios ?? []).every((t) => (before.noStudios ?? []).includes(t))
  );
}

/**
 * Whether `now` differs from `before` only by a narrower Scope date: the whole to from a year or
 * Recent days, a year to a later year or to Recent days, fewer Recent days. A walk of every Scene
 * then has nothing to add, and removes nothing for the date, so none is made: the removal task
 * removes what the narrower Scope leaves out (`scope/removal.ts`, #68).
 */
export function onlyScopeDateNarrowed(before: CatalogueFilters, now: CatalogueFilters): boolean {
  return filterKey(withoutScopeDate(before)) === filterKey(withoutScopeDate(now)) && scopeNarrowed(scopeOfFilters(before), scopeOfFilters(now));
}

/** The Scope a set of filters was made with, by its date. */
const scopeOfFilters = (f: CatalogueFilters): StashDbScope =>
  f.recentDays !== undefined ? { kind: "recent", days: f.recentDays } : f.fromYear ? { kind: "fromYear", year: f.fromYear } : { kind: "whole" };

/**
 * Whether every Scene `before` kept is still kept by `now`, so a walk under `now` cannot find
 * one it must remove. The Scope's date is left out (`scopeKeepsAllOf`): it removes nothing
 * through a walk. Checked on the sets, not per Scene, so it may say no when a removal is in fact
 * impossible, never the reverse.
 */
export function keepsAllOf(before: CatalogueFilters, now: CatalogueFilters): boolean {
  // The scope is only ever narrower or wider: every Tag, Studio and length the old one kept.
  const scopeWider =
    scopeKeepsAllOf(before, now) &&
    (now.minMinutes ?? 0) <= (before.minMinutes ?? 0) &&
    (now.minAge ?? 0) <= (before.minAge ?? 0) &&
    (!now.maxAge || (!!before.maxAge && now.maxAge >= before.maxAge));
  if (!scopeWider) return false;
  // The ages judge the Required genders' Performers, or everyone when none is Required.
  const judgesNoMore = before.keep.length === 0 || (now.keep.length > 0 && now.keep.every((g) => before.keep.includes(g)));
  if ((now.minAge || now.maxAge) && !judgesNoMore) return false;
  const none = (f: CatalogueFilters) => f.keep.length === 0 && f.drop.length === 0;
  if (none(now)) return true;
  if (none(before)) return false;
  const dropsNoMore = now.drop.every((g) => before.drop.includes(g));
  const keepsWider = now.keep.length === 0 || (before.keep.length > 0 && before.keep.every((g) => now.keep.includes(g)));
  return dropsNoMore && keepsWider;
}

/**
 * Whether `now` may keep a Scene that `before` left out: a walk made with `before` is then made
 * again. The year counts; the Recent days do not, since no history and no day of ThePornDB's is
 * walked by them.
 */
export function mayKeepMore(before: CatalogueFilters, now: CatalogueFilters): boolean {
  return !keepsAllOf(now, before) || (now.fromYear ?? 0) < (before.fromYear ?? 0);
}

/**
 * Whether a Scene belongs in the catalogue. With any gender rule set, a Scene whose Performers
 * have no gender on StashDB (or that lists none) is skipped: nothing shows that it matches.
 */
export function keepScene(scene: StashScene, f: CatalogueFilters): boolean {
  if (hasScope(f) && !inScope(scene, f)) return false;
  if (f.keep.length === 0 && f.drop.length === 0) return true;
  const present = new Set(scene.performers.flatMap(({ performer }) => (performer.gender ? [performer.gender] : [])));
  if (present.size === 0) return false;
  if (f.keep.length > 0 && !f.keep.some((g) => present.has(g))) return false;
  return !f.drop.some((g) => present.has(g));
}

/** Whether a held Scene has a Tag, or is of a Studio or parent Studio, left out: `inScope`'s rule on what its item says. */
export function hasNameLeftOut(item: { fields?: KindItemInput["fields"] }, f: Pick<CatalogueFilters, "noTags" | "noStudios">): boolean {
  const { tags, studio, network } = item.fields ?? {};
  if (f.noTags?.length && Array.isArray(tags) && tags.some((t) => f.noTags!.includes(t))) return true;
  return !!f.noStudios?.length && [studio, network].some((name) => typeof name === "string" && f.noStudios!.includes(name));
}

/** The year, Tag, Studio and length filters on one Scene. An undated Scene passes no year filter. */
export function inScope(scene: StashScene, f: CatalogueFilters): boolean {
  if (f.fromYear) {
    const year = Number((scene.release_date ?? scene.production_date ?? "").slice(0, 4));
    if (!year || year < f.fromYear) return false;
  }
  if (f.noTags?.length && scene.tags.some((t) => f.noTags!.includes(t.name))) return false;
  if (f.noStudios?.length && scene.studio && (f.noStudios.includes(scene.studio.name) || (scene.studio.parent && f.noStudios.includes(scene.studio.parent.name)))) return false;
  if (f.minMinutes) {
    const seconds = sceneDuration(scene);
    if (seconds !== null && seconds < f.minMinutes * 60) return false;
  }
  if (f.minAge || f.maxAge) {
    // Performers of a Required gender (or all, when none is), each on the Scene's date; no birth date, no judgement.
    const date = scene.release_date ?? scene.production_date;
    for (const { performer: p } of scene.performers) {
      if (!date || !p.birth_date || (f.keep.length > 0 && !(p.gender && f.keep.includes(p.gender)))) continue;
      const age = ageAt(p.birth_date, date);
      if (age === null) continue;
      if ((f.minAge && age < f.minAge) || (f.maxAge && age > f.maxAge)) return false;
    }
  }
  return true;
}

/** At most this many names left out are asked of ThePornDB by Test: each is a request of its paced pool. */
const THEPORNDB_NAMES_ASKED = 4;

/**
 * The Tag and Studio names left out that the install's Catalogue sources do not know, for the Test
 * button: an unknown one leaves nothing out. Each is asked of StashDB, with its key; a name it lacks,
 * or every name on a ThePornDB-only install, is asked of ThePornDB when a token is saved (its exact
 * name, at once, `getNow`, at most `THEPORNDB_NAMES_ASKED` of them) and named only when ThePornDB
 * lacks it too; one ThePornDB could not be asked about is not named. Null when every name is known,
 * or none is set, or neither source has a key.
 */
export async function scopeNamesNote(host: Host, given?: StashDB): Promise<string | null> {
  const f = await readFilters(host);
  if (!f.noTags?.length && !f.noStudios?.length) return null;
  const key = given ? null : await readApiKey(host);
  const db = given ?? (key ? stashdbFor(host, key) : null);
  let tags = [...(f.noTags ?? [])];
  let studios = [...(f.noStudios ?? [])];
  // Without StashDB, every name is left for ThePornDB to say.
  if (db) {
    const missing = async (list: string[], find: (n: string[]) => Promise<({ name: string } | null)[]>) =>
      list.length ? (await find(list)).flatMap((x, i) => (x ? [] : [list[i]!])) : [];
    tags = await missing(tags, (n) => db.tagsNamed(n));
    studios = await missing(studios, (n) => db.studiosNamed(n));
  }
  const token = tags.length || studios.length ? await readThePornDBKey(host) : null;
  if (!db && !token) return null;
  if (token) {
    const tpdb = thePornDBFor(host, token);
    let asked = 0;
    // Whether ThePornDB surely lacks the name: false when it holds it, or could not be asked.
    const lacks = async (path: "/tags" | "/sites", name: string) => {
      if (asked++ >= THEPORNDB_NAMES_ASKED) return false;
      try {
        const answer = await tpdb.getNow<{ data?: { name?: unknown }[] }>(path, { q: name, page: 1, per_page: 25 });
        return !(answer?.data ?? []).some((x) => typeof x.name === "string" && x.name.trim().toLowerCase() === name.toLowerCase());
      } catch {
        return false;
      }
    };
    const surelyLacked = async (path: "/tags" | "/sites", names: string[]) => {
      const out: string[] = [];
      for (const name of names) if (await lacks(path, name)) out.push(name);
      return out;
    };
    tags = await surelyLacked("/tags", tags);
    studios = await surelyLacked("/sites", studios);
  }
  const who = !db ? "ThePornDB does not know" : token ? "neither StashDB nor ThePornDB knows" : "StashDB does not know";
  const out: string[] = [];
  if (tags.length) out.push(`Tags ${who}: ${tags.join(", ")}.`);
  if (studios.length) out.push(`Studios ${who}: ${studios.join(", ")}.`);
  return out.length ? `What to import: ${out.join(" ")} Check the spelling.` : null;
}

/** Whether a Performer shows in Performer lists. One with no gender shows unless lists are limited. */
export function listsPerformer(gender: string | null | undefined, f: CatalogueFilters): boolean {
  return f.list.length === 0 || (!!gender && f.list.includes(gender));
}
