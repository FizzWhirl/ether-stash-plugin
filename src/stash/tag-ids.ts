// StashDB's Tag ids by name, kept once for the library instead of on every Scene (2026-11-24).
//
// StashFlow links a Scene's Tag to its page by the Tag's StashDB id. Items carried every Tag's id
// and name in their hints: 58% of the hints, about 1 KB a Scene. A Scene's Tag names are in its
// `tags` field already, so the ids come from one map, `stash/tag-ids` in KV: names StashFlow shows
// that the map lacks are asked of StashDB in one request (`tagsNamed`, at most `ASK_AT_ONCE`) and
// kept. A Tag StashDB no longer knows by that name (renamed since the Scene was written) is
// remembered as unknown for a day. When StashDB cannot be asked, a Tag's id is its name, and
// `FindTag` reads a name too (`directory.ts`), so the link still opens the Tag.

import type { Host } from "../host.ts";
import { sourceOfId } from "../catalogue/scene-id.ts";
import type { StashDB } from "../stashdb/client.ts";
import { isQuotaError } from "../storage.ts";
import { instanceMemory } from "../instance-memory.ts";

export const TAG_IDS_KEY = "stash/tag-ids";
/** Names asked of StashDB in one request. */
export const ASK_AT_ONCE = 100;
/** An unknown name is asked again after this long. */
export const UNKNOWN_TTL_MS = 24 * 60 * 60 * 1000;
/** Names kept (StashDB has about 3,000 Tags; renamed ones linger until dropped). */
export const MAX_NAMES = 6000;
/** How long an instance trusts the map it read. */
const HELD_MS = 5 * 60 * 1000;

/** id, or null with when it was found unknown. */
type Entry = string | [null, number];
const heldOf = instanceMemory(() => ({ map: null as { at: number; ids: Record<string, Entry> } | null }));

async function read(host: Host, now: number): Promise<Record<string, Entry>> {
  const held = heldOf(host).map;
  if (held && now - held.at < HELD_MS) return held.ids;
  let ids: Record<string, Entry> = {};
  try {
    const raw = await host.kv.get(TAG_IDS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) ids = parsed as Record<string, Entry>;
  } catch {
    // Unreadable: built again as names are asked.
  }
  heldOf(host).map = { at: now, ids };
  return ids;
}

/**
 * Ids for these Tag names: from the map, else StashDB (one request), else none. Never throws:
 * a name without an id is left out.
 */
export async function tagIds(host: Host, db: StashDB | null, names: string[], now = Date.now()): Promise<Map<string, string>> {
  const ids = await read(host, now);
  const out = new Map<string, string>();
  const missing: string[] = [];
  for (const name of new Set(names)) {
    const e = ids[name];
    if (typeof e === "string") out.set(name, e);
    else if (!e || now - e[1] >= UNKNOWN_TTL_MS) missing.push(name);
  }
  if (missing.length === 0 || !db) return out;
  const ask = missing.slice(0, ASK_AT_ONCE);
  const found = await db.tagsNamed(ask).catch(() => null);
  if (!found) return out;
  // Read again before writing: another instance may have added names meanwhile.
  heldOf(host).map = null;
  const latest = { ...(await read(host, now)) };
  ask.forEach((name, i) => {
    const tag = found[i];
    // The map holds StashDB's ids only: an answer in another source's (`tpdb-`) counts as none.
    const id = tag?.id && sourceOfId(tag.id) === "stashdb" ? tag.id : null;
    latest[name] = id ?? [null, now];
    if (id) out.set(name, id);
  });
  const keys = Object.keys(latest);
  if (keys.length > MAX_NAMES) for (const k of keys.slice(0, keys.length - MAX_NAMES)) delete latest[k];
  heldOf(host).map = { at: now, ids: latest };
  try {
    await host.kv.put(TAG_IDS_KEY, JSON.stringify(latest));
  } catch (caught) {
    if (!isQuotaError(caught)) throw caught;
  }
  return out;
}

/** Scenes with their Tags' StashDB ids (a Tag's id is its name until one is known). */
export async function withTagIds<T extends { tags: { id: string; name: string }[] }>(host: Host, db: StashDB | null, scenes: T[], now = Date.now()): Promise<T[]> {
  const names = scenes.flatMap((s) => s.tags.map((t) => t.name));
  if (names.length === 0) return scenes;
  const ids = await tagIds(host, db, names, now).catch(() => new Map<string, string>());
  return scenes.map((s) => ({ ...s, tags: s.tags.map((t) => ({ ...t, id: ids.get(t.name) ?? t.id })) }));
}
