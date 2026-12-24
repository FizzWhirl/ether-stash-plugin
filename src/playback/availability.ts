// Availability (play-tiers ticket 12, grilling notes decision 20): `settle` is the only way a
// Scene's Available (StashFlow's Organized, the item's `availability` field) changes, whoever finds
// that it should. A write of a Scene's Releases that can change whether it starts goes through `writeReleases`, which
// settles in the same step (decision 30, #163); Recheck, a Pack Match and its withdrawal, which
// decide Available without a write of their own, call `settle` themselves.
//
// A Scene is Available while a stored Release starts at once (`startsAtOnce`, `readiness.ts`: a
// cached torrent, a good NZB, or one a finished pass could not reach), or while it has a Local file
// (ADR 0005: the file plays first, whatever its Releases do). `settle` reads the stored record and
// the Local files, and writes the item when the answer differs from what Ether holds. A Scene newly
// Available joins one queue by why it became so: one a Favourite's Pack made Available (a Pack Match,
// or a Pack's file check) is queued for Recheck's probe (`recheck/packs`) and kept out of "Newly
// prepared", which a back catalogue would flood; any other joins "Newly prepared" (`prepared/recent`),
// which Recheck also reads first.
//
// What Ether holds: a request's item (a Play, the prepare job, Prepared ahead) says it, and so does
// the one Recheck reads by id (`catalogue/held-item.ts`). A job with the Scene of its Catalogue
// source in hand builds the item from that, and says what it takes Ether to hold (`shown`).
//
// The catalogue import and the Local library write whole items with the same rule
// (`ReleaseStore.availability`, `withLocalFile`); they are not changes of Available.

import { keepScene, readFilters, type CatalogueFilters } from "../catalogue/filters.ts";
import { sceneToItem } from "../catalogue/item.ts";
import { KIND } from "../catalogue/kind.ts";
import type { Host, KindItemInput } from "../host.ts";
import { withLocalFile } from "../local/scenes.ts";
import { LocalFileStore } from "../local/store.ts";
import type { StashScene } from "../stashdb/client.ts";
import { notePrepared, queuePackRecheck } from "./prepared.ts";
import { startsAtOnce } from "./readiness.ts";
import { ReleaseStore, type SceneReleases } from "./store.ts";

/**
 * Why a Scene's Available is settled: `search` (the prepare job's hand-over and end), `check` (a
 * verdict of the prepare job's check written as it lands), `play` (a Play: Ether named its
 * Releases failed, or a revisit found a torrent no longer held), `hint` (the Hint provider's torrent a debrid service holds), `feed` (the recent-release
 * feed), `lengthProbe` (a torrent's running time), `packMatch` (a Favourite's Pack Matched, or a
 * Match withdrawn), `packCheck` (a Pack's file checked on Usenet), `recheck` (the weekly Recheck).
 */
export type Cause = "search" | "check" | "play" | "hint" | "feed" | "lengthProbe" | "packMatch" | "packCheck" | "recheck";

/** The causes whose newly Available Scenes are queued for Recheck instead of "Newly prepared". */
const PACK_CAUSES: ReadonlySet<Cause> = new Set(["packMatch", "packCheck"]);

/**
 * The Scene's item to write, and what Ether holds now: Ether's own (`item`, its `availability`
 * says), or one built from StashDB (`stash`, a Scene or how to read it: null, deleted or left out by
 * the Owner's settings leaves it alone) with what Ether is taken to hold (`shown`).
 */
export type SceneItem =
  | { item: KindItemInput & { unavailable?: unknown } }
  | { stash: StashScene | (() => Promise<StashScene | null>); filters?: CatalogueFilters; shown: boolean };

/**
 * Settle whether the Scene is Available, for `cause`: answers "yes" or "no" when the item was
 * written so, null when it was left as it was. A failed read or write throws, and nothing is queued.
 */
export async function settle(host: Host, sceneId: string, cause: Cause, scene: SceneItem): Promise<"yes" | "no" | null> {
  const record = await new ReleaseStore(host).get(sceneId);
  const starts = record?.releases.some(startsAtOnce) ?? false;
  const value = starts ? "yes" : "no";
  const held = "item" in scene ? (scene.item.fields as Record<string, unknown> | undefined)?.availability : scene.shown ? "yes" : "no";
  if (held === value) return null;
  // A Scene with a Local file stays Available (ADR 0005), and keeps its "has a Local file" mark. Not
  // read, a file is taken as absent on the way to yes; on the way to no, nothing is written.
  const files = new LocalFileStore(host.kv).scenesWithFiles([sceneId]);
  const local = (await (starts ? files.catch(() => new Set<string>()) : files)).size > 0;
  if (!starts && local) return null;
  const item = await itemOf(host, scene, starts);
  if (!item) return null;
  await host.kinds?.upsert(KIND, [local ? withLocalFile(item) : item]);
  if (starts) {
    if (PACK_CAUSES.has(cause)) await queuePackRecheck(host, [sceneId]).catch(() => undefined);
    else await notePrepared(host.kv, sceneId, Date.now());
  }
  return value;
}

/** Why a write of a Scene's Releases settles its Available: the cause, the item, and when. */
export interface Settling {
  cause: Cause;
  scene: SceneItem;
  /**
   * Settle only when the write makes the record start (it held no Release that starts at once
   * before, and does after): for a write that can only add one while more of the same pass is to
   * come (a round of the check, a search's first Releases, a found Release), whose end settles the
   * Scene either way. `scene` may be read before the pass began, so its Available is not asked.
   */
  onceStarting?: boolean;
}

/**
 * Write a Scene's Releases (`write`, a write of the `ReleaseStore`) and settle its Available for `why` in the
 * same step (decision 30). Answers the record `write` answered and what `settle` wrote; a write of
 * nothing (null) settles nothing, nor does a write `why` says cannot make the Scene start (null). A failed settle throws, as `settle` does; the write stands.
 */
export async function writeReleases(
  host: Host,
  sceneId: string,
  why: Settling | null,
  write: () => Promise<SceneReleases | null>,
): Promise<{ record: SceneReleases | null; available: "yes" | "no" | null }> {
  const startedBefore = why?.onceStarting ? ((await new ReleaseStore(host).get(sceneId))?.releases.some(startsAtOnce) ?? false) : false;
  const record = await write();
  // Nothing written (the store's null) changed nothing.
  if (!why || !record || (why.onceStarting && (startedBefore || !record.releases.some(startsAtOnce)))) return { record, available: null };
  return { record, available: await settle(host, sceneId, why.cause, why.scene) };
}

/** The item as it is written: Ether's, everything it sent kept; or built from StashDB as the catalogue writes it. */
async function itemOf(host: Host, scene: SceneItem, available: boolean): Promise<KindItemInput | null> {
  if ("item" in scene) {
    const { unavailable: _unavailable, ...rest } = scene.item;
    return { ...rest, fields: { ...(scene.item.fields ?? {}), availability: available ? "yes" : "no" } };
  }
  const stash = typeof scene.stash === "function" ? await scene.stash() : scene.stash;
  if (!stash || stash.deleted) return null;
  const filters = scene.filters ?? (await readFilters(host));
  return keepScene(stash, filters) ? sceneToItem(stash, available, filters) : null;
}
