// StashDB's key removed from an install that had both keys (final review, 2026-12-19). The
// Catalogue still holds StashDB's Scenes, but nothing can ask StashDB which of ThePornDB's Scenes
// it holds (`gap-fill.ts`), so a walk, the feed or the window of new releases would bring each
// Scene StashDB holds a second time. Until the key is back:
//
// - **ThePornDB keeps nothing new but what Viewers look up** (`on-demand.ts`): the walks
//   (`history.ts`), the window of new releases (`widening.ts`), the feed's look-ups on ThePornDB
//   (`playback/feed.ts`) and the sync's reads of wanted
//   histories (`sync.ts`) wait. The sync still keeps the held ThePornDB Scenes current.
// - **What a Viewer looks up** is kept only when its Studio was found, while the key was there, to
//   be one StashDB does not hold (`mayBeStashDbs`: a remembered pairing with no StashDB Studio,
//   `studio-pairs.ts`); a Scene of a Studio paired with StashDB's, or never asked about, is not
//   kept. Checking each against the StashDB Scenes in the Catalogue (the same Studio, day and a
//   Performer) would need Ether's browse, which Ether answers only inside a Viewer's request, never
//   in Background work, where the asks are fetched; so the Studio's pairing stands in for it.
// - **The Owner is told** in Needs attention (`status/attention.ts`): `KEY_REMOVED_TEXT`.
// - **Local files** a pHash finds on ThePornDB follow the same rule (`local/fingerprint.ts`).
// - **When it is back** the Merge task runs again (`KEY_GONE_KEY`), for what was kept meanwhile.

import { sourceOfId } from "../catalogue/scene-id.ts";
import { catalogueHoldsStashDbScenes } from "../catalogue/state-key.ts";
import type { Host } from "../host.ts";
import type { StashScene } from "../stashdb/client.ts";
import { readApiKey } from "../stashdb/key.ts";
import { rememberedStashDbStudios } from "./studio-pairs.ts";

/** What the Owner reads while it lasts. */
export const KEY_REMOVED_TEXT = "StashDB's key was removed: ThePornDB adds only what Viewers look up until it is back";

/**
 * Set while StashDB's key was seen removed (`stashDbKeyRemoved`), so the Merge task runs again
 * once it is back (`merge.ts`), however briefly it was away: what ThePornDB kept meanwhile is
 * looked for on StashDB.
 */
export const KEY_GONE_KEY = "theporndb/merge/key-gone";

/** Whether StashDB's key was removed while the Catalogue holds StashDB's Scenes; noted, when it is (`KEY_GONE_KEY`). Throws when either cannot be read. */
export async function stashDbKeyRemoved(host: Host): Promise<boolean> {
  if (await readApiKey(host)) return false;
  if (!(await catalogueHoldsStashDbScenes(host.kv))) return false;
  if ((await Promise.resolve(host.kv.get(KEY_GONE_KEY)).catch(() => "1")) === null) await Promise.resolve(host.kv.put(KEY_GONE_KEY, "1")).catch(() => undefined);
  return true;
}

/**
 * The ids of these ThePornDB Scenes StashDB may hold: each but those of a Studio remembered as
 * one StashDB does not hold (paired with no StashDB Studio, nor with one of its name at another
 * address: nothing can ask StashDB for the title now). One storage read a Studio.
 */
export async function mayBeStashDbs(host: Host, scenes: StashScene[]): Promise<Set<string>> {
  const out = new Set<string>();
  const unheld = new Map<string, boolean>();
  for (const s of scenes) {
    const studio = s.studio?.id;
    if (!studio || sourceOfId(studio) !== "theporndb") {
      out.add(s.id);
      continue;
    }
    if (!unheld.has(studio)) unheld.set(studio, (await rememberedStashDbStudios(host, studio).catch(() => null))?.length === 0);
    if (!unheld.get(studio)) out.add(s.id);
  }
  return out;
}
