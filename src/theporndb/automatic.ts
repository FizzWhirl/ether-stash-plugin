// Automatic Studios (ADR-0008, "Import"; grilling notes 3 and 10): a ThePornDB Studio whose
// Releases keep turning up in the recent-release feed (`playback/feed.ts`) has its whole history
// imported (`history.ts`, wanted for `"automatic"`; the hourly sync then brings its new Scenes),
// so the Catalogue fills with what the Owner's indexers and Hint providers have Releases of,
// without the Owner choosing Studios.
//
// - **What counts:** a Release the feed Matched to a ThePornDB Scene the Catalogue kept (What to
//   import and creator sites decide first, `keepThePornDBScenes`), the Owner's indexers' and
//   the Hint providers' alike, a Hint provider's only while it is on (`providerOn`). Each Scene
//   counts once, so a Scene's 1080p and 4K Releases are one.
//   With a StashDB key too, a ThePornDB Studio StashDB holds, or one with no address that nothing
//   confirms it does not (`Kept.notAutomatic`, `gap-fill.ts`), is not counted.
//   With StashDB's key removed from a both-keys install, nothing is counted (`key-removed.ts`).
// - **The threshold:** `AUTOMATIC_SCENES` Matched within `AUTOMATIC_WINDOW_MS`, starting values
//   to be tuned on live (spec, "Further Notes").
// - **Bookkeeping only:** a count that cannot be written is lost, and the feed carries on.
// - **Two keys:** the counts (`COUNTS_KEY`, bounded, written by the feed's one task) and the
//   Studios imported (`IMPORTED_KEY`, read by the Status page).

import type { Host } from "../host.ts";
import { sourceOfId } from "../catalogue/scene-id.ts";
import { providerOn, type ProviderId } from "../hints/providers.ts";
import type { StashScene } from "../stashdb/client.ts";
import { wantHistory } from "./history.ts";
import { stashDbKeyRemoved } from "./key-removed.ts";
import { readJSON } from "../storage.ts";

/** Matched Scenes of one Studio within the window that import it. */
export const AUTOMATIC_SCENES = 3;
export const AUTOMATIC_WINDOW_MS = 30 * 24 * 60 * 60_000;
/** Why an automatic Studio's whole history is wanted (`wantHistory`). */
export const AUTOMATIC_REASON = "automatic";
export const COUNTS_KEY = "theporndb/automatic/counts";
export const IMPORTED_KEY = "theporndb/automatic/imported";
/** Studios counted at once; the ones Matched longest ago go first. */
const MAX_COUNTED = 2000;

interface Counts {
  v: 1;
  /** By Studio id: its name, and the Scenes Matched with when. */
  studios: Record<string, { name: string; scenes: { id: string; at: number }[] }>;
}

export interface ImportedStudio {
  id: string;
  name: string;
  /** When it reached the threshold (ms). */
  at: number;
}

interface Imported {
  v: 1;
  studios: ImportedStudio[];
}

const readCounts = async (host: Host): Promise<Counts> => (await readJSON<Counts>(host.kv, COUNTS_KEY, (v) => v?.v === 1 && typeof v.studios === "object")) ?? { v: 1, studios: {} };
const readImported = async (host: Host): Promise<Imported> => (await readJSON<Imported>(host.kv, IMPORTED_KEY, (v) => v?.v === 1 && Array.isArray(v.studios))) ?? { v: 1, studios: [] };

/** The Studios imported automatically, oldest first. */
export async function readAutomaticStudios(host: Host): Promise<ImportedStudio[]> {
  return (await readImported(host)).studios;
}

/** Imports a ThePornDB Studio automatically: noted for the Status page, its whole history walked. */
export async function importStudioAutomatically(host: Host, studio: { id: string; name: string }, now: number): Promise<void> {
  const imported = await readImported(host);
  if (!imported.studios.some((s) => s.id === studio.id)) {
    imported.studios.push({ id: studio.id, name: studio.name, at: now });
    await host.kv.put(IMPORTED_KEY, JSON.stringify(imported));
  }
  await wantHistory(host, { kind: "studio", id: studio.id }, AUTOMATIC_REASON, now);
}

/**
 * Counts a Release the feed Matched to this ThePornDB Scene toward its Studio, `hint` naming the
 * Hint provider it came from (null: the Owner's indexers). The caller counts only a Scene the
 * Catalogue kept, not a creator site's (`Kept.creatorSites`). Answers whether the Studio was imported now.
 */
export async function countMatchedRelease(host: Host, scene: StashScene, hint: ProviderId | null, now: number): Promise<boolean> {
  const studio = scene.studio;
  if (!studio || sourceOfId(studio.id) !== "theporndb") return false;
  if (hint && !(await providerOn(host, hint))) return false;
  // StashDB's key removed: nothing confirms StashDB does not hold the Studio (`key-removed.ts`).
  if (await stashDbKeyRemoved(host)) return false;
  if ((await readAutomaticStudios(host)).some((s) => s.id === studio.id)) return false;
  const counts = await readCounts(host);
  const since = now - AUTOMATIC_WINDOW_MS;
  const entry = counts.studios[studio.id] ?? { name: studio.name, scenes: [] };
  entry.name = studio.name;
  entry.scenes = entry.scenes.filter((s) => s.at >= since && s.id !== scene.id);
  entry.scenes.push({ id: scene.id, at: now });
  counts.studios[studio.id] = entry;
  const reached = entry.scenes.length >= AUTOMATIC_SCENES;
  if (reached) delete counts.studios[studio.id];
  // Studios with nothing left in the window are forgotten; the most recently Matched are kept.
  const latest = (e: Counts["studios"][string]) => Math.max(...e.scenes.map((s) => s.at));
  const kept = Object.entries(counts.studios)
    .map(([id, e]) => [id, { ...e, scenes: e.scenes.filter((s) => s.at >= since) }] as const)
    .filter(([, e]) => e.scenes.length > 0)
    .sort((a, b) => latest(b[1]) - latest(a[1]))
    .slice(0, MAX_COUNTED);
  try {
    await host.kv.put(COUNTS_KEY, JSON.stringify({ v: 1, studios: Object.fromEntries(kept) } satisfies Counts));
  } catch {
    // Storage full or busy: this Match is not counted; the Studio's next ones are.
    return false;
  }
  if (reached) await importStudioAutomatically(host, studio, now);
  return reached;
}
