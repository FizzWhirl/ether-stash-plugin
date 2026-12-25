// The one place a Catalogue Scene's item is built and written to Ether.
//
// Ether replaces the whole item on a write, every field, picture and hint, so a write that leaves
// something out loses it. Whoever writes a Catalogue Scene therefore comes here, and what must go
// with it is put on here: whether it is Available, its "has a Local file" mark, and a ThePornDB
// Scene's Performers and Tags as StashDB's.
//
// - **From its Catalogue source's answer** (`writeScenes`, `writeScene`, `writeSceneAs`): a StashDB Scene, whose item
//   holds nothing that StashDB's answer and the add-on's own stores do not, and a ThePornDB Scene by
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

import type { Host, KindItemInput } from "../host.ts";
import { isHiddenFromLists, LOCAL_FILE_FIELD, withLocalFile } from "../local/file-marks.ts";
import { LocalFileStore } from "../local/store.ts";
import { ReleaseStore } from "../playback/store.ts";
import type { StashScene } from "../stashdb/client.ts";
import { mergedInto } from "../theporndb/merged.ts";
import type { CatalogueFilters } from "./filters.ts";
import { heldSceneItem } from "./held-item.ts";
import { sceneToItem } from "./item.ts";
import { KIND, kindsOf } from "./kind.ts";
import { forgetLate, lateScenes, noteHeld, noteLate, writesAnother } from "./late-scenes.ts";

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

/** Write these Scenes from their Catalogue source's answers; answers the items written, those Ether does not take left out (`writeItems`). */
export async function writeScenes(host: Host, scenes: StashScene[], options: WriteOptions): Promise<KindItemInput[]> {
  return scenes.length === 0 ? [] : writeItems(host, await builtItems(host, scenes, options));
}

/** Write one Scene from its Catalogue source's answer. Throws when Ether refuses it: the caller's next step needs it written. */
export async function writeScene(host: Host, scene: StashScene, options: WriteOptions): Promise<void> {
  await kindsOf(host).upsert(KIND, await builtItems(host, [scene], options));
}

/** Whether a Scene is Available and has a Local file; `local` undefined: not known, its mark is left as it is. */
export interface SceneState {
  available: boolean;
  local?: boolean;
}

/** Write one StashDB Scene from StashDB's answer in this state, its stores read by the caller. Throws when Ether refuses it. */
export async function writeSceneAs(host: Host, scene: StashScene, { available, local }: SceneState, filters: CatalogueFilters): Promise<void> {
  const when = (yes: boolean | undefined) => new Set(yes ? [scene.id] : []);
  await kindsOf(host).upsert(KIND, [sceneItem(scene, { available: when(available), local: when(local) }, filters)]);
}

/**
 * Write the Scene again from the item Ether holds, read now, with this state and everything else
 * kept. Answers `"written"`; `"leftOut"`, with nothing written, when `keeps` says the Catalogue does
 * not keep the Scene of that item; or `"none"` when there is none to write: not held, hidden, or
 * Merged into StashDB's (noted before its item is hidden, so asked after the item is read).
 * `inHand`: the whole item the caller has, written when Ether holds none and the Scene is Available now.
 */
export async function rewriteHeld(host: Host, id: string, state: SceneState, { keeps = () => true, inHand }: { keeps?: (held: KindItemInput) => boolean; inHand?: KindItemInput } = {}): Promise<"written" | "leftOut" | "none"> {
  const item = (await heldSceneItem(host, id)) ?? (state.available ? inHand : undefined);
  if (!item || isHiddenFromLists(item) || (await mergedInto(host.kv, [id])).size > 0) return "none";
  if (!keeps(item)) return "leftOut";
  await kindsOf(host).upsert(KIND, [inState(item, state)]);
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
 * - **refused** (`isItemRejection`): left out, and named in the add-on's log;
 * - **not written in time**: left out and listed, to be tried again on its own over the next hours
 *   (`late-scenes.ts`), and named in the log when given up. Those listed before are written after the
 *   others, one by one, and forgotten once written.
 *
 * Throws when nothing is written in time while Ether writes no other Scene either (`writesAnother`):
 * it is down or busy, and the caller's page is held.
 */
async function writeItems(host: Host, items: KindItemInput[]): Promise<KindItemInput[]> {
  const kinds = kindsOf(host);
  const now = Date.now();
  const listed = await lateScenes(host.kv);
  const written = new Set<string>();
  const late: { id: string; why: unknown }[] = [];
  const untried: string[] = [];
  /** Writes these; why Ether did not take them, or null when it did. Any other failure is thrown on. */
  const refusal = async (some: KindItemInput[]): Promise<unknown> => {
    try {
      await kinds.upsert(KIND, some);
      for (const { id } of some) written.add(id);
      return null;
    } catch (caught) {
      if (!isItemRejection(caught) && !isTimeout(caught)) throw caught;
      return caught;
    }
  };
  const leftOut = (id: string, why: unknown) => host.log?.(`Ether did not take the Scene ${id}: ${why instanceof Error ? why.message : String(why)}`);
  const oneByOne = async (some: KindItemInput[], whole?: unknown) => {
    for (const item of some) {
      if (late.length >= LATE_A_CALL) {
        untried.push(item.id);
        continue;
      }
      const why = whole !== undefined && some.length === 1 ? whole : await refusal([item]);
      if (why !== null) {
        if (isTimeout(why)) late.push({ id: item.id, why });
        else leftOut(item.id, why);
      }
    }
  };
  const others = items.filter((i) => listed[i.id]?.due === undefined);
  const whole = others.length > 0 ? await refusal(others) : null;
  if (whole !== null) await oneByOne(others, whole);
  await oneByOne(items.filter((i) => listed[i.id]?.due !== undefined));

  const lateIds = late.map((l) => l.id);
  if (lateIds.length > 0) {
    if (written.size === 0 && !(await writesAnother(host, [...lateIds, ...untried], listed, now))) {
      await noteHeld(host.kv, lateIds[0]!, now);
      throw late[0]!.why;
    }
    const givenUp = await noteLate(host.kv, { written: [...written], late: lateIds, untried }, now);
    for (const { id, why } of late) if (givenUp.includes(id)) leftOut(id, why);
  } else if (items.some((i) => listed[i.id])) await forgetLate(host.kv, [...written]);
  return items.filter((i) => written.has(i.id));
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
