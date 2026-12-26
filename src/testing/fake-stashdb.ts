// An in-memory StashDB with offset paging, newest first, like the real one: optional
// server-side page cap, an Ether over-size refusal, and filters. Shared by the tests.

import {
  createStashDB, StashDBError, type DirectoryQuery, type EditPage, type FingerprintQuery, type EditStream, type SceneFilter, type SceneScope, type StashDB, type StashPerformer,
  type StashScene, type StudioDay, type StudioLike, type StashStudio, type StashTag, type WordStudio,
} from "../stashdb/client.ts";
import type { HostFetchRequest, HostFetchResponse, HttpService } from "../host.ts";
import { isoMs } from "../stashdb/sync.ts";
import type { Phrase, PhraseAnswer } from "../stash/understand.ts";

/** An in-memory StashDB with offset paging, newest first, like the real one. */
export class FakeStashDB implements StashDB {
  scenes: StashScene[] = [];
  editsBy: Record<EditStream, EditPage["edits"]> = {
    "scene-destroys": [], "performer-merges": [], "tag-merges": [], "studio-merges": [],
    "performer-renames": [], "tag-renames": [], "studio-renames": [],
  };
  /** A server-side page-size cap, as stash-box `main` applies (silently). */
  cap: number | undefined;
  /** Ether refuses a page bigger than this, as it refuses a body over 10 MiB. */
  tooLargeOver: number | undefined;
  /** Called after each page is served, to change the data between pages. */
  afterPage: ((page: number) => void) | undefined;
  /** Every (page, per_page) asked for. */
  asked: [number, number][] = [];

  static scene(n: number, updated: number): StashScene {
    return {
      id: `s${n}`, title: `Scene ${n}`, details: null, release_date: null, production_date: null, duration: null,
      code: null, director: null, deleted: false, created: iso(updated), updated: iso(updated),
      urls: [], studio: null, performers: [], tags: [], images: [],
    };
  }

  private sorted() {
    return [...this.scenes].sort((a, b) => isoMs(b.updated) - isoMs(a.updated) || (a.id < b.id ? 1 : -1));
  }
  private slice<T>(all: T[], page: number, perPage: number): T[] {
    this.asked.push([page, perPage]);
    const size = Math.min(perPage, this.cap ?? perPage);
    if (this.tooLargeOver !== undefined && size > this.tooLargeOver) {
      throw new StashDBError("too_large", "plugins: response larger than 10485760 bytes");
    }
    return all.slice((page - 1) * size, page * size);
  }
  async check() {
    return { version: "fake", roles: ["READ"] };
  }
  /** Every import scope a walk asked StashDB for. */
  scopesAsked: SceneScope[] = [];
  /** Every page a walk asked by release date (`scenesByDate`), as `[page, perPage]`. */
  askedByDate: [number, number][] = [];
  /**
   * As `queryScenes` with `sort: DATE, direction: DESC`: newest released first, the undated first.
   * StashDB breaks a tie by id; the fake keeps its own order (`sorted`) for one, so a test's
   * undated Scenes come as they did by `updated`.
   */
  async scenesByDate(page: number, perPage: number, scope?: SceneScope, filter?: SceneFilter) {
    this.askedByDate.push([page, perPage]);
    if (scope) this.scopesAsked.push(scope);
    const date = (s: StashScene) => s.release_date ?? "\uffff";
    const byDate = this.sorted().sort((a, b) => (date(a) === date(b) ? 0 : date(a) < date(b) ? 1 : -1));
    const all = byDate.filter((s) => this.inScope(s, filter, scope));
    const scenes = this.slice(all, page, perPage);
    this.afterPage?.(page);
    return { count: all.length, scenes };
  }
  async scenesByUpdated(page: number, perPage: number, filter?: SceneFilter, scope?: SceneScope) {
    if (scope) this.scopesAsked.push(scope);
    const all = this.sorted().filter((s) => this.inScope(s, filter, scope));
    const scenes = this.slice(all, page, perPage);
    this.afterPage?.(page);
    return { count: all.length, scenes };
  }
  /** What `queryScenes` returns for a filter and the import scope. */
  private inScope(s: StashScene, filter?: SceneFilter, scope?: SceneScope): boolean {
    // StashDB's `queryScenes` never returns a deleted Scene (its `findScene` does).
    if (s.deleted) return false;
    if (scope?.from && !((s.release_date ?? "") > scope.from)) return false;
    if (scope?.noTags?.length && filter?.by !== "tags" && s.tags.some((t) => scope.noTags!.includes(t.id))) return false;
    if (scope?.noStudios?.length && s.studio && scope.noStudios.includes(s.studio.id)) return false;
    if (!filter) return true;
    if (filter.by === "parentStudio") return s.studio?.id === filter.id || s.studio?.parent?.id === filter.id;
    if (filter.by === "tags") return s.tags.some((t) => filter.ids.includes(t.id));
    return s.performers.some((p) => filter.ids.includes(p.performer.id));
  }
  /** As `queryScenes` with `sort: CREATED_AT, direction: ASC`. */
  async scenesByCreated(page: number, perPage: number, filter?: SceneFilter) {
    const all = [...this.scenes]
      .sort((a, b) => isoMs(a.created) - isoMs(b.created) || (a.id < b.id ? -1 : 1))
      .filter((s) => {
        if (s.deleted) return false;
        if (!filter) return true;
        if (filter.by === "parentStudio") return s.studio?.id === filter.id || s.studio?.parent?.id === filter.id;
        if (filter.by === "tags") return s.tags.some((t) => filter.ids.includes(t.id));
        return s.performers.some((p) => filter.ids.includes(p.performer.id));
      });
    const scenes = this.slice(all, page, perPage);
    this.afterPage?.(page);
    return { count: all.length, scenes };
  }
  async edits(stream: EditStream, page: number, perPage: number) {
    const all = this.editsBy[stream];
    return { count: all.length, edits: this.slice(all, page, perPage) };
  }
  async scene(id: string) {
    return this.scenes.find((s) => s.id === id) ?? null;
  }
  /** Every `scenesOn` asked: date and Performer ids. */
  scenesOnAsked: [string, string[]][] = [];
  /** As StashDB's `queryScenes` on one date with any of these Performers, newest first. */
  async scenesOn(date: string, performerIds: string[], perPage: number) {
    this.scenesOnAsked.push([date, performerIds]);
    return this.sorted()
      .filter((s) => !s.deleted && s.release_date === date && s.performers.some((p) => performerIds.includes(p.performer.id)))
      .slice(0, perPage);
  }

  /** As StashDB's `queryScenes` for these Studios dated after two days before `date`, oldest first. */
  async studioScenesNear(date: string, studioIds: string[], perPage: number) {
    const from = new Date(Date.parse(`${date}T00:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10);
    return this.scenes
      .filter((s) => !s.deleted && !!s.studio && studioIds.includes(s.studio.id) && (s.release_date ?? "") > from)
      .sort((a, b) => (a.release_date ?? "").localeCompare(b.release_date ?? ""))
      .slice(0, perPage);
  }
  /** As StashDB's `queryScenes` for these Studios dated `date` exactly, ties by id. */
  studiosDay(date: string, studioIds: string[], page: number, perPage: number): StashScene[] {
    const all = this.scenes.filter((s) => !s.deleted && !!s.studio && studioIds.includes(s.studio.id) && s.release_date === date).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return all.slice((page - 1) * perPage, page * perPage);
  }
  async studioScenesOn(days: StudioDay[]) {
    return this.client().studioScenesOn!(days);
  }
  /**
   * The plugin's own client, sending through the fake's wire (`stashdbFetch`). What is asked of
   * StashDB for a word (which web addresses a one-word site may be stored at) is the client's to
   * say, so `studiosByWord` and `phrases` send its real requests and the fake answers each
   * question in them as StashDB does (`studiosNameHolds`, `studiosAt`): the fake states no rule of
   * the plugin's, and a wrong one there finds nothing here.
   */
  private client(): StashDB {
    return createStashDB({ apiKey: "fake", fetch: stashdbFetch(this) });
  }
  /** Every `studiosByWord` asked. */
  studiosByWordAsked: string[] = [];
  async studiosByWord(text: string) {
    this.studiosByWordAsked.push(text);
    return this.client().studiosByWord!(text);
  }
  /** Every `studiosLike` asked: the name. */
  studiosLikeAsked: string[] = [];
  async studiosLike(wanted: StudioLike[]) {
    this.studiosLikeAsked.push(...wanted.map((w) => w.name));
    return this.client().studiosLike!(wanted);
  }
  /** Every `performersByName` asked. */
  performersByNameAsked: string[] = [];
  async performersByName(names: string[]) {
    this.performersByNameAsked.push(...names);
    return this.client().performersByName!(names);
  }
  /** Every `performersById` asked. */
  performersByIdAsked: string[][] = [];
  async performersById(ids: string[], timeoutMs?: number) {
    this.performersByIdAsked.push(ids);
    return this.client().performersById!(ids, timeoutMs);
  }
  /**
   * As StashDB's `searchPerformer(term:, limit:)`, a full-text search of names and aliases: those
   * whose name and aliases hold every word of the term (any case), a name or alias that is the
   * whole term first, then most Scenes; at most `limit`.
   */
  searchPerformers(term: string, limit: number): StashPerformer[] {
    const words = term.toLowerCase().split(/\s+/).filter(Boolean);
    const whole = term.trim().toLowerCase();
    const known = (p: StashPerformer) => [p.name, ...(p.aliases ?? [])].map((n) => n.toLowerCase());
    return this.allPerformers()
      .filter((p) => words.length > 0 && words.every((w) => known(p).some((n) => n.includes(w))))
      .sort((a, b) => Number(known(b).includes(whole)) - Number(known(a).includes(whole)) || b.scene_count - a.scene_count)
      .slice(0, limit);
  }
  /** Performers StashDB merged away: their id to the survivor's. Found by id, deleted and naming the survivor. */
  mergedPerformers: Record<string, string> = {};
  /** As StashDB's `findPerformer(id:)` for the pairing: a deleted one says so (as a Scene's credit of them does), a merged one names the survivor. */
  performerFound(id: string): (StashPerformer & { deleted: boolean; merged_into_id: string | null }) | null {
    const p = this.allPerformers().find((x) => x.id === id);
    if (!p) return null;
    const merged = this.mergedPerformers[id] ?? null;
    const deleted = merged !== null || this.scenes.some((s) => s.performers.some(({ performer }) => performer.id === id && performer.deleted));
    return { ...p, deleted, merged_into_id: merged };
  }
  /**
   * As StashDB's `queryStudios(name:)`: the Studios whose name is like `%<text>%`, any case, the
   * text's own `%` and `_` read as wildcards (stash-box `internal/service/studio/query.go`: the
   * text goes into the pattern unescaped).
   */
  studiosNameHolds(text: string): StashStudio[] {
    const like = likePattern(text);
    return this.allStudios().filter((s) => like.test(s.name));
  }
  /** As StashDB's `queryStudios(names:)`: as `name:`, over the name, the parent's name and the aliases. */
  studiosNamesHold(text: string): StashStudio[] {
    const like = likePattern(text);
    return this.allStudios().filter((s) => [s.name, s.parent?.name ?? "", ...(s.aliases ?? [])].some((n) => like.test(n)));
  }
  /**
   * As StashDB's `queryStudios(url:)`: the Studios with this very address stored, and nothing
   * like it, though the schema says "like" (checked on StashDB 2026-12-15, #182: `ftvgirls`,
   * `ftvgirls.com` and `%ftvgirls%` found nothing, `https://ftvgirls.com/` found FTV Girls).
   */
  studiosAt(address: string): StashStudio[] {
    return this.allStudios().filter((s) => s.urls.some((u) => u.url === address));
  }

  /** Every scene search asked: the term. */
  searchesAsked: string[] = [];
  /**
   * As stash-box's `searchScenes` (its `scene.sql`, 2026-11-28): each word of the term matched
   * against the title, code, date, Performer names and the Studio's name; any word may match,
   * Scenes matching more words first, then by id. Deleted Scenes are answered too (StashDB's own
   * query does not leave them out).
   */
  async searchScenes(term: string, perPage: number) {
    return (await this.searchScenePage(term, 1, perPage)).scenes;
  }
  /** As `searchScenes`, page `page`, with the count of every Scene found. */
  async searchScenePage(term: string, page: number, perPage: number) {
    this.searchesAsked.push(term);
    const wordsOf = (s: string | null | undefined) => (s ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== "");
    const tokens = [...new Set(wordsOf(term))];
    const found = this.scenes
      .map((s) => {
        const fields = new Set([s.title, s.code, s.release_date, s.studio?.name, ...s.performers.map((p) => p.performer.name)].flatMap(wordsOf));
        return { s, score: tokens.filter((t) => fields.has(t)).length };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || (a.s.id < b.s.id ? -1 : a.s.id > b.s.id ? 1 : 0))
      .map((x) => x.s);
    return { count: found.length, scenes: found.slice((page - 1) * perPage, page * perPage) };
  }

  /** Every fingerprint lookup asked: one list of fingerprints per file. */
  fingerprintsAsked: FingerprintQuery[][][] = [];
  /**
   * As stash-box's `findScenesBySceneFingerprints` (live checks, ticket 02): more than 40 files fail
   * `too many scenes`; a hash is matched as a 64-bit number whatever algorithm it names, a longer one
   * read as 0, bad hex failing the whole call; MD5 entries are dropped. No cap on the Scenes answered.
   */
  async scenesByFingerprints(files: FingerprintQuery[][]) {
    this.fingerprintsAsked.push(files);
    if (files.length > 40) throw new StashDBError("bad_response", "StashDB: too many scenes");
    const number = (hash: string) => {
      if (!/^[0-9a-f]+$/i.test(hash)) throw new StashDBError("bad_response", `StashDB: invalid fingerprint hash: strconv.ParseUint: parsing "${hash}": invalid syntax`);
      return hash.length > 16 ? 0n : BigInt(`0x${hash}`);
    };
    return files.map((fingerprints) => {
      const wanted = new Set(fingerprints.filter((f) => f.algorithm !== "MD5").map((f) => number(f.hash)));
      return this.scenes.filter((s) => (s.fingerprints ?? []).some((f) => f.hash !== undefined && /^[0-9a-f]{1,16}$/i.test(f.hash) && wanted.has(BigInt(`0x${f.hash}`))));
    });
  }

  /** Names by id, from the Scenes' own Performers, Studios and Tags. */
  async names(kind: "performer" | "studio" | "tag", ids: string[]) {
    const all = new Map<string, string>();
    for (const s of this.scenes) {
      if (kind === "studio" && s.studio) all.set(s.studio.id, s.studio.name);
      if (kind === "tag") for (const t of s.tags) all.set(t.id, t.name);
      if (kind === "performer") for (const p of s.performers) all.set(p.performer.id, p.performer.name);
    }
    return ids.flatMap((id) => (all.has(id) ? [all.get(id)!] : []));
  }

  /** Every input a directory query was asked with. */
  directoryAsked: DirectoryQuery[] = [];

  private directory<T extends { name: string }>(all: T[], input: DirectoryQuery, named = (x: T, q: string) => x.name.toLowerCase().includes(q)) {
    this.directoryAsked.push(input);
    // Not StashDB: there `name` is a name-only substring and `alias` is unread (stash-box
    // `internal/service/performer/query.go`); here both are ignored, which the source seam's alias
    // case (`performersNamed`, `catalogue-source-cases.ts`) relies on. Left as found (#16 report).
    const q = typeof input.names === "string" ? input.names.toLowerCase() : "";
    const scenes = (x: T) => (x as unknown as { scene_count?: number }).scene_count ?? 0;
    const by = (a: T, b: T) => (input.sort === "SCENE_COUNT" ? scenes(a) - scenes(b) : 0) || a.name.localeCompare(b.name);
    const list = all.filter((x) => named(x, q)).sort((a, b) => by(a, b) * (input.direction === "DESC" ? -1 : 1));
    return { count: list.length, list: list.slice((input.page - 1) * input.per_page, input.page * input.per_page) };
  }
  /**
   * More of each Performer, Studio and Tag than the Scenes carry, merged over what they do:
   * `compat/serve-adapter.ts` fills every field StashDB has, so a reply's shape is the adapter's.
   */
  details: {
    performer?: (p: StashPerformer) => Partial<StashPerformer>;
    studio?: (s: StashStudio) => Partial<StashStudio>;
    tag?: (t: StashTag) => Partial<StashTag>;
  } = {};

  private allPerformers(): StashPerformer[] {
    const by = new Map<string, StashPerformer>();
    for (const s of this.scenes) {
      for (const { performer: p } of s.performers) {
        const seen = by.get(p.id);
        if (seen) seen.scene_count++;
        else by.set(p.id, {
          id: p.id, name: p.name, disambiguation: p.disambiguation, aliases: p.aliases ?? [], gender: p.gender, urls: [],
          birth_date: null, death_date: null, ethnicity: null, country: null, eye_color: null, hair_color: null, height: null,
          cup_size: null, band_size: null, waist_size: null, hip_size: null, breast_type: null, career_start_year: null, career_end_year: null, tattoos: null, piercings: null,
          images: (p.images ?? []).map((i) => ({ url: i.url, width: 300 })), scene_count: 1,
        });
      }
    }
    const more = this.details.performer;
    return [...by.values()].map((p) => (more ? { ...p, ...more(p) } : p));
  }
  private allStudios(): StashStudio[] {
    const by = new Map<string, StashStudio>();
    for (const s of this.scenes) {
      const st = s.studio;
      if (st && !by.has(st.id)) {
        by.set(st.id, {
          id: st.id, name: st.name, urls: [], images: [], performers: { count: 0 },
          parent: st.parent ? { id: st.parent.id, name: st.parent.name, images: [] } : null,
        });
      }
    }
    const more = this.details.studio;
    return [...by.values()].map((s) => (more ? { ...s, ...more(s) } : s));
  }
  private allTags(): StashTag[] {
    const by = new Map<string, StashTag>();
    for (const s of this.scenes) for (const t of s.tags) by.set(t.id, { id: t.id, name: t.name, description: null });
    const more = this.details.tag;
    return [...by.values()].map((t) => (more ? { ...t, ...more(t) } : t));
  }
  async performers(input: DirectoryQuery) {
    const { count, list } = this.directory(this.allPerformers(), input);
    return { count, performers: list };
  }
  /** As StashDB's `queryStudios`: `names` over the name, the parent's name and the aliases, `name` over the name alone (both `LIKE`, `studiosNameHolds`). */
  async studios(input: DirectoryQuery) {
    const byName = typeof input.name === "string" && input.name !== "" ? new Set(this.studiosNameHolds(input.name).map((x) => x.id)) : null;
    const byNames = typeof input.names === "string" && input.names !== "" ? new Set(this.studiosNamesHold(input.names).map((x) => x.id)) : null;
    const { count, list } = this.directory(this.allStudios(), input, (x) => (!byName || byName.has(x.id)) && (!byNames || byNames.has(x.id)));
    return { count, studios: list };
  }
  async tags(input: DirectoryQuery) {
    const { count, list } = this.directory(this.allTags(), input);
    return { count, tags: list };
  }
  async performer(id: string) {
    return this.allPerformers().find((p) => p.id === id) ?? null;
  }
  async studioImages(ids: string[]) {
    const all = this.allStudios();
    return ids.map((id) => {
      const s = all.find((st) => st.id === id);
      return s ? { id: s.id, images: s.images } : null;
    });
  }
  async studio(id: string) {
    const all = this.allStudios();
    const studio = all.find((s) => s.id === id);
    return studio ? { ...studio, sub_studios: { studios: all.filter((s) => s.parent?.id === id).map(({ id, name, images }) => ({ id, name, images })) } } : null;
  }
  /** Every batch of names `studiosNamed` / `tagsNamed` was asked. */
  namedAsked: string[][] = [];
  async studiosNamed(names: string[]) {
    this.namedAsked.push(names);
    const all = this.allStudios();
    return names.map((n) => all.find((s) => s.name === n) ?? null);
  }
  async tagsNamed(names: string[]) {
    this.namedAsked.push(names);
    const all = this.allTags();
    return names.map((n) => all.find((t) => t.name === n) ?? null);
  }
  async tag(id: string) {
    return this.allTags().find((t) => t.id === id) ?? null;
  }

  /** Tag aliases by Tag name (StashDB's synonyms), for `phrases`. */
  tagAliases: Record<string, string[]> = {};
  /** Tags StashDB knows that no Scene here carries, for `phrases`. */
  extraTags: string[] = [];
  /** Every batch of phrases asked for, as typed. */
  phrasesAsked: string[][] = [];
  /** Make `phrases` fail, as an unreachable StashDB does. */
  phrasesFail = false;

  /** As the plugin's client asks a search's phrases (`client`): each phrase answered by `phraseAnswer`, each address by `studiosAt`. */
  async phrases(list: Phrase[], timeoutMs?: number, byUrl = false) {
    this.phrasesAsked.push(list.map((p) => p.text));
    if (this.phrasesFail) throw new StashDBError("unreachable", "StashDB unreachable: fake");
    return this.client().phrases!(list, timeoutMs, byUrl);
  }
  /**
   * As StashDB answers one phrase: the Tag whose name or alias it is (any case), Performers whose
   * name holds it, most Scenes first, and Studios whose name holds it.
   */
  phraseAnswer(text: string): PhraseAnswer {
    const tagIds = new Map(this.allTags().map((t) => [t.name, t.id] as const));
    const tags = [...new Set([...tagIds.keys(), ...this.extraTags])];
    const q = text.toLowerCase();
    const tag = tags.find((t) => t.toLowerCase() === q || (this.tagAliases[t] ?? []).some((a) => a.toLowerCase() === q));
    // StashDB's `names` searches aliases too.
    const performers = this.allPerformers()
      .filter((x) => [x.name, ...(x.aliases ?? [])].some((n) => n.toLowerCase().includes(q)))
      .sort((a, b) => b.scene_count - a.scene_count);
    return {
      tag: tag ? { id: tagIds.get(tag) ?? `extra-${tag}`, name: tag } : null,
      performers: performers.map((x) => ({ id: x.id, name: x.name, aliases: x.aliases })),
      studios: this.studiosNameHolds(text).map(wordStudio),
    };
  }
}

/** A Studio as the word and phrase queries select it. */
/** SQL's `ILIKE '%<text>%'` as a regular expression: `%` any run of characters, `_` one. */
const likePattern = (text: string) =>
  new RegExp(`^.*${[...text].map((c) => (c === "%" ? ".*" : c === "_" ? "." : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("")}.*$`, "isu");

const wordStudio = (x: StashStudio) => ({ id: x.id, name: x.name, aliases: x.aliases ?? [], urls: x.urls });

export const T0 = Date.UTC(2026, 10, 19, 12, 0, 0);
export const iso = (ms: number) => new Date(ms).toISOString().replace("Z", "000Z");
export const MIN = 60_000;

export function fakeWith(n: number): FakeStashDB {
  const db = new FakeStashDB();
  // s0 updated most recently, one minute apart.
  for (let i = 0; i < n; i++) db.scenes.push(FakeStashDB.scene(i, T0 - i * MIN));
  return db;
}

/**
 * The fake answering as StashDB's GraphQL endpoint over the host's `fetch`, for tests that drive
 * the plugin as Ether does (`handle`), where the plugin builds its own client from the saved key
 * (`httpOf(stashdbFetch(db))`, memory-host.ts, adds `fetchMany`). Only the directory searches the
 * console's editor makes: `queryPerformers`, `queryStudios`, `queryTags`, `findStudio` /
 * `findTag` by name, and `findPerformer`, `findStudio`, `findTag` and `findScene` by id; Scenes by
 * fingerprints; the name
 * lookups (`names`, `scenesOn`); and the catalogue's walk of every Scene without an import scope
 * (no trending Scenes, no edits).
 */
export function stashdbFetch(db: FakeStashDB): HttpService["fetch"] {
  return async (request: HostFetchRequest): Promise<HostFetchResponse> => {
    const { query, variables } = JSON.parse(request.body ?? "{}") as { query: string; variables: Record<string, any> };
    let data: Record<string, unknown>;
    if (query.startsWith("query Names(")) {
      // n0: findPerformer(id: $i0) { name } …, one id each.
      const kind = /findStudio\(/.test(query) ? "studio" : /findTag\(/.test(query) ? "tag" : "performer";
      const keys = Object.keys(variables);
      const names = await Promise.all(keys.map(async (k) => (await db.names(kind, [String(variables[k])]))[0] ?? null));
      data = Object.fromEntries(keys.map((k, i) => [`n${k.slice(1)}`, names[i] === null ? null : { name: names[i] }]));
    } else if (query.startsWith("query StudiosByWord(")) {
      // n: queryStudios(name: $s), and u0, u1, …: queryStudios(url: $u0) …, one address each.
      const addresses = Object.keys(variables).filter((k) => k.startsWith("u"));
      data = { n: { studios: db.studiosNameHolds(String(variables.s)).map(wordStudio) }, ...Object.fromEntries(addresses.map((k) => [k, { studios: db.studiosAt(String(variables[k])).map(wordStudio) }])) };
    } else if (query.startsWith("query StudiosLike(")) {
      // For Studio i, w<i>, c<i>: queryStudios(name:), n<i>: queryStudios(names:), u<i>_<k>: queryStudios(url:), each by its
      // variable; sorted by name and paged as the query's input says, with the whole count.
      const paging = (k: string) => {
        const m = new RegExp(`\\b${k}: queryStudios\\(input: \\{ \\w+: \\$${k}, page: (\\d+), per_page: (\\d+)`).exec(query);
        return { page: Number(m?.[1] ?? 1), perPage: Number(m?.[2] ?? 25) };
      };
      data = Object.fromEntries(
        Object.entries(variables).map(([k, v]) => {
          const all = (k.startsWith("u") ? db.studiosAt(String(v)) : k.startsWith("n") ? db.studiosNamesHold(String(v)) : db.studiosNameHolds(String(v))).sort((a, b) => a.name.localeCompare(b.name));
          const { page, perPage } = paging(k);
          return [k, { count: all.length, studios: all.slice((page - 1) * perPage, page * perPage).map(wordStudio) }];
        }),
      );
    } else if (query.startsWith("query PerformersByName(")) {
      const limit = Number(/limit: (\d+)/.exec(query)?.[1] ?? 25);
      data = Object.fromEntries(Object.entries(variables).map(([k, name]) => [k, db.searchPerformers(String(name), limit).map((p) => db.performerFound(p.id))]));
    } else if (query.startsWith("query PerformersById(")) {
      // p0: findPerformer(id: $i0) …, one id each.
      data = Object.fromEntries(Object.entries(variables).map(([k, id]) => [`p${k.slice(1)}`, db.performerFound(String(id))]));
    } else if (query.startsWith("query Phrases(")) {
      // For phrase i: t<i> findTagOrAlias, p<i> queryPerformers and s<i> queryStudios by $s<i>; u<i>_<k>: queryStudios(url: $u<i>_<k>).
      data = {};
      for (const [k, v] of Object.entries(variables)) {
        if (k.startsWith("u")) data[k] = { studios: db.studiosAt(String(v)).map(wordStudio) };
        else {
          const { tag, performers, studios } = db.phraseAnswer(String(v));
          Object.assign(data, { [`t${k.slice(1)}`]: tag, [`p${k.slice(1)}`]: { performers }, [`s${k.slice(1)}`]: { studios } });
        }
      }
    } else if (query.startsWith("query StudioScenesOn(")) {
      // s0: queryScenes(input: $s0) …, each a Studio's one day.
      data = Object.fromEntries(Object.entries(variables).map(([k, input]) => [k, { scenes: db.studiosDay(input.date.value, input.studios.value, input.page, input.per_page) }]));
    } else if (query.includes("queryScenes") && variables.input?.date && variables.input?.studios) {
      const from: string = variables.input.date.value;
      const date = new Date(Date.parse(`${from}T00:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);
      data = { queryScenes: { count: 0, scenes: await db.studioScenesNear(date, variables.input.studios.value, variables.input.per_page) } };
    } else if (query.includes("queryScenes") && variables.input?.date && variables.input?.performers) {
      data = { queryScenes: { count: 0, scenes: await db.scenesOn(variables.input.date.value, variables.input.performers.value, variables.input.per_page) } };
    } else if (query.startsWith("query ScenesById(")) {
      // s0: findScene(id: $i0) …, one id each.
      data = Object.fromEntries(await Promise.all(Object.entries(variables).map(async ([k, id]) => [`s${k.slice(1)}`, await db.scene(String(id))])));
    } else if (query.startsWith("query SearchedScenes(")) {
      const got = await db.searchScenePage(String(variables.term), Number(variables.page), Number(variables.perPage));
      const name = ({ id, name }: { id: string; name: string }) => ({ id, name });
      data = {
        searchScenes: {
          count: got.count,
          scenes: got.scenes.map((s) => ({
            id: s.id, title: s.title, code: s.code, release_date: s.release_date, duration: s.duration ?? null, deleted: s.deleted, tags: s.tags.map(name),
            studio: s.studio && { ...name(s.studio), parent: s.studio.parent && name(s.studio.parent) },
            performers: s.performers.map(({ as, performer }) => ({ as, performer: { ...name(performer), aliases: performer.aliases ?? [] } })),
          })),
        },
      };
    } else if (query.includes("queryScenes") && variables.input?.sort === "DATE" && (variables.input.parentStudio || variables.input.performers || variables.input.tags?.modifier === "INCLUDES") && !variables.input.date) {
      // A Studio's (its child Studios' too), Performers' or Tags' Scenes, newest released first.
      const by = variables.input.performers ? ("performers" as const) : ("tags" as const);
      const filter = variables.input.parentStudio ? { by: "parentStudio" as const, id: String(variables.input.parentStudio) } : { by, ids: variables.input[by].value as string[] };
      data = { queryScenes: await db.scenesByDate(variables.input.page, variables.input.per_page, undefined, filter) };
    } else if (query.includes("queryScenes") && variables.input?.sort === "TRENDING") {
      // The ids alone or the whole Scenes, as the query asks; a fake without trending Scenes has none.
      const trending = (db as StashDB).trendingScenes?.bind(db);
      const scenes = trending ? await trending(variables.input.per_page) : [];
      data = { queryScenes: { count: scenes.length, scenes: query.includes("TrendingScenes") ? scenes.map((x) => ({ id: x.id })) : scenes } };
    }
    else if (query.includes("queryScenes") && variables.input?.sort === "DATE" && !variables.input.performers && !variables.input.parentStudio && !variables.input.tags && !variables.input.studios && !variables.input.date) {
      // The catalogue's walk of every Scene, newest released first, without an import scope.
      data = { queryScenes: await db.scenesByDate(variables.input.page, variables.input.per_page) };
    } else if (query.includes("queryScenes") && variables.input?.sort === "UPDATED_AT" && !variables.input.performers && !variables.input.tags && !variables.input.parentStudio && !variables.input.studios && !variables.input.date) {
      // The catalogue's walk of every Scene, or of those changed, without an import scope.
      data = { queryScenes: await db.scenesByUpdated(variables.input.page, variables.input.per_page) };
    } else if (query.includes("queryScenes") && variables.input?.sort === "CREATED_AT" && (variables.input.parentStudio || variables.input.performers)) {
      // A Studio's (its child Studios' too) or Performers' Scenes, oldest created first.
      const filter = variables.input.parentStudio ? { by: "parentStudio" as const, id: String(variables.input.parentStudio) } : { by: "performers" as const, ids: variables.input.performers.value as string[] };
      data = { queryScenes: await db.scenesByCreated(variables.input.page, variables.input.per_page, filter) };
    } else if (query.includes("queryEdits")) data = { queryEdits: { count: 0, edits: [] } };
    else if (query.includes("queryPerformers")) data = { queryPerformers: await db.performers(variables.input) };
    else if (query.includes("queryStudios")) data = { queryStudios: await db.studios(variables.input) };
    else if (query.includes("queryTags")) data = { queryTags: await db.tags(variables.input) };
    else if (/findStudio\(name:|findTag\(name:/.test(query)) {
      // n0, n1, ...: one name each.
      const keys = Object.keys(variables);
      const names = keys.map((k) => String(variables[k]));
      const found = query.includes("findStudio(name:") ? await db.studiosNamed(names) : await db.tagsNamed(names);
      data = Object.fromEntries(keys.map((k, i) => [k, found[i] ?? null]));
    } else if (query.includes("findScenesBySceneFingerprints")) data = { findScenesBySceneFingerprints: await db.scenesByFingerprints(variables.fingerprints) };
    else if (/findScene\(id:/.test(query)) data = { findScene: await db.scene(String(variables.id)) };
    else if (/findPerformer\(id:/.test(query)) data = { findPerformer: await db.performer(String(variables.id)) };
    else if (/findStudio\(id:/.test(query)) data = { findStudio: await db.studio(String(variables.id)) };
    else if (/findTag\(id:/.test(query)) data = { findTag: await db.tag(String(variables.id)) };
    else return { status: 400, headers: {}, body: JSON.stringify({ errors: [{ message: "the fake answers only directory searches over HTTP" }] }) };
    return { status: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data }) };
  };
}
