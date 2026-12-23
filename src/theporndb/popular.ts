// The Performers with most Scenes in a Catalogue of ThePornDB alone, for StashFlow's Performers
// screen (`stash/theporndb-directory.ts`): ThePornDB has no order by popularity and gives no
// number of Scenes, so the order is the Catalogue's own. They are counted with the held Scenes
// (`catalogue-counts.ts`), from what each item holds: a Performer's id and name, and the picture of
// those the Performers screens list (`featured`), so a list of them asks ThePornDB nothing.
//
// The `MOST_POPULAR` with most Scenes are kept. A count over several runs carries as many on, so
// one whose Scenes come late in a very large Catalogue can be a few short.

import { THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import type { StashHints } from "../catalogue/item.ts";
import type { Host, KindItemInput } from "../host.ts";
import { readJSON } from "../storage.ts";

export const POPULAR_KEY = "theporndb/popular";
export const POPULAR_NEXT_KEY = "theporndb/popular-next";
export const MOST_POPULAR = 600;

export interface PopularPerformer {
  id: string;
  name: string;
  /** Their Scenes in the Catalogue. */
  scenes: number;
  picture?: string;
}

const read = async (host: Host, key: string): Promise<PopularPerformer[]> => (await readJSON<PopularPerformer[]>(host.kv, key, Array.isArray).catch(() => null)) ?? [];

/** The Catalogue's Performers with most Scenes, most first, as last counted. */
export const popularPerformers = (host: Host): Promise<PopularPerformer[]> => read(host, POPULAR_KEY);

const mostFirst = (all: Iterable<PopularPerformer>) =>
  [...all].sort((a, b) => b.scenes - a.scenes || a.name.localeCompare(b.name, "en") || (a.id < b.id ? -1 : 1)).slice(0, MOST_POPULAR);

/** A count of the Performers, going on from the last run's when `goingOn`. */
export async function popularCount(host: Host, goingOn: boolean): Promise<{ add(items: KindItemInput[]): void; keep(finished: boolean): Promise<void> }> {
  const byId = new Map((goingOn ? await read(host, POPULAR_NEXT_KEY) : []).map((p) => [p.id, p]));
  return {
    add(items) {
      for (const item of items) {
        const performers = (item.hints as { stash?: StashHints } | undefined)?.stash?.performers ?? [];
        const listed = new Map(((item.fields?.featured ?? []) as { name: string; thumb?: string }[]).map((p) => [p.name, p]));
        for (const { id, name } of performers) {
          const shown = listed.get(name.trim());
          if (!shown || !id.startsWith(THEPORNDB_PREFIX)) continue;
          const known = byId.get(id) ?? { id, name: shown.name, scenes: 0 };
          known.scenes++;
          if (!known.picture && shown.thumb) known.picture = shown.thumb;
          byId.set(id, known);
        }
      }
    },
    async keep(finished) {
      await host.kv.put(finished ? POPULAR_KEY : POPULAR_NEXT_KEY, JSON.stringify(mostFirst(byId.values())));
      if (finished) await host.kv.delete(POPULAR_NEXT_KEY);
    },
  };
}
