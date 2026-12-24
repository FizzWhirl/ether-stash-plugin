// Full-page pagination tests for directory queries when post-fetch filters drop rows.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { META_KEY, TALLY_VERSION } from "../src/stash/counts.ts";
import { findPerformers, findTags } from "../src/stash/directory.ts";
import { answer } from "../src/stash/graphql.ts";
import { thePornDBPerformers } from "../src/stash/theporndb-directory.ts";
import type { DirectoryQuery, StashDB, StashPerformer, StashTag } from "../src/stashdb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import type { TpdbPerformer } from "../src/theporndb/client.ts";
import { FakeThePornDB, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { withClock } from "../src/testing/theporndb-install.ts";

const T0 = Date.parse("2026-12-22T12:00:00Z");
const stashUuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function performer(n: number, over: Partial<StashPerformer> = {}): StashPerformer {
  return {
    id: stashUuid(n),
    name: `Performer ${String(n).padStart(3, "0")}`,
    disambiguation: null,
    aliases: [],
    gender: "FEMALE",
    urls: [],
    birth_date: null,
    death_date: null,
    ethnicity: null,
    country: null,
    eye_color: null,
    hair_color: null,
    height: null,
    cup_size: null,
    band_size: null,
    waist_size: null,
    hip_size: null,
    breast_type: null,
    career_start_year: null,
    career_end_year: null,
    tattoos: null,
    piercings: null,
    images: [],
    scene_count: 5,
    created: new Date(T0 - 1e9 + n * 1000).toISOString(),
    updated: new Date(T0 - 1e9 + n * 1000).toISOString(),
    ...over,
  };
}

function tag(n: number, name: string): StashTag {
  return {
    id: stashUuid(5000 + n),
    name,
    description: null,
    aliases: [],
    created: new Date(T0 - 1e9).toISOString(),
    updated: new Date(T0 - 1e9).toISOString(),
  };
}

function fakeDb(performers: StashPerformer[], tags: StashTag[] = []): StashDB {
  return {
    performers: async (input: DirectoryQuery) => {
      const list = performers.filter((p) => !input.gender || p.gender === input.gender);
      const start = (input.page - 1) * input.per_page;
      return { count: list.length, performers: list.slice(start, start + input.per_page) };
    },
    performer: async (id: string) => performers.find((p) => p.id === id) ?? null,
    tags: async (input: DirectoryQuery) => {
      const start = (input.page - 1) * input.per_page;
      return { count: tags.length, tags: tags.slice(start, start + input.per_page) };
    },
    names: async () => [],
  } as unknown as StashDB;
}

function hostWith(settings: Record<string, unknown>): MemoryHost {
  const host = new MemoryHost();
  (host as unknown as { settings: unknown }).settings = { get: () => settings };
  return host;
}

describe("full-page directory pagination", () => {
  it("fills findPerformers pages on a partial Scope when scene_count === 0 rows are mixed in", async () => {
    const all: StashPerformer[] = [];
    for (let i = 1; i <= 15; i++) {
      all.push(performer(i, { scene_count: i % 3 === 0 ? 0 : 4 }));
    }
    const host = hostWith({ stashdbScope: "recent", recentDays: 30 });
    const db = fakeDb(all);

    const p1 = await findPerformers(host, db, { page: 1, per_page: 4 }, {}, { starred: [] }, ["FEMALE"]);
    const p2 = await findPerformers(host, db, { page: 2, per_page: 4 }, {}, { starred: [] }, ["FEMALE"]);
    const p3 = await findPerformers(host, db, { page: 3, per_page: 4 }, {}, { starred: [] }, ["FEMALE"]);

    assert.equal(p1.performers.length, 4);
    assert.equal(p2.performers.length, 4);
    assert.equal(p3.performers.length, 2);
    assert.equal(p1.count, 10);
    const seen = [...p1.performers, ...p2.performers, ...p3.performers].map((p) => p.id);
    assert.equal(new Set(seen).size, 10, "no duplicates and no skipped performers");
  });

  it("fills findPerformers pages when multiple listGenders filter post-fetch", async () => {
    const genders = ["MALE", "FEMALE", "TRANSGENDER_FEMALE", "NON_BINARY"];
    const all = Array.from({ length: 16 }, (_, i) => performer(i + 1, { gender: genders[i % genders.length]! }));
    const host = hostWith({ stashdbScope: "whole" });
    const db = fakeDb(all);

    const p1 = await findPerformers(host, db, { page: 1, per_page: 3 }, {}, { starred: [] }, ["FEMALE", "TRANSGENDER_FEMALE"]);
    const p2 = await findPerformers(host, db, { page: 2, per_page: 3 }, {}, { starred: [] }, ["FEMALE", "TRANSGENDER_FEMALE"]);
    const p3 = await findPerformers(host, db, { page: 3, per_page: 3 }, {}, { starred: [] }, ["FEMALE", "TRANSGENDER_FEMALE"]);

    assert.equal(p1.performers.length, 3);
    assert.equal(p2.performers.length, 3);
    assert.equal(p3.performers.length, 2);
    assert.equal(p1.count, 8);
    const seen = [...p1.performers, ...p2.performers, ...p3.performers].map((p) => p.id);
    assert.equal(new Set(seen).size, 8);
  });

  it("fills findTags pages when whole Scope hides empty Tags", async () => {
    const tags = Array.from({ length: 10 }, (_, i) => tag(i + 1, `Tag ${i + 1}`));
    const counts: Record<string, number> = {};
    for (let i = 1; i <= 10; i++) {
      if (i % 2 === 1) counts[`Tag ${i}`] = i;
    }
    const host = hostWith({ stashdbScope: "whole" });
    await host.kv.put(
      META_KEY,
      JSON.stringify({
        version: 1,
        live: { scenes: 50, expected: 50, fromStart: true, at: new Date(T0).toISOString(), v: TALLY_VERSION, coverage: 1 },
      }),
    );
    await host.kv.put("counts/live/tags", JSON.stringify(counts));
    const db = fakeDb([], tags);

    const p1 = await findTags(host, db, { page: 1, per_page: 3 });
    const p2 = await findTags(host, db, { page: 2, per_page: 3 });

    assert.deepEqual(p1.tags.map((t) => t.name), ["Tag 1", "Tag 3", "Tag 5"]);
    assert.deepEqual(p2.tags.map((t) => t.name), ["Tag 7", "Tag 9"]);
    assert.equal(p1.count, 5);
  });

  it("fills thePornDBPerformers pages when listGenders filters out rows across pages", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    const rows: TpdbPerformer[] = [];
    for (let i = 1; i <= 35; i++) {
      rows.push({
        id: tpdbUuid(i, 2),
        _id: 100 + i,
        name: `Tpdb ${String(i).padStart(2, "0")}`,
        disambiguation: null,
        aliases: [],
        image: null,
        extras: { gender: i % 2 === 0 ? "Female" : "Male", birthday: null },
      });
    }
    tpdb.performers = rows;
    const host = new MemoryHost();
    host.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
    (host as unknown as { http: unknown }).http = httpOf((req) => tpdb.fetch(req));

    const p1 = await thePornDBPerformers(host, { page: 1, per_page: 10 }, {}, [], ["FEMALE"]);
    const p2 = await thePornDBPerformers(host, { page: 2, per_page: 10 }, {}, [], ["FEMALE"]);

    assert.equal(p1.performers.length, 10);
    assert.equal(p2.performers.length, 7);
    assert.ok(p1.count >= 17, "page 1 reports live estimate before exhausting TPDB");
    assert.equal(p2.count, 17, "page 2 reports exact count once TPDB is exhausted");
    const seen = [...p1.performers, ...p2.performers].map((p) => p.id);
    assert.equal(new Set(seen).size, 17);
  }));

  it("goes on past the most StashDB pages one answer reads, each page full and no row twice", async () => {
    // Every fourth Performer is shown: 1,500 of 6,000, page 60 of 25 the last.
    const all = Array.from({ length: 6000 }, (_, i) => performer(i + 1, { gender: ["FEMALE", "MALE", "MALE", "MALE"][i % 4]! }));
    const host = hostWith({ stashdbScope: "whole" });
    const db = fakeDb(all);
    const seen = new Set<string>();
    for (let page = 1; page <= 60; page++) {
      const got = await findPerformers(host, db, { page, per_page: 25 }, {}, { starred: [] }, ["FEMALE", "TRANSGENDER_FEMALE"]);
      assert.equal(got.performers.length, 25, `page ${page}`);
      for (const p of got.performers) seen.add(p.id);
    }
    assert.equal(seen.size, 1500);
    const past = await findPerformers(host, db, { page: 61, per_page: 25 }, {}, { starred: [] }, ["FEMALE", "TRANSGENDER_FEMALE"]);
    assert.deepEqual([past.performers.length, past.count], [0, 1500]);
  });

  it("reads only the StashDB pages a deep page shows, and answers a jump far down the list", async () => {
    const all = Array.from({ length: 20_000 }, (_, i) => performer(i + 1, { gender: i % 2 ? "MALE" : "FEMALE" }));
    const host = hostWith({ stashdbScope: "whole" });
    const db = fakeDb(all);
    let asked = 0;
    const real = db.performers.bind(db);
    db.performers = (input) => (asked++, real(input));
    const shown = ["FEMALE", "TRANSGENDER_FEMALE"];
    const jump = await findPerformers(host, db, { page: 300, per_page: 25 }, {}, { starred: [] }, shown);
    assert.equal(jump.performers.length, 25);
    assert.ok(asked <= 3, `the jump asked ${asked}`);
    asked = 0;
    const next = await findPerformers(host, db, { page: 301, per_page: 25 }, {}, { starred: [] }, shown);
    assert.equal(next.performers.length, 25);
    assert.ok(asked <= 2, `the page after it asked ${asked}`);
    assert.equal(next.performers.filter((p) => jump.performers.some((j) => j.id === p.id)).length, 0);
  });

  it("shows no Favourite twice when one before it is gone from StashDB", async () => {
    const all = Array.from({ length: 9 }, (_, i) => performer(i + 1));
    const db = fakeDb(all.filter((_, i) => i !== 1));
    const host = hostWith({ stashdbScope: "whole" });
    const mine = { starred: all.map((p) => p.id).reverse() };
    const pages: string[] = [];
    for (let page = 1; page <= 3; page++) pages.push(...(await findPerformers(host, db, { page, per_page: 3 }, { filter_favorites: true }, mine)).performers.map((p) => p.name));
    assert.deepEqual(pages, all.filter((_, i) => i !== 1).map((p) => p.name));
  });

  it("fills a random page, and gives each row once", async () => {
    const all = Array.from({ length: 200 }, (_, i) => performer(i + 1, { gender: i % 2 ? "MALE" : "FEMALE" }));
    const host = hostWith({ stashdbScope: "whole" });
    const shown = ["FEMALE", "TRANSGENDER_FEMALE"];
    const seen: string[] = [];
    for (let page = 1; page <= 4; page++) {
      const got = await findPerformers(host, fakeDb(all), { page, per_page: 25, sort: "random_77" }, {}, { starred: [] }, shown);
      assert.equal(got.performers.length, 25, `page ${page}`);
      seen.push(...got.performers.map((p) => p.id));
    }
    assert.equal(new Set(seen).size, 100);
    const one = await findPerformers(host, fakeDb(all), { page: 1, per_page: 1, sort: "random_5" }, {}, { starred: [] }, shown);
    assert.equal(one.performers.length, 1, "StashFlow's random button");
  });

  it("holds the rated rows to the asked Scene count, and lists every page after them", async () => {
    const all = Array.from({ length: 60 }, (_, i) => performer(i + 1, { scene_count: i % 2 ? 0 : 4 }));
    const host = hostWith({ stashdbScope: "whole" });
    const ratings = { [all[1]!.id]: 100, [all[2]!.id]: 80, [all[40]!.id]: 60 };
    const seen: string[] = [];
    for (let page = 1; page <= 3; page++) {
      const got = await findPerformers(host, fakeDb(all), { page, per_page: 10, sort: "rating", direction: "DESC" }, { scene_count: { value: 0, modifier: "GREATER_THAN" } }, { starred: [], ratings });
      assert.equal(got.performers.length, 10);
      assert.equal(got.count, 30);
      seen.push(...got.performers.map((p) => p.id));
    }
    assert.deepEqual(seen.slice(0, 2), [all[2]!.id, all[40]!.id], "the best rated has no Scenes, so it is left out");
    assert.equal(new Set(seen).size, 30);
  });

  it("finds where the Performers with Scenes begin when those without come first", async () => {
    const db = fakeDb(Array.from({ length: 9000 }, (_, i) => performer(i + 1, { scene_count: i < 8100 ? 0 : 3 })));
    const host = hostWith({ stashdbScope: "recent", recentDays: 30 });
    const seen = new Set<string>();
    for (let page = 1; page <= 36; page++) {
      const got = await findPerformers(host, db, { page, per_page: 25, sort: "scenes_count", direction: "ASC" }, {}, { starred: [] }, ["FEMALE"]);
      assert.equal(got.performers.length, 25, `page ${page}`);
      for (const p of got.performers) seen.add(p.id);
    }
    assert.equal(seen.size, 900);
  });

  /** 102,200 Performers fewest Scenes first, those with a Scene from `begin` on; StashDB takes `ms` an answer. */
  const slowFewest = (ms: number, begin: number) => {
    const db = fakeDb([]);
    const state = { asked: 0, begin, failFrom: Infinity };
    db.performers = async (input) => {
      state.asked++;
      mock.timers.tick(ms);
      if (state.asked >= state.failFrom) throw new Error("no answer");
      const first = (input.page - 1) * input.per_page;
      const n = Math.max(0, Math.min(input.per_page, 102_200 - first));
      return {
        count: 102_200,
        performers: Array.from({ length: n }, (_, i) => first + i).map((at) =>
          performer(at + 1, { scene_count: at < state.begin ? 0 : 1 + Math.floor((at - state.begin) / 1000), gender: (input.gender as string | undefined) ?? (at % 3 ? "FEMALE" : "MALE") }),
        ),
      };
    };
    const host = hostWith({ stashdbScope: "recent", recentDays: 30 });
    /** The names of a page, or what the Viewer is told; and what it asked of StashDB. */
    const page = async (n: number, shown = ["FEMALE"]) => {
      state.asked = 0;
      const got = await findPerformers(host, db, { page: n, per_page: 25, sort: "scenes_count", direction: "ASC" }, {}, { starred: [] }, shown).then(
        (r) => r.performers.map((p) => p.name),
        (e: Error) => e.message,
      );
      return { got, asked: state.asked };
    };
    return { page, state, host, db };
  };
  const named = (from: number, step = 1) => Array.from({ length: 25 }, (_, i) => performer(from + i * step + 1).name);

  it("says a page took too long, and goes on from there when it is asked again", withClock(T0, async () => {
    const { page } = slowFewest(1000, 71_350);
    const first = await page(1);
    assert.match(String(first.got), /took too long to find\. Try again/);
    const again = await page(1);
    assert.deepEqual(again.got, named(71_350));
    assert.ok(first.asked + again.asked <= 13, `asked ${first.asked}, then ${again.asked}`);
    assert.deepEqual((await page(2)).got, named(71_375));
  }));

  it("says so to the app too", withClock(T0, async () => {
    const { host, db } = slowFewest(1000, 71_350);
    const query = "query FindPerformers($filter: FindFilterType) { findPerformers(filter: $filter) { count performers { id } } }";
    const res = await answer(host, { operationName: "FindPerformers", query, variables: { filter: { page: 1, per_page: 25, sort: "scenes_count", direction: "ASC" } } }, { stashdb: db });
    assert.deepEqual(res.errors?.map((e) => e.message), ["This page took too long to find. Try again: the search goes on from where it stopped."]);
  }));

  it("keeps what it worked out when StashDB stops answering", withClock(T0, async () => {
    const { page, state } = slowFewest(100, 71_350);
    state.failFrom = 9;
    assert.equal((await page(1)).got, "no answer");
    state.failFrom = Infinity;
    const again = await page(1);
    assert.deepEqual(again.got, named(71_350));
    assert.ok(again.asked <= 5, `asked ${again.asked}`);
  }));

  it("looks first where the Performers with Scenes began last time", withClock(T0, async () => {
    const { page, state } = slowFewest(100, 71_350);
    await page(1);
    mock.timers.tick(11 * 60_000);
    const later = await page(1);
    assert.deepEqual(later.got, named(71_350));
    assert.ok(later.asked <= 3, `asked ${later.asked}`);
    for (const begin of [71_480, 71_220]) {
      state.begin = begin;
      mock.timers.tick(11 * 60_000);
      const moved = await page(1);
      assert.deepEqual(moved.got, named(begin));
      assert.ok(moved.asked <= 6, `asked ${moved.asked}`);
    }
  }));

  it("finds where they begin with several genders listed too", withClock(T0, async () => {
    const { page } = slowFewest(100, 71_350);
    const { got, asked } = await page(1, ["FEMALE", "TRANSGENDER_FEMALE"]);
    const women = Array.from({ length: 60 }, (_, i) => 71_350 + i).filter((at) => at % 3).slice(0, 25);
    assert.deepEqual(got, women.map((at) => performer(at + 1).name));
    assert.ok(asked <= 13, `asked ${asked}`);
  }));

  it("answers an empty list, not an error, when none has a Scene", withClock(T0, async () => {
    const { page } = slowFewest(100, 102_200);
    assert.deepEqual((await page(1)).got, []);
    assert.deepEqual((await page(1)).got, []);
  }));

  it("says a Studio or Tag page took too long, and lists it in the end", async () => {
    const tags = Array.from({ length: 2500 }, (_, i) => tag(i + 1, `Tag ${i + 1}`));
    const host = hostWith({ stashdbScope: "recent", recentDays: 30 });
    await host.kv.put(META_KEY, JSON.stringify({ version: 1, live: { scenes: 50, expected: 50, fromStart: true, at: new Date(T0).toISOString(), v: TALLY_VERSION, coverage: 1 } }));
    await host.kv.put("counts/live/tags", JSON.stringify({ "Tag 2450": 9 }));
    const ask = () => findTags(host, fakeDb([], tags), { page: 1, per_page: 25, sort: "name" }, { scene_count: { value: 5, modifier: "GREATER_THAN" } });
    await assert.rejects(ask, /took too long to find/);
    await assert.rejects(ask, /took too long to find/);
    const got = await ask();
    assert.deepEqual([got.tags.map((t) => t.name), got.count], [["Tag 2450"], 1]);
  });

  it("puts a random list's part page last, whatever the seed", async () => {
    const db = fakeDb(Array.from({ length: 110 }, (_, i) => performer(i + 1)));
    for (let seed = 1; seed <= 8; seed++) {
      const lengths: number[] = [];
      for (let page = 1; page <= 6; page++) lengths.push((await findPerformers(hostWith({ stashdbScope: "whole" }), db, { page, per_page: 25, sort: `random_${seed}` }, {}, { starred: [] }, ["FEMALE"])).performers.length);
      assert.deepEqual(lengths, [25, 25, 25, 25, 10, 0], `seed ${seed}`);
    }
  });

  it("fills Tags by Scene count under a Scene count filter, and Favourite Tags with empty ones hidden", async () => {
    const tags = Array.from({ length: 60 }, (_, i) => tag(i + 1, `Tag ${i + 1}`));
    const db = { ...fakeDb([], tags), tag: async (id: string) => tags.find((t) => t.id === id) ?? null, tagsNamed: async (names: string[]) => names.map((n) => tags.find((t) => t.name === n) ?? null) } as unknown as StashDB;
    const counted = async (scope: string, counts: Record<string, number>) => {
      const host = hostWith({ stashdbScope: scope });
      await host.kv.put(META_KEY, JSON.stringify({ version: 1, live: { scenes: 50, expected: 50, fromStart: true, at: new Date(T0).toISOString(), v: TALLY_VERSION, coverage: 1 } }));
      await host.kv.put("counts/live/tags", JSON.stringify(counts));
      return host;
    };
    const some = await counted("recent", Object.fromEntries(tags.map((t, i) => [t.name, i < 30 ? 50 : 2])));
    const whole = await counted("whole", Object.fromEntries(tags.slice(0, 30).map((t) => [t.name, 3])));
    for (const [page, length] of [[1, 25], [2, 5]] as const) {
      const few = await findTags(some, db, { page, per_page: 25, sort: "scenes_count", direction: "DESC" }, { scene_count: { value: 5, modifier: "LESS_THAN" } });
      assert.equal(few.tags.length, length);
      const mine = await findTags(whole, db, { page, per_page: 25 }, { favorite: true }, { starred: tags.map((t) => t.id) });
      assert.deepEqual([mine.tags.length, mine.count], [length, 30]);
    }
  });

  it("lists every rated Performer under a filter, past the most it reads by id", async () => {
    const all = Array.from({ length: 600 }, (_, i) => performer(i + 1));
    const host = hostWith({ stashdbScope: "whole" });
    const mine = { starred: [], ratings: Object.fromEntries(all.map((p) => [p.id, 50])) };
    const seen = new Set<string>();
    for (let page = 1; page <= 6; page++)
      for (const p of (await findPerformers(host, fakeDb(all), { page, per_page: 100, sort: "rating", direction: "DESC" }, { scene_count: { value: 0, modifier: "GREATER_THAN" } }, mine)).performers) seen.add(p.id);
    assert.equal(seen.size, 600);
  });
});
