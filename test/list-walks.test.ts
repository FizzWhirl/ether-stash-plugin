// Lists of both sources scrolled to their end over random worlds (`src/testing/list-walks.ts`, #208). `WALKS=<from>-<to>`
// walks those seeds instead; `WALK_PAGES=1` prints each page.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { walked, WALKS } from "../src/testing/list-walks.ts";

const [from = 0, to = 6] = (process.env.WALKS ?? "").split("-").filter(Boolean).map(Number);

describe("both keys: a list scrolled to its end, whatever its sources do meanwhile", () => {
  for (const kind of WALKS) {
    it(`shows each Scene of a list once, in its place, and ends where it does: ${kind}`, async () => {
      const wrong: string[] = [];
      const cost = { walks: 0, pages: 0, notYet: 0, opened: 0, wentBack: 0, later: 0, stashdb: 0, most: 0 };
      for (let seed = from; seed < to; seed++) {
        const { faults, pages, notYet, opened, wentBack, said } = await walked(kind, seed);
        if (faults.length > 0) wrong.push(`${said}: ${faults.join(", ")}`);
        const asking = pages.slice(1).filter((p) => p.stashdb > 0);
        cost.walks++;
        cost.pages += pages.length;
        cost.notYet += notYet;
        cost.opened += opened;
        cost.wentBack += Number(wentBack);
        cost.later += asking.length;
        cost.stashdb += asking.reduce((n, p) => n + p.stashdb, 0);
        cost.most = Math.max(cost.most, ...asking.map((p) => p.stashdb));
      }
      if (process.env.WALKS) console.log(kind, JSON.stringify(cost));
      assert.deepEqual(wrong, []);
    });
  }
});
