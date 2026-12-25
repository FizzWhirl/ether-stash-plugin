// Scenes for StashFlow: Stash's Scene filters turned into `kinds.browse` queries (plan §7). A
// Scene in Stash's shape is `stash-scene.ts`.
//
// **Ether is the source.** Lists and single Scenes come from `kinds.browse`, so the library's
// Rules and the viewer's access apply exactly as in Ether's own apps (#615, v0.3.16).
//
// **Ids are StashDB's UUIDs** for Scenes, Studios, Performers and Tags, except a Local Scene's
// (`local-<md5>`, `catalogue/scene-id.ts`), which has no `stash_ids`. Stash's GraphQL `ID` is a
// string; whether StashFlow ever needs it to be numeric is checked against the app itself.

import { MIN_IDS } from "./by-ids.ts";
import { KIND } from "../catalogue/kind.ts";
import { ageFieldSortOf, ageOrderOf, type AgeOrder } from "./age-sort.ts";
import { countSortOf } from "./count-sort.ts";
import { AGE_FIELDS, BREAST_TYPES, EVERY_AGE, MAX_AGE, MIN_AGE, readable } from "../catalogue/item.ts";
import { ageValueCount, asksAge } from "./age-query.ts";
import { COUNTRIES, countryName } from "../catalogue/countries.ts";
import type { AgesAsked, BrowseFacetAlt, Host, KindBrowseQuery, KindItemInput } from "../host.ts";
import { asksNothing, dateRanges, idsOf, isSet, passes, rangesOf, UnsupportedFilter, withModifier, type DateCriterion, type IntCriterion, type StringCriterion } from "./criteria.ts";
import { isTagName } from "./tag-ids.ts";
import type { Watched, WatchedNumber } from "./viewer-state.ts";
import { tagFamilyIn, yearRange, type Understood } from "./understand.ts";
import { LOCAL_FILE_FIELD, LOCAL_SCENE_FIELD } from "../local/scenes.ts";
import { MAX_FACET_VALUES } from "./scene-browse.ts";
import { STASHDB_URL } from "../stashdb/client.ts";
import { idAtEndpoint } from "./stash-ids.ts";

type Item = KindItemInput & { unavailable?: unknown };

/** Stash's `FindFilterType`. */
export interface FindFilter {
  q?: string | null;
  page?: number | null;
  per_page?: number | null;
  sort?: string | null;
  direction?: "ASC" | "DESC" | null;
}

/**
 * Stash sort keys as the kind's declared sorts. Random (`random_<seed>`) is paged in its own way
 * (`randomSeed`, `random-scenes.ts`) over the newest-first query; other unknown ones fall back to newest.
 */
function sortOf(sort: string | null | undefined): string {
  switch (sort) {
    case "title":
      return "title";
    case "created_at":
    case "updated_at":
      return "added";
    // StashDB's production date is the release date for nearly every Scene; Ether cannot sort by
    // the `production` field (2026-11-27).
    case "production_date":
      return "released";
    // The Scene's length is its item's `index` (item shape 11). A Scene of unknown length has 0;
    // shortest first lists those last (`paging.ts`).
    case "duration":
      return "index";
    default:
      return "released";
  }
}

/** Names for StashDB ids, so a Stash filter by id becomes an Ether facet by name. */
export type NameLookup = (kind: "performer" | "studio" | "tag", ids: string[]) => Promise<string[]>;

/** What a Scene query needs besides the filter itself. */
export interface SceneContext {
  names: NameLookup;
  /**
   * These Performer ids with those paired with them across sources (`theporndb/performer-pairs.ts`),
   * so a Performer's Scenes are both sources'. Absent: the ids alone.
   */
  performerTwins?: (ids: string[]) => Promise<string[]>;
  /** The other names a StashDB Tag has, or had, on held Scenes (`otherNamesOf`, `tag-ids.ts`). */
  otherTagNames?: (id: string) => Promise<string[]>;
  /** These Studio ids with each StashDB Studio's ThePornDB twins (`theporndb/stashdb-lists.ts`). */
  studioTwins?: (ids: string[]) => Promise<string[]>;
  /** The Viewer's starred Performers, for `performer_favorite`. */
  favouritePerformers?: string[];
  /** The Scenes with any of these values of a field, newest first, however many (`scenesWithAny`); absent, more than Ether's bound of them are refused. */
  scenesWithAny?: (field: string, values: string[]) => Promise<string[]>;
  /** The Viewer's history, read only when a criterion or sort needs it; absent without a Viewer. */
  history?: () => Promise<Record<string, Watched>>;
  /** Reads the search text for names (`understand.ts`); absent, it is searched as typed (Kodi). */
  understand?: (q: string) => Promise<Understood | null>;
  /** StashDB's trending Scene ids, most trending first (`catalogue/trending.ts`); empty when none is kept. */
  trending?: () => Promise<string[]>;
  /** The library's Tag names (the Scene counts' `tags`), for a searched Tag's similar ones (`tagFamily`). */
  tagNames?: () => Promise<string[]>;
  /**
   * A StashFlow Group's Scene ids, in the Group's order (`groups.ts`): only these, in this order,
   * as the trending list is. Absent when the query names no listed Group.
   */
  listed?: string[];
  /**
   * Scene ids a Group criterion leaves out (`groups.ts`: "excludes" or "is empty", 2026-11-25),
   * as many as Ether's bound leaves room for.
   */
  unlisted?: string[];
  /**
   * Some Local Scene is hidden because its only file is Missing (`local/missing.ts`): leave out
   * every Scene marked `localFile` "no". Only while one exists, so no other list pays for it.
   */
  hideMissing?: boolean;
  /**
   * The catalogue is written with each Performer's StashDB id (`PERFORMER_IDS_SHAPE`): Performer
   * criteria ask by id, so a namesake's Scenes are not found. Absent or false: by name.
   */
  performerIds?: boolean;
  /**
   * The genders the Performers screens list (`CatalogueFilters.list`, StashDB's words): an age
   * criterion asks their Performers' ages. Absent or empty: every gender, as the screens then list.
   */
  featured?: string[];
  /** Whether a Studio is a network: its sub-studios' Scenes carry it as `network` (the Scene counts). */
  isNetwork?: (name: string) => Promise<boolean>;
}

/** The genders whose Performers are the Featured Performers: those the screens list, or every gender. */
export const featuredGenders = (ctx: Pick<SceneContext, "featured">): string[] => (ctx.featured?.length ? ctx.featured : Object.keys(AGE_FIELDS));

/** A Stash Scene query, ready for Ether. */
export interface ScenePlan {
  query: KindBrowseQuery;
  /** Nothing can match (a favourites filter with no favourites, "interactive" Scenes). */
  empty: boolean;
  /** Sorted by the Viewer's own history: these Scene ids, in this order, and only these. */
  order?: string[];
  /**
   * After `order`, the rest of the library, newest first (2026-11-23): a sort by the Viewer's own
   * rating, play count and the like lists every Scene, those with a value first, as Stash does.
   */
  rest?: KindBrowseQuery;
  /**
   * Only these Scenes, by the Viewer's history or a list of names past Ether's bound: more than the query itself can name within Ether's
   * bound, so it does not (`by-ids.ts`). In `order` when there is one (the same ids), else by the
   * query's sort.
   */
  among?: string[];
  /** `among` is the Scenes of names past Ether's bound, not of the history alone: what a list too long says it is of. */
  ofNames?: boolean;
  /** Scenes the Viewer's history leaves out of `query` (of `rest`, when there is one), more than it can leave out itself. */
  without?: string[];
  /** Stash's `performer_age` sort with several Featured genders, read in age buckets (`age-sort.ts`); the query is newest first. */
  byAge?: AgeOrder;
  /**
   * The search box was read for names (`understand.ts`) and that changed the query: the same
   * query with the words as typed, for `title-search.ts`. Absent when nothing was read.
   */
  plain?: ScenePlan;
  /** The words of the search box as typed (after "trending"), when `plain` is set. */
  typed?: string;
  /** The read search left words as text (so it may be a title); when `plain` is set. */
  leftText?: boolean;
  /**
   * The reading named no Performer or Studio (the names titles hold) and left one word as text,
   * as in "blonde milff kitchen": looks, Tags, ages or years and one word are not a title, so
   * `title-search.ts` asks no title probe (2026-11-22). When `plain` is set.
   */
  notTitle?: boolean;
  /**
   * The reading names a Tag or a look, which a Scene with the word in its title need not have
   * ("garden hose": the Tag Garden), beside words left as text or another such name, or by a phrase, and no age,
   * gender or year, which are never in a Scene's text: where its Scenes run out, those of the
   * words as typed follow (`title-search.ts`). One word that is a Tag is that Tag, and a Performer's or Studio's
   * name beside Tags is read whole. When `plain` is set.
   */
  typedToo?: boolean;
}

/**
 * Stash criteria answered from the Viewer's history: the record's field, with Stash's default for
 * a Scene never touched (no rating; 0 of the rest).
 */
const PERSONAL: Record<string, { label: string; field: WatchedNumber }> = {
  rating100: { label: "your rating", field: "rating" },
  play_count: { label: "play count", field: "plays" },
  o_counter: { label: "O-count", field: "o" },
  play_duration: { label: "time watched", field: "duration" },
  resume_time: { label: "resume point", field: "resume" },
};

const personalValue = (w: Watched | undefined, field: WatchedNumber): number | null => w?.[field] ?? (field === "rating" ? null : 0);

/** Stash sorts answered from the Viewer's history, by the record's field: only Scenes with a value, best first. */
const PERSONAL_SORTS: Record<string, WatchedNumber> = {
  last_played_at: "playedAt",
  play_count: "plays",
  o_counter: "o",
  // Recorded from 2026-11-27: O's counted before then have no time.
  last_o_at: "oAt",
  play_duration: "duration",
  resume_time: "resume",
  rating: "rating",
};

/** Scene criteria that mean "none" when true and "all" when false: the add-on has no such Scenes. */
const NEVER_TRUE = new Set(["interactive", "has_markers"]);

/** Labels for the criteria that cannot be answered, in StashFlow's words. */
const LABELS: Record<string, string> = {
  code: "studio code", details: "details", director: "director", path: "file path", url: "URL", captions: "captions",
  // StashDB Performers have no Tags (its `Performer` type has none), so nothing can be asked of them.
  files_filter: "folder", performer_tags: "performer tags (StashDB Performers have none)", groups: "groups", duplicated: "duplicates",
  resolution: "resolution", orientation: "orientation", interactive_speed: "interactive speed",
  bitrate: "bitrate", framerate: "frame rate", video_codec: "video codec", audio_codec: "audio codec",
  oshash: "file hash", checksum: "file checksum", phash_distance: "perceptual hash", file_count: "number of files",
  created_at: "date added", updated_at: "date updated", custom_fields: "custom fields", id: "Scene number",
};

/** The indexed counts behind Stash's `performer_count` and `tag_count` criteria (item shape 11). */
const COUNT_FIELDS: Record<string, { field: string; label: string }> = {
  performer_count: { field: "performerCount", label: "number of performers" },
  tag_count: { field: "tagCount", label: "number of tags" },
};

/**
 * Stash's `is_missing` values the Scenes can answer: the indexed field asked empty, the Scene
 * having no StashDB id (a Local Scene), or something no Scene here has (galleries, groups). The
 * rest are refused, `cover` among them: whether a Scene has a picture of its own is not indexed.
 */
const MISSING_BLANK: Record<string, string> = { date: "released", production_date: "production", studio: "studio", tags: "tags" };
const MISSING_ALWAYS = new Set(["galleries", "group", "groups"]);

/** A Performer, Studio or Tag criterion as names: any of (`facets`), all of (`allFacets`), none of (`excludeFacets`). */
interface NameFacets {
  any?: string[];
  all?: string[];
  none?: string[];
  /** It names a Performer, Studio or Tag StashDB does not know as required: no Scene can match. */
  empty: boolean;
}

/**
 * A Performer, Studio or Tag criterion as facets of names (#626, v0.3.17). StashFlow sends a
 * modifier and ids; Kodi's saved filters add `excludes` (ids to leave out) and `depth`. INCLUDES is
 * any of the ids, INCLUDES_ALL all of them, EXCLUDES and NOT_EQUALS none; `excludes` is none of
 * those too. "Has none" and "has any" (IS_NULL, NOT_NULL) cannot be asked and are refused.
 */
async function nameFacet(c: unknown, kind: "performer" | "studio" | "tag", label: string, lookup: NameLookup, otherTagNames: SceneContext["otherTagNames"]): Promise<NameFacets> {
  // A Tag no source gives an id has its name for one (`tag-ids.ts`), which the Scenes that carry it hold.
  const names: NameLookup = async (of, ids) =>
    of === "tag" && ids.some(isTagName) ? (await Promise.all(ids.map(async (id) => ((await lookup(of, [id]))[0] ?? (isTagName(id) ? id : []))))).flat() : lookup(of, ids);
  // Any of a Tag's names, or none of them. All of several Tags is asked by the one name each (a facet
  // cannot ask "this name or that one, and another Tag").
  const withOthers = async (found: string[], ids: string[]) =>
    kind === "tag" && otherTagNames ? [...new Set([...found, ...(await Promise.all(ids.map(otherTagNames))).flat()])] : found;
  const criterion = c as { modifier?: string; excludes?: unknown };
  const modifier = criterion.modifier ?? "INCLUDES";
  if (modifier === "IS_NULL" || modifier === "NOT_NULL") throw new UnsupportedFilter(`${label} being empty or set`);
  const ids = idsOf(c);
  const excluded = idsOf({ value: criterion.excludes });
  const out: NameFacets = { empty: false };
  if (modifier === "EXCLUDES" || modifier === "NOT_EQUALS") excluded.unshift(...ids);
  else if (ids.length > 0) {
    const found = await names(kind, ids);
    // An id StashDB does not know names nothing: "any of" fails when none is known, "all of" when one is not.
    if (modifier === "INCLUDES_ALL" && ids.length > 1) {
      out.all = found;
      out.empty = found.length < ids.length;
    } else {
      out.any = await withOthers(found, ids);
      out.empty = out.any.length === 0;
    }
  }
  // Excluding an unknown id leaves nothing out.
  if (excluded.length > 0) {
    const found = await withOthers(await names(kind, [...new Set(excluded)]), excluded);
    if (found.length > 0) out.none = found;
  }
  return out;
}

const add = (map: Record<string, string[]>, field: string, values: string[] | undefined) => {
  if (values?.length) map[field] = [...(map[field] ?? []), ...values];
};
const valueCount = (...maps: Record<string, string[]>[]) => maps.reduce((n, m) => n + Object.values(m).reduce((k, v) => k + v.length, 0), 0);
/** The values of any-of groups across fields, which count toward Ether's bound too. */
const acrossCount = (groups: BrowseFacetAlt[][]) => groups.flat().reduce((n, alt) => n + alt.values.length, 0);
/** Stash's "is empty" / "is set" modifier on a criterion, if that is what it asks. */
const isNullCheck = (c: unknown): "IS_NULL" | "NOT_NULL" | null => {
  const m = (c as { modifier?: string } | null)?.modifier;
  return m === "IS_NULL" || m === "NOT_NULL" ? m : null;
};

/** Every age the `ages` field may hold, as its strings. */
const ALL_AGES = Array.from({ length: MAX_AGE - MIN_AGE + 1 }, (_, i) => String(MIN_AGE + i));

/** The ages, as `ages` values, that pass an int criterion. */
export function agesPassing(c: IntCriterion, what: string): string[] {
  if (typeof c.value !== "number") throw new UnsupportedFilter(what);
  return ALL_AGES.filter((a) => passes(c, Number(a)));
}

/** Where an age criterion's question goes, and whose ages it asks. */
interface AgeTarget {
  /** The ages the query asks (`KindBrowseQuery.ages`). */
  asked: AgesAsked[];
  /** The genders the Performers screens list (`SceneContext.featured`). */
  genders: string[];
  /** A Scene with a listed Performer whose age is not known is left out. */
  strict: boolean;
}

/**
 * An age criterion: "is empty" is a Scene with no Featured Performer of known age (every age left
 * out of `ages`, which holds exactly the Featured Performers' known ages), "is set" one with one
 * (any age in `ages`). Both are counted and estimated as any facet is; measured on live
 * (2026-12-09, 943,821 Scenes, 40 rows, no total): every age left out 179 ms, beside Available
 * 637 ms; any age beside Available 708 ms (alone, Ether does not list it in 30 s: the list is
 * walked, `paging.ts`). An age past `MAX_AGE` comes from a wrong date (`item.ts`): as it passes no
 * age asked for, it is no known age here either. Otherwise every Featured Performer with a known age
 * passes (the owner's choice over Stash's "any of them", 2026-11-25), asked of the listed genders'
 * youngest and oldest ages (`age-query.ts`). Returns whether no age can pass.
 */
function addAgeCriterion(c: IntCriterion, facets: Record<string, string[]>, excludeFacets: Record<string, string[]>, to: AgeTarget): boolean {
  if (c.modifier === "IS_NULL" || c.modifier === "NOT_NULL") {
    add(c.modifier === "IS_NULL" ? excludeFacets : facets, "ages", [...EVERY_AGE]);
    return false;
  }
  const ages = agesPassing(c, "the Performers' Age in the Scene").map(Number);
  if (ages.length === 0) return true;
  const lo = ages[0]!;
  const hi = ages.at(-1)!;
  const passing = new Set(ages);
  const holes = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).filter((a) => !passing.has(a));
  to.asked.push({ genders: to.genders, lo, hi, ...(holes.length > 0 ? { holes } : {}), ...(to.strict ? { strict: true } : {}) });
  return false;
}

/** A Stash text value as the readable word the item holds: "middle eastern" or "MIDDLE_EASTERN" → "Middle eastern". */
const asWord = (v: string) => readable(v.trim().toUpperCase().replace(/[\s-]+/g, "_"));

/** A country as the item holds it: a code ("JP") or a name in any case ("japan") → "Japan". */
function asCountry(v: string): string {
  const t = v.trim();
  if (/^[a-z]{2}$/i.test(t)) return countryName(t);
  return Object.values(COUNTRIES).find((name) => name.toLowerCase() === t.toLowerCase()) ?? t;
}

/**
 * Stash's `performers_filter` on a Scene (a Performer filter its Performers must match) for what
 * the items index about featured Performers (shape 4): age, hair and eye colour, ethnicity,
 * country, breast type. Each is asked of the Scene's featured Performers on its own, so "blonde,
 * under 30" finds a Scene with a blonde of 40 and a brunette of 25 too. Anything else is refused.
 * Returns whether nothing can match.
 */
function performerFacets(sub: Record<string, unknown>, facets: Record<string, string[]>, excludeFacets: Record<string, string[]>, ages: AgeTarget): boolean {
  let empty = false;
  const text = (key: string, field: string, value: (v: string) => string) => {
    const c = sub[key] as StringCriterion;
    const modifier = c.modifier ?? "EQUALS";
    if (!c.value?.trim() || !["EQUALS", "INCLUDES", "NOT_EQUALS", "EXCLUDES"].includes(modifier)) throw new UnsupportedFilter(`performer ${key.replace("_", " ")} (${modifier})`);
    add(modifier === "EQUALS" || modifier === "INCLUDES" ? facets : excludeFacets, field, [value(c.value)]);
  };
  for (const [key, c] of Object.entries(sub)) {
    if (!isSet(c)) continue;
    switch (key) {
      case "age":
        if (addAgeCriterion(c as IntCriterion, facets, excludeFacets, ages)) empty = true;
        break;
      case "hair_color":
        text(key, "hair", asWord);
        break;
      case "eye_color":
        text(key, "eyes", asWord);
        break;
      case "ethnicity":
        text(key, "ethnicity", asWord);
        break;
      case "country":
        text(key, "country", asCountry);
        break;
      case "fake_tits":
        text(key, "breasts", (v) => (/natural|^no$/i.test(v.trim()) ? BREAST_TYPES.NATURAL! : BREAST_TYPES.FAKE!));
        break;
      default:
        throw new UnsupportedFilter(`performer ${key.replace(/_/g, " ")}`);
    }
  }
  return empty;
}

/** Whether a search asks for StashDB's trending Scenes: the word "trending", taken out of it. */
export function trendingWord(q: string): { trending: boolean; rest: string } {
  const words = q.split(/\s+/).filter(Boolean);
  const rest = words.filter((w) => w.toLowerCase().replace(/[^a-z]/g, "") !== "trending");
  return { trending: rest.length < words.length, rest: rest.join(" ") };
}

/**
 * A Stash Scene query as a `kinds.browse` query (see `criteria.ts` for what Ether can be asked).
 * Throws `UnsupportedFilter` for a criterion it cannot answer.
 */
export async function sceneQuery(filter: FindFilter, sceneFilter: Record<string, unknown>, ctx: SceneContext): Promise<ScenePlan> {
  const facets: Record<string, string[]> = {};
  const allFacets: Record<string, string[]> = {};
  const excludeFacets: Record<string, string[]> = {};
  // Fields asked empty (true) or set (false), any-of groups across fields, and text to leave out
  // (ether#807, Ether v0.3.22).
  const blank: Record<string, boolean> = {};
  const across: BrowseFacetAlt[][] = [];
  const notWords: string[] = [];
  let empty = false;
  const words: string[] = [];
  const personal: ((w: Watched | undefined) => boolean)[] = [];
  const personalLabels: string[] = [];
  // Whose ages an age criterion asks: the listed genders, or every gender when the screens list everyone.
  const agesAsked: AgesAsked[] = [];
  const ages: AgeTarget = { asked: agesAsked, genders: featuredGenders(ctx), strict: false };

  for (const [key, c] of Object.entries(sceneFilter)) {
    if (!isSet(c) || asksNothing(c)) continue;
    switch (key) {
      case "performers":
      case "studios":
      case "tags": {
        // By id when the catalogue has them: no name to look up, and no namesake.
        if (key === "performers" && ctx.performerIds) {
          const p = c as { modifier?: string; excludes?: unknown };
          const modifier = p.modifier ?? "INCLUDES";
          if (modifier === "IS_NULL" || modifier === "NOT_NULL") {
            blank.performerIds = modifier === "IS_NULL";
            break;
          }
          const ids = idsOf(c);
          const none = idsOf({ value: p.excludes });
          // Any of them, or none of them, is any or none of each one's ids across sources; all of
          // them is asked of the ids as given (a facet cannot ask "this one or their twin, and that one").
          const twins = ctx.performerTwins ?? (async (given: string[]) => given);
          if (modifier === "EXCLUDES" || modifier === "NOT_EQUALS") none.push(...ids);
          else if (modifier === "INCLUDES_ALL" && ids.length > 1) add(allFacets, "performerIds", ids);
          else add(facets, "performerIds", await twins(ids));
          add(excludeFacets, "performerIds", none.length > 0 ? await twins([...new Set(none)]) : []);
          break;
        }
        const kind = key === "performers" ? "performer" : key === "studios" ? "studio" : "tag";
        const field = key === "studios" ? "studio" : key;
        // "Has none" / "has any" (Stash's IS_NULL / NOT_NULL): the field asked empty or set.
        const nullModifier = (c as { modifier?: string }).modifier;
        if (nullModifier === "IS_NULL" || nullModifier === "NOT_NULL") {
          blank[field] = nullModifier === "IS_NULL";
          break;
        }
        // A StashDB Studio's list shows the Scenes kept from its ThePornDB twins too (any of them,
        // or none of them; all of them as given), under ThePornDB's spelling of the name.
        const studioModifier = (c as { modifier?: string }).modifier ?? "INCLUDES";
        const withTwins = key === "studios" && ctx.studioTwins && !(studioModifier === "INCLUDES_ALL" && idsOf(c).length > 1);
        const criterion = withTwins
          ? { ...(c as object), value: await ctx.studioTwins!(idsOf(c)), excludes: await ctx.studioTwins!(idsOf({ value: (c as { excludes?: unknown }).excludes })) }
          : c;
        const named = await nameFacet(criterion, kind, key, ctx.names, ctx.otherTagNames);
        // A Studio's Scenes are its sub-studios' too, whatever `depth` says: StashDB and ThePornDB answer its
        // list so (`stashdb/lookups.ts`), and StashFlow's Studio page asks with none. A network's Scenes carry it as
        // `network` (as the search box reads one), its own as `studio`: one any-of across both fields
        // (ether#807), beside any other Studios asked. One left out takes them with it only when `depth` says so.
        const depth = Number((c as { depth?: unknown }).depth ?? 0);
        if (key === "studios" && ctx.isNetwork) {
          const nets = async (list: string[] = [], look = true) => {
            const flags = await Promise.all(list.map((n) => look && ctx.isNetwork!(n)));
            return { nets: list.filter((_, i) => flags[i]), own: list.filter((_, i) => !flags[i]) };
          };
          const any = await nets(named.any);
          if (any.nets.length > 0) across.push([{ field: "network", values: any.nets }, { field: "studio", values: [...any.nets, ...any.own] }]);
          else add(facets, "studio", any.own);
          add(allFacets, "studio", named.all);
          const none = await nets(named.none, depth !== 0);
          add(excludeFacets, "network", none.nets);
          add(excludeFacets, "studio", [...none.nets, ...none.own]);
          if (named.empty) empty = true;
          break;
        }
        add(facets, field, named.any);
        add(allFacets, field, named.all);
        add(excludeFacets, field, named.none);
        if (named.empty) empty = true;
        break;
      }
      // **Organized means Available** (decided 2026-11-20, plan §7): StashFlow's Organized chips
      // (All / Organized / Unorganized) sit at the top of its Scene filter, are kept per device as
      // a default, and are restored by presets, and the add-on has no other use for them. A custom
      // criterion would be dropped by StashFlow when it decodes a preset.
      case "organized":
        if (c === true || c === "true") facets.availability = ["yes"];
        else if (c === false || c === "false") facets.availability = ["no"];
        else throw new UnsupportedFilter("organized with a value that is neither true nor false");
        break;
      // The add-on's own criterion, never StashFlow's: the Unmatched Group (`groups.ts`), in it
      // (true) or outside it (false), by the indexed `localScene` field (`local/scenes.ts`).
      case "local_scene":
        if (c === true) facets[LOCAL_SCENE_FIELD] = ["yes"];
        else add(excludeFacets, LOCAL_SCENE_FIELD, ["yes"]);
        break;
      // The add-on's own criterion: the Matched files Group (`groups.ts`), a source's Scenes with a
      // Local file. Outside it is "no Local file, or a Local Scene", which facets cannot say.
      case "local_matched":
        if (c !== true) throw new UnsupportedFilter("leaving out Matched files");
        facets[LOCAL_FILE_FIELD] = ["yes"];
        add(excludeFacets, LOCAL_SCENE_FIELD, ["yes"]);
        break;
      case "performer_favorite":
        if (c !== true) break;
        if (!ctx.favouritePerformers?.length) {
          empty = true;
          break;
        }
        if (ctx.performerIds) facets.performerIds = [...(facets.performerIds ?? []), ...(ctx.performerTwins ? await ctx.performerTwins(ctx.favouritePerformers) : ctx.favouritePerformers)];
        else facets.performers = [...(facets.performers ?? []), ...(await ctx.names("performer", ctx.favouritePerformers))];
        break;
      case "title": {
        const t = c as StringCriterion;
        // "Excludes": Ether leaves out what the same text search would find (ether#807).
        if (t.modifier === "EXCLUDES") {
          if (t.value?.trim()) notWords.push(t.value.trim());
          break;
        }
        if (t.modifier && !["EQUALS", "INCLUDES"].includes(t.modifier)) throw new UnsupportedFilter(withModifier("title", t.modifier));
        if (t.value?.trim()) words.push(t.value.trim());
        break;
      }
      case "date":
        if (isNullCheck(c)) blank.released = isNullCheck(c) === "IS_NULL";
        else facets.released = dateRanges(c as DateCriterion, "date");
        break;
      // StashDB's production date, the item's indexed `production` field (2026-11-25).
      case "production_date":
        if (isNullCheck(c)) blank.production = isNullCheck(c) === "IS_NULL";
        else facets.production = dateRanges(c as DateCriterion, "production date");
        break;
      // Each featured Performer's age at the Scene's date (shape 4): every one of them in range.
      case "performer_age":
        if (addAgeCriterion(c as IntCriterion, facets, excludeFacets, { ...ages, strict: true })) empty = true;
        break;
      // There are no Galleries (removed 2026-11-25): no Scene is in one.
      case "galleries": {
        const modifier = (c as { modifier?: string }).modifier ?? "INCLUDES";
        if (modifier === "NOT_NULL" || ((modifier === "INCLUDES" || modifier === "INCLUDES_ALL" || modifier === "EQUALS") && idsOf(c).length > 0)) empty = true;
        break;
      }
      case "performers_filter":
        if (performerFacets(c as Record<string, unknown>, facets, excludeFacets, ages)) empty = true;
        break;
      case "duration": {
        const d = c as IntCriterion;
        if (isNullCheck(d)) blank.duration = isNullCheck(d) === "IS_NULL";
        else facets.duration = rangesOf(d, "duration", 0);
        break;
      }
      case "last_played_at": {
        const d = c as DateCriterion;
        const at = (w: Watched | undefined) => (w?.playedAt ? Math.floor(w.playedAt / 1000) : null);
        let test: (n: number | null) => boolean;
        if (d.modifier === "IS_NULL") test = (n) => n === null;
        else if (d.modifier === "NOT_NULL") test = (n) => n !== null;
        else {
          const ranges = dateRanges(d, "last played").map((r) => r.split("..").map(Number) as [number, number]);
          test = (n) => n !== null && ranges.some(([lo, hi]) => n >= lo && n <= hi);
        }
        personal.push((w) => test(at(w)));
        personalLabels.push("last played");
        break;
      }
      // The number of Performers or Tags: ranges on the indexed counts (#141). Every Scene has both.
      case "performer_count":
      case "tag_count": {
        const n = c as IntCriterion;
        const { field, label } = COUNT_FIELDS[key]!;
        if (isNullCheck(n) === "IS_NULL") empty = true;
        else if (!isNullCheck(n)) {
          // Below 0 is no count: "not 0" is 1 and up, and "fewer than 0" is no Scene.
          const ranges = rangesOf(n, label, 0).filter((r) => {
            const [lo, hi] = r.split("..").map(Number);
            return lo! <= hi!;
          });
          if (ranges.length === 0) empty = true;
          else facets[field] = ranges;
        }
        break;
      }
      case "is_missing": {
        const what = String(c);
        if (MISSING_BLANK[what]) blank[MISSING_BLANK[what]] = true;
        else if (what === "performers") blank[ctx.performerIds ? "performerIds" : "performers"] = true;
        else if (what === "stash_id") facets[LOCAL_SCENE_FIELD] = ["yes"];
        else if (!MISSING_ALWAYS.has(what)) throw new UnsupportedFilter(`missing ${what.replace(/_/g, " ")}`);
        break;
      }
      // A StashDB Scene has one StashDB id, its own (the indexed `stashId`); a Local Scene has none
      // (its `stashId` is its own `local-` id, never a StashDB one). An id asked at an endpoint is
      // read as that source's (`idAtEndpoint`): a `tpdb-` id is never taken for StashDB's.
      case "stash_id_endpoint": {
        const s = c as { endpoint?: string | null; stash_id?: string | null; modifier?: string };
        const modifier = s.modifier ?? "EQUALS";
        const ours = !s.endpoint || s.endpoint === STASHDB_URL;
        if (modifier === "IS_NULL") {
          if (ours) facets[LOCAL_SCENE_FIELD] = ["yes"];
        } else if (modifier === "NOT_NULL") {
          if (ours) add(excludeFacets, LOCAL_SCENE_FIELD, ["yes"]);
          else empty = true;
        } else if (modifier === "EQUALS" || modifier === "NOT_EQUALS") {
          const yes = modifier === "EQUALS";
          if (!s.stash_id) {
            // Any id at that endpoint, or none.
            if (yes && ours) add(excludeFacets, LOCAL_SCENE_FIELD, ["yes"]);
            else if (yes) empty = true;
            else if (ours) facets[LOCAL_SCENE_FIELD] = ["yes"];
          } else {
            const id = idAtEndpoint(s.endpoint, s.stash_id);
            if (id === null) {
              if (yes) empty = true;
            } else if (yes) facets.stashId = [...(facets.stashId ?? []), id];
            else add(excludeFacets, "stashId", [id]);
          }
        } else throw new UnsupportedFilter(`StashDB id (${modifier})`);
        break;
      }
      case "stash_id_count": {
        const n = c as IntCriterion;
        if (isNullCheck(n)) {
          if (isNullCheck(n) === "IS_NULL") empty = true;
          break;
        }
        const one = passes(n, 1);
        const none = passes(n, 0);
        if (one && !none) add(excludeFacets, LOCAL_SCENE_FIELD, ["yes"]);
        else if (none && !one) facets[LOCAL_SCENE_FIELD] = ["yes"];
        else if (!one && !none) empty = true;
        break;
      }
      // StashDB Performers have no Tags: "has none" is every Scene, "has any" none; a Tag is refused,
      // as a filter that can only ever list nothing (#145).
      case "performer_tags": {
        const m = isNullCheck(c);
        if (m === "NOT_NULL") empty = true;
        else if (!m) throw new UnsupportedFilter(LABELS.performer_tags!);
        break;
      }
      default: {
        const p = PERSONAL[key];
        if (p) {
          const ic = c as IntCriterion;
          personal.push((w) => passes(ic, personalValue(w, p.field)));
          personalLabels.push(p.label);
          break;
        }
        if (NEVER_TRUE.has(key)) {
          if (c === true || c === "true") empty = true;
          break;
        }
        throw new UnsupportedFilter(LABELS[key] ?? key.replace(/_/g, " "));
      }
    }
  }
  if (ctx.hideMissing) add(excludeFacets, LOCAL_FILE_FIELD, ["no"]);
  if (ctx.unlisted?.length) {
    const room = MAX_FACET_VALUES - valueCount(facets, allFacets, excludeFacets) - acrossCount(across) - ageValueCount(agesAsked);
    add(excludeFacets, "stashId", ctx.unlisted.slice(0, Math.max(0, room)));
  }

  // The search box, read for names (`understand.ts`): Performers and Tags the Scene must all have,
  // a Studio or network, years; the rest stays text. Kept as typed when nothing is recognised, when
  // the lookup fails, or when the names would pass Ether's facet bound.
  let typed = filter.q?.trim() ?? "";
  // "trending" (or the sort): StashDB's trending Scenes, in their order (`catalogue/trending.ts`).
  // A listed Group (`groups.ts`) is a list too: within it, "trending" keeps its trending Scenes.
  let trending: string[] | null = ctx.listed ? [...ctx.listed] : null;
  const asked = trendingWord(typed);
  if ((asked.trending || filter.sort === "trending") && ctx.trending) {
    const list = await ctx.trending().catch(() => []);
    if (list.length > 0) {
      typed = asked.rest;
      const kept = new Set(list);
      trending = trending ? trending.filter((id) => kept.has(id)) : list;
    }
  }
  // The query as typed, kept for `title-search.ts` when the reading changes it.
  const asTyped = { facets: { ...facets }, allFacets: { ...allFacets }, excludeFacets: { ...excludeFacets }, blank: { ...blank }, across: [...across], ages: [...agesAsked], notWords: [...notWords], typed, empty };
  let read = false;
  let anyGroups: Record<string, string[][]> | undefined;
  let leftText = false;
  let notTitle = false;
  let typedToo = false;
  // Without a list kept yet, "trending" alone is looked for in titles, never read for names: that
  // would look the list's name up at the sources as a word.
  if (typed && ctx.understand && !(asked.trending && asked.rest === "")) {
    const meant = await ctx.understand(typed).catch(() => null);
    if (meant) {
      const all = { ...allFacets };
      const any = { ...facets };
      const groups: Record<string, string[][]> = {};
      const text = [meant.text];
      add(all, "performers", meant.performers);
      // Each Tag searched means it or any Tag named after it ("lesbo": Lesbian, Lesbian Action, …;
      // 2026-11-24). A Tag with no such Tags must be on the Scene, as named. Of the rest, one
      // family is the any-of list for `tags` and the others Ether's any-of groups (ether#767).
      const names = meant.tags.length > 0 && ctx.tagNames ? await ctx.tagNames().catch(() => [] as string[]) : [];
      // A split run's Tag stands beside each of its words' Tags ("creampie anal": Anal Creampie, or
      // Creampie and Anal Sex together).
      const families = meant.tags.map((t) => [...new Set([...(names.length > 0 ? tagFamilyIn(t, names) : [t]), ...(meant.tagAlso?.[t] ?? [])])]);
      add(all, "tags", families.filter((f) => f.length === 1).map((f) => f[0]!));
      const wide = families.filter((f) => f.length > 1);
      if (wide.length > 0 && !any.tags) any.tags = wide.shift()!;
      if (wide.length > 0) groups.tags = wide;
      const byField = new Map<string, string[]>();
      for (const s of meant.studios) byField.set(s.field, [...(byField.get(s.field) ?? []), s.name]);
      const moreAcross: BrowseFacetAlt[][] = [];
      for (const [field, names] of byField) {
        // A network means its sub-studios' Scenes (`network`) and its own (`studio`): any of both
        // fields (ether#807). Two named mean either.
        if (field === "network") moreAcross.push([{ field: "network", values: names }, { field: "studio", values: names }]);
        // A Scene has one Studio: two named mean either, unless the filter already chose some.
        else if (names.length > 1 && !any[field]) any[field] = names;
        else add(all, field, names);
      }
      if (meant.years.length > 0) {
        if (any.released) text.push(...meant.years.map(String));
        else any.released = meant.years.map(yearRange);
      }
      for (const look of meant.looks ?? []) add(all, look.field, [look.value]);
      // An age with no gender word ("under 30") is the Featured Performers', resolved as the app's
      // Performer age filter resolves it (`addAgeCriterion`): every one with a known age is in range,
      // the Scene has one, and none of theirs is unknown. A gender's age ("women under 30") is asked
      // of that gender alone, where one of unknown age keeps no Scene out; its opposite ("no men over
      // 50") leaves out the Scenes with one known to be in range. All of the genders' youngest and
      // oldest ages (`age-query.ts`), never of the text `ages`. A gender left out altogether ("no
      // men") goes the same way, so that the list is routed and counted as one with an age is.
      const moreAges: AgesAsked[] = [];
      let noAge = false;
      if (meant.ages && meant.ages.lo > meant.ages.hi) noAge = true;
      else if (meant.ages) moreAges.push({ genders: featuredGenders(ctx), lo: meant.ages.lo, hi: meant.ages.hi, strict: true });
      for (const whose of meant.genderAges ?? []) moreAges.push({ genders: [whose.gender], lo: whose.lo, hi: whose.hi, ...(whose.not ? { not: true } : {}), ...(whose.atAll ? { atAll: true } : {}) });
      // Every group's values count toward Ether's 256 a browse; past it, the words as typed.
      if (valueCount(any, all, excludeFacets) + Object.values(groups).flat(2).length + acrossCount([...across, ...moreAcross]) + ageValueCount([...agesAsked, ...moreAges]) <= MAX_FACET_VALUES) {
        Object.assign(facets, any);
        Object.assign(allFacets, all);
        across.push(...moreAcross);
        agesAsked.push(...moreAges);
        if (Object.keys(groups).length > 0) anyGroups = groups;
        if (noAge) empty = true;
        typed = text.filter(Boolean).join(" ");
        read = true;
        leftText = meant.text !== "";
        const loose = meant.tags.length + (meant.looks ?? []).length;
        // A phrase may name one Tag whole ("office desk", the Tag Desk by another of its names).
        const several = leftText || ((loose > 1 || /\s/.test(asTyped.typed.trim())) && meant.performers.length + meant.studios.length === 0);
        typedToo = loose > 0 && several && meant.years.length === 0 && moreAges.length === 0 && !noAge;
        notTitle = meant.performers.length === 0 && meant.studios.length === 0 && meant.text.split(/\s+/).filter(Boolean).length <= 1;
      }
    }
  }
  // The Viewer's history is read once, for both plans.
  let history: Promise<Record<string, Watched>> | undefined;
  const once = ctx.history ? () => (history ??= ctx.history!()) : undefined;
  const featured = featuredGenders(ctx);
  const plan = await finishPlan(filter, words, { facets, allFacets, excludeFacets, blank, across, ages: agesAsked, notWords, typed, empty, ...(anyGroups ? { anyGroups } : {}) }, personal, personalLabels, trending, once, featured, ctx.scenesWithAny);
  if (!read) return plan;
  const plain = await finishPlan(filter, words, asTyped, personal, personalLabels, trending, once, featured, ctx.scenesWithAny);
  return { ...plan, plain, typed: asTyped.typed, leftText, notTitle, typedToo };
}

/** What `sceneQuery` gathered before the Viewer's history, the sort and trending are applied. */
interface Gathered {
  facets: Record<string, string[]>;
  /** Any-of groups only the add-on checks (`KindBrowseQuery.anyGroups`). */
  anyGroups?: Record<string, string[][]>;
  allFacets: Record<string, string[]>;
  excludeFacets: Record<string, string[]>;
  /** Fields asked empty (true) or set (false): Ether's `empty`. */
  blank: Record<string, boolean>;
  /** Any-of groups across fields: Ether's `{any: […]}` groups. */
  across: BrowseFacetAlt[][];
  /** Ages in the Scene asked of the Performers' numbers (`KindBrowseQuery.ages`). */
  ages: AgesAsked[];
  /** Text to leave out: Ether's `excludeQuery`. */
  notWords: string[];
  typed: string;
  empty: boolean;
}

async function finishPlan(
  filter: FindFilter,
  words: string[],
  gathered: Gathered,
  personal: ((w: Watched | undefined) => boolean)[],
  personalLabels: string[],
  trending: string[] | null,
  readHistory: (() => Promise<Record<string, Watched>>) | undefined,
  featured: string[],
  scenesWithAny: SceneContext["scenesWithAny"],
): Promise<ScenePlan> {
  // Copies: the history and trending below add to them, once per plan.
  const facets = { ...gathered.facets };
  const allFacets = { ...gathered.allFacets };
  const excludeFacets = { ...gathered.excludeFacets };
  let empty = gathered.empty;
  const typed = gathered.typed;
  const q = [typed, ...words].filter(Boolean).join(" ");
  // The direction goes in the sort name (`released:desc`). Ether's `desc` flag means "reverse
  // this sort's default", and dates already default to newest first (`normalizeSortField`,
  // pluginitems/browse.go, v0.3.16), so `desc: true` gave oldest first, undated Scenes on top.
  // "Scene Number in Group", StashFlow's first order for a Group, is the Group's own: newest first,
  // in its natural direction (ascending), oldest first reversed (#130).
  const ascending = filter.sort === "group_scene_number" ? filter.direction === "DESC" : filter.direction === "ASC";
  const direction = ascending || (filter.sort === "title" && filter.direction !== "DESC") ? "asc" : "desc";
  const query: KindBrowseQuery = {
    sort: `${sortOf(filter.sort)}:${direction}`,
    ...(q ? { query: q } : {}),
  };

  // What Ether's bound leaves for the Viewer's history once the names are in.
  const roomLeft = () => MAX_FACET_VALUES - valueCount(facets, allFacets, excludeFacets) - acrossCount(gathered.across) - ageValueCount(gathered.ages);
  let room = roomLeft();
  // Names past the bound (300 Favourite Performers): the longest any-of list is looked up as its
  // Scenes, which the plan then names as it does the history's. Up to the bound Ether is asked by name.
  let within: string[] | null = null;
  const personalSort = PERSONAL_SORTS[filter.sort ?? ""];
  const byHistory = personal.length > 0 || personalSort !== undefined;
  if (scenesWithAny && !empty && room < 0) {
    const [field, values] = Object.entries(facets)
      .filter(([f]) => f !== "stashId")
      .sort((a, b) => b[1].length - a[1].length)[0] ?? ["", []];
    if (values.length >= MIN_IDS) {
      delete facets[field];
      room = roomLeft();
      if (room >= 0) within = await scenesWithAny(field, values);
    }
  }
  if (room < 0) throw new UnsupportedFilter(`more than ${MAX_FACET_VALUES} Performers, Studios and Tags at once`);
  // The history's Scenes go beside the query when they do not fit, and always for a sort by age: its
  // buckets put up to every age into the same bound (`age-sort.ts`).
  const roomForHistory = ageOrderOf(filter.sort, filter.direction) ? 0 : room;
  // The Scenes the filter itself names (the StashDB ID criterion) and leaves out (it, or a Group
  // criterion's `unlisted`). The history's Scenes meet both (#201): of the Scenes named, those that
  // pass the history, each asked of it here (one never touched passes "play count is 0"), so they
  // take no more of Ether's bound than the names already did; and no Scene left out is asked for.
  // A listed Group or Trending names its Scenes too, in its own order (#216): a history sort lists
  // those with a value first, then the Group's others, never the library's.
  const asNamed = facets.stashId ? [...new Set(facets.stashId)] : null;
  const whichWithin = within ? new Set(within) : null;
  const picked = trending ? trending.filter((id) => !asNamed || asNamed.includes(id)) : asNamed;
  const named = picked && whichWithin ? picked.filter((id) => whichWithin.has(id)) : (picked ?? within);
  const leftOut = new Set(excludeFacets.stashId ?? []);
  let order: string[] | undefined;
  let rest: KindBrowseQuery | undefined;
  // The history's Scenes when Ether's bound leaves no room to name them all (`ScenePlan`).
  let among: string[] | undefined;
  let without: string[] | undefined;
  if (personal.length > 0 || personalSort) {
    if (!readHistory) throw new UnsupportedFilter(`${personalLabels[0] ?? "your history"} without signing in`);
    const history = await readHistory();
    const pass = (id: string) => personal.every((test) => test(history[id]));
    if (!named && !personalSort && personal.length > 0 && personal.every((test) => test(undefined))) {
      // Scenes never touched pass too ("play count is 0"): every Scene but the touched ones that
      // fail, beside the ones the filter already leaves out.
      const fail = Object.keys(history).filter((id) => !pass(id) && !leftOut.has(id));
      if (fail.length > roomForHistory) without = fail;
      else if (fail.length > 0) excludeFacets.stashId = [...(excludeFacets.stashId ?? []), ...fail];
    } else {
      let ids = (named ?? Object.keys(history)).filter((id) => pass(id) && !leftOut.has(id));
      if (personalSort) {
        const value = (id: string) => history[id]?.[personalSort] ?? 0;
        ids = ids.filter((id) => value(id) > 0);
        const sign = filter.direction === "ASC" ? 1 : -1;
        ids.sort((a, b) => sign * (value(a) - value(b)) || (a < b ? -1 : 1));
      }
      // A sort alone (no history filter) lists every Scene: those with a value first, then the
      // rest newest first, as Stash does. The rest leaves out the first ones.
      const thenRest = personalSort !== undefined && personal.length === 0;
      // The Scenes named fit Ether's bound already. Those first and then left out of the rest are
      // named twice.
      if (!named) {
        // No room for one id, and no any-of list to check here instead (`forParts`).
        if (ids.length > 0 && room === 0 && !Object.values(facets).some((v) => v.length >= MIN_IDS)) throw new UnsupportedFilter(`${personalLabels[0] ?? "your history"} with ${MAX_FACET_VALUES} Performers, Studios and Tags`);
        if (ids.length > (thenRest ? Math.floor(room / 2) : roomForHistory)) among = ids;
      }
      if (thenRest) {
        query.sort = "released:desc";
        // Of Scenes named, the list is still those: the ones with a value first, then the others
        // (in the Group's order; else newest first, the query's own sort).
        if (named && ids.length > 0) order = [...ids, ...named.filter((id) => !ids.includes(id))];
        else if (among) {
          rest = { ...query, excludeFacets };
          order = without = ids;
        } else if (ids.length > 0) {
          rest = { ...query, excludeFacets: { ...excludeFacets, stashId: [...(excludeFacets.stashId ?? []), ...ids] } };
          order = ids;
          facets.stashId = ids;
        }
      } else {
        if (personalSort) order = ids;
        if (ids.length === 0) empty = true;
        else if (!among) facets.stashId = ids;
      }
    }
  }
  if (within) {
    if (named!.length === 0) empty = true;
    // The Scenes of the names looked up, unless Trending names its own below.
    else if (trending === null && !empty) {
      const ids = order ?? (byHistory && facets.stashId ? facets.stashId.filter((id) => whichWithin!.has(id)) : named!);
      if (ids.length > roomForHistory && !asNamed) {
        among = ids;
        delete facets.stashId;
      } else facets.stashId = ids;
    }
  }
  if (trending !== null) {
    // In the history's order when there is one (else most trending first); within a history filter or
    // the Scenes named, those Scenes. At most one browse's worth, whatever is asked with them: when
    // Ether's bound leaves too little room, they go beside the query.
    const left = roomLeft() + (facets.stashId?.length ?? 0);
    const within = facets.stashId ? new Set(facets.stashId) : null;
    const ids = (order ?? named!).filter((id) => !within || within.has(id)).slice(0, MAX_FACET_VALUES);
    if (ids.length === 0) empty = true;
    else if (ids.length > left) {
      among = ids;
      delete facets.stashId;
    } else facets.stashId = ids;
    order = ids;
  }
  if (Object.keys(facets).length > 0) query.facets = facets;
  if (Object.keys(allFacets).length > 0) query.allFacets = allFacets;
  if (Object.keys(excludeFacets).length > 0) query.excludeFacets = excludeFacets;
  if (gathered.anyGroups) query.anyGroups = gathered.anyGroups;
  if (gathered.across.length > 0) query.anyOf = gathered.across;
  if (gathered.ages.length > 0) query.ages = gathered.ages;
  if (Object.keys(gathered.blank).length > 0) query.empty = gathered.blank;
  if (gathered.notWords.length > 0) query.excludeQuery = gathered.notWords.join(" ");
  // The rest carries the query's other criteria (set above, after it was copied).
  if (rest) {
    const { facets: f, allFacets: a, excludeFacets: _e, ...base } = query;
    const ownFacets = { ...(f ?? {}) };
    delete ownFacets.stashId;
    rest = { ...base, ...(Object.keys(ownFacets).length ? { facets: ownFacets } : {}), ...(a ? { allFacets: a } : {}), ...(Object.keys(rest.excludeFacets ?? {}).length ? { excludeFacets: rest.excludeFacets } : {}) };
  }
  // Stash's Performer age sort: one browse by the field with one Featured gender, else newest
  // first within each age's bucket (`age-sort.ts`).
  const ageOrder = !order && !q ? ageOrderOf(filter.sort, filter.direction) : null;
  const ageSort = ageOrder ? ageFieldSortOf(ageOrder, featured) : null;
  // The number of Performers or Tags: one browse sorted by the field (`count-sort.ts`).
  const countSort = !order && !q ? countSortOf(filter.sort, filter.direction) : null;
  // **Not beside an age asked of the Performers' numbers** (a search's, or the app's Performer age
  // filter): such a list is newest first. The age sort reads the list in buckets of a field's
  // values, named in `facets`, and counts each bucket to skip past it; an age is exclusions, and on
  // live `facets` with exclusions took 17 s to over 30 s and an exact total with exclusions over
  // 30 s (`age-query.ts`, 2026-11-30). A field sort beside exclusions (a count's, or an age's with
  // one Featured gender) is untimed until the install (`count-sort.ts`), so it is kept to the same rule.
  const sortable = !asksAge(query);
  const byAge = sortable && !ageSort ? ageOrder : null;
  const fieldSort = countSort ?? ageSort;
  if (ageOrder || countSort) query.sort = "released:desc";
  if (fieldSort && sortable) query.sort = fieldSort;
  return { query, empty, ...(order ? { order } : {}), ...(rest ? { rest } : {}), ...(among ? { among } : {}), ...(among && within ? { ofNames: true } : {}), ...(without ? { without } : {}), ...(byAge ? { byAge } : {}) };
}

export { findScenes, findScenesInOrder, MAX_PER_PAGE } from "./paging.ts";
export { randomSeed } from "./random-scenes.ts";

/** One Scene by its id (StashDB's, or a Local Scene's: `scene-id.ts`), if the viewer may see it. */
export async function findScene(host: Host, id: string): Promise<Item | null> {
  const browse = host.kinds?.browse;
  if (!browse) throw new Error("kinds.browse is unavailable: Ether v0.3.16 or later is needed");
  const page = await browse.call(host.kinds, KIND, { facets: { stashId: [id] }, limit: 1, total: "none" });
  return page.items.find((i) => i.id === id) ?? null;
}
