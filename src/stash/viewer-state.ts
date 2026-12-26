// Watch history and Favourites, kept per Ether Viewer (plan §6, ADR-0002).
//
// **Who:** Ether's adapter proxy resolves the Viewer from their token and tells the plugin in
// `X-Ether-Viewer` (a numeric id; `frontendadapter/headers.go`, v0.3.16). A client cannot set
// that header itself: the proxy only forwards an allowlist of client headers.
//
// **Where:** plugin storage, which allows 10,000 keys and 50 MiB for everything the plugin keeps
// (Releases included). So history is grouped into 16 keys per Viewer by the first hex digit of
// the Scene id (`watch/<viewer>/a`), about 80 bytes per watched Scene; Favourites and Performer
// and Studio ratings are one key per Viewer (`favourites/<viewer>`), and saved filters (StashFlow's
// presets) another (`presets/<viewer>`).
//
// Writes read, change and put back a group, so two writes at once from the same Viewer can lose
// one; a resume point is saved again within seconds while playing, so that is tolerable.
//
// **Never dropped to make room.** If storage is full, a write first drops old Release records
// (`putMakingRoom`); if that is not enough the change fails with a plain `StorageFull` message,
// which the GraphQL answer passes on. Measured (`scripts/measure-storage.ts`): about 130 bytes
// per watched Scene, 39 per favourite, 42 per rating, about 420 per preset.

import type { Host, KindItemState, KvService } from "../host.ts";
import { utf8Length } from "../catalogue/item.ts";
import { KIND } from "../catalogue/kind.ts";
import { LOCAL_SCENE_PREFIX, THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import { etherTouchedBy } from "../scope/ether-touches.ts";
import { asPairedPerformers } from "../theporndb/performer-pair-store.ts";
import type { SceneState } from "./stash-scene.ts";

/** What one Viewer did with one Scene. Absent fields are Stash's defaults. */
export interface Watched {
  /** Seconds into the Scene where playback stopped. */
  resume?: number;
  /** Seconds watched, summed. */
  duration?: number;
  plays?: number;
  o?: number;
  /** 1–100, Stash's `rating100`. */
  rating?: number;
  /** When last played, ms. */
  playedAt?: number;
  /** When an O was last counted, ms (recorded from 2026-11-27). */
  oAt?: number;
  /** The ThePornDB Scenes whose history was Merged into this one, each once (`theporndb/merge.ts`). */
  mergedFrom?: string[];
}

/** A record's numbers: what lists sort and filter by. */
export type WatchedNumber = Exclude<keyof Watched, "mergedFrom">;

export type FavouriteKind = "performer" | "studio" | "tag";

export type Favourites = Record<FavouriteKind, string[]>;

/** Ratings (1–100) a Viewer gave Performers and Studios, by StashDB id. */
export type Ratings = Record<"performer" | "studio", Record<string, number>>;

/** A StashFlow preset, kept as StashFlow sent it: the plugin only stores and returns it. */
export interface Preset {
  id: string;
  mode: string;
  name: string;
  find_filter: Record<string, unknown> | null;
  object_filter: unknown;
  ui_options: unknown;
}

/** At most this many presets per Viewer. */
export const MAX_PRESETS = 200;
/**
 * A preset's stored form is at most this long. The plugin's storage is shared by every Viewer and
 * the Releases (50 MiB), and a full write sheds Release records to make room (`putMakingRoom`),
 * so what one Viewer can keep is bounded: 200 of these are 1.6 MiB. One with forty Tags, forty
 * Performers and forty Studios by id is about 5 KB.
 */
export const MAX_PRESET_BYTES = 8 * 1024;
/** A preset's name is at most this many characters. */
export const MAX_PRESET_NAME = 100;

/** A preset that is not stored, with the reason as the Viewer reads it in the app. */
export class PresetRefused extends Error {}

const watchKey = (viewer: string, sceneId: string) => {
  // A Local Scene's by its MD5's first digit, a ThePornDB Scene's by its UUID's: the `c` of `local-`
  // or the `d` of `tpdb-` would put every one in one key.
  const hex = sceneId.toLowerCase().replace(LOCAL_SCENE_PREFIX, "").replace(THEPORNDB_PREFIX, "").replace(/[^0-9a-f]/g, "");
  return `watch/${viewer}/${hex[0] ?? "0"}`;
};
const favouritesKey = (viewer: string) => `favourites/${viewer}`;
const presetsKey = (viewer: string) => `presets/${viewer}`;
const HEX = "0123456789abcdef";

/** The plugin's record with Ether's: the higher play count, the later play, Ether's rating when none here. */
export function merged(w: Watched | undefined, e: KindItemState | undefined): SceneState {
  const own = stateOf(w);
  if (!e) return own;
  const ownAt = w?.playedAt ?? 0;
  const at = Math.max(ownAt, e.lastPlayedAt ?? 0);
  return {
    ...own,
    play_count: Math.max(own.play_count, e.playCount),
    last_played_at: at > 0 ? new Date(at).toISOString() : null,
    rating100: own.rating100 ?? (e.rating && e.rating > 0 ? Math.round(e.rating * 10) : null),
  };
}

export function stateOf(w: Watched | undefined): SceneState {
  return {
    rating100: w?.rating ?? null,
    o_counter: w?.o ?? 0,
    play_count: w?.plays ?? 0,
    play_duration: w?.duration ?? 0,
    resume_time: w?.resume ?? null,
    last_played_at: w?.playedAt ? new Date(w.playedAt).toISOString() : null,
  };
}

// Each strict (`kv-records.ts`): a Viewer's change never writes over what could not be read.
const watchKept = kvRecords<Record<string, Watched>>(isKeyed, () => ({}), { dropEmpty: true });
const favouritesKept = kvRecords<Partial<Favourites> & { ratings?: Partial<Ratings> }>(isKeyed, () => ({}));
/** One Scene's record in its group changed; what is back to the default is dropped, so an unrated, unplayed Scene takes no room. */
function changed(group: Record<string, Watched>, id: string, change: (w: Watched) => Watched): Watched {
  const next = change({ ...(group[id] ?? {}) });
  for (const k of Object.keys(next) as (keyof Watched)[]) if (next[k] === undefined || next[k] === 0) delete next[k];
  if (Object.keys(next).length === 0) delete group[id];
  else group[id] = next;
  return next;
}
const presetsKept = kvRecords<Preset[]>(Array.isArray, () => []);

/** One Viewer's history and Favourites. */
/**
 * The viewer's plays and ratings in Ether's own stores (`kinds.state`, `played`, `rate`; ether lab
 * after v0.3.20), shared with every Ether app: a Scene played in Ether's apps counts in StashFlow,
 * and a play or rating from StashFlow is one in Ether too. Resume points and O-counts stay here.
 */
export interface EtherState {
  state(ids: string[]): Promise<KindItemState[]>;
  played(id: string): Promise<void>;
  rate(id: string, rating: number): Promise<void>;
}

/** Ether's state calls for the adapter's viewer, or undefined when this Ether has none. */
export function etherStateOf(host: Host): EtherState | undefined {
  const k = host.kinds;
  if (!k?.state || !k.played || !k.rate) return undefined;
  return {
    state: async (ids) => (await k.state!.call(k, KIND, ids)) ?? [],
    played: async (id) => void (await k.played!.call(k, KIND, id)),
    rate: async (id, rating) => void (await k.rate!.call(k, KIND, id, rating)),
  };
}

export class ViewerState {
  readonly kv: KvService;
  readonly viewer: string;
  readonly ether: EtherState | undefined;
  constructor(kv: KvService, viewer: string, ether?: EtherState) {
    this.kv = kv;
    this.viewer = viewer;
    this.ether = ether;
  }

  /** The state of each of these Scenes, reading each group once, with Ether's plays and ratings. */
  async scenes(ids: string[]): Promise<Map<string, SceneState>> {
    const keys = [...new Set(ids.map((id) => watchKey(this.viewer, id)))];
    const groups = await Promise.all(keys.map((k) => watchKept.read(this.kv, k)));
    const all = Object.assign({}, ...groups) as Record<string, Watched>;
    const shared = new Map((await this.inEther(ids)).map((st) => [st.id, st]));
    return new Map(ids.map((id) => [id, merged(all[id], shared.get(id))]));
  }

  /** Change one Scene's record and save it; returns the new record. A play or rating is Ether's too. */
  async update(sceneId: string, change: (w: Watched) => Watched): Promise<Watched> {
    let before: Watched = {};
    let next: Watched = {};
    await watchKept.change(this.kv, watchKey(this.viewer, sceneId), (group) => {
      before = { ...(group[sceneId] ?? {}) };
      next = changed(group, sceneId, change);
      return group;
    });
    if (this.ether) {
      // Best-effort: Ether's stores are a mirror here; a failure leaves the plugin's record as it is.
      if ((next.plays ?? 0) > (before.plays ?? 0)) await this.ether.played(sceneId).catch(() => undefined);
      if ((next.rating ?? 0) !== (before.rating ?? 0)) await this.ether.rate(sceneId, (next.rating ?? 0) / 10).catch(() => undefined);
    }
    return next;
  }

  /** These Scenes' records (the plugin's own, not Ether's), reading each group once. */
  async records(ids: string[]): Promise<Record<string, Watched>> {
    const keys = [...new Set(ids.map((id) => watchKey(this.viewer, id)))];
    const all = Object.assign({}, ...(await Promise.all(keys.map((k) => watchKept.read(this.kv, k))))) as Record<string, Watched>;
    return Object.fromEntries(ids.flatMap((id) => (all[id] ? [[id, all[id]]] : [])));
  }

  /**
   * Change these Scenes' records, each as it is when its group is read, just before it is written
   * (each group read and written once); an empty one is dropped. The plugin's records only: Ether is
   * not told (a move of history, not a new play or rating).
   */
  async amend(changes: Map<string, (w: Watched) => Watched>): Promise<void> {
    const byKey = new Map<string, [string, (w: Watched) => Watched][]>();
    for (const [id, change] of changes) byKey.set(watchKey(this.viewer, id), [...(byKey.get(watchKey(this.viewer, id)) ?? []), [id, change]]);
    for (const [key, entries] of byKey) {
      await watchKept.change(this.kv, key, (group) => {
        for (const [id, change] of entries) changed(group, id, change);
        return group;
      });
    }
  }

  /**
   * What this Viewer did with each Scene, for lists and totals: the plugin's records with Ether's
   * plays and ratings, as a Scene shows them (`merged`). Ether lists no played Scenes, only the state
   * of ids asked (`kinds.state`, `internal/plugins/host_viewer_state.go`, v0.4.2-beta.10), so a Scene
   * without a record here is asked about when Ether told the plugin it was played or rated
   * (`etherTouchedBy`).
   */
  async history(): Promise<Record<string, Watched>> {
    const own = await this.all();
    if (!this.ether) return own;
    const told = await etherTouchedBy(this.kv, this.viewer).catch(() => [] as string[]);
    const out = { ...own };
    for (const e of await this.inEther([...new Set([...Object.keys(own), ...told])])) {
      const w = own[e.id];
      const state = merged(w, e);
      const next: Watched = { ...w };
      if (state.play_count > 0) next.plays = state.play_count;
      if (state.rating100 !== null) next.rating = state.rating100;
      if (state.last_played_at !== null) next.playedAt = Date.parse(state.last_played_at);
      if (Object.keys(next).length > 0) out[e.id] = next;
    }
    return out;
  }

  /** Ether's state of these Scenes, 500 a call (`MaxKindStateIDs`). Best-effort: without Ether's answer, the plugin's own records stand. */
  private async inEther(ids: string[]): Promise<KindItemState[]> {
    const out: KindItemState[] = [];
    for (let i = 0; this.ether && i < ids.length; i += 500) out.push(...(await this.ether.state(ids.slice(i, i + 500)).catch(() => [] as KindItemState[])));
    return out;
  }

  /** Every Scene this Viewer has a record for (all 16 groups). */
  async all(): Promise<Record<string, Watched>> {
    const groups = await Promise.all([...HEX].map((h) => watchKept.read(this.kv, `watch/${this.viewer}/${h}`)));
    return Object.assign({}, ...groups) as Record<string, Watched>;
  }

  /**
   * The Viewer's Favourites and ratings, a paired ThePornDB Performer read as their StashDB one
   * (`asPairedPerformers`; StashDB's own rating wins). Nothing is written here: a read that wrote
   * could overwrite a star given meanwhile. The fold is kept by the Viewer's next star or rating
   * (`setFavourite`, `setRating`), never by a job. `strict` (a write): a pairing that cannot be read
   * fails it, rather than leave a ThePornDB id to fold back after an unstar.
   */
  private async personal(strict = false): Promise<{ favourites: Favourites; ratings: Ratings }> {
    const f = await favouritesKept.read(this.kv, favouritesKey(this.viewer));
    const read = {
      favourites: { performer: f.performer ?? [], studio: f.studio ?? [], tag: f.tag ?? [] },
      ratings: { performer: f.ratings?.performer ?? {}, studio: f.ratings?.studio ?? {} },
    };
    const asking = asPairedPerformers(this.kv, [...read.favourites.performer, ...Object.keys(read.ratings.performer)]);
    const paired = strict ? await asking : await asking.catch(() => new Map<string, string>());
    return paired.size === 0 ? read : foldPaired(read, paired);
  }

  private async savePersonal(p: { favourites: Favourites; ratings: Ratings }): Promise<void> {
    await favouritesKept.change(this.kv, favouritesKey(this.viewer), () => ({ ...p.favourites, ratings: p.ratings }));
  }

  async favourites(): Promise<Favourites> {
    return (await this.personal()).favourites;
  }

  async ratings(): Promise<Ratings> {
    return (await this.personal()).ratings;
  }

  /** Star or unstar one item: a parent Studio alone, never its sub-studios with it (#151). A paired ThePornDB Performer is their StashDB one. */
  async setFavourite(kind: FavouriteKind, given: string, on: boolean): Promise<void> {
    const id = kind === "performer" ? await this.meant(given) : given;
    const p = await this.personal(true);
    const list = new Set(p.favourites[kind]);
    if (on) list.add(id);
    else list.delete(id);
    p.favourites[kind] = [...list];
    await this.savePersonal(p);
  }

  /** Rate a Performer or Studio 1–100; undefined clears it. */
  async setRating(kind: "performer" | "studio", given: string, rating: number | undefined): Promise<void> {
    const id = kind === "performer" ? await this.meant(given) : given;
    const p = await this.personal(true);
    if (rating === undefined) delete p.ratings[kind][id];
    else p.ratings[kind][id] = rating;
    await this.savePersonal(p);
  }

  /** The Performer a Viewer means by an id: a paired ThePornDB Performer is their StashDB one. Throws when the pairing cannot be read. */
  private async meant(id: string): Promise<string> {
    return (await asPairedPerformers(this.kv, [id])).get(id) ?? id;
  }

  async presets(): Promise<Preset[]> {
    return presetsKept.read(this.kv, presetsKey(this.viewer));
  }

  /** Save a new preset, or replace the one with the same id; returns what was stored. `PresetRefused` for one too large, or one past the 200th. */
  async savePreset(input: Omit<Preset, "id"> & { id?: string | null }): Promise<Preset> {
    let preset: Preset | undefined;
    await presetsKept.change(this.kv, presetsKey(this.viewer), (list) => {
      const id = input.id && list.some((p) => p.id === input.id)
        ? input.id
        : String(list.reduce((max, p) => Math.max(max, Number(p.id) || 0), 0) + 1);
      preset = { id, mode: input.mode, name: input.name, find_filter: input.find_filter ?? null, object_filter: input.object_filter ?? null, ui_options: input.ui_options ?? null };
      if ([...preset.name].length > MAX_PRESET_NAME) throw new PresetRefused(`A saved filter's name can be at most ${MAX_PRESET_NAME} characters.`);
      if (utf8Length(JSON.stringify(preset)) > MAX_PRESET_BYTES) {
        throw new PresetRefused(`This saved filter is too large to keep (over ${MAX_PRESET_BYTES / 1024} KB). Save it with fewer conditions.`);
      }
      const rest = list.filter((p) => p.id !== id);
      if (rest.length >= MAX_PRESETS) throw new PresetRefused(`At most ${MAX_PRESETS} saved filters can be kept. Delete one to save another.`);
      return [...rest, preset];
    });
    return preset!;
  }

  async deletePreset(id: string): Promise<boolean> {
    let found = false;
    await presetsKept.change(this.kv, presetsKey(this.viewer), (list) => {
      found = list.some((p) => p.id === id);
      return found ? list.filter((p) => p.id !== id) : null;
    });
    return found;
  }
}

/**
 * Every Viewer's favourite Performers and Studios together (their StashDB ids), for work done for
 * nobody in particular (`playback/prewarm.ts`). Reads one key per Viewer; a key that does not
 * parse counts as no favourites.
 * Storage failing throws: a Favourite missed would have its history's walk stopped and forgotten.
 */
export async function allFavourites(kv: KvService): Promise<{ performer: Set<string>; studio: Set<string> }> {
  const out = { performer: new Set<string>(), studio: new Set<string>() };
  for (const key of await kv.list("favourites/")) {
    const f = await favouritesKept.read(kv, key);
    for (const kind of ["performer", "studio"] as const) {
      const ids = f[kind];
      if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") out[kind].add(id);
    }
  }
  // A paired ThePornDB Performer is their StashDB one, as each Viewer's own read has it.
  const paired = await asPairedPerformers(kv, [...out.performer]);
  out.performer = new Set([...out.performer].map((id) => paired.get(id) ?? id));
  return out;
}

/** Favourites and ratings with each paired ThePornDB Performer as their StashDB one; StashDB's own rating wins. */
function foldPaired(p: { favourites: Favourites; ratings: Ratings }, paired: Map<string, string>): { favourites: Favourites; ratings: Ratings } {
  const performer = [...new Set(p.favourites.performer.map((id) => paired.get(id) ?? id))];
  const rated: Record<string, number> = {};
  for (const [id, rating] of Object.entries(p.ratings.performer)) if (!paired.has(id)) rated[id] = rating;
  for (const [id, rating] of Object.entries(p.ratings.performer)) {
    const to = paired.get(id);
    if (to && rated[to] === undefined) rated[to] = rating;
  }
  return { favourites: { ...p.favourites, performer }, ratings: { ...p.ratings, performer: rated } };
}

/** The Viewer Ether named for this request, or null (a direct call, or a test without one). */
export function viewerOf(headers: Record<string, string | string[]> | undefined): string | null {
  if (!headers) return null;
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== "x-ether-viewer") continue;
    const value = (Array.isArray(v) ? v[0] : v)?.trim();
    // Ether sends a numeric id; anything else would become part of a storage key, so refuse it.
    return value && /^[0-9]{1,20}$/.test(value) ? value : null;
  }
  return null;
}
