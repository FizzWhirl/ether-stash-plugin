// ThePornDB's Scenes with the names their items would have, as far as known without asking a source.

import { isThePornDbId } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import type { StashPerformerRef, StashScene } from "../stashdb/client.ts";
import { readPair } from "./performer-pair-store.ts";
import { withStashDbPerformers } from "./performer-pairs.ts";
import { withKnownStashDbTags } from "./tags.ts";

/** These Scenes with StashDB's names for the Tags its kept list has and the Performers paired so far. Never throws. */
export async function asStashDbNames(host: Host, scenes: StashScene[]): Promise<StashScene[]> {
  const twins = new Map<string, StashPerformerRef>();
  for (const id of new Set(scenes.flatMap((s) => s.performers.map(({ performer }) => performer.id)))) {
    const twin = isThePornDbId(id) ? (await readPair(host.kv, id).catch(() => null))?.stashdb : null;
    if (twin) twins.set(id, twin);
  }
  const tagged = await withKnownStashDbTags(host, scenes).catch(() => scenes);
  return tagged.map((s) => withStashDbPerformers(s, twins));
}
