// A list is read to its end, then the library changes: the next page holds what the list has there now,
// with the count as it is, whatever changed it and whether or not the Scenes have been counted
// (`stash/paging.ts`). Through StashFlow's FindScenes, Ether's browse over what is held.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { countLibrary } from "../src/stash/counts.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { LOOKUP_T0 } from "../src/testing/lookup-cases.ts";
import { stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";

const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { title } } }";
type Order = { sort: string; direction: string };
const BY_TITLE: Order = { sort: "title", direction: "ASC" };
const PER = 10;

const scene = (n: number): KindItemInput => ({ level: "scene", id: `5b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`, title: `Scene ${String(n).padStart(4, "0")}`, released: Date.UTC(2020, 0, 1 + n) / 1000, year: 2020, fields: { stashId: `5b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`, availability: "no", duration: 1200 + n } });
/** Every tenth number, so that others can come between. */
const numbers = (count: number, from = 0) => Array.from({ length: count }, (_, i) => (from + i) * 10);

async function world(held: number[], { counted = false } = {}) {
  const w = thePornDBInstall();
  await w.h.kinds.upsert(KIND, held.map(scene));
  if (counted) await countLibrary(w.h, held.map(scene));
  const kinds = w.h.kinds as unknown as { browse(kind: string, q: KindBrowseQuery): unknown };
  const browse = kinds.browse;
  let browses = 0;
  kinds.browse = (kind, q) => {
    browses++;
    return browse(kind, q);
  };
  return {
    ...w,
    browses: () => browses,
    titles: () => w.kept().map((i) => i.title).sort(),
    page: async (page: number, order = BY_TITLE, viewer = "12", scene_filter = {}) => {
      const { count, scenes } = (await stashGraphQL(w, "FindScenes", SCENES, { filter: { page, per_page: PER, ...order }, scene_filter }, viewer)).findScenes as { count: number; scenes: { title: string }[] };
      return { count, titles: scenes.map((s) => s.title) };
    },
  };
}

for (const [what, filter] of [["every Scene", {}], ["a filtered list", { duration: { value: 60, modifier: "GREATER_THAN" } }]] as const) {
  for (const counted of [false, true]) {
    describe(`${what} read to its end, the Scenes ${counted ? "" : "not "}counted`, () => {
      const read = async (held: number) => {
        const w = await world(numbers(held), { counted });
        const page = (n: number, viewer?: string) => w.page(n, BY_TITLE, viewer, filter);
        for (let n = 1; n <= Math.ceil(held / PER); n++) await page(n);
        return { w, page };
      };

      for (const [where, came] of [["before what was shown", numbers(25).map((n) => n + 1)], ["after it", numbers(25, 100)]] as const) {
        it(`goes on when Scenes come ${where}`, withClock(LOOKUP_T0, async () => {
          for (const held of [47, 40]) {
            const { w, page } = await read(held);
            await w.h.kinds.upsert(KIND, came.map(scene));
            const last = Math.ceil(held / PER);
            const all = w.titles();
            for (let n = last + 1; n <= 8; n++) assert.deepEqual(await page(n), { count: held + 25, titles: all.slice((n - 1) * PER, n * PER) }, `${held} held, page ${n}`);
            assert.deepEqual(await page(last + 1, "34"), { count: held + 25, titles: all.slice(last * PER, (last + 1) * PER) }, "another Viewer");
          }
        }));
      }

      it("shows on its last page what came at the end, for no more than reading it again", withClock(LOOKUP_T0, async () => {
        const { w, page } = await read(47);
        const before = w.browses();
        await page(5);
        assert.equal(w.browses() - before, 1);
        await w.h.kinds.upsert(KIND, numbers(25, 100).map(scene));
        assert.deepEqual(await page(5), { count: 72, titles: w.titles().slice(40, 50) });
      }));

      it("counts what is left when Scenes go", withClock(LOOKUP_T0, async () => {
        const { w, page } = await read(47);
        await w.h.kinds.delete(KIND, numbers(12).map((n) => scene(n).id));
        assert.deepEqual(await page(6), { count: 35, titles: [] });
      }));

      it("costs a page that holds Scenes no read more, and one past the end a count", withClock(LOOKUP_T0, async () => {
        const w = await world(numbers(47), { counted });
        const cost: number[] = [];
        for (let n = 1; n <= 6; n++) {
          const before = w.browses();
          await w.page(n, BY_TITLE, "12", filter);
          cost.push(w.browses() - before);
        }
        assert.deepEqual(cost.slice(1), [1, 1, 1, 1, 1]);
      }));
    });
  }
}

it("a list whose Scenes come as it is read has no short page before its end", withClock(LOOKUP_T0, async () => {
  const w = await world(numbers(47));
  for (let n = 1; n <= 3; n++) await w.page(n);
  await w.h.kinds.upsert(KIND, numbers(25).map((n) => scene(n + 1)));
  const sizes: number[] = [];
  for (let n = 4; n <= 8; n++) sizes.push((await w.page(n)).titles.length);
  assert.deepEqual(sizes, [10, 10, 10, 10, 2]);
}));

it("a random order goes on when Scenes come, the ones shown in their places", withClock(LOOKUP_T0, async () => {
  const w = await world(numbers(47));
  const order = { sort: "random_7", direction: "ASC" };
  for (let n = 1; n <= 5; n++) await w.page(n, order);
  await w.h.kinds.upsert(KIND, numbers(25).map((n) => scene(n + 1)));
  const shown: string[] = [];
  for (let n = 5; n <= 8; n++) shown.push(...(await w.page(n, order)).titles);
  assert.equal(shown.length, 32);
  const all: string[] = [];
  for (let n = 1; n <= 8; n++) all.push(...(await w.page(n, order)).titles);
  assert.deepEqual([...all].sort(), w.titles());
  assert.deepEqual(all.slice(40), shown);
}));

describe("A Tag scrolled while ThePornDB is asked for its Scenes", () => {
  const rooftop = { id: 70, uuid: tpdbUuid(70, 4), name: "Rooftop" };
  const TAG = { tags: { value: [`tpdb-${rooftop.uuid}`], modifier: "INCLUDES_ALL" } };
  const install = async () => {
    const w = await world([]);
    // By title in another order than the source's, by date.
    w.tpdb.scenes = Array.from({ length: 95 }, (_, i) => ({ ...tpdbScene(1 + i, new Date(Date.UTC(2026, 10, 30 - i)).toISOString().slice(0, 10), LOOKUP_T0 - 86_400_000), title: `Roof ${String((i * 37) % 95).padStart(2, "0")}`, tags: [rooftop], duration: 1800 }));
    w.tpdb.tags = [rooftop];
    // The Viewer reaches the Tag from a Scene of it.
    await stashGraphQL(w, "FindScenes", SCENES, { filter: { q: "roof 00", page: 1, per_page: PER } });
    mock.timers.setTime(Date.now() + 3_000);
    return w;
  };
  const scroll = async (w: Awaited<ReturnType<typeof install>>, from: number, to: number) => {
    const shown: string[] = [];
    for (let n = from; n <= to; n++) {
      shown.push(...(await w.page(n, BY_TITLE, "12", TAG)).titles);
      mock.timers.setTime(Date.now() + 3_000);
    }
    return shown;
  };

  it("shows every Scene held, each once, when its token is taken off on the way", withClock(LOOKUP_T0, async () => {
    const w = await install();
    const shown = await scroll(w, 1, 4);
    w.h.secrets.delete(THEPORNDB_KEY_SECRET);
    const held = w.titles();
    assert.ok(held.length > 40);
    shown.push(...(await scroll(w, 5, Math.ceil(held.length / PER) + 1)));
    assert.deepEqual([...shown].sort(), held);
    assert.deepEqual(await scroll(w, 1, Math.ceil(held.length / PER)), held, "opened again, the list in its order");
  }));

  it("reads a list never scrolled so as any other, with no token", withClock(LOOKUP_T0, async () => {
    const w = await install();
    w.h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
    await scroll(w, 1, 2);
    w.h.secrets.delete(THEPORNDB_KEY_SECRET);
    const byDate = { sort: "title", direction: "DESC" };
    const got: string[] = [];
    for (let n = 1; n <= Math.ceil(w.titles().length / PER); n++) got.push(...(await w.page(n, byDate, "12", TAG)).titles);
    assert.deepEqual(got, w.titles().reverse());
  }));
});
