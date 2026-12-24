// A Scene losing its last Local file (spec: "Catalogue and visibility", stories 61-62; grilling
// decision 21). While a StashDB Scene has a Local file it is in the library whatever the import's
// Tag and Studio exclusions say (`catalogue/job.ts` `apply` never removes it), and Available. When
// its last Local file goes (removed, Ignored, or Missing past the wait) the import's rules apply
// again: a Scene they leave out is removed from Ether, and one they keep is written again with its
// Releases' Available state alone. The Scope's date (the year) is no such rule here, as in every walk
// of the Catalogue: the Scene stays, and the removal task judges it (`scope/removal.ts`), which keeps
// one a Viewer played whatever its date.
//
// Every way a file stops being a Scene's Local file ends here: `removeLocalFile` for a file
// removed from the library (by hand, or Missing past the wait: ticket 08), and `localFileLeft` for
// a file whose record now says something else (a scan re-reading it, Ignored: ticket 10).
//
// The Scene is fetched by id from its own Catalogue source (StashDB or ThePornDB), as the import's own query never returns an excluded
// one. A fetch that fails leaves the Scene as it is and keeps its id: the next scan tries again
// (`retryLeaving`).
//
// **Missing files (ticket 08).** A file Missing but not yet past the wait still holds its Scene in
// the library: a StashDB Scene is written again without the Local file's Available (never removed
// for the import's exclusions), and a Local Scene is kept (the scan hides it). A Local Scene whose
// last file is removed, with none Missing, goes from Ether; its Watch history stays in the add-on's
// store, so the same file found again (same contents, same id) brings it back.

import { keepScene, readFilters, withoutScopeDate } from "../catalogue/filters.ts";
import { sceneToItem } from "../catalogue/item.ts";
import { isLocalSceneId } from "../catalogue/scene-id.ts";
import { KIND } from "../catalogue/kind.ts";
import type { Host } from "../host.ts";
import { ReleaseStore } from "../playback/store.ts";
import type { CatalogueSources } from "../catalogue/sources.ts";
import { kindsOf } from "./scenes.ts";
import { LocalFileStore } from "./store.ts";

/** Scenes whose last Local file went but whose StashDB fetch failed: tried again next scan. */
const LEAVING_KEY = "local/leaving";

export interface LeaveOptions {
  /** The install's Catalogue sources, to fetch the Scene by id; without its source the Scene waits in the retry list. */
  sources?: CatalogueSources | null;
  /** Scenes that still have a Missing file; read from the store when not given. */
  missing?: Set<string>;
}

/** The Scenes with a Missing file, from every record. */
export async function scenesWithMissing(host: Host): Promise<Set<string>> {
  const out = new Set<string>();
  for (const r of await new LocalFileStore(host.kv).all()) if (r.state === "missing" && r.sceneId) out.add(r.sceneId);
  return out;
}

async function heldByMissing(host: Host, sceneId: string, options: LeaveOptions): Promise<boolean> {
  if (options.missing) return options.missing.has(sceneId);
  return (await new LocalFileStore(host.kv).scenesWithMissing([sceneId])).has(sceneId);
}

async function readLeaving(host: Host): Promise<string[]> {
  try {
    const raw = await host.kv.get(LEAVING_KEY);
    const ids = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

async function writeLeaving(host: Host, ids: string[]): Promise<void> {
  if (ids.length > 0) await host.kv.put(LEAVING_KEY, JSON.stringify(ids));
  else await host.kv.delete(LEAVING_KEY);
}

/** Bring one Scene back under the import's rules; false when its Catalogue source could not be asked. */
async function reapply(host: Host, sceneId: string, options: LeaveOptions): Promise<boolean> {
  if ((await new LocalFileStore(host.kv).forScene(sceneId)).length > 0) return true;
  const source = options.sources?.forId(sceneId);
  if (!source) return false;
  let scene;
  try {
    scene = await source.scene(sceneId);
  } catch {
    return false;
  }
  const filters = await readFilters(host);
  if (!scene || scene.deleted || (!keepScene(scene, withoutScopeDate(filters)) && !(await heldByMissing(host, sceneId, options)))) {
    await kindsOf(host).delete(KIND, [sceneId]);
    return true;
  }
  const available = (await new ReleaseStore(host).availability([sceneId])).has(sceneId);
  await kindsOf(host).upsert(KIND, [sceneToItem(scene, available, filters)]);
  return true;
}

/** A file stopped being `sceneId`'s Local file: if it was the last, the import's rules apply again. */
export async function localFileLeft(host: Host, sceneId: string, options: LeaveOptions = {}): Promise<void> {
  if (isLocalSceneId(sceneId)) {
    if ((await new LocalFileStore(host.kv).forScene(sceneId)).length > 0 || (await heldByMissing(host, sceneId, options))) return;
    await kindsOf(host).delete(KIND, [sceneId]);
    return;
  }
  if (await reapply(host, sceneId, options)) return;
  const leaving = await readLeaving(host);
  if (!leaving.includes(sceneId)) await writeLeaving(host, [...leaving, sceneId]);
}

/** Remove a file from the library: its record goes, and its Scene follows the rules above. */
export async function removeLocalFile(host: Host, root: string, path: string, options: LeaveOptions = {}): Promise<void> {
  const removed = await new LocalFileStore(host.kv).remove(root, path);
  if (removed?.sceneId && removed.state !== "set-aside") await localFileLeft(host, removed.sceneId, options);
}

/** Try again the Scenes whose Catalogue fetch failed when their last Local file went. */
export async function retryLeaving(host: Host, options: LeaveOptions = {}): Promise<void> {
  const leaving = await readLeaving(host);
  if (leaving.length === 0) return;
  const still: string[] = [];
  for (const id of leaving) if (!(await reapply(host, id, options))) still.push(id);
  await writeLeaving(host, still);
}
