// Both keys: a search opened again, or a page of it asked again at once, leaves out no Scene (#208).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { KindItemInput } from "../src/host.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { before, later, listedOn, ROOFTOP, T0, type Listed, type World } from "../src/testing/both-sources.ts";
import { askPage, goesDown, PAGE_SIZE, up, type Row } from "../src/testing/list-walks.ts";
import { withClock } from "../src/testing/theporndb-install.ts";

/** Up to `most` pages scrolled as StashFlow does, each one not found yet asked for again. */
async function opened(w: World, q: string, most: number): Promise<Row[]> {
  const shown: Row[] = [];
  for (let page = 1, asked = 0; page <= most && asked < 5 * most; asked++) {
    const got = await askPage(w, page, { q });
    later(got.code ? 1_500 : 2_600);
    if (got.code) continue;
    shown.push(...got.scenes);
    if (got.scenes.length < PAGE_SIZE) break;
    page++;
  }
  later(20_000);
  return shown;
}

const mixed = () =>
  listedOn([
    ...Array.from({ length: 300 }, (_, i): Listed => ({ title: `Rooftop Light Stash ${i}`, date: before(i * 9), on: "stashdb", studio: 1 + (i % 9), tagged: i % 3 !== 0 })),
    ...Array.from({ length: 700 }, (_, i): Listed => ({ title: `Rooftop Light ${i}`, date: before(Math.floor(i / 2)), on: "theporndb", studio: 401 + (i % 60), tagged: i % 3 !== 0 })),
  ]);

describe("both keys: a search opened again", () => {
  it("shows the Scenes it showed before, though the Catalogue has come to hold more", withClock(T0, async () => {
    const w = mixed();
    let last = await opened(w, "rooftop light", 6);
    assert.equal(last.length, 6 * PAGE_SIZE);
    for (const time of ["second", "third"]) {
      const now = await opened(w, "rooftop light", 6);
      const [ids, down] = [new Set(now.map((s) => s.id)), now.at(-1)!.date];
      assert.deepEqual(last.filter((s) => s.date > down && !ids.has(s.id)), [], `the ${time} time it leaves out Scenes`);
      last = now;
    }
  }));

  it("lists the Scenes only its words find beside more than 1,000 of the Tag they name", withClock(T0, async () => {
    const w = listedOn([{ title: "Stash", date: before(3_000), on: "stashdb", studio: 1, tagged: true }]);
    w.db.tagAliases = { [ROOFTOP.name]: ["Harbour Light"] };
    const held = (n: number, title: string, tags: string[], day: number): KindItemInput => ({ id: `7b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`, title, level: "scene", playable: true, released: Date.parse(before(day)) / 1000, fields: { tags, genders: ["Female"] } });
    await w.h.kinds.upsert(KIND, Array.from({ length: 1_100 }, (_, i) => held(i, `Stash ${i}`, [ROOFTOP.name], i)));
    await w.h.kinds.upsert(KIND, Array.from({ length: 60 }, (_, i) => held(5_000 + i, `Harbour Light ${i}`, [], 2 * i)));
    for (const time of ["first", "second"]) {
      const shown = await opened(w, "harbour light", 5);
      assert.equal(shown.filter((s) => s.title.startsWith("Harbour Light")).length, 60, `the ${time} time`);
      assert.deepEqual(shown.map((s) => s.date), shown.map((s) => s.date).sort().reverse(), "newest first");
    }
  }));
});

it("keeps ThePornDB in a scroll when a page it did not answer for is asked again at once", withClock(T0, async () => {
  const w = mixed();
  assert.equal((await askPage(w, 1, { q: "rooftop light" })).code, undefined);
  later(2_600);
  const { stashdbMs, theporndbMs } = w;
  goesDown(w, "theporndb", "time");
  assert.equal((await askPage(w, 2, { q: "rooftop light" })).code, "PAGE_NOT_FOUND_YET");
  up(w, stashdbMs, theporndbMs);
  later(1_500);
  const got = await askPage(w, 2, { q: "rooftop light" });
  assert.equal(got.scenes.length, PAGE_SIZE);
  assert.ok(got.scenes.some((s) => s.id.startsWith("tpdb-")), "ThePornDB's are on it");
}));
