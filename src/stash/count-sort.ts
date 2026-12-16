// Stash's `performer_count` and `tag_count` Scene sorts, most first and fewest first. The counts
// are indexed fields (`performerCount`, `tagCount`, item shape 11) that the Scene kind declares as
// field sorts (`browse.sorts`, ether#948, Ether v0.3.28), so the list is one browse sorted by the
// field: `field:tagCount:desc` or `:asc`. Ether reads it from the field's index, keyset paged
// (`pluginitems/browse_field_sort.go`, 9e06f652a): equal counts by item ref, a stored 0 sorted as
// 0 (a Scene with no Tags), the items with no count (a Local Scene) last either way.
//
// **Not beside an age asked of the Performers' numbers** (`finishPlan` in `scenes.ts`): such a list
// stays newest first. A browse beside an age's exclusions took 17 s to over 30 s on live when read
// in buckets (2026-11-30, `age-query.ts`), and a field sort beside exclusions is untimed on live:
// it can be timed only once the sorts are installed (`docs/ether-0328/spec.md`, "Count sorts").

import { fieldSortName } from "./field-sort.ts";

const FIELDS: Record<string, string> = { performer_count: "performerCount", tag_count: "tagCount" };

/** Ether's field sort for a Stash count sort (`field:tagCount:desc`), or null for any other sort. */
export function countSortOf(sort: string | null | undefined, direction: string | null | undefined): string | null {
  const field = FIELDS[sort ?? ""];
  return field ? fieldSortName({ key: field, desc: direction !== "ASC" }) : null;
}
