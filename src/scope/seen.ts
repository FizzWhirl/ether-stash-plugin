// Lookup records (spec docs/stashdb-scopes/spec.md, "Touched, opened and looked up"): each Scene's
// last day looked up (kept by a lookup, `theporndb/on-demand.ts` `keepFetched`, `stashdb/lookups.ts`
// `keepLookedUp`), opened
// (FindScene, its stream or screenshot route, `stash/graphql.ts`, `stash/routes.ts`), or found by
// StashDB's daily trending fetch (`catalogue/trending.ts`). Not Touched:
// a record only restarts the Rolling window, which the removal task reads.
//
// **Where:** `scope/seen/<2 hex>`, 256 keys by the Scene id's first two hex digits (a ThePornDB
// Scene's by its UUID's, not the `d` of `tpdb-`), so the removal task's walk by id reads each key
// about twice a pass (StashDB's bare ids, then `tpdb-`). Each key is `{id: day}`, the day a UTC day
// number. A Local Scene is never removed, so it has none; nor has a StashDB Scene while StashDB's
// Scope is the whole (`catalogue/scope.ts`). A ThePornDB Scene always may: ThePornDB is never whole.
//
// **Cost:** a Scene already noted today is read and not written again, so a Viewer's many Range
// requests of one stream or a list's screenshots write a key once a day at most. A key holds at most
// `SEEN_A_KEY` Scenes (~50 bytes each); a full one drops its oldest record first (a Touched Scene
// needs none, and an untouched one so old is past most Rolling windows).

import type { Host } from "../host.ts";
import { sourceOfId, THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import { scopeIn } from "../catalogue/scope.ts";
import { readJSON } from "../storage.ts";

const DAY_MS = 86_400_000;
/** Records one key holds at most. */
export const SEEN_A_KEY = 1_000;

/** The UTC day number of a time. */
export const dayOf = (ms: number): number => Math.floor(ms / DAY_MS);

/** A Scene id's hex digits, a ThePornDB Scene's UUID's: what its keys are bucketed by. */
export function hexOf(id: string): string {
  return id.toLowerCase().replace(THEPORNDB_PREFIX, "").replace(/[^0-9a-f]/g, "");
}

const seenKey = (id: string) => `scope/seen/${hexOf(id).slice(0, 2).padEnd(2, "0")}`;

type Seen = Record<string, number>;

/** Whether StashDB's Scope is the whole of StashDB, whose Scenes are never removed; unread settings count as not. */
async function stashDbWhole(host: Pick<Host, "settings">): Promise<boolean> {
  try {
    return scopeIn(((await host.settings?.get()) ?? {}) as Record<string, unknown>)?.kind === "whole";
  } catch {
    return false;
  }
}

/** Notes these Scenes looked up or opened on the day of `now`. A storage failure is skipped: a record is a hint, never a Viewer's answer. */
export async function noteLookedUp(host: Pick<Host, "kv" | "settings">, ids: string[], now = Date.now()): Promise<void> {
  const day = dayOf(now);
  const byKey = new Map<string, string[]>();
  const stashDbToo = ids.some((id) => sourceOfId(id) === "stashdb") && !(await stashDbWhole(host));
  for (const id of ids) if (sourceOfId(id) === "theporndb" || (stashDbToo && sourceOfId(id) === "stashdb")) byKey.set(seenKey(id), [...(byKey.get(seenKey(id)) ?? []), id]);
  for (const [key, group] of byKey) {
    try {
      const seen = (await readJSON<Seen>(host.kv, key, (v) => typeof v === "object" && !Array.isArray(v))) ?? {};
      if (group.every((id) => seen[id] === day)) continue;
      for (const id of group) seen[id] = day;
      const kept = Object.entries(seen).sort((a, b) => b[1] - a[1]).slice(0, SEEN_A_KEY);
      await host.kv.put(key, JSON.stringify(Object.fromEntries(kept)));
    } catch {
      // Storage full or failing: the Scene keeps its older record, or none. Never room made for it
      // at the Releases' cost (`putMakingRoom`).
    }
  }
}

/** The day this Scene was last looked up or opened, or null. */
export async function lookedUpOn(host: Pick<Host, "kv">, id: string): Promise<number | null> {
  const seen = await readJSON<Seen>(host.kv, seenKey(id), (v) => typeof v === "object" && !Array.isArray(v));
  return seen?.[id] ?? null;
}

/**
 * Each Scene's last day looked up or opened, or null, each key read once however many Scenes share
 * it: the removal task asks it for a page of 1,000. A key that cannot be read throws, so nothing is
 * removed for want of its records.
 */
export function lookupRecords(kv: Pick<Host["kv"], "get">): (id: string) => Promise<number | null> {
  const keys = new Map<string, Promise<Seen>>();
  const read = async (key: string): Promise<Seen> => {
    const raw = await kv.get(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Seen) : {};
  };
  return async (id) => {
    const key = seenKey(id);
    if (!keys.has(key)) keys.set(key, read(key));
    const day = (await keys.get(key)!)[id];
    return typeof day === "number" ? day : null;
  };
}
