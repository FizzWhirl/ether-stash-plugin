// JAV titles and movies from ThePornDB (#12, ADR-0008): ThePornDB keeps them in lists of their own
// (`/jav`, `/movies`) beside its Scenes, each with a switch on the settings' ThePornDB tab, off by default. On, they
// come into the same Scenes through the same rules as ThePornDB's Scenes (on demand, Favourites,
// the feed); off, none is kept, whatever fetched it (`keepThePornDBScenes`).
//
// - **A JAV title** is a Scene whose Studio is its label (ThePornDB's site) and whose code is its
//   product code (`matching/product-code.ts`); the feed finds it by a release's code
//   (`releaseProductCode`) and takes it only when the two codes are the same code.
// - **A movie** is one long Scene, not linked to the Scenes inside it.
// - **A JAV title among the movies:** `/movies` holds JAV titles too, typed "Movie" (measured
//   2026-12-23: `/movies?q=SSIS` answered 15, titled `Ssis-196 - …`, `external_id` `ssis-196`). One
//   whose title starts with the product code its `external_id` is (`javAmongMovies`) is a JAV title
//   in every way but where it is read: ThePornDB answers it by id, and lists its changes, under
//   `/movies` alone. So it comes with both switches on: `/movies` is asked for only with movies on,
//   and it is kept only with JAV on. A movie's shop number is no code.
// - The item's `sceneType` field says which ("JAV", "Movie"; a Scene has none), for the Owner's Rules.

import { readSettings } from "../catalogue/scope.ts";
import type { Host, KindItemInput } from "../host.ts";
import { hasDate } from "../matching/rule-f.ts";
import { SCENE_TYPE_FIELD } from "../catalogue/item.ts";
import { normalCode, releaseCodeParts, sameProductCode, titleCode } from "../matching/product-code.ts";
import type { SceneType, StashScene } from "../stashdb/client.ts";
import type { TpdbScene } from "./client.ts";

/** The ThePornDB tab's switches. */
export const JAV_SETTING = "jav";
export const MOVIES_SETTING = "movies";

/** ThePornDB's lists of Scenes, JAV titles and movies (its REST paths). */
export type ThePornDBList = "scenes" | "jav" | "movies";

/** The lists the Owner keeps: ThePornDB's Scenes always, then JAV titles and movies when switched on. */
export async function listsKept(host: Host): Promise<ThePornDBList[]> {
  // Settings unreadable: ThePornDB's Scenes alone, the default.
  const s = (await readSettings(host)) ?? {};
  return ["scenes", ...(s[JAV_SETTING] === true ? (["jav"] as const) : []), ...(s[MOVIES_SETTING] === true ? (["movies"] as const) : [])];
}

/** Each Scene type's list on ThePornDB: where it is listed, searched and read by id (`/jav/<uuid>`; `/scenes/<uuid>` is a 404, measured 2026-12-19). */
export const LIST_OF_TYPE: Record<SceneType, ThePornDBList> = { JAV: "jav", Movie: "movies" };

/**
 * The list a kept Scene is read from by id: `/movies` for a JAV title listed there (the item's
 * hints say so), else its Scene type's own, else `/scenes`.
 */
export function listOfItem(item: Pick<KindItemInput, "fields" | "hints"> | null): ThePornDBList {
  if ((item?.hints as { listedAmongMovies?: unknown } | undefined)?.listedAmongMovies === true) return "movies";
  const type = item?.fields?.[SCENE_TYPE_FIELD];
  return typeof type === "string" && type in LIST_OF_TYPE ? LIST_OF_TYPE[type as SceneType] : "scenes";
}

/** Whether the Owner keeps this Scene's kind: a Scene always, a JAV title (wherever listed) or a movie only switched on. */
export function keptKind(scene: StashScene, lists: readonly ThePornDBList[]): boolean {
  return !scene.sceneType || lists.includes(LIST_OF_TYPE[scene.sceneType]);
}

/** Whether a movie of ThePornDB's is a JAV title: its title starts with the product code its `external_id` is. */
const javAmongMovies = (s: Pick<TpdbScene, "title" | "external_id">): boolean => sameProductCode(titleCode(s.title ?? ""), s.external_id);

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
 * The product code a release name starts with (`SAVR-242 …`, `[FHD] MIDE-709 …`), as `normalCode`
 * writes it; null when none, or when its number reads as a year and the name has a date (a
 * Studio and its year, `Studio-2025 01 10 …`).
 */
export function releaseProductCode(release: string): string | null {
  const parts = releaseCodeParts(release);
  if (!parts || (YEAR.test(parts.number) && hasDate(release))) return null;
  return normalCode(parts.label, parts.number);
}

/** What ThePornDB's JAV search is asked for a code (`normalCode`'s): as releases write it, then padded to five digits as ThePornDB keeps it. */
export function codeSearches(code: string): string[] {
  const [label, number] = code.split("-") as [string, string];
  const padded = `${label}-${number.padStart(5, "0")}`;
  return padded === code ? [code] : [code, padded];
}
