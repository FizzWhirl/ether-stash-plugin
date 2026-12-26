// What to import as a query of the Scene index: the Scenes `keepScene` (`catalogue/filters.ts`)
// keeps, asked of the rows, so that changing the setting shows in lists at once. The Scope's dates
// are no part of it: the index holds every date.

import type { CatalogueFilters } from "../catalogue/filters.ts";
import { GENDERS } from "../catalogue/item.ts";
import type { KindBrowseQuery } from "../host.ts";
import { writeRange } from "../stash/number-range.ts";
import { ALL_AGE_FIELDS, BORN_AFTER } from "./row.ts";

/** A gender as the `genders` field spells it. */
const spelled = (genders: string[]) => genders.map((g) => GENDERS[g] ?? g);

export function whatToImport(f: CatalogueFilters): KindBrowseQuery {
  const query: KindBrowseQuery = {};
  const without: Record<string, string[]> = {};
  if (f.keep.length > 0 || f.drop.length > 0) {
    // With any rule about genders, a Scene with none known is left out: nothing shows that it fits.
    query.empty = { genders: false };
    if (f.keep.length > 0) query.facets = { genders: spelled(f.keep) };
    if (f.drop.length > 0) without.genders = spelled(f.drop);
  }
  if (f.noTags?.length) without.tags = f.noTags;
  if (f.noStudios?.length) Object.assign(without, { studio: f.noStudios, network: f.noStudios });
  if (f.minMinutes) without.duration = [writeRange(-Infinity, f.minMinutes * 60 - 1)];
  // Ages are judged of the Required genders, or of every Performer when none is.
  const judged = f.keep.length > 0 ? f.keep : Object.keys(ALL_AGE_FIELDS);
  for (const { youngest, oldest } of judged.flatMap((g) => ALL_AGE_FIELDS[g] ?? [])) {
    if (f.minAge) without[youngest] = [writeRange(-Infinity, f.minAge - 1)];
    if (f.maxAge) without[oldest] = [writeRange(f.maxAge + 1, Infinity)];
  }
  if (f.minAge) without[BORN_AFTER] = judged;
  if (Object.keys(without).length > 0) query.excludeFacets = without;
  return query;
}
