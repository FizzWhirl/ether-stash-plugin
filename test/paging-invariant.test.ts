// Every page of a Scene search agrees with its count (live 2026-11-22: "stokings redhed" counted
// 2,582 and gave 18 Scenes on page 2, "petit brunete outdoors" counted 89 and gave none on page 2,
// and StashFlow, which pages by the count and stops at a short page, stopped scrolling).
//
// For each search shape the live test used, in date order both ways and by title, with and without
// the title-first pass, on Ether v0.3.17's and v0.3.18's totals, on a library whose facets are
// independent and on one shaped like the live library midway through a rewrite (looks only on the
// newest quarter, so the Scene counts' estimate is far off and matches stop partway), every page
// is asked on a fresh instance (Ether rotates instances, so page 2 usually lands on a cold one):
//
// - page p holds min(per_page, count − (p − 1) · per_page) Scenes, by the count that page reports
//   (a walked list's count is an estimate until the walk reaches the end, never less than what
//   was shown plus one while it goes on);
// - no Scene comes twice;
// - the pages together are the last count, and exactly the Scenes the search matches, in order.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import type { KindItemInput } from "../src/host.ts";
import { forgetCounts } from "../src/stash/counts.ts";
import { answer } from "../src/stash/graphql.ts";
import { walkFromForTest } from "../src/stash/paging.ts";
import { matcher } from "../src/stash/browse-match.ts";
import { costHost, costLibrary } from "../src/testing/search-cost.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const SIZE = 12_000;
const PER_PAGE = 25;

function coldInstance(h: { request(): import("../src/host.ts").Host }) {
  restartInstanceForTest(h.request());
  forgetCounts();
}

type Lib = ReturnType<typeof costLibrary>;

/** The Scenes a search matches: these facets, and these words in the title. */
const matching = (lib: Lib, allFacets: Record<string, string[]>, words: string[] = []) => {
  const keep = matcher({ allFacets });
  return lib.items.filter((i) => keep(i) && words.every((w) => i.title.toLowerCase().includes(w)));
};

const SHAPES: { q: string; want: (lib: Lib) => KindItemInput[]; text?: boolean }[] = [
  { q: "stokings redhed", want: (lib) => matching(lib, { hair: ["Red"], tags: ["Stockings"] }) },
  { q: "petit brunete outdoors", want: (lib) => matching(lib, { hair: ["Brunette"], tags: ["Petite", "Outdoors"] }) },
  { q: "redhead lesbian", want: (lib) => matching(lib, { hair: ["Red"], tags: ["Lesbian"] }) },
  // Looks, a learned Tag and a word left as text: Ether's text search, one browse of at most 1,000.
  { q: "blonde milff kitchen", want: (lib) => matching(lib, { hair: ["Blonde"], tags: ["MILF"] }, ["kitchen"]), text: true },
  // A title first ("The Redhead Lesbian Next Door"), then the reading's walked list without it.
  { q: "the redhead lesbian", want: (lib) => matching(lib, { hair: ["Red"], tags: ["Lesbian"] }) },
];

const SORTS: { sort: string; direction: "ASC" | "DESC" }[] = [
  { sort: "date", direction: "DESC" },
  { sort: "date", direction: "ASC" },
  { sort: "title", direction: "ASC" },
];

const newest = (a: KindItemInput, b: KindItemInput) => (b.released ?? 0) - (a.released ?? 0) || (a.id < b.id ? -1 : 1);
const oldest = (a: KindItemInput, b: KindItemInput) => (a.released ?? 0) - (b.released ?? 0) || (a.id < b.id ? -1 : 1);

for (const shape of ["even", "lumpy"] as const) {
  {
    describe(`every page agrees with its count (${shape} library)`, () => {
      let lib: Lib;
      let h: Awaited<ReturnType<typeof costHost>>;
      before(async () => {
        lib = costLibrary(SIZE, shape);
        h = await costHost(lib);
        // Lists above 2% of the library are walked, as above 20,000 of the live ~990,000.
        walkFromForTest(SIZE * 0.02);
      });
      after(() => walkFromForTest(undefined));

      for (const s of SHAPES) {
        for (const { sort, direction } of SORTS) {
          it(`"${s.q}", ${sort} ${direction}`, async () => {
            const want = s.want(lib);
            const seen = new Set<string>();
            const listed: string[] = [];
            let count = -1;
            for (let page = 1; page <= 200; page++) {
              coldInstance(h);
              const r = (await answer(h.request(), { operationName: "FindScenes", variables: { filter: { q: s.q, page, per_page: PER_PAGE, sort, direction }, scene_filter: {} } }, { stashdb: h.db, viewer: "v1" })) as {
                data: { findScenes: { count: number; scenes: { id: string }[] } };
              };
              count = r.data.findScenes.count;
              const ids = r.data.findScenes.scenes.map((x) => x.id);
              assert.equal(ids.length, Math.min(PER_PAGE, Math.max(0, count - (page - 1) * PER_PAGE)), `page ${page}: ${ids.length} Scenes for a count of ${count}`);
              for (const id of ids) {
                assert.ok(!seen.has(id), `page ${page}: ${id} again`);
                seen.add(id);
                listed.push(id);
              }
              if (page * PER_PAGE >= count) break;
            }
            assert.equal(listed.length, count, "the pages together are the count");
            const title = s.q.startsWith("the ") ? lib.items.filter((i) => i.title === "The Redhead Lesbian Next Door").map((i) => i.id) : [];
            if (s.text) {
              // Ether's text search: its own order, at most 1,000 reachable.
              assert.deepEqual([...listed].sort(), want.map((i) => i.id).sort());
            } else if (sort === "date") {
              const order = want.filter((i) => !title.includes(i.id)).sort(direction === "DESC" ? newest : (a, b) => (!a.released !== !b.released ? (a.released ? -1 : 1) : oldest(a, b)));
              assert.deepEqual(listed, [...title, ...order.map((i) => i.id)], "the Scenes the search matches, in order");
            } else {
              assert.deepEqual([...listed].sort(), want.map((i) => i.id).sort(), "the Scenes the search matches");
            }
          });
        }
      }
    });
  }
}
