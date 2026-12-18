// Keeping ThePornDB Scenes in the Catalogue: what a fetch from ThePornDB brought (a search, a
// Studio or Performer a Viewer opened; later Favourites and automatic Studios) written as `tpdb-`
// Scene items, the same items a StashDB Scene becomes (`catalogue/item.ts`), so StashFlow, the
// search, rule (f) and Play read them alike.
//
// - **What is left out:** creator sites (`isCreatorSite`), Scenes the Owner's What to import
//   leaves out (`keepScene`), and Scenes dated after today unless the Owner lists those
//   (`readShowUpcoming`): a later fetch of the same Scene keeps it once its day has come.
// - **Each write states the whole item** (Ether replaces every field), with its Available state
//   and its Local file mark, as the catalogue's own writes do (`catalogue/job.ts`, `apply`).
// - **Names by id.** StashFlow asks for a Scene list by a Studio's or Performer's id and the
//   adapter filters Scenes by name (`stash/scenes.ts`); StashDB answers its own ids' names, and
//   ThePornDB's are remembered here as their Scenes are kept (`thePornDBNames`), so a Viewer's list
//   never waits on ThePornDB.

import { sceneToItem } from "../catalogue/item.ts";
import { KIND } from "../catalogue/kind.ts";
import { keepScene, readFilters } from "../catalogue/filters.ts";
import { noteScenePerformers } from "../catalogue/performer-presence.ts";
import { THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import { isUpcoming, readShowUpcoming, todayOf } from "../catalogue/upcoming.ts";
import type { Host, KindItemInput } from "../host.ts";
import { withLocalFile } from "../local/scenes.ts";
import { LocalFileStore } from "../local/store.ts";
import { ReleaseStore } from "../playback/store.ts";
import type { StashScene } from "../stashdb/client.ts";

/**
 * A creator's own page on a clip platform (`ManyVids: <creator>`), told apart by its name alone:
 * the site is named after its parent or network, a colon, and the creator. 87% of a day's
 * ThePornDB Scenes were on such sites (ADR-0008). The setting that includes them, and the
 * platforms whose creators' sites are named otherwise, are the automatic-Studios ticket's (#9).
 */
export function isCreatorSite(studio: StashScene["studio"]): boolean {
  if (!studio?.parent) return false;
  const colon = studio.name.indexOf(":");
  return colon > 0 && studio.name.slice(0, colon).trim().toLowerCase() === studio.parent.name.trim().toLowerCase();
}

export type NameKind = "studio" | "performer" | "tag";

/** ThePornDB names grouped by the UUID's first two hex digits, one key a group (`theporndb/names/studio/3e`). */
const namesKey = (kind: NameKind, id: string) => `theporndb/names/${kind}/${id.slice(THEPORNDB_PREFIX.length, THEPORNDB_PREFIX.length + 2).toLowerCase()}`;

async function readGroup(host: Host, key: string): Promise<Record<string, string>> {
  try {
    const raw = await host.kv.get(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** The names of these ThePornDB ids that kept Scenes named, in order; an unknown id is left out. */
export async function thePornDBNames(host: Host, kind: NameKind, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const groups = new Map<string, Record<string, string>>();
  for (const id of ids) {
    const key = namesKey(kind, id);
    if (!groups.has(key)) groups.set(key, await readGroup(host, key));
    const name = groups.get(key)![id.toLowerCase()];
    if (name) out.set(id, name);
  }
  return out;
}

/** Remember the ThePornDB Studio, Performer and Tag names these Scenes give (StashDB ids are skipped). */
export async function rememberNames(host: Host, scenes: StashScene[]): Promise<void> {
  const named: [NameKind, string, string][] = [];
  for (const s of scenes) {
    if (s.studio) named.push(["studio", s.studio.id, s.studio.name]);
    if (s.studio?.parent) named.push(["studio", s.studio.parent.id, s.studio.parent.name]);
    for (const { performer } of s.performers) named.push(["performer", performer.id, performer.name]);
    for (const t of s.tags) named.push(["tag", t.id, t.name]);
  }
  const changed = new Map<string, Record<string, string>>();
  for (const [kind, id, name] of named) {
    if (!id.toLowerCase().startsWith(THEPORNDB_PREFIX)) continue;
    const key = namesKey(kind, id);
    const group = changed.get(key) ?? (await readGroup(host, key));
    if (group[id.toLowerCase()] === name) continue;
    group[id.toLowerCase()] = name;
    changed.set(key, group);
  }
  for (const [key, group] of changed) {
    try {
      await host.kv.put(key, JSON.stringify(group));
    } catch {
      // Storage full or busy: the names come again with the next keep.
    }
  }
}

/**
 * Set once the Catalogue holds a ThePornDB Scene, and never cleared (nothing deletes them yet), so
 * the sync's want and the Status page know a ThePornDB Catalogue exists in one small read
 * (`theporndb/sync.ts`) without asking Ether.
 */
export const HELD_KEY = "theporndb/held";

/** Whether the Catalogue has held ThePornDB Scenes (`HELD_KEY`). */
export async function holdsThePornDBScenes(host: Host): Promise<boolean> {
  try {
    return (await host.kv.get(HELD_KEY)) !== null;
  } catch {
    return false;
  }
}

/** What a keep wrote and left out. */
export interface Kept {
  written: KindItemInput[];
  leftOut: number;
}

/** Keeps these ThePornDB Scenes as Scene items, leaving out what the Catalogue does not hold. */
export async function keepThePornDBScenes(host: Host, scenes: StashScene[], nowMs: number): Promise<Kept> {
  const kinds = host.kinds;
  if (!kinds) throw new Error("kinds service missing: the manifest must declare the scene kind");
  const filters = await readFilters(host);
  const showUpcoming = await readShowUpcoming(host);
  const today = todayOf(nowMs);
  const files = new LocalFileStore(host.kv);
  const local = await files.scenesWithFiles(scenes.map((s) => s.id));
  const wanted = scenes.filter((s) => !s.deleted && (local.has(s.id) || (!isCreatorSite(s.studio) && keepScene(s, filters) && (showUpcoming || !isUpcoming(s, today)))));
  if (wanted.length === 0) return { written: [], leftOut: scenes.length };
  const available = await new ReleaseStore(host).availability(wanted.map((s) => s.id));
  const items = wanted.map((s) => (local.has(s.id) ? withLocalFile(sceneToItem(s, true, filters)) : sceneToItem(s, available.has(s.id), filters)));
  await kinds.upsert(KIND, items);
  await Promise.resolve(host.kv.put(HELD_KEY, "1")).catch(() => undefined);
  await rememberNames(host, wanted);
  // Hidden Performers named by these Scenes are shown again (`performer-presence.ts`).
  await noteScenePerformers(host, items).catch(() => undefined);
  return { written: items, leftOut: scenes.length - wanted.length };
}
