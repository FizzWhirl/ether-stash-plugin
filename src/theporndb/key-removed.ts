// StashDB's key removed from an install that had both keys (final review, 2026-12-19). The
// Catalogue still holds StashDB's Scenes, but nothing can ask StashDB which of ThePornDB's Scenes
// it holds (`gap-fill.ts`), so a walk, the feed or the window of new releases would bring each
// Scene StashDB holds a second time. Until the key is back:
//
// - **ThePornDB keeps nothing new but what Viewers look up** (`on-demand.ts`): the walks
//   (`history.ts`), the window of new releases (`widening.ts`), the feed's look-ups on ThePornDB
//   (`playback/feed.ts`), automatic Studios (`automatic.ts`) and the sync's reads of wanted
//   histories (`sync.ts`) wait. The sync still keeps the held ThePornDB Scenes current.
// - **What a Viewer looks up** is checked against the StashDB Scenes already in the Catalogue
//   (`heldByStashDbItems`): the Studio by its remembered pairing (`studio-pairs.ts`), the same
//   release day, a Performer in common. One Ether browse a Studio and day, of the shape StashFlow's
//   own Studio and date filters send. A Scene one fits is dropped; one whose Studio was never
//   paired is kept.
// - **The Owner is told** in Needs attention (`status/attention.ts`): `KEY_REMOVED_TEXT`.

import { KIND } from "../catalogue/kind.ts";
import { sourceOfId } from "../catalogue/scene-id.ts";
import { catalogueHoldsStashDbScenes } from "../catalogue/state-key.ts";
import type { Host } from "../host.ts";
import { plain } from "../matching/fold-name.ts";
import { dateRanges, type DateCriterion } from "../stash/criteria.ts";
import type { StashScene } from "../stashdb/client.ts";
import { readApiKey } from "../stashdb/key.ts";
import { rememberedStashDbStudios } from "./studio-pairs.ts";

/** What the Owner reads while it lasts. */
export const KEY_REMOVED_TEXT = "StashDB's key was removed: ThePornDB adds only what Viewers look up until it is back";

/** Scenes a browse reads for one Studio and day, at most. */
const SAME_DAY = 50;

/** Whether StashDB's key was removed while the Catalogue holds StashDB's Scenes. */
export async function stashDbKeyRemoved(host: Host): Promise<boolean> {
  if (await readApiKey(host)) return false;
  return catalogueHoldsStashDbScenes(host.kv).catch(() => false);
}

/** A Scene's Performers by every name they go by in it, plain (`fold-name.ts`). */
const namesIn = (s: StashScene) => new Set(s.performers.flatMap(({ as, performer }) => [performer.name, ...(performer.aliases ?? []), ...(as ? [as] : [])]).map(plain).filter((n) => n !== ""));

/**
 * The ids of these ThePornDB Scenes a StashDB Scene already in the Catalogue fits: of a StashDB
 * Studio the ThePornDB Studio was paired with, released the same day, with a Performer in common.
 */
export async function heldByStashDbItems(host: Host, scenes: StashScene[]): Promise<Set<string>> {
  const out = new Set<string>();
  const browse = host.kinds?.browse;
  if (!browse) return out;
  const asked = new Map<string, Set<string>[]>();
  for (const s of scenes) {
    if (!s.studio || !s.release_date || sourceOfId(s.studio.id) !== "theporndb") continue;
    const paired = await rememberedStashDbStudios(host, s.studio.id);
    if (!paired || paired.names.length === 0) continue;
    const key = `${paired.names.join("\u0000")}\u0001${s.release_date}`;
    if (!asked.has(key)) {
      const page = await browse.call(host.kinds, KIND, { facets: { studio: paired.names, released: dateRanges({ value: s.release_date, modifier: "EQUALS" } as DateCriterion, "date") }, limit: SAME_DAY, total: "none" });
      const theirs = page.items.filter((i) => sourceOfId(i.id) === "stashdb" && paired.ids.includes(String((i.hints as { stash?: { studio?: { id?: string } } } | undefined)?.stash?.studio?.id ?? "")));
      asked.set(
        key,
        theirs.map((i) => {
          const hints = i.hints as { performerNames?: string[] } | undefined;
          const people = (i.fields?.performers as { name?: string }[] | undefined) ?? [];
          return new Set([...(hints?.performerNames ?? []), ...people.map((p) => p.name ?? "")].map(plain).filter((n) => n !== ""));
        }),
      );
    }
    const ours = namesIn(s);
    if (asked.get(key)!.some((theirs) => [...ours].some((n) => theirs.has(n)))) out.add(s.id);
  }
  return out;
}
