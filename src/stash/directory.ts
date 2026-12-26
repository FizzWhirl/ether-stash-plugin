// Performers, Studios and Tags for StashFlow (plan §7), from StashDB live.
//
// **Why StashDB and not Ether:** Ether has no call that lists a field's values to an adapter
// (decided 2026-11-20; an Ether request is drafted). So the lists, their order and their search
// are StashDB's.
//
// **With ThePornDB alone** (a token saved, no StashDB key) ThePornDB's own lists answer instead,
// live within the Viewer's request, a search's budget and pace (`theporndb-directory.ts`, decided
// 2026-12-19); with both keys, everything here is StashDB's as before.
//
// **A large Scene count is never asked of Ether row by row** (decided 2026-11-21): a
// `kinds.browse` by a Tag counts its Scenes exactly (always up to v0.3.17; from v0.3.18 when asked
// `total: "exact"`, ether#682), which for a large Tag took 20–35 s on the live library,
// and a page asked 25 (Kodi 200). Tags and Studios show the plugin's own tally (`counts.ts`, kept
// by the catalogue job) when it counted a whole walk. While it is an estimate (a tally begun
// partway), a row shows what its Scene list will report (2026-11-22, plan §7 "Counts"): Ether's
// exact count for a row the estimate puts at most `WALK_FROM`, else the same estimate a walk of
// it reports. Ether's counts are remembered while the library is unchanged, per viewer, across
// answers and instances (`exact.ts`), including every count a Scene list Ether answered reported.
// A host call is synchronous, so an answer counts only a few rows it does not know yet, smallest
// first, within `EXACT_BUDGET_MS` and `EXACT_SCENES` (a Tags page took 2.3–3.9 s, Kodi's 200
// rows 9.5 s, live 2026-11-22); a row past that shows its last count from before the library
// changed, else the tally's estimate, until a later answer or its own Scene list counts it.
// Performers show StashDB's `scene_count`, which also keeps a list sorted by Scene count in
// order. All are the library's counts, not narrowed by an owner's Rules.
//
// **Favourites are the Viewer's own** (`viewer-state.ts`): each row says whether this Viewer
// starred it, and a "favourites only" list is that Viewer's stars, most recent first, each read
// from StashDB by id.
//
// What StashDB does not have is answered empty: ratings, Tag images, Performer Tags, galleries
// and groups.

import { readSettings, settingsForViewer, stashDbAllKept } from "../catalogue/scope.ts";
import { readState } from "../catalogue/state.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { askStashDb } from "../stashdb/lookups.ts";
import { readThePornDBKey } from "../theporndb/key.ts";
import { answeredPage, knownCount, rowsFrom, type ListPage, type ListSource } from "./list-places.ts";
import { randomBatch, randomSeed } from "./random-order.ts";
import { sortInWords } from "./sort-words.ts";
import { letGoOfOldNames } from "./tag-ids.ts";
import { KEPT_AT, thePornDBPerformerExtras } from "./theporndb-directory.ts";
import { KIND } from "../catalogue/kind.ts";
import { ITEM_SHAPE, stashImageId } from "../catalogue/item.ts";
import { COUNTED_FIELDS, readCounts, SURE_COVERAGE } from "./counts.ts";
import { exactCount, libraryOf, rememberedCount, valueEstimate, visibleScenes, WALK_FROM } from "./estimates.ts";
import { readJSON } from "../storage.ts";
import type { Watched } from "./viewer-state.ts";
import { saveExact } from "./exact.ts";
import type { Host } from "../host.ts";
import { isStashDbId, sourceOfId } from "../catalogue/scene-id.ts";
import { thePornDBNames } from "../theporndb/names.ts";
import { type DirectoryQuery, type StashDB, type StashPerformer, type StashStudio, type StashTag } from "../stashdb/client.ts";
import { asksNothing, idsOf, isSet, passes, UnsupportedFilter, withModifier, type DateCriterion, type IntCriterion, type StringCriterion } from "./criteria.ts";
import { logoState } from "./images.ts";
import { namesOf, remember } from "./known-names.ts";
import { type FindFilter, type NameLookup } from "./scenes.ts";
import { imageLink, logoLink } from "./stash-scene.ts";
import { cachedHas, cachedLookup, trimAnswer, understand, type HasMemory, type LibraryHas, type PhraseMemory, type LibrarySize, type Phrase, type PhraseAnswer, type PhraseLookup, type SharedPhrases, type Understood } from "./understand.ts";
import { noteLearnedUse, readLearned } from "../words/learned.ts";
import { instanceMemory } from "../instance-memory.ts";

type Kind = "performer" | "studio" | "tag";

/**
 * StashDB's answer to a search's phrases must come quickly or not at all: past this the search is
 * plain text (a cold lookup measured 0.4–1.1 s on 2026-11-21, one request for all phrases).
 */
export const PHRASE_TIMEOUT_MS = 3000;

/**
 * Reads a Scene search for names (`understand.ts`): phrases from StashDB, remembered for a day
 * per instance, and whether this library has a Scene for a name, remembered for ten minutes.
 *
 * Whether it has one comes from the Scene counts (`counts.ts`) for every counted field: a browse
 * by a large Tag costs Ether its whole count (30 s for Big Tits, 2026-11-21). A value the counts
 * lack is asked of Ether only while they are uncertain, and is then rare, so cheap to count;
 * without any counts, a counted field's name StashDB knows is taken as held. Performers (not
 * counted, and never large) are asked of Ether. Look words are read as looks only once the
 * catalogue is fully written with item shape 4 (`understand`'s `looks`).
 */
export function searchReader(host: Host, given?: StashDB, { lookup, has, size }: LibraryReader = libraryReader(host, given)): (q: string) => Promise<Understood | null> {
  return async (q) => {
    const { shape, learned } = await readerState(host);
    const used: string[] = [];
    const meant = await understand(q, lookup, has, { looks: shape >= ITEM_SHAPE, size, ...(learned && learned.size > 0 ? { learned, onLearned: (p: string) => used.push(p) } : {}) });
    // A learned word a search used starts its 30 days again (`noteLearnedUse`; at most a write a day).
    if (used.length > 0) await noteLearnedUse(host.kv, used).catch(() => undefined);
    return meant;
  };
}

/** Forgets which names the library had no Scene for: Scenes were just kept. */
export function forgetLacks(host: Host): void {
  const { has } = searchMemory(host);
  for (const [key, known] of has) if (!known.value) has.delete(key);
}

/**
 * How long an instance keeps the catalogue's item shape and the learned words before reading them
 * again. Both change only when a job finishes; the learned words are up to 30 KB, and every string
 * read from KV stays in the instance (#699), so a search no longer reads them each time
 * (2026-11-22, test/search-cost.test.ts). A word learned shows within this.
 */
export const READER_STATE_MS = 30_000;
const readerHeld = instanceMemory(() => ({ value: undefined as { at: number; shape: number; learned: Awaited<ReturnType<typeof readLearned>> | undefined } | undefined }));

/** The item shape and learned words for a search, per instance. */
async function readerState(host: Host) {
  const held = readerHeld(host).value;
  if (held && Date.now() - held.at < READER_STATE_MS) return held;
  const shape = await readState(host).then((s) => s.itemShape ?? 1).catch(() => 1);
  // What the learning job learned (`src/words/`): one kv read, no model.
  const learned = await readLearned(host.kv).catch(() => undefined);
  const value = { at: Date.now(), shape, learned };
  readerHeld(host).value = value;
  return value;
}

/**
 * Makes this instance read the learned words again on its next search: a search's own question
 * (`words/inline.ts`) just stored some, and the search is read once more with them.
 */
export function rereadLearned(host: Host) {
  readerHeld(host).value = undefined;
}

/** How the library is asked about names: StashDB's answers per phrase, and whether a Scene here has a value. */
export interface LibraryReader {
  lookup: PhraseLookup;
  has: LibraryHas;
  /** Scenes with a counted value, from the Scene counts. */
  size: LibrarySize;
}

/** This instance's phrase answers and library checks, a day each (`cachedLookup`, `cachedHas`). */
const searchMemory = instanceMemory(() => ({ phrases: new Map() as PhraseMemory, has: new Map() as HasMemory }));

/** StashDB's answer for phrases, in one request. With the client given, it is started before anything is awaited (`batchingFetch`). */
export const phrasesAsked = (host: Host, given?: StashDB): PhraseLookup => {
  const from = (db: StashDB, phrases: Phrase[]) => {
    if (!db.phrases) throw new Error("This StashDB client cannot look up phrases.");
    return db.phrases(phrases, PHRASE_TIMEOUT_MS);
  };
  return async (phrases) => (given ? from(given, phrases) : from(await stashdbOf(host), phrases));
};

/** The phrase lookup and library check `searchReader` uses; the learning job uses them too. `ask`: how phrases not remembered are asked. */
export function libraryReader(host: Host, given?: StashDB, ask: PhraseLookup = phrasesAsked(host, given)): LibraryReader {
  const lookup = cachedLookup(ask, Date.now, sharedPhrases(host), searchMemory(host).phrases);
  const askEther = async (field: string, value: string) => {
    const browse = host.kinds?.browse;
    if (!browse) return false;
    // Whether one item comes back is the answer: no total (ether#682).
    const page = await browse.call(host.kinds, KIND, { facets: { [field]: [value] }, limit: 1, total: "none" });
    return page.items.length > 0 || (page.total ?? 0) > 0;
  };
  const has = cachedHas(async (field, value) => {
    if (!(COUNTED_FIELDS as readonly string[]).includes(field)) return askEther(field, value);
    const counts = await readCounts(host, [field]).catch(() => null);
    if (!counts) return true;
    if (counts.of(field, value) > 0) return true;
    return counts.coverage < SURE_COVERAGE ? askEther(field, value) : false;
  }, Date.now, searchMemory(host).has);
  const size: LibrarySize = async (field, value) => {
    if (!(COUNTED_FIELDS as readonly string[]).includes(field)) return null;
    const counts = await readCounts(host, [field]).catch(() => null);
    return counts ? counts.of(field, value) : null;
  };
  return { lookup, has, size };
}

// ---------------------------------------------------------------------------------------------
// StashDB's answers to a search's phrases, shared between instances (2026-11-22)
//
// Each instance remembers StashDB's answers for a day, but Ether hands a client's requests to its
// four instances in turn, so a search's next three requests (its next pages, the same search again)
// each paid the StashDB request (0.4–1.1 s) on an instance that had not seen it. Now the answers a
// search's phrases got are kept in KV for `SHARED_PHRASE_TTL_MS`, one entry per search, in one of
// `PHRASE_BUCKETS` keys by its phrases, at most `PHRASES_PER_BUCKET` searches a key: a cold
// instance reads one small key instead. Answers are cut to what any caller reads (`trimAnswer`).

export const PHRASE_PREFIX = "stash/phrases/";
export const PHRASE_BUCKETS = 32;
export const PHRASES_PER_BUCKET = 6;
export const SHARED_PHRASE_TTL_MS = 3600_000;

interface PhraseBucket {
  v: 1;
  /** By the search's phrase keys joined: when it was asked, and each phrase's answer (absent: none). */
  e: Record<string, { at: number; a: Record<string, PhraseAnswer> }>;
}

const phrasesId = (phrases: Phrase[]) => phrases.map((p) => p.key).join("|");

function bucketOf(id: string): string {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return PHRASE_PREFIX + ((h >>> 0) % PHRASE_BUCKETS);
}

async function readBucket(host: Host, key: string): Promise<PhraseBucket> {
  try {
    const raw = await host.kv.get(key);
    const b = raw ? (JSON.parse(raw) as PhraseBucket) : null;
    if (b && b.v === 1 && b.e && typeof b.e === "object") return b;
  } catch {
    // Unreadable: as if empty.
  }
  return { v: 1, e: {} };
}

/** The KV store of searches' phrase answers, for `cachedLookup`. */
export function sharedPhrases(host: Host, clock: () => number = Date.now): SharedPhrases {
  return {
    async read(phrases) {
      const id = phrasesId(phrases);
      const entry = (await readBucket(host, bucketOf(id))).e[id];
      if (!entry || clock() - entry.at >= SHARED_PHRASE_TTL_MS) return null;
      return new Map(phrases.map((p) => [p.key, entry.a[p.key] ?? null]));
    },
    async write(phrases, answers) {
      if (!phrases.every((p) => answers.has(p.key))) return;
      const id = phrasesId(phrases);
      const key = bucketOf(id);
      const now = clock();
      const bucket = await readBucket(host, key);
      const a: Record<string, PhraseAnswer> = {};
      for (const p of phrases) {
        const answer = answers.get(p.key);
        if (answer) a[p.key] = trimAnswer(p.key, answer);
      }
      const kept = Object.entries(bucket.e)
        .filter(([k, e]) => k !== id && e && now - e.at < SHARED_PHRASE_TTL_MS)
        .sort((x, y) => y[1].at - x[1].at)
        .slice(0, PHRASES_PER_BUCKET - 1);
      await host.kv.put(key, JSON.stringify({ v: 1, e: Object.fromEntries([...kept, [id, { at: now, a }]]) } satisfies PhraseBucket));
    },
  };
}

/** Whether every StashDB Scene is kept, so rows of no Scenes show too; so taken when the settings were never read (`settingsForViewer`). */
const allKeptForViewer = async (host: Host): Promise<boolean> => {
  const settings = await settingsForViewer(host);
  return !settings || stashDbAllKept(settings);
};

/** No StashDB key is saved to list from: words an app may show. `thePornDB`: its token is, beside StashDB's Scenes whose key was removed. */
export class NoCatalogueSource extends Error {
  constructor(thePornDB: boolean) {
    super(`Performers, Studios and Tags cannot be listed: this server has no StashDB key${thePornDB ? " any more" : " and no ThePornDB token"}. Ask the person who runs it to add ${thePornDB ? "it again" : "one"}.`);
    this.name = "NoCatalogueSource";
  }
}

/** The StashDB to read, from the saved key; tests hand one in. */
export async function stashdbOf(host: Host, given?: StashDB): Promise<StashDB> {
  if (given) return given;
  const key = await readApiKey(host);
  if (!key) throw new NoCatalogueSource((await readThePornDBKey(host)) !== null);
  return stashdbFor(host, key);
}

/** Names by id, from what lists already showed, else StashDB in one request. An id of no source (a bare name) is left out. */
export function nameLookup(host: Host, given?: StashDB): NameLookup {
  return async (kind, ids) => {
    const names = namesOf(host);
    // ThePornDB's ids are named by what kept Scenes said (`theporndb/keep.ts`), never by StashDB.
    const tpdb = ids.filter((id) => sourceOfId(id) === "theporndb" && !names.has(`${kind}:${id}`));
    if (tpdb.length > 0) for (const [id, name] of await thePornDBNames(host, kind, tpdb)) remember(host, kind, id, name);
    const missing = ids.filter((id) => !names.has(`${kind}:${id}`) && sourceOfId(id) === "stashdb");
    if (missing.length > 0) {
      // No key is needed for bare names alone: the client leaves them out unasked.
      const db = given ?? (missing.some(isStashDbId) ? await stashdbOf(host) : null);
      // `names` leaves unknown ids out, so ask one at a time to keep ids and names paired.
      const found = await Promise.all(missing.map(async (id) => [id, (await db?.names(kind, [id]))?.[0]] as const));
      for (const [id, name] of found) if (name) remember(host, kind, id, name);
    }
    return ids.flatMap((id) => {
      const name = names.get(`${kind}:${id}`);
      return name ? [name] : [];
    });
  };
}

/** The Ether facet each kind filters Scenes by (the kind's field keys). */
const FACET: Record<Kind, string> = { performer: "performers", studio: "studio", tag: "tags" };

/**
 * How long one answer keeps asking Ether for rows' counts it does not know, and how many Scenes
 * those counts may match in all: Ether's cost follows the matches (live 2026-11-22: 3,464 Scenes
 * 0.1–0.4 s, 15,667 and 18,318 together 4–7 s cold), and a host call cannot be cut short, so the
 * Scene cap keeps one large row from taking the answer past a second.
 */
export const EXACT_BUDGET_MS = 700;
export const EXACT_SCENES = 6000;

/** What a whole row may cost when it is the only one asked (a Tag's or Studio's own page): its list costs as much. */
const EXACT_SCENES_ONE = WALK_FROM;

/**
 * Scenes with each Studio or Tag, from the plugin's tally (`counts.ts`) or, while that is an
 * estimate, Ether's exact count of a small one (see above); or Performer, from StashDB's
 * `scene_count`. Null for a row whose count is not known (no tally yet). `sure[i]` says row i's
 * 0 means none: Ether counted it, or the tally saw at least `SURE_COVERAGE` of the library.
 */
async function counts(host: Host, kind: Kind, list: { name: string; scene_count?: number }[], scenesCap = EXACT_SCENES): Promise<{ n: (number | null)[]; sure: boolean[] }> {
  if (kind === "performer") return { n: list.map((p) => (typeof p.scene_count === "number" ? p.scene_count : null)), sure: list.map(() => true) };
  const field = FACET[kind];
  const tally = await readCounts(host, [field]).catch(() => null);
  if (!tally) return { n: list.map(() => null), sure: list.map(() => false) };
  if (tally.coverage >= 1) return { n: list.map((x) => tally.of(field, x.name)), sure: list.map(() => true) };
  const lib = await libraryOf(host, tally);
  const n: number[] = list.map((x) => valueEstimate(tally, lib, field, x.name));
  const sure = list.map(() => tally.coverage >= SURE_COVERAGE);
  const query = (i: number) => ({ facets: { [field]: [list[i]!.name] } });
  // Rows a walk would list keep the walk's estimate; the rest show Ether's count when known.
  const ask: number[] = [];
  for (let i = 0; i < list.length; i++) {
    if (n[i]! > WALK_FROM) continue;
    const known = await rememberedCount(host, query(i), lib);
    if (known.n !== undefined) {
      n[i] = known.n;
      sure[i] = true;
      continue;
    }
    if (known.guess !== undefined) n[i] = known.guess;
    ask.push(i);
  }
  // The cheapest first: Ether's cost follows the Scenes matched, and a 0 is nearly free.
  const order = ask.map((i) => [i, valueEstimate(tally, lib, field, list[i]!.name)] as const).sort((a, b) => a[1] - b[1]);
  const t0 = Date.now();
  let scenes = 0;
  for (const [i, estimate] of order) {
    if (Date.now() - t0 >= EXACT_BUDGET_MS || scenes + estimate > scenesCap) break;
    scenes += estimate;
    const got = await exactCount(host, query(i));
    if (got === null) continue;
    n[i] = got;
    sure[i] = true;
  }
  await saveExact(host);
  return { n, sure };
}

async function sceneCount(host: Host, kind: Kind, row: { name: string; scene_count?: number }): Promise<number> {
  return (await counts(host, kind, [row], EXACT_SCENES_ONE)).n[0] ?? 0;
}

/**
 * Scene and marker counts as criteria. StashDB cannot be asked either: a row's Scene count is
 * known once the page is read (`counts`), and the plugin has no markers, so every marker count is
 * 0. So a Scene-count test is checked on the page's rows (Kodi's add-on lists only rows with
 * Scenes), and the page is filled from the rows after them (`list-places.ts`). A row whose count is
 * not known yet is kept.
 */
/** The criteria without the Scene and marker counts, which `countTests` applies to each page here. */
function withoutCounts(criteria: Record<string, unknown>): Record<string, unknown> {
  const { scene_count: _s, marker_count: _m, ...rest } = criteria;
  return rest;
}

function countTests(criteria: Record<string, unknown>): { none: boolean; keep: (scenes: number) => boolean } {
  const test = (key: string, label: string) => {
    const c = criteria[key];
    if (!isSet(c)) return () => true;
    const ic = c as IntCriterion;
    if (typeof ic.value !== "number" && ic.modifier !== "IS_NULL" && ic.modifier !== "NOT_NULL") throw new UnsupportedFilter(label);
    return (n: number) => passes(ic, n);
  };
  const markers = test("marker_count", "number of markers");
  return { none: !markers(0), keep: test("scene_count", "number of Scenes") };
}

/**
 * A page's rows with their Scene counts, less any a Scene-count test leaves out, and (`hideEmpty`)
 * any the counts are sure have no Scene in this library.
 */
async function counted<T extends { name: string; scene_count?: number }>(host: Host, kind: Kind, list: T[], keep: (scenes: number) => boolean, hideEmpty = false): Promise<[T, number][]> {
  const { n, sure } = await counts(host, kind, list);
  return list
    .map((x, i) => [x, n[i] ?? null] as [T, number | null])
    .filter(([, c], i) => c === null || (keep(c) && !(hideEmpty && sure[i] && c === 0)))
    .map(([x, c]) => [x, c ?? 0]);
}

/** The first image Flutter can draw: StashDB marks SVGs (most Studio logos) with width -1. */
function rasterImage(images: { url: string; width: number }[] | undefined): string | undefined {
  return stashImageId(images?.find((i) => i.width !== -1)?.url);
}

type StudioImages = { id: string; images: { url: string; width: number }[] };

/** A Studio's SVG logo id, when StashDB has no raster image for it. */
const svgOnly = (s: StudioImages) => (rasterImage(s.images) ? undefined : stashImageId(s.images?.find((i) => i.width === -1)?.url));

/**
 * Logos not yet converted that one answer links, at most. Each costs one adapter call on first
 * view (an SVG download of up to 5 s, then Ether's rasteriser, bounded at 2 s), and StashFlow asks
 * for a whole grid at once: a list of 25 Studios has about three, but a network's page can list
 * dozens of sub-studios. The rest show no logo until a later answer links them; converted ones
 * are always linked.
 */
export const NEW_LOGOS_PER_ANSWER = 6;

/** Which Studios' SVG logos this answer links: converted ones, and a few new ones (see above). */
export type LogoChoice = (s: StudioImages) => boolean;

export async function chooseLogos(host: Host, studios: StudioImages[]): Promise<LogoChoice> {
  const linked = new Set<string>();
  let fresh = 0;
  for (const s of studios) {
    const svg = svgOnly(s);
    if (!svg || linked.has(svg)) continue;
    const state = await logoState(host, svg);
    if (state === "ready" || (state === "unknown" && fresh++ < NEW_LOGOS_PER_ANSWER)) linked.add(svg);
  }
  return (s) => linked.has(svgOnly(s) ?? "");
}

/** Every Studio an answer shows: each one, its parent and its sub-studios. */
const withRelatives = (list: StashStudio[]): StudioImages[] =>
  list.flatMap((s) => [s, ...(s.parent ? [s.parent] : []), ...(s.sub_studios?.studios ?? [])]);

/** `HAIR_COLOR` enum values as Stash's free text: "Blonde", "Middle eastern". */
const words = (v: string | null | undefined) => (v ? v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, " ") : null);

const BREASTS: Record<string, string> = { NATURAL: "Natural", FAKE: "Augmented" };

/** "34C-24-34", as Stash shows measurements; null when StashDB has none. */
function measurements(p: StashPerformer): string | null {
  const bust = p.band_size || p.cup_size ? `${p.band_size ?? ""}${p.cup_size ?? ""}` : "";
  const parts = [bust, p.waist_size ?? "", p.hip_size ?? ""].map(String);
  return parts.some((x) => x !== "") ? parts.join("-") : null;
}

const mods = (list: StashPerformer["tattoos"]) =>
  list && list.length > 0 ? list.map((m) => (m.description ? `${m.location}: ${m.description}` : m.location)).join("; ") : null;

/** "Studios: Brazzers (42), Vixen (12)", most Scenes first; null when StashDB lists none. */
export function studiosText(studios: StashPerformer["studios"]): string | null {
  if (!studios || studios.length === 0) return null;
  const list = [...studios].sort((a, b) => b.scene_count - a.scene_count || a.studio.name.localeCompare(b.studio.name));
  return `Studios: ${list.map((s) => `${s.studio.name} (${s.scene_count})`).join(", ")}`;
}

export function toStashPerformer(p: StashPerformer, sceneCount: number, favorite = false, rating: number | null = null) {
  return {
    __typename: "Performer",
    id: p.id,
    name: p.name,
    // StashDB's own times: Stash has these as `Time!`, and StashFlow fails on a null one.
    created_at: p.created ?? p.updated ?? null,
    updated_at: p.updated ?? p.created ?? null,
    disambiguation: p.disambiguation,
    alias_list: p.aliases,
    gender: p.gender,
    birthdate: p.birth_date,
    death_date: p.death_date,
    country: p.country,
    ethnicity: words(p.ethnicity),
    eye_color: words(p.eye_color),
    hair_color: words(p.hair_color),
    height_cm: p.height,
    weight: null,
    measurements: measurements(p),
    fake_tits: p.breast_type ? (BREASTS[p.breast_type] ?? null) : null,
    penis_length: null,
    circumcised: null,
    // Stash keeps a date here; StashDB knows only the year.
    career_start: p.career_start_year ? String(p.career_start_year) : null,
    career_end: p.career_end_year ? String(p.career_end_year) : null,
    tattoos: mods(p.tattoos),
    piercings: mods(p.piercings),
    // StashDB has no biography; a Performer's page shows the Studios they worked for here.
    details: studiosText(p.studios),
    url: p.urls[0]?.url ?? null,
    urls: p.urls.map((u) => u.url),
    image_path: imageLink("performer", p.id, rasterImage(p.images)),
    favorite,
    rating100: rating,
    tags: [],
    scene_count: sceneCount,
    image_count: 0,
    gallery_count: 0,
    group_count: 0,
  };
}

/**
 * A Studio's logo: its first raster image, straight from StashDB; else, when `logos` chooses it,
 * its SVG converted to PNG by Ether (`logoLink`); else none.
 */
function studioImage(s: StudioImages, logos: LogoChoice): string | null {
  const raster = rasterImage(s.images);
  if (raster) return imageLink("studio", s.id, raster);
  const svg = svgOnly(s);
  return svg && logos(s) ? logoLink(s.id, svg) : null;
}

/** A Studio's logo for Scene answers, remembered a day (null: StashDB has none to show). */
const sceneLogosOf = instanceMemory(() => new Map<string, { at: number; path: string | null }>());
export const SCENE_LOGO_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The logos of these Studios, for the Studio on a Scene's card and page (2026-11-23: StashFlow asks
 * `studio.image_path` there and got none). Studios not seen in the last day are read from StashDB
 * together (one host call), and an SVG-only logo is linked as on a Studio's page (`chooseLogos`).
 * A Studio whose read fails is left without a logo and asked again next time.
 */
export async function studioLogos(host: Host, db: StashDB, ids: string[], now = Date.now()): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const sceneLogos = sceneLogosOf(host);
  const ask = [...new Set(ids)].filter((id) => {
    const kept = sceneLogos.get(id);
    if (kept && now - kept.at < SCENE_LOGO_TTL_MS) {
      out.set(id, kept.path);
      return false;
    }
    return true;
  });
  if (ask.length === 0) return out;
  // One small request for all of them.
  const read: (StudioImages | null | undefined)[] = await db.studioImages(ask).catch(() => ask.map(() => undefined));
  const studios = read.filter((s): s is StudioImages => !!s);
  const logos = await chooseLogos(host, studios).catch(() => (() => false) as LogoChoice);
  ask.forEach((id, i) => {
    const s = read[i];
    if (s === undefined) return;
    const path = s ? studioImage(s, logos) : null;
    sceneLogos.set(id, { at: now, path });
    out.set(id, path);
  });
  if (sceneLogos.size > 5000) sceneLogos.clear();
  return out;
}

const studioRef = (s: StudioImages & { name: string }, logos: LogoChoice) => ({
  __typename: "Studio",
  id: s.id,
  name: s.name,
  image_path: studioImage(s, logos),
});

export function toStashStudio(s: StashStudio, sceneCount: number, favorite = false, rating: number | null = null, logos: LogoChoice = () => true) {
  return {
    ...studioRef(s, logos),
    created_at: s.created ?? s.updated ?? null,
    updated_at: s.updated ?? s.created ?? null,
    details: null,
    url: s.urls[0]?.url ?? null,
    urls: s.urls.map((u) => u.url),
    aliases: s.aliases ?? [],
    favorite,
    rating100: rating,
    scene_count: sceneCount,
    performer_count: s.performers.count,
    image_count: 0,
    gallery_count: 0,
    parent_studio: s.parent ? studioRef(s.parent, logos) : null,
    child_studios: (s.sub_studios?.studios ?? []).map((c) => studioRef(c, logos)),
  };
}

export function toStashTag(t: StashTag, sceneCount: number, favorite = false) {
  return {
    __typename: "Tag",
    id: t.id,
    name: t.name,
    aliases: t.aliases ?? [],
    description: t.description,
    created_at: t.created ?? t.updated ?? null,
    updated_at: t.updated ?? t.created ?? null,
    image_path: null,
    favorite,
    scene_count: sceneCount,
    performer_count: 0,
    image_count: 0,
    gallery_count: 0,
  };
}

/** The most one page may hold; Stash's `per_page: -1` ("all") is capped here too. */
export const MAX_DIRECTORY_PAGE = 200;

/**
 * Stash sort keys as StashDB's (2026-11-25: StashDB sorts Performers by name, birth and death
 * date, Scene count, career start, debut, last Scene, popularity and creation; nothing else).
 * Without a sort, Performers come most popular first and Studios and Tags by name. A Performer
 * sort StashDB does not have (height, weight, measurements, tag count…) is refused by name rather
 * than answered most popular first, which looked like a sort that did nothing; random, rating and
 * a Studio's or Tag's Scene count are answered before this (`rows`). Career length is refused as
 * Stash refuses it: no sort of Stash's (`performerSortOptions`, pkg/sqlite/performer.go, v0.32.1).
 */
function sortOf(kind: Kind, filter: FindFilter): { sort: string; direction: "ASC" | "DESC" } {
  const direction = filter.direction === "DESC" ? "DESC" : "ASC";
  const common: Record<string, string> = { name: "NAME", created_at: "CREATED_AT", updated_at: "UPDATED_AT" };
  const performer: Record<string, string> = {
    ...common, birthdate: "BIRTHDATE", death_date: "DEATHDATE", scenes_count: "SCENE_COUNT", career_start: "CAREER_START_YEAR",
    latest_scene: "LAST_SCENE", debut: "DEBUT", popularity: "POPULARITY",
    // Your rated Performers come first (`ratedFirst`); the rest, or all with none rated, most popular first.
    rating: "POPULARITY", rating100: "POPULARITY",
  };
  const asked = filter.sort ?? "";
  const sort = (kind === "performer" ? performer : common)[asked];
  if (sort) return { sort, direction };
  if (kind === "performer" && asked && !asked.startsWith("random")) throw new UnsupportedFilter(`sort Performers by ${sortInWords(asked)} (StashDB has no such sort)`, true);
  return kind === "performer" ? { sort: "POPULARITY", direction: "DESC" } : { sort: "NAME", direction: "ASC" };
}

/**
 * A sort StashDB answers with the unknown first (birth date, newest first): those left out, unless
 * the filter asks about the same thing itself. Career start puts them first too, but StashDB
 * ignores a career start criterion, so they cannot be left out.
 */
function knownForSort(kind: Kind, filter: FindFilter, criteria: Record<string, unknown>): Record<string, unknown> {
  if (kind !== "performer") return {};
  if (filter.sort === "birthdate" && !isSet(criteria.birthdate) && !isSet(criteria.age) && !isSet(criteria.birth_year)) return { birthdate: { value: "1900-01-01", modifier: "GREATER_THAN" } };
  return {};
}

/** What the asking Viewer has of their own for one kind: stars and (Performers, Studios) ratings. */
export interface Mine {
  starred: string[];
  ratings?: Record<string, number>;
}
const NONE: Mine = { starred: [] };

const ENUM = (v: string) => v.trim().toUpperCase().replace(/[\s-]+/g, "_");
const SIMPLE = ["EQUALS", "NOT_EQUALS", "GREATER_THAN", "LESS_THAN"];

/** A Stash int criterion as StashDB's, which has one value and no BETWEEN. */
function intInput(c: IntCriterion, what: string) {
  if (typeof c.value !== "number" || !SIMPLE.includes(c.modifier ?? "EQUALS")) throw new UnsupportedFilter(withModifier(what, c.modifier));
  return { value: c.value, modifier: c.modifier ?? "EQUALS" };
}

function textValue(c: StringCriterion, what: string, modifiers = ["EQUALS", "INCLUDES"]): string {
  if (!c.value?.trim() || !modifiers.includes(c.modifier ?? "EQUALS")) throw new UnsupportedFilter(withModifier(what, c.modifier));
  return c.value.trim();
}

/** Criteria StashDB has no way to ask, by Stash name, in StashFlow's words. */
const DIRECTORY_LABELS: Record<string, string> = {
  tags: "tags", groups: "groups", url: "URL", tag_count: "number of tags", scene_count: "number of Scenes",
  image_count: "number of images", gallery_count: "number of galleries", play_count: "play count", o_counter: "O-count",
  weight: "weight", penis_length: "penis length", details: "details", measurements: "measurements", circumcised: "circumcision",
  death_year: "year of death", is_missing: "missing data", stash_id_endpoint: "StashDB id", created_at: "date added",
  updated_at: "date updated", custom_fields: "custom fields", sort_name: "sort name", description: "description",
  performer_count: "number of Performers", studio_count: "number of Studios", group_count: "number of groups",
  marker_count: "number of markers", parent_count: "number of parent tags", child_count: "number of children",
  children: "child tags", organized: "organized",
};

/**
 * Stash Performer, Studio or Tag criteria as StashDB query input. Criteria answered from the
 * Viewer's own data (favourites, rating) are left to the caller; any other StashDB cannot ask
 * throws `UnsupportedFilter`.
 */
export function directoryCriteria(kind: Kind, criteria: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(criteria)) {
    if (!isSet(raw) || raw === false || asksNothing(raw)) continue;
    if (key === "filter_favorites" || key === "favorite" || key === "rating100") continue;
    // Checked on the rows themselves (`countTests`).
    if (key === "scene_count" || key === "marker_count") continue;
    const c = raw as IntCriterion & StringCriterion & DateCriterion;
    switch (`${kind}:${key}`) {
      case "performer:name":
      case "studio:name":
      case "tag:name":
        out.name = textValue(c, "name");
        break;
      // StashDB ignores `alias` (2026-11-25); `names` matches names and aliases by part.
      case "performer:aliases":
        out.names = textValue(c, "aliases");
        break;
      case "tag:aliases":
      case "studio:aliases":
        out.names = textValue(c, "aliases");
        break;
      case "performer:disambiguation":
        out.disambiguation = { value: textValue(c, "disambiguation", ["EQUALS", "NOT_EQUALS", "INCLUDES", "EXCLUDES"]), modifier: c.modifier ?? "EQUALS" };
        break;
      case "performer:gender": {
        const g = raw as { value?: unknown; value_list?: unknown[]; modifier?: string };
        const list = g.value_list ?? (typeof g.value === "string" ? [g.value] : []);
        if (list.length !== 1 || !["EQUALS", "INCLUDES"].includes(g.modifier ?? "EQUALS")) throw new UnsupportedFilter("more than one gender, or excluding one");
        out.gender = String(list[0]);
        break;
      }
      case "performer:country":
        out.country = { value: textValue(c, "country", ["EQUALS", "NOT_EQUALS", "INCLUDES", "EXCLUDES"]), modifier: c.modifier ?? "EQUALS" };
        break;
      case "performer:ethnicity":
        out.ethnicity = ENUM(textValue(c, "ethnicity", ["EQUALS"]));
        break;
      case "performer:eye_color":
      case "performer:hair_color":
        out[key] = { value: ENUM(textValue(c, key.replace("_", " "), ["EQUALS", "NOT_EQUALS"])), modifier: c.modifier ?? "EQUALS" };
        break;
      case "performer:fake_tits": {
        const v = textValue(c, "breast type", ["EQUALS", "NOT_EQUALS"]).toLowerCase();
        out.breast_type = { value: /natural|no/.test(v) ? "NATURAL" : "FAKE", modifier: c.modifier ?? "EQUALS" };
        break;
      }
      case "performer:height_cm":
        out.height = intInput(c, "height");
        break;
      case "performer:birth_year":
        out.birth_year = intInput(c, "birth year");
        break;
      case "performer:age":
        out.age = intInput(c, "age");
        break;
      case "performer:career_start":
      case "performer:career_end": {
        const year = Number(String(c.value ?? "").slice(0, 4));
        if (!year) throw new UnsupportedFilter(key.replace("_", " "));
        out[`${key}_year`] = intInput({ value: year, modifier: c.modifier }, key.replace("_", " "));
        break;
      }
      case "performer:birthdate":
      case "performer:death_date": {
        if (!c.value || !SIMPLE.includes(c.modifier ?? "EQUALS")) throw new UnsupportedFilter(withModifier(key.replace("_", " "), c.modifier));
        out[key === "birthdate" ? "birthdate" : "deathdate"] = { value: String(c.value).slice(0, 10), modifier: c.modifier ?? "EQUALS" };
        break;
      }
      case "performer:tattoos":
      case "performer:piercings": {
        if (c.modifier === "IS_NULL" || c.modifier === "NOT_NULL") out[key] = { modifier: c.modifier };
        else out[key] = { location: textValue(c, key), modifier: "INCLUDES" };
        break;
      }
      case "performer:studios": {
        const ids = idsOf(raw);
        if (ids.length !== 1) throw new UnsupportedFilter("more than one Studio");
        out.studio_id = ids[0];
        break;
      }
      case "studio:parents": {
        const ids = idsOf(raw);
        if (ids.length > 0) out.parent = { value: ids, modifier: "INCLUDES" };
        break;
      }
      case "performer:ignore_auto_tag":
      case "studio:ignore_auto_tag":
      case "tag:ignore_auto_tag":
        break;
      default:
        throw new UnsupportedFilter(DIRECTORY_LABELS[key] ?? key.replace(/_/g, " "));
    }
  }
  return out;
}

/** A Stash list query as StashDB's `PerformerQueryInput`, `StudioQueryInput` or `TagQueryInput`. */
export function directoryQuery(kind: Kind, filter: FindFilter, criteria: Record<string, unknown> = {}): DirectoryQuery {
  const perPage = filter.per_page ?? 25;
  const input: DirectoryQuery = {
    page: Math.max(1, filter.page ?? 1),
    per_page: Math.max(1, Math.min(MAX_DIRECTORY_PAGE, perPage < 0 ? MAX_DIRECTORY_PAGE : perPage || 25)),
    ...sortOf(kind, filter),
  };
  const q = filter.q?.trim();
  // `names` matches names and aliases by part ("riley" finds "Alex Riley").
  if (q) input.names = q;
  return { ...input, ...knownForSort(kind, filter, criteria), ...directoryCriteria(kind, criteria) };
}

/** Whether a Stash filter asks for favourites only (`filter_favorites` on Performers, `favorite` elsewhere). */
const favouritesOnly = (criteria: Record<string, unknown> | undefined) => criteria?.filter_favorites === true || criteria?.favorite === true;

const present = <T>(list: (T | null)[]): T[] => list.flatMap((x) => (x === null ? [] : [x]));

/** At most this many of a Viewer's own rows are read at once, to search, filter or sort them. */
const MAX_OWN_SEARCH = 500;

/**
 * Whether a row is in a searched or filtered list: its name or an alias holds the search (`q`,
 * lowercase), as StashDB's search matches, and it passes `keep`.
 */
const searchedAndKept =
  <T extends { name: string; aliases?: string[] }>(q: string | undefined, keep: ((row: T) => boolean) | undefined) =>
  (row: T): boolean =>
    (!q || [row.name, ...(row.aliases ?? [])].some((n) => n.toLowerCase().includes(q))) && (!keep || keep(row));

const FILTERED_BATCH_SIZE = 100;
/** The most StashDB pages one answer reads to fill a page, and how long it goes on. */
const MOST_BATCHES = 40;
const FILL_BUDGET_MS = 8000;

/** What a list leaves out of the rows StashDB answers. */
interface Fill<T> {
  /** The rows of a StashDB page the list shows. */
  batch: (list: T[]) => Promise<T[]> | T[];
  /** Those of the Viewer's own rows (Favourites, rated) it shows. */
  asked?: (list: T[]) => Promise<T[]> | T[];
  /** The rows left out all come first (fewest Scenes first, those with none left out): where they end is looked for. */
  leftOutFirst?: (row: T) => boolean;
  /** What `batch` depends on besides the query, for the list's places (`list-places.ts`). */
  keyParts: unknown;
  maxBatches?: number;
  deadlineMs?: number;
}

const lookupDeadline = () => Date.now() + FILL_BUDGET_MS;

const limitsOf = <T>(fill?: Fill<T>) => ({ most: fill?.maxBatches ?? MOST_BATCHES, deadlineMs: fill?.deadlineMs ?? lookupDeadline() });

/** StashDB's list for a query, its page and size aside, as a source of batches. */
function stashDbBatches<T>(base: DirectoryQuery, page: (input: DirectoryQuery) => Promise<{ count: number; list: T[] }>, keep: (rows: T[]) => T[] | Promise<T[]>, fill?: Fill<T>): ListSource<T, T> {
  return {
    size: FILTERED_BATCH_SIZE,
    read: async (n) => {
      const got = await page({ ...base, page: n, per_page: FILTERED_BATCH_SIZE });
      return { rows: got.list, total: got.count };
    },
    keep,
    ...limitsOf(fill),
    ...(fill?.leftOutFirst ? { leftOutFirst: fill.leftOutFirst } : {}),
  };
}

/** Rows named one by one (ids, or names), read a page's worth at a time, those that are gone left out. */
function namedBatches<T>(names: string[], size: number, read: (names: string[]) => Promise<(T | null)[]>, shows: (rows: T[]) => T[] | Promise<T[]> = (rows) => rows): ListSource<T | null, T> {
  return {
    size,
    read: async (n) => ({ rows: await read(names.slice((n - 1) * size, n * size)), total: names.length }),
    keep: (rows) => shows(present(rows)),
    most: MOST_BATCHES,
    deadlineMs: lookupDeadline(),
  };
}

/** A page of StashDB's list less the rows `fill` leaves out, filled to its end (`list-places.ts`). */
function filledPage<T>(host: Host, kind: Kind, query: DirectoryQuery, page: (input: DirectoryQuery) => Promise<{ count: number; list: T[] }>, fill: Fill<T>): Promise<ListPage<T>> {
  const { page: n, per_page, ...asked } = query;
  return rowsFrom(host, JSON.stringify(["filled", kind, asked, fill.keyParts]), stashDbBatches(query, page, fill.batch, fill), (n - 1) * per_page, per_page);
}

/**
 * A page of the Viewer's own rows (starred, or rated as asked), each read from StashDB by id: one
 * StashDB request a row (`findPerformer`, `findStudio`, `findTag`), which Ether sends six at a
 * time (`FETCH_PER_ORIGIN`, `http-many.ts`). So a page reads its own rows only, unless the list
 * is searched, filtered (`keep`) or sorted (`order`): that needs every row, and reads at most
 * `MAX_OWN_SEARCH` (some 84 rounds of six for one answer).
 *
 * Past that many rows (#203): a sort alone is not applied, and every row is listed in the order
 * given (newest star first, or best rated first), with the count of them all. A search or a
 * criterion matches names and aliases, as StashDB's would, within the first `MAX_OWN_SEARCH`
 * only, and its count is of what it found there: the user guide says so, a list having nowhere to.
 */
async function ownPage<T extends { id: string; name: string; aliases?: string[] }>(
  host: Host,
  kind: Kind,
  ids: string[],
  filter: FindFilter,
  read: (id: string) => Promise<T | null>,
  keep?: (row: T) => boolean,
  order?: (rows: T[]) => Promise<T[]>,
  fill?: Fill<T>,
): Promise<ListPage<T>> {
  const { page, per_page } = directoryQuery("tag", { ...filter, q: null });
  const q = filter.q?.trim().toLowerCase();
  if (!q && !keep && (!order || ids.length > MAX_OWN_SEARCH)) {
    return rowsFrom(host, JSON.stringify(["own", kind, ids, per_page, fill?.keyParts]), namedBatches(ids, per_page, (some) => Promise.all(some.map(read)), fill?.asked), (page - 1) * per_page, per_page);
  }
  const all = present(await Promise.all(ids.slice(0, MAX_OWN_SEARCH).map(read)));
  const matching = all.filter(searchedAndKept(q, keep));
  const found = fill?.asked ? await fill.asked(matching) : matching;
  const hits = order ? await order(found) : found;
  return { count: hits.length, list: hits.slice((page - 1) * per_page, page * per_page) };
}

/** Random Performers come from this many of the most popular: well-known ones, not empty entries. */
export const RANDOM_POOL = 5000;

/** Rows a random page reads at least while some are left out. */
const RANDOM_BATCH = 25;

/**
 * A page in random order (2026-11-23). StashDB cannot sort at random, and its usual order would
 * make StashFlow's random button (one row, page 1) open the most popular Performer every time: so a
 * random page of the usual order (Performers: among the `RANDOM_POOL` most popular), shuffled.
 * The same `random_<seed>` gives the same page, so a list's pages stay put while scrolled.
 *
 * The list's pages take StashDB's pages in a seeded order that uses each once, so no row shows on
 * two pages of the list. A page past the pool is empty.
 */
async function randomPage<T>(
  host: Host,
  kind: Kind,
  filter: FindFilter,
  criteria: Record<string, unknown>,
  page: (input: DirectoryQuery) => Promise<{ count: number; list: T[] }>,
  fill?: Fill<T>,
): Promise<ListPage<T>> {
  const usual = directoryQuery(kind, { ...filter, sort: null }, criteria);
  const seed = randomSeed(filter.sort ?? "");
  const probe = await page({ ...usual, page: 1, per_page: 1 });
  const pool = kind === "performer" ? Math.min(probe.count, RANDOM_POOL) : probe.count;
  // With rows left out, a StashFlow page of one would mostly be none: at least `RANDOM_BATCH` are read.
  const size = fill ? Math.max(RANDOM_BATCH, usual.per_page) : usual.per_page;
  const batch = async (n: number): Promise<T[]> => {
    const { at, shuffle } = randomBatch(seed, pool / size, n);
    return at === null ? [] : shuffle((await page({ ...usual, page: at, per_page: size })).list);
  };
  if (!fill) return { count: pool, list: await batch(usual.page) };
  const { page: n, per_page, ...asked } = usual;
  const source: ListSource<T, T> = {
    size,
    read: async (b) => ({ rows: await batch(b), total: pool }),
    keep: fill.batch,
    ...limitsOf(fill),
  };
  return rowsFrom(host, JSON.stringify(["random", kind, asked, fill.keyParts, seed, size]), source, (n - 1) * per_page, per_page);
}

/**
 * A list sorted by the Viewer's rating (2026-11-23): their rated rows first, best first (worst
 * first when ascending), then everything else in StashDB's usual order (Performers most popular
 * first, Studios by name), as Stash lists unrated rows after rated ones: StashDB cannot sort by a
 * Viewer's rating. Under a criterion or a search,
 * the rated rows that match it, then StashDB's usual order for it (#157).
 *
 * Both parts are filled lists (`list-places.ts`): a rated row that is gone, or a StashDB row that is
 * rated or left out (`fill`), leaves no gap and shows no row twice.
 */
async function ratedFirst<T extends { id: string; name: string; aliases?: string[] }>(
  host: Host,
  filter: FindFilter,
  ratings: Record<string, number>,
  read: (id: string) => Promise<T | null>,
  page: (input: DirectoryQuery) => Promise<{ count: number; list: T[] }>,
  kind: Kind,
  asked: Record<string, unknown>,
  keep?: (row: T) => boolean,
  fill?: Fill<T>,
): Promise<ListPage<T>> {
  const sign = filter.direction === "ASC" ? 1 : -1;
  const all = Object.keys(ratings).sort((a, b) => sign * (ratings[a]! - ratings[b]!) || (a < b ? -1 : 1));
  const { page: n, per_page: limit } = directoryQuery(kind, { ...filter, sort: null, q: null });
  const start = (n - 1) * limit;
  // Under a criterion, a Scene count or a search, only the rated rows that match it come first: each
  // is read and checked here, as Favourites only checks them (#157).
  const q = filter.q?.trim().toLowerCase();
  let firsts: T[];
  let ratedCount: number;
  /** The rows that come first, left out of the rest. */
  let first = all;
  if (q || keep || fill?.asked) {
    const matching = present(await Promise.all(all.slice(0, MAX_OWN_SEARCH).map(read))).filter(searchedAndKept(q, keep));
    const rated = fill?.asked ? await fill.asked(matching) : matching;
    firsts = rated.slice(start, start + limit);
    ratedCount = rated.length;
    first = rated.map((r) => r.id);
  } else {
    const list = JSON.stringify(["rated", kind, all, limit]);
    const got = start < all.length ? await rowsFrom(host, list, namedBatches(all, limit, (ids) => Promise.all(ids.map(read))), start, limit) : null;
    firsts = got?.list ?? [];
    ratedCount = got?.count ?? (await knownCount(host, list, all.length, limit));
  }
  const usual = directoryQuery(kind, { ...filter, sort: null });
  const { page: _page, per_page: _size, ...query } = usual;
  const skip = new Set(first);
  const notRated = async (rows: T[]) => (fill ? await fill.batch(rows) : rows).filter((r) => !skip.has(r.id));
  const rest = await rowsFrom(host, JSON.stringify(["after rated", kind, query, asked, fill?.keyParts, [...first].sort()]), stashDbBatches(usual, page, notRated, fill), Math.max(0, start - ratedCount), limit - firsts.length);
  return { ...rest, count: ratedCount + rest.count, list: [...firsts, ...rest.list] };
}

/**
 * A Studio or Tag list by Scene count (2026-11-23). StashDB sorts these only by name or date, so
 * it cannot answer "Scene count" itself. The plugin's tally (`counts.ts`) has every name with its
 * Scenes: the page is cut from it (most first unless asked ascending), then read from StashDB by
 * name in one request. A search narrows by name, not aliases. Null when nothing is counted yet.
 */
async function byScenes<T extends { name: string }>(
  host: Host,
  kind: "studio" | "tag",
  filter: FindFilter,
  named: (names: string[]) => Promise<(T | null)[]>,
  keep: (scenes: number) => boolean,
  fill?: Fill<T>,
): Promise<ListPage<T> | null> {
  const field = FACET[kind];
  const tally = await readCounts(host, [field]).catch(() => null);
  if (!tally) return null;
  const q = filter.q?.trim().toLowerCase();
  const sign = filter.direction === "ASC" ? 1 : -1;
  const all = tally
    .keys(field)
    .filter((name) => !q || name.toLowerCase().includes(q))
    .map((name) => [name, tally.of(field, name)] as const)
    // Counts that are estimates are checked on the rows themselves (`fill`).
    .filter(([, n]) => n > 0 && (tally.coverage < 1 || keep(n)))
    .sort((a, b) => sign * (a[1] - b[1]) || a[0].localeCompare(b[0]));
  const { page, per_page } = directoryQuery(kind, { ...filter, q: null, sort: null });
  const names = all.map(([name]) => name);
  return rowsFrom(host, JSON.stringify(["by scenes", kind, q ?? "", sign, per_page, fill?.keyParts, tally.scenes, names.length, names[0], names[names.length - 1]]), namedBatches(names, per_page, named, fill?.batch), (page - 1) * per_page, per_page);
}

/** Performer criteria StashDB's `queryPerformers` accepts and ignores, measured 2026-11-25. */
const IGNORED_BY_STASHDB: [string, string][] = [
  ["hair_color", "hair colour"], ["eye_color", "eye colour"], ["height", "height"], ["breast_type", "breast type"],
  ["cup_size", "cup size"], ["band_size", "band size"], ["waist_size", "waist size"], ["hip_size", "hip size"],
  ["career_start_year", "career start"], ["career_end_year", "career end"], ["tattoos", "tattoos"], ["piercings", "piercings"],
];

/**
 * A StashDB list whose criterion names a value StashDB does not have ("dark blonde" as a hair
 * colour, "a" as an ethnicity) answers that plainly, not with StashDB's enum error.
 */
function notAValue<T>(page: (input: DirectoryQuery) => Promise<T>): (input: DirectoryQuery) => Promise<T> {
  return (input) =>
    page(input).catch((caught: unknown) => {
      const m = /([A-Z0-9_]+) is not a valid ([A-Za-z]+?)(?:Filter)?Enum/.exec(caught instanceof Error ? caught.message : String(caught));
      if (!m) throw caught;
      const what = m[2]!.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace("color", "colour");
      throw new UnsupportedFilter(`"${m[1]!.toLowerCase().replace(/_/g, " ")}" as ${/^[aeiou]/.test(what) ? "an" : "a"} ${what} (StashDB has no such value)`);
    });
}

/**
 * The rows a list shows: the Viewer's own (favourites only, or a rating criterion) when asked,
 * else a StashDB page. Own rows come in the asked sort when the plugin can apply it
 * (`LOCAL_SORTS`), else newest star first, or best rated first.
 */
async function rows<T extends SortableRow>(
  host: Host,
  kind: Kind,
  filter: FindFilter,
  criteria: Record<string, unknown>,
  mine: Mine,
  read: (id: string) => Promise<T | null>,
  page: (input: DirectoryQuery) => Promise<{ count: number; list: T[] }>,
  bySceneCount?: () => Promise<ListPage<T> | null>,
  fill?: Fill<T>,
  /** What `page` asks StashDB besides the query (the one gender shown). */
  fixed: Record<string, unknown> = {},
): Promise<ListPage<T>> {
  const rating = criteria.rating100 as IntCriterion | undefined;
  const own = favouritesOnly(criteria) || isSet(rating);
  // StashDB takes these Performer criteria in its query and ignores them (2026-11-25: 70,441
  // Performers whatever the value, as with none), so its own lists refuse them rather than show
  // everyone; favourites and rated rows are checked here and take them.
  if (!own && kind === "performer") {
    const asked = directoryCriteria(kind, criteria);
    for (const [k, what] of IGNORED_BY_STASHDB) {
      if (k in asked) throw new UnsupportedFilter(`${what} (StashDB does not filter its Performers by it; available on your favourites)`);
    }
  }
  page = notAValue(page);
  if (!own && filter.sort === "scenes_count" && bySceneCount && Object.keys(directoryCriteria(kind, criteria)).length === 0) {
    const got = await bySceneCount();
    if (got) return got;
  }
  if (!own && (filter.sort === "rating" || filter.sort === "rating100") && Object.keys(mine.ratings ?? {}).length > 0) {
    const asked = directoryCriteria(kind, criteria);
    const match = Object.keys(asked).length > 0 ? checkedHere<T>(asked) : undefined;
    // A criterion only StashDB can check (a Performer's Studio): the rated rows cannot be told to
    // pass it here, so the list keeps StashDB's own order rather than put them first.
    if (match !== null) return ratedFirst(host, filter, mine.ratings!, read, (input) => page({ ...input, ...asked }), kind, { ...fixed, ...asked }, match, fill);
  }
  if (!own && (filter.sort ?? "").startsWith("random")) {
    return randomPage(host, kind, filter, criteria, page, fill);
  }
  const order = LOCAL_SORTS.has(filter.sort ?? "") ? (list: T[]) => sortRows(host, kind, list, filter, mine) : undefined;
  // A Studio's or Tag's Scene count, which StashDB lacks, with a criterion or search the shortcut
  // above cannot take (#155): every row StashDB lists, sorted here.
  if (!own && order && kind !== "performer" && filter.sort === "scenes_count") return sortedHere(kind, filter, criteria, page, order);
  if (!own) {
    const queryInput = directoryQuery(kind, filter, criteria);
    return fill ? filledPage(host, kind, queryInput, page, fill) : page(queryInput);
  }
  // StashDB cannot be asked to search within given ids, so its criteria are checked here, on
  // the rows StashDB returned for each id (the same fields its own search reads).
  const other = directoryCriteria(kind, criteria);
  const keep = Object.keys(other).length > 0 ? localMatch(other) : undefined;
  let ids = favouritesOnly(criteria) ? [...mine.starred].reverse() : undefined;
  if (isSet(rating)) {
    const ratings = mine.ratings ?? {};
    if (passes(rating!, null)) throw new UnsupportedFilter("your rating matching ones you haven't rated");
    const rated = Object.keys(ratings).filter((id) => passes(rating!, ratings[id]!)).sort((a, b) => ratings[b]! - ratings[a]!);
    ids = ids ? ids.filter((id) => rated.includes(id)) : rated;
  }
  return ownPage(host, kind, ids ?? [], filter, read, keep as ((row: T) => boolean) | undefined, order, fill);
}

/** What the plugin can sort rows it holds by (#155): StashFlow's keys. */
const LOCAL_SORTS = new Set(["name", "created_at", "updated_at", "scenes_count", "rating", "rating100", "birthdate", "death_date", "career_start"]);

/** A Performer, Studio or Tag row, with the values `sortRows` reads where it has them. */
type SortableRow = { id: string; name: string; aliases?: string[]; created?: string; updated?: string; birth_date?: string | null; death_date?: string | null; career_start_year?: number | null };

/**
 * Rows in the asked sort (`LOCAL_SORTS`): a Viewer's own rows, or StashDB's for a sort it lacks.
 * Rows without the value go last either way, as Stash lists them; ties by name. Your rating
 * sorts your rated rows, the rest after them.
 */
async function sortRows<T extends SortableRow>(host: Host, kind: Kind, list: T[], filter: FindFilter, mine: Mine): Promise<T[]> {
  const key = filter.sort ?? "";
  const sign = filter.direction === "DESC" ? -1 : 1;
  const scenes = key === "scenes_count" ? (await counts(host, kind, list)).n : [];
  const valueOf = (r: T, i: number): string | number | null => {
    switch (key) {
      case "name": return r.name;
      case "created_at": return r.created ?? null;
      case "updated_at": return r.updated ?? null;
      case "scenes_count": return scenes[i] ?? null;
      case "rating":
      case "rating100": return mine.ratings?.[r.id] ?? null;
      case "birthdate": return r.birth_date ?? null;
      case "death_date": return r.death_date ?? null;
      case "career_start": return r.career_start_year ?? null;
      default: return null;
    }
  };
  const byName = (a: T, b: T) => a.name.localeCompare(b.name, "en", { sensitivity: "base" });
  return list
    .map((r, i) => [r, valueOf(r, i)] as const)
    .sort(([a, x], [b, y]) => {
      if (x === null || y === null) return x === y ? byName(a, b) : x === null ? 1 : -1;
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en", { sensitivity: "base" });
      return sign * c || byName(a, b);
    })
    .map(([r]) => r);
}

/**
 * Every row StashDB lists for these criteria, sorted here (`sortRows`): at most `MAX_OWN_SEARCH`,
 * read a page of 100 at a time; a longer list is refused, naming the sort, rather than answered
 * in another order.
 */
async function sortedHere<T>(kind: Kind, filter: FindFilter, criteria: Record<string, unknown>, page: (input: DirectoryQuery) => Promise<{ count: number; list: T[] }>, order: (list: T[]) => Promise<T[]>): Promise<{ count: number; list: T[] }> {
  const all: T[] = [];
  for (let n = 1; ; n++) {
    const got = await page(directoryQuery(kind, { ...filter, sort: null, page: n, per_page: 100 }, criteria));
    if (got.count > MAX_OWN_SEARCH) {
      throw new UnsupportedFilter(`sort by number of scenes with a filter or search matching more than ${MAX_OWN_SEARCH} ${kind === "studio" ? "Studios" : kind === "tag" ? "Tags" : "Performers"}; narrow it first`, true);
    }
    all.push(...got.list);
    if (got.list.length < 100 || all.length >= got.count) break;
  }
  const sorted = await order(all);
  const { page: p, per_page } = directoryQuery(kind, { ...filter, q: null, sort: null });
  return { count: sorted.length, list: sorted.slice((p - 1) * per_page, p * per_page) };
}

const lower = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : "");

/** A StashDB string criterion (`{value, modifier}`) tested on one value. */
function textTest(c: { value?: unknown; modifier?: string }, actual: string | null | undefined): boolean {
  const a = lower(actual);
  const v = lower(c.value);
  switch (c.modifier ?? "EQUALS") {
    case "EQUALS":
      return a === v;
    case "NOT_EQUALS":
      return a !== v;
    case "INCLUDES":
      return a.includes(v);
    case "EXCLUDES":
      return !a.includes(v);
    case "IS_NULL":
      return !actual;
    case "NOT_NULL":
      return !!actual;
    default:
      return false;
  }
}

/** Whole years between a `YYYY-MM-DD` birth date and today, as StashDB's age filter counts. */
function ageOf(birth: string | null | undefined): number | null {
  const m = birth ? /^(\d{4})-(\d{2})-(\d{2})/.exec(birth) : null;
  if (!m) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - Number(m[1]);
  if (now.getUTCMonth() + 1 < Number(m[2]) || (now.getUTCMonth() + 1 === Number(m[2]) && now.getUTCDate() < Number(m[3]))) age--;
  return age;
}

/** A date criterion on `YYYY-MM-DD` strings, which compare in order. */
function dateTest(c: { value?: unknown; modifier?: string }, actual: string | null | undefined): boolean {
  if (!actual) return false;
  const a = actual.slice(0, 10);
  const v = String(c.value ?? "");
  switch (c.modifier ?? "EQUALS") {
    case "EQUALS":
      return a === v;
    case "NOT_EQUALS":
      return a !== v;
    case "GREATER_THAN":
      return a > v;
    case "LESS_THAN":
      return a < v;
    default:
      return false;
  }
}

const modList = (list: unknown): { location: string; description: string | null }[] => (Array.isArray(list) ? list : []);

/** `localMatch`, or null when a criterion can be checked only by StashDB. */
function checkedHere<T>(asked: Record<string, unknown>): ((row: T) => boolean) | null {
  try {
    return localMatch(asked) as unknown as (row: T) => boolean;
  } catch (caught) {
    if (caught instanceof UnsupportedFilter) return null;
    throw caught;
  }
}

/**
 * StashDB query input (as `directoryCriteria` builds it) as a test on one StashDB row, for lists
 * StashDB cannot search: the Viewer's favourites and rated rows. Every criterion must pass.
 */
export function localMatch(input: Record<string, unknown>): (row: StashPerformer | StashStudio | StashTag) => boolean {
  const tests = Object.entries(input).map(([key, c]): ((row: Record<string, any>) => boolean) => {
    const crit = c as { value?: unknown; modifier?: string; location?: string };
    switch (key) {
      case "name":
        return (r) => lower(r.name).includes(lower(c));
      case "alias":
        return (r) => (r.aliases ?? []).some((a: string) => lower(a).includes(lower(c)));
      case "names":
        return (r) => [r.name, ...(r.aliases ?? [])].some((a: string) => lower(a).includes(lower(c)));
      case "disambiguation":
      case "country":
        return (r) => textTest(crit, r[key]);
      case "gender":
      case "ethnicity":
        return (r) => r[key] === c;
      case "eye_color":
      case "hair_color":
      case "breast_type":
        return (r) => textTest(crit, r[key]);
      case "height":
        return (r) => passes(crit as IntCriterion, r.height ?? null);
      case "birth_year":
        return (r) => passes(crit as IntCriterion, r.birth_date ? Number(String(r.birth_date).slice(0, 4)) : null);
      case "age":
        return (r) => passes(crit as IntCriterion, ageOf(r.birth_date));
      case "career_start_year":
      case "career_end_year":
        return (r) => passes(crit as IntCriterion, r[key] ?? null);
      case "birthdate":
        return (r) => dateTest(crit, r.birth_date);
      case "deathdate":
        return (r) => dateTest(crit, r.death_date);
      case "tattoos":
      case "piercings": {
        if (crit.modifier === "IS_NULL") return (r) => modList(r[key]).length === 0;
        if (crit.modifier === "NOT_NULL") return (r) => modList(r[key]).length > 0;
        const want = lower(crit.location);
        return (r) => modList(r[key]).some((m) => lower(m.location).includes(want) || lower(m.description).includes(want));
      }
      case "parent": {
        const ids = (crit.value as string[] | undefined) ?? [];
        return (r) => ids.includes(r.parent?.id);
      }
      default:
        // `studio_id`: a Performer's Studios are not read for a list; checking them would cost a
        // StashDB request per row.
        throw new UnsupportedFilter("a Studio together with favourites or your rating");
    }
  });
  return (row) => tests.every((t) => t(row as Record<string, any>));
}

/**
 * StashFlow's Performers screen, queried live from StashDB and limited to the genders the Performers
 * screens list (`readFilters`) unless the screen asks for a gender itself, and except for the
 * Viewer's own (starred, rated) rows. One gender is StashDB's own filter, exact; several are
 * checked across pages here so StashFlow receives a full page.
 *
 * On non-whole StashDB Scopes, Performers with no held Scene stay visible as long as
 * `scene_count > 0` (unless `scene_count` is filtered explicitly). With both keys saved, name
 * searches also ask ThePornDB live within `answerBy`, appending ThePornDB-only Performers after
 * StashDB's.
 */
export async function findPerformers(host: Host, db: StashDB, filter: FindFilter, criteria: Record<string, unknown> = {}, mine: Mine = NONE, shown: string[] = [], answerBy?: number) {
  const limited = shown.length > 0 && !isSet(criteria.gender);
  const tests = countTests(criteria);
  if (tests.none) return { __typename: "FindPerformersResultType", count: 0, performers: [] };
  const allKept = await allKeptForViewer(host);
  const own = favouritesOnly(criteria) || isSet(criteria.rating100);
  const perPage = Math.max(1, Math.min(MAX_DIRECTORY_PAGE, (filter.per_page ?? 25) < 0 ? MAX_DIRECTORY_PAGE : filter.per_page || 25));
  const multiGender = limited && shown.length > 1;
  const hideZero = !allKept && !isSet(criteria.scene_count);
  const hasCountTest = isSet(criteria.scene_count);
  const keepPerformer = (p: StashPerformer) =>
    (!multiGender || (!!p.gender && shown.includes(p.gender))) &&
    (!hideZero || p.scene_count > 0) &&
    (!hasCountTest || tests.keep(p.scene_count));
  const postFilter = !own && (multiGender || hideZero || hasCountTest);
  const deadlineMs = answerBy ? Math.min(answerBy - 500, lookupDeadline()) : lookupDeadline();
  const fixed = limited && shown.length === 1 ? { gender: shown[0] } : {};
  const query = (input: DirectoryQuery) => db.performers({ ...input, ...fixed }).then((r) => ({ count: r.count, list: r.performers }));
  const fill: Fill<StashPerformer> | undefined = postFilter || hasCountTest
    ? {
        batch: (batch) => batch.filter(keepPerformer),
        ...(hasCountTest ? { asked: (batch: StashPerformer[]) => batch.filter((p) => tests.keep(p.scene_count)) } : {}),
        // By Scenes alone: a gender not shown is left out all through the list.
        ...(filter.sort === "scenes_count" && filter.direction !== "DESC" && (hideZero || (hasCountTest && (criteria.scene_count as IntCriterion).modifier === "GREATER_THAN"))
          ? { leftOutFirst: (p: StashPerformer) => (hideZero ? p.scene_count === 0 : !tests.keep(p.scene_count)) }
          : {}),
        keyParts: [limited ? shown : null, hideZero, criteria.scene_count ?? null],
        deadlineMs,
      }
    : undefined;
  const { count, list } = answeredPage(await rows(host, "performer", filter, criteria, mine, (id) => ownRow(host, "performer", id, (own) => db.performer(own), performerOf), query, undefined, fill, fixed));
  for (const p of list) remember(host, "performer", p.id, p.name);
  const page: [StashPerformer, number][] = postFilter ? list.map((p) => [p, p.scene_count]) : await counted(host, "performer", list, tests.keep);
  const performers = page.map(([p, n]) => toStashPerformer(p, n, mine.starred.includes(p.id), mine.ratings?.[p.id] ?? null));
  // With both keys saved, a name search appends ThePornDB-only Performers after StashDB's.
  if (!own && tests.keep(0) && (await readThePornDBKey(host).catch(() => null)) !== null) {
    const { extraCount, extras } = await thePornDBPerformerExtras(host, {
      filter: { ...filter, per_page: perPage },
      criteria,
      starred: mine.starred,
      shown,
      stashCount: count,
      // The first 100 of the search tell a ThePornDB Performer StashDB has, whichever page is shown.
      stashPerformers: async () => (count <= list.length ? list : (await query(directoryQuery("performer", { ...filter, sort: null, page: 1, per_page: FILTERED_BATCH_SIZE }, criteria))).list),
      answerBy,
    });
    if (extraCount > 0 || extras.length > 0) {
      return { __typename: "FindPerformersResultType", count: count + extraCount, performers: [...performers, ...extras] };
    }
  }
  return { __typename: "FindPerformersResultType", count, performers };
}

export async function findStudios(host: Host, db: StashDB, filter: FindFilter, criteria: Record<string, unknown> = {}, mine: Mine = NONE, kodi = false) {
  const allKept = await allKeptForViewer(host);
  const effectiveCriteria = kodi && !allKept ? { ...criteria, scene_count: undefined } : criteria;
  const tests = countTests(effectiveCriteria);
  if (tests.none) return { __typename: "FindStudiosResultType", count: 0, studios: [] };
  const postFilter = isSet(effectiveCriteria.scene_count);
  const keptCounts = new Map<string, number>();
  const withScenes = async (batch: StashStudio[]) => {
    const kept = await counted(host, "studio", batch, tests.keep);
    for (const [s, n] of kept) keptCounts.set(s.id, n);
    return kept.map(([s]) => s);
  };
  const fill: Fill<StashStudio> | undefined = postFilter
    ? { batch: withScenes, asked: withScenes, keyParts: [effectiveCriteria.scene_count], maxBatches: 10 }
    : undefined;
  const { count, list } = answeredPage(await rows(host, "studio", filter, criteria, mine, (id) => ownRow(host, "studio", id, (own) => db.studio(own), studioOf), (input) => db.studios(input).then((r) => ({ count: r.count, list: r.studios })), () =>
    byScenes(host, "studio", filter, (names) => db.studiosNamed(names), tests.keep, fill),
    fill,
  ));
  for (const s of list) remember(host, "studio", s.id, s.name);
  const page: [StashStudio, number][] = postFilter && list.every((s) => keptCounts.has(s.id))
    ? list.map((s) => [s, keptCounts.get(s.id)!])
    : await counted(host, "studio", list, tests.keep);
  const logos = await chooseLogos(host, withRelatives(page.map(([s]) => s)));
  return { __typename: "FindStudiosResultType", count, studios: page.map(([s, n]) => toStashStudio(s, n, mine.starred.includes(s.id), mine.ratings?.[s.id] ?? null, logos)) };
}

export async function findTags(host: Host, db: StashDB, filter: FindFilter, criteria: Record<string, unknown> = {}, mine: Mine = NONE, kodi = false) {
  const allKept = await allKeptForViewer(host);
  const effectiveCriteria = kodi && !allKept ? { ...criteria, scene_count: undefined } : criteria;
  const tests = countTests(effectiveCriteria);
  if (tests.none) return { __typename: "FindTagsResultType", count: 0, tags: [] };
  const postFilter = allKept || isSet(effectiveCriteria.scene_count);
  const keptCounts = new Map<string, number>();
  const withScenes = async (batch: StashTag[]) => {
    const kept = await counted(host, "tag", batch, tests.keep, allKept);
    for (const [t, n] of kept) keptCounts.set(t.id, n);
    return kept.map(([t]) => t);
  };
  const fill: Fill<StashTag> | undefined = postFilter
    ? { batch: withScenes, asked: withScenes, keyParts: [allKept, effectiveCriteria.scene_count ?? null], maxBatches: 10 }
    : undefined;
  const { count, list } = answeredPage(await rows(host, "tag", filter, criteria, mine, (id) => ownRow(host, "tag", id, (own) => db.tag(own), tagOf), (input) => db.tags(input).then((r) => ({ count: r.count, list: r.tags })), () =>
    byScenes(host, "tag", filter, (names) => db.tagsNamed(names), tests.keep, fill),
    fill,
  ));
  for (const t of list) remember(host, "tag", t.id, t.name);
  const page: [StashTag, number][] = postFilter && list.every((t) => keptCounts.has(t.id))
    ? list.map((t) => [t, keptCounts.get(t.id)!])
    : await counted(host, "tag", list, tests.keep, allKept);
  return { __typename: "FindTagsResultType", count, tags: page.map(([t, n]) => toStashTag(t, n, mine.starred.includes(t.id))) };
}

/** One of the Viewer's own rows: read from StashDB, or ThePornDB's by the name kept for it (`make`). */
async function ownRow<T>(host: Host, kind: Kind, id: string, read: (id: string) => Promise<T | null>, make: (id: string, name: string) => T): Promise<T | null> {
  if (sourceOfId(id) !== "theporndb") return read(id);
  const name = (await thePornDBNames(host, kind, [id])).get(id);
  return name ? make(id, name) : null;
}

/** A Performer, Studio or Tag of which only the id and name are known. */
const performerOf = (id: string, name: string): StashPerformer => ({
  id, name, created: KEPT_AT, updated: KEPT_AT, disambiguation: null, aliases: [], gender: null, urls: [], birth_date: null, death_date: null,
  ethnicity: null, country: null, eye_color: null, hair_color: null, height: null, cup_size: null, band_size: null, waist_size: null, hip_size: null,
  breast_type: null, tattoos: null, piercings: null, images: [], scene_count: 0,
});
const studioOf = (id: string, name: string): StashStudio => ({ id, name, created: KEPT_AT, updated: KEPT_AT, aliases: [], urls: [], images: [], parent: null, performers: { count: 0 } });
const tagOf = (id: string, name: string, description: string | null = null): StashTag => ({ id, name, description, created: KEPT_AT, updated: KEPT_AT, aliases: [] });

export async function findPerformer(host: Host, db: StashDB, id: string, mine: Mine = NONE) {
  if (sourceOfId(id) !== "stashdb") return null;
  const p = await db.performer(id);
  if (!p) return null;
  await askStashDb(host, { kind: "performer", id });
  remember(host, "performer", p.id, p.name);
  return toStashPerformer(p, await sceneCount(host, "performer", p), mine.starred.includes(p.id), mine.ratings?.[p.id] ?? null);
}

export async function findStudio(host: Host, db: StashDB, id: string, mine: Mine = NONE) {
  if (sourceOfId(id) !== "stashdb") return null;
  const s = await db.studio(id);
  if (!s) return null;
  await askStashDb(host, { kind: "studio", id });
  remember(host, "studio", s.id, s.name);
  const logos = await chooseLogos(host, withRelatives([s]));
  return toStashStudio(s, await sceneCount(host, "studio", s), mine.starred.includes(s.id), mine.ratings?.[s.id] ?? null, logos);
}

export async function findTag(host: Host, db: StashDB, id: string, mine: Mine = NONE) {
  if (sourceOfId(id) !== "stashdb") return null;
  const t = await db.tag(id);
  if (!t) return null;
  await letGoOfOldNames(host, t.id, t.name);
  remember(host, "tag", t.id, t.name);
  return toStashTag(t, await sceneCount(host, "tag", t), mine.starred.includes(t.id));
}

/**
 * A Tag by its name alone, when no source is known to have it (`tagNamed`): its page, over the
 * Scenes held that carry it, saying `why` it cannot be starred. Null when no Scene here carries it.
 */
export async function heldTag(host: Host, name: string, why: string | null) {
  // Whether one item comes back is the answer: no total (ether#682).
  const page = await host.kinds?.browse?.call(host.kinds, KIND, { facets: { tags: [name] }, limit: 1, total: "none" });
  return page?.items.length ? toStashTag(tagOf(name, name, why), await sceneCount(host, "tag", { name })) : null;
}

/** The directory's sizes on StashFlow's home screen. */
export interface DirectorySizes {
  performers: number;
  studios: number;
  tags: number;
}

/** How long the home screen waits for StashDB's sizes. */
const SIZES_TIMEOUT_MS = 3_000;

/** StashDB's directory sizes, in one wave of requests; gives up after `SIZES_TIMEOUT_MS`. */
export async function stashDbSizes(db: StashDB): Promise<DirectorySizes> {
  const one = { page: 1, per_page: 1, sort: "NAME", direction: "ASC" } as const;
  const [performers, studios, tags] = await Promise.all([db.performers(one, SIZES_TIMEOUT_MS), db.studios(one, SIZES_TIMEOUT_MS), db.tags(one, SIZES_TIMEOUT_MS)]);
  return { performers: performers.count, studios: studios.count, tags: tags.count };
}

const SIZES_KEY = "stash/sizes";
const SIZES_TTL_MS = 86_400_000;
/** After StashDB could not be asked, the old sizes stand this long before it is asked again: each home screen would wait for it. */
const SIZES_RETRY_MS = 600_000;

/** The directory's sizes, asked once a day; while they cannot be asked those kept before, or 0 with none, so the home screen still shows its own counts. */
export async function keptSizes(host: Host, ask: () => Promise<DirectorySizes>, now = Date.now()): Promise<DirectorySizes> {
  const kept = await readJSON<DirectorySizes & { at: number }>(host.kv, SIZES_KEY, (v) => typeof v === "object" && typeof v.at === "number").catch(() => null);
  if (kept && now - kept.at < SIZES_TTL_MS) return kept;
  const sizes = await ask().catch(() => null);
  const old = kept ?? { performers: 0, studios: 0, tags: 0 };
  try {
    await host.kv.put(SIZES_KEY, JSON.stringify(sizes ? { ...sizes, at: now } : { ...old, at: now - SIZES_TTL_MS + SIZES_RETRY_MS }));
  } catch {
    // Storage full: asked again next time.
  }
  return sizes ?? old;
}

/** Where the home counts come from, each read only when a field of it is asked. */
export interface StatsSources {
  /** The directory's sizes: StashDB's (`keptSizes`), or with ThePornDB alone `thePornDBSizes`. */
  sizes: () => Promise<DirectorySizes>;
  /** How many Groups the Viewer's Groups list has. */
  groups: () => Promise<number>;
  /** What the Viewer did (`ViewerState.history`); absent without one. */
  history?: () => Promise<Record<string, Watched>>;
}

/** StashFlow's home counts: the Scenes a Viewer's list shows, the directory's sizes, their Groups and what they played: every play and O, whether or not the Scene is listed now (one hidden or removed since was still played). `asked`: the fields wanted (`fieldsAsked`; null: all). */
export async function stats(host: Host, asked: ReadonlySet<string> | null, from: StatsSources) {
  const wants = (...fields: string[]) => asked === null || fields.some((f) => asked.has(f));
  const [scenes, sizes, groups, history] = await Promise.all([
    wants("scene_count") && host.kinds?.browse ? visibleScenes(host) : 0,
    wants("performer_count", "studio_count", "tag_count") ? from.sizes() : null,
    wants("group_count") ? from.groups() : 0,
    wants("total_play_count", "scenes_played", "total_o_count", "total_play_duration") && from.history ? from.history() : ({} as Record<string, Watched>),
  ]);
  const watched = Object.values(history);
  const sum = (field: "plays" | "o" | "duration") => watched.reduce((n, w) => n + (w[field] ?? 0), 0);
  return {
    __typename: "StatsResultType",
    scene_count: scenes,
    scenes_size: 0,
    scenes_duration: 0,
    scenes_played: watched.filter((w) => (w.plays ?? 0) > 0).length,
    image_count: 0,
    images_size: 0,
    gallery_count: 0,
    group_count: groups,
    performer_count: sizes?.performers ?? 0,
    studio_count: sizes?.studios ?? 0,
    tag_count: sizes?.tags ?? 0,
    total_o_count: sum("o"),
    total_play_count: sum("plays"),
    total_play_duration: sum("duration"),
  };
}
