// A list scrolled while Scenes come in ahead of what was shown (`stash/scroll.ts`), over a model of
// the three ways a list is paged: by places kept (Ether's cursors), counted from its top (a place
// lost, a list in buckets), and a text search. Through StashFlow's requests: `lookups.test.ts`.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { KindBrowseQuery } from "../src/host.ts";
import { PageNotFoundYet } from "../src/stash/list-places.ts";
import type { FoundScenes } from "../src/stash/scene-finder.ts";
import { seekCursor } from "../src/stash/scene-browse.ts";
import type { FindFilter } from "../src/stash/scenes.ts";
import { countWhileAdding, scrolledPage, type ScrolledList } from "../src/stash/scroll.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

type Way = "places" | "from the top" | "text";
const idOf = (n: number) => `${n % 2 ? "tpdb-" : ""}5b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`;
const numberOf = (id: string) => Number(id.slice(-12));
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

/** A list of `n` Scenes, 0 first, paged one way, and an app that asks for its pages. */
function world(n: number, way: Way, size = 40) {
  const h = new MemoryHost();
  const w = { h, list: range(0, n), added: [] as { n: number; at: number }[], rows: 0, reads: 0 };
  const items = (ns: number[]) => ns.map((x) => ({ id: idOf(x), title: String(x) })) as FoundScenes["items"];
  (h.kinds as unknown as { browse: unknown }).browse = (_kind: string, q: KindBrowseQuery) => {
    const asked = new Set(q.facets!.stashId);
    return { items: items(w.list).filter((i) => asked.has(i.id)) };
  };
  /** Each scroll's places: the last Scene of each page it read. */
  const places = new Map<string, number>();
  const list: ScrolledList = {
    find: async (f: FindFilter, scroll: string) => {
      await new Promise((done) => setImmediate(done));
      const [page, per] = [f.page!, f.per_page!];
      const after = places.get(`${scroll} ${page - 1}`);
      const from = way === "places" && after !== undefined ? w.list.indexOf(after) + 1 : (page - 1) * per;
      const got = w.list.slice(from, Math.min(from + per, way === "text" ? 1_000 : Infinity));
      if (got.length > 0) places.set(`${scroll} ${page}`, got.at(-1)!);
      w.reads++;
      w.rows += per;
      return { count: w.list.length, items: items(got), answeredBy: "read", ...(way === "text" ? { fromTop: true as const } : {}) };
    },
    came: async (after, limit) => {
      const { iv, r } = JSON.parse(Buffer.from(after, "base64url").toString()) as { iv: number; r: string };
      const from = w.added.filter((x) => w.list.includes(x.n) && (x.at > iv || (x.at === iv && idOf(x.n) > r)));
      w.reads++;
      const got = from.slice(0, limit);
      w.rows += got.length;
      const last = got.at(-1);
      return { items: items(got.map((x) => x.n)), next: from.length > limit ? { cursor: seekCursor(false, last!.at, idOf(last!.n), "added_at"), at: last!.at } : null };
    },
  };
  let next = 1_000_000;
  let at = Math.floor(Date.now() / 1000);
  /** Scenes Ether adds, a minute after those before them. */
  const added = (k: number) => {
    const came = range(next, (next += k));
    at += 60;
    w.added.push(...came.map((n) => ({ n, at })));
    return came;
  };
  return {
    ...w,
    get list() { return w.list; },
    set list(l: number[]) { w.list = l; },
    get rows() { return w.rows; },
    /** Scenes come in ahead of the whole list. */
    ahead(k: number) {
      w.list = [...added(k), ...w.list];
    },
    /** Scenes come in after the whole list. */
    after(k: number) {
      w.list = [...w.list, ...added(k)];
    },
    /** The answers are due at once. */
    late() {
      list.answerBy = Date.now();
    },
    page: async (page: number, criteria = {}) => (await scrolledPage(h, { q: "words", sort: "date", page, per_page: size }, criteria, list)).items.map((i) => numberOf(i.id)),
  };
}
const repeats = (shown: number[]) => shown.length - new Set(shown).size;
const missing = (list: number[], shown: number[]) => {
  const seen = new Set(shown);
  return list.filter((x) => !seen.has(x)).length;
};

for (const way of ["places", "from the top", "text"] as const) {
  describe(`a list paged by ${way}`, () => {
    it("shows each Scene once and every one, though more come in ahead at each page", async () => {
      const w = world(400, way);
      const shown = await w.page(1);
      for (let page = 2; ; page++) {
        if (page <= 6) w.ahead(25);
        const got = await w.page(page);
        shown.push(...got);
        if (got.length < 40) break;
      }
      assert.deepEqual([repeats(shown), missing(w.list, shown)], [0, 0]);
    });

    it("answers a page asked again with the same Scenes, in any order of asking, and leaves none out between", async () => {
      const w = world(400, way);
      const pages = new Map([[1, await w.page(1)]]);
      w.ahead(25);
      for (const page of [5, 3, 2, 4]) pages.set(page, await w.page(page));
      w.ahead(25);
      for (const page of [2, 5, 4, 3]) assert.deepEqual(await w.page(page), pages.get(page), `page ${page} again`);
      for (let page = 6; page <= 12; page++) pages.set(page, await w.page(page));
      const shown = [...pages.values()].flat();
      assert.deepEqual([repeats(shown), missing(w.list, shown)], [0, 0]);
    });

    it("fills up a page asked again that lost Scenes", async () => {
      const w = world(400, way);
      await w.page(1);
      const second = await w.page(2);
      w.list = w.list.filter((x) => x !== second[3] && x !== second[7]);
      const again = await w.page(2);
      assert.equal(again.length, 40);
      assert.deepEqual(again.slice(0, 38), second.filter((x) => x !== second[3] && x !== second[7]));
    });

    it("scrolls on where it was when page 1 is asked again meanwhile", async () => {
      const w = world(400, way);
      const shown = await w.page(1);
      for (let page = 2; page <= 6; page++) {
        w.ahead(25);
        shown.push(...(await w.page(page)));
      }
      const top = await w.page(1);
      assert.deepEqual(top, w.list.slice(0, 40), "the list as sorted now");
      for (let page = 7; page <= 14; page++) shown.push(...(await w.page(page)));
      assert.deepEqual([repeats(shown), missing(w.list, shown)], [0, 0]);
    });

    it("begins again with page 1, the whole list in its order", async () => {
      const w = world(400, way);
      await w.page(1);
      w.ahead(25);
      await w.page(2);
      const shown: number[] = [];
      for (let page = 1; page <= 11; page++) shown.push(...(await w.page(page)));
      assert.deepEqual(shown, w.list);
    });

    it("keeps pages asked at the same moment, the first among them", async () => {
      const w = world(400, way);
      const shown = (await Promise.all([1, 2, 3].map((page) => w.page(page)))).flat();
      assert.deepEqual(shown, range(0, 120));
      w.ahead(25);
      for (let page = 4; page <= 14; page++) shown.push(...(await w.page(page)));
      assert.deepEqual([repeats(shown), missing(w.list, shown)], [0, 0]);
    });
  });
}

for (const way of ["places", "from the top"] as const) {
  it(`goes to the end of a list of 19,000 paged by ${way}, page 400 costing what page 4 does`, async () => {
    const w = world(19_000, way, 100);
    const shown = await w.page(1);
    w.ahead(25);
    const cost: number[] = [];
    for (let page = 2; ; page++) {
      const before = w.rows;
      const got = await w.page(page);
      cost.push(w.rows - before);
      shown.push(...got);
      if (got.length < 100) break;
    }
    assert.deepEqual([repeats(shown), missing(w.list, shown)], [0, 0]);
    assert.ok(Math.max(...cost) <= 600, `at most ${Math.max(...cost)} rows a page`);
    assert.deepEqual((await w.page(3)).length, 100, "an early page asked again is still known");
    const { bytes } = await w.h.kv.usage();
    assert.ok(bytes < 600_000, `${bytes} bytes kept`);
  });
}

it("never answers a short page while what came is not all read, and gets further each time it is asked", async () => {
  const w = world(20, "places", 100);
  const shown = await w.page(1);
  assert.equal(shown.length, 20);
  for (let i = 0; i < 5; i++) w.after(600);
  for (let page = 2; page <= 31; page++) shown.push(...(await w.page(page)));
  w.ahead(30);
  w.late();
  let tries = 0;
  const last = async (): Promise<number[]> => {
    tries++;
    return w.page(32).catch((caught: unknown) => {
      assert.ok(caught instanceof PageNotFoundYet && tries < 10, String(caught));
      return last();
    });
  };
  shown.push(...(await last()));
  assert.ok(tries > 1, "out of time at first");
  assert.deepEqual([repeats(shown), missing(w.list, shown)], [0, 0]);
});

it("misses little when Scenes leave the list as it is scrolled", async () => {
  const w = world(400, "from the top");
  const shown = await w.page(1);
  for (let page = 2; page <= 5; page++) shown.push(...(await w.page(page)));
  w.list = w.list.filter((x) => x % 5 !== 0);
  for (let page = 6; page <= 12; page++) shown.push(...(await w.page(page)));
  assert.deepEqual([repeats(shown), missing(w.list, shown)], [0, 0]);
});

it("keeps at most 64 lists", async () => {
  const w = world(100, "places");
  for (let i = 0; i < 80; i++) await w.page(1, { studios: { value: [String(i)] } });
  assert.equal((await w.h.kv.list("stash/scroll/")).length, 64);
});

describe("the count shown while a source still has Scenes", () => {
  const found = (count: number, items: number, fromTop = false) => ({ count, items: Array.from({ length: items }), answeredBy: "read", ...(fromTop ? { fromTop: true } : {}) }) as unknown as FoundScenes;
  it("is what the source finds, else one more than shown, and the list's own at its end", () => {
    assert.equal(countWhileAdding(found(100, 20), { more: true, found: 200 }, 5, 20), 200);
    assert.equal(countWhileAdding(found(100, 20), { more: true }, 5, 20), 101);
    assert.equal(countWhileAdding(found(90, 10), { more: true, found: 200 }, 5, 20), 90, "a short page: what else the source finds, the list does not have");
    assert.equal(countWhileAdding(found(90, 10), { more: true, behind: true }, 5, 20), 91, "a short page as the source was out of time");
    assert.equal(countWhileAdding(found(100, 20), {}, 5, 20), 100, "the source has no more");
    assert.equal(countWhileAdding(found(1_000, 20, true), { more: true, found: 5_000 }, 50, 20), 1_000, "the most a text search gives");
  });
});
