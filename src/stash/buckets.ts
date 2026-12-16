// A sorted list read in buckets: for a sort Ether has no column or field sort for, the list is a
// run of queries, one per value in order (`age-sort.ts`), newest first within each. A bucket's
// exact count is asked only to skip past it, and is remembered while the library is unchanged
// (`exactCount`).

import type { KindBrowseQuery } from "../host.ts";

type Page = { count: number; items: { id: string }[] };

/**
 * One page across the buckets in order. `count` is a bucket's exact count (null when Ether
 * fails), `window` the items of a bucket from an offset. A bucket is counted only to skip past
 * it: the first page counts none.
 */
export async function bucketPage<T extends Page>(
  buckets: KindBrowseQuery[],
  page: number,
  limit: number,
  count: (q: KindBrowseQuery) => Promise<number | null>,
  window: (q: KindBrowseQuery, offset: number, need: number) => Promise<T>,
): Promise<T["items"]> {
  let skip = (Math.max(1, page) - 1) * limit;
  const items: T["items"] = [];
  for (const bucket of buckets) {
    if (items.length >= limit) break;
    if (skip > 0) {
      const n = await count(bucket);
      if (n === null) throw new Error("Ether could not count one part of the sorted list");
      if (n <= skip) {
        skip -= n;
        continue;
      }
    }
    const got = await window(bucket, skip, limit - items.length);
    items.push(...got.items);
    skip = 0;
  }
  return items.slice(0, limit);
}
