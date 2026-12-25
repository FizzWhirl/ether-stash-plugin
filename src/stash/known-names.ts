// What StashDB calls its Studios, Performers and Tags, remembered per instance as its answers name
// them: they change only by a StashDB rename.

import type { Host } from "../host.ts";
import { instanceMemory } from "../instance-memory.ts";
import type { StashScene } from "../stashdb/client.ts";
import { noteTagIds } from "./tag-ids.ts";

type Kind = "performer" | "studio" | "tag";

const MAX_NAMES = 20_000;

/** Names by `<kind>:<id>`. */
export const namesOf = instanceMemory(() => new Map<string, string>());

export function remember(host: Host, kind: Kind, id: string, name: string): void {
  const names = namesOf(host);
  if (names.size >= MAX_NAMES) names.delete(names.keys().next().value!);
  names.set(`${kind}:${id}`, name);
}

/** The names and Tag ids StashDB's Scenes state, so the answer that fetched them does not ask StashDB for them. */
export async function noteNamesOf(host: Host, scenes: StashScene[], now: number): Promise<void> {
  const tags = new Map<string, string>();
  for (const s of scenes) {
    if (s.studio) remember(host, "studio", s.studio.id, s.studio.name);
    for (const { performer } of s.performers) remember(host, "performer", performer.id, performer.name);
    for (const t of s.tags) tags.set(t.name, t.id);
  }
  for (const [name, id] of tags) remember(host, "tag", id, name);
  await noteTagIds(host, tags, now);
}
