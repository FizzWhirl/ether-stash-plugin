// A library Rule and StashFlow's Scene counts (live 2026-12-01, add-on b2b6547 on Ether v0.3.28).
//
// Live had one Owner Rule (hide when `oldestFemale` is `<40`): Ether's own total of what the Viewer
// can see was 167,427 of 993,703 Scenes. StashFlow's count was 993,703 sorted by the number of
// Performers or Tags, 16,120 by date (page 1,000 empty), 167,427 by Performer age. The lists were
// walked (hiding is on: every list leaves out `localFile` "no", so none is Ether's plain browse),
// and a walked list's count and positions are remembered under the library's stamp
// (`libraryOf`: Ether's total and the catalogue's last run), which each instance holds for a
// minute and which knows nothing of Rules. The stamps of live's remembered lists
// (`stash/walk/*`) show the count sorts and the date list answered under "993703|…" and the age
// sorts under "167427|…"; after the Rule was removed the date list said 16,120 again.
//
// The browse double applies a Viewer's Rule as Ether does, inside every browse and total
// (`EtherBrowse.rule`), while the Scene counts (the catalogue job's, written with `kinds.items`,
// which applies no Rules) hold every Scene.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { Host, KindBrowseQuery } from "../src/host.ts";
import { answer } from "../src/stash/graphql.ts";
import { walkFromForTest } from "../src/stash/paging.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { costHost, costLibrary } from "../src/testing/search-cost.ts";

const SIZE = 6_000;
const PER_PAGE = 40;

describe("Scene counts when a library Rule changes what the Viewer can see", () => {
  const lib = costLibrary(SIZE);
  const shown = lib.items.filter((_, n) => n % 6 === 0);
  let realNow: () => number;
  let later = 0;

  beforeEach(() => {
    // Lists above 2% of the library are walked, as above 20,000 of the live ~990,000.
    walkFromForTest(SIZE * 0.02);
    realNow = Date.now;
    later = 0;
    Date.now = () => realNow() + later;
  });
  afterEach(() => {
    walkFromForTest(undefined);
    Date.now = realNow;
  });

  /**
   * One instance (its memory kept between requests). Ether answers each Viewer with or without the
   * Rule (`ruled`), from `items` (the library; the Scene counts are always written from all of it).
   */
  async function instance(items = lib.items) {
    const h = await costHost(lib);
    // Hiding is on, as on live: every list leaves out `localFile` "no" (`local/hidden.ts`).
    await h.base.kv.put("local/hidden", "c2vjrk");
    const ether = etherBrowse(items);
    const visible = new Set(shown);
    const ruled = new Set<string>();
    const browses: KindBrowseQuery[] = [];
    // The `kinds` service is one object per instance (`libraryOf` and positions are held by it).
    const kinds: Record<string, unknown> = {};
    const find = async (filter: Record<string, unknown>, viewer = "v1", q?: string) => {
      const host = h.request() as unknown as Record<string, unknown>;
      ether.rule = ruled.has(viewer) ? (i) => visible.has(i) : undefined;
      Object.assign(kinds, host.kinds as object, { browse: (k: string, b: KindBrowseQuery) => (browses.push(b), ether.browse(k, b)) });
      host.kinds = kinds;
      const variables = { filter: { per_page: PER_PAGE, ...(q ? { q } : {}), ...filter }, scene_filter: {} };
      const r = (await answer(host as unknown as Host, { operationName: "FindScenes", variables }, { stashdb: h.db, viewer })) as {
        data?: { findScenes: { count: number; scenes: unknown[] } };
        errors?: unknown;
      };
      assert.ok(!r.errors, JSON.stringify(r.errors));
      return { count: r.data!.findScenes.count, scenes: r.data!.findScenes.scenes.length };
    };
    return {
      find,
      browses,
      saveRule: (viewer = "v1") => ruled.add(viewer),
      removeRule: (viewer = "v1") => ruled.delete(viewer),
    };
  }

  for (const sort of ["performer_count", "tag_count", "date"]) {
    it(`${sort}: the count right after a Rule is saved is what the Viewer can see`, async () => {
      const live = await instance();
      for (const page of [1, 2, 3]) await live.find({ sort, direction: "DESC", page });
      live.saveRule();
      // Asked again within the minute the instance holds the library for.
      const { count } = await live.find({ sort, direction: "DESC", page: 1 });
      assert.equal(count, shown.length, `counted ${count}: the library as it was before the Rule (${SIZE})`);
    });
  }

  it("date: an end a walk met while a Rule was new is not the count once the Rule is gone", async () => {
    const live = await instance();
    for (const page of [1, 2, 3, 20]) await live.find({ sort: "date", direction: "DESC", page });
    live.saveRule();
    // Paging on within the minute: the walk meets the end of what the Rule leaves.
    await live.find({ sort: "date", direction: "DESC", page: 100 });
    live.removeRule();
    // Well past the minute: the instance reads the library again, the same size as before.
    later = 10 * 60_000;
    const first = await live.find({ sort: "date", direction: "DESC", page: 1 });
    assert.equal(first.count, SIZE, `counted ${first.count} with no Rule: the end met under the Rule, kept as the list's count`);
    // And no sort at all lists the same (newest first).
    const unsorted = await live.find({ page: 1 });
    assert.equal(unsorted.count, SIZE, `no sort counted ${unsorted.count}`);
  });

  it("a Viewer whose Rule hides Scenes is counted by what that Viewer can see, beside one with none", async () => {
    const live = await instance();
    live.saveRule("v2");
    for (const page of [1, 2]) await live.find({ sort: "performer_count", direction: "DESC", page }, "v1");
    // The other Viewer, on the same instance within the minute.
    const theirs = await live.find({ sort: "performer_count", direction: "DESC", page: 1 }, "v2");
    assert.equal(theirs.count, shown.length, `counted ${theirs.count}: the other Viewer's library`);
    const mine = await live.find({ sort: "performer_count", direction: "DESC", page: 1 }, "v1");
    assert.equal(mine.count, SIZE);
  });

  it("no Rule: a walk's end far below its estimate is checked with Ether once, and kept", async () => {
    // The Scene counts hold every red-haired Scene; Ether's library has a quarter of them (counts
    // written before most were changed): "redhead" is estimated four times too high.
    let red = 0;
    const fewer = lib.items.map((i) => ((i.fields?.hair as string[]).includes("Red") && red++ % 4 !== 0 ? { ...i, fields: { ...i.fields, hair: ["Black"] } } : i));
    const reds = fewer.filter((i) => (i.fields?.hair as string[]).includes("Red")).length;
    assert.ok(reds * 3 < red, `${reds} of ${red}`);
    const live = await instance(fewer);
    const listed: number[] = [];
    let last = 0;
    for (let page = 1; ; page++) {
      const got = await live.find({ sort: "date", direction: "DESC", page }, "v1", "redhead");
      listed.push(got.scenes);
      last = got.count;
      if (got.scenes < PER_PAGE) break;
    }
    assert.equal(last, reds, "the count at the end is what the list holds");
    assert.equal(listed.reduce((a, b) => a + b, 0), reds);
    // (The hidden Scenes the list would hold are counted beside, by their mark.)
    const checks = () => live.browses.filter((b) => b.total === "exact" && b.limit === 1 && !b.allFacets?.localFile && Object.keys({ ...b.facets, ...b.allFacets }).length > 0).length;
    assert.equal(checks(), 1, "one count asked of Ether, at the end");
    // The last page again: the end is held, not checked again.
    const again = await live.find({ sort: "date", direction: "DESC", page: listed.length }, "v1", "redhead");
    assert.equal(again.count, reds);
    assert.equal(checks(), 1);
  });

  it("date: a list walked to its end within the minute after a Rule is not kept as the count", async () => {
    const live = await instance();
    // The instance reads the library (another list), then the Rule is saved.
    await live.find({ sort: "performer_count", direction: "DESC", page: 1 });
    live.saveRule();
    for (let page = 1; (await live.find({ sort: "date", direction: "DESC", page })).scenes === PER_PAGE; page++);
    live.removeRule();
    later = 10 * 60_000;
    const { count } = await live.find({ sort: "date", direction: "DESC", page: 1 });
    assert.equal(count, SIZE, `counted ${count} with no Rule`);
  });
});
