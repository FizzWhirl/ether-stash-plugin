// What a page deep in a list costs while Scenes are being written, as they are for days as the Catalogue
// is rewritten: the mark of the last change moves about once in five minutes, and with it goes what a
// list remembers, but not the places it reached (`stash/positions.ts`). In browses: each is about 0.35 s.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { upsertScenes } from "../src/catalogue/scene-writes.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";
import { countLibrary, readCounts } from "../src/stash/counts.ts";
import { findScenes } from "../src/stash/paging.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { withClock } from "../src/testing/theporndb-install.ts";

const T0 = Date.UTC(2026, 11, 25, 12);
const PER = 25;
/** The Scenes of the Tag: 104 pages, the last of 15. */
const TAGGED = 2_590;
const LAST = Math.ceil(TAGGED / PER);

const scene = (n: number, tagged = true): KindItemInput => {
  const id = `5b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`;
  return { level: "scene", id, title: `Scene ${String(n).padStart(5, "0")}`, released: Date.UTC(2010, 0, 1 + n) / 1000, year: 2010, index: 1200 + n, fields: { stashId: id, availability: "no", duration: 1200 + n, tags: tagged ? ["Rooftop"] : ["Garden"] } } as KindItemInput;
};
/** Even numbers, so that others can come between; 400 more without the Tag. */
const HELD = [...Array.from({ length: TAGGED }, (_, i) => scene(i * 2)), ...Array.from({ length: 400 }, (_, i) => scene(i * 12 + 1, false))];

const LISTS: Record<string, { query: KindBrowseQuery; walkFrom?: number }> = {
  "a Tag by date": { query: { facets: { tags: ["Rooftop"] }, sort: "released:desc" } },
  "a Tag by title": { query: { facets: { tags: ["Rooftop"] }, sort: "title:asc" } },
  "a Tag by length": { query: { facets: { tags: ["Rooftop"] }, sort: "index:asc" } },
  "a Tag without an age": { query: { facets: { tags: ["Rooftop"] }, excludeFacets: { ages: ["30"] }, sort: "released:desc" } },
  "a Tag walked": { query: { facets: { tags: ["Rooftop"] }, sort: "released:desc" }, walkFrom: 100 },
  "a Tag walked by title": { query: { facets: { tags: ["Rooftop"] }, sort: "title:asc" }, walkFrom: 100 },
  "every Scene": { query: { sort: "released:desc" } },
};

async function world(name: string) {
  const h = new MemoryHost();
  await h.kinds.upsert(KIND, HELD);
  await countLibrary(h, HELD);
  let ether: ReturnType<typeof etherBrowse> | null = null;
  let browses = 0;
  /** Browses from which Ether refuses, as one out of time. */
  let refuseFrom = Infinity;
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: KindBrowseQuery) => {
    if (++browses > refuseFrom) throw new Error("context deadline exceeded");
    return (ether ??= etherBrowse(h.storedItems(KIND))).browse(kind, q);
  };
  const { query, walkFrom } = LISTS[name]!;
  let came = 0;
  return {
    /** A page's browses, and what it holds. */
    page: async (page: number, refuseAfter = Infinity) => {
      const before = browses;
      refuseFrom = before + refuseAfter;
      const out = await findScenes(h, query, page, PER, { counts: await readCounts(h), ...(walkFrom ? { walkFrom } : {}) });
      return { browses: browses - before, count: out.count, titles: out.items.map((i) => i.title) };
    },
    /** A Scene is written: one held already, or one more at the list's top. */
    write: async (counted: boolean) => {
      await upsertScenes(h, [counted ? scene(2 * TAGGED + 1 + came++) : HELD[0]!]);
      ether = null;
      mock.timers.setTime(Date.now() + 6 * 60_000);
    },
    another: () => restartInstanceForTest(h),
    titles: () => h.storedItems(KIND).filter((i) => (query.facets ? (i.fields as { tags: string[] }).tags.includes("Rooftop") : true)).sort((a, b) => (query.sort !== "released:desc" ? (a.title! < b.title! ? -1 : 1) : b.released! - a.released!)).map((i) => i.title),
  };
}

describe("a page deep in a list, a Scene written since the page before", () => {
  for (const name of Object.keys(LISTS)) {
    for (const counted of [false, true]) {
      for (const another of [false, true]) {
        it(`${name}, ${counted ? "one Scene more" : "Ether's count unchanged"}${another ? ", on another instance" : ""}: a few browses`, withClock(T0, async () => {
          const w = await world(name);
          const last = Math.ceil(w.titles().length / PER);
          const cost: Record<number, number> = {};
          const shown: string[] = [];
          for (let n = 1; n <= last; n++) {
            const measured = [5, 25, 60, 100].includes(n);
            if (measured) {
              await w.write(counted);
              if (another) w.another();
            }
            const got = await w.page(n);
            if (measured) cost[n] = got.browses;
            shown.push(...got.titles);
          }
          await w.write(counted);
          if (another) w.another();
          const past = await w.page(last + 2);
          cost[last + 2] = past.browses;
          assert.equal(past.count, w.titles().length);
          assert.deepEqual(past.titles, []);
          await w.write(counted);
          const first = await w.page(1);
          cost[1] = first.browses;
          assert.deepEqual(first.titles, w.titles().slice(0, PER), "page 1 is the list as it is");
          if (process.env.COSTS) console.log(name, counted, another, JSON.stringify(cost));
          // Ether is asked no total of a list with ages left out: past its end it is counted by reading it.
          assert.ok(Object.values(cost).every((n) => n <= (LISTS[name]!.query.excludeFacets ? 7 : 5)), JSON.stringify(cost));
          // The last page goes by the count: what came above shows as some of the page before again.
          assert.ok(shown.length - new Set(shown).size <= (counted ? 4 : 0), "none twice but as many as came");
          const missed = w.titles().filter((t) => !shown.includes(t!));
          assert.ok(missed.length <= (counted ? 6 : 0), `${missed.length} missed`);
        }));
      }
    }
  }
});

it("a page asked with none above it remembered reads what lies before it in large reads", withClock(T0, async () => {
  for (const name of ["a Tag by date", "a Tag by title", "every Scene"]) {
    const w = await world(name);
    const got = await w.page(100);
    assert.deepEqual(got.titles, w.titles().slice(99 * PER, 100 * PER));
    assert.ok(got.browses <= 6, `${name}: ${got.browses}`);
  }
}));

it("a page refused on the way goes on from where it came to, on any instance", withClock(T0, async () => {
  const w = await world("a Tag walked by title");
  let tries = 0;
  while (tries < 10) {
    tries++;
    const got = await w.page(60, 20).catch(() => null);
    w.another();
    await w.write(false);
    if (!got) continue;
    assert.deepEqual(got.titles, w.titles().slice(59 * PER, 60 * PER));
    break;
  }
  assert.ok(tries > 1 && tries < 7, `${tries} tries`);
}));

it("past the end, what came above the last page shows by the count", withClock(T0, async () => {
  for (const name of Object.keys(LISTS).filter((name) => name !== "every Scene")) {
    const w = await world(name);
    for (let n = 1; n <= LAST; n++) await w.page(n);
    for (let i = 0; i < 60; i++) await w.write(true);
    for (const n of [LAST + 1, LAST + 2, LAST + 3]) {
      const got = await w.page(n);
      assert.deepEqual(got.titles, w.titles().slice((n - 1) * PER, n * PER), `${name}, page ${n}`);
      // A walked list's is an estimate until its end is read, and always says that more follow.
      assert.ok(got.count === TAGGED + 60 || (name.startsWith("a Tag walked") && got.titles.length === PER && got.count > n * PER), `${name}, page ${n}: ${got.count}`);
      assert.ok(got.browses <= 8, `${name}, page ${n}: ${got.browses} browses`);
    }
  }
}));
