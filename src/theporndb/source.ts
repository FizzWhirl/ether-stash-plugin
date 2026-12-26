// ThePornDB as a Catalogue source (`catalogue/source.ts`): its REST API through the paced client
// (`client.ts`), each Scene mapped to the `StashScene` shape every other part reads, with ids that
// name ThePornDB (`tpdb-<uuid>`, `scene-id.ts`). A StashDB or Local id is never sent to ThePornDB.
//
// - **One request per call where it can be.** The client never waits: a request whose turn has
//   not come throws `paced` or `cooling_down` (`ThePornDBError`), and the caller comes back
//   after `retryInMs`. A call that needs a site's or Performer's number first (ThePornDB's Scene
//   list filters by number, a Scene names them by UUID) keeps the number (`ThePornDBIds`), so a
//   call thrown back after the look-up does not look it up again; and a Viewer's request stores
//   the numbers the Scenes it fetched carry (`rememberThePornDBNumbers`), so a Studio or
//   Performer one of them names needs no look-up at all.
// - **Performers are the shared ones.** A Scene lists each site's own Performer with the shared
//   Performer as its `parent`; the plugin's Performer is the shared one (its id, name, aliases),
//   and the site's name for them is what the Scene credits them as. One with no `parent` is the
//   plugin's Performer as they are, with their gender and nothing else that says who they are
//   (`performerGender`, `TpdbScenePerformer.extra`).
// - **A Studio's parent** is the site's parent, else its network (a site's sites hang from it).

import { thePornDbId, sourceOfId, thePornDBUuidOf } from "../catalogue/scene-id.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import type { Host, KvService } from "../host.ts";
import { instanceMemory } from "../instance-memory.ts";
import { fnvBucket } from "../local/store.ts";
import { readJSON } from "../storage.ts";
import type { ScenePage, StashImage, StashScene } from "../stashdb/client.ts";
import { productCode } from "../matching/product-code.ts";
import { plain } from "../matching/fold-name.ts";
import { sceneKindOf, type ThePornDBList } from "./jav-movies.ts";
import { CHANGES_PER_PAGE, PER_PAGE, RESULT_CAP, type ThePornDB, type TpdbPerformer, type TpdbScene, type TpdbScenePerformer, type TpdbSite } from "./client.ts";

/** The genders ThePornDB is asked for by, in its words. */
const GENDER_ASKED: Record<string, string> = { FEMALE: "Female", MALE: "Male" };

/**
 * The Scene list's filters and order as the adapter asks them, measured against ThePornDB on
 * 2026-12-18 (OpenAPI v3.25.19 enums `SearchOrderEnum`, `SearchSiteOperationEnum`): a value
 * outside them is a 422. A plain `site_id` answers that site alone (a network's id: nothing);
 * `Site/Parent/Network` adds the sites under it. A big network passes the 10,000-result cap, so
 * its walk is split. The fake answers them the same way (`testing/fake-theporndb.ts`).
 */
export const TPDB_QUERY = {
  /** A site's Scenes and its child sites'. */
  site: (n: number) => ({ site_id: n, site_operation: "Site/Parent/Network" }),
  /** A site's own Scenes alone. */
  siteAlone: (n: number) => ({ site_id: n, site_operation: "Site" }),
  performer: (n: number) => ({ performer_id: n }),
  /** Oldest created first: an order an edit does not change, so a walk reads each Scene once. */
  oldestCreated: { orderBy: "former_created" },
  /** Newest release date first: a whole history's walk (`history.ts`). */
  newestReleased: { orderBy: "recently_released" },
  /** Longest first: `duration` finds Scenes of that length to the second alone (measured 2026-12-26). */
  longest: { orderBy: "duration_desc" },
  /**
   * Scenes of any of these Tags (number, name): `tags[<n>]=<name>`, `tag_and` off for several
   * (OpenAPI v3.25.19: `tags` a deepObject of numbers to names, `tag_and` whether all of them).
   */
  tags: (tags: [number, string][]): Record<string, string | number> => ({
    ...Object.fromEntries(tags.map(([n, name]) => [`tags[${n}]`, name])),
    ...(tags.length > 1 ? { tag_and: 0 } : {}),
  }),
  /**
   * Scenes with a Performer of any of these genders, as StashDB spells them: `performer_genders[<ThePornDB's word>]=1`, a
   * word it does not know a 422, and of two the Scenes with either (measured 2026-12-26). Nothing when one has no word measured: its Scenes would be left out.
   */
  genders: (wanted: string[]): Record<string, number> =>
    wanted.every((g) => GENDER_ASKED[g]) ? Object.fromEntries(wanted.map((g) => [`performer_genders[${GENDER_ASKED[g]}]`, 1])) : {},
  /** Released on or before a day (`<=`), or before it (`<`): a walk past the 10,000-result cap. */
  releasedUpTo: (date: string, operation: "<=" | "<") => ({ date, date_operation: operation }),
} as const;

/** Performers asked of ThePornDB for one name: the exact one is near the top of a name search. */
const NAMED_PERFORMERS = 10;

/** Where the numbers are kept (`kvIds`). */
export const IDS_PREFIX = "theporndb/n/";

/** Where a site's or Performer's ThePornDB number is kept once looked up (they never change). */
export interface ThePornDBIds {
  get(key: string): Promise<number | undefined>;
  put(key: string, n: number): Promise<void>;
}

/**
 * Numbers kept in the install's storage, in 256 keys (`theporndb/n/<hh>`, by FNV-1a of the kind and
 * UUID), never one a site or Performer: Ether refuses every write of a plugin past 10,000 keys
 * (`storage.ts`). Each key holds `NUMBERS_A_KEY` at most, the oldest dropped (about 3 MB in all).
 * Two writes to one key at once can lose one number, looked up again next time.
 */
export function kvIds(kv: KvService): ThePornDBIds {
  const keyOf = (k: string) => `${IDS_PREFIX}${fnvBucket(k.toLowerCase())}`;
  return {
    async get(k) {
      try {
        const n = (await readNumbers(kv, keyOf(k)))[k.toLowerCase()];
        return typeof n === "number" && Number.isFinite(n) ? n : undefined;
      } catch {
        return undefined;
      }
    },
    async put(k, n) {
      await writeNumbers(kv, keyOf(k), [[k.toLowerCase(), n]]);
    },
  };
}

/** Numbers a `theporndb/n/` key holds at most: 256 keys of 200 at about 60 bytes, some 3 MB. */
export const NUMBERS_A_KEY = 200;

const readNumbers = async (kv: KvService, key: string) => (await readJSON<Record<string, number>>(kv, key, (v) => typeof v === "object" && !Array.isArray(v))) ?? {};

/** Adds numbers to one key, newest last, the oldest dropped past `NUMBERS_A_KEY`; written only when one is new. Never throws. */
async function writeNumbers(kv: KvService, key: string, numbers: [string, number][]): Promise<void> {
  try {
    const held = await readNumbers(kv, key);
    const fresh = numbers.filter(([k, n]) => held[k] !== n);
    if (fresh.length === 0) return;
    for (const [k] of fresh) delete held[k];
    const all = [...Object.entries(held), ...fresh].slice(-NUMBERS_A_KEY);
    await kv.put(key, JSON.stringify(Object.fromEntries(all)));
  } catch {
    // Storage full or busy: looked up again next time.
  }
}

/**
 * The site, Performer and Tag numbers a ThePornDB Scene names: its site's, the site's parent's and
 * network's, each shared Performer's, and each Tag's by its plain name (`tags/<plain>`: a Tag's
 * page finds ThePornDB's Tags by name, `ThePornDBLists.tagsNamed`), as `ThePornDBIds` keys.
 */
export function numbersOf(s: TpdbScene): [string, number][] {
  const out: [string, number][] = [];
  for (const site of [s.site, s.site?.parent, s.site?.network]) {
    if (site?.uuid && Number.isSafeInteger(site.id)) out.push([`sites/${site.uuid.toLowerCase()}`, site.id]);
  }
  for (const p of s.performers ?? []) {
    const shared = p.parent ?? p;
    if (shared.id && Number.isSafeInteger(shared._id)) out.push([`performers/${shared.id.toLowerCase()}`, shared._id]);
  }
  for (const t of s.tags ?? []) if (plain(t.name) && Number.isSafeInteger(t.id)) out.push([`tags/${plain(t.name)}`, t.id]);
  return out;
}

/** Numbers this instance stored already, so a request reads no key for them again. */
const storedNumbers = instanceMemory(() => new Set<string>());
/** At most this many keys read and written a call: the rest wait for a later one, or a look-up. */
const NUMBER_KEYS_A_CALL = 8;

/**
 * Stores site and Performer numbers a Viewer's request fetched (`numbersOf`), so a Studio's or
 * Performer's list is asked of ThePornDB without looking the number up first (`numberOf`, a
 * request and a turn of the pace). Only a Viewer's request calls it, never the sync, walks or the
 * feed: one read and at most one write of each key touched, `NUMBER_KEYS_A_CALL` at most, none
 * for numbers this instance stored already. Never throws.
 */
export async function rememberThePornDBNumbers(host: Host, numbers: [string, number][]): Promise<void> {
  const stored = storedNumbers(host);
  const byKey = new Map<string, [string, number][]>();
  // Sites and Performers first: a page names many Tags, and the keys a call writes are few.
  const tagsLast = [...numbers.filter(([k]) => !k.startsWith("tags/")), ...numbers.filter(([k]) => k.startsWith("tags/"))];
  for (const [k, n] of tagsLast) {
    if (stored.has(k)) continue;
    const key = `${IDS_PREFIX}${fnvBucket(k)}`;
    if (!byKey.has(key) && byKey.size >= NUMBER_KEYS_A_CALL) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), [k, n]]);
  }
  for (const [key, entries] of byKey) {
    await writeNumbers(host.kv, key, entries);
    for (const [k] of entries) stored.add(k);
  }
}

/** ThePornDB as a Catalogue source over the install's storage: the one way every task reaches it. */
export const thePornDBSourceFor = (host: Pick<Host, "kv">, tpdb: ThePornDB, options: ThePornDBSourceOptions = {}): CatalogueSource => thePornDBSource(tpdb, kvIds(host.kv), options);

/** ThePornDB's Scene lists over the install's storage. */
export const thePornDBListsFor = (host: Pick<Host, "kv">, tpdb: ThePornDB): ThePornDBLists => thePornDBLists(tpdb, kvIds(host.kv));

/** Numbers kept for this adapter's life only (the tests). */
export function memoryIds(): ThePornDBIds {
  const held = new Map<string, number>();
  return { get: async (k) => held.get(k), put: async (k, n) => void held.set(k, n) };
}

const owns = (id: string) => sourceOfId(id) === "theporndb";
const uuidOf = thePornDBUuidOf;
/** A page of ThePornDB's Scenes, with the site and Performer numbers they name (`numbersOf`). */
export interface ThePornDBPage extends ScenePage {
  numbers: [string, number][];
}

const EMPTY: ThePornDBPage = { count: 0, scenes: [], numbers: [] };

/** ThePornDB's gender words as StashDB spells them (`GENDERS` in `catalogue/item.ts` reads these). */
const GENDER: Record<string, string> = {
  female: "FEMALE",
  male: "MALE",
  "transgender female": "TRANSGENDER_FEMALE",
  "trans female": "TRANSGENDER_FEMALE",
  "transgender male": "TRANSGENDER_MALE",
  "trans male": "TRANSGENDER_MALE",
  intersex: "INTERSEX",
  "non binary": "NON_BINARY",
  "non-binary": "NON_BINARY",
};

/** ThePornDB's gender word for a Performer as StashDB spells it; null when it gives none or another. */
const genderOf = (word: unknown): string | null => (typeof word === "string" ? (GENDER[word.trim().toLowerCase()] ?? null) : null);

/**
 * The gender of a Performer as ThePornDB gives one, on a Scene or in its own list: the main
 * profile's (`parent`, or the record itself when it is one, with `extras`), also when that is
 * empty; the site's own entry's (`extra`) only when there is no shared Performer. The one place it is
 * read, so every import, list and screen decides by the same (#211).
 */
export function performerGender(p: Pick<TpdbScenePerformer, "extra" | "parent"> & Pick<TpdbPerformer, "extras">): string | null {
  const main = p.parent ?? (p.extras ? p : null);
  return genderOf(main ? main.extras?.gender : p.extra?.gender);
}

const http = (url: string | null | undefined): url is string => typeof url === "string" && /^https?:\/\//i.test(url);

/**
 * A Scene's pictures, widest first: ThePornDB's landscape background (its CDN), its portrait
 * poster (800 × 1200, its thumbnailer), and the site's own picture. Sizes are as ThePornDB names
 * them where it does; the background is taken as 16:9.
 */
function images(s: TpdbScene): StashImage[] {
  const out: StashImage[] = [];
  const background = s.background?.large ?? s.background?.full ?? null;
  if (http(background)) out.push({ url: background, width: 1280, height: 720 });
  if (http(s.image) && s.image !== background) out.push({ url: s.image, width: 1280, height: 720 });
  if (http(s.poster)) out.push({ url: s.poster, width: 800, height: 1200 });
  return out;
}

function studioOf(site: TpdbSite | null): StashScene["studio"] {
  if (!site?.uuid) return null;
  const above = [site.parent, site.network].find((p) => p?.uuid && p.uuid !== site.uuid) ?? null;
  const network = site.network?.uuid && site.network.uuid !== site.uuid && site.network.uuid !== above?.uuid ? site.network : null;
  return {
    id: thePornDbId(site.uuid),
    name: site.name,
    parent: above ? { id: thePornDbId(above.uuid), name: above.name } : null,
    ...(network ? { network: { id: thePornDbId(network.uuid), name: network.name } } : {}),
    ...(!above && [site.parent_id, site.network_id].some((n) => n && n !== site.id) ? { underAnother: true } : {}),
    ...(http(site.url) ? { url: site.url } : {}),
  };
}

/** A StashDB Performer's page (`https://stashdb.org/performers/<uuid>`): its id, lowercased. */
const STASHDB_PERFORMER = /^https?:\/\/(?:www\.)?stashdb\.org\/performers\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i;

/** What a ThePornDB Performer's record says that can show them to be a StashDB Performer (`StashPerformerRef.identity`). */
export type PerformerIdentity = NonNullable<StashScene["performers"][number]["performer"]["identity"]>;

/**
 * What a ThePornDB Performer's record says that can show them to be a StashDB Performer: an exact
 * whole birthday (`YYYY-MM-DD`, a time after it aside; none when `birthday_type` says anything, as
 * it is null for exact ones), their web addresses (`links`, a site's label to an address; a list
 * is read too), and the StashDB Performer a `stashdb.org/performers/<uuid>` link names.
 */
export function performerIdentity(extras: TpdbPerformer["extras"]): PerformerIdentity {
  const day = extras?.birthday_type ? null : /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(extras?.birthday?.trim() ?? "");
  const raw = extras?.links;
  const values: unknown[] = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? Object.values(raw) : [];
  const links = values.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim());
  const stashdb = links.map((l) => STASHDB_PERFORMER.exec(l)?.[1]?.toLowerCase()).find((id) => id !== undefined) ?? null;
  return { birthday: day?.[1] ?? null, links, stashdb };
}

/**
 * A ThePornDB Performer's birth date, as StashDB spells one (`birth_date`): their birthday's day
 * (`YYYY-MM-DD`, a time after it aside), or its year alone when `birthday_type` says it is not
 * exact (null on every exact one measured, 2026-12-19); null without one. Ages in the Scene are
 * worked out from it as from StashDB's (`ageInScene`); a Performer paired with StashDB's is written
 * with StashDB's birth date instead (`withStashDbPerformers`).
 */
export function birthDateOf(extras: TpdbPerformer["extras"]): string | null {
  const day = /^(\d{4})-\d{2}-\d{2}(?:$|[T ])/.exec(extras?.birthday?.trim() ?? "");
  if (!day || Number(day[1]) < 1900) return null;
  return extras?.birthday_type ? day[1]! : day[0].slice(0, 10);
}

const known = (identity: PerformerIdentity) => (identity.birthday || identity.stashdb || identity.links.length > 0 ? { identity } : {});

/**
 * A ThePornDB Scene in the `StashScene` shape, its ids `tpdb-`. A JAV title or a movie is a Scene
 * too, with its `sceneType`; a JAV title's code is its product code (`jav-movies.ts`).
 */
export function sceneFromThePornDB(s: TpdbScene): StashScene {
  const kind = sceneKindOf(s);
  const seen = new Set<string>();
  const performers: StashScene["performers"] = [];
  for (const p of s.performers ?? []) {
    const shared: Partial<TpdbPerformer> & { id: string; name: string } = p.parent ?? p;
    const id = thePornDbId(shared.id);
    if (seen.has(id)) continue;
    seen.add(id);
    const image = shared.image ?? p.image;
    performers.push({
      as: p.name && p.name !== shared.name ? p.name : null,
      performer: {
        id,
        name: shared.name,
        disambiguation: shared.disambiguation ?? null,
        gender: performerGender(p),
        deleted: false,
        merged_into_id: null,
        aliases: shared.aliases ?? [],
        birth_date: birthDateOf(shared.extras),
        ...(http(image) ? { images: [{ url: image }] } : {}),
        ...known(performerIdentity(shared.extras)),
      },
    });
  }
  const scene: StashScene = {
    id: thePornDbId(s.id),
    title: s.title ?? null,
    details: s.description ?? null,
    release_date: s.date ?? null,
    production_date: null,
    duration: s.duration ?? null,
    fingerprints: (s.hashes ?? []).map((h) => ({ hash: h.hash, algorithm: h.type.toUpperCase(), duration: h.duration ?? 0, submissions: 1, reports: 0 })),
    code: kind.sceneType === "JAV" ? productCode(s.external_id, s.title) : null,
    director: s.directors?.[0]?.name ?? null,
    deleted: false,
    created: s.created,
    updated: s.last_updated,
    urls: http(s.url) ? [{ url: s.url, site: { name: "Studio" } }] : [],
    studio: studioOf(s.site),
    performers,
    tags: (s.tags ?? []).filter((t) => t.uuid && t.name).map((t) => ({ id: thePornDbId(t.uuid), name: t.name })),
    images: images(s),
    ...kind,
  };
  return scene;
}

/** One Scene, JAV title or movie by its UUID, from its own list (ThePornDB answers no other); null when it has none. */
export async function thePornDBSceneIn(tpdb: ThePornDB, list: ThePornDBList, uuid: string): Promise<StashScene | null> {
  const found = await tpdb.get<{ data?: TpdbScene }>(`/${list}/${uuid.toLowerCase()}`);
  return found?.data?.id ? sceneFromThePornDB(found.data) : null;
}

/** ThePornDB's Scene lists as the adapter and the history walks (`history.ts`) read them. */
export interface ThePornDBLists {
  /** A site's or shared Performer's number, looked up by its UUID once; null when ThePornDB has none. */
  numberOf(kind: "sites" | "performers", id: string): Promise<number | null>;
  /**
   * ThePornDB's Tags known by these plain names (`plain`), each its number and a name to ask it
   * by: the numbers stored from Scenes a Viewer's request fetched (`numbersOf`), else, when the
   * first name has none, one look-up of `/tags?q=<name>` (stored then), a Tag of `uuid` counted
   * whatever its name. None when ThePornDB has no such Tag.
   */
  tagsNamed(name: string, plains: string[], uuid?: string): Promise<[number, string][]>;
  /** One page of `/scenes` (or `/jav`, `/movies`), at most 25 a page, with ThePornDB's count of the whole list (within its 10,000 cap). */
  scenes(query: Record<string, string | number>, pageNo: number, perPage: number, list?: ThePornDBList): Promise<ThePornDBPage>;
}

export function thePornDBLists(tpdb: ThePornDB, ids: ThePornDBIds): ThePornDBLists {
  return {
    async numberOf(kind, id) {
      const key = `${kind}/${uuidOf(id)}`;
      const known = await ids.get(key);
      if (known !== undefined) return known;
      const found = await tpdb.get<{ data?: { id?: unknown; _id?: unknown } }>(`/${kind}/${uuidOf(id)}`);
      const n = Number(kind === "sites" ? found?.data?.id : found?.data?._id);
      if (!Number.isFinite(n)) return null;
      await ids.put(key, n);
      return n;
    },
    async tagsNamed(name, plains, uuid) {
      const out = new Map<number, string>();
      for (const p of plains) {
        const n = await ids.get(`tags/${p}`);
        if (n !== undefined) out.set(n, name);
      }
      if (plains[0] !== undefined && (await ids.get(`tags/${plains[0]}`)) !== undefined) return [...out];
      const found = await tpdb.get<{ data?: { id?: unknown; uuid?: unknown; name?: unknown }[] }>("/tags", { q: name });
      for (const t of Array.isArray(found?.data) ? found.data : []) {
        const n = Number(t.id);
        const tagName = typeof t.name === "string" ? t.name : "";
        if (!Number.isSafeInteger(n) || !plain(tagName) || !(plains.includes(plain(tagName)) || (uuid !== undefined && String(t.uuid).toLowerCase() === uuid))) continue;
        await ids.put(`tags/${plain(tagName)}`, n);
        out.set(n, tagName);
      }
      return [...out];
    },
    async scenes(query, pageNo, perPage, list = "scenes") {
      const size = Math.min(perPage, PER_PAGE);
      if (pageNo > Math.floor(RESULT_CAP / size)) return EMPTY;
      const answer = await tpdb.get<{ data?: TpdbScene[]; meta?: { total?: number } }>(`/${list}`, { ...query, page: pageNo, per_page: size });
      const items = Array.isArray(answer?.data) ? answer.data : [];
      const total = Number(answer?.meta?.total);
      return { count: Number.isFinite(total) ? Math.min(total, RESULT_CAP) : (pageNo - 1) * size + items.length, scenes: items.map(sceneFromThePornDB), numbers: items.flatMap(numbersOf) };
    },
  };
}

/** Which of ThePornDB's lists an adapter reads, and how it learns a Scene's list from its id. */
export interface ThePornDBSourceOptions {
  /** The list its searches and its Studios' and Performers' Scenes are read from (default `/scenes`). */
  list?: ThePornDBList;
  /**
   * The list a Scene is on, by its id: ThePornDB answers a JAV title or movie by id only on its own
   * list (`/scenes/<uuid>` is a 404, measured 2026-12-19). Default: `/scenes`. The install's sources
   * read it from the kept item (`keptListOf`).
   */
  listOf?: (id: string) => Promise<ThePornDBList>;
}

export function thePornDBSource(tpdb: ThePornDB, ids: ThePornDBIds, options: ThePornDBSourceOptions = {}): CatalogueSource {
  const lists = thePornDBLists(tpdb, ids);
  const { numberOf } = lists;
  const list = options.list ?? "scenes";
  const scenes = (query: Record<string, string | number>, pageNo: number, perPage: number) => lists.scenes(query, pageNo, perPage, list);

  async function sceneById(id: string): Promise<StashScene | null> {
    if (!owns(id)) return null;
    return thePornDBSceneIn(tpdb, options.listOf ? await options.listOf(id) : "scenes", uuidOf(id));
  }

  return {
    name: "theporndb",
    owns,
    async performersNamed(name) {
      const key = name.toLowerCase();
      const answer = await tpdb.get<{ data?: TpdbPerformer[] }>("/performers", { q: name, page: 1, per_page: NAMED_PERFORMERS });
      return (answer?.data ?? []).filter((p) => [p.name, ...(p.aliases ?? [])].some((n) => n.toLowerCase() === key)).map((p) => thePornDbId(p.id));
    },
    async scenesOn(date, performerIds, perPage) {
      const out: StashScene[] = [];
      for (const id of performerIds.filter(owns)) {
        const n = await numberOf("performers", id);
        if (n === null) continue;
        const got = await scenes({ date, ...TPDB_QUERY.performer(n) }, 1, perPage);
        for (const s of got.scenes) if (!out.some((o) => o.id === s.id)) out.push(s);
      }
      return out.slice(0, perPage);
    },
    async studioScenes(id, pageNo, perPage) {
      if (!owns(id)) return EMPTY;
      const n = await numberOf("sites", id);
      return n === null ? EMPTY : scenes({ ...TPDB_QUERY.site(n), ...TPDB_QUERY.oldestCreated }, pageNo, perPage);
    },
    async performerScenes(id, pageNo, perPage) {
      if (!owns(id)) return EMPTY;
      const n = await numberOf("performers", id);
      return n === null ? EMPTY : scenes({ ...TPDB_QUERY.performer(n), ...TPDB_QUERY.oldestCreated }, pageNo, perPage);
    },
    scene: sceneById,
    async sceneByNumber(n) {
      // `/scenes/<number>` answers as `/scenes/<uuid>` does (namer's `metadataapi.py` asks it so).
      if (!Number.isSafeInteger(n) || n <= 0) return null;
      const found = await tpdb.get<{ data?: TpdbScene }>(`/scenes/${n}`);
      return found?.data?.id ? sceneFromThePornDB(found.data) : null;
    },
    async search(term, perPage) {
      return (await scenes({ q: term }, 1, perPage)).scenes;
    },
    async scenesByHashes(files) {
      // One lookup per hash (`/scenes/hash/<hash>`), the first that finds a Scene answering for its file.
      const out: StashScene[][] = [];
      for (const hashes of files) {
        let found: StashScene[] = [];
        for (const h of hashes) {
          const answer = await tpdb.get<{ data?: TpdbScene[] | TpdbScene }>(`/scenes/hash/${encodeURIComponent(h.hash)}`, { type: h.algorithm });
          const list = Array.isArray(answer?.data) ? answer.data : answer?.data ? [answer.data] : [];
          found = list.map(sceneFromThePornDB);
          if (found.length > 0) break;
        }
        out.push(found);
      }
      return out;
    },
    async changesSince(since, pageNo, perPage) {
      // `/changes` lists ids only, `CHANGES_PER_PAGE` a page: this call's ids are read from the
      // pages that hold them, and each Scene is fetched again, most recently changed first.
      const from = (pageNo - 1) * perPage;
      const first = Math.floor(from / CHANGES_PER_PAGE) + 1;
      const ids: string[] = [];
      for (let p = first; ; p++) {
        const got = await tpdb.changes("scenes", since, p);
        ids.push(...got.ids);
        if (!got.more || p * CHANGES_PER_PAGE >= from + perPage) break;
      }
      const offset = from - (first - 1) * CHANGES_PER_PAGE;
      const scenes: StashScene[] = [];
      for (const uuid of ids.slice(offset, offset + perPage)) {
        const s = await sceneById(thePornDbId(uuid));
        if (s) scenes.push(s);
      }
      scenes.sort((x, y) => Date.parse(y.updated) - Date.parse(x.updated));
      return { count: from + scenes.length, scenes };
    },
  };
}
