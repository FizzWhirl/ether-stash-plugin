// What a StashFlow Scene search costs in host calls (2026-11-22). Host calls are synchronous in
// Ether, so a request costs the sum of its browses, StashDB requests and KV reads. Live, on ~990k
// Scenes, "blonde milff kitchen" took 5.9 s and "petit brunete outdoors" 2.6 s; this pins the
// calls each search shape makes so they cannot creep back:
//
// - the library's size and the catalogue state are read once a minute per instance, not on every
//   request (`libraryOf`, keyed by the `kinds` service every request of an instance shares);
// - the item shape and learned words once per `READER_STATE_MS` per instance (`searchReader`);
// - StashDB's answers to a search's phrases are shared between instances in KV, so a search's
//   next page on another instance asks StashDB nothing (`sharedPhrases`);
// - a reading of looks, Tags and one word ("blonde milff kitchen") asks no title probe;
// - a walk's batches stay sized by its routing bound: larger batches were slower live (2026-11-22);
// - a list's page positions are shared between instances in KV (`positions.ts`), so page N on a
//   cold instance reads one page of rows, not N (live 2026-11-22, Ether rotates instances: before,
//   "petit brunete outdoors" read 6,161 rows on page 1 and 36,961 on page 6 of the test library);
// - a page asked again is one browse of its ids.
//
// Results stay as they were: each search's Scenes and count are checked against the library.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import type { KindItemInput } from "../src/host.ts";
import { answer } from "../src/stash/graphql.ts";
import { walkFromForTest } from "../src/stash/paging.ts";
import { matcher } from "../src/stash/browse-match.ts";
import { fold, trimAnswer, type PhraseAnswer } from "../src/stash/understand.ts";
import { costHost, costLibrary } from "../src/testing/search-cost.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

type Cost = Awaited<ReturnType<typeof costHost>>;

let lib: ReturnType<typeof costLibrary>;
let h: Cost;

/** A new instance: nothing in memory; KV (shared by every instance) as it is. */
function otherInstance() {
  restartInstanceForTest(h.request());
}

async function search(q: string, page = 1) {
  const host = h.request();
  const r = (await answer(host, { operationName: "FindScenes", variables: { filter: { q, page, per_page: 25, sort: "date", direction: "DESC" }, scene_filter: {} } }, { stashdb: h.db, viewer: "v1" })) as {
    data?: { findScenes: { count: number; scenes: { id: string }[] } };
    errors?: unknown[];
  };
  assert.equal(r.errors, undefined, JSON.stringify(r.errors));
  const c = h.calls;
  return { count: r.data!.findScenes.count, ids: r.data!.findScenes.scenes.map((s) => s.id), browses: c.browses.length, stashdb: c.stashdb, kvGets: c.kvGets };
}

const newest = (a: KindItemInput, b: KindItemInput) => (b.released ?? 0) - (a.released ?? 0) || (a.id < b.id ? -1 : 1);
/** The library's Scenes with these facets (and words in the title), newest first. */
function expected(allFacets: Record<string, string[]>, words: string[] = []) {
  const keep = matcher({ allFacets });
  return lib.items.filter((i) => keep(i) && words.every((w) => i.title.toLowerCase().includes(w))).sort(newest);
}

/**
 * Each shape: its live search, the Scenes it must find, and the most host calls each request may
 * make: a cold instance (nothing shared yet), another instance after it (KV shared), the same
 * instance again, and page 2. Measured before this change (same library), in order:
 * browses 2/2/2/1, 2/2/2/2, 2/2/2/2, 1/1/1/0, 4/4/4/4, 1/1/1/0, and a StashDB request on
 * every cold instance.
 */
const SHAPES: { q: string; want: () => KindItemInput[]; ordered: boolean; browses: [number, number, number, number] }[] = [
  // A free word left as text with a look and a learned Tag: one browse, no title probe.
  { q: "blonde milff kitchen", want: () => expected({ hair: ["Blonde"], tags: ["MILF"] }, ["kitchen"]), ordered: false, browses: [1, 1, 1, 1] },
  // Learned words and a Tag, Ether's exact count: the library's size once a minute.
  { q: "petit brunete outdoors", want: () => expected({ hair: ["Brunette"], tags: ["Petite", "Outdoors"] }), ordered: true, browses: [2, 2, 1, 1] },
  { q: "stokings redhed", want: () => expected({ hair: ["Red"], tags: ["Stockings"] }), ordered: true, browses: [2, 2, 1, 1] },
  // A whole title: the words as typed.
  { q: "Play Nice or Watch Him Fuck Her", want: () => lib.items.filter((i) => i.title.startsWith("Play Nice or Watch")), ordered: true, browses: [1, 1, 1, 1] },
  // A walked list (both facets common): one batch a page.
  // More, smaller browses: larger ones (sized by the list's own count) measured ~3 s a page live.
  { q: "redhead lesbian", want: () => expected({ hair: ["Red"], tags: ["Lesbian"] }), ordered: true, browses: [4, 4, 4, 4] },
  { q: "play nice", want: () => expected({}, ["play", "nice"]), ordered: false, browses: [1, 1, 1, 1] },
];

describe("the host calls a Scene search makes", () => {
  before(async () => {
    lib = costLibrary();
    h = await costHost(lib);
  });

  for (const shape of SHAPES) {
    it(`"${shape.q}" stays within its budget and finds the same Scenes`, async () => {
      otherInstance();
      const want = shape.want();
      const first = want.slice(0, 25).map((i) => i.id);
      const check = (r: Awaited<ReturnType<typeof search>>, label: string) => {
        if (shape.ordered) assert.deepEqual(r.ids, first, label);
        else assert.deepEqual([...r.ids].sort(), [...first].sort(), label);
        // A walked list reports an estimate; every other list Ether's exact count.
        if (shape.q !== "redhead lesbian") assert.equal(r.count, want.length, label);
      };

      const cold = await search(shape.q);
      check(cold, "cold");
      assert.ok(cold.browses <= shape.browses[0], `cold: ${cold.browses} browses`);
      assert.ok(cold.stashdb <= 1, "one StashDB request for every phrase");

      otherInstance();
      const other = await search(shape.q);
      check(other, "another instance");
      assert.ok(other.browses <= shape.browses[1], `another instance: ${other.browses} browses`);
      assert.equal(other.stashdb, 0, "another instance reads StashDB's answers from KV");

      const warm = await search(shape.q);
      check(warm, "warm");
      assert.ok(warm.browses <= shape.browses[2], `warm: ${warm.browses} browses`);
      assert.equal(warm.stashdb, 0);
      for (const key of ["words/learned", "catalogue/state", "counts/live/tags"]) assert.ok(!warm.kvGets.includes(key), `warm: ${key} read again`);

      const two = await search(shape.q, 2);
      assert.ok(two.browses <= shape.browses[3], `page 2: ${two.browses} browses`);
      if (shape.ordered && two.ids.length > 0) assert.deepEqual(two.ids, want.slice(25, 50).map((i) => i.id), "page 2");
    });
  }

  it("shares StashDB's answers cut to what every caller reads", () => {
    const named = (name: string, aliases: string[] = []) => ({ id: `id-${name}`, name, aliases });
    const a: PhraseAnswer = {
      tag: { id: "t", name: "Lesbian" },
      performers: [named("Riley Reid Two"), named("Riley Reidy"), named("Rileys"), named("Ri Reid"), named("Riley Reid Fan"), named("Riley Reid", ["RR"]), named("Other", ["riley reid", "x"])],
      studios: [],
    };
    const cut = trimAnswer("riley reid", a);
    assert.deepEqual(cut.performers.map((p) => p.name), ["Riley Reid Two", "Riley Reidy", "Rileys", "Ri Reid", "Riley Reid", "Other"]);
    assert.deepEqual(cut.performers.find((p) => p.name === "Other")!.aliases, ["riley reid"]);
    assert.equal(fold(cut.performers[4]!.name), "riley reid");
    assert.deepEqual(cut.tag, { id: "t", name: "Lesbian" });
  });
});

/**
 * Pages 1–5 of each live search, each on a cold instance, with lists walked from 2% of the library
 * as live (`WALK_FROM` 20,000 of ~990,000): the most browses, rows handed back (each is parsed in
 * the guest, and #699 keeps its strings) and KV bytes (read and written) any one page may cost,
 * the same on page 5 as on page 1. Measured before shared positions (same library), rows on pages
 * 1 and 5: "stokings redhed" 1,591 / 9,011, "petit brunete outdoors" 6,161 / 30,801 (short pages
 * of 3–9 Scenes), "redhead lesbian" 316 / 1,576, "blonde milff kitchen" 25 / 25 (page 2 empty).
 */
const PAGED: { q: string; browses: number; rows: number; firstRows?: number; shape?: "even" | "lumpy" }[] = [
  { q: "stokings redhed", browses: 5, rows: 2_000 },
  // Walked first (as cheap as Ether by the estimate), then finished by Ether's browse once the
  // walk had cost what Ether would: Ether's exact count, and Ether's pages after that.
  { q: "petit brunete outdoors", browses: 36, rows: 30, firstRows: 26_000 },
  { q: "redhead lesbian", browses: 5, rows: 400 },
  // A text search: the first p pages of one browse (Ether gives it no cursor).
  { q: "blonde milff kitchen", browses: 1, rows: 125 },
  // Shaped like the live library mid-rewrite: the estimate far too low, then far too high.
  { q: "stokings redhed", browses: 4, rows: 1_100, shape: "lumpy" },
  { q: "petit brunete outdoors", browses: 2, rows: 30, shape: "lumpy" },
];

describe("what each page of a search costs on a cold instance", () => {
  const libs = new Map<string, { lib: ReturnType<typeof costLibrary>; h: Cost }>();
  before(async () => {
    walkFromForTest(1_600);
    for (const shape of ["even", "lumpy"] as const) {
      const l = costLibrary(80_000, shape);
      libs.set(shape, { lib: l, h: await costHost(l) });
    }
  });

  for (const p of PAGED) {
    it(`"${p.q}" (${p.shape ?? "even"} library): one page of rows a page, on any instance`, async () => {
      const { h: host } = libs.get(p.shape ?? "even")!;
      const seen = new Set<string>();
      for (let page = 1; page <= 5; page++) {
        otherInstance();
        const r = (await answer(host.request(), { operationName: "FindScenes", variables: { filter: { q: p.q, page, per_page: 25, sort: "date", direction: "DESC" }, scene_filter: {} } }, { stashdb: host.db, viewer: "v1" })) as {
          data: { findScenes: { count: number; scenes: { id: string }[] } };
        };
        const c = host.calls;
        const { count, scenes } = r.data.findScenes;
        assert.equal(scenes.length, Math.min(25, Math.max(0, count - (page - 1) * 25)), `page ${page}: a full page while the count says more`);
        for (const s of scenes) assert.ok(!seen.has(s.id), `page ${page}: ${s.id} again`), seen.add(s.id);
        // Where the reading runs out the words as typed follow, and its Scenes are read again to leave them out: as many as Ether takes.
        const past = page > 1 && scenes.length < 25;
        const rows = page === 1 && p.firstRows ? p.firstRows : p.rows * (p.q === "blonde milff kitchen" ? page / 5 : 1) + (past ? 256 : 0);
        assert.ok(c.rows <= rows, `page ${page}: ${c.rows} rows`);
        if (page > 1 || !p.firstRows) assert.ok(c.browses.length <= p.browses + (past ? 2 : 0), `page ${page}: ${c.browses.length} browses`);
        assert.ok(c.kvBytes <= 16_000, `page ${page}: ${c.kvBytes} KV bytes`);
        assert.ok(c.kvPuts.filter((k) => k.startsWith("stash/walk/")).length <= (past ? 2 : 1), "one write of positions a page, two where the reading runs out");
        if (scenes.length < 25) break;
      }
      // Page 3 again, on a cold instance: one browse of its ids (and the library's size).
      otherInstance();
      await answer(host.request(), { operationName: "FindScenes", variables: { filter: { q: p.q, page: 3, per_page: 25, sort: "date", direction: "DESC" }, scene_filter: {} } }, { stashdb: host.db, viewer: "v1" });
      if (p.q !== "blonde milff kitchen") assert.ok(host.calls.rows <= 26, `page 3 again: ${host.calls.rows} rows`);
    });
  }
  after(() => walkFromForTest(undefined));
});
