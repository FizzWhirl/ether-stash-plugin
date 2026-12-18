// JAV titles and movies from ThePornDB (#12, ADR-0008): ThePornDB keeps them in lists of their own
// (`/jav`, `/movies`) beside its Scenes, each with a What to import switch, off by default. On, they
// come into the same Scenes through the same rules as ThePornDB's Scenes (on demand, Favourites,
// automatic Studios); off, none is kept, whatever fetched it (`keepThePornDBScenes`).
//
// - **A JAV title** is a Scene whose Studio is its label (ThePornDB's site) and whose code is its
//   product code (`productCode`), by which rule (f) Matches a Release (`codeMatches`) and the feed
//   finds it (`releaseProductCode`).
// - **A movie** is one long Scene, not linked to the Scenes inside it.
// - The item's `sceneType` field says which ("JAV", "Movie"; a Scene has none), for the Owner's Rules.

import type { Host } from "../host.ts";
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

/** Whether the Owner keeps this Scene's kind: a Scene always, a JAV title or a movie only switched on. */
export function keptKind(scene: StashScene, lists: readonly ThePornDBList[]): boolean {
  if (!scene.sceneType) return true;
  return lists.includes(scene.sceneType === "JAV" ? "jav" : "movies");
}

/** ThePornDB's `type` as the `sceneType` field spells it; undefined for a Scene (or a type not known). */
export function sceneTypeOf(type: string | null | undefined): SceneType | undefined {
  const t = (type ?? "").trim().toLowerCase();
  return t === "jav" ? "JAV" : t === "movie" ? "Movie" : undefined;
}

/** A product code: a label's letters, a dash, its number (`SAVR-242`, `MIDE-709`). */
const CODE = /^([A-Za-z]{2,6})-?(\d{2,6})$/;
/** A code at the start of a title or a release name (`SAVR-01242: …`), after a bracketed tag or not. */
const LEADING_CODE = /^(?:\[[^\]]*\]\s*)?([A-Za-z]{2,6})-(\d{3,6})(?![A-Za-z0-9])/;

/**
 * A product code as releases write it: the label upper case, a dash, the number without the
 * leading zeros a catalogue id pads it with, three digits at least (`savr-01242` → `SAVR-1242`,
 * `savr00242` → `SAVR-242`). ThePornDB keeps the padded form in `external_id` and the title
 * (measured 2026-12-18); the code read from the title stays a second form for rule (f), which
 * reads both (`codeMatches`). Null when neither has a code.
 */
export function productCode(externalId: string | null | undefined, title: string | null | undefined): string | null {
  const m = CODE.exec((externalId ?? "").trim()) ?? LEADING_CODE.exec((title ?? "").trim());
  if (!m) return null;
  return `${m[1]!.toUpperCase()}-${m[2]!.replace(/^0+/, "").padStart(3, "0")}`;
}

/** The product code a release name starts with (`SAVR-242 …`, `[Tag] MIDE-709 …`), as `productCode` writes it; null when none. */
export function releaseProductCode(title: string): string | null {
  const m = LEADING_CODE.exec(title.trim());
  return m ? productCode(`${m[1]}-${m[2]}`, null) : null;
}

/** The forms of a product code ThePornDB's search is asked for: as releases write it, then padded to five digits as ThePornDB keeps it. */
export function productCodeForms(code: string): string[] {
  const m = CODE.exec(code);
  if (!m) return [code];
  const padded = `${m[1]}-${m[2]!.padStart(5, "0")}`;
  return padded === code ? [code] : [code, padded];
}
