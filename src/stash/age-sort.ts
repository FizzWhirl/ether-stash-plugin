// Stash's `performer_age` Scene sort (2026-11-27). Stash orders by the youngest featured
// Performer's age at the Scene's date when ascending, and by the oldest when descending, Scenes
// with no known age last either way (`pkg/sqlite/scene.go`, "performer_age").
//
// **One Featured gender** (ether#948, Ether v0.3.28): the Featured Performers are that gender's,
// so its `youngest<Gender>` and `oldest<Gender>` fields (item shape 12) are theirs, and the sort
// is one browse by Ether's field sort, `field:youngestMale:asc` or `field:oldestMale:desc`, the
// Scenes with no known age of that gender last either way (`browse_field_sort.go`, 9e06f652a), as
// the count sorts are (`count-sort.ts`). Every page is a seek in the field's index.
//
// **Two or more Featured genders**: no field holds the youngest across them (one would be a new
// field and a rewrite), so the list is read in buckets of the `ages` field, one whole year each:
// youngest first, a bucket is the Scenes with that age and none younger (oldest first: none
// older), newest first within it; then the Scenes with no known age (every age left out, `EVERY_AGE`, and the
// tally's wrong-date ages above `MAX_AGE`, which have buckets of their own). The buckets
// are paged by `bucketPage` (`buckets.ts`), each counted to skip past it, so a deep page costs more.
// Which path is decided by the number of Featured genders, never by which.
//
// A list that asks an age of the Performers' numbers is not sorted so, but newest first
// (`finishPlan` in `scenes.ts`): buckets there would be `facets` beside exclusions, each counted,
// and a field sort beside exclusions is untimed on live until the install (`count-sort.ts`).

import type { KindBrowseQuery } from "../host.ts";
import { AGE_FIELDS, EVERY_AGE } from "../catalogue/item.ts";
import { fieldSortName } from "./field-sort.ts";

export type AgeOrder = "youngest" | "oldest";

/** Every age a Scene may carry, when the counts do not say which are present. */
export const ALL_AGES: string[] = Array.from({ length: 100 }, (_, i) => String(i));

/** The age order of a Stash sort, or null for any other sort. */
export function ageOrderOf(sort: string | null | undefined, direction: string | null | undefined): AgeOrder | null {
  if (sort !== "performer_age") return null;
  return direction === "ASC" ? "youngest" : "oldest";
}

/** Ether's field sort for an age order when the Featured Performers are one gender, else null. */
export function ageFieldSortOf(order: AgeOrder, featured: string[]): string | null {
  const fields = featured.length === 1 ? AGE_FIELDS[featured[0]!] : undefined;
  if (!fields) return null;
  return order === "youngest" ? fieldSortName({ key: fields.youngest, desc: false }) : fieldSortName({ key: fields.oldest, desc: true });
}

/**
 * The buckets of a query in age order: one per age (numbers, as stored: "5", "18", "60"), then
 * the Scenes with no known age. Each keeps the query's own criteria.
 */
export function ageBuckets(query: KindBrowseQuery, ages: string[], order: AgeOrder): KindBrowseQuery[] {
  const sorted = [...new Set(ages)].filter((a) => /^\d+$/.test(a)).sort((a, b) => (order === "youngest" ? Number(a) - Number(b) : Number(b) - Number(a)));
  const own = query.excludeFacets?.ages ?? [];
  const buckets: KindBrowseQuery[] = sorted.map((age, i) => ({
    ...query,
    anyGroups: { ...query.anyGroups, ages: [...(query.anyGroups?.ages ?? []), [age]] },
    excludeFacets: { ...query.excludeFacets, ages: [...new Set([...own, ...sorted.slice(0, i)])] },
  }));
  // Every age, and those the tally holds past `MAX_AGE` (a wrong date): listed in their own bucket.
  buckets.push({ ...query, excludeFacets: { ...query.excludeFacets, ages: [...new Set([...own, ...EVERY_AGE, ...sorted])] } });
  return buckets;
}
