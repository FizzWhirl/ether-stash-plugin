// Lists of both sources scrolled to their end over random worlds (`src/testing/list-walks.ts`, #208). `WALKS=<from>-<to>`
// walks those seeds instead; `WALK_PAGES=1` prints each page.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { before, later, listedOn, ROOFTOP, T0, type World } from "../src/testing/both-sources.ts";
import { askPage, DOWN, goesDown, OUTAGES, PAGE_SIZE, up, walked, WALKS } from "../src/testing/list-walks.ts";
import { withClock } from "../src/testing/theporndb-install.ts";

const [from = 0, to = 6] = (process.env.WALKS ?? "").split("-").filter(Boolean).map(Number);

describe("both keys: a list scrolled to its end, whatever its sources do meanwhile", () => {
  for (const kind of WALKS) {
    it(`shows each Scene of a list once, in its place, and ends where it does: ${kind}`, async () => {
      const wrong: string[] = [];
      const cost = { walks: 0, pages: 0, notYet: 0, opened: 0, wentBack: 0, parted: 0, later: 0, stashdb: 0, most: 0 };
      for (let seed = from; seed < to; seed++) {
        const { faults, pages, notYet, opened, wentBack, parted, said } = await walked(kind, seed);
        if (faults.length > 0) wrong.push(`${said}: ${faults.join(", ")}`);
        const asking = pages.slice(1).filter((p) => p.stashdb > 0);
        cost.walks++;
        cost.pages += pages.length;
        cost.notYet += notYet;
        cost.opened += opened;
        cost.wentBack += Number(wentBack);
        cost.parted += Number(parted);
        cost.later += asking.length;
        cost.stashdb += asking.reduce((n, p) => n + p.stashdb, 0);
        cost.most = Math.max(cost.most, ...asking.map((p) => p.stashdb));
      }
      if (process.env.WALKS) console.log(kind, JSON.stringify(cost));
      assert.deepEqual(wrong, []);
    });

    it(`shows every Scene of the source that answers while the other does not, and all once it does: ${kind}`, async () => {
      const wrong: string[] = [];
      const cost = { walks: 0, pages: 0, notYet: 0, parted: 0 };
      for (let seed = from; seed < (process.env.WALKS ? to : 1); seed++) {
        for (const outage of OUTAGES) {
          const { faults, pages, notYet, parted, said } = await walked(kind, seed, outage);
          if (faults.length > 0) wrong.push(`${said}: ${faults.join(", ")}`);
          cost.walks++;
          cost.pages += pages.length;
          cost.notYet += notYet;
          cost.parted += Number(parted);
        }
      }
      if (process.env.WALKS) console.log("down", kind, JSON.stringify(cost));
      assert.deepEqual(wrong, []);
    });
  }
});

describe("both keys: a Tag's list with ThePornDB down for long", () => {
  const TAGGED = { tags: { value: [ROOFTOP.id], modifier: "INCLUDES_ALL", depth: 0 } };
  const world = () =>
    listedOn([
      ...Array.from({ length: 300 }, (_, i) => ({ title: `Stash ${i}`, date: before(i), on: "stashdb" as const, studio: 1 + (i % 9), tagged: true })),
      ...Array.from({ length: 200 }, (_, i) => ({ title: `Porn ${i}`, date: before(i), on: "theporndb" as const, studio: 1 + (i % 9), tagged: true })),
    ]);

  /** Asks page by page until one is not full, ThePornDB down before `from` is asked: the Scenes shown, and the asks that were not found yet. */
  async function scrolled(w: World, from = Infinity, how: (typeof DOWN)[number] = "time") {
    const shown: string[] = [];
    let notYet = 0;
    for (let page = 1, asks = 0; asks < 41; asks++, later(3_000)) {
      if (page >= from) goesDown(w, "theporndb", how);
      const got = await askPage(w, page, {}, TAGGED);
      if (got.code) {
        notYet++;
        continue;
      }
      shown.push(...got.scenes.map((s) => s.title));
      if (got.scenes.length < PAGE_SIZE) break;
      page++;
    }
    assert.equal(new Set(shown).size, shown.length, "none twice");
    return { stash: shown.filter((t) => t.startsWith("Stash")).length, porn: shown.filter((t) => t.startsWith("Porn")).length, notYet };
  }

  for (const how of DOWN) {
    for (const from of [1, 2, 4]) {
      it(`shows all of StashDB's, ThePornDB answering ${how === "time" ? "nothing" : how} from page ${from}`, withClock(T0, async () => {
        const w = world();
        const got = await scrolled(w, from, how);
        if (process.env.WALKS) console.log("table", how, from, JSON.stringify(got));
        assert.equal(got.stash, 300);
        assert.ok(got.notYet <= 3, `${got.notYet} asks not found yet`);
        for (const wait of [10 * 60_000, 26 * 3_600_000]) {
          later(wait);
          assert.equal((await scrolled(w, 1, how)).stash, 300, "opened again, still down");
        }
        up(w);
        later(26 * 3_600_000);
        assert.deepEqual(await scrolled(w), { stash: 300, porn: 200, notYet: 0 }, "opened again, answering");
      }));
    }
  }
});
