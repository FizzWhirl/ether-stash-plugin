// Where the catalogue job keeps its state (`job.ts`), and whether it ever imported StashDB's
// Scenes: a module of its own, so ThePornDB's tasks can tell a StashDB key removed from one never
// saved (`theporndb/key-removed.ts`) without the catalogue job's imports.

import type { KvService } from "../host.ts";
import { kvRecords } from "../kv-records.ts";

export const STATE_KEY = "catalogue/state";

const imports = kvRecords<{ version?: number; scenesSince?: string | null; run?: unknown } | null>((v) => v?.version === 1, () => null);

/** Whether the catalogue job imported StashDB's Scenes: its first import finished, or one is under way. Throws when storage fails: a removed key would pass for one never saved. */
export async function catalogueHoldsStashDbScenes(kv: Pick<KvService, "get">): Promise<boolean> {
  const state = await imports.read(kv, STATE_KEY);
  return !!state && ((state.scenesSince ?? null) !== null || (state.run ?? null) !== null);
}
