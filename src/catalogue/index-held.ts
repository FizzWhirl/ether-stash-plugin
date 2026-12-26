// Which Scenes Ether holds, as the Scene index has it: a mark on their rows (`HELD`), written with every
// Scene's item and taken off with it (`index-writes.ts`). One read by ids, where Ether gives a job none
// (`held-item.ts` reads each id by itself).
//
// The mark can be behind Ether for a moment, or until the index's task puts right what it missed. So
// what is to be done on a "yes" that would lose a Scene is asked of Ether first.

import type { Host } from "../host.ts";
import { sceneIndex } from "../index/scene-index.ts";

export const HELD: Record<string, unknown> = { held: "yes" };

/** Those of these Scenes the index has as held in Ether. */
export async function markedHeld(host: Host, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const view = await sceneIndex(host).at();
  return new Set((await view.page({ query: { facets: { stashId: ids, held: ["yes"] } }, offset: 0, limit: ids.length })).ids);
}
