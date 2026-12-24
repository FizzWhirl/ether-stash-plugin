// The Scene a Play is of now. Ether's own apps may still hold the hidden item of a Scene that became
// another, a ThePornDB Scene Merged into its StashDB twin (`theporndb/merge.ts`) or a Local Scene
// folded into the Scene it is (`local/fold-merges.ts`), and send that item to Play (`resolve.ts`) and
// to the prepare job (`prepare.ts`). Its Local files and Releases are the other Scene's now, and both
// act on that one: else the job would write what it finds where Play never reads it, and Play wait for good.

import { heldSceneItem } from "../catalogue/held-item.ts";
import { isLocalSceneId } from "../catalogue/scene-id.ts";
import type { Host, KindItemInput } from "../host.ts";
import { pendingMerges } from "../local/fold-merges.ts";
import { redirected } from "../theporndb/merged.ts";

type PlayedItem = KindItemInput & { unavailable?: unknown };

/** The request on the Scene its own became; the request itself when it became none, or that one is not in the Catalogue. */
export async function onSceneItIsNow<R extends { item?: PlayedItem }>(host: Host, request: R): Promise<R> {
  if (!request.item?.id) return request;
  let id = request.item.id;
  if (isLocalSceneId(id)) id = (await foldedInto(host, request.item)) ?? id;
  id = await redirected(host.kv, id);
  if (id === request.item.id) return request;
  const item = await heldSceneItem(host, id).catch(() => null);
  return item ? { ...request, item } : request;
}

/** The Scene a Local Scene's hidden item (`localFile: "no"`, kept 30 days for Viewers' history) was folded into. */
async function foldedInto(host: Host, item: PlayedItem): Promise<string | undefined> {
  if ((item.fields as { localFile?: string } | undefined)?.localFile !== "no") return undefined;
  const folds = await pendingMerges(host.kv).catch(() => []);
  return folds.filter((m) => m.from === item.id && !m.deleted).sort((a, b) => b.at - a.at)[0]?.to;
}
