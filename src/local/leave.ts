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
import { heldSceneItem } from "../catalogue/held-item.ts";
import { isLocalSceneId, sourceOfId } from "../catalogue/scene-id.ts";
import { KIND, kindsOf } from "../catalogue/kind.ts";
import { rewritten, withTagsOf, writeItem, writeScene } from "../catalogue/write-scenes.ts";
import type { Host } from "../host.ts";
import { kvRecords } from "../kv-records.ts";
import { ReleaseStore } from "../playback/store.ts";
import type { CatalogueSources } from "../catalogue/sources.ts";
import { isHiddenFromLists } from "./file-marks.ts";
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

const leavingKept = kvRecords<string[]>((v) => Array.isArray(v) && v.every((id) => typeof id === "string"), () => [], { dropEmpty: true });

/** Bring one Scene back under the import's rules; false when its Catalogue source could not be asked. */
async function reapply(host: Host, sceneId: string, options: LeaveOptions): Promise<boolean> {
  if ((await new LocalFileStore(host.kv).forScene(sceneId)).length > 0) return true;
  const source = options.sources?.forId(sceneId);
  if (!source) return false;
  // A ThePornDB Scene's item is written from the one Ether holds (`catalogue/write-scenes.ts`). One it
  // does not hold has nothing to leave, and one Merged into StashDB's meanwhile stays, hidden.
  const held = sourceOfId(sceneId) === "theporndb" ? await heldSceneItem(host, sceneId) : null;
  if (sourceOfId(sceneId) === "theporndb" && (!held || isHiddenFromLists(held))) return true;
  let scene;
  try {
    scene = await source.scene(sceneId);
  } catch {
    return false;
  }
  const filters = await readFilters(host);
  if (scene && held) scene = withTagsOf(held, scene);
  if (!scene || scene.deleted || (!keepScene(scene, withoutScopeDate(filters)) && !(await heldByMissing(host, sceneId, options)))) {
    await kindsOf(host).delete(KIND, [sceneId]);
    return true;
  }
  if (held) await writeItem(host, rewritten(held, { available: (await new ReleaseStore(host).availability([sceneId])).has(sceneId), local: false })!);
  else await writeScene(host, scene, { filters, local: new Set() });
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
  await leavingKept.change(host.kv, LEAVING_KEY, (leaving) => (leaving.includes(sceneId) ? null : [...leaving, sceneId]));
}

/** Remove a file from the library: its record goes, and its Scene follows the rules above. */
export async function removeLocalFile(host: Host, root: string, path: string, options: LeaveOptions = {}): Promise<void> {
  const removed = await new LocalFileStore(host.kv).remove(root, path);
  if (removed?.sceneId && removed.state !== "set-aside") await localFileLeft(host, removed.sceneId, options);
}

/** Try again the Scenes whose Catalogue fetch failed when their last Local file went. */
export async function retryLeaving(host: Host, options: LeaveOptions = {}): Promise<void> {
  const leaving = await leavingKept.read(host.kv, LEAVING_KEY);
  if (leaving.length === 0) return;
  const done = new Set<string>();
  for (const id of leaving) if (await reapply(host, id, options)) done.add(id);
  if (done.size > 0) await leavingKept.change(host.kv, LEAVING_KEY, (now) => now.filter((id) => !done.has(id)));
}
