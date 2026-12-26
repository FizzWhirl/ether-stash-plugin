// ThePornDB's Studios, Performers and Tags in StashFlow.
//
// **With both keys** (a StashDB key and a ThePornDB token), StashDB's directory answers the lists
// (`directory.ts`), except that a Performer name search also asks ThePornDB live for Performers
// StashDB lacks (`thePornDBPerformerExtras`), and opening an unpaired `tpdb-` Performer reads them
// live (`openedRow`). Opening a ThePornDB Studio or Performer also asks for its Scenes in
// Background work (`theporndb/on-demand.ts`). A `tpdb-` Studio or Tag is answered by the name kept
// for it, and so is each one under Favourites only; a Tag opened or starred by a bare name nothing
// kept gives an id is asked of ThePornDB live (`thePornDBTagNamed`).
//
// **With ThePornDB alone** (a token saved, no StashDB key; the Owner's decision of 2026-12-19) the
// Studios, Performers and Tags tabs, their search (`q`), the single reads by a `tpdb-` id and
// Favourites only are answered live from ThePornDB within the Viewer's request: `/sites`,
// `/performers` and `/tags`, 25 a page, with `q` to search.
//
// - **The time and the pace** are a search's (`viewerThePornDB`, `on-demand.ts`): ThePornDB is asked
//   until the answer's time, StashFlow's 15 s from when Ether took the request less a margin
//   (`viewerAnswerBy`, `X-Ether-Deadline`), each request `VIEWER_FETCH_MS` (4 s) at most, taking the
//   pool's next turn at once when it is at most `VIEWER_AHEAD_MS` (two turns) ahead of Background
//   work, else waiting for its turn in time when no other Viewer's request waits on the pace;
//   each turn is read back, so a tab page and a search never spend one turn twice.
// - **Kept briefly:** each answer, cut to what a row shows, is kept `LIVE_KEEP_MS` in one of
//   `LIVE_BUCKETS` storage keys, so StashFlow asking the same page again (on any instance) asks
//   ThePornDB nothing.
// - **Never an error:** paced, cooling down, slow or failing, the Viewer gets what is known: a
//   kept answer, the name kept Scenes gave (a single read, a Favourite), else an empty page.
// - **Order:** Performers come with the most Scenes in the Catalogue first (`theporndb/popular.ts`),
//   then ThePornDB's others in its own order: ThePornDB has none by popularity. By name, date added
//   and date changed are ThePornDB's own (`PERFORMER_ORDERS`, measured 2026-12-23; by birth date it
//   answers 422), random shuffles the most popular, and another sort is refused by name. Studios and
//   Tags come in ThePornDB's order whatever the sort. Favourites only are sorted here by name when
//   asked, else newest star first.
// - **Counts:** ThePornDB's answers give a list's total (`meta.total`, a Performer list's capped at
//   10,000) but no Scene count of a Studio, Performer or Tag (measured 2026-12-18), so a row's
//   `scene_count` is 0, but for the Performers counted in the Catalogue.
// - **Rows left out** (a gender not shown, a Performer listed already, a Favourite that is gone)
//   leave no short page: `list-places.ts`.
// - **Images:** a Studio's logo and a Performer's picture are ThePornDB's own addresses
//   (`*.theporndb.net`), which the app loads itself, as StashDB's images are (`imageLink`); no
//   kept item holds them for Ether's image proxy, which serves only an item's own art.
// - **Criteria:** a name or alias is searched as `q`; anything else is refused by name, ThePornDB's
//   lists being searched by name only.
// - **Home counts** (GetStats): the totals of the lists' kept first pages, else 0 (`thePornDBSizes`).
// - **A single read** remembers the name (`rememberThePornDBNames`), so its Scene list, which
//   filters kept Scenes by name, finds its Scenes before any kept Scene named it.

import { isThePornDbId, thePornDbId, thePornDBUuidOf } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import { personName } from "../matching/fold-name.ts";
import { isSaved } from "../secret.ts";
import { readApiKey } from "../stashdb/key.ts";
import { type ThePornDB, type TpdbSite } from "../theporndb/client.ts";
import { readThePornDBKey, thePornDBFor } from "../theporndb/key.ts";
import { rememberThePornDBNames, rememberThePornDBTagId, thePornDBNames, type NameKind } from "../theporndb/names.ts";
import { stashDbPerformerOf } from "../theporndb/performer-pair-store.ts";
import { popularPerformers, type PopularPerformer } from "../theporndb/popular.ts";
import { viewerAnswerBy } from "../lookups/lookups.ts";
import { askThePornDB, viewerThePornDB } from "../theporndb/on-demand.ts";
import { birthDateOf, performerGender, performerIdentity, rememberThePornDBNumbers } from "../theporndb/source.ts";
import { readJSON } from "../storage.ts";
import { asksNothing, isSet, UnsupportedFilter, type StringCriterion } from "./criteria.ts";
import { rowsFrom, type ListSource } from "./list-places.ts";
import { randomBatch, randomSeed } from "./random-order.ts";
import type { FindFilter } from "./scenes.ts";
import { sortInWords } from "./sort-words.ts";

/**
 * StashFlow fails on a null `created_at` or `updated_at` (`Time!` in Stash); ThePornDB's are not
 * kept, so a fixed time stands in, the same on every answer.
 */
export const KEPT_AT = "2000-01-01T00:00:00Z";

/** How long an answer is kept for StashFlow asking again. */
export const LIVE_KEEP_MS = 10 * 60_000;
export const LIVE_PREFIX = "theporndb/lists/";
const LIVE_BUCKETS = 16;
const ANSWERS_PER_BUCKET = 6;
/** ThePornDB serves no more a page. */
const TPDB_PAGE = 25;
/** The most one Stash page may hold. */
const MOST_ROWS = 200;
/** Cap Kodi's `per_page: -1` to 2 ThePornDB pages so paced requests finish inside the deadline. */
const KODI_TPDB_ROWS = TPDB_PAGE * 2;
/** A Performer list stops here (`RESULT_CAP`); `/sites` and `/tags` were measured past it. */
const LAST_TPDB_PAGE = 400;
/** The most ThePornDB pages one answer reads to fill a page; its time (`answerBy`) allows fewer when none is kept. */
const MOST_TPDB_PAGES = 20;

/** Whether ThePornDB answers the directory: a token saved and no StashDB key (both keys: StashDB's). Not while either cannot be read. */
export async function thePornDBAnswersDirectory(host: Host): Promise<boolean> {
  return !(await isSaved(readApiKey(host))) && (await readThePornDBKey(host).catch(() => null)) !== null;
}

// ---------------------------------------------------------------------------------------------
// Rows as kept: what a row shows, nothing else

interface StudioRef {
  id: string;
  name: string;
  logo: string | null;
}
interface StudioRow extends StudioRef {
  url: string | null;
  parent: StudioRef | null;
  numericId?: number;
}
interface PerformerRow {
  id: string;
  name: string;
  disambiguation: string | null;
  aliases: string[];
  image: string | null;
  gender: string | null;
  birthdate: string | null;
  details: string | null;
  country: string | null;
  ethnicity: string | null;
  hair: string | null;
  eyes: string | null;
  height: number | null;
  measurements: string | null;
  tattoos: string | null;
  piercings: string | null;
  careerStart: string | null;
  careerEnd: string | null;
  stashdbId?: string | null;
  numericId?: number;
}
interface TagRow {
  id: string;
  name: string;
}
type Row = StudioRow | PerformerRow | TagRow;

/** A page as kept: ThePornDB's total for the list, and the rows. */
interface PageRows<R> {
  total: number;
  rows: R[];
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/** One of ThePornDB's own picture addresses (`cdn.`, `thumb.theporndb.net`); a site's own host is left out. */
function picture(v: unknown): string | null {
  const url = text(v);
  return url && /^https:\/\/([a-z0-9-]+\.)*theporndb\.net\//i.test(url) ? url : null;
}

const uuid = (v: unknown): string | null => (typeof v === "string" && isThePornDbId(`tpdb-${v}`) ? v.toLowerCase() : null);

function studioRef(s: Partial<TpdbSite> | null | undefined): StudioRef | null {
  const id = uuid(s?.uuid);
  const name = text(s?.name);
  return id && name ? { id: thePornDbId(id), name, logo: picture(s?.logo) } : null;
}

function studioRow(s: Partial<TpdbSite>): StudioRow | null {
  const ref = studioRef(s);
  if (!ref) return null;
  const above = [s.parent, s.network].map(studioRef).find((p) => p && p.id !== ref.id) ?? null;
  const url = text(s.url);
  return {
    ...ref,
    url: url && /^https?:\/\//i.test(url) ? url : null,
    parent: above,
    ...(typeof s.id === "number" && Number.isSafeInteger(s.id) ? { numericId: s.id } : {}),
  };
}

/** A year (`2012`), from a number or a string starting with one. */
function year(v: unknown): string | null {
  const m = /^(\d{4})/.exec(String(v ?? ""));
  return m && Number(m[1]) >= 1900 ? m[1]! : null;
}

function performerRow(p: Record<string, unknown>): PerformerRow | null {
  const id = uuid(p.id);
  const name = text(p.name);
  if (!id || !name) return null;
  const extras = (p.extras && typeof p.extras === "object" ? p.extras : {}) as Record<string, unknown>;
  const height = Number(/^\s*(\d+(?:\.\d+)?)/.exec(String(extras.height ?? ""))?.[1]);
  return {
    id: thePornDbId(id),
    name,
    disambiguation: text(p.disambiguation),
    aliases: Array.isArray(p.aliases) ? p.aliases.flatMap((a) => text(a) ?? []) : [],
    image: picture(p.image) ?? picture(p.thumbnail),
    gender: performerGender(p),
    birthdate: birthDateOf(extras as never),
    details: text(p.bio),
    country: text(extras.nationality),
    ethnicity: text(extras.ethnicity),
    hair: text(extras.hair_colour),
    eyes: text(extras.eye_colour),
    height: Number.isFinite(height) && height > 0 ? Math.round(height) : null,
    measurements: text(extras.measurements),
    tattoos: text(extras.tattoos),
    piercings: text(extras.piercings),
    careerStart: year(extras.career_start_year),
    careerEnd: year(extras.career_end_year),
    stashdbId: performerIdentity(extras as never).stashdb,
    ...(typeof p._id === "number" && Number.isSafeInteger(p._id) ? { numericId: p._id } : {}),
  };
}

function tagRow(t: Record<string, unknown>): TagRow | null {
  const id = uuid(t.uuid);
  const name = text(t.name);
  return id && name ? { id: thePornDbId(id), name } : null;
}

// ---------------------------------------------------------------------------------------------
// Rows as StashFlow reads them; every other field it selects is filled empty (`selection.ts`)

const stashStudioRef = (s: StudioRef) => ({ __typename: "Studio", id: s.id, name: s.name, image_path: s.logo });

function toStudio(s: StudioRow, starred: string[]) {
  return {
    ...stashStudioRef(s),
    created_at: KEPT_AT,
    updated_at: KEPT_AT,
    details: null,
    url: s.url,
    urls: s.url ? [s.url] : [],
    aliases: [],
    favorite: starred.includes(s.id),
    rating100: null,
    scene_count: 0,
    image_count: 0,
    gallery_count: 0,
    parent_studio: s.parent ? stashStudioRef(s.parent) : null,
    child_studios: [],
  };
}

/** `"blonde"` as Stash's free text: `"Blonde"`. */
const capital = (v: string | null) => (v ? v.charAt(0).toUpperCase() + v.slice(1) : null);

function toPerformer(p: PerformerRow, starred: string[], scenes = 0) {
  return {
    __typename: "Performer",
    id: p.id,
    name: p.name,
    created_at: KEPT_AT,
    updated_at: KEPT_AT,
    disambiguation: p.disambiguation,
    alias_list: p.aliases,
    gender: p.gender,
    birthdate: p.birthdate,
    death_date: null,
    country: p.country,
    ethnicity: capital(p.ethnicity),
    eye_color: capital(p.eyes),
    hair_color: capital(p.hair),
    height_cm: p.height,
    weight: null,
    measurements: p.measurements,
    fake_tits: null,
    penis_length: null,
    circumcised: null,
    career_start: p.careerStart,
    career_end: p.careerEnd,
    tattoos: p.tattoos,
    piercings: p.piercings,
    details: p.details,
    url: null,
    urls: [],
    image_path: p.image,
    favorite: starred.includes(p.id),
    rating100: null,
    tags: [],
    scene_count: scenes,
    image_count: 0,
    gallery_count: 0,
    group_count: 0,
  };
}

function toTag(t: TagRow, starred: string[]) {
  return {
    __typename: "Tag",
    id: t.id,
    name: t.name,
    aliases: [],
    description: null,
    created_at: KEPT_AT,
    updated_at: KEPT_AT,
    image_path: null,
    favorite: starred.includes(t.id),
    scene_count: 0,
    performer_count: 0,
    image_count: 0,
    gallery_count: 0,
  };
}

/** A row known only by the name a kept Scene gave it. */
function namedRow(kind: NameKind, id: string, name: string): Row {
  if (kind === "studio") return { id, name, logo: null, url: null, parent: null };
  if (kind === "tag") return { id, name };
  return {
    id, name, disambiguation: null, aliases: [], image: null, gender: null, birthdate: null, details: null, country: null, ethnicity: null,
    hair: null, eyes: null, height: null, measurements: null, tattoos: null, piercings: null, careerStart: null, careerEnd: null,
  };
}

// ---------------------------------------------------------------------------------------------
// Asking ThePornDB within the Viewer's request, answers kept briefly

interface LiveBucket {
  v: 1;
  /** By the request's path and query: when it was answered, and the rows kept (null: ThePornDB has none). */
  e: Record<string, { at: number; a: unknown }>;
}

function bucketOf(key: string): string {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return LIVE_PREFIX + ((h >>> 0) % LIVE_BUCKETS);
}

const readBucket = async (host: Host, key: string): Promise<LiveBucket> =>
  (await readJSON<LiveBucket>(host.kv, key, (v) => typeof v === "object" && v !== null && (v as LiveBucket).v === 1 && typeof (v as LiveBucket).e === "object").catch(() => null)) ?? { v: 1, e: {} };

/** ThePornDB as one Viewer's request asks it: kept answers first, then live while the budget lasts. */
interface Live {
  /** The kept answer, else ThePornDB's shaped by `shape`, kept; null: ThePornDB has none; undefined: not known now. */
  ask<V>(path: string, query: Record<string, string | number>, shape: (answer: unknown) => V | null): Promise<V | null | undefined>;
  /** The kept answer only. */
  kept<V>(path: string, query: Record<string, string | number>): Promise<V | null | undefined>;
}

/** `answerBy`: when the Viewer's answer is due (`viewerAnswerBy`); ThePornDB is asked until then. */
function live(host: Host, answerBy = viewerAnswerBy(undefined, Date.now())): Live {
  let client: Promise<ThePornDB | null> | undefined;
  /** Once one request is refused (paced, cooling down, failing), the rest of this answer asks nothing. */
  let stopped = false;
  const keyOf = (path: string, query: Record<string, string | number>) =>
    `${path}?${Object.keys(query).sort().map((k) => `${k}=${query[k]}`).join("&")}`;
  async function kept<V>(path: string, query: Record<string, string | number>): Promise<V | null | undefined> {
    const key = keyOf(path, query);
    const entry = (await readBucket(host, bucketOf(key))).e[key];
    return entry && Date.now() - entry.at < LIVE_KEEP_MS ? (entry.a as V | null) : undefined;
  }
  async function keep(key: string, a: unknown): Promise<void> {
    try {
      const bucket = bucketOf(key);
      const now = Date.now();
      const others = Object.entries((await readBucket(host, bucket)).e)
        .filter(([k, e]) => k !== key && now - e.at < LIVE_KEEP_MS)
        .sort((x, y) => y[1].at - x[1].at)
        .slice(0, ANSWERS_PER_BUCKET - 1);
      await host.kv.put(bucket, JSON.stringify({ v: 1, e: Object.fromEntries([...others, [key, { at: now, a }]]) } satisfies LiveBucket));
    } catch {
      // Storage full or busy: asked again next time.
    }
  }
  return {
    kept,
    async ask(path, query, shape) {
      const known = await kept<ReturnType<typeof shape>>(path, query);
      if (known !== undefined) return known;
      if (stopped) return undefined;
      client ??= readThePornDBKey(host).then((token) => (token ? viewerThePornDB(thePornDBFor(host, token), answerBy) : null), () => null);
      const tpdb = await client;
      if (!tpdb) return undefined;
      try {
        const answer = await tpdb.getNow<unknown>(path, query);
        const shaped = answer === null ? null : shape(answer);
        await keep(keyOf(path, query), shaped);
        return shaped;
      } catch {
        stopped = true;
        return undefined;
      }
    },
  };
}

const LIST_PATH: Record<NameKind, string> = { studio: "/sites", performer: "/performers", tag: "/tags" };
const ROW_OF: Record<NameKind, (x: Record<string, unknown>) => Row | null> = {
  studio: (x) => studioRow(x as Partial<TpdbSite>),
  performer: performerRow,
  tag: tagRow,
};

/** A list's page as kept: its rows and ThePornDB's total. */
function pageShape(kind: NameKind) {
  return (answer: unknown): PageRows<Row> | null => {
    const a = answer as { data?: unknown; meta?: { total?: unknown } };
    if (!Array.isArray(a?.data)) return null;
    const rows = a.data.flatMap((x) => (x && typeof x === "object" ? (ROW_OF[kind](x as Record<string, unknown>) ?? []) : []));
    const total = Number(a.meta?.total);
    return { total: Number.isFinite(total) ? total : rows.length, rows };
  };
}

/** One item's record (`/sites/<uuid>`), as a row. */
function itemShape(kind: NameKind) {
  return (answer: unknown): Row | null => {
    const data = (answer as { data?: unknown })?.data;
    return data && typeof data === "object" ? ROW_OF[kind](data as Record<string, unknown>) : null;
  };
}

// ---------------------------------------------------------------------------------------------
// The lists

const favouritesOnly = (criteria: Record<string, unknown>) => criteria.filter_favorites === true || criteria.favorite === true;

/** Criteria that ask nothing of a list ThePornDB answers: Scene and marker counts are 0 here, auto-tag is not a thing. */
const DROPPED = new Set(["filter_favorites", "favorite", "scene_count", "marker_count", "ignore_auto_tag"]);

/** The words a list is searched for: `q`, else a name or alias criterion. Anything else is refused. */
function searchOf(filter: FindFilter, criteria: Record<string, unknown>): string {
  let words = filter.q?.trim() ?? "";
  for (const [key, raw] of Object.entries(criteria)) {
    if (DROPPED.has(key) || !isSet(raw) || raw === false || asksNothing(raw)) continue;
    const c = raw as StringCriterion;
    if ((key === "name" || key === "aliases") && (c.modifier ?? "EQUALS") !== "EXCLUDES" && (c.modifier ?? "EQUALS") !== "NOT_EQUALS" && text(c.value)) {
      words ||= text(c.value)!;
      continue;
    }
    throw new UnsupportedFilter(`${key.replace(/_/g, " ")} (ThePornDB's lists are searched by name only)`);
  }
  return words;
}

function pageOf(filter: FindFilter): { page: number; perPage: number } {
  const asked = filter.per_page ?? TPDB_PAGE;
  return { page: Math.max(1, filter.page ?? 1), perPage: asked < 0 ? KODI_TPDB_ROWS : Math.max(1, Math.min(MOST_ROWS, asked || TPDB_PAGE)) };
}

/** A Stash page of ThePornDB's list, from its pages of 25 that hold it, as far as they come. */
async function listPage(kind: NameKind, ask: Live, filter: FindFilter, words: string): Promise<{ count: number; rows: Row[] }> {
  const { page, perPage } = pageOf(filter);
  const from = (page - 1) * perPage;
  const first = Math.floor(from / TPDB_PAGE) + 1;
  const last = Math.min(LAST_TPDB_PAGE, Math.ceil((from + perPage) / TPDB_PAGE));
  let count: number | null = null;
  const rows: Row[] = [];
  for (let n = first; n <= last; n++) {
    const query: Record<string, string | number> = { ...(words ? { q: words } : {}), page: n, per_page: TPDB_PAGE };
    const got = await ask.ask(LIST_PATH[kind], query, pageShape(kind));
    if (!got) break;
    count = got.total;
    // Rows before the Stash page's start on its first ThePornDB page are left out.
    rows.push(...got.rows.slice(n === first ? from - (first - 1) * TPDB_PAGE : 0));
    if (n * TPDB_PAGE >= got.total) break;
  }
  return { count: count ?? rows.length, rows: rows.slice(0, perPage) };
}

/** ThePornDB's list a page at a time, less the rows `keep` leaves out. */
function tpdbBatches<R extends Row>(kind: NameKind, ask: Live, query: Record<string, string | number>, keep: (rows: R[]) => R[] | Promise<R[]>): ListSource<R, R> {
  return {
    size: TPDB_PAGE,
    read: async (page) => {
      const got = page > LAST_TPDB_PAGE ? null : await ask.ask(LIST_PATH[kind], { ...query, page, per_page: TPDB_PAGE }, pageShape(kind));
      return got ? { rows: got.rows as R[], total: Math.min(got.total, LAST_TPDB_PAGE * TPDB_PAGE) } : null;
    },
    keep,
    most: MOST_TPDB_PAGES,
    // `ask` stops at the Viewer's time itself.
    deadlineMs: Infinity,
  };
}

/** One item: kept or live, else the name a kept Scene gave it, else null. */
async function itemRow(host: Host, kind: NameKind, ask: Live, id: string, liveToo = true): Promise<Row | null> {
  const path = `${LIST_PATH[kind]}/${thePornDBUuidOf(id)}`;
  const got = liveToo ? await ask.ask(path, {}, itemShape(kind)) : await ask.kept<Row>(path, {});
  if (got) return got;
  const name = (await thePornDBNames(host, kind, [id])).get(id);
  return name ? namedRow(kind, id.toLowerCase(), name) : null;
}

/**
 * The Viewer's Favourites (newest star first, or by name when asked), each from a kept answer or
 * the name kept Scenes gave; the page's rows are read from ThePornDB while the budget lasts.
 */
async function favouritesPage(host: Host, kind: NameKind, ask: Live, filter: FindFilter, words: string, starred: string[]): Promise<{ count: number; rows: Row[] }> {
  const ids = starred.filter(isThePornDbId).reverse();
  const { page, perPage } = pageOf(filter);
  const slice = (list: string[]) => list.slice((page - 1) * perPage, page * perPage);
  if (words || filter.sort === "name") {
    const known = (await Promise.all(ids.map((id) => itemRow(host, kind, ask, id, false)))).flatMap((r) => r ?? []);
    const q = words.toLowerCase();
    const sign = filter.direction === "DESC" ? -1 : 1;
    const hits = known
      .filter((r) => !q || [r.name, ...((r as Partial<PerformerRow>).aliases ?? [])].some((n) => n.toLowerCase().includes(q)))
      .sort((a, b) => (filter.sort === "name" ? sign * a.name.localeCompare(b.name, "en", { sensitivity: "base" }) : 0));
    const chosen = slice(hits.map((r) => r.id));
    const rows: Row[] = [];
    for (const id of chosen) {
      const row = await itemRow(host, kind, ask, id);
      if (row) rows.push(row);
    }
    return { count: hits.length, rows };
  }
  const source: ListSource<Row | null, Row> = {
    size: perPage,
    read: async (n) => {
      const rows: (Row | null)[] = [];
      for (const id of ids.slice((n - 1) * perPage, n * perPage)) rows.push(await itemRow(host, kind, ask, id));
      return { rows, total: ids.length };
    },
    keep: (rows) => rows.flatMap((r) => r ?? []),
    most: MOST_TPDB_PAGES,
    deadlineMs: Infinity,
  };
  const { count, list } = await rowsFrom(host, JSON.stringify(["tpdb own", kind, ids, perPage]), source, (page - 1) * perPage, perPage);
  return { count, rows: list };
}

async function rowsOf(host: Host, kind: NameKind, filter: FindFilter, criteria: Record<string, unknown>, starred: string[], answerBy?: number) {
  const words = searchOf(filter, criteria);
  const ask = live(host, answerBy);
  return favouritesOnly(criteria) ? favouritesPage(host, kind, ask, filter, words, starred) : listPage(kind, ask, filter, words);
}

/** StashFlow's Studios tab from ThePornDB's `/sites`. */
export async function thePornDBStudios(host: Host, filter: FindFilter, criteria: Record<string, unknown>, starred: string[], answerBy?: number) {
  const { count, rows } = await rowsOf(host, "studio", filter, criteria, starred, answerBy);
  await rememberDirectoryRows(host, "studio", rows);
  return { __typename: "FindStudiosResultType", count, studios: (rows as StudioRow[]).map((s) => toStudio(s, starred)) };
}

/** A name search eligible for ThePornDB extras alongside StashDB: non-empty words, no StashDB-only criteria, no random sort. */
function performerExtraWords(filter: FindFilter, criteria: Record<string, unknown>): string | null {
  if ((filter.sort ?? "").startsWith("random")) return null;
  let words = filter.q?.trim() ?? "";
  for (const [key, raw] of Object.entries(criteria)) {
    if (key === "scene_count" || key === "marker_count" || key === "ignore_auto_tag" || key === "gender") continue;
    if (!isSet(raw) || raw === false || asksNothing(raw)) continue;
    const c = raw as StringCriterion;
    const m = c.modifier ?? "EQUALS";
    if ((key === "name" || key === "aliases") && m !== "EXCLUDES" && m !== "NOT_EQUALS" && text(c.value)) {
      words ||= text(c.value)!;
      continue;
    }
    return null;
  }
  return words || null;
}

function genderAllowed(criteria: Record<string, unknown>, shown: string[]): (p: PerformerRow) => boolean {
  const g = criteria.gender as { value?: unknown; value_list?: unknown[]; modifier?: string } | undefined;
  if (!isSet(g)) return (p) => shown.length === 0 || !p.gender || shown.includes(p.gender);
  const m = g?.modifier ?? "EQUALS";
  if (m === "IS_NULL") return (p) => !p.gender;
  if (m === "NOT_NULL") return (p) => !!p.gender;
  const list = (g?.value_list ?? (typeof g?.value === "string" ? [g.value] : [])).map((v) => String(v));
  if (list.length === 0) return () => true;
  if (m === "EXCLUDES" || m === "NOT_EQUALS") return (p) => !p.gender || !list.includes(p.gender);
  return (p) => !!p.gender && list.includes(p.gender);
}

const wholeDay = (d: string | null | undefined) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);

type StashPerformerSummary = { name: string; aliases: string[]; birth_date: string | null };

function matchesStashPerformer(tpdb: PerformerRow, stash: StashPerformerSummary[]): boolean {
  const names = new Set([tpdb.name, ...tpdb.aliases].map(personName).filter(Boolean));
  if (names.size === 0) return false;
  const tpdbDay = wholeDay(tpdb.birthdate);
  return stash.some((s) => {
    if (![s.name, ...(s.aliases ?? [])].some((n) => names.has(personName(n)))) return false;
    const stashDay = wholeDay(s.birth_date);
    return !(tpdbDay && stashDay && tpdbDay !== stashDay);
  });
}

function rememberPerformerNumber(host: Host, id: string, numericId: number | undefined): Promise<void> {
  if (numericId === undefined) return Promise.resolve();
  return rememberThePornDBNumbers(host, [[`performers/${thePornDBUuidOf(id)}`, numericId]]).catch(() => undefined);
}

async function rememberDirectoryRows(host: Host, kind: NameKind, rows: Row[]): Promise<void> {
  if (rows.length === 0) return;
  await rememberThePornDBNames(host, rows.map((r) => [kind, r.id, r.name])).catch(() => undefined);
  if (kind === "performer" || kind === "studio") {
    const prefix = kind === "performer" ? "performers" : "sites";
    const nums: [string, number][] = (rows as (PerformerRow | StudioRow)[]).flatMap((r) =>
      r.numericId !== undefined ? [[`${prefix}/${thePornDBUuidOf(r.id)}`, r.numericId]] : [],
    );
    if (nums.length > 0) await rememberThePornDBNumbers(host, nums).catch(() => undefined);
  }
}

export interface PerformerExtrasQuery {
  filter: FindFilter;
  criteria: Record<string, unknown>;
  starred: string[];
  shown: string[];
  stashCount: number;
  /** StashDB's Performers for the search, the same on each of its pages. */
  stashPerformers: () => Promise<StashPerformerSummary[]>;
  answerBy?: number;
}

/**
 * ThePornDB-only Performers appended after StashDB's results on a name search when both keys are
 * saved. Respects ThePornDB's pace, cooldown, 10-minute kept answers and the Viewer's answer
 * deadline; never throws.
 */
export async function thePornDBPerformerExtras(host: Host, q: PerformerExtrasQuery): Promise<{ extraCount: number; extras: ReturnType<typeof toPerformer>[] }> {
  const words = performerExtraWords(q.filter, q.criteria);
  if (!words) return { extraCount: 0, extras: [] };
  const { page, perPage } = pageOf(q.filter);
  const from = (page - 1) * perPage;
  const stashRemaining = Math.max(0, perPage - Math.max(0, q.stashCount - from));
  const extraOffset = Math.max(0, from - q.stashCount);
  const allowed = genderAllowed(q.criteria, q.shown);
  const known = await q.stashPerformers();
  const lacking = async (rows: PerformerRow[]) => {
    const out: PerformerRow[] = [];
    for (const row of rows) {
      if (row.stashdbId || !allowed(row) || matchesStashPerformer(row, known)) continue;
      if (await stashDbPerformerOf(host.kv, row.id).catch(() => null)) continue;
      out.push(row);
    }
    return out;
  };
  const source = tpdbBatches<PerformerRow>("performer", live(host, q.answerBy), { q: words }, lacking);
  const list = JSON.stringify(["tpdb extras", words, q.criteria.gender ?? null, q.shown]);
  const { count: extraCount, list: extras } = await rowsFrom(host, list, source, extraOffset, stashRemaining);
  return { extraCount, extras: extras.map((r) => toPerformer(r, q.starred)) };
}

/** Stash's Performer sorts ThePornDB has, as its `orderBy`: ascending, then descending. */
const PERFORMER_ORDERS: Record<string, [string, string]> = {
  name: ["asc_name", "desc_name"],
  created_at: ["reverse_created", "recently_created"],
  updated_at: ["reverse_updated", "recently_updated"],
};
/** Sorts answered with the most popular first, as no sort is: ThePornDB's Performers have no rating of the Viewer's. */
const MOST_POPULAR_FIRST = new Set(["", "popularity", "scenes_count", "rating", "rating100"]);

/** The Catalogue's most popular Performer as a row, from what its Scenes hold. */
const popularRow = (p: PopularPerformer, shown: string[]): PerformerRow => ({
  ...(namedRow("performer", p.id, p.name) as PerformerRow),
  image: picture(p.picture),
  gender: shown.length === 1 ? shown[0]! : null,
});

/**
 * StashFlow's Performers tab from ThePornDB's `/performers`, limited to the genders the Performers
 * screens list (`shown`, `readFilters`); a Performer ThePornDB gives no gender is kept. The sorts
 * are the header's "Order"; a search with no sort comes in ThePornDB's own order, best match first.
 */
export async function thePornDBPerformers(host: Host, filter: FindFilter, criteria: Record<string, unknown>, starred: string[], shown: string[] = [], answerBy?: number) {
  const popular = await popularPerformers(host);
  const scenes = new Map(popular.map((p) => [p.id, p.scenes]));
  const answer = async (count: number, rows: PerformerRow[]) => {
    await rememberDirectoryRows(host, "performer", rows);
    return { __typename: "FindPerformersResultType", count, performers: rows.map((p) => toPerformer(p, starred, scenes.get(p.id))) };
  };
  const words = searchOf(filter, criteria);
  const sort = filter.sort ?? "";
  const random = sort.startsWith("random");
  const order = PERFORMER_ORDERS[sort]?.[filter.direction === "DESC" ? 1 : 0];
  if (!order && !random && !MOST_POPULAR_FIRST.has(sort)) throw new UnsupportedFilter(`sort Performers by ${sortInWords(sort)} (ThePornDB has no such sort)`, true);
  if (favouritesOnly(criteria)) {
    const { count, rows } = await rowsOf(host, "performer", filter, criteria, starred, answerBy);
    return answer(count, rows as PerformerRow[]);
  }
  let firsts: PopularPerformer[] = [];
  if (!order && !(words && sort === "")) {
    firsts = popular.filter((p) => p.name.toLowerCase().includes(words.toLowerCase()));
    if (random) firsts = randomBatch(randomSeed(sort), 1, 1).shuffle(firsts);
  }
  const { page, perPage } = pageOf(filter);
  const from = (page - 1) * perPage;
  const top = firsts.slice(from, from + perPage).map((p) => popularRow(p, shown));
  const listed = new Set(firsts.map((p) => p.id));
  const source = tpdbBatches<PerformerRow>("performer", live(host, answerBy), { ...(words ? { q: words } : {}), ...(order ? { orderBy: order } : {}) }, (rows) =>
    rows.filter((p) => (shown.length === 0 || !p.gender || shown.includes(p.gender)) && !listed.has(p.id)),
  );
  const list = JSON.stringify(["tpdb performers", words, order ?? null, shown, [...listed].sort()]);
  const rest = await rowsFrom(host, list, source, Math.max(0, from - firsts.length), perPage - top.length);
  return answer(firsts.length + rest.count, [...top, ...rest.list]);
}

/** StashFlow's Tags tab from ThePornDB's `/tags`. */
export async function thePornDBTags(host: Host, filter: FindFilter, criteria: Record<string, unknown>, starred: string[], answerBy?: number) {
  const { count, rows } = await rowsOf(host, "tag", filter, criteria, starred, answerBy);
  await rememberDirectoryRows(host, "tag", rows);
  return { __typename: "FindTagsResultType", count, tags: (rows as TagRow[]).map((t) => toTag(t, starred)) };
}

/**
 * StashFlow's home counts of Performers, Studios and Tags with ThePornDB alone: the totals its
 * lists last gave (a first page kept, `LIVE_KEEP_MS`), else 0. Asks ThePornDB nothing.
 */
export async function thePornDBSizes(host: Host): Promise<{ performers: number; studios: number; tags: number }> {
  const kept = live(host);
  const size = async (kind: NameKind) => {
    for (const orderBy of [undefined, ...(kind === "performer" ? Object.values(PERFORMER_ORDERS).flat() : [])]) {
      const first = await kept.kept<PageRows<Row>>(LIST_PATH[kind], { page: 1, per_page: TPDB_PAGE, ...(orderBy ? { orderBy } : {}) }).catch(() => undefined);
      if (first) return first.total;
    }
    return 0;
  };
  return { performers: await size("performer"), studios: await size("studio"), tags: await size("tag") };
}

// ---------------------------------------------------------------------------------------------
// One Studio, Performer or Tag a Viewer opens

/** One item for a single read: live with ThePornDB alone (or for a Performer whenever a token is saved), its name remembered; else the name kept Scenes gave. */
async function openedRow(host: Host, kind: NameKind, id: string, answerBy?: number): Promise<Row | null> {
  const canAskLive = kind === "performer" ? (await readThePornDBKey(host).catch(() => null)) !== null : await thePornDBAnswersDirectory(host);
  if (!canAskLive) {
    const name = (await thePornDBNames(host, kind, [id])).get(id);
    return name ? namedRow(kind, id, name) : null;
  }
  const row = await itemRow(host, kind, live(host, answerBy), id);
  if (row && row.id === id.toLowerCase()) {
    await rememberThePornDBNames(host, [[kind, id, row.name]]);
    if (kind === "performer") await rememberPerformerNumber(host, id, (row as PerformerRow).numericId);
  }
  return row ? { ...row, id } : null;
}

/** A ThePornDB Studio by its id, with its Scenes asked for; null when nothing names it. */
export async function thePornDBStudio(host: Host, id: string, starred: string[], answerBy?: number) {
  await askThePornDB(host, { kind: "studio", id });
  const row = (await openedRow(host, "studio", id, answerBy)) as StudioRow | null;
  return row ? toStudio(row, starred) : null;
}

/** A ThePornDB Performer by their id, with their Scenes asked for; null when nothing names them. */
export async function thePornDBPerformer(host: Host, id: string, starred: string[], answerBy?: number) {
  await askThePornDB(host, { kind: "performer", id });
  const row = (await openedRow(host, "performer", id, answerBy)) as PerformerRow | null;
  return row ? toPerformer(row, starred) : null;
}

/**
 * The id of ThePornDB's Tag with exactly this name (`stash/tag-ids.ts`), its name remembered; null
 * when it has none, undefined when it could not be asked in time.
 */
export async function thePornDBTagNamed(host: Host, name: string, answerBy?: number): Promise<string | null | undefined> {
  const page = await live(host, answerBy).ask(LIST_PATH.tag, { q: name, page: 1, per_page: TPDB_PAGE }, pageShape("tag"));
  if (!page) return page;
  const found = page.rows.find((r) => r.name === name);
  if (found) {
    await rememberDirectoryRows(host, "tag", [found]);
    await rememberThePornDBTagId(host, name, found.id);
  }
  return found?.id ?? null;
}

/** A ThePornDB Tag by its id; null when nothing names it. */
export async function thePornDBTag(host: Host, id: string, starred: string[], answerBy?: number) {
  const row = (await openedRow(host, "tag", id, answerBy)) as TagRow | null;
  return row ? toTag(row, starred) : null;
}
