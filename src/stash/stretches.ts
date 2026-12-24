// The library, or the dates of it a list asks, cut at its places (`places.ts`) into stretches that
// hold every Scene of it once, and read a stretch at a time: what a random order is made of
// (`paging.ts`, "Random order").

import type { KindBrowseQuery, KindItemInput, KindPage } from "../host.ts";
import { readPlace, type Place } from "./places.ts";

/** Ether's order, newest first: dated after 1970, before it, then undated; then by id. */
const segment = (released: number) => (released > 0 ? 0 : released < 0 ? 1 : 2);
function reached(item: KindItemInput, place: Place): boolean {
  const at = item.released ?? 0;
  const by = segment(at) - segment(place.released) || place.released - at;
  return by !== 0 ? by > 0 : item.id > place.id;
}

/** The places among these dates, both ends included. */
export function placesWithin(places: string[], [lo, hi]: [number, number]): string[] {
  return places.filter((text) => {
    const { released } = readPlace(text);
    return released !== 0 && released >= lo && released <= hi;
  });
}

export interface Stretches {
  count: number;
  /** The Scenes of stretch `n`, those the list does not keep among them. */
  read: (n: number) => Promise<KindItemInput[]>;
}

export interface Cut {
  places: string[];
  /** Places to a stretch, and rows to a browse of one. */
  step: number;
  batch: number;
  /** The dates the places are of; absent, the whole library. */
  dates?: [number, number] | undefined;
  /** An Ether cursor just after a date and an id. */
  cursor: (released: number, id?: string) => string;
  browse: (q: KindBrowseQuery) => Promise<KindPage>;
}

export function stretchesOf({ places, step, batch, dates, cursor, browse }: Cut): Stretches {
  const count = Math.max(1, Math.ceil(places.length / step));
  /** Where stretch `n` starts: the first from the top, one past the last at the end. */
  const cut = (n: number): Place | null => (n > 0 && n < count ? readPlace(places[n * step]!) : null);
  // Stretches found to hold nothing the Viewer sees (a Rule can leave a few dates of a library, and
  // most stretches empty): not asked again.
  const empty: [number, number][] = [];

  const read = async (n: number): Promise<KindItemInput[]> => {
    if (empty.some(([from, to]) => n >= from && n < to)) return [];
    const start = cut(n);
    const end = cut(n + 1);
    const over = (item: KindItemInput) => (end ? reached(item, end) : dates !== undefined && (item.released ?? 0) < dates[0]);
    const out: KindItemInput[] = [];
    let from = start ? cursor(start.released, start.id) : dates ? cursor(dates[1]) : undefined;
    for (;;) {
      const got = await browse({ sort: "released:desc", limit: batch, ...(from ? { cursor: from } : {}), total: "none" });
      const stop = got.items.findIndex(over);
      out.push(...(stop < 0 ? got.items : got.items.slice(0, stop)));
      if (stop >= 0 || !got.nextCursor) {
        if (out.length === 0) empty.push([n, firstWith(got.items[0], n)]);
        return out;
      }
      from = got.nextCursor;
    }
  };

  /** The stretch that holds `item`, the first Scene after an empty stretch `n`; none: past the last. */
  const firstWith = (item: KindItemInput | undefined, n: number): number => {
    if (!item) return count;
    let lo = n + 1;
    let hi = count;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (reached(item, cut(mid)!)) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  return { count, read };
}
