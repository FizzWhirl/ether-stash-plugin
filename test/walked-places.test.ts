// Where a page of a walked list ends (`after`, `stash/paging.ts`): right after the last Scene it showed,
// whatever the sort, so a Scene that leaves, moves or comes near that place costs no other its turn.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { deleteScenes, upsertScenes } from "../src/catalogue/scene-writes.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { countLibrary, readCounts } from "../src/stash/counts.ts";
import { findScenes } from "../src/stash/paging.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { withClock } from "../src/testing/theporndb-install.ts";

const PER = 10;
const idOf = (n: number) => `5b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`;
/**
 * Scene `n`, `at` its place in every order; each `at` ending in 0 has the Tag and the age. Numbers in the
 * title are not ASCII, as a title may hold any letter.
 */
const scene = (n: number, at = n): KindItemInput => ({
  level: "scene", id: idOf(n), title: `Été 夏 ${String(at).padStart(6, "0")}`, released: Date.UTC(1990, 0, 1 + at) / 1000, year: 1990 + Math.floor(at / 100), index: 1 + Math.floor(at / 100),
  fields: { stashId: idOf(n), availability: "no", tags: at % 10 === 0 ? ["Rooftop"] : ["Garden"], youngestFemale: 30, oldestFemale: 30, ...(at < 3_000 ? { tagCount: Math.floor(at / 100) } : {}) },
});
/** 400 Scenes, one in four with the Tag. */
const HELD = Array.from({ length: 100 }, (_, i) => [i * 40, i * 40 + 11, i * 40 + 22, i * 40 + 33]).flat();

const TAG = { facets: { tags: ["Rooftop"] } };
const LISTS: Record<string, KindBrowseQuery> = { "a Tag": TAG, "a Tag and an age": { ...TAG, ages: [{ genders: ["FEMALE"], lo: 25, hi: 40 }] } };

/** Each gives what changed, by the places of page 1's last two Scenes and the way the list goes; `shows`: the Scene that must show. */
const CHANGES: Record<string, (last: number, before: number, on: 1 | -1) => { remove?: number; write?: KindItemInput; shows?: number }> = {
  "removed": (last) => ({ remove: last }),
  "retitled to the list's far end": (last, _b, on) => ({ write: scene(last, on > 0 ? 9_990 : -990) }),
  "retitled to the list's top": (last, _b, on) => ({ write: scene(last, on > 0 ? -990 : 9_990) }),
  "another removed above it": (_last, before) => ({ remove: before }),
  "one added above it": (last, before) => ({ write: scene(50_001, (last + before) / 2) }),
  "one added below it": (last, _b, on) => ({ write: scene(50_001, last + 10 * on), shows: 50_001 }),
};

async function world() {
  const h = new MemoryHost();
  const held = HELD.map((n) => scene(n));
  await h.kinds.upsert(KIND, held);
  await countLibrary(h, held);
  let walked = 0;
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: KindBrowseQuery) => {
    if (!q.facets) walked++;
    return etherBrowse(h.storedItems(KIND)).browse(kind, q);
  };
  return {
    h,
    walked: () => walked,
    page: async (query: KindBrowseQuery, page: number) => (await findScenes(h, query, page, PER, { counts: await readCounts(h), walkFrom: 50 })).items.map((i) => i.id),
  };
}

for (const [list, filter] of Object.entries(LISTS)) {
  for (const sort of ["title:asc", "title:desc", "released:desc", "released:asc", "index:asc", "index:desc", "year:asc", "field:tagCount:asc", "field:tagCount:desc"]) {
    describe(`${list} walked by ${sort}: the last Scene of a page`, () => {
      for (const [what, change] of Object.entries(CHANGES)) {
        it(what, withClock(Date.UTC(2026, 11, 25, 12), async () => {
          for (const changedAfter of [1, 4, 8]) {
            const w = await world();
            const query = { ...filter, sort };
            const shown: string[] = [];
            const n = (id: string) => Number(id.slice(-12));
            let changed: string[] = [];
            let must: string | undefined;
            for (let p = 1; p <= 13; p++) {
              const got = await w.page(query, p);
              shown.push(...got);
              if (p !== changedAfter) continue;
              const [before, last] = got.slice(-2).map(n) as [number, number];
              const c = change(last, before, last > before ? 1 : -1);
              if (c.remove !== undefined) await deleteScenes(w.h, [idOf(c.remove)]);
              if (c.write) await upsertScenes(w.h, [c.write]);
              changed = [c.remove !== undefined ? idOf(c.remove) : c.write!.id];
              must = c.shows !== undefined ? idOf(c.shows) : undefined;
              mock.timers.setTime(Date.now() + 6 * 60_000);
            }
            assert.ok(w.walked() > 5, "the list is walked");
            const others = shown.filter((id) => !changed.includes(id)).map(n).sort((a, b) => a - b);
            assert.deepEqual([...new Set(others)], HELD.filter((at) => at % 10 === 0 && !changed.includes(idOf(at))), `changed after page ${changedAfter}: every other Scene shows`);
            if (must) assert.ok(shown.includes(must), `changed after page ${changedAfter}: it shows`);
          }
        }));
      }
    });
  }
}
