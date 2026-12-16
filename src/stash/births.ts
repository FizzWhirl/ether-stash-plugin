// Performers' birth dates for a Scene's page (2026-11-23).
//
// StashFlow shows each Performer's age on the Scene's date beside their name, on the Scene's own
// page (`scene_performer_title.dart`, `ageAtSceneYear`), worked out from the Performer's
// `birthdate` on the Scene. The stored item keeps only the Performers' ids and names, so the dates
// are read from StashDB when a Scene is opened: its Performers together, in one host call
// (`http.fetchMany` through the StashDB client), and remembered for a week. A lookup that fails
// leaves that Performer's date empty: the name still shows, without an age.

import type { Host } from "../host.ts";
import type { StashDB } from "../stashdb/client.ts";
import { instanceMemory } from "../instance-memory.ts";

/** How long a birth date (or its absence) is remembered. */
export const BIRTH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const knownOf = instanceMemory(() => new Map<string, { at: number; birth: string | null }>());

/** Each id's StashDB birth date (`YYYY`, `YYYY-MM` or `YYYY-MM-DD`), or null when unknown. */
export async function birthDates(host: Host, db: StashDB, ids: string[], now = Date.now()): Promise<Map<string, string | null>> {
  const known = knownOf(host);
  const out = new Map<string, string | null>();
  const ask: string[] = [];
  for (const id of ids) {
    const kept = known.get(id);
    if (kept && now - kept.at < BIRTH_TTL_MS) out.set(id, kept.birth);
    else ask.push(id);
  }
  const answers = await Promise.all(ask.map((id) => db.performer(id).catch(() => undefined)));
  ask.forEach((id, i) => {
    const p = answers[i];
    if (p === undefined) return; // failed: not remembered, asked again next time
    const birth = p?.birth_date ?? null;
    known.set(id, { at: now, birth });
    out.set(id, birth);
  });
  if (known.size > 5000) known.clear();
  return out;
}
