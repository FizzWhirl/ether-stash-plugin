// Keeping ThePornDB Scenes in the Catalogue: what a fetch from ThePornDB brought (a search, a
// Studio or Performer a Viewer opened; later Favourites and the feed) written as `tpdb-`
// Scene items, the same items a StashDB Scene becomes (`catalogue/item.ts`), so StashFlow, the
// search, rule (f) and Play read them alike.
//
// - **What is left out:** a Scene Merged into StashDB's (`merge.ts`), always; with a StashDB key too, the Scenes StashDB holds (`gap-fill.ts`: StashDB is
//   the record, ThePornDB fills its gaps; JAV titles and movies too, as StashDB holds those as
//   well); creator sites (`isCreatorSite`, `single-creator.ts`) on Off, and on "Only when looked
//   up" in the Recent days' walk alone (`recentDaysWalk`), JAV titles
//   and movies unless switched on (`jav-movies.ts`), Scenes the Owner's What to import
//   leaves out (`keepScene`), and Scenes dated after today unless the Owner lists those
//   (`readShowUpcoming`): a later fetch of the same Scene keeps it once its day has come.
// - **A Performer StashDB holds too** is written as StashDB's (`performer-pairs.ts`), with a StashDB key.
// - **This is where a ThePornDB Scene's item is built** (`catalogue/write-scenes.ts` writes it). Any
//   other change of one starts from the item Ether holds then (`rewriteHeld`; the Merge hides it), so
//   it keeps the Performers and Tags named here. One Ether refuses is left out alone, and so is one it
//   does not write in time, which is kept again on its own later (`catalogue/late-scenes.ts`).
// - **Names by id.** StashFlow asks for a Scene list by a Studio's or Performer's id and the
//   adapter filters Scenes by name (`stash/scenes.ts`); StashDB answers its own ids' names, and
//   ThePornDB's are remembered here as their Scenes are kept (`thePornDBNames`), so a Viewer's list
//   never waits on ThePornDB.
// - **New Scenes of Favourites are Prepared ahead** when the fetch says it finds new Scenes
//   (`newScenes`: the sync's reads of wanted histories, ThePornDB's Recent days, the
//   recent-release feed; never a history walk): a Scene ThePornDB added within
//   `NEW_SCENE_WITHIN_MS` is new, and is queued as a StashDB Favourite's new Scene is
//   (`queueForPrewarm`: released lately, not Available, a Favourite's Studio or Performer).
//   Background work steps one task at a time, so this and the catalogue sync never write the
//   queue at once.

import { heldSceneItem } from "../catalogue/held-item.ts";
import { keepStashDbScenes } from "../catalogue/keep-stashdb.ts";
import { keepScene, readFilters, type CatalogueFilters } from "../catalogue/filters.ts";
import { readSettings } from "../catalogue/scope.ts";
import { isUpcoming, readShowUpcoming, todayOf } from "../catalogue/upcoming.ts";
import { writeScenes } from "../catalogue/write-scenes.ts";
import type { Host, KindItemInput } from "../host.ts";
import { kvRecords } from "../kv-records.ts";
import { LocalFileStore } from "../local/store.ts";
import { preparesAhead, PREWARM_PER_SYNC, queueForPrewarm } from "../playback/prewarm-queue.ts";
import type { StashScene } from "../stashdb/client.ts";
import { plain } from "../matching/fold-name.ts";
import { keptKind, listOfItem, listsKept, type ThePornDBList } from "./jav-movies.ts";
import { stashDbBeside, stashDbHolds } from "./gap-fill.ts";
import { holdsUnlessFailing } from "./stashdb-failing.ts";
import { mergedInto } from "./merged.ts";
import { rememberNames } from "./names.ts";
import { stashDbPerformersOf, withStashDbPerformers } from "./performer-pairs.ts";
import { namedAfterItsPerformer, singleCreatorStudios } from "./single-creator.ts";
import { withStashDbTags } from "./tags.ts";

/** The ThePornDB tab's setting that decides where creator sites' Scenes are kept (`CreatorSites`). */
export const CREATOR_SITES_SETTING = "creatorSites";

/**
 * Where creator sites' Scenes are kept: nowhere ("off"); everywhere but the Recent days' walk
 * ("lookups", "Only when looked up", the default: what a Viewer looks up, a Favourite's
 * history, a Local file's Scene, a Release the feed Matched once its
 * Release is stored); or everywhere ("on"). The schema's values are `"false"`, `"lookups"` and
 * `"true"`.
 */
export type CreatorSites = "off" | "lookups" | "on";

/** Where the Owner keeps creator sites' Scenes. */
export async function readCreatorSites(host: Host): Promise<CreatorSites> {
  const v = (await readSettings(host))[CREATOR_SITES_SETTING];
  return v === "true" ? "on" : v === "false" ? "off" : "lookups";
}

/** The ThePornDB Studios above a Studio: its parent and its network. */
const above = (studio: NonNullable<StashScene["studio"]>) => [studio.parent, studio.network].filter((s): s is { id: string; name: string } => !!s);

/** The Studio above it that a Studio is named after with a colon (`ManyVids: <creator>`), if any. */
function platformNamedIn(studio: NonNullable<StashScene["studio"]>): { id: string; name: string } | null {
  const colon = studio.name.indexOf(":");
  if (colon <= 0) return null;
  // Spaces and punctuation aside: `My Dirty Hobby: <creator>` under `MyDirtyHobby`.
  const prefix = plain(studio.name.slice(0, colon));
  return (prefix && above(studio).find((s) => plain(s.name) === prefix)) || null;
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
const platformsKept = kvRecords<Platforms>(fitsPlatforms, () => ({ v: 1, platforms: {}, named: {} }));
const readPlatformState = (host: Host): Promise<Platforms> => platformsKept.read(host.kv, PLATFORMS_KEY);

/** The clip platforms learnt so far. */
export async function readPlatforms(host: Host): Promise<Set<string>> {
  return new Set(Object.keys((await readPlatformState(host)).platforms));
}

/**
 * Learns the platforms these Scenes show: a parent or network with `PLATFORM_SITES` Studios named
 * after it with a colon is one. Answers every platform known. Throws when storage
 * cannot say which are: their Scenes would be let in.
 */
export async function learnPlatforms(host: Host, scenes: StashScene[]): Promise<Set<string>> {
  let known: Platforms | undefined;
  try {
    await platformsKept.change(host.kv, PLATFORMS_KEY, (had) => (learnt((known = had), scenes) ? had : null));
  } catch (caught) {
    // Not read: thrown on. Read and not written (storage full or busy): learnt again from the next Scenes.
    if (!known) throw caught;
  }
  return new Set(Object.keys(known!.platforms));
}

/** Adds what these Scenes show to `known`; whether that was anything new. */
function learnt(known: Platforms, scenes: StashScene[]): boolean {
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
  return changed;
}

/**
 * Which Scenes are left out as a creator site's (`isCreatorSite`, `namedAfterItsPerformer`, and
 * rule B's verdicts kept, `singleCreatorStudios`), the platforms these Scenes show learnt first: none
 * while the Owner keeps them, nor on "Only when looked up" outside the Recent days' walk
 * (`recentDaysWalk`). `choice`: the setting, when the caller read it already.
 */
export async function creatorSiteLeftOut(host: Host, scenes: StashScene[], options: { recentDaysWalk?: boolean; choice?: CreatorSites; nowMs?: number } = {}): Promise<(s: StashScene) => boolean> {
  const platforms = await learnPlatforms(host, scenes);
  const choice = options.choice ?? (await readCreatorSites(host));
  const nowMs = options.nowMs ?? Date.now();
  if (choice === "on" || (choice === "lookups" && !options.recentDaysWalk)) return () => false;
  const single = await singleCreatorStudios(host, scenes, nowMs);
  return (s) => isCreatorSite(s.studio, platforms) || namedAfterItsPerformer(s) || (!!s.studio && single.has(s.studio.id.toLowerCase()));
}

/**
 * Set once the Catalogue holds a ThePornDB Scene, and cleared when none is left shown (each Merged
 * into StashDB's, `merge.ts`), so the sync's want and the Status page know a ThePornDB
 * Catalogue exists in one small read (`theporndb/sync.ts`) without asking Ether.
 */
export const HELD_KEY = "theporndb/held";

/** Whether the Catalogue has held ThePornDB Scenes (`HELD_KEY`). */
export async function holdsThePornDBScenes(host: Host): Promise<boolean> {
  return (await host.kv.get(HELD_KEY)) !== null;
}

/** Notes that these ThePornDB Scenes are held: that there are any, and the names their ids stand for. */
export async function noteThePornDBHeld(host: Host, scenes: StashScene[]): Promise<void> {
  if (!(await holdsThePornDBScenes(host).catch(() => false))) await Promise.resolve(host.kv.put(HELD_KEY, "1")).catch(() => undefined);
  await rememberNames(host, scenes);
}

/**
 * A ThePornDB Scene added within this long counts as new (`newScenes`): the sync reads a wanted
 * history's newest page every hour or so, and the Recent days are walked once each is over.
 */
export const NEW_SCENE_WITHIN_MS = 2 * 24 * 60 * 60 * 1000;

/** What a keep wrote and left out. */
export interface Kept {
  written: KindItemInput[];
  leftOut: number;
  /** With `inPlace`: the ids of StashDB's Scenes standing in for the Scenes left out because StashDB holds them, that the Catalogue holds now (`keepStashDbInPlace`). */
  inPlace: string[];
  /** The ids of the Scenes on creator sites the Owner does not keep (`isCreatorSite`), kept for a Local file or not. */
  creatorSites: Set<string>;
  /** With `partly`: the ids of the Scenes StashDB could not be asked about, which were not kept. */
  unchecked: Set<string>;
  /** The ids of the Scenes kept with a Performer StashDB could not be asked about, who may be StashDB's too: keeping them again pairs them. */
  unpaired: Set<string>;
  /** Why some are `unchecked` or `unpaired`. */
  failure?: unknown;
}

/**
 * Keeps these ThePornDB Scenes as Scene items, leaving out what the Catalogue does not hold.
 * `localFiles`: Scenes a Local file was just found to be (`local/scene-with-file.ts`), kept as a
 * Scene with a Local file even before its record is read back. `newScenes`: the fetch finds new
 * Scenes, so a Favourite's new one is Prepared ahead (`NEW_SCENE_WITHIN_MS`). `inPlace`: a Viewer's
 * search or page, which shows StashDB's Scene where StashDB holds one (`keepStashDbInPlace`).
 * `recentDaysWalk`: the Recent days' walk and its re-walks, which leave creator sites' Scenes out
 * on "Only when looked up" too (`readCreatorSites`); `creatorSites`: that setting, read already.
 * `partly`: when StashDB fails on the way, the Scenes it was asked about are kept and the rest
 * named (`Kept.unchecked`), rather than none kept and the failure thrown.
 */
export async function keepThePornDBScenes(host: Host, given: StashScene[], nowMs: number, options: { localFiles?: string[]; newScenes?: boolean; inPlace?: boolean; recentDaysWalk?: boolean; creatorSites?: CreatorSites; partly?: true } = {}): Promise<Kept> {
  // A Scene Merged into StashDB's is never written again, with a StashDB key or without (`merge.ts`).
  const merged = await mergedInto(host.kv, given.map((s) => s.id));
  const unmerged = merged.size === 0 ? given : given.filter((s) => !merged.has(s.id.toLowerCase()));
  // With a StashDB key, Tags StashDB holds are StashDB's before the excluded Tags are read (`tags.ts`).
  const scenes = await withStashDbTags(host, unmerged, nowMs, options.partly);
  const filters = await readFilters(host);
  const showUpcoming = await readShowUpcoming(host);
  // Read with the rest, before anything is written.
  const ahead = options.newScenes === true && (await preparesAhead(host));
  const today = todayOf(nowMs);
  const files = new LocalFileStore(host.kv);
  const local = new Set([...(await files.scenesWithFiles(scenes.map((s) => s.id))), ...(options.localFiles ?? [])]);
  const leftOut = await creatorSiteLeftOut(host, scenes, { recentDaysWalk: options.recentDaysWalk, choice: options.creatorSites, nowMs });
  const creatorSites = new Set(scenes.filter(leftOut).map((s) => s.id));
  const lists = await listsKept(host);
  const fits = (s: StashScene) => keptKind(s, lists) && !creatorSites.has(s.id) && keepScene(s, filters) && (showUpcoming || !isUpcoming(s, today));
  // StashDB is asked only about the Scenes that would be kept otherwise.
  const beside = await stashDbBeside(host);
  const asked = scenes.filter((s) => !s.deleted && !local.has(s.id) && fits(s));
  // A Viewer waits for no second try; anything else keeps the Scenes of a Studio's day StashDB always fails on.
  const stashdb = options.partly ? await stashDbHolds(host, asked, nowMs, beside, { partly: true }) : await holdsUnlessFailing(host, asked, nowMs, beside);
  const { unchecked } = stashdb;
  const wanted = scenes.filter((s) => !s.deleted && (local.has(s.id) || (fits(s) && !stashdb.scenes.has(s.id) && !unchecked.has(s.id))));
  // Their Performers that are StashDB's too are written as StashDB's (`performer-pairs.ts`); a
  // Scene StashDB surely holds (one Match) pairs the Performers both name.
  const held = new Map([...stashdb.matches].filter(([, found]) => found.length === 1).map(([id, found]) => [id, found[0]!] as const));
  const performers: Awaited<ReturnType<typeof stashDbPerformersOf>> = beside && wanted.length + held.size > 0 ? await stashDbPerformersOf(host, beside, [...wanted, ...asked.filter((s) => held.has(s.id))], held, nowMs) : { twins: new Map(), unasked: new Set() };
  const unpaired = new Set(wanted.filter((s) => s.performers.some(({ performer }) => performers.unasked.has(performer.id))).map((s) => s.id));
  const failure = stashdb.failure ?? performers.failure;
  const inPlace = options.inPlace && held.size > 0 ? await keepStashDbInPlace(host, [...held.values()], filters, nowMs) : [];
  if (wanted.length === 0) return { written: [], leftOut: given.length, inPlace, creatorSites, unchecked, unpaired, failure };
  const named = wanted.map((each) => withStashDbPerformers(each, performers.twins));
  const items = new Map((await writeScenes(host, named, { filters, local })).map((item) => [item.id, item]));
  if (options.newScenes) {
    const isNew = (s: StashScene) => nowMs - Date.parse(s.created) <= NEW_SCENE_WITHIN_MS;
    await queueForPrewarm(host.kv, named.filter((s) => items.has(s.id)).map((scene) => ({ scene, item: items.get(scene.id)!, isNew: isNew(scene) })), ahead ? PREWARM_PER_SYNC : 0, nowMs);
  }
  if (items.size > 0) await noteThePornDBHeld(host, wanted.filter((s) => items.has(s.id)));
  return { written: [...items.values()], leftOut: given.length - wanted.length, inPlace, creatorSites, unchecked, unpaired, failure };
}

/**
 * StashDB's Scenes standing in for ThePornDB results a Viewer's search or page found that StashDB
 * holds (each the one StashDB Scene that Matches it): any the Catalogue lacks is written as the
 * catalogue sync writes a StashDB Scene, when What to import keeps it, so the Viewer sees it in the
 * ThePornDB Scene's place, once. Answers the ids of those the Catalogue holds now.
 */
async function keepStashDbInPlace(host: Host, twins: StashScene[], filters: CatalogueFilters, nowMs: number): Promise<string[]> {
  const unique = [...new Map(twins.map((t) => [t.id, t])).values()];
  const missing: StashScene[] = [];
  const held: string[] = [];
  for (const twin of unique) {
    if (await keptItem(host, twin.id)) held.push(twin.id);
    else missing.push(twin);
  }
  return [...held, ...(await keepStashDbScenes(host, missing, filters, nowMs))];
}

/**
 * Whether the keep writes this ThePornDB Scene with a Local file: not deleted, not Merged into
 * StashDB's, of a list the Owner keeps (`jav-movies.ts`), not a creator site left out, and not left
 * out by What to import. A Local file's look-up (`local/fingerprint.ts`) asks before taking it, so
 * a file is never attached to a ThePornDB Scene the keep would refuse.
 */
export async function keepsWithLocalFile(host: Host, scene: StashScene): Promise<boolean> {
  if (scene.deleted || (await mergedInto(host.kv, [scene.id])).size > 0) return false;
  if (!keptKind(scene, await listsKept(host))) return false;
  // On "Only when looked up" a creator site's Scene takes its Local file.
  if ((await creatorSiteLeftOut(host, [scene]))(scene)) return false;
  const [tagged] = await withStashDbTags(host, [scene], Date.now());
  return keepScene(tagged ?? scene, await readFilters(host));
}

/**
 * The Catalogue's item of a ThePornDB Scene (`tpdb-<uuid>`), or null when it holds none: one keyset
 * read from just before the id (its id less the last character), so the id is the first item read
 * unless another id shares all but its last character.
 */
export const keptThePornDBItem = (host: Host, id: string) => keptItem(host, id);

/** The Catalogue's Scene item of this id, or null when it holds none (`catalogue/held-item.ts`). */
const keptItem = (host: Host, id: string): Promise<KindItemInput | null> => heldSceneItem(host, id);

/**
 * The list a kept ThePornDB Scene is read from by id (`listOfItem`). ThePornDB answers a JAV title
 * or movie by id only on its own list (2026-12-19).
 */
export const keptListOf = async (host: Host, id: string): Promise<ThePornDBList> => listOfItem(await keptThePornDBItem(host, id.toLowerCase()).catch(() => null));
