// Both keys: a search with a filter is scrolled without a page that is not found yet, though few of what
// either source finds by the words pass it (#208): ThePornDB is asked for the Tag, or for the longest first, and
// StashDB for those of its Scenes alone that pass.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { before, later, listedOn, ROOFTOP, T0, type Listed } from "../src/testing/both-sources.ts";
import { askPage, PAGE_SIZE } from "../src/testing/list-walks.ts";
import { runBackgroundWork, withClock } from "../src/testing/theporndb-install.ts";

const LONG = { duration: { value: 1_200, modifier: "GREATER_THAN" } };
const TAGGED = { tags: { value: [ROOFTOP.id], modifier: "INCLUDES_ALL", depth: 0 } };

/** 75 that pass the filter of StashDB's 750, and one in ten of ThePornDB's 800. */
function world(filter: object) {
  const passes = (i: number) => i % 10 === 0;
  const w = listedOn([
    ...Array.from({ length: 750 }, (_, i): Listed => ({ title: `Harbour Light Stash ${i}`, date: before(Math.floor(0.4 * i)), on: "stashdb", studio: 1 + (i % 9), tagged: filter === TAGGED ? passes(i) : true })),
    ...Array.from({ length: 800 }, (_, i): Listed => ({ title: `Harbour Light ${i}`, date: before(i), on: "theporndb", studio: 11 + (i % 60), tagged: filter === TAGGED ? passes(i) : true })),
  ]);
  w.db.scenes.forEach((s, i) => (s.duration = filter === LONG && !passes(i) ? 600 : 1_500));
  w.tpdb.scenes.forEach((s, i) => (s.duration = filter === LONG && !passes(i) ? 600 : 1_300 + (i % 7)));
  w.tpdb.anyWord = true;
  return w;
}

describe("both keys: a search with a filter", () => {
  for (const [name, filter] of [["a least length", LONG], ["a Tag", TAGGED]] as const) {
    for (const working of [false, true]) {
      it(`lists ${name}'s Scenes to the end, ${working ? "one ask in a row not found yet at most while Background work runs" : "no page not found yet"}`, withClock(T0, async () => {
        const w = world(filter);
        const shown: string[] = [];
        let [asked, inARow] = [0, 0];
        for (let page = 1; page <= 4; ) {
          const got = await askPage(w, page, { q: "harbour light" }, filter);
          asked += got.theporndb;
          if (working) await runBackgroundWork(w, 5);
          later(got.code ? 3_000 : 6_000);
          if (got.code) {
            assert.ok(++inARow <= (working ? 1 : 0), `page ${page}: ${got.code}`);
            continue;
          }
          inARow = 0;
          shown.push(...got.scenes.map((s) => s.title));
          assert.equal(got.scenes.length, page < 4 ? PAGE_SIZE : 155 - 3 * PAGE_SIZE, `page ${page}`);
          page++;
        }
        assert.equal(new Set(shown).size, 155);
        assert.ok(asked <= 7, `${asked} requests of ThePornDB`);
      }));
    }
  }

  it("leaves nothing out of the search without the filter that is opened after it", withClock(T0, async () => {
    const w = world(LONG);
    await askPage(w, 1, { q: "harbour light" }, LONG);
    later(20_000);
    const got = await askPage(w, 1, { q: "harbour light" });
    assert.ok(got.scenes.some((s) => /^Harbour Light [1-9]$/.test(s.title)), "a short one of ThePornDB's");
  }));
});
