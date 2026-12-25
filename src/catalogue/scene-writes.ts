// Every write of a Scene's item to Ether, and every removal of one, goes through here, so that the
// add-on knows when what its lists hold may have changed: Ether says nothing of it, and its count of
// the Scenes is the same when one comes as another goes. What a list remembers is kept under
// `changeStamp` with that count (`stash/estimates.ts`).
//
// **What it costs.** The mark is one time, written after a write once in each `SPAN_MS` by each Ether
// instance: at most 12 small writes an hour from the one that runs Background work, none while no Scene
// is written. In exchange the stamp moves twice for a stretch that had changes: with its first,
// and as it ends, for those after it. So a list is never behind by more than that stretch and the
// minute an instance holds the library, and is read anew at most twice in it.

import type { Host, KindItemInput } from "../host.ts";
import { instanceMemory } from "../instance-memory.ts";
import { KIND, kindsOf } from "./kind.ts";

const CHANGED_KEY = "catalogue/changed";
export const SPAN_MS = 5 * 60_000;
const spanOf = (ms: number) => Math.floor(ms / SPAN_MS);

/** The span this instance last marked. */
const marked = instanceMemory(() => ({ span: -1 }));

async function noteChange(host: Host): Promise<void> {
  const now = Date.now();
  const memory = marked(host);
  if (memory.span === spanOf(now)) return;
  try {
    await host.kv.put(CHANGED_KEY, String(now));
    memory.span = spanOf(now);
  } catch {
    // Storage full or busy: the next write marks it.
  }
}

/** Writes these Scenes' items. Marked though Ether failed: one that ran out of time may be written yet. */
export async function upsertScenes(host: Host, items: KindItemInput[]): Promise<void> {
  try {
    await kindsOf(host).upsert(KIND, items);
  } finally {
    await noteChange(host);
  }
}

/** Removes these Scenes from Ether. */
export async function deleteScenes(host: Host, ids: string[]): Promise<void> {
  try {
    await kindsOf(host).delete(KIND, ids);
  } finally {
    await noteChange(host);
  }
}

const lastChange = async (host: Host): Promise<number> => Number((await host.kv.get(CHANGED_KEY)) ?? 0) || 0;

/** Names the Catalogue as it is: another once a Scene was written or removed. Throws when storage fails. */
export async function changeStamp(host: Host): Promise<string> {
  const span = spanOf(await lastChange(host));
  return `${span}${spanOf(Date.now()) > span ? "+" : ""}`;
}

/** Whether a Scene may have been written or removed since this time (ms); yes when storage fails. */
export async function changedSince(host: Host, at: number): Promise<boolean> {
  return lastChange(host).then((last) => spanOf(last) >= spanOf(at), () => true);
}
