// Full-page pagination tests for directory queries when post-fetch filters drop rows.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { META_KEY, TALLY_VERSION } from "../src/stash/counts.ts";
import { findPerformers, findTags } from "../src/stash/directory.ts";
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
});
