// Both keys, a StashDB Studio's or Performer's Scene list (the Owner's decision of 2026-12-19,
// "Cheaper"): its ThePornDB twin's Scenes are fetched within the Viewer's request as a ThePornDB
// Studio's or Performer's list is (`lookups/lookups.ts`, `answerInRequest`), but only where ThePornDB
// clearly has more of them than StashDB, so a big Studio StashDB holds whole costs one request a
// month and nothing more.
//
// - **The twin** comes only from the pairings already made: a StashDB Studio's from
//   `studio-pairs.ts`, kept the other way here (`theporndb/pair/stashdb-studio/<hh>`, written when
//   the name and the site address agree, `noteStudioTwin`, never on the name alone, which may only
//   leave Scenes out), a StashDB Performer's from `performer-pair-store.ts`. No pairing, no request.
// - **The verdict** (`twinVerdict`): ThePornDB's total of the twin's Scenes (a page of 1, the same
//   Site/Parent/Network scope as the list, `meta.total`) against StashDB's count of the Studio's
//   (its child Studios' too, StashDB's `parentStudio`) or the Performer's, a page of 1 of
//   `queryScenes`. StashDB's own count, not what the Catalogue holds: What to import may hold a
//   window of it, which would make every Studio look short. Kept a month a twin
//   (`VERDICT_AGAIN_MS`, `theporndb/more/<hh>`, 64 keys).
// - **Clearly more** (`clearlyMore`): ThePornDB's total above StashDB's count by at least
//   `MORE_AT_LEAST` Scenes and at least `MORE_SHARE` of StashDB's. The share leaves out a large
//   Studio where StashDB lags a few days behind (a page fetched each time for a handful of Scenes);
//   the floor leaves out a small one a few duplicates or trailers apart.
// - **Capped** (ThePornDB's total at its 10,000 cap) is not known, and nothing is fetched: summing
//   it by year (about 40 requests, as research did) does not fit in a Viewer's request. Large
//   Studios with their child Studios (Brazzers 15,808, Team Skeet 18,729 by year on 2026-12-19) are such.

import { sourceOfId } from "../catalogue/scene-id.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import type { Host, KvService } from "../host.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import { fnv1a, fnvBucket } from "../local/store.ts";
import { readJSON } from "../storage.ts";
import { RESULT_CAP, type ThePornDB } from "./client.ts";
import { idsOfStashDbPerformer } from "./performer-pair-store.ts";
import { thePornDBListsFor, TPDB_QUERY } from "./source.ts";

const DAY_MS = 86_400_000;
/** A twin's verdict is asked again after a month. */
export const VERDICT_AGAIN_MS = 30 * DAY_MS;
/** ThePornDB has clearly more: at least this many Scenes more than StashDB… */
export const MORE_AT_LEAST = 20;
/** …and at least this share of StashDB's count more. */
export const MORE_SHARE = 0.1;

/** The StashDB Studios' twins: `theporndb/pair/stashdb-studio/<hh>`, by StashDB id. */
export const STUDIO_TWINS_PREFIX = "theporndb/pair/stashdb-studio/";
/** The verdicts: `theporndb/more/<hh>` (64), by the twin's `tpdb-` id. A cache, read leniently: one that cannot be read is asked for again. */
export const VERDICT_PREFIX = "theporndb/more/";
const VERDICT_BUCKETS = 64;

const lower = (id: string) => id.toLowerCase();
const twinsKept = kvRecords<Record<string, string[]>>(isKeyed, () => ({}));
const twinsKey = (stashId: string) => STUDIO_TWINS_PREFIX + fnvBucket(lower(stashId));
const verdictKey = (twinId: string) => VERDICT_PREFIX + (fnv1a(lower(twinId)) % VERDICT_BUCKETS).toString(16).padStart(2, "0");

/** Whether ThePornDB's total is clearly more than StashDB's count (`MORE_AT_LEAST`, `MORE_SHARE`). */
export function clearlyMore(thePornDB: number, stashDB: number): boolean {
  return thePornDB - stashDB >= Math.max(MORE_AT_LEAST, Math.ceil(stashDB * MORE_SHARE));
}

/** A ThePornDB Studio is surely this StashDB Studio (its name and site address agree): kept as its twin. Storage failing: noted again next time. */
export async function noteStudioTwin(kv: KvService, stashId: string, tpdbId: string): Promise<void> {
  try {
    await twinsKept.change(kv, twinsKey(stashId), (all) => {
      const known = Array.isArray(all[lower(stashId)]) ? all[lower(stashId)]! : [];
      return known.includes(lower(tpdbId)) ? null : { ...all, [lower(stashId)]: [...known, lower(tpdbId)] };
    });
  } catch {
    // Storage full or busy: nothing written.
  }
}

/** The ThePornDB Studios surely this StashDB Studio, first noted first. */
export async function studioTwinsOf(kv: Pick<KvService, "get">, stashId: string): Promise<string[]> {
  const found = (await twinsKept.read(kv, twinsKey(stashId)))[lower(stashId)];
  return Array.isArray(found) ? found : [];
}

/** These Studio ids with each StashDB one's ThePornDB twins: its list shows the Scenes kept from them too. */
export async function studioTwins(kv: Pick<KvService, "get">, ids: string[]): Promise<string[]> {
  const out = new Set(ids);
  for (const id of ids) if (sourceOfId(id) === "stashdb") for (const twin of await studioTwinsOf(kv, id).catch(() => [])) out.add(twin);
  return [...out];
}

/** A StashDB Studio or Performer whose list is asked, and its ThePornDB twin. */
export interface StashDbList {
  kind: "studio" | "performer";
  id: string;
}

/** The ThePornDB twin of a StashDB Studio or Performer, by its `tpdb-` id, from the pairings kept; null when none. */
export async function thePornDBTwinOf(kv: Pick<KvService, "get">, list: StashDbList): Promise<string | null> {
  if (sourceOfId(list.id) !== "stashdb") return null;
  try {
    const twins = list.kind === "studio" ? await studioTwinsOf(kv, list.id) : await idsOfStashDbPerformer(kv, list.id);
    return twins.find((id) => sourceOfId(id) === "theporndb") ?? null;
  } catch {
    return null;
  }
}

interface Verdict {
  at: number;
  /** ThePornDB's total of the twin's Scenes (at most its cap), and StashDB's count (absent when capped). */
  tpdb: number;
  stashdb?: number;
  more: boolean;
}

/**
 * Whether ThePornDB clearly has more Scenes of this twin than StashDB has of the Studio or
 * Performer, remembered `VERDICT_AGAIN_MS`: else one ThePornDB request (a page of 1; its number
 * first when not known) and one StashDB request (a page of 1), each through what the caller hands
 * in (a Viewer's request: its deadline and pace). Null when either could not be asked: nothing is
 * kept, and a later request asks again.
 */
export async function twinVerdict(host: Host, tpdb: ThePornDB, stashdb: CatalogueSource, list: StashDbList, twinId: string, now: number): Promise<boolean | null> {
  const key = verdictKey(twinId);
  const known = (await readJSON<Record<string, Verdict>>(host.kv, key, isKeyed))?.[lower(twinId)];
  if (known && typeof known.at === "number" && now - known.at < VERDICT_AGAIN_MS) return known.more === true;
  let verdict: Verdict;
  try {
    const lists = thePornDBListsFor(host, tpdb);
    const number = await lists.numberOf(list.kind === "studio" ? "sites" : "performers", twinId);
    const total = number === null ? 0 : (await lists.scenes(list.kind === "studio" ? TPDB_QUERY.site(number) : TPDB_QUERY.performer(number), 1, 1)).count;
    if (total >= RESULT_CAP) verdict = { at: now, tpdb: total, more: false };
    else {
      const counted = (list.kind === "studio" ? await stashdb.studioScenes(list.id, 1, 1) : await stashdb.performerScenes(list.id, 1, 1)).count;
      verdict = { at: now, tpdb: total, stashdb: counted, more: clearlyMore(total, counted) };
    }
  } catch {
    return null;
  }
  try {
    // Read again just before the write: another twin of this key may have been judged meanwhile.
    const all = (await readJSON<Record<string, Verdict>>(host.kv, key, isKeyed)) ?? {};
    // A verdict past its month is dropped, so a key holds only the twins opened within it.
    for (const [id, v] of Object.entries(all)) if (!(now - v?.at < VERDICT_AGAIN_MS)) delete all[id];
    all[lower(twinId)] = verdict;
    await host.kv.put(key, JSON.stringify(all));
  } catch {
    // Storage full or busy: asked again next time.
  }
  return verdict.more;
}
