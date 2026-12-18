// ThePornDB as a Catalogue source (`catalogue/source.ts`): its REST API through the paced client
// (`client.ts`), each Scene mapped to the `StashScene` shape every other part reads, with ids that
// name ThePornDB (`tpdb-<uuid>`, `scene-id.ts`). A StashDB or Local id is never sent to ThePornDB.
//
// - **One request per call where it can be.** The client never waits: a request whose turn has
//   not come throws `paced` or `cooling_down` (`ThePornDBError`), and the caller comes back
//   after `retryInMs`. A call that needs a site's or Performer's number first (ThePornDB's Scene
//   list filters by number, a Scene names them by UUID) keeps the number (`ThePornDBIds`), so a
//   call thrown back after the look-up does not look it up again.
// - **Performers are the shared ones.** A Scene lists each site's own Performer with the shared
//   Performer as its `parent`; the add-on's Performer is the shared one (its id, name, aliases),
//   and the site's name for them is what the Scene credits them as.
// - **A Studio's parent** is the site's parent, else its network (a site's sites hang from it).

import { thePornDbId, sourceOfId, THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import type { KvService } from "../host.ts";
import type { ScenePage, StashImage, StashScene } from "../stashdb/client.ts";
import { productCode, sceneTypeOf, type ThePornDBList } from "./jav-movies.ts";
import { CHANGES_PER_PAGE, PER_PAGE, RESULT_CAP, type ThePornDB, type TpdbPerformer, type TpdbScene, type TpdbSite } from "./client.ts";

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
  performer: (n: number) => ({ performer_id: n }),
  /** Oldest created first: an order an edit does not change, so a walk reads each Scene once. */
  oldestCreated: { orderBy: "former_created" },
  /** Newest release date first: a whole history's walk (`history.ts`). */
  newestReleased: { orderBy: "recently_released" },
  /** Released on or before a day (`<=`), or before it (`<`): a walk past the 10,000-result cap. */
  releasedUpTo: (date: string, operation: "<=" | "<") => ({ date, date_operation: operation }),
} as const;

/** Performers asked of ThePornDB for one name: the exact one is near the top of a name search. */
const NAMED_PERFORMERS = 10;

/**
 * Where a site's or Performer's ThePornDB number is kept once looked up (they never change), and
 * which list a kept JAV title or movie is in: ThePornDB answers one by id only from its own list
 * (`/jav/<uuid>`; `/scenes/<uuid>` is a 404, measured 2026-12-19), and the id does not say.
 */
export interface ThePornDBIds {
  get(key: string): Promise<number | undefined>;
  put(key: string, n: number): Promise<void>;
  /** The list a Scene's UUID is in: `/scenes` unless remembered otherwise. */
  listOf(uuid: string): Promise<ThePornDBList>;
  /** Remembers the list of each JAV title and movie among these Scenes (a Scene needs nothing). */
  rememberLists(scenes: StashScene[]): Promise<void>;
}

const listOfScene = (s: StashScene): ThePornDBList | null => (s.sceneType === "JAV" ? "jav" : s.sceneType === "Movie" ? "movies" : null);

/**
 * Numbers kept in the install's storage, one small key each (`theporndb/n/<kind>/<uuid>`); the
 * lists of JAV titles and movies grouped by the UUID's first two hex digits (`theporndb/list/3e`).
 */
export function kvIds(kv: KvService): ThePornDBIds {
  const key = (k: string) => `theporndb/n/${k}`;
  const listKey = (uuid: string) => `theporndb/list/${uuid.slice(0, 2).toLowerCase()}`;
  const readLists = async (k: string): Promise<Record<string, ThePornDBList>> => {
    try {
      const raw = await kv.get(k);
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, ThePornDBList>) : {};
    } catch {
      return {};
    }
  };
  return {
    async listOf(uuid) {
      const list = (await readLists(listKey(uuid)))[uuid.toLowerCase()];
      return list === "jav" || list === "movies" ? list : "scenes";
    },
    async rememberLists(scenes) {
      const changed = new Map<string, Record<string, ThePornDBList>>();
      for (const s of scenes) {
        const list = listOfScene(s);
        if (!list || !owns(s.id)) continue;
        const uuid = uuidOf(s.id);
        const k = listKey(uuid);
        const group = changed.get(k) ?? (await readLists(k));
        if (group[uuid] === list) continue;
        group[uuid] = list;
        changed.set(k, group);
      }
      for (const [k, group] of changed) {
        try {
          await kv.put(k, JSON.stringify(group));
        } catch {
          // Storage full or busy: remembered with the next keep.
        }
      }
    },
    async get(k) {
      try {
        const raw = await kv.get(key(k));
        const n = raw === null ? NaN : Number(raw);
        return Number.isFinite(n) ? n : undefined;
      } catch {
        return undefined;
      }
    },
    async put(k, n) {
      try {
        await kv.put(key(k), String(n));
      } catch {
        // Storage full or busy: looked up again next time.
      }
    },
  };
}

/** Numbers kept for this adapter's life only (the tests). */
export function memoryIds(): ThePornDBIds {
  const held = new Map<string, number>();
  const lists = new Map<string, ThePornDBList>();
  return {
    get: async (k) => held.get(k),
    put: async (k, n) => void held.set(k, n),
    listOf: async (uuid) => lists.get(uuid.toLowerCase()) ?? "scenes",
    rememberLists: async (scenes) => {
      for (const s of scenes) {
        const list = listOfScene(s);
        if (list && owns(s.id)) lists.set(uuidOf(s.id), list);
      }
    },
  };
}

const owns = (id: string) => sourceOfId(id) === "theporndb";
const uuidOf = (id: string) => id.slice(THEPORNDB_PREFIX.length).toLowerCase();
const EMPTY: ScenePage = { count: 0, scenes: [] };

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
  };
}

/**
 * A ThePornDB Scene in the `StashScene` shape, its ids `tpdb-`. A JAV title or a movie is a Scene
 * too, with its `sceneType`; a JAV title's code is its product code (`jav-movies.ts`).
 */
export function sceneFromThePornDB(s: TpdbScene): StashScene {
  const sceneType = sceneTypeOf(s.type);
  const seen = new Set<string>();
  const performers: StashScene["performers"] = [];
  for (const p of s.performers ?? []) {
    const shared: Partial<TpdbPerformer> & { id: string; name: string } = p.parent ?? p;
    const id = thePornDbId(shared.id);
    if (seen.has(id)) continue;
    seen.add(id);
    const gender = shared.extras?.gender ? (GENDER[shared.extras.gender.trim().toLowerCase()] ?? null) : null;
    const image = shared.image ?? p.image;
    performers.push({
      as: p.name && p.name !== shared.name ? p.name : null,
      performer: {
        id,
        name: shared.name,
        disambiguation: shared.disambiguation ?? null,
        gender,
        deleted: false,
        merged_into_id: null,
        aliases: shared.aliases ?? [],
        ...(http(image) ? { images: [{ url: image }] } : {}),
      },
    });
  }
  return {
    id: thePornDbId(s.id),
    title: s.title ?? null,
    details: s.description ?? null,
    release_date: s.date ?? null,
    production_date: null,
    duration: s.duration ?? null,
    fingerprints: (s.hashes ?? []).map((h) => ({ hash: h.hash, algorithm: h.type.toUpperCase(), duration: h.duration ?? 0, submissions: 1, reports: 0 })),
    code: sceneType === "JAV" ? productCode(s.external_id, s.title) : null,
    director: s.directors?.[0]?.name ?? null,
    deleted: false,
    created: s.created,
    updated: s.last_updated,
    urls: http(s.url) ? [{ url: s.url, site: { name: "Studio" } }] : [],
    studio: studioOf(s.site),
    performers,
    tags: (s.tags ?? []).filter((t) => t.uuid && t.name).map((t) => ({ id: thePornDbId(t.uuid), name: t.name })),
    images: images(s),
    ...(sceneType ? { sceneType } : {}),
  };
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
  /** One page of `/scenes` (or `/jav`, `/movies`), at most 25 a page, with ThePornDB's count of the whole list (within its 10,000 cap). */
  scenes(query: Record<string, string | number>, pageNo: number, perPage: number, list?: ThePornDBList): Promise<ScenePage>;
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
    async scenes(query, pageNo, perPage, list = "scenes") {
      const size = Math.min(perPage, PER_PAGE);
      if (pageNo > Math.floor(RESULT_CAP / size)) return EMPTY;
      const answer = await tpdb.get<{ data?: TpdbScene[]; meta?: { total?: number } }>(`/${list}`, { ...query, page: pageNo, per_page: size });
      const items = Array.isArray(answer?.data) ? answer.data : [];
      const total = Number(answer?.meta?.total);
      return { count: Number.isFinite(total) ? Math.min(total, RESULT_CAP) : (pageNo - 1) * size + items.length, scenes: items.map(sceneFromThePornDB) };
    },
  };
}

export function thePornDBSource(tpdb: ThePornDB, ids: ThePornDBIds): CatalogueSource {
  const { numberOf, scenes } = thePornDBLists(tpdb, ids);

  async function sceneById(id: string): Promise<StashScene | null> {
    if (!owns(id)) return null;
    return thePornDBSceneIn(tpdb, await ids.listOf(uuidOf(id)), uuidOf(id));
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
