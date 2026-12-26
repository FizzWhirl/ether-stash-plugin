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
// (`retryLeaving`). The scan notes the id before it writes the file's record (`noteLeaving`): stopped
// before the Scene was written again, only the note says it was the file's.
//
// **Missing files (ticket 08).** A file Missing but not yet past the wait still holds its Scene in
// the library: a StashDB Scene is written again without the Local file's Available (never removed
// for the import's exclusions), and a Local Scene is kept (the scan hides it). A Local Scene whose
// last file is removed, with none Missing, goes from Ether; its Watch history stays in the plugin's
// store, so the same file found again (same contents, same id) brings it back.

import { deleteScenes } from "../catalogue/scene-writes.ts";
import { keepScene, readFilters, withoutScopeDate } from "../catalogue/filters.ts";
import { isLocalSceneId, sourceOfId } from "../catalogue/scene-id.ts";
import { KIND, kindsOf } from "../catalogue/kind.ts";
import { rewriteHeld, withTagsOf, writeScene } from "../catalogue/write-scenes.ts";
import type { Host } from "../host.ts";
import { kvRecords } from "../kv-records.ts";
import { ReleaseStore } from "../playback/store.ts";
import type { CatalogueSources } from "../catalogue/sources.ts";
import type { StashScene } from "../stashdb/client.ts";
import { LocalFileStore } from "./store.ts";

/** Scenes a Local file is leaving, or whose last one went and whose fetch failed: tried again as a scan ends. */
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

/** Bring one Scene back under the import's rules, a Local Scene with no file left out of Ether; false when its Catalogue source could not be asked. */
async function reapply(host: Host, sceneId: string, options: LeaveOptions): Promise<boolean> {
  if ((await new LocalFileStore(host.kv).forScene(sceneId)).length > 0) return true;
  if (isLocalSceneId(sceneId)) {
    if (!(await heldByMissing(host, sceneId, options))) await deleteScenes(host, [sceneId]);
    return true;
  }
  const source = options.sources?.forId(sceneId);
  if (!source) return false;
  let scene;
  try {
    scene = await source.scene(sceneId);
  } catch {
    return false;
  }
  const filters = await readFilters(host);
  const byMissing = await heldByMissing(host, sceneId, options);
  const keeps = (s: StashScene | null) => !!s && !s.deleted && (byMissing || keepScene(s, withoutScopeDate(filters)));
  if (sourceOfId(sceneId) === "theporndb") {
    // One not held has nothing to leave, and one Merged into StashDB's meanwhile stays, hidden.
    const available = (await new ReleaseStore(host).availability([sceneId])).has(sceneId);
    if ((await rewriteHeld(host, sceneId, { available, local: false }, { keeps: (held) => keeps(scene && withTagsOf(held, scene)) })) !== "leftOut") return true;
  } else if (scene && keeps(scene)) {
    await writeScene(host, scene, { filters, local: new Set() });
    return true;
  }
  await deleteScenes(host, [sceneId]);
  return true;
}

/** A file stopped being `sceneId`'s Local file: if it was the last, the import's rules apply again. */
export async function localFileLeft(host: Host, sceneId: string, options: LeaveOptions = {}): Promise<void> {
  if (!(await reapply(host, sceneId, options))) return noteLeaving(host, sceneId);
  await leavingKept.change(host.kv, LEAVING_KEY, (leaving) => (leaving.includes(sceneId) ? leaving.filter((id) => id !== sceneId) : null));
}

/** Notes a Scene a file is about to leave, before the file's record says so: the end of a scan settles it, should this one stop (`retryLeaving`). */
export async function noteLeaving(host: Host, sceneId: string): Promise<void> {
  await leavingKept.change(host.kv, LEAVING_KEY, (leaving) => (leaving.includes(sceneId) ? null : [...leaving, sceneId]));
}

/** Remove a file from the library: its record goes, and its Scene follows the rules above. */
export async function removeLocalFile(host: Host, root: string, path: string, options: LeaveOptions = {}): Promise<void> {
  const removed = await new LocalFileStore(host.kv).remove(root, path);
  if (removed?.sceneId && removed.state !== "set-aside") await localFileLeft(host, removed.sceneId, options);
}

/** Settles the Scenes a file left that are not settled yet: the scan stopped first, or their Catalogue fetch failed. */
export async function retryLeaving(host: Host, options: LeaveOptions = {}): Promise<void> {
  const leaving = await leavingKept.read(host.kv, LEAVING_KEY);
  if (leaving.length === 0) return;
  const done = new Set<string>();
  for (const id of leaving) if (await reapply(host, id, options)) done.add(id);
  if (done.size > 0) await leavingKept.change(host.kv, LEAVING_KEY, (now) => now.filter((id) => !done.has(id)));
}
