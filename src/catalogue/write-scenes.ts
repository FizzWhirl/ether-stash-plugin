// The one place a Scene's item is built and written to Ether.
//
// Ether replaces the whole item on a write, every field, picture and hint, so a write that leaves
// something out loses it. Whoever writes a Scene therefore comes here, and what must go with it is
// put on here: whether it is Available, its "has a Local file" mark, and a ThePornDB Scene's
// Performers and Tags as StashDB's.
//
// - **A Scene of StashDB's** is built from what StashDB answers (`writeScenes`, `writeScene`): its
//   item holds nothing StashDB's answer and the add-on's own stores do not.
// - **A Scene of ThePornDB's** is built from ThePornDB's answer by its keep alone
//   (`theporndb/keep.ts`), which names StashDB's Performers and Tags in it first: that takes
//   StashDB's Tag list and a record for each Performer. Any later write starts from the item Ether
//   holds (`rewritten`), which names them already. ThePornDB's own answer, written as it is, would
//   take the Scene off StashDB's Performers' pages and out of its Tags' lists.
// - **A hidden Scene stays hidden** (`rewritten` answers null): a ThePornDB Scene Merged into
//   StashDB's, a Scene whose Viewers' history is still being moved. Only its own module shows it
//   again (a Local Scene whose file is back, `local/scenes.ts`).
// - **One Scene Ether refuses loses only itself** (`writeItems`): one bad item fails Ether's whole
//   write, so they are then written one by one. The catalogue's walk batches its writes by how long
//   they take (`catalogue/job.ts`, `apply`) and so writes its own, from the items built here.
//
// A Local Scene's item is built from its file and its details (`local/scenes.ts`), which no
// Catalogue source has, and written here.

import type { Host, KindItemInput } from "../host.ts";
import { isHiddenFromLists, LOCAL_FILE_FIELD, withLocalFile } from "../local/file-marks.ts";
import { LocalFileStore } from "../local/store.ts";
import { ReleaseStore } from "../playback/store.ts";
import type { StashScene } from "../stashdb/client.ts";
import type { CatalogueFilters } from "./filters.ts";
import { sceneToItem } from "./item.ts";
import { KIND, kindsOf } from "./kind.ts";

/** What the add-on's own stores say of the Scenes being written. */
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

/** How a Scene is written: `local`, those with a Local file, when the caller has read them. */
export interface WriteOptions {
  filters: CatalogueFilters;
  local?: ReadonlySet<string>;
}

async function builtItems(host: Host, scenes: StashScene[], { filters, local }: WriteOptions): Promise<KindItemInput[]> {
  const ids = scenes.map((s) => s.id);
  const withFile = local ?? (await new LocalFileStore(host.kv).scenesWithFiles(ids));
  const available = await new ReleaseStore(host).availability(ids.filter((id) => !withFile.has(id)));
  return scenes.map((s) => sceneItem(s, { available, local: withFile }, filters));
}

/** Write these Scenes from their Catalogue source's answers; answers the items written, those Ether refused left out. */
export async function writeScenes(host: Host, scenes: StashScene[], options: WriteOptions): Promise<KindItemInput[]> {
  return scenes.length === 0 ? [] : writeItems(host, await builtItems(host, scenes, options));
}

/** Write one Scene from its Catalogue source's answer. Throws when Ether refuses it: the caller's next step needs it written. */
export async function writeScene(host: Host, scene: StashScene, options: WriteOptions): Promise<void> {
  for (const item of await builtItems(host, [scene], options)) await writeItem(host, item);
}

/** Write one item as it is. Throws when Ether refuses it. */
export async function writeItem(host: Host, item: KindItemInput): Promise<void> {
  await kindsOf(host).upsert(KIND, [item]);
}

/**
 * The item Ether holds with its Available state and Local file mark as they are now, everything else
 * kept; null for a hidden one, which stays as it is. `local` undefined: not known, its mark is left.
 */
export function rewritten(held: KindItemInput & { unavailable?: unknown }, state: { available: boolean; local?: boolean }): KindItemInput | null {
  if (isHiddenFromLists(held)) return null;
  const { unavailable: _, ...item } = held;
  if (state.local) return withLocalFile(item);
  const { [LOCAL_FILE_FIELD]: mark, ...fields } = item.fields ?? {};
  return { ...item, fields: { ...fields, ...(state.local === undefined && mark !== undefined ? { [LOCAL_FILE_FIELD]: mark } : {}), availability: state.available ? "yes" : "no" } };
}

/** A ThePornDB Scene as fetched, with the Tags its item holds (StashDB's): what a Tag left out under What to import is asked of. */
export function withTagsOf(held: KindItemInput, scene: StashScene): StashScene {
  const tags = held.fields?.tags;
  return { ...scene, tags: Array.isArray(tags) ? tags.map((name) => ({ id: "", name: String(name) })) : [] };
}

/** Items Ether may fail to write in time, with none written yet, before it is taken as down: each may take its 30 s. */
const LATE_AT_MOST = 2;

/**
 * Write these items at once; when Ether refuses one, or cannot write them all in time, one by one,
 * leaving out (and naming in the add-on's log) each it still does not take. Answers those written.
 * Throws when none could be written in time: Ether is down or busy, and the page is tried again.
 */
async function writeItems(host: Host, items: KindItemInput[]): Promise<KindItemInput[]> {
  const kinds = kindsOf(host);
  /** Why Ether did not take them, or null when it did; any other failure is thrown on. */
  const refusal = async (some: KindItemInput[]): Promise<unknown> => {
    try {
      await kinds.upsert(KIND, some);
      return null;
    } catch (caught) {
      if (!isItemRejection(caught) && !isTimeout(caught)) throw caught;
      return caught;
    }
  };
  const whole = await refusal(items);
  if (whole === null) return items;
  const written: KindItemInput[] = [];
  const left: { id: string; why: unknown }[] = [];
  for (const item of items) {
    const why = items.length === 1 ? whole : await refusal([item]);
    if (why === null) written.push(item);
    else left.push({ id: item.id, why });
    if (written.length === 0 && left.filter((l) => isTimeout(l.why)).length >= LATE_AT_MOST) break;
  }
  const late = left.find((l) => isTimeout(l.why));
  if (written.length === 0 && late) throw late.why;
  for (const { id, why } of left) host.log?.(`Ether did not take the Scene ${id}: ${why instanceof Error ? why.message : String(why)}`);
  return written;
}

/** Ether refused an item's content ("plugins: kind item \"<id>\": …"), not a host failure. */
export function isItemRejection(caught: unknown): boolean {
  const message = caught instanceof Error ? caught.message : String(caught);
  // Ether's fault arrives wrapped as JSON (`__ETHER_FAULT__{"message":"… kind item \\"id\\": …"}`),
  // so the quotes may be escaped (seen 2026-11-21, a summary over 20,000 characters). Since #768
  // Ether names the item for a database error too (`pluginitems: kind item "<id>": …`).
  return /kind item \\?"[^"\\]*\\?":/.test(message);
}

/** Whether a host call failed by running out of time. */
export function isTimeout(caught: unknown): boolean {
  return /deadline|timeout|timed out/i.test(caught instanceof Error ? caught.message : String(caught));
}
