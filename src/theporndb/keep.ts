// Keeping ThePornDB Scenes in the Catalogue: what a fetch from ThePornDB brought (a search, a
// Studio or Performer a Viewer opened; later Favourites and automatic Studios) written as `tpdb-`
// Scene items, the same items a StashDB Scene becomes (`catalogue/item.ts`), so StashFlow, the
// search, rule (f) and Play read them alike.
//
// - **What is left out:** a Scene Merged into StashDB's (`merge.ts`), always; with a StashDB key too, the Scenes StashDB holds (`gap-fill.ts`: StashDB is
//   the record, ThePornDB fills its gaps; JAV titles and movies too, as StashDB holds those as
//   well); creator sites (`isCreatorSite`) unless the Owner keeps them, JAV titles
//   and movies unless switched on (`jav-movies.ts`), Scenes the Owner's What to import
//   leaves out (`keepScene`), and Scenes dated after today unless the Owner lists those
//   (`readShowUpcoming`): a later fetch of the same Scene keeps it once its day has come.
// - **A Performer StashDB holds too** is written as StashDB's (`performer-pairs.ts`), with a StashDB key.
// - **Each write states the whole item** (Ether replaces every field), with its Available state
//   and its Local file mark, as the catalogue's own writes do (`catalogue/job.ts`, `apply`).
// - **Names by id.** StashFlow asks for a Scene list by a Studio's or Performer's id and the
//   adapter filters Scenes by name (`stash/scenes.ts`); StashDB answers its own ids' names, and
//   ThePornDB's are remembered here as their Scenes are kept (`thePornDBNames`), so a Viewer's list
//   never waits on ThePornDB.

import { SCENE_TYPE_FIELD, sceneToItem } from "../catalogue/item.ts";
import { KIND } from "../catalogue/kind.ts";
import { keepScene, readFilters } from "../catalogue/filters.ts";
import { noteScenePerformers } from "../catalogue/performer-presence.ts";
import { THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import { isUpcoming, readShowUpcoming, todayOf } from "../catalogue/upcoming.ts";
import type { Host, KindItemInput } from "../host.ts";
import { withLocalFile } from "../local/scenes.ts";
import { LocalFileStore } from "../local/store.ts";
import { ReleaseStore } from "../playback/store.ts";
import type { StashScene } from "../stashdb/client.ts";
import { readJSON } from "../storage.ts";
import { keptKind, LIST_OF_TYPE, listsKept, type ThePornDBList } from "./jav-movies.ts";
import { stashDbBeside, stashDbHolds } from "./gap-fill.ts";
import { mergedInto } from "./merged.ts";
import { stashDbPerformersOf, withStashDbPerformers } from "./performer-pairs.ts";
import { withStashDbTags } from "./tags.ts";

/** The What to import setting that keeps creator sites (`isCreatorSite`); off by default. */
export const CREATOR_SITES_SETTING = "creatorSites";

/** Whether the Owner keeps creator sites' Scenes. */
export async function readCreatorSites(host: Host): Promise<boolean> {
  try {
    const s = ((await host.settings?.get()) ?? {}) as Record<string, unknown>;
    return s[CREATOR_SITES_SETTING] === true;
  } catch {
    return false;
  }
}

/** The ThePornDB Studios above a Studio: its parent and its network. */
const above = (studio: NonNullable<StashScene["studio"]>) => [studio.parent, studio.network].filter((s): s is { id: string; name: string } => !!s);

/** The Studio above it that a Studio is named after with a colon (`ManyVids: <creator>`), if any. */
function platformNamedIn(studio: NonNullable<StashScene["studio"]>): { id: string; name: string } | null {
  const colon = studio.name.indexOf(":");
  if (colon <= 0) return null;
  const prefix = studio.name.slice(0, colon).trim().toLowerCase();
  return above(studio).find((s) => s.name.trim().toLowerCase() === prefix) ?? null;
}

/**
 * A creator's own page on a clip platform, told apart by structure alone (no platform is named
 * here): a Studio named after its parent or network, a colon, and the creator (`ManyVids: <creator>`);
 * or one whose parent or network is such a platform (`platforms`, learnt from the first kind, as
 * `learnPlatforms` keeps them), since a platform names some creators' pages plainly (on
 * 2026-12-01 one platform's network held both `<Platform>: <creator>` pages and plainly named
 * ones); or the platform itself. 87% of a day's ThePornDB Scenes were on such pages (ADR-0008).
 */
export function isCreatorSite(studio: StashScene["studio"], platforms: ReadonlySet<string> = new Set()): boolean {
  if (!studio) return false;
  if (platformNamedIn(studio)) return true;
  return platforms.has(studio.id) || above(studio).some((s) => platforms.has(s.id));
}

/** The clip platforms learnt so far, by ThePornDB id (`isCreatorSite`). */
export const PLATFORMS_KEY = "theporndb/platforms";
/** Studios named `<it>: <creator>` that make a parent or network a platform: one may be a series of a studio's own. */
export const PLATFORM_SITES = 2;
/** Bounds on what is kept: a handful of platforms are known (ADR-0008). */
const MAX_PLATFORMS = 200;
const MAX_WATCHED = 500;

interface Platforms {
  v: 1;
  /** Platforms by id, with their names. */
  platforms: Record<string, string>;
  /** A parent or network seen with fewer than `PLATFORM_SITES` Studios named after it so far: their ids. */
  named: Record<string, string[]>;
}

const fitsPlatforms = (v: Platforms) => v?.v === 1 && typeof v.platforms === "object" && typeof v.named === "object";
const readPlatformState = async (host: Host): Promise<Platforms> => (await readJSON<Platforms>(host.kv, PLATFORMS_KEY, fitsPlatforms)) ?? { v: 1, platforms: {}, named: {} };

/** The clip platforms learnt so far. */
export async function readPlatforms(host: Host): Promise<Set<string>> {
  return new Set(Object.keys((await readPlatformState(host)).platforms));
}

/**
 * Learns the platforms these Scenes show: a parent or network with `PLATFORM_SITES` Studios named
 * after it with a colon is one. Answers every platform known. Never throws.
 */
export async function learnPlatforms(host: Host, scenes: StashScene[]): Promise<Set<string>> {
  const known = await readPlatformState(host);
  let changed = false;
  for (const s of scenes) {
    const platform = s.studio ? platformNamedIn(s.studio) : null;
    if (!platform || known.platforms[platform.id] !== undefined || Object.keys(known.platforms).length >= MAX_PLATFORMS) continue;
    const named = known.named[platform.id] ?? [];
    if (named.includes(s.studio!.id)) continue;
    named.push(s.studio!.id);
    changed = true;
    if (named.length >= PLATFORM_SITES) {
      known.platforms[platform.id] = platform.name;
      delete known.named[platform.id];
    } else if (known.named[platform.id] || Object.keys(known.named).length < MAX_WATCHED) known.named[platform.id] = named;
  }
  if (changed) {
    try {
      await host.kv.put(PLATFORMS_KEY, JSON.stringify(known));
    } catch {
      // Storage full or busy: learnt again from the next Scenes.
    }
  }
  return new Set(Object.keys(known.platforms));
}

/** Which Scenes are left out as a creator site's (none while the Owner keeps those), the platforms these Scenes show learnt first. */
export async function creatorSiteLeftOut(host: Host, scenes: StashScene[]): Promise<(s: StashScene) => boolean> {
  const platforms = await learnPlatforms(host, scenes);
  if (await readCreatorSites(host)) return () => false;
  return (s) => isCreatorSite(s.studio, platforms);
}

export type NameKind = "studio" | "performer" | "tag";

/** ThePornDB names grouped by the UUID's first two hex digits, one key a group (`theporndb/names/studio/3e`). */
const namesKey = (kind: NameKind, id: string) => `theporndb/names/${kind}/${id.slice(THEPORNDB_PREFIX.length, THEPORNDB_PREFIX.length + 2).toLowerCase()}`;

async function readGroup(host: Host, key: string): Promise<Record<string, string>> {
  return (await readJSON<Record<string, string>>(host.kv, key, (v) => typeof v === "object" && !Array.isArray(v))) ?? {};
}

/** The names of these ThePornDB ids that kept Scenes named, in order; an unknown id is left out. */
export async function thePornDBNames(host: Host, kind: NameKind, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const groups = new Map<string, Record<string, string>>();
  for (const id of ids) {
    const key = namesKey(kind, id);
    if (!groups.has(key)) groups.set(key, await readGroup(host, key));
    const name = groups.get(key)![id.toLowerCase()];
    if (name) out.set(id, name);
  }
  return out;
}

/**
 * The ThePornDB names kept so far that hold `text` (any case), at most `max`: What to import's
 * pickers offer them when ThePornDB cannot be asked (`catalogue/scope-options.ts`). Reads every
 * group of the kind, at most 256 small keys.
 */
export async function keptThePornDBNamesHolding(host: Host, kind: NameKind, text: string, max: number): Promise<string[]> {
  const q = text.trim().toLowerCase();
  const out = new Set<string>();
  if (!q) return [];
  let keys: string[];
  try {
    keys = await host.kv.list(`theporndb/names/${kind}/`);
  } catch {
    return [];
  }
  for (const key of keys.sort()) {
    for (const name of Object.values(await readGroup(host, key))) if (name.toLowerCase().includes(q)) out.add(name);
    if (out.size >= max) break;
  }
  return [...out].slice(0, max);
}

/** Remember the ThePornDB Studio, Performer and Tag names these Scenes give (StashDB ids are skipped). */
export async function rememberNames(host: Host, scenes: StashScene[]): Promise<void> {
  const named: [NameKind, string, string][] = [];
  for (const s of scenes) {
    if (s.studio) named.push(["studio", s.studio.id, s.studio.name]);
    if (s.studio?.parent) named.push(["studio", s.studio.parent.id, s.studio.parent.name]);
    for (const { performer } of s.performers) named.push(["performer", performer.id, performer.name]);
    for (const t of s.tags) named.push(["tag", t.id, t.name]);
  }
  const changed = new Map<string, Record<string, string>>();
  for (const [kind, id, name] of named) {
    if (!id.toLowerCase().startsWith(THEPORNDB_PREFIX)) continue;
    const key = namesKey(kind, id);
    const group = changed.get(key) ?? (await readGroup(host, key));
    if (group[id.toLowerCase()] === name) continue;
    group[id.toLowerCase()] = name;
    changed.set(key, group);
  }
  for (const [key, group] of changed) {
    try {
      await host.kv.put(key, JSON.stringify(group));
    } catch {
      // Storage full or busy: the names come again with the next keep.
    }
  }
}

/**
 * Set once the Catalogue holds a ThePornDB Scene, and cleared when none is left shown (each Merged
 * into StashDB's, `merge.ts`), so the sync's want and the Status page know a ThePornDB
 * Catalogue exists in one small read (`theporndb/sync.ts`) without asking Ether.
 */
export const HELD_KEY = "theporndb/held";

/** Whether the Catalogue has held ThePornDB Scenes (`HELD_KEY`). */
export async function holdsThePornDBScenes(host: Host): Promise<boolean> {
  try {
    return (await host.kv.get(HELD_KEY)) !== null;
  } catch {
    return false;
  }
}

/** What a keep wrote and left out. */
export interface Kept {
  written: KindItemInput[];
  leftOut: number;
  /** The ids of the Scenes on creator sites the Owner does not keep (`isCreatorSite`), kept for a Local file or not. */
  creatorSites: Set<string>;
  /** With a StashDB key too: the ThePornDB Studios of these Scenes never imported automatically (`StashDbHolds.notAutomatic`). */
  notAutomatic: Set<string>;
}

/** Keeps these ThePornDB Scenes as Scene items, leaving out what the Catalogue does not hold. */
export async function keepThePornDBScenes(host: Host, given: StashScene[], nowMs: number): Promise<Kept> {
  const kinds = host.kinds;
  if (!kinds) throw new Error("kinds service missing: the manifest must declare the scene kind");
  // A Scene Merged into StashDB's is never written again, with a StashDB key or without (`merge.ts`).
  const merged = await mergedInto(host.kv, given.map((s) => s.id));
  const unmerged = merged.size === 0 ? given : given.filter((s) => !merged.has(s.id.toLowerCase()));
  // With a StashDB key, Tags StashDB holds are StashDB's before the excluded Tags are read (`tags.ts`).
  const scenes = await withStashDbTags(host, unmerged, nowMs);
  const filters = await readFilters(host);
  const showUpcoming = await readShowUpcoming(host);
  const today = todayOf(nowMs);
  const files = new LocalFileStore(host.kv);
  const local = await files.scenesWithFiles(scenes.map((s) => s.id));
  const leftOut = await creatorSiteLeftOut(host, scenes);
  const creatorSites = new Set(scenes.filter(leftOut).map((s) => s.id));
  const lists = await listsKept(host);
  const fits = (s: StashScene) => keptKind(s, lists) && !creatorSites.has(s.id) && keepScene(s, filters) && (showUpcoming || !isUpcoming(s, today));
  // StashDB is asked only about the Scenes that would be kept otherwise.
  const beside = await stashDbBeside(host);
  const asked = scenes.filter((s) => !s.deleted && !local.has(s.id) && fits(s));
  const stashdb = await stashDbHolds(host, asked, nowMs, beside);
  const wanted = scenes.filter((s) => !s.deleted && (local.has(s.id) || (fits(s) && !stashdb.scenes.has(s.id))));
  // Their Performers that are StashDB's too are written as StashDB's (`performer-pairs.ts`); a
  // Scene StashDB surely holds (one Match) pairs the Performers both name.
  const held = new Map([...stashdb.matches].filter(([, found]) => found.length === 1).map(([id, found]) => [id, found[0]!] as const));
  const twins = beside && wanted.length + held.size > 0 ? await stashDbPerformersOf(host, beside, [...wanted, ...asked.filter((s) => held.has(s.id))], held, nowMs) : new Map();
  if (wanted.length === 0) return { written: [], leftOut: given.length, creatorSites, notAutomatic: stashdb.notAutomatic };
  const available = await new ReleaseStore(host).availability(wanted.map((s) => s.id));
  const items = wanted.map((each) => {
    const s = withStashDbPerformers(each, twins);
    return local.has(s.id) ? withLocalFile(sceneToItem(s, true, filters)) : sceneToItem(s, available.has(s.id), filters);
  });
  await kinds.upsert(KIND, items);
  await Promise.resolve(host.kv.put(HELD_KEY, "1")).catch(() => undefined);
  await rememberNames(host, wanted);
  // Hidden Performers named by these Scenes are shown again (`performer-presence.ts`).
  await noteScenePerformers(host, items).catch(() => undefined);
  return { written: items, leftOut: given.length - wanted.length, creatorSites, notAutomatic: stashdb.notAutomatic };
}

/**
 * The Catalogue's item of a ThePornDB Scene (`tpdb-<uuid>`), or null when it holds none: one keyset
 * read from just before the id (its id less the last character), so the id is the first item read
 * unless another id shares all but its last character.
 */
export async function keptThePornDBItem(host: Host, id: string): Promise<KindItemInput | null> {
  const kinds = host.kinds;
  if (!kinds) return null;
  const prefix = id.slice(0, -1);
  let cursor = prefix;
  for (let i = 0; i < 16; i++) {
    const first = (await kinds.items(KIND, cursor, 1)).items[0];
    if (first?.id === id) return first;
    if (first === undefined || !first.id.startsWith(prefix) || first.id > id) return null;
    cursor = first.id;
  }
  return null;
}

/**
 * The list a kept ThePornDB Scene is read from by id: its Scene type's (`/jav`, `/movies`), else
 * `/scenes`. ThePornDB answers a JAV title or movie by id only on its own list (2026-12-19).
 */
export async function keptListOf(host: Host, id: string): Promise<ThePornDBList> {
  const type = (await keptThePornDBItem(host, id.toLowerCase()).catch(() => null))?.fields?.[SCENE_TYPE_FIELD];
  return typeof type === "string" && type in LIST_OF_TYPE ? LIST_OF_TYPE[type as keyof typeof LIST_OF_TYPE] : "scenes";
}
