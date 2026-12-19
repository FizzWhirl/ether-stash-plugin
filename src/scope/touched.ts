// Touched (CONTEXT.md; spec docs/stashdb-scopes/spec.md, "Touched, opened and looked up"): a held
// Scene a Viewer did something lasting with, which the removal task never removes. Any of:
//
// - a play, an O, a resume point or a rating in any Viewer's Watch history (`watch/<viewer>/<hex>`,
//   `stash/viewer-state.ts`: what StashFlow and Kodi did);
// - a play in Ether's own apps, from Ether's watch events (`scope/played/<hex>`, `ether-touches.ts`);
// - starred, in a playlist, or played or rated in Ether, as the Viewer's daily sweep found it
//   (`scope/ether/<viewer>`, `ether-touches.ts`);
// - its Studio, its Studio's parent or one of its Performers a Viewer's Favourite
//   (`favourites/<viewer>`; a ThePornDB Performer paired with a StashDB Favourite too), or of a
//   history walk wanted on StashDB (`stashdb/history.ts`, `ofWalkedHistory`) or on ThePornDB (a
//   Favourite's, a Favourite StashDB Studio's twin, an always-imported Studio's: `theporndb/history.ts`);
// - a Local file, or a Missing one still waiting (the item's `localFile` field, `local/scenes/`);
// - a Pack file a Favourite's Match gave it (`pack-fav/files/<pack>`, `playback/pack-match-record.ts`).
//
// Opened or looked up is not Touched (`seen.ts`). What is not seen at all: a Scene starred, rated or
// put in a playlist in Ether's own apps by a Viewer who never uses StashFlow or Kodi (only their
// adapter requests can read their Ether state), and one opened in Ether's apps (no event). Ether
// shows Scenes in its own apps only when the Owner publishes the Scenes library there: the add-on
// declares it adapter-only (manifest `present.adapterOnly`).
//
// `touchedCheck` reads what every Scene shares once (the Viewers' histories, Favourites, the Ether
// touches, the Packs' records), then answers each Scene with at most the two Local indexes' keys,
// each read once however many Scenes share it: the removal task asks it for a page of 1,000.

import type { Host, KindItemInput, KvService } from "../host.ts";
import { LOCAL_FILE_FIELD } from "../local/file-marks.ts";
import { LocalFileStore } from "../local/store.ts";
import type { PackFileMatch } from "../playback/pack-match-record.ts";
import type { StashHints } from "../catalogue/item.ts";
import { allFavourites, type Watched } from "../stash/viewer-state.ts";
import type { StashScene } from "../stashdb/client.ts";
import { ofWalkedHistory, stashDbHistoryWalks } from "../stashdb/history.ts";
import { thePornDBHistoryWalks } from "../theporndb/history.ts";
import { readJSON } from "../storage.ts";
import { asPairedPerformers } from "../theporndb/performer-pair-store.ts";
import { etherTouchedScenes } from "./ether-touches.ts";

export { lookedUpOn, noteLookedUp } from "./seen.ts";

/** What the check needs of a held Scene: what its item's hints and fields say. */
export interface HeldScene {
  id: string;
  /** Its Studio's id, if it has one. */
  studio: string | null;
  /** Its Studio's parent's id, as the hints carry it (items written from #67 on). */
  parent: string | null;
  performers: string[];
  /** The item says it has a Local file. */
  localFile: boolean;
}

/** A held Scene as its item says it (`hints.stash`, the `localFile` field). */
export function heldSceneOf(item: KindItemInput): HeldScene {
  const stash = (item.hints as { stash?: Partial<StashHints> } | undefined)?.stash;
  return {
    id: item.id,
    studio: stash?.studio?.id ?? null,
    parent: stash?.studio?.parent ?? null,
    performers: (stash?.performers ?? []).map((p) => p.id),
    localFile: item.fields?.[LOCAL_FILE_FIELD] === "yes",
  };
}

const touchedWatch = (w: Watched) => (w.plays ?? 0) > 0 || (w.o ?? 0) > 0 || (w.rating ?? 0) > 0 || (w.resume ?? 0) > 0 || (w.duration ?? 0) > 0;

/** Every Scene some Viewer's Watch history has a play, O, resume point or rating of. */
async function watchedScenes(kv: KvService): Promise<Set<string>> {
  const out = new Set<string>();
  for (const key of await kv.list("watch/")) {
    const group = await readJSON<Record<string, Watched>>(kv, key, (v) => typeof v === "object" && !Array.isArray(v));
    for (const [id, w] of Object.entries(group ?? {})) if (w && touchedWatch(w)) out.add(id);
  }
  return out;
}

/** Every Scene a Favourite's Match gave a Pack file. */
async function packScenes(kv: KvService): Promise<Set<string>> {
  const out = new Set<string>();
  for (const key of await kv.list("pack-fav/files/")) {
    const match = await readJSON<PackFileMatch>(kv, key, (v) => typeof v === "object" && !Array.isArray(v));
    for (const entry of Object.values(match ?? {})) if (Array.isArray(entry) && typeof entry[1] === "string") out.add(entry[1]);
  }
  return out;
}

/** A held Scene as `ofWalkedHistory` reads a StashDB Scene: its ids alone. */
const walkedShape = (scene: HeldScene) =>
  ({ studio: scene.studio === null ? null : { id: scene.studio, parent: scene.parent === null ? null : { id: scene.parent } }, performers: scene.performers.map((id) => ({ performer: { id } })) }) as unknown as Pick<StashScene, "studio" | "performers">;

/** The kv with each key read once: many Scenes share a Local index key. */
function readOnce(kv: KvService): KvService {
  const got = new Map<string, Promise<string | null>>();
  return { ...kv, get: (key: string) => got.get(key) ?? (got.set(key, Promise.resolve(kv.get(key))), got.get(key)!) } as KvService;
}

/** The check of whether a held Scene is Touched, as storage is now. */
export async function touchedCheck(host: Host): Promise<(scene: HeldScene) => Promise<boolean>> {
  const kv = host.kv;
  const [watched, favourites, stashDbWalks, thePornDBWalks, ether, packs] = await Promise.all([watchedScenes(kv), allFavourites(kv), stashDbHistoryWalks(host), thePornDBHistoryWalks(host), etherTouchedScenes(kv), packScenes(kv)]);
  const walks = { studios: new Set([...stashDbWalks.studios, ...thePornDBWalks.studios]), performers: new Set([...stashDbWalks.performers, ...thePornDBWalks.performers]) };
  const once = readOnce(kv);
  const local = new LocalFileStore(once);
  // A Favourite Performer paired across the sources is kept as their StashDB id (`allFavourites`),
  // while a ThePornDB Scene names them by their ThePornDB id: each is read as its pair too.
  const favouredPerformer = async (ids: string[]) => {
    if (ids.some((p) => favourites.performer.has(p))) return true;
    const paired = await asPairedPerformers(once, ids);
    return [...paired.values()].some((p) => favourites.performer.has(p));
  };
  return async (scene) =>
    watched.has(scene.id) ||
    ether.has(scene.id) ||
    packs.has(scene.id) ||
    [scene.studio, scene.parent].some((id) => id !== null && favourites.studio.has(id)) ||
    (await favouredPerformer(scene.performers)) ||
    // A Favourite's history walked on StashDB (#65) or on ThePornDB (a Favourite's, a Favourite
    // StashDB Studio's twin, or an always-imported Studio's): the walk's own rule.
    ofWalkedHistory(walkedShape(scene), walks) ||
    scene.localFile ||
    (await local.holdsAnyFor(scene.id));
}

/** Whether one held Scene is Touched. */
export async function isTouched(host: Host, scene: HeldScene): Promise<boolean> {
  return (await touchedCheck(host))(scene);
}
