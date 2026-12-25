// JAV titles and movies from ThePornDB (#12, ADR-0008): ThePornDB keeps them in lists of their own
// (`/jav`, `/movies`) beside its Scenes, each with a switch on the settings' ThePornDB tab, off by default. On, they
// come into the same Scenes through the same rules as ThePornDB's Scenes (on demand, Favourites,
// the feed); off, none is kept, whatever fetched it (`keepThePornDBScenes`).
//
// - **A JAV title** is a Scene whose Studio is its label (ThePornDB's site) and whose code is its
//   product code (`matching/product-code.ts`); the feed finds it by a release's code
//   (`releaseProductCodes`) and takes it only when the two codes are the same code.
// - **A movie** is one long Scene, not linked to the Scenes inside it.
// - **A JAV title among the movies** is never kept: `/movies` holds some JAV titles too, typed
//   "Movie" (`Ssis-196 - …`, `external_id` `ssis-196`), each a second copy of one on `/jav`
//   (measured 2026-12-23: 23 of 23 found, over 11 labels' searches; all 23 had their `/jav` twin,
//   by code, often dated four days later). It is told by its title starting with the product code
//   its `external_id` is (`javAmongMovies`); a movie's shop number is no code.
// - The item's `sceneType` field says which ("JAV", "Movie"; a Scene has none), for the Owner's Rules.

import { readSettings } from "../catalogue/scope.ts";
import type { Host, KindItemInput } from "../host.ts";
import { hasDate } from "../matching/rule-f.ts";
import { SCENE_TYPE_FIELD } from "../catalogue/item.ts";
import { productCode, releaseCodes, sameProductCode } from "../matching/product-code.ts";
import type { SceneType, StashScene } from "../stashdb/client.ts";
import type { TpdbScene } from "./client.ts";

/** The ThePornDB tab's switches. */
export const JAV_SETTING = "jav";
export const MOVIES_SETTING = "movies";

/** ThePornDB's lists of Scenes, JAV titles and movies (its REST paths). */
export type ThePornDBList = "scenes" | "jav" | "movies";

/** The lists the Owner keeps: ThePornDB's Scenes always, then JAV titles and movies when switched on. */
export async function listsKept(host: Host): Promise<ThePornDBList[]> {
  const s = await readSettings(host);
  return ["scenes", ...(s[JAV_SETTING] === true ? (["jav"] as const) : []), ...(s[MOVIES_SETTING] === true ? (["movies"] as const) : [])];
}

/** Each Scene type's list on ThePornDB: where it is listed, searched and read by id (`/jav/<uuid>`; `/scenes/<uuid>` is a 404, measured 2026-12-19). */
export const LIST_OF_TYPE: Record<SceneType, ThePornDBList> = { JAV: "jav", Movie: "movies" };

/** The list a kept Scene is read from by id: its Scene type's own, else `/scenes`. */
export function listOfItem(item: Pick<KindItemInput, "fields"> | null): ThePornDBList {
  const type = item?.fields?.[SCENE_TYPE_FIELD];
  return typeof type === "string" && type in LIST_OF_TYPE ? LIST_OF_TYPE[type as SceneType] : "scenes";
}

/** Whether the Owner keeps this Scene's kind: a Scene always, a JAV title or a movie only switched on, a JAV title's copy among the movies never. */
export function keptKind(scene: StashScene, lists: readonly ThePornDBList[]): boolean {
  if (scene.listedAmongMovies) return false;
  return !scene.sceneType || lists.includes(LIST_OF_TYPE[scene.sceneType]);
}

/** Whether a movie of ThePornDB's is a JAV title: its title starts with the product code its `external_id` is. */
const javAmongMovies = (s: Pick<TpdbScene, "title" | "external_id">): boolean => sameProductCode(productCode(null, s.title), s.external_id);

/**
 * What a ThePornDB Scene is besides a Scene, by its `type`: nothing for a Scene (or a type not
 * known), and `listedAmongMovies` for a JAV title typed "Movie" (`javAmongMovies`).
 */
export function sceneKindOf(s: Pick<TpdbScene, "type" | "title" | "external_id">): Pick<StashScene, "sceneType" | "listedAmongMovies"> {
  const t = (s.type ?? "").trim().toLowerCase();
  const sceneType = (Object.keys(LIST_OF_TYPE) as SceneType[]).find((k) => k.toLowerCase() === t);
  if (sceneType === "Movie" && javAmongMovies(s)) return { sceneType: "JAV", listedAmongMovies: true };
  return sceneType ? { sceneType } : {};
}

/** A four-digit number that reads as a year (`Tushy-2023 01 10 …`). */
const YEAR = /^(?:19|20)\d\d$/;

/**
 * The product codes a release name starts with (`SAVR-242 …`, `[FHD] MIDE-709 …`), the likelier
 * first, as `product-code.ts` writes them: one, or two when `AI` stands apart after the number.
 * Empty when none, or when its number reads as a year and the name has a date (a Studio and its
 * year, `Studio-2025 01 10 …`).
 */
export function releaseProductCodes(release: string): string[] {
  const read = releaseCodes(release);
  return !read || (YEAR.test(read.number) && hasDate(release)) ? [] : read.codes;
}

/**
 * What ThePornDB's JAV search is asked for a code (one of `releaseProductCodes`): as releases write it,
 * then padded to five digits as ThePornDB keeps it. It pads none with a part, letters or a grouped label.
 */
export function codeSearches(code: string): string[] {
  const plain = /^([A-Z0-9]*[A-Z][A-Z0-9]*)-(\d{3,4})$/.exec(code);
  return plain ? [code, `${plain[1]}-${plain[2]!.padStart(5, "0")}`] : [code];
}
