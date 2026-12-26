// The one place a Catalogue Scene's item is built and written to Ether.
//
// Ether replaces the whole item on a write, every field, picture and hint, so a write that leaves
// something out loses it. Whoever writes a Catalogue Scene therefore comes here, and what must go
// with it is put on here: whether it is Available, its "has a Local file" mark, and a ThePornDB
// Scene's Performers and Tags as StashDB's.
//
// - **From its Catalogue source's answer** (`writeScenes`, `writeScene`, `writeSceneAs`): a StashDB Scene, whose item
//   holds nothing that StashDB's answer and the plugin's own stores do not, and a ThePornDB Scene by
//   its keep alone (`theporndb/keep.ts`), which names StashDB's Performers and Tags in it first: that
//   takes StashDB's Tag list and a record for each Performer.
// - **From the item Ether holds** (`rewriteHeld`), read here just before the write: a change of
//   Available found with only the item in hand, and every write of a ThePornDB Scene but its keep's.
//   ThePornDB's own answer, written as it is, would take the Scene off StashDB's Performers' pages and
//   out of its Tags' lists; an item a job has had in hand may be from before the Scene was paired or
//   Merged. So the item in hand is written only when Ether holds none and the Scene has become
//   Available: a trending Scene Prepared ahead. One hidden, or Merged into StashDB's, when it is read
//   is left as it is; Ether has no write on a condition, so a Merge in the instant between that read and
//   the write is not seen.
// - **One Scene Ether does not take loses only itself** (`writeItems`; `late-scenes.ts` for one it does
//   not write in time). The catalogue's walk batches
//   its writes by how long they take (`catalogue/job.ts`, `apply`) and so writes its own, from the
//   items built here.
//
// Written elsewhere, by the module that knows why: a Local Scene, built from its file and its details,
// which no Catalogue source has (`local/scenes.ts`, `local/fold.ts`), and a Scene being hidden
// (`theporndb/merge.ts`, `local/deleted.ts`).

import { upsertScenes } from "./scene-writes.ts";
import { isTimeout, reasonOf } from "../ether-error.ts";
import type { Host, KindItemInput } from "../host.ts";
import { isHiddenFromLists, LOCAL_FILE_FIELD, withLocalFile } from "../local/file-marks.ts";
import { LocalFileStore } from "../local/store.ts";
import { ReleaseStore } from "../playback/store.ts";
import type { StashScene } from "../stashdb/client.ts";
import { listOfItem } from "../theporndb/jav-movies.ts";
import { mergedInto } from "../theporndb/merged.ts";
import type { CatalogueFilters } from "./filters.ts";
import { heldSceneItem } from "./held-item.ts";
import { sceneToItem } from "./item.ts";
import { KIND, kindsOf } from "./kind.ts";
import { ALONE_MS, forgetLate, lateScenes, noteHeld, noteLate, type LateScenes, type ToList } from "./late-scenes.ts";

/** What the plugin's own stores say of the Scenes being written. */
export interface SceneStates {
  /** Those with a Release that starts at once (`ReleaseStore.availability`); need not name one with a Local file. */
  available: ReadonlySet<string>;
  /** Those with a Local file, Available whatever their Releases do (ADR 0005). */
  local: ReadonlySet<string>;
}

/** A Scene's item built from its Catalogue source's answer, a ThePornDB Scene's by its keep alone (above). */
export function sceneItem(scene: StashScene, { available, local }: SceneStates, filters: CatalogueFilters): KindItemInput {
  return local.has(scene.id) ? withLocalFile(sceneToItem(scene, true, filters)) : sceneToItem(scene, available.has(scene.id), filters);
}

/**
 * How a Scene is written: `local`, those with a Local file, when the caller has read them; `available`, those Available by
 * Releases about to become theirs; `stored`, the only ones the plugin's stores are asked of (`maybeStored`), absent: every one.
 */
export interface WriteOptions {
  filters: CatalogueFilters;
  stored?: string[];
  local?: ReadonlySet<string>;
  available?: ReadonlySet<string>;
}

async function builtItems(host: Host, scenes: StashScene[], { filters, stored, local, available: soon }: WriteOptions): Promise<KindItemInput[]> {
  const ids = stored ?? scenes.map((s) => s.id);
  const withFile = local ?? (await new LocalFileStore(host.kv).scenesWithFiles(ids));
  const available = new Set([...(await new ReleaseStore(host).availability(ids.filter((id) => !withFile.has(id)))), ...(soon ?? [])]);
  return scenes.map((s) => sceneItem(s, { available, local: withFile }, filters));
}

/** Scenes by id, as `upsertScenes` takes them for the Scene index. */
export const scenesById = (scenes: StashScene[]): ReadonlyMap<string, StashScene> => new Map(scenes.map((s) => [s.id, s]));

/** Write these Scenes from their Catalogue source's answers; answers the items written, those Ether does not take left out (`writeItems`). */
export async function writeScenes(host: Host, scenes: StashScene[], options: WriteOptions): Promise<KindItemInput[]> {
  return scenes.length === 0 ? [] : writeItems(host, await builtItems(host, scenes, options), scenesById(scenes));
}

/** Write one Scene from its Catalogue source's answer. Throws when Ether refuses it: the caller's next step needs it written. */
export async function writeScene(host: Host, scene: StashScene, options: WriteOptions): Promise<void> {
  await upsertScenes(host, await builtItems(host, [scene], options), scenesById([scene]));
}

/** Whether a Scene is Available and has a Local file; `local` undefined: not known, its mark is left as it is. */
export interface SceneState {
  available: boolean;
  local?: boolean;
}

/** Write one StashDB Scene from StashDB's answer in this state, its stores read by the caller. Throws when Ether refuses it. */
export async function writeSceneAs(host: Host, scene: StashScene, { available, local }: SceneState, filters: CatalogueFilters): Promise<void> {
  const when = (yes: boolean | undefined) => new Set(yes ? [scene.id] : []);
  await upsertScenes(host, [sceneItem(scene, { available: when(available), local: when(local) }, filters)], scenesById([scene]));
}

/**
 * Write the Scene again from the item Ether holds, read now, with this state and everything else
 * kept. Answers `"written"`; `"leftOut"`, with nothing written, when `keeps` says the Catalogue does
 * not keep the Scene of that item; or `"none"` when there is none to write: not held, hidden, or
 * Merged into StashDB's (noted before its item is hidden, so asked after the item is read).
 * `inHand`: the whole item the caller has, written when Ether holds none and the Scene is Available now.
 */
export async function rewriteHeld(host: Host, id: string, state: SceneState, { keeps = () => true, inHand }: { keeps?: (held: KindItemInput) => boolean; inHand?: KindItemInput } = {}): Promise<"written" | "leftOut" | "none"> {
  return writeHeld(host, id, (item) => (keeps(item) ? inState(item, state) : null), state.available ? inHand : undefined);
}

/** `rewriteHeld` with the item `to` makes of the one held; null leaves it as it is. */
async function writeHeld(host: Host, id: string, to: (held: KindItemInput) => KindItemInput | null, inHand?: KindItemInput): Promise<"written" | "leftOut" | "none"> {
  const item = (await heldSceneItem(host, id)) ?? inHand;
  if (!item || isHiddenFromLists(item) || (await mergedInto(host.kv, [id])).size > 0) return "none";
  const next = to(item);
  if (!next) return "leftOut";
  await upsertScenes(host, [next]);
  return "written";
}

function inState(held: KindItemInput & { unavailable?: unknown }, { available, local }: SceneState): KindItemInput {
  const { unavailable: _, ...item } = held;
  if (local) return withLocalFile(item);
  const { [LOCAL_FILE_FIELD]: mark, ...fields } = item.fields ?? {};
  return { ...item, fields: { ...fields, ...(local === undefined && mark !== undefined ? { [LOCAL_FILE_FIELD]: mark } : {}), availability: available ? "yes" : "no" } };
}

/** A ThePornDB Scene as fetched, with the Tags its item holds (StashDB's): what a Tag left out under What to import is asked of. */
export function withTagsOf(held: KindItemInput, scene: StashScene): StashScene {
  const tags = held.fields?.tags;
  return { ...scene, tags: Array.isArray(tags) ? tags.map((name) => ({ id: "", name: String(name) })) : [] };
}

/** Late Scenes one call waits for: each takes Ether's whole 30 s for a host call. */
const LATE_A_CALL = 3;

/**
 * Write these items at once and answer them; when Ether does not take them, one by one, answering
 * those written:
 *
 * - **refused** (`isItemRejection`): left out, and named in the plugin's log;
 * - **not written in time**: left out and listed, to be tried again on its own over the next hours
 *   (`late-scenes.ts`), and named in the log when given up. Those listed before are written after the
 *   others, one by one, and forgotten once written.
 *
 * Throws `EtherWritesNothing` when nothing is written in time while Ether writes no other Scene either (`writesAnother`):
 * it is down or busy, and the caller's page is held.
 */
async function writeItems(host: Host, items: KindItemInput[], from: ReadonlyMap<string, StashScene>): Promise<KindItemInput[]> {
  const kinds = kindsOf(host);
  const now = Date.now();
  const listed = await lateScenes(host.kv);
  const written = new Set<string>();
  const late: { scene: ToList; why: unknown }[] = [];
  const untried: ToList[] = [];
  const toList = (item: KindItemInput): ToList => (listOfItem(item) === "scenes" ? { id: item.id } : { id: item.id, list: listOfItem(item) });
  /** Writes these; why Ether did not take them, or null when it did. Any other failure is thrown on. */
  const refusal = async (some: KindItemInput[]): Promise<unknown> => {
    try {
      await upsertScenes(host, some, from);
      for (const { id } of some) written.add(id);
      return null;
    } catch (caught) {
      if (!isItemRejection(caught) && !isTimeout(caught)) throw caught;
      return caught;
    }
  };
  const leftOut = (id: string, why: unknown) => host.log?.(`Ether did not take the Scene ${id}: ${reasonOf(why)}`);
  const oneByOne = async (some: KindItemInput[], whole?: unknown) => {
    for (const item of some) {
      if (late.length >= LATE_A_CALL) {
        untried.push(toList(item));
        continue;
      }
      const why = whole !== undefined && some.length === 1 ? whole : await refusal([item]);
      if (why !== null) {
        if (isTimeout(why)) late.push({ scene: toList(item), why });
        else leftOut(item.id, why);
      }
    }
  };
  const others = items.filter((i) => listed[i.id]?.due === undefined);
  const whole = others.length > 0 ? await refusal(others) : null;
  if (whole !== null) await oneByOne(others, whole);
  await oneByOne(items.filter((i) => listed[i.id]?.due !== undefined));

  if (late.length > 0) {
    if (written.size === 0 && !(await writesAnother(host, [...late.map((l) => l.scene.id), ...untried.map((u) => u.id)], listed, now))) {
      await noteHeld(host.kv, late[0]!.scene.id, now);
      throw new EtherWritesNothing(late[0]!.why);
    }
    const givenUp = await noteLate(host.kv, { written: [...written], late: late.map((l) => l.scene), untried }, now);
    for (const { scene, why } of late) if (givenUp.includes(scene.id)) leftOut(scene.id, why);
  } else if (items.some((i) => listed[i.id])) await forgetLate(host.kv, [...written]);
  return items.filter((i) => written.has(i.id));
}

/** Write one item as it is, no Scene listed for later: why Ether did not take it while it writes another, or null. Throws any other failure. */
export async function notTaken(host: Host, item: KindItemInput): Promise<unknown> {
  try {
    await upsertScenes(host, [item]);
    return null;
  } catch (caught) {
    if (isItemRejection(caught)) return caught;
    if (!isTimeout(caught)) throw caught;
    if (!(await writesAnother(host, [item.id], await lateScenes(host.kv), Date.now()))) throw new EtherWritesNothing(caught);
    return caught;
  }
}

/** Nothing of a page was written in time, nor was another Scene (`writeItems`). */
export class EtherWritesNothing extends Error {
  constructor(cause: unknown) {
    super(reasonOf(cause), { cause });
    this.name = "EtherWritesNothing";
  }
}

/** Other Scenes written to tell, at most: one may be always late itself. */
const OTHERS_WRITTEN = 2;
const OTHERS_READ = 20;

/**
 * Whether Ether writes Scenes at all, when it wrote none of `ids` in time: asked by writing another
 * Scene it holds, read again just before (`writeHeld`), as it is but for its time of change spelled the
 * other way (`sameTime`), since Ether skips a write that changes nothing (`itemContentHash`,
 * `internal/pluginitems/upsert_hash.go`, v0.4.2-beta.10). In a Catalogue with no other Scene, only
 * once the first of `ids` was late a day ago.
 */
async function writesAnother(host: Host, ids: string[], listed: LateScenes, now: number): Promise<boolean> {
  const others: string[] = [];
  for (const from of [ids[0]!, ""]) {
    if (others.length > 0) break;
    const { items } = await kindsOf(host).items(KIND, from, OTHERS_READ);
    others.push(...items.filter((i) => !ids.includes(i.id) && !listed[i.id] && !isHiddenFromLists(i) && sameTime(i.etag) !== null).map((i) => i.id));
  }
  if (others.length === 0) return now - Math.min(...ids.map((id) => listed[id]?.since ?? now)) >= ALONE_MS;
  let asked = 0;
  for (const id of others) {
    if (asked >= OTHERS_WRITTEN) break;
    try {
      const done = await writeHeld(host, id, (held) => {
        const etag = sameTime(held.etag);
        return etag === null ? null : { ...held, etag };
      });
      if (done === "written") return true;
    } catch {
      // Not written either: the next one, or none.
      asked++;
    }
  }
  return false;
}

/** The same time in another spelling (`Z` or `+00:00`); null for what is no time. */
function sameTime(etag: string | undefined): string | null {
  const at = Date.parse(etag ?? "");
  if (Number.isNaN(at)) return null;
  const iso = new Date(at).toISOString();
  return etag === iso ? iso.replace("Z", "+00:00") : iso;
}

/** Ether refused an item's content ("plugins: kind item \"<id>\": …"), not a host failure. */
export function isItemRejection(caught: unknown): boolean {
  const message = reasonOf(caught);
  // Ether's fault arrives wrapped as JSON (`__ETHER_FAULT__{"message":"… kind item \\"id\\": …"}`),
  // so the quotes may be escaped (seen 2026-11-21, a summary over 20,000 characters). Since #768
  // Ether names the item for a database error too (`pluginitems: kind item "<id>": …`).
  return /kind item \\?"[^"\\]*\\?":/.test(message);
}
