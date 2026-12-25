// A search over a list too long to read from its top (`stash/scroll.ts`), scrolled while Scenes are
// kept ahead of what was shown. The short lists are in `lookups.test.ts`, through StashFlow's requests.

import assert from "node:assert/strict";
import { it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { WALK_FROM } from "../src/stash/paging.ts";
import { scrolledPage } from "../src/stash/scroll.ts";
import type { FoundScenes } from "../src/stash/scene-finder.ts";

const PER = 40;
const idOf = (n: number) => `5b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`;

it("reads a long list on from the last page's end, each Scene once, with a page or two of it read a page", async () => {
  const h = new MemoryHost();
  let list = Array.from({ length: WALK_FROM + 5_000 }, (_, i) => idOf(i));
  let kept = 0;
  const read: number[] = [];
  const find = async (f: { page?: number | null; per_page?: number | null }): Promise<FoundScenes> => {
    read.push(f.per_page!);
    const from = (f.page! - 1) * f.per_page!;
    return { count: list.length, items: list.slice(from, from + f.per_page!).map((id) => ({ id, title: id })) as FoundScenes["items"], answeredBy: "read" };
  };
  const shown: string[] = [];
  for (let page = 1; page <= 20; page++) {
    const { items } = await scrolledPage(h, { q: "words", sort: "date", page, per_page: PER }, {}, kept, find);
    assert.equal(items.length, PER, `page ${page} is full: the app takes a short one as the last`);
    shown.push(...items.map((i) => i.id));
    // The next page's request keeps 25 newer Scenes first.
    list = [...Array.from({ length: 25 }, (_, i) => idOf(1_000_000 + page * 100 + i)), ...list];
    kept += 25;
  }
  assert.equal(new Set(shown).size, shown.length, "none twice");
  assert.deepEqual(shown, Array.from({ length: 20 * PER }, (_, i) => idOf(i)), "on in the list's order, none passed over");
  assert.ok(read.every((size) => size === PER) && read.length <= 20 * 3, `never the whole list from its top (${read.length} reads)`);
});

it("leaves a list no source is asked for as it is: nothing remembered", async () => {
  const h = new MemoryHost();
  const before = await h.kv.usage();
  const found: FoundScenes = { count: 1, items: [{ id: idOf(1), title: "One" }] as FoundScenes["items"], answeredBy: "read" };
  assert.equal(await scrolledPage(h, { q: "words", page: 1, per_page: PER }, {}, undefined, async () => found), found);
  assert.deepEqual(await h.kv.usage(), before);
});
