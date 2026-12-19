// JAV titles and movies from ThePornDB (#12, ADR-0008): ThePornDB keeps them in lists of their own
// (`/jav`, `/movies`) beside its Scenes, each with a What to import switch, off by default. On, they
// come into the same Scenes through the same rules as ThePornDB's Scenes (on demand, Favourites,
// Studios to always import, the feed); off, none is kept, whatever fetched it (`keepThePornDBScenes`).
//
// - **A JAV title** is a Scene whose Studio is its label (ThePornDB's site) and whose code is its
//   product code (`matching/product-code.ts`); the feed finds it by a release's code
//   (`releaseProductCode`) and takes it only when the two codes are the same code.
// - **A movie** is one long Scene, not linked to the Scenes inside it.
// - The item's `sceneType` field says which ("JAV", "Movie"; a Scene has none), for the Owner's Rules.

import type { Host } from "../host.ts";
import { hasDate } from "../matching/rule-f.ts";
import { normalCode, releaseCodeParts } from "../matching/product-code.ts";
import type { SceneType, StashScene } from "../stashdb/client.ts";

/** The What to import switches. */
export const JAV_SETTING = "jav";
export const MOVIES_SETTING = "movies";

/** ThePornDB's lists of Scenes, JAV titles and movies (its REST paths). */
export type ThePornDBList = "scenes" | "jav" | "movies";

/** The lists the Owner keeps: ThePornDB's Scenes always, then JAV titles and movies when switched on. */
export async function listsKept(host: Host): Promise<ThePornDBList[]> {
  let s: Record<string, unknown> = {};
  try {
    s = ((await host.settings?.get()) ?? {}) as Record<string, unknown>;
  } catch {
    // Settings unreadable: ThePornDB's Scenes alone, the default.
  }
  return ["scenes", ...(s[JAV_SETTING] === true ? (["jav"] as const) : []), ...(s[MOVIES_SETTING] === true ? (["movies"] as const) : [])];
}

/** Each Scene type's list on ThePornDB: where it is listed, searched and read by id (`/jav/<uuid>`; `/scenes/<uuid>` is a 404, measured 2026-12-19). */
export const LIST_OF_TYPE: Record<SceneType, ThePornDBList> = { JAV: "jav", Movie: "movies" };

/** The list a Scene is on: a JAV title's or a movie's own, else `/scenes`. */
export const listOfScene = (scene: Pick<StashScene, "sceneType">): ThePornDBList => (scene.sceneType ? LIST_OF_TYPE[scene.sceneType] : "scenes");

/** Whether the Owner keeps this Scene's kind: a Scene always, a JAV title or a movie only switched on. */
export function keptKind(scene: StashScene, lists: readonly ThePornDBList[]): boolean {
  return lists.includes(listOfScene(scene));
}

/** ThePornDB's `type` as the `sceneType` field spells it; undefined for a Scene (or a type not known). */
export function sceneTypeOf(type: string | null | undefined): SceneType | undefined {
  const t = (type ?? "").trim().toLowerCase();
  return (Object.keys(LIST_OF_TYPE) as SceneType[]).find((k) => k.toLowerCase() === t);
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
