// A text search newest first of more Scenes than Ether gives (1,000) takes a few browses, however many match and whichever page is asked (#208).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { KindItemInput } from "../src/host.ts";
import { comparatorOf } from "../src/stash/by-ids.ts";
import { answer } from "../src/stash/graphql.ts";
import { costHost } from "../src/testing/search-cost.ts";

const DAY = 86_400;
const T = Date.parse("2026-12-18T00:00:00Z") / 1000;

/** `count` Scenes the words match, `perDay` a day and as many again each tenth day; the older, the longer the title, so the best are not spread evenly. */
const held = (count: number, perDay: number): KindItemInput[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `7b0c2b1e-0000-4000-8000-${String((i * 7_919) % 1_000_003).padStart(12, "0")}`,
    title: `Harbour Light ${"by the sea ".repeat((i * 31 + Math.floor((8 * i) / count)) % 5)}${i}`,
    level: "scene",
    playable: true,
    released: T - DAY * Math.floor(i / perDay) + (Math.floor(i / perDay) % 10 === 0 ? 0 : DAY * (i % 2)),
    fields: { tags: [], genders: ["Female"] },
  }));

async function opened(items: KindItemInput[]) {
  const h = await costHost({ scenes: [], items });
  return async (page: number, perPage: number) => {
    const variables = { filter: { page, per_page: perPage, sort: "date", direction: "DESC" }, scene_filter: { title: { value: "Harbour Light", modifier: "INCLUDES" } } };
    const { data, errors } = (await answer(h.request(), { operationName: "FindScenes", variables }, { stashdb: h.db, viewer: "v1" })) as { data?: { findScenes: { count: number; scenes: { id: string }[] } }; errors?: unknown[] };
    assert.equal(errors, undefined, JSON.stringify(errors));
    return { count: data!.findScenes.count, ids: data!.findScenes.scenes.map((s) => s.id), browses: h.calls.browses.filter((b) => b.query).length };
  };
}

describe("a text search newest first of more than Ether gives", () => {
  for (const [matches, perDay] of [[900, 3], [1_050, 3], [1_200, 1], [3_000, 4], [14_000, 9], [60_000, 30]] as const) {
    it(`reads ${matches} matches in five browses a page at most`, async () => {
      const items = held(matches, perDay);
      const newest = [...items].sort(comparatorOf("released:desc", undefined)).map((i) => i.id);
      const ask = await opened(items);
      const most = matches <= 1_000 ? 1 : 5;
      for (const [page, perPage] of [[1, -1], [1, 40], [20, 40], [24, 40], [25, 40], [26, 40]] as const) {
        const got = await ask(page, perPage);
        const name = `page ${page} of ${perPage}`;
        const size = perPage < 0 ? 1_000 : perPage;
        assert.ok(got.browses <= most, `${name}: ${got.browses} browses`);
        if (got.ids.length > 0) assert.equal(got.count, Math.min(matches, 1_000), name);
        assert.deepEqual(got.ids, newest.slice((page - 1) * size, Math.min(1_000, page * size)), name);
      }
    });
  }

  it("lists the newer Scenes before a day that holds more than Ether gives", async () => {
    const items = held(3_000, 3).map((i, k) => (k >= 300 && k < 1_800 ? { ...i, released: T - DAY * 101 } : i));
    const got = await (await opened(items))(1, -1);
    assert.deepEqual(got.ids.slice(0, 300), [...items].sort(comparatorOf("released:desc", undefined)).slice(0, 300).map((i) => i.id));
    assert.ok(got.browses <= 5, `${got.browses} browses`);
  });

  it("ends in order, nothing twice, when the days are too uneven to be found in five", async () => {
    // The best are all old, and most of the others of a few days.
    const items = held(14_000, 9).map((i, k) => (k < 12_000 ? { ...i, title: `Harbour Light ${"by the sea ".repeat(6)}${k}`, released: T - DAY * Math.floor(Math.sqrt(k) / 4) } : i));
    const at = new Map(items.map((i) => [i.id, i.released!]));
    const ask = await opened(items);
    const shown: string[] = [];
    for (let page = 1; page <= 6; page++) {
      const got = await ask(page, 200);
      assert.ok(got.browses <= 5, `page ${page}: ${got.browses} browses`);
      shown.push(...got.ids);
    }
    assert.equal(shown.length, 1_000);
    assert.equal(new Set(shown).size, 1_000);
    const days = shown.map((id) => at.get(id)!);
    assert.deepEqual(days, [...days].sort((a, b) => b - a));
  });
});
