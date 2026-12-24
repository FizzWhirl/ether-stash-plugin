// Places in the library's date order from which a random order (`paging.ts`, "Random order") reads:
// Scenes taken by their ids at one rate whatever their date, so where the Catalogue is bunched the
// places are too. Any set of places cuts the list into stretches that hold every Scene once, one
// added or removed since included; more places only make the stretches shorter.
//
// Kept with the Scene counts (`counts.ts`), as text that sorts in Ether's own order, newest first:
// after 1970, before it, then the undated (`release_browse.go`, v0.4.2-beta.10), each date by ref.

import type { KindItemInput } from "../host.ts";
import { fnv1a } from "../local/store.ts";

/** At most this many places: about 0.9 MB in KV. Every Scene of a smaller library is one; of 500,000 Scenes, one in 16. */
export const PLACES_MOST = 32_768;

const DAY = 86_400;
const DAYS = 99_999;
/** As much of an id as tells Scenes of one day apart, "tpdb-" before a ThePornDB one included. */
const ID_CHARS = 18;

/** Where a stretch starts: after this date and id in the list. */
export interface Place {
  released: number;
  id: string;
}

/** Places as stored: every Scene seen whose `rank` is below `below`. */
export interface Places {
  below: number;
  at: string[];
}

export const noPlaces = (): Places => ({ below: 1, at: [] });

function written(item: KindItemInput): string {
  const day = Math.floor((item.released ?? 0) / DAY);
  const segment = day > 0 ? `0${String(DAYS - day).padStart(5, "0")}` : day < 0 ? `1${String(-day).padStart(6, "0")}` : "2";
  return `${segment}:${item.id.slice(0, ID_CHARS)}`;
}

export function readPlace(text: string): Place {
  const colon = text.indexOf(":");
  const day = Number(text.slice(1, colon));
  return { released: text[0] === "0" ? (DAYS - day) * DAY : text[0] === "1" ? -day * DAY : 0, id: text.slice(colon + 1) };
}

/** A place's share of the way from 0 to 1, by its id alone: ids made in order are spread evenly (murmur3's finalizer). */
function rank(text: string): number {
  let h = fnv1a(text.slice(text.indexOf(":") + 1));
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

/** Adds places to others: every one below the lower of their two rates, halved until they fit. */
export function addPlaces(into: Places, more: Places): Places {
  let below = Math.min(into.below, more.below);
  const under = (p: Places) => (p.below === below ? p.at : p.at.filter((t) => rank(t) < below));
  let at = [...new Set([...under(into), ...under(more)])];
  while (at.length > PLACES_MOST) {
    below /= 2;
    at = at.filter((t) => rank(t) < below);
  }
  return { below, at: at.sort() };
}

export const placesOf = (items: KindItemInput[]): Places => ({ below: 1, at: items.map(written) });
