// Whether the Catalogue holds a Scene, read from Ether by id outside an adapter request.
//
// Ether gives a job no read by id (`KindItemsByID` reaches a guest only as the adapter's
// `kinds.get`), so each id is one keyset read of `kinds.items` from just before it: its id less the
// last character. The page is `external_id > cursor ORDER BY external_id`
// (`KindItems`, `internal/pluginitems/store.go`, v0.4.1), so the id is the first item read unless
// another id shares all but its last character, when the read steps on. The order is the database's
// collation (PostgreSQL's may not be C), so no read is taken as saying anything of another id.

import type { Host, KindItemInput } from "../host.ts";
import { KIND } from "./kind.ts";

/** Steps past ids sharing all but the last character, at most: a hex digit has 16 values. */
const MOST_STEPS = 16;

/** The Catalogue's Scene item of this id, or null when it holds none. */
export async function heldSceneItem(host: Pick<Host, "kinds">, id: string): Promise<KindItemInput | null> {
  const kinds = host.kinds;
  if (!kinds) return null;
  const prefix = id.slice(0, -1);
  let cursor = prefix;
  for (let i = 0; i < MOST_STEPS; i++) {
    const first = (await kinds.items(KIND, cursor, 1)).items[0];
    if (first?.id === id) return first;
    if (first === undefined || !first.id.startsWith(prefix) || first.id > id) return null;
    cursor = first.id;
  }
  return null;
}

/** Those of these Scene ids the Catalogue holds: one read from just before each (`heldSceneItem`). */
export async function heldSceneIds(host: Pick<Host, "kinds">, ids: string[]): Promise<Set<string>> {
  const held = new Set<string>();
  for (const id of new Set(ids)) if (await heldSceneItem(host, id)) held.add(id);
  return held;
}
