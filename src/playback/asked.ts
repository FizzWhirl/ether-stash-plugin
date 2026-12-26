// The background Release search for a Scene with a Local file (local library ticket 11, grilling
// decision 12): the Local file plays at once, so a Play never prepares Releases, yet a Viewer who
// opens or plays such a Scene may want another version. The adapter cannot start a job, so it
// leaves the Scene here and the prewarm job (`prewarm.ts`) searches for it first at its next tick,
// outside the day's limit and past the skip that keeps Local-file Scenes out of the ahead-of-time
// search.
//
// **One key per Scene** (`prewarm/asked/<scene id>`, the item as Ether holds it): written by any
// adapter call on any instance, deleted by the prewarm job when it takes the Scene, so no two
// writers share a key. A Scene already searched (it has a Release that starts at once, or was
// searched within the hour a Play would also wait) is not asked again.

import type { Host, KindItemInput } from "../host.ts";
import { isStashDbId } from "../catalogue/scene-id.ts";
import { LocalFileStore } from "../local/store.ts";
import { NOTHING_FOUND_TTL_MS } from "./resolve.ts";
import { readPrewarmState } from "./prewarm-queue.ts";
import { startsAtOnce } from "./readiness.ts";
import { ReleaseStore } from "./store.ts";

export const ASKED_PREFIX = "prewarm/asked/";

/** A Scene a Viewer opened or played: its item, and when (ms). */
export interface AskedScene {
  askedAt: number;
  item: KindItemInput;
}

/**
 * Leave a StashDB Scene with a Local file for the background Release search. Answers whether it
 * was left. Never throws: the search is extra, and the Local file plays regardless.
 */
export async function askForReleases(host: Host, item: KindItemInput, now = Date.now()): Promise<boolean> {
  try {
    if (!(await wouldAsk(host, item.id, now))) return false;
    await host.kv.put(ASKED_PREFIX + item.id, JSON.stringify({ askedAt: now, item } satisfies AskedScene));
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether `askForReleases` would leave the Scene: a StashDB Scene with a Local file, not waiting
 * already, and not searched (a Release that starts at once stored, or a search within the hour). A few small reads,
 * so a caller holding only the id can check before it looks the Scene up.
 */
export async function wouldAsk(host: Host, id: string, now = Date.now()): Promise<boolean> {
  try {
    // A Local Scene has no StashDB record to search by.
    if (!isStashDbId(id)) return false;
    if ((await new LocalFileStore(host.kv).forScene(id)).length === 0) return false;
    if ((await host.kv.get(ASKED_PREFIX + id)) !== null) return false;
    const nothingAt = (await readPrewarmState(host.kv)).askedNothing?.[id];
    if (nothingAt !== undefined && now - nothingAt < NOTHING_FOUND_TTL_MS) return false;
    const record = await new ReleaseStore(host).get(id);
    // Searched: a Release that starts at once (play-tiers decision 27), or a search within the hour
    // (`searchedAt`: the feed's stamp is no search, decision 29).
    return !(record && (record.releases.some(startsAtOnce) || (record.searchedAt !== undefined && now - record.searchedAt < NOTHING_FOUND_TTL_MS)));
  } catch {
    return false;
  }
}

/** The Scenes waiting for the background search, oldest first. */
export async function askedScenes(host: Host): Promise<AskedScene[]> {
  const out: AskedScene[] = [];
  let keys: string[];
  try {
    keys = await host.kv.list(ASKED_PREFIX);
  } catch {
    return [];
  }
  for (const key of keys) {
    try {
      const raw = await host.kv.get(key);
      const asked = raw ? (JSON.parse(raw) as AskedScene | null) : null;
      if (asked && asked.item?.id === key.slice(ASKED_PREFIX.length)) out.push(asked);
      else await host.kv.delete(key);
    } catch {
      // Unreadable: left for the next call.
    }
  }
  return out.sort((a, b) => a.askedAt - b.askedAt);
}
