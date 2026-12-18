// Where the pairings of ThePornDB Performers with StashDB ones are kept (`performer-pairs.ts`),
// apart from the rule so that a Viewer's Favourites (`stash/viewer-state.ts`) can read them without
// the rest of ThePornDB's code.
//
// **256 keys each, never one a Performer.** Ether refuses every write of an add-on past 10,000
// keys (`KVQuotaKeys`, internal/plugins/store.go:112 and :1064 at v0.4.1), and a ThePornDB
// Catalogue names tens of thousands of Performers, so the records are spread by FNV-1a of the id:
//
// - `theporndb/pair/performer/<hh>`: ThePornDB Performers' pairings by `tpdb-` id (StashDB's
//   Performer as a Scene names them), or that none was found and when.
// - `theporndb/pair/stashdb-performer/<hh>`: by StashDB id, the ids that are that Performer
//   elsewhere (ThePornDB Performers paired with them, StashDB Performers merged into them), and
//   which StashDB Performer an id was merged into.
//
// A key is read, changed and written, so two jobs writing one key at once can lose one's change.
// Each loss heals: a pairing lost is decided again by the next keep naming the Performer, and a
// keep using a pairing writes its StashDB side again when that is missing (`ensureTwin`).

import { sourceOfId } from "../catalogue/scene-id.ts";
import type { KvService } from "../host.ts";
import { fnvBucket } from "../local/store.ts";
import type { StashPerformerRef } from "../stashdb/client.ts";

export interface PerformerPair {
  v: 1;
  /** When it was last decided. */
  at: number;
  /** The StashDB Performer, as a Scene names them; null: none surely is (asked again after a week). */
  stashdb: StashPerformerRef | null;
}

type Pairs = Record<string, PerformerPair>;

interface Twins {
  v: 1;
  /** By StashDB id: the other ids that are this Performer. */
  twins: Record<string, string[]>;
  /** By StashDB id: the Performer StashDB merged it into. */
  merged: Record<string, string>;
}

const PAIRS_PREFIX = "theporndb/pair/performer/";
const TWINS_PREFIX = "theporndb/pair/stashdb-performer/";
/** The buckets, in order: the sync's upkeep walks them with a cursor. */
export const PAIR_BUCKETS = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

const lower = (id: string) => id.toLowerCase();
const pairsKey = (tpdbId: string) => PAIRS_PREFIX + fnvBucket(lower(tpdbId));
const twinsKey = (stashId: string) => TWINS_PREFIX + fnvBucket(lower(stashId));

/**
 * A key read as JSON: null when absent, unreadable or not of the shape. Unlike `storage.ts`'s
 * `readJSON`, storage failing throws: an unstar must not go on without the pairing (`viewer-state.ts`).
 */
async function readKey<T>(kv: Pick<KvService, "get">, key: string, fits: (v: T) => boolean): Promise<T | null> {
  const raw = await kv.get(key);
  try {
    const parsed = raw ? (JSON.parse(raw) as T | null) : null;
    return parsed !== null && fits(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
const readPairs = async (kv: Pick<KvService, "get">, key: string): Promise<Pairs> =>
  (await readKey<Pairs>(kv, key, (v) => typeof v === "object" && v !== null && !Array.isArray(v))) ?? {};
const readTwins = async (kv: Pick<KvService, "get">, key: string): Promise<Twins> =>
  (await readKey<Twins>(kv, key, (v) => v?.v === 1 && typeof v.twins === "object" && typeof v.merged === "object")) ?? { v: 1, twins: {}, merged: {} };

/** A ThePornDB Performer's pairing, or null when none was decided. */
export async function readPair(kv: Pick<KvService, "get">, tpdbId: string): Promise<PerformerPair | null> {
  const pair = (await readPairs(kv, pairsKey(tpdbId)))[lower(tpdbId)];
  return pair?.v === 1 && typeof pair.at === "number" ? pair : null;
}

/** Records a ThePornDB Performer's pairing (or that none was found); a pairing also on StashDB's side. */
export async function writePair(kv: KvService, tpdbId: string, stashdb: StashPerformerRef | null, now: number): Promise<void> {
  const key = pairsKey(tpdbId);
  const pairs = await readPairs(kv, key);
  pairs[lower(tpdbId)] = { v: 1, at: now, stashdb };
  await kv.put(key, JSON.stringify(pairs));
  if (stashdb) await ensureTwin(kv, stashdb.id, tpdbId);
}

/** `id` is among the ids that are this StashDB Performer: written when missing. */
export async function ensureTwin(kv: KvService, stashId: string, id: string): Promise<void> {
  const key = twinsKey(stashId);
  const t = await readTwins(kv, key);
  const ids = t.twins[lower(stashId)] ?? [];
  if (ids.includes(lower(id))) return;
  t.twins[lower(stashId)] = [...ids, lower(id)];
  await kv.put(key, JSON.stringify(t));
}

/** The StashDB Performer alive for this id: the one StashDB merged it into, as far as known (`repointPairs`). */
async function survivorOf(kv: Pick<KvService, "get">, stashId: string): Promise<string> {
  let id = lower(stashId);
  for (let hop = 0; hop < 8; hop++) {
    const next = (await readTwins(kv, twinsKey(id))).merged[id];
    if (!next) break;
    id = next;
  }
  return id;
}

/**
 * The ids that are this StashDB Performer: the one alive for it (`survivorOf`), and every id that
 * is that one elsewhere (ThePornDB Performers paired with them, StashDB Performers merged into them).
 */
export async function idsOfStashDbPerformer(kv: Pick<KvService, "get">, stashId: string): Promise<string[]> {
  const alive = await survivorOf(kv, stashId);
  return [...new Set([lower(stashId), alive, ...((await readTwins(kv, twinsKey(alive))).twins[alive] ?? [])])];
}

/** Whether any pairing with a StashDB Performer is kept (one storage list): the sync's weekly check has something to do. */
export async function anyPairings(kv: Pick<KvService, "list">): Promise<boolean> {
  try {
    return (await kv.list(TWINS_PREFIX)).length > 0;
  } catch {
    return false;
  }
}

/** The StashDB Performers paired with ThePornDB ones in one bucket (`PAIR_BUCKETS`). */
export async function pairedStashDbPerformersIn(kv: Pick<KvService, "get">, bucket: string): Promise<string[]> {
  const t = await readTwins(kv, TWINS_PREFIX + bucket);
  return Object.entries(t.twins).filter(([, ids]) => ids.some((id) => sourceOfId(id) === "theporndb")).map(([id]) => id);
}

/**
 * StashDB merged `from` into `to` (StashDB's Performer as a Scene names them): every pairing with
 * `from` is re-pointed to `to`, and `from` is kept among `to`'s ids and as merged into it, since
 * ThePornDB Scenes kept before name it and a Viewer may favour it.
 */
export async function repointPairs(kv: KvService, from: string, to: StashPerformerRef, now: number): Promise<void> {
  const fromKey = twinsKey(from);
  const ids = (await readTwins(kv, fromKey)).twins[lower(from)] ?? [];
  for (const id of ids) {
    if (sourceOfId(id) === "theporndb") await writePair(kv, id, to, now);
    else await ensureTwin(kv, to.id, id);
  }
  await ensureTwin(kv, to.id, from);
  const t = await readTwins(kv, fromKey);
  delete t.twins[lower(from)];
  t.merged[lower(from)] = lower(to.id);
  await kv.put(fromKey, JSON.stringify(t));
}

/**
 * These Performer ids with every id that is the same Performer (a Scene kept before a pairing, or
 * before a StashDB merge, names the other): a `tpdb-` id's StashDB Performer and theirs, a StashDB
 * id's. A read or two an id.
 */
export async function performerTwins(kv: Pick<KvService, "get">, ids: string[]): Promise<string[]> {
  const out = new Set(ids);
  for (const id of ids) {
    try {
      const stash = sourceOfId(id) === "theporndb" ? (await readPair(kv, id))?.stashdb?.id : sourceOfId(id) === "stashdb" ? id : undefined;
      if (stash) for (const twin of await idsOfStashDbPerformer(kv, stash)) out.add(twin);
    } catch {
      // Storage busy: this id's own Scenes only.
    }
  }
  return [...out];
}

/** The StashDB Performer a ThePornDB Performer is paired with, by id, or null. Throws when storage cannot be read. */
export async function stashDbPerformerOf(kv: Pick<KvService, "get">, tpdbId: string): Promise<string | null> {
  return (await readPair(kv, tpdbId))?.stashdb?.id ?? null;
}

/** Each paired ThePornDB Performer of these ids, to their StashDB one. Throws when storage cannot be read. */
export async function asPairedPerformers(kv: Pick<KvService, "get">, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const id of ids) if (sourceOfId(id) === "theporndb") {
    const stash = await stashDbPerformerOf(kv, id);
    if (stash) out.set(id, stash);
  }
  return out;
}
