// Where the catalogue job keeps its state (`job.ts`), and whether it ever imported StashDB's
// Scenes: a module of its own, so ThePornDB's tasks can tell a StashDB key removed from one never
// saved (`theporndb/key-removed.ts`) without the catalogue job's imports.

import type { KvService } from "../host.ts";
import { readJSON } from "../storage.ts";

export const STATE_KEY = "catalogue/state";

/** Whether the catalogue job imported StashDB's Scenes: its first import finished, or one is under way. */
export async function catalogueHoldsStashDbScenes(kv: Pick<KvService, "get">): Promise<boolean> {
  const state = await readJSON<{ version?: number; scenesSince?: string | null; run?: unknown }>(kv, STATE_KEY, (v) => v?.version === 1);
  return !!state && ((state.scenesSince ?? null) !== null || (state.run ?? null) !== null);
}
