// A search scrolled page by page shows each Scene once, and every Scene the search has.
//
// A page of a search fetches the source's next Scenes within its own request (`lookups/lookups.ts`).
// The source gives them in its order, not the app's sort, so some sort ahead of the pages shown
// already: counted from the top, page 2 would then repeat Scenes of page 1 and pass over the new
// ones (200 rows held 128 different Scenes, 2026-12-25).
//
// So each Viewer's search remembers which Scenes its pages showed. Once the list grew while it was
// scrolled, a later page is the first Scenes of the list, as sorted now, that no other page showed:
// a new Scene that sorts ahead opens the next page. **Page 1 begins again**, whole and in order.
//
// - **Until it grew** (the Scenes kept for the search are those of the page before, and nothing on
//   the page was shown already), a page is read as any other, so a search with nothing more to fetch
//   costs one small read and one write a page.
// - **A list of up to `WALK_FROM` Scenes** is read from its top. Ether's cost follows the Scenes that
//   match, not the rows asked (`paging.ts`), and a text search is read from its top anyway.
// - **A longer one** is walked, where the top costs every row on the way: it is read on from where
//   the last page ended, passing over what was shown. A new Scene that sorts ahead of that shows
//   when the search is opened again.
//
// Random order keeps its own (`paging.ts`), and a search no source is asked for needs none of this.

import type { Host } from "../host.ts";
import { fnvBucket } from "../local/store.ts";
import { sha256Hex } from "../playback/sha256.ts";
import { readJSON } from "../storage.ts";
import { viewerScope } from "./exact.ts";
import { MAX_PER_PAGE, WALK_FROM } from "./paging.ts";
import type { FoundScenes } from "./scene-finder.ts";
import type { FindFilter } from "./scenes.ts";

export const SCROLL_PREFIX = "stash/scroll/";
/** Searches one of the 16 keys holds, the longest unused dropped. */
const SEARCHES_A_KEY = 4;
const KEPT_MS = 24 * 3600_000;
/** The most reads of the list one page takes. */
const MOST_READS = 4;

/** A Viewer's search as scrolled so far. */
interface Scroll {
  used: number;
  /** The Scenes each page showed (`short`). */
  pages: Record<string, string[]>;
  /** The Scenes kept for the search as the last page was answered (`FoundScenesAsked.kept`), and the list's count then. */
  kept?: number;
  count: number;
  /** The list grew since page 1. */
  grew?: true;
  /** A list longer than `WALK_FROM`: the page of it the last answer ended in. */
  at?: number;
}
type Bucket = Record<string, Scroll>;

/** An id's last 12 characters: the random end of a UUID, which tells a search's Scenes apart in a third of the room. */
const short = (id: string) => id.slice(-12);

const bucketOf = (key: string) => `${SCROLL_PREFIX}${fnvBucket(key)[0]}`;
const readBucket = async (host: Host, key: string): Promise<Bucket> => (await readJSON<Bucket>(host.kv, bucketOf(key), (v) => typeof v === "object" && !Array.isArray(v)).catch(() => null)) ?? {};

/**
 * The page of a search a Viewer asked for, read with `find`. `kept`: the Scenes kept for the search
 * so far; undefined when no source is asked for it.
 */
export async function scrolledPage(host: Host, filter: FindFilter, criteria: Record<string, unknown>, kept: number | undefined, find: (filter: FindFilter) => Promise<FoundScenes>): Promise<FoundScenes> {
  const page = Math.max(1, filter.page ?? 1);
  const perPage = filter.per_page ?? 25;
  if (kept === undefined || perPage < 1 || perPage > MAX_PER_PAGE || filter.sort?.startsWith("random")) return find(filter);
  const { page: _page, ...list } = filter;
  const key = sha256Hex(JSON.stringify([viewerScope(host), list, criteria])).slice(0, 32);
  const now = Date.now();
  const bucket = await readBucket(host, key);
  const held = page > 1 ? bucket[key] : undefined;
  const scroll: Scroll = held && now - held.used < KEPT_MS ? held : { used: now, pages: {}, kept, count: 0 };
  if (scroll.kept !== kept) scroll.grew = true;

  const others = new Set(Object.entries(scroll.pages).flatMap(([p, ids]) => (Number(p) === page ? [] : ids)));
  let found = scroll.grew ? null : await find(filter);
  if (!found || found.items.some((i) => others.has(short(i.id)))) {
    scroll.grew = true;
    found = await unshown(scroll, others, page, perPage, (p, size) => find({ ...filter, page: p, per_page: size }));
  }

  scroll.pages[page] = found.items.map((i) => short(i.id));
  scroll.kept = kept;
  scroll.count = found.count;
  scroll.used = now;
  try {
    const rest = Object.entries(bucket)
      .filter(([k, s]) => k !== key && now - s.used < KEPT_MS)
      .sort(([, a], [, b]) => b.used - a.used)
      .slice(0, SEARCHES_A_KEY - 1);
    await host.kv.put(bucketOf(key), JSON.stringify(Object.fromEntries([...rest, [key, scroll]])));
  } catch {
    // Storage full or busy: the next page may repeat a Scene of this one.
  }
  return found;
}

/** The page's Scenes from the list as it is now, less those the other pages showed. */
async function unshown(scroll: Scroll, others: Set<string>, page: number, perPage: number, read: (page: number, size: number) => Promise<FoundScenes>): Promise<FoundScenes> {
  const fromTop = scroll.count <= WALK_FROM;
  // Pages before this one that are not remembered are passed over as many Scenes.
  const before = Object.entries(scroll.pages).reduce((sum, [p, ids]) => sum + (Number(p) < page ? ids.length : 0), 0);
  const skip = fromTop ? Math.max(0, (page - 1) * perPage - before) : 0;
  const size = fromTop ? Math.min(MAX_PER_PAGE, skip + perPage + others.size) : perPage;
  let at = fromTop ? 1 : Math.max(page, scroll.at ?? page);
  const items: FoundScenes["items"] = [];
  for (let reads = 1; ; reads++, at++) {
    const got = await read(at, size);
    items.push(...got.items.filter((i) => !others.has(short(i.id))));
    if (items.length >= skip + perPage || got.items.length < size || reads >= MOST_READS) {
      if (!fromTop) scroll.at = at;
      return { ...got, items: items.slice(skip, skip + perPage) };
    }
  }
}
