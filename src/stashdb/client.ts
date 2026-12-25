// A narrow StashDB (stash-box) GraphQL client: the calls the import and sync need, and the
// Performer, Studio and Tag lists the Stash adapter shows.
//
// Verified against live StashDB on 2026-11-19 (stash-box v0.10.3, build 5eb3551), with the
// responses kept in test/fixtures/stashdb-2026-11-19/:
//
// - **Auth** is an `ApiKey` header. A wrong key answers HTTP 401 with an empty body; no key
//   answers HTTP 200 with a GraphQL `not authorized` error. Both mean "key rejected".
// - **`queryScenes` never returns deleted Scenes** (`scenes.deleted = false` in
//   `internal/service/scene/query.go`), so deletions come from DESTROY edits instead.
// - **Page size:** live v0.10.3 serves any `per_page` (10,000 Scenes, 22 MiB, in 4 s), but
//   stash-box `main` silently caps it at 100 (`MaxPerPage`, `internal/service/query/helpers.go`).
//   The caller picks the size and `sync.ts` notices a cap. The real ceiling is Ether's: a
//   hosted plugin's `http.fetch` body is capped at 10 MiB (`wasm.MaxFetchBodyBytes`, fixed,
//   v0.3.15), and a Scene is ~2.2–2.6 KB, so a page tops out near 4,000 Scenes.
// - There is no `findScenes(ids)` on v0.10.3, only `findScene(id)`.

import { isStashDbId } from "../catalogue/scene-id.ts";
import type { HttpService } from "../host.ts";
import type { Phrase, PhraseAnswer } from "../stash/understand.ts";

export const STASHDB_URL = "https://stashdb.org/graphql";

export interface StashImage {
  url: string;
  width: number;
  height: number;
}

export interface StashPerformerRef {
  id: string;
  name: string;
  disambiguation: string | null;
  gender: string | null;
  deleted: boolean;
  merged_into_id: string | null;
  /** Absent in responses recorded before 2026-11-20, which did not ask for it. */
  aliases?: string[];
  /**
   * Every image of the Performer; the first is their portrait. StashDB has no way to ask for one
   * (8.9 per Performer on average, measured 2026-11-20). Absent in older recorded responses.
   */
  images?: { url: string }[];
  /**
   * What a Scene's items index about its Performers (`ITEM_SHAPE` 4): age at the Scene's date,
   * looks and career start. Absent in responses recorded before 2026-11-21.
   */
  birth_date?: string | null;
  ethnicity?: string | null;
  country?: string | null;
  hair_color?: string | null;
  eye_color?: string | null;
  height?: number | null;
  cup_size?: string | null;
  breast_type?: string | null;
  career_start_year?: number | null;
  /**
   * ThePornDB's Performers only: what their record says that can show them to be a StashDB
   * Performer (`theporndb/performer-pairs.ts`). Never written to an item.
   */
  identity?: {
    birthday: string | null;
    links: string[];
    /** The StashDB Performer one of `links` names (`stashdb.org/performers/<uuid>`), by id. */
    stashdb: string | null;
  };
}

export interface StashStudioRef {
  id: string;
  name: string;
  /** Absent in responses recorded before 2026-11-20, which did not ask for it. */
  aliases?: string[];
  /**
   * `sisters`: the parent Studio's other Studios, asked for only when this Studio is named after
   * its parent (`Vixen Media Group - Intimates`): such a Studio's Scenes are released under its
   * sister Studios' names (`Vixen.21.02.18.Freya.Mayer.Intimates.Series`, `withSisters`).
   */
  parent: { id: string; name: string; aliases?: string[]; sisters?: string[] } | null;
  /**
   * ThePornDB only: the site's network when it is not its parent (`theporndb/source.ts`), which
   * tells a creator's own page on a clip platform apart (`isCreatorSite`). StashDB has none.
   */
  network?: { id: string; name: string } | null;
  /**
   * ThePornDB only: the Studio's row names a parent or network by number (`parent_id`, `network_id`) that
   * its row does not include, so it is not parentless though `parent` and `network` are absent
   * (`theporndb/single-creator.ts`).
   */
  underAnother?: boolean;
  /**
   * ThePornDB only: the Studio's site address, which pairs it with a StashDB Studio when both keys
   * are set (`sameStudioAcrossSources`, `theporndb/gap-fill.ts`).
   */
  url?: string | null;
}

/** A Studio named after its parent with a dash: `Vixen Media Group - Behind The Scenes`. */
export const namedAfterParent = (studio: { name: string; parent: { name: string } | null } | null | undefined): boolean =>
  !!studio?.parent && studio.name.toLowerCase().startsWith(`${studio.parent.name.toLowerCase()} - `);

export interface StashScene {
  id: string;
  title: string | null;
  details: string | null;
  release_date: string | null;
  production_date: string | null;
  duration: number | null;
  /**
   * The files people matched to this Scene, each with its length in seconds (`Fingerprint`,
   * stash-box). Used for the Scene's length when StashDB has none (`sceneDuration`). Absent in
   * responses recorded before 2026-11-22, which did not ask for it.
   */
  fingerprints?: { duration: number; submissions: number; reports: number; hash?: string; algorithm?: string }[];
  code: string | null;
  director: string | null;
  deleted: boolean;
  created: string;
  updated: string;
  urls: { url: string; site: { name: string } }[];
  studio: StashStudioRef | null;
  performers: { as: string | null; performer: StashPerformerRef }[];
  tags: { id: string; name: string; aliases?: string[]; category?: { name: string } | null }[];
  images: StashImage[];
  /**
   * ThePornDB only: a JAV title (`/jav`) or a movie (`/movies`) rather than one of its Scenes
   * (`theporndb/jav-movies.ts`); absent for a Scene. StashDB has none.
   */
  sceneType?: SceneType;
  /** ThePornDB only: a JAV title's second copy among its movies, never kept (`keptKind`). */
  listedAmongMovies?: true;
}

/** What a ThePornDB Scene is besides a Scene, as the `sceneType` field spells it (the manifest declares the values). */
export type SceneType = "JAV" | "Movie";

/** A Performer as the Stash adapter shows one (`PerformerData` in StashFlow). */
export interface StashPerformer {
  /** The Studios they worked for, with their Scene counts there (one Performer's read only). */
  studios?: { studio: { id: string; name: string }; scene_count: number }[];
  /** When StashDB made and last changed it (RFC 3339; `Time!` there). Absent in recorded fixtures. */
  created?: string;
  updated?: string;
  id: string;
  name: string;
  disambiguation: string | null;
  aliases: string[];
  gender: string | null;
  urls: { url: string }[];
  birth_date: string | null;
  death_date: string | null;
  ethnicity: string | null;
  country: string | null;
  eye_color: string | null;
  hair_color: string | null;
  height: number | null;
  cup_size: string | null;
  band_size: number | null;
  waist_size: number | null;
  hip_size: number | null;
  breast_type: string | null;
  /** Absent in answers recorded before 2026-11-20. */
  career_start_year?: number | null;
  career_end_year?: number | null;
  tattoos: { location: string; description: string | null }[] | null;
  piercings: { location: string; description: string | null }[] | null;
  /** `width` is -1 for an SVG. */
  images: { url: string; width: number }[];
  scene_count: number;
}

/** A Studio as the Stash adapter shows one. */
export interface StashStudio {
  /** When StashDB made and last changed it (RFC 3339; `Time!` there). Absent in recorded fixtures. */
  created?: string;
  updated?: string;
  id: string;
  name: string;
  /** Its other names. Absent in recorded fixtures. */
  aliases?: string[];
  urls: { url: string }[];
  images: { url: string; width: number }[];
  parent: { id: string; name: string; images: { url: string; width: number }[] } | null;
  /** How many Performers StashDB credits to it. */
  performers: { count: number };
  /** Only when asked for one Studio. */
  sub_studios?: { studios: { id: string; name: string; images: { url: string; width: number }[] }[] };
}

export interface StashTag {
  /** When StashDB made and last changed it (RFC 3339; `Time!` there). Absent in recorded fixtures. */
  created?: string;
  updated?: string;
  id: string;
  name: string;
  /** Its other names. Absent in recorded fixtures. */
  aliases?: string[];
  description: string | null;
}

/**
 * A page of Performers, Studios or Tags. `input` is StashDB's own `PerformerQueryInput`,
 * `StudioQueryInput` or `TagQueryInput` (page, per_page, sort and direction are required).
 */
export interface DirectoryQuery {
  page: number;
  per_page: number;
  sort: string;
  direction: "ASC" | "DESC";
  [criterion: string]: unknown;
}

/** One Studio's one release day (`YYYY-MM-DD`). */
export interface StudioDay {
  studioId: string;
  date: string;
}

/** A Scene as StashDB's search answers it for `searchedScenes`: its names, its date and its length. */
export interface SearchedScene {
  id: string;
  duration?: number | null;
  title: string | null;
  code: string | null;
  release_date: string | null;
  deleted: boolean;
  studio: { id: string; name: string; parent: { id: string; name: string } | null } | null;
  performers: { as: string | null; performer: { id: string; name: string; aliases?: string[] } }[];
  tags: { id: string; name: string; aliases?: string[] }[];
}

export interface ScenePage {
  count: number;
  scenes: StashScene[];
}

/** One applied edit, as the sync reads it. */
export interface StashEdit {
  id: string;
  operation: "CREATE" | "MODIFY" | "DESTROY" | "MERGE";
  closed: string | null;
  target: { id: string } | null;
  merge_sources: { id: string }[];
  /**
   * What a MODIFY changed, for the fields a Scene shows. Each is null when unchanged
   * (`TagEdit`, `StudioEdit`, `PerformerEdit`); absent for Scene edits.
   */
  details?: { name?: string | null; disambiguation?: string | null; parent?: { id: string } | null } | null;
}

export interface EditPage {
  count: number;
  edits: StashEdit[];
}

/**
 * Which edits the sync follows. Scene merges are absent: StashDB has never applied one.
 * Renames are walked as all MODIFY edits of that type and filtered by `details`, since StashDB
 * cannot filter on what an edit changed.
 */
export type EditStream =
  | "scene-destroys"
  | "performer-merges"
  | "tag-merges"
  | "studio-merges"
  | "performer-renames"
  | "tag-renames"
  | "studio-renames";

/**
 * Narrow a Scene query to some Tags or Performers (any of `ids`), or to one Studio.
 * `parentStudio` matches the Studio and its child Studios (`internal/service/scene/query.go`),
 * whose Scenes show it as their parent; it takes a single id.
 */
export type SceneFilter =
  | { by: "tags" | "performers"; ids: string[] }
  | { by: "parentStudio"; id: string };

/**
 * The owner's import scope as StashDB filters it (2026-11-24, `catalogue/filters.ts`): Scenes
 * released on or after `from` (`YYYY-MM-DD`), without any of `noTags`, not of `noStudios` (ids).
 */
export interface SceneScope {
  from?: string;
  noTags?: string[];
  noStudios?: string[];
}

/** Why a call failed, in the terms the owner page and Test button report. */
export type StashDBFailure = "key_rejected" | "unreachable" | "bad_response" | "too_large";

export class StashDBError extends Error {
  readonly failure: StashDBFailure;
  readonly status: number | undefined;
  constructor(failure: StashDBFailure, message: string, status?: number) {
    super(message);
    this.name = "StashDBError";
    this.failure = failure;
    this.status = status;
  }
}

const SCENE_HEAD = `id title details release_date production_date duration code director deleted created updated`;
const SCENE_REST = `urls { url site { name } }
  studio { id name aliases parent { id name aliases } }
  performers { as performer { id name disambiguation gender deleted merged_into_id aliases images { url }
    birth_date ethnicity country hair_color eye_color height cup_size breast_type career_start_year } }
  tags { id name }
  images { url width height }`;
const SCENE_FIELDS = `${SCENE_HEAD}
  fingerprints { duration submissions reports }
  ${SCENE_REST}`;
/** A Scene with each fingerprint's hash and algorithm too: the fingerprint lookup decides by them. */
const FINGERPRINT_SCENE_FIELDS = `${SCENE_HEAD}
  fingerprints { hash algorithm duration submissions reports }
  ${SCENE_REST}`;

/** A file's fingerprint as StashDB's lookup takes it (`FingerprintQueryInput`). StashDB takes no MD5 now. */
export interface FingerprintQuery {
  hash: string;
  algorithm: "OSHASH" | "PHASH" | "MD5";
}

/** Files StashDB's fingerprint lookup takes in one call; 41 fails `too many scenes` (checked live, ticket 02). */
export const FINGERPRINT_FILES_PER_CALL = 40;

const FINGERPRINT_SCENES = `query FingerprintScenes($fingerprints: [[FingerprintQueryInput!]!]!) {
  findScenesBySceneFingerprints(fingerprints: $fingerprints) { ${FINGERPRINT_SCENE_FIELDS} }
}`;

const QUERY_SCENES = `query QueryScenes($input: SceneQueryInput!) {
  queryScenes(input: $input) { count scenes { ${SCENE_FIELDS} } }
}`;
/** Scenes a page of `studioScenesOn` reads of one Studio's day: few have more. */
const DAY_SCENES = 25;

/**
 * StashDB's scene search (stash-box `searchScenes`, read 2026-11-28 from its
 * `internal/queries/sql/scene.sql`): each word of the term is matched against the title, code,
 * date, Performer names, Studio and network names and their aliases; any word may match, Scenes
 * matching more of the words first. Whether deleted Scenes are left out is not known: callers check.
 */
const SEARCH_SCENES = `query SearchScenes($term: String!, $perPage: Int!) {
  searchScenes(term: $term, page: 1, per_page: $perPage) { scenes { ${SCENE_FIELDS} } }
}`;

/** The same search a page at a time, with StashDB's count of what it finds and only what tells whether a Scene answers the words and a filter, and its date: about a tenth of whole Scenes. */
const SEARCHED_SCENES = `query SearchedScenes($term: String!, $page: Int!, $perPage: Int!) {
  searchScenes(term: $term, page: $page, per_page: $perPage) { count scenes { id title code release_date duration deleted studio { id name parent { id name } } performers { as performer { id name aliases } } tags { id name } } }
}`;
/** Scenes one `scenesById` request reads: a Viewer's page. */
export const SCENES_BY_ID = 40;

const TRENDING_SCENES = `query TrendingScenes($input: SceneQueryInput!) { queryScenes(input: $input) { scenes { id } } }`;

const FIND_SCENE = `query FindScene($id: ID!) { findScene(id: $id) { ${SCENE_FIELDS} } }`;

const QUERY_EDITS = `query QueryEdits($input: EditQueryInput!) {
  queryEdits(input: $input) { count edits {
    id operation closed
    target { ... on Scene { id } ... on Performer { id } ... on Tag { id } ... on Studio { id } }
    merge_sources { ... on Scene { id } ... on Performer { id } ... on Tag { id } ... on Studio { id } }
    details { ... on PerformerEdit { name disambiguation } ... on TagEdit { name } ... on StudioEdit { name parent { id } } }
  } }
}`;

const PERFORMER_FIELDS = `id name disambiguation aliases gender urls { url } birth_date death_date ethnicity country
  eye_color hair_color height cup_size band_size waist_size hip_size breast_type career_start_year career_end_year
  tattoos { location description } piercings { location description } images { url width } scene_count
  created updated`;

const STUDIO_FIELDS = `id name aliases urls { url } images { url width } parent { id name images { url width } }
  performers(input: { page: 1, per_page: 1, sort: NAME, direction: ASC }) { count } created updated`;

/** A Studio as `studiosByWord` answers it: what it is known by. */
export interface WordStudio {
  id: string;
  name: string;
  aliases?: string[] | null;
  urls?: { url: string }[] | null;
  deleted?: boolean | null;
}
const WORD_STUDIO_FIELDS = "id name aliases urls { url } deleted";

/** A Performer as `performersByName` answers it: what shows whether a ThePornDB Performer is them. */
export interface NamedPerformer {
  id: string;
  name: string;
  disambiguation: string | null;
  aliases?: string[] | null;
  gender: string | null;
  birth_date: string | null;
  urls?: { url: string }[] | null;
  images?: { url: string }[] | null;
  deleted?: boolean | null;
  /** The Performer StashDB merged this one into, if it did. */
  merged_into_id?: string | null;
}
const NAMED_PERFORMER_FIELDS = "id name disambiguation aliases gender birth_date urls { url } images { url } deleted merged_into_id";
/**
 * Performers StashDB's search answers for a name (`searchPerformer`, its full-text index of names
 * and aliases, best first). Not `queryPerformers`: there `name` is a substring match (stash-box
 * `internal/service/performer/query.go`: `ILIKE '%'||value||'%'`, quotes not stripped, so a quoted
 * name matches nothing) and `alias` is not read at all (re-reviewed against stash-box main
 * 4de5e1c and v0.10.3, 2026-12-19).
 */
const NAMED_PERFORMERS = 25;
/** Performers asked by id in one request (`performersById`). */
export const PERFORMERS_BY_ID = 50;

const TAG_FIELDS = "id name aliases description created updated";

const ME = `query Me { version { version } me { name roles } }`;

const EDIT_FILTERS: Record<EditStream, { target_type: string; operation: string }> = {
  "scene-destroys": { target_type: "SCENE", operation: "DESTROY" },
  "performer-merges": { target_type: "PERFORMER", operation: "MERGE" },
  "tag-merges": { target_type: "TAG", operation: "MERGE" },
  "studio-merges": { target_type: "STUDIO", operation: "MERGE" },
  "performer-renames": { target_type: "PERFORMER", operation: "MODIFY" },
  "tag-renames": { target_type: "TAG", operation: "MODIFY" },
  "studio-renames": { target_type: "STUDIO", operation: "MODIFY" },
};

function filterInput(filter: SceneFilter | undefined): Record<string, unknown> {
  if (!filter) return {};
  if (filter.by === "parentStudio") return { parentStudio: filter.id };
  return { [filter.by]: { value: filter.ids, modifier: "INCLUDES" } };
}

/** The scope as `SceneQueryInput` fields; a re-fetch's own `tags` filter keeps its key (the add-on checks Tags then). */
export function scopeInput(scope: SceneScope | undefined, filter: SceneFilter | undefined): Record<string, unknown> {
  if (!scope) return {};
  const out: Record<string, unknown> = {};
  if (scope.from) out.date = { value: scope.from, modifier: "GREATER_THAN" };
  if (scope.noTags?.length && filter?.by !== "tags") out.tags = { value: scope.noTags, modifier: "EXCLUDES" };
  if (scope.noStudios?.length) out.studios = { value: scope.noStudios, modifier: "EXCLUDES" };
  return out;
}

export interface StashDBOptions {
  fetch: HttpService["fetch"];
  apiKey: string;
  url?: string;
}

/** Scenes asked of StashDB for one date and its Performers (`scenesOn`), at most: a performer rarely has more in a day. */
export const SCENES_ON_A_DATE = 25;

export interface StashDB {
  /** The Test button: does the key work, and with which roles. */
  check(): Promise<{ version: string; roles: string[] }>;
  /**
   * One page of non-deleted Scenes, most recently updated first, optionally only one Tag's,
   * Performer's or Studio's. Pages start at 1. StashDB may return fewer than `perPage` without
   * saying so (a server-side cap).
   */
  scenesByUpdated(page: number, perPage: number, filter?: SceneFilter, scope?: SceneScope): Promise<ScenePage>;
  /**
   * One page of non-deleted Scenes, newest released first (`sort: DATE`, ties by id; StashDB puts
   * the few undated first), within the owner's import scope: a first build's order, so the Scenes
   * most likely wanted arrive first (`sync.ts`). Pages start at 1. With `filter`, only a Studio's
   * (its child Studios' too) or Performers' Scenes: their list as a Viewer scrolls it (`stashdb/lookups.ts`).
   */
  scenesByDate(page: number, perPage: number, scope?: SceneScope, filter?: SceneFilter): Promise<ScenePage>;
  /**
   * One page of non-deleted Scenes, oldest created first: an order an edit does not change, so a
   * walk whose pages are asked minutes apart reads every Scene once (a Scene created meanwhile comes
   * last). Pages start at 1.
   */
  scenesByCreated(page: number, perPage: number, filter?: SceneFilter): Promise<ScenePage>;
  /**
   * The ids of StashDB's most trending Scenes now, most trending first (`sort: TRENDING`, StashDB's
   * own ranking; it counted 183,439 Scenes on 2026-11-21, and 500 ids answer in ~2 s, 23 KB).
   */
  trending?(limit: number): Promise<string[]>;
  /**
   * StashDB's most trending Scenes now, whole, most trending first: on a Scope that is not whole the
   * daily fetch keeps those the Catalogue lacks (`catalogue/trending.ts`). One request; 500 Scenes
   * are about a third of a full walk page (1,500 measured under 6.3 MiB), well under Ether's 10 MiB.
   */
  trendingScenes?(limit: number): Promise<StashScene[]>;
  /**
   * The Scenes released on `date` (`YYYY-MM-DD`) with any of these Performers (by id), at most
   * `perPage`. For the recent-release feed (`playback/feed.ts`).
   */
  scenesOn?(date: string, performerIds: string[], perPage: number): Promise<StashScene[]>;
  /**
   * The Scenes of these Studios (by id) dated from two days before `date` (`YYYY-MM-DD`) on, oldest
   * first, at most `perPage`: a dated Local file name's Studio and date (`local/identify.ts`, #180).
   */
  studioScenesNear?(date: string, studioIds: string[], perPage: number): Promise<StashScene[]>;
  /**
   * Every Scene each of these Studios released on that day (`YYYY-MM-DD`), a list for each in order:
   * which ThePornDB Scenes StashDB holds (`theporndb/gap-fill.ts`). One request for all of them,
   * and one more for each `DAY_SCENES` the fullest day holds.
   */
  studioScenesOn?(days: StudioDay[]): Promise<StashScene[][]>;
  /**
   * Studios a name or release name may mean by `text`: by name, alias or parent's name, and, for one
   * word, by web address (`matching/studio-word.ts` decides which it names). One request.
   */
  studiosByWord?(text: string): Promise<WordStudio[]>;
  /**
   * For each of these, in order, the Studios that may be the one another source names `name` at `url`,
   * all in one request (`studiosLike` explains the asks): whether one is, is the caller's to decide
   * (`theporndb/studio-pairs.ts`). With `fits`, a name ask's further pages are read while none found
   * fits (`LIKE_PAGES` at most), those of every Studio together.
   */
  studiosLike?(wanted: StudioLike[]): Promise<WordStudio[][]>;
  /**
   * The Performers StashDB's search finds for each name (`searchPerformer`, names and aliases), at most
   * `NAMED_PERFORMERS` a name: whether one is known by it is the caller's to read. One request.
   */
  performersByName?(names: string[]): Promise<NamedPerformer[][]>;
  /**
   * Performers by id, in order, as `performersByName` answers them (a deleted or merged one says
   * so); an unknown id is null. One request for at most `PERFORMERS_BY_ID`. Gives up after `timeoutMs`.
   */
  performersById?(ids: string[], timeoutMs?: number): Promise<(NamedPerformer | null)[]>;
  /**
   * StashDB's scene search for `term` (`searchScenes`), best first, at most `perPage`: any word may
   * match the title, Performers, Studio, date or code. For Local files named without a date
   * (`local/identify.ts`). May include deleted Scenes.
   */
  searchScenes(term: string, perPage: number): Promise<StashScene[]>;
  /** The same search's page `page` (from 1), with StashDB's count of the Scenes it finds, each with its names and date alone. May include deleted Scenes. */
  searchedScenes?(term: string, page: number, perPage: number): Promise<{ count: number; scenes: SearchedScene[] }>;
  /** Scenes by id, in one request (at most `SCENES_BY_ID`), in order; an unknown id is null. May include deleted Scenes. */
  scenesById?(ids: string[]): Promise<(StashScene | null)[]>;
  /**
   * The Scenes holding any of each file's fingerprints (`findScenesBySceneFingerprints`): one list of
   * Scenes per file, in order, each Scene's fingerprints with their hash, algorithm and duration.
   * Asked 40 files a call (StashDB's limit). Send only 16-digit hashes: a longer one reads as 0.
   */
  scenesByFingerprints(files: FingerprintQuery[][]): Promise<StashScene[][]>;
  /** One page of applied edits of one kind, most recently closed first. */
  edits(stream: EditStream, page: number, perPage: number): Promise<EditPage>;
  /** One Scene by id, including a deleted one (`deleted: true`); null when unknown. */
  scene(id: string): Promise<StashScene | null>;
  /** Studios' images by id, in one request; an unknown id is null. For logos on Scenes. */
  studioImages(ids: string[]): Promise<({ id: string; images: { url: string; width: number }[] } | null)[]>;
  /** Names of Performers, Studios or Tags by id, in order; an unknown id is left out. */
  names(kind: "performer" | "studio" | "tag", ids: string[]): Promise<string[]>;
  /** A page of Performers, Studios or Tags, straight from StashDB (the adapter's lists). */
  performers(input: DirectoryQuery, timeoutMs?: number): Promise<{ count: number; performers: StashPerformer[] }>;
  studios(input: DirectoryQuery, timeoutMs?: number): Promise<{ count: number; studios: StashStudio[] }>;
  tags(input: DirectoryQuery, timeoutMs?: number): Promise<{ count: number; tags: StashTag[] }>;
  /**
   * Studios or Tags by exact name, in one request, in order; an unknown name is null. For lists
   * sorted by the add-on's own Scene counts, which are kept by name.
   */
  studiosNamed(names: string[]): Promise<(StashStudio | null)[]>;
  tagsNamed(names: string[]): Promise<(StashTag | null)[]>;
  /**
   * One by id; null when unknown. A Studio comes with its child Studios. Here and in `names`, what is
   * no id of StashDB's (a bare name, another source's id) is unknown without asking: StashDB answers
   * one with an error, which would fail everything asked beside it.
   */
  performer(id: string): Promise<StashPerformer | null>;
  studio(id: string): Promise<StashStudio | null>;
  tag(id: string): Promise<StashTag | null>;
  /**
   * What each phrase of a Scene search may name, in one request (`src/stash/understand.ts`): the
   * Tag it is the name or an alias of (`findTagOrAlias`, case-insensitive), the most popular
   * Performers whose name or alias holds it, and Studios whose name holds it. Exact matching is
   * the caller's. Gives up after `timeoutMs`.
   */
  /** `byUrl`: a one-word phrase is also asked as a Studio's web address (a Local Scene's auto fill, #180). */
  phrases?(phrases: Phrase[], timeoutMs?: number, byUrl?: boolean): Promise<Map<string, PhraseAnswer>>;
}

/** Performers and Studios a phrase search reads, at most; the exact name is near the top. */
const PHRASE_PERFORMERS = 10;
const PHRASE_STUDIOS = 25;
/** A phrase that may be a web address's site name: one word of at least five letters (`studio-word.ts`). */
const oneWord = (text: string) => /^[\p{L}\p{N}]{5,}$/u.test(text.trim());
/**
 * The root addresses a one-word site name is likely stored as. StashDB's `queryStudios(url:)`
 * matches a stored address exactly, though its schema says "like" (checked 2026-12-15: `ftvgirls`
 * and `%ftvgirls%` find nothing, `https://ftvgirls.com/` finds FTV Girls; #182).
 */
export const siteUrls = (word: string): string[] => {
  const w = word.trim().toLowerCase();
  return ["https://", "https://www.", "http://", "http://www."].map((p) => `${p}${w}.com/`);
};
/** `queryStudios` by each of a word's site addresses, as aliases `<prefix>0`…: one request still. */
const byUrlFields = (prefix: string, vars: string[]) =>
  vars.map((v, k) => ` ${prefix}${k}: queryStudios(input: { url: ${v}, page: 1, per_page: 5, sort: NAME, direction: ASC }) { studios { ${WORD_STUDIO_FIELDS} } }`).join("");

/** A Studio as another source names it (`studiosLike`); `fits`: whether one found is it. */
export interface StudioLike {
  name: string;
  url?: string | null;
  fits?: (s: WordStudio) => boolean;
}

/** Studios each `studiosLike` ask reads, at most; a name's own Studio is among few. */
const LIKE_STUDIOS = 50;
/** Pages a `studiosLike` name ask reads at most, while none of what it found is the Studio. */
const LIKE_PAGES = 3;
/** A `studiosLike` pattern spells every letter apart only for names this long: shorter ones match too much. */
const LETTERS_APART_FROM = 5;

/**
 * StashDB's Studio search takes its text as an SQL `LIKE` pattern inside `%…%`, unescaped
 * (stash-box `internal/service/studio/query.go`, read 2026-12-19: `"%" + *input.Name + "%"`), so
 * `%` stands for any run of characters and `_` for one. A name as such a pattern: its words (runs
 * of letters and digits, lower-cased) joined by `%`, so `Team Skeet` finds `TeamSkeet` and
 * `Team-Skeet`; a letter outside ASCII is `_`, so an accent one source writes and the other leaves
 * out does not count. `apart`: every letter and digit joined by `%` (`OnlyBBC` finds `Only BBC`).
 * Null when nothing is left.
 */
export function studioNamePattern(name: string, apart = false): string | null {
  const chars = [...name.normalize("NFC").toLowerCase()].map((c) => (/[a-z0-9]/.test(c) ? c : /[\p{L}\p{N}]/u.test(c) ? "_" : " "));
  const words = chars.join("").split(" ").filter((w) => w !== "");
  if (words.length === 0) return null;
  return apart ? words.join("").split("").join("%") : words.join("%");
}

/** The root addresses a Studio at `url` may be stored as on StashDB, which matches an address exactly (`siteUrls`). */
export function studioUrls(url: string | null | undefined): string[] {
  const host = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:www\.)?([^/?#:\s]+)/i.exec(url?.trim() ?? "")?.[1]?.toLowerCase();
  if (!host || !host.includes(".")) return [];
  return ["https://", "https://www.", "http://", "http://www."].map((p) => `${p}${host}/`);
}

const FIND_BY_KIND = { performer: "findPerformer", studio: "findStudio", tag: "findTag" } as const;

export function createStashDB(options: StashDBOptions): StashDB {
  const url = options.url ?? STASHDB_URL;

  /** `findStudio(name:)` / `findTag(name:)` for each name, by aliases in one request: n0: findTag(name: $n0) { … } … */
  async function named<T>(find: "findStudio" | "findTag", fields: string, names: string[]): Promise<(T | null)[]> {
    if (names.length === 0) return [];
    const vars = names.map((_, i) => `$n${i}: String!`).join(", ");
    const body = names.map((_, i) => `n${i}: ${find}(name: $n${i}) { ${fields} }`).join(" ");
    const variables = Object.fromEntries(names.map((name, i) => [`n${i}`, name]));
    const data = await call<Record<string, T | null>>(`query Named(${vars}) { ${body} }`, variables);
    return names.map((_, i) => data[`n${i}`] ?? null);
  }

  async function call<T>(query: string, variables: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    let response;
    try {
      response = await options.fetch({
        method: "POST",
        url,
        headers: { "Content-Type": "application/json", Accept: "application/json", ApiKey: options.apiKey },
        body: JSON.stringify({ query, variables }),
        ...(timeoutMs ? { timeoutMs } : {}),
      });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      // Ether refuses a body over 10 MiB: "plugins: response larger than 10485760 bytes".
      if (/response larger than/i.test(message)) {
        throw new StashDBError("too_large", `StashDB page too large for Ether: ${message}`);
      }
      throw new StashDBError("unreachable", `StashDB unreachable: ${message}`);
    }
    const { status } = response;
    if (status === 401 || status === 403) {
      throw new StashDBError("key_rejected", "StashDB rejected the API key", status);
    }
    if (status === 429 || status >= 500) {
      throw new StashDBError("unreachable", `StashDB answered HTTP ${status}`, status);
    }
    let parsed: { data?: T | null; errors?: { message?: string }[] };
    try {
      parsed = JSON.parse(response.body);
    } catch {
      throw new StashDBError("bad_response", `StashDB answered HTTP ${status} with a body that is not JSON`, status);
    }
    const errors = parsed.errors ?? [];
    if (errors.length > 0) {
      const message = errors.map((e) => e.message ?? "unknown error").join("; ");
      const failure = /not authori[sz]ed|unauthori[sz]ed/i.test(message) ? "key_rejected" : "bad_response";
      throw new StashDBError(failure, `StashDB: ${message}`, status);
    }
    if (status !== 200 || parsed.data == null) {
      throw new StashDBError("bad_response", `StashDB answered HTTP ${status} without data`, status);
    }
    return parsed.data;
  }

  // A parent Studio's Studios, asked once per parent in this client's life: few Studios are named
  // after their parent (three on StashDB, 2026-11-28), so most pages ask nothing.
  const SISTERS_PAGE = 100;
  const SISTERS_PAGES = 10;
  const sistersAsked = new Map<string, Promise<string[]>>();
  const sistersOf = (parentId: string): Promise<string[]> => {
    let asked = sistersAsked.get(parentId);
    if (!asked) {
      const q = `query SisterStudios($id: ID!, $page: Int!) { findStudio(id: $id) { sub_studios(input: { page: $page, per_page: ${SISTERS_PAGE}, sort: NAME, direction: ASC }) { studios { name deleted } } } }`;
      asked = (async () => {
        const names: string[] = [];
        for (let page = 1; page <= SISTERS_PAGES; page++) {
          const d = await call<{ findStudio: { sub_studios: { studios: { name: string; deleted?: boolean }[] } } | null }>(q, { id: parentId, page });
          const studios = d.findStudio?.sub_studios.studios ?? [];
          for (const c of studios) if (!c.deleted) names.push(c.name);
          if (studios.length < SISTERS_PAGE) break;
        }
        return names;
      })();
      sistersAsked.set(parentId, asked);
      // A failed ask is asked again next time, not remembered.
      asked.catch(() => sistersAsked.delete(parentId));
    }
    return asked;
  };
  /**
   * Fill `studio.parent.sisters` on the Scenes whose Studio is named after its parent. Every
   * method that answers whole Scenes passes them through here. A failed ask leaves the Scene as
   * StashDB gave it: the names only widen what Matches, and the Scenes themselves are worth more
   * than them.
   */
  async function withSisters<S extends StashScene | null>(scenes: S[]): Promise<S[]> {
    for (const scene of scenes) {
      const studio = scene?.studio;
      if (!studio?.parent || !namedAfterParent(studio)) continue;
      const parent = studio.parent;
      try {
        // The Studios named after the parent too (`… - Compilations`) release under no name of their own.
        parent.sisters = (await sistersOf(parent.id)).filter((name) => !namedAfterParent({ name, parent }));
      } catch {
        // Left without them.
      }
    }
    return scenes;
  }

  return {
    async check() {
      const data = await call<{ version: { version: string }; me: { roles: string[] } | null }>(ME, {});
      if (!data.me) throw new StashDBError("key_rejected", "StashDB did not recognise the API key");
      return { version: data.version.version, roles: data.me.roles };
    },
    async scenesByUpdated(page, perPage, filter, scope) {
      const data = await call<{ queryScenes: ScenePage }>(QUERY_SCENES, {
        input: { ...scopeInput(scope, filter), ...filterInput(filter), page, per_page: perPage, sort: "UPDATED_AT", direction: "DESC" },
      });
      await withSisters(data.queryScenes.scenes);
      return data.queryScenes;
    },
    async scenesByDate(page, perPage, scope, filter) {
      const data = await call<{ queryScenes: ScenePage }>(QUERY_SCENES, {
        input: { ...scopeInput(scope, filter), ...filterInput(filter), page, per_page: perPage, sort: "DATE", direction: "DESC" },
      });
      await withSisters(data.queryScenes.scenes);
      return data.queryScenes;
    },
    async scenesByCreated(page, perPage, filter) {
      const data = await call<{ queryScenes: ScenePage }>(QUERY_SCENES, {
        input: { ...filterInput(filter), page, per_page: perPage, sort: "CREATED_AT", direction: "ASC" },
      });
      await withSisters(data.queryScenes.scenes);
      return data.queryScenes;
    },
    async trending(limit) {
      const data = await call<{ queryScenes: { scenes: { id: string }[] } }>(TRENDING_SCENES, {
        input: { page: 1, per_page: limit, sort: "TRENDING", direction: "DESC" },
      });
      return data.queryScenes.scenes.map((s) => s.id);
    },
    async trendingScenes(limit) {
      const data = await call<{ queryScenes: ScenePage }>(QUERY_SCENES, {
        input: { page: 1, per_page: limit, sort: "TRENDING", direction: "DESC" },
      });
      return withSisters(data.queryScenes.scenes);
    },
    async scenesOn(date, performerIds, perPage) {
      const data = await call<{ queryScenes: ScenePage }>(QUERY_SCENES, {
        input: { date: { value: date, modifier: "EQUALS" }, performers: { value: performerIds, modifier: "INCLUDES" }, page: 1, per_page: perPage, sort: "DATE", direction: "DESC" },
      });
      return withSisters(data.queryScenes.scenes);
    },
    async studioScenesNear(date, studioIds, perPage) {
      const from = new Date(Date.parse(`${date}T00:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10);
      const data = await call<{ queryScenes: ScenePage }>(QUERY_SCENES, {
        input: { date: { value: from, modifier: "GREATER_THAN" }, studios: { value: studioIds, modifier: "INCLUDES" }, page: 1, per_page: perPage, sort: "DATE", direction: "ASC" },
      });
      return withSisters(data.queryScenes.scenes);
    },
    async studioScenesOn(days) {
      const out: StashScene[][] = days.map(() => []);
      let open = days.map((_, i) => i);
      for (let page = 1; open.length > 0; page++) {
        // s0: queryScenes(input: $s0) …, one Studio's day each.
        const q = `query StudioScenesOn(${open.map((i) => `$s${i}: SceneQueryInput!`).join(", ")}) { ${open.map((i) => `s${i}: queryScenes(input: $s${i}) { scenes { ...DayScene } }`).join(" ")} } fragment DayScene on Scene { ${SCENE_FIELDS} }`;
        const input = ({ studioId, date }: StudioDay) => ({ date: { value: date, modifier: "EQUALS" }, studios: { value: [studioId], modifier: "INCLUDES" }, page, per_page: DAY_SCENES, sort: "DATE", direction: "ASC" });
        const data = await call<Record<string, { scenes: StashScene[] }>>(q, Object.fromEntries(open.map((i) => [`s${i}`, input(days[i]!)])));
        for (const i of open) out[i]!.push(...data[`s${i}`]!.scenes);
        open = open.filter((i) => data[`s${i}`]!.scenes.length === DAY_SCENES);
      }
      await withSisters(out.flat());
      return out;
    },
    async studiosByWord(text) {
      const urls = oneWord(text) ? siteUrls(text) : [];
      const vars = urls.map((_, k) => `$u${k}`);
      const q = `query StudiosByWord($s: String!${vars.map((v) => `, ${v}: String!`).join("")}) { n: queryStudios(input: { name: $s, page: 1, per_page: ${PHRASE_STUDIOS}, sort: NAME, direction: ASC }) { studios { ${WORD_STUDIO_FIELDS} } }${byUrlFields("u", vars)} }`;
      const data = await call<Record<string, { studios: WordStudio[] } | null>>(q, { s: text.trim(), ...Object.fromEntries(urls.map((u, k) => [`u${k}`, u])) });
      const seen = new Set<string>();
      return [data.n, ...vars.map((_, k) => data[`u${k}`])].flatMap((d) => d?.studios ?? []).filter((s) => !seen.has(s.id) && seen.add(s.id));
    },
    async studiosLike(wanted) {
      // For Studio i, w<i>: the name's words in its name; n<i>: the same in its name, aliases or parent's
      // name; c<i>: its letters apart, in its name; u<i>_<k>: each root address of its site, then of its name as one word.
      const asked = wanted.map(({ name, url }, i) => {
        const words = studioNamePattern(name);
        const apart = studioNamePattern(name, true);
        const squashed = words?.replace(/%/g, "") ?? "";
        const asks: [string, string, string][] = [];
        if (words) asks.push([`w${i}`, "name", words], [`n${i}`, "names", words]);
        if (apart && apart.replace(/%/g, "").length >= LETTERS_APART_FROM && apart !== words) asks.push([`c${i}`, "name", apart]);
        return { asks, urls: [...new Set([...studioUrls(url), ...(/^[a-z0-9]{5,}$/.test(squashed) ? siteUrls(squashed) : [])])] };
      });
      const found = wanted.map(() => new Map<string, WordStudio>());
      type Answer = Record<string, { count?: number; studios: WordStudio[] } | null>;
      const take = (i: number, keys: string[], data: Answer) => {
        for (const s of keys.flatMap((k) => data[k]?.studios ?? [])) if (!found[i]!.has(s.id)) found[i]!.set(s.id, s);
      };
      const named = (list: [string, string, string][], page: number) =>
        list.map(([k, field]) => ` ${k}: queryStudios(input: { ${field}: $${k}, page: ${page}, per_page: ${LIKE_STUDIOS}, sort: NAME, direction: ASC }) { count studios { ${WORD_STUDIO_FIELDS} } }`).join("");
      const declared = (names: string[]) => names.map((k) => `$${k}: String!`).join(", ");
      const all = asked.flatMap((a) => a.asks);
      const urls = asked.flatMap((a, i) => a.urls.map((u, k) => [`u${i}_${k}`, u] as const));
      if (all.length + urls.length === 0) return wanted.map(() => []);
      const byUrl = asked.map((a, i) => byUrlFields(`u${i}_`, a.urls.map((_, k) => `$u${i}_${k}`))).join("");
      const data = await call<Answer>(`query StudiosLike(${declared([...all.map(([k]) => k), ...urls.map(([k]) => k)])}) {${named(all, 1)}${byUrl} }`, Object.fromEntries([...all.map(([k, , v]) => [k, v] as const), ...urls]));
      asked.forEach((a, i) => take(i, [...a.asks.map(([k]) => k), ...a.urls.map((_, k) => `u${i}_${k}`)], data));
      // A name's pattern can find a page of other Studios sorting before it ("X-Art": `x%art` finds
      // "Sex Art …"): while none is it and an ask has more, its next pages, `LIKE_PAGES` in all.
      let more = asked.map((a) => a.asks.filter(([k]) => (data[k]?.count ?? 0) > LIKE_STUDIOS));
      for (let page = 2; page <= LIKE_PAGES; page++) {
        more = more.map((asks, i) => (wanted[i]!.fits && ![...found[i]!.values()].some(wanted[i]!.fits!) ? asks : []));
        const open = more.flat();
        if (open.length === 0) break;
        const next = await call<Answer>(`query StudiosLike(${declared(open.map(([k]) => k))}) {${named(open, page)} }`, Object.fromEntries(open.map(([k, , v]) => [k, v])));
        more.forEach((asks, i) => take(i, asks.map(([k]) => k), next));
        more = more.map((asks) => asks.filter(([k]) => (next[k]?.count ?? 0) > page * LIKE_STUDIOS));
      }
      return found.map((f) => [...f.values()]);
    },
    async performersByName(names) {
      if (names.length === 0) return [];
      // `searchPerformer` is marked deprecated for `searchPerformers` (paged), which StashDB's build may not have yet.
      const q = `query PerformersByName(${names.map((_, i) => `$s${i}: String!`).join(", ")}) { ${names.map((_, i) => `s${i}: searchPerformer(term: $s${i}, limit: ${NAMED_PERFORMERS}) { ${NAMED_PERFORMER_FIELDS} }`).join(" ")} }`;
      const data = await call<Record<string, NamedPerformer[] | null>>(q, Object.fromEntries(names.map((name, i) => [`s${i}`, name.trim()])));
      return names.map((_, i) => data[`s${i}`] ?? []);
    },
    async performersById(ids, timeoutMs) {
      const list = ids.slice(0, PERFORMERS_BY_ID);
      if (list.length === 0) return [];
      // p0: findPerformer(id: $i0) { … } …, one id each.
      const q = `query PerformersById(${list.map((_, i) => `$i${i}: ID!`).join(", ")}) { ${list.map((_, i) => `p${i}: findPerformer(id: $i${i}) { ${NAMED_PERFORMER_FIELDS} }`).join(" ")} }`;
      const data = await call<Record<string, NamedPerformer | null>>(q, Object.fromEntries(list.map((id, i) => [`i${i}`, id])), timeoutMs);
      return list.map((_, i) => data[`p${i}`] ?? null);
    },
    async searchScenes(term, perPage) {
      const data = await call<{ searchScenes: { scenes: StashScene[] } }>(SEARCH_SCENES, { term, perPage });
      return withSisters(data.searchScenes.scenes);
    },
    async searchedScenes(term, page, perPage) {
      return (await call<{ searchScenes: { count: number; scenes: SearchedScene[] } }>(SEARCHED_SCENES, { term, page, perPage })).searchScenes;
    },
    async scenesById(ids) {
      const list = ids.slice(0, SCENES_BY_ID);
      if (list.length === 0) return [];
      // s0: findScene(id: $i0) { … } …, one id each.
      const q = `query ScenesById(${list.map((_, i) => `$i${i}: ID!`).join(", ")}) { ${list.map((_, i) => `s${i}: findScene(id: $i${i}) { ...FoundScene }`).join(" ")} } fragment FoundScene on Scene { ${SCENE_FIELDS} }`;
      const data = await call<Record<string, StashScene | null>>(q, Object.fromEntries(list.map((id, i) => [`i${i}`, id])));
      return withSisters(list.map((_, i) => data[`s${i}`] ?? null));
    },
    async scenesByFingerprints(files) {
      const out: StashScene[][] = [];
      for (let i = 0; i < files.length; i += FINGERPRINT_FILES_PER_CALL) {
        const chunk = files.slice(i, i + FINGERPRINT_FILES_PER_CALL);
        const data = await call<{ findScenesBySceneFingerprints: (StashScene | null)[][] }>(FINGERPRINT_SCENES, { fingerprints: chunk });
        for (let k = 0; k < chunk.length; k++) out.push(await withSisters((data.findScenesBySceneFingerprints[k] ?? []).filter((s): s is StashScene => !!s)));
      }
      return out;
    },
    async edits(stream, page, perPage) {
      const data = await call<{ queryEdits: EditPage }>(QUERY_EDITS, {
        input: { ...EDIT_FILTERS[stream], applied: true, sort: "CLOSED_AT", direction: "DESC", page, per_page: perPage },
      });
      return data.queryEdits;
    },
    async scene(id) {
      const data = await call<{ findScene: StashScene | null }>(FIND_SCENE, { id });
      return (await withSisters([data.findScene]))[0] ?? null;
    },
    async studioImages(ids) {
      if (ids.length === 0) return [];
      const vars = ids.map((_, i) => `$i${i}: ID!`).join(", ");
      const fields = ids.map((_, i) => `s${i}: findStudio(id: $i${i}) { id images { url width } }`).join(" ");
      const variables = Object.fromEntries(ids.map((id, i) => [`i${i}`, id]));
      const data = await call<Record<string, { id: string; images: { url: string; width: number }[] } | null>>(`query StudioImages(${vars}) { ${fields} }`, variables);
      return ids.map((_, i) => data[`s${i}`] ?? null);
    },
    async names(kind, given) {
      const ids = given.filter(isStashDbId);
      if (ids.length === 0) return [];
      // One request for all of them, by aliases: n0: findPerformer(id: $i0) { name } …
      const vars = ids.map((_, i) => `$i${i}: ID!`).join(", ");
      const fields = ids.map((_, i) => `n${i}: ${FIND_BY_KIND[kind]}(id: $i${i}) { name }`).join(" ");
      const variables = Object.fromEntries(ids.map((id, i) => [`i${i}`, id]));
      const data = await call<Record<string, { name: string } | null>>(`query Names(${vars}) { ${fields} }`, variables);
      return ids.flatMap((_, i) => (data[`n${i}`]?.name ? [data[`n${i}`]!.name] : []));
    },
    async performers(input, timeoutMs) {
      const q = `query Performers($input: PerformerQueryInput!) { queryPerformers(input: $input) { count performers { ${PERFORMER_FIELDS} } } }`;
      return (await call<{ queryPerformers: { count: number; performers: StashPerformer[] } }>(q, { input }, timeoutMs)).queryPerformers;
    },
    async studios(input, timeoutMs) {
      const q = `query Studios($input: StudioQueryInput!) { queryStudios(input: $input) { count studios { ${STUDIO_FIELDS} } } }`;
      return (await call<{ queryStudios: { count: number; studios: StashStudio[] } }>(q, { input }, timeoutMs)).queryStudios;
    },
    async tags(input, timeoutMs) {
      const q = `query Tags($input: TagQueryInput!) { queryTags(input: $input) { count tags { ${TAG_FIELDS} } } }`;
      return (await call<{ queryTags: { count: number; tags: StashTag[] } }>(q, { input }, timeoutMs)).queryTags;
    },
    async performer(id) {
      if (!isStashDbId(id)) return null;
      // One Performer's page also lists the Studios they worked for (`studios`), which lists do not read.
      const q = `query Performer($id: ID!) { findPerformer(id: $id) { ${PERFORMER_FIELDS} studios { studio { id name } scene_count } } }`;
      return (await call<{ findPerformer: StashPerformer | null }>(q, { id })).findPerformer;
    },
    async studio(id) {
      if (!isStashDbId(id)) return null;
      const q = `query Studio($id: ID!) { findStudio(id: $id) { ${STUDIO_FIELDS}
        sub_studios(input: { page: 1, per_page: 100, sort: NAME, direction: ASC }) { studios { id name images { url width } } } } }`;
      return (await call<{ findStudio: StashStudio | null }>(q, { id })).findStudio;
    },
    async studiosNamed(names) {
      return named<StashStudio>("findStudio", STUDIO_FIELDS, names);
    },
    async tagsNamed(names) {
      return named<StashTag>("findTag", TAG_FIELDS, names);
    },
    async tag(id) {
      if (!isStashDbId(id)) return null;
      const q = `query Tag($id: ID!) { findTag(id: $id) { ${TAG_FIELDS} } }`;
      return (await call<{ findTag: StashTag | null }>(q, { id })).findTag;
    },
    async phrases(list, timeoutMs, byUrl = false) {
      const out = new Map<string, PhraseAnswer>();
      if (list.length === 0) return out;
      // One request, by aliases: t0: findTagOrAlias(name: $s0) … p0: queryPerformers(…) … s0: queryStudios(…)
      const urls = list.map((p) => (byUrl && oneWord(p.text) ? siteUrls(p.text) : []));
      const vars = [...list.map((_, i) => `$s${i}: String!`), ...urls.flatMap((u, i) => u.map((_, k) => `$u${i}_${k}: String!`))].join(", ");
      const fields = list
        .map((_, i) =>
          `t${i}: findTagOrAlias(name: $s${i}) { id name deleted } ` +
          `p${i}: queryPerformers(input: { names: $s${i}, page: 1, per_page: ${PHRASE_PERFORMERS}, sort: POPULARITY, direction: DESC }) { performers { id name aliases deleted } } ` +
          `s${i}: queryStudios(input: { name: $s${i}, page: 1, per_page: ${PHRASE_STUDIOS}, sort: NAME, direction: ASC }) { studios { id name aliases urls { url } deleted } }` +
          // One squashed word (`Ftvgirls`) may be a Studio's web address (#180).
          byUrlFields(`u${i}_`, urls[i]!.map((_, k) => `$u${i}_${k}`)))
        .join(" ");
      const variables = Object.fromEntries([...list.map((p, i) => [`s${i}`, p.text]), ...urls.flatMap((u, i) => u.map((url, k) => [`u${i}_${k}`, url]))]);
      type Named = { id?: string; name: string; aliases?: string[] | null; urls?: { url: string }[] | null; deleted?: boolean | null };
      const data = await call<Record<string, unknown>>(`query Phrases(${vars}) { ${fields} }`, variables, timeoutMs);
      list.forEach((p, i) => {
        const tag = (data[`t${i}`] as Named | null) ?? null;
        const performers = (data[`p${i}`] as { performers?: Named[] } | null)?.performers ?? [];
        const studiosByUrl = urls[i]!.flatMap((_, k) => (data[`u${i}_${k}`] as { studios?: Named[] } | null)?.studios ?? []);
        const studios = [...((data[`s${i}`] as { studios?: Named[] } | null)?.studios ?? []), ...studiosByUrl];
        if (tag || performers.length > 0 || studios.length > 0) out.set(p.key, { tag, performers, studios });
      });
      return out;
    },
  };
}
