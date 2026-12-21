// Job A (docs/stashdb-scopes): Performer search across sources.
// - On non-whole StashDB Scopes (recent, fromYear), StashDB Performers with scene_count > 0 are
//   shown and searchable even when no Scene of theirs is held yet (marked inLibrary: "no" / in
//   performers/hidden); only scene_count === 0 is hidden (unless scene_count is asked explicitly).
// - On the whole Scope, existing inLibrary: "no" / performers/hidden hiding stays unchanged.
// - On non-whole Scopes, Background work does not run the full presence check that hides Performers.
// - With both StashDB and ThePornDB keys saved, a name search returns StashDB Performers first,
//   then deduplicated ThePornDB-only Performers within the viewer request deadline, and opening
//   one via FindPerformer resolves their details and remembers their name and numeric id.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PERFORMER_KIND, PERFORMERS_STATE_KEY, performersStep, performersWanted, performerToItem, readPerformersState } from "../src/catalogue/performers.ts";
import { HIDDEN_KEY } from "../src/catalogue/performer-presence.ts";
import { handle } from "../src/plugin.ts";
import { META_KEY, TALLY_VERSION } from "../src/stash/counts.ts";
import { answer } from "../src/stash/graphql.ts";
import { StashDBError, type DirectoryQuery, type StashDB, type StashPerformer, type StashStudio, type StashTag } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { PACE_KEY, type TpdbPerformer } from "../src/theporndb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { thePornDBNames } from "../src/theporndb/names.ts";
import { writePair } from "../src/theporndb/performer-pair-store.ts";
import { kvIds } from "../src/theporndb/source.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeThePornDB, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { STASH_GRAPHQL, withClock } from "../src/testing/theporndb-install.ts";

const T0 = Date.parse("2026-12-20T12:00:00Z");

const stashUuid = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;

function stashPerformer(n: number, over: Partial<StashPerformer> = {}): StashPerformer {
  return {
    id: stashUuid(n),
    name: `Stash Performer ${n}`,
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
    scene_count: 10,
    created: new Date(T0 - 1e9 + n * 1000).toISOString(),
    updated: new Date(T0 - 1e9 + n * 1000).toISOString(),
    ...over,
  };
}

function tpdbPerformer(n: number, name: string, extra: Partial<TpdbPerformer> = {}): TpdbPerformer {
  return {
    id: tpdbUuid(n, 2),
    _id: 500 + n,
    name,
    disambiguation: null,
    aliases: [],
    image: `https://thumb.theporndb.net/performers/${n}.jpg`,
    extras: { gender: "Female", birthday: null },
    ...extra,
  };
}

function fakeStashDB(
  all: StashPerformer[],
  opts: { studios?: StashStudio[]; tags?: StashTag[]; failPerformers?: StashDBError } = {},
): StashDB & { asked: DirectoryQuery[]; performersList: StashPerformer[] } {
  const asked: DirectoryQuery[] = [];
  const performersList = [...all];
  return {
    asked,
    performersList,
    performers: async (input: DirectoryQuery) => {
      asked.push(input);
      if (opts.failPerformers) throw opts.failPerformers;
      const byNames = typeof input.names === "string" ? input.names.toLowerCase() : "";
      const byName = typeof input.name === "string" ? input.name.toLowerCase() : "";
      let list = performersList.filter(
        (p) =>
          (!input.gender || p.gender === input.gender) &&
          (!byNames || [p.name, ...p.aliases].some((n) => n.toLowerCase().includes(byNames))) &&
          (!byName || p.name.toLowerCase().includes(byName)),
      );
      if (input.sort === "NAME") list = [...list].sort((a, b) => a.name.localeCompare(b.name));
      if (input.direction === "DESC") list.reverse();
      const start = (input.page - 1) * input.per_page;
      return { count: list.length, performers: list.slice(start, start + input.per_page) };
    },
    performer: async (id: string) => performersList.find((p) => p.id === id) ?? null,
    studio: async (id: string) => (opts.studios ?? []).find((s) => s.id === id) ?? null,
    tags: async (input: DirectoryQuery) => {
      const tags = opts.tags ?? [];
      const start = (input.page - 1) * input.per_page;
      return { count: tags.length, tags: tags.slice(start, start + input.per_page) };
    },
    names: async () => [],
  } as unknown as StashDB & { asked: DirectoryQuery[]; performersList: StashPerformer[] };
}

async function setupHost(opts: {
  settings: Record<string, unknown>;
  stashPerformers: StashPerformer[];
  hiddenIds?: string[];
  importCatalogue?: boolean;
  tpdb?: FakeThePornDB;
}) {
  const host = new MemoryHost();
  host.secrets.set(API_KEY_SECRET, "stashdb-key");
  if (opts.tpdb) {
    host.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
    (host as unknown as { http: unknown }).http = httpOf((req) => {
      if (req.url.startsWith("https://api.theporndb.net/")) return opts.tpdb!.fetch(req);
      return { status: 404, headers: {}, body: "" };
    });
  }
  const settings = opts.importCatalogue || opts.hiddenIds?.length ? { importPerformers: true, ...opts.settings } : opts.settings;
  (host as unknown as { settings: unknown }).settings = { get: () => settings };
  const db = fakeStashDB(opts.stashPerformers);
  if (opts.importCatalogue) {
    let step;
    do step = await performersStep(host, T0, db, 0);
    while (!step.done);
    db.asked.length = 0;
    await host.kv.put(PERFORMERS_STATE_KEY, JSON.stringify({ ...(await readPerformersState(host))!, presenceAt: T0 }));
    if (opts.hiddenIds?.length) {
      const hidden = new Set(opts.hiddenIds);
      host.kinds!.upsert(PERFORMER_KIND, opts.stashPerformers.map((p) => performerToItem(p, hidden)));
      await host.kv.put(HIDDEN_KEY, JSON.stringify(opts.hiddenIds));
    }
    const eb = etherBrowse(host.storedItems(PERFORMER_KIND));
    const kinds = host.kinds!;
    (host as unknown as Record<string, unknown>).kinds = {
      ...kinds,
      browse: (kind: string, q: Record<string, unknown>) => {
        (host.kinds as unknown as { lastQuery?: Record<string, unknown> }).lastQuery = q;
        return eb.browse(kind, q as never);
      },
    };
  } else if (opts.hiddenIds?.length) {
    await host.kv.put(HIDDEN_KEY, JSON.stringify(opts.hiddenIds));
  }
  return { host, db };
}

const FIND_PERFORMERS_Q = `query FindPerformers($filter: FindFilterType, $performer_filter: PerformerFilterType) {
  findPerformers(filter: $filter, performer_filter: $performer_filter) {
    count
    performers { id name alias_list gender birthdate image_path favorite scene_count created_at }
  }
}`;

const FIND_PERFORMER_Q = `query FindPerformer($id: ID!) {
  findPerformer(id: $id) { id name alias_list gender birthdate image_path favorite scene_count created_at }
}`;

const FIND_STUDIO_Q = `query FindStudio($id: ID!) {
  findStudio(id: $id) { id name scene_count }
}`;

const FIND_TAGS_Q = `query FindTags($filter: FindFilterType) {
  findTags(filter: $filter) { count tags { id name scene_count } }
}`;

function stashStudio(n: number, name: string): StashStudio {
  return {
    id: stashUuid(1000 + n),
    name,
    urls: [],
    images: [],
    performers: { count: 0 },
    parent: null,
    sub_studios: { studios: [] },
    created: new Date(T0 - 1e9).toISOString(),
    updated: new Date(T0 - 1e9).toISOString(),
  };
}

function stashTag(n: number, name: string): StashTag {
  return {
    id: stashUuid(2000 + n),
    name,
    description: null,
    aliases: [],
    created: new Date(T0 - 1e9).toISOString(),
    updated: new Date(T0 - 1e9).toISOString(),
  };
}

async function seedTagCounts(host: MemoryHost, counts: Record<string, number>) {
  await host.kv.put(
    META_KEY,
    JSON.stringify({
      version: 1,
      live: { scenes: 100, expected: 100, fromStart: true, at: new Date(T0).toISOString(), v: TALLY_VERSION, coverage: 1 },
    }),
  );
  await host.kv.put("counts/live/tags", JSON.stringify(counts));
}

async function find(host: MemoryHost, db: StashDB, variables: Record<string, unknown>, answerBy?: number) {
  const res = (await answer(host, { operationName: "FindPerformers", query: FIND_PERFORMERS_Q, variables }, { stashdb: db, names: async () => [], ...(answerBy !== undefined ? { answerBy } : {}) })) as {
    data?: { findPerformers: { count: number; performers: Record<string, unknown>[] } };
    errors?: { message: string }[];
  };
  assert.equal(res.errors, undefined, JSON.stringify(res.errors));
  return res.data!.findPerformers;
}

describe("non-whole StashDB Scopes stop hiding Performers with no held Scene", () => {
  for (const [label, scope] of [
    ["recent", { stashdbScope: "recent", recentDays: 30 }],
    ["fromYear", { stashdbScope: "fromYear", importFromYear: 2025 }],
  ] as const) {
    it(`${label}: Performer catalogue shows Performers marked inLibrary: "no" when scene_count > 0, hides scene_count === 0`, async () => {
      const held = stashPerformer(1, { name: "Alpha Held", scene_count: 5 });
      const unheld = stashPerformer(2, { name: "Beta Unheld", scene_count: 42, aliases: ["Betsey"] });
      const empty = stashPerformer(3, { name: "Gamma Empty", scene_count: 0 });
      const { host, db } = await setupHost({
        settings: { ...scope, listGenders: ["FEMALE"] },
        stashPerformers: [held, unheld, empty],
        hiddenIds: [unheld.id, empty.id],
        importCatalogue: true,
      });

      const browsed = await find(host, db, { filter: { page: 1, per_page: 25, sort: "name" } });
      assert.deepEqual(browsed.performers.map((p) => p.name), ["Alpha Held", "Beta Unheld"]);
      assert.equal(browsed.count, 2);
      assert.equal(db.asked.length, 0);

      const askedBefore = db.asked.length;
      const byQ = await find(host, db, { filter: { q: "beta", page: 1, per_page: 25 } });
      assert.deepEqual(byQ.performers.map((p) => p.name), ["Beta Unheld"]);
      assert.equal(db.asked.length, askedBefore + 1);

      const byName = await find(host, db, { filter: { page: 1, per_page: 25 }, performer_filter: { name: { value: "beta", modifier: "INCLUDES" } } });
      assert.deepEqual(byName.performers.map((p) => p.name), ["Beta Unheld"]);
      assert.equal(db.asked.length, askedBefore + 2);

      const byAlias = await find(host, db, { filter: { page: 1, per_page: 25 }, performer_filter: { aliases: { value: "betsey", modifier: "INCLUDES" } } });
      assert.deepEqual(byAlias.performers.map((p) => p.name), ["Beta Unheld"]);
      assert.equal(db.asked.length, askedBefore + 3);

      const askedZero = await find(host, db, { filter: { page: 1, per_page: 25 }, performer_filter: { scene_count: { value: 0, modifier: "EQUALS" } } });
      assert.deepEqual(askedZero.performers.map((p) => p.name), ["Gamma Empty"]);
      assert.equal(db.asked.length, askedBefore + 3, "explicit scene_count stays on Performer catalogue");
    });

    it(`${label}: name searches query StashDB live first even when performersReady is true`, async () => {
      const held = stashPerformer(1, { name: "Alpha Held", scene_count: 5 });
      const { host, db } = await setupHost({
        settings: { ...scope, listGenders: ["FEMALE"] },
        stashPerformers: [held],
        importCatalogue: true,
      });
      // Added to StashDB after the Performer catalogue import — not in Ether's performer kind.
      const fresh = stashPerformer(99, { name: "Delta Fresh", scene_count: 7, aliases: ["Delfy"] });
      db.performersList.push(fresh);

      const byQ = await find(host, db, { filter: { q: "delta", page: 1, per_page: 25 } });
      assert.deepEqual(byQ.performers.map((p) => p.name), ["Delta Fresh"]);
      assert.equal(db.asked.length, 1);

      const byName = await find(host, db, { filter: { page: 1, per_page: 25 }, performer_filter: { name: { value: "delta", modifier: "INCLUDES" } } });
      assert.deepEqual(byName.performers.map((p) => p.name), ["Delta Fresh"]);
      assert.equal(db.asked.length, 2);

      const byAlias = await find(host, db, { filter: { page: 1, per_page: 25 }, performer_filter: { aliases: { value: "delfy", modifier: "INCLUDES" } } });
      assert.deepEqual(byAlias.performers.map((p) => p.name), ["Delta Fresh"]);
      assert.equal(db.asked.length, 3);
    });

    it(`${label}: StashDB-ignored filter or sort on a name search still uses Performer catalogue`, async () => {
      const blonde = stashPerformer(1, { name: "Alpha Blonde", hair_color: "BLONDE", height: 165, scene_count: 5 });
      const { host, db } = await setupHost({
        settings: { ...scope, listGenders: ["FEMALE"] },
        stashPerformers: [blonde],
        importCatalogue: true,
      });

      await find(host, db, { filter: { q: "alpha", page: 1, per_page: 25 }, performer_filter: { hair_color: { value: "Blonde", modifier: "EQUALS" } } });
      assert.equal(db.asked.length, 0);
      let lastBrowse = (host.kinds as unknown as { lastQuery?: Record<string, unknown> }).lastQuery;
      assert.equal((lastBrowse?.excludeFacets as Record<string, unknown> | undefined)?.inLibrary, undefined);
      assert.deepEqual((lastBrowse?.facets as Record<string, unknown> | undefined)?.sceneCount, ["1..1000000"]);

      await find(host, db, { filter: { q: "alpha", page: 1, per_page: 25, sort: "height" } });
      assert.equal(db.asked.length, 0);
      lastBrowse = (host.kinds as unknown as { lastQuery?: Record<string, unknown> }).lastQuery;
      assert.equal((lastBrowse?.excludeFacets as Record<string, unknown> | undefined)?.inLibrary, undefined);
      assert.deepEqual((lastBrowse?.facets as Record<string, unknown> | undefined)?.sceneCount, ["1..1000000"]);
    });

    it(`${label}: falls back to Performer catalogue when live StashDB throws StashDBError`, async () => {
      const held = stashPerformer(1, { name: "Alpha Held", scene_count: 5 });
      const { host } = await setupHost({
        settings: { ...scope, listGenders: ["FEMALE"] },
        stashPerformers: [held],
        importCatalogue: true,
      });
      const failingDb = fakeStashDB([held], { failPerformers: new StashDBError("unreachable", "network down") });

      const res = await find(host, failingDb, { filter: { q: "alpha", page: 1, per_page: 25 } });
      assert.equal(failingDb.asked.length, 1);
      assert.deepEqual(res.performers.map((p) => p.name), ["Alpha Held"]);
    });

    it(`${label}: FindPerformer and FindStudio leave StashDB lookup asks`, async () => {
      const p = stashPerformer(10, { name: "Asked Performer" });
      const s = stashStudio(1, "Asked Studio");
      const { host } = await setupHost({
        settings: { ...scope, listGenders: ["FEMALE"] },
        stashPerformers: [p],
      });
      const db = fakeStashDB([p], { studios: [s] });

      const perfRes = (await answer(host, { operationName: "FindPerformer", query: FIND_PERFORMER_Q, variables: { id: p.id } }, { stashdb: db, names: async () => [] })) as {
        data: { findPerformer: { id: string; name: string } };
      };
      assert.equal(perfRes.data.findPerformer.id, p.id);

      const missingId = stashUuid(9999);
      await answer(host, { operationName: "FindPerformer", query: FIND_PERFORMER_Q, variables: { id: missingId } }, { stashdb: db, names: async () => [] });

      const studioRes = (await answer(host, { operationName: "FindStudio", query: FIND_STUDIO_Q, variables: { id: s.id } }, { stashdb: db, names: async () => [] })) as {
        data: { findStudio: { id: string; name: string } };
      };
      assert.equal(studioRes.data.findStudio.id, s.id);

      const asks = await host.kv.list("lookups/ask/stashdb/");
      assert.ok(asks.includes(`lookups/ask/stashdb/performer/${p.id.toLowerCase()}`), `expected performer ask, got ${asks.join(", ")}`);
      assert.ok(asks.includes(`lookups/ask/stashdb/studio/${s.id.toLowerCase()}`), `expected studio ask, got ${asks.join(", ")}`);
      assert.ok(!asks.includes(`lookups/ask/stashdb/performer/${missingId.toLowerCase()}`), "missing Performer must not queue ask");
    });

    it(`${label}: FindTags does not hide Tags with 0 held Scenes`, async () => {
      const heldTag = stashTag(1, "Held Tag");
      const emptyTag = stashTag(2, "Empty Tag");
      const { host } = await setupHost({
        settings: { ...scope, listGenders: ["FEMALE"] },
        stashPerformers: [],
      });
      await seedTagCounts(host, { "Held Tag": 5 });
      const db = fakeStashDB([], { tags: [heldTag, emptyTag] });

      const res = (await answer(host, { operationName: "FindTags", query: FIND_TAGS_Q, variables: { filter: { page: 1, per_page: 25 } } }, { stashdb: db, names: async () => [] })) as {
        data: { findTags: { count: number; tags: { name: string; scene_count: number }[] } };
      };
      assert.deepEqual(res.data.findTags.tags.map((t) => [t.name, t.scene_count]), [
        ["Held Tag", 5],
        ["Empty Tag", 0],
      ]);
    });

    it(`${label}: StashDB fallback path ignores performers/hidden and hides only scene_count === 0`, async () => {
      const held = stashPerformer(1, { name: "Alpha Held", scene_count: 5 });
      const unheld = stashPerformer(2, { name: "Beta Unheld", scene_count: 42 });
      const empty = stashPerformer(3, { name: "Gamma Empty", scene_count: 0 });
      const { host, db } = await setupHost({
        settings: { ...scope, listGenders: ["FEMALE"] },
        stashPerformers: [held, unheld, empty],
        hiddenIds: [unheld.id, empty.id],
        importCatalogue: false,
      });

      const res = await find(host, db, { filter: { q: "a", sort: "name", page: 1, per_page: 25 } });
      assert.deepEqual(res.performers.map((p) => p.name), ["Alpha Held", "Beta Unheld"]);

      const askedZero = await find(host, db, { filter: { page: 1, per_page: 25 }, performer_filter: { scene_count: { value: 0, modifier: "EQUALS" } } });
      assert.deepEqual(askedZero.performers.map((p) => p.name), ["Gamma Empty"]);
    });
  }

  it("whole Scope preserves inLibrary: 'no' / performers/hidden hiding, catalogue name search, no lookup asks, and hidden empty Tags", async () => {
    const held = stashPerformer(1, { name: "Alpha Held", scene_count: 5 });
    const unheld = stashPerformer(2, { name: "Beta Unheld", scene_count: 42 });
    const studio = stashStudio(1, "Whole Studio");
    const heldTag = stashTag(1, "Held Tag");
    const emptyTag = stashTag(2, "Empty Tag");
    const { host } = await setupHost({
      settings: { stashdbScope: "whole", listGenders: ["FEMALE"] },
      stashPerformers: [held, unheld],
      hiddenIds: [unheld.id],
      importCatalogue: true,
    });
    const wholeDb = fakeStashDB([held, unheld], { studios: [studio], tags: [heldTag, emptyTag] });
    await seedTagCounts(host, { "Held Tag": 5 });

    const browsed = await find(host, wholeDb, { filter: { page: 1, per_page: 25, sort: "name" } });
    assert.deepEqual(browsed.performers.map((p) => p.name), ["Alpha Held"]);

    const searched = await find(host, wholeDb, { filter: { q: "alpha", page: 1, per_page: 25 } });
    assert.deepEqual(searched.performers.map((p) => p.name), ["Alpha Held"]);
    assert.equal(wholeDb.asked.length, 0, "whole Scope name search stays on Performer catalogue");

    await answer(host, { operationName: "FindPerformer", query: FIND_PERFORMER_Q, variables: { id: held.id } }, { stashdb: wholeDb, names: async () => [] });
    await answer(host, { operationName: "FindStudio", query: FIND_STUDIO_Q, variables: { id: studio.id } }, { stashdb: wholeDb, names: async () => [] });
    assert.deepEqual(await host.kv.list("lookups/ask/stashdb/"), [], "whole Scope leaves no lookup asks");

    const tagsRes = (await answer(host, { operationName: "FindTags", query: FIND_TAGS_Q, variables: { filter: { page: 1, per_page: 25 } } }, { stashdb: wholeDb, names: async () => [] })) as {
      data: { findTags: { count: number; tags: { name: string }[] } };
    };
    assert.deepEqual(tagsRes.data.findTags.tags.map((t) => t.name), ["Held Tag"]);

    const fallback = await setupHost({
      settings: { stashdbScope: "whole", listGenders: ["FEMALE"] },
      stashPerformers: [held, unheld],
      hiddenIds: [unheld.id],
      importCatalogue: false,
    });
    const res = await find(fallback.host, fallback.db, { filter: { page: 1, per_page: 25 } });
    assert.deepEqual(res.performers.map((p) => p.name), ["Alpha Held"]);
  });

  it("non-whole Scope does not run the full presence check that marks Performers hidden", async () => {
    const p = stashPerformer(1, { name: "Alpha", scene_count: 5 });
    const { host, db } = await setupHost({
      settings: { stashdbScope: "recent", recentDays: 30, listGenders: ["FEMALE"] },
      stashPerformers: [p],
      importCatalogue: true,
    });
    // Mark presenceAt absent (would normally make the full check due immediately).
    await host.kv.put(PERFORMERS_STATE_KEY, JSON.stringify({ ...(await readPerformersState(host))!, presenceAt: undefined }));
    assert.equal(await performersWanted(host, T0 + 1000), false);
    const step = await performersStep(host, T0 + 1000, db, 0);
    assert.equal((await readPerformersState(host))!.presence, undefined, "presence check did not start");
    assert.equal(step.progress, "Nothing new.");
    assert.match(host.logs.at(-1)!, /Performers up to date/);
  });
});

describe("Performer search with both StashDB and ThePornDB keys saved", () => {
  it("returns StashDB first, then ThePornDB-only Performers, updates count, and skips unfiltered/StashDB-only queries", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    const onlyTpdb = tpdbPerformer(1, "Zara Nova");
    tpdb.performers = [onlyTpdb];
    const onStash = stashPerformer(1, { name: "Zara Prime" });
    const { host, db } = await setupHost({
      settings: { stashdbScope: "recent", recentDays: 30, listGenders: ["FEMALE"] },
      stashPerformers: [onStash],
      importCatalogue: true,
      tpdb,
    });

    // Unfiltered browse does NOT call ThePornDB.
    const browsed = await find(host, db, { filter: { page: 1, per_page: 25 } });
    assert.equal(browsed.performers.length, 1);
    assert.equal(tpdb.received.length, 0);

    // StashDB-only filter (hair_color, height_cm) does NOT call ThePornDB.
    await find(host, db, { filter: { q: "zara", page: 1, per_page: 25 }, performer_filter: { hair_color: { value: "Blonde", modifier: "EQUALS" } } });
    await find(host, db, { filter: { q: "zara", page: 1, per_page: 25 }, performer_filter: { height_cm: { value: 170, modifier: "GREATER_THAN" } } });
    assert.equal(tpdb.received.length, 0);

    // Name search by q returns StashDB first, then ThePornDB extra.
    const res = await find(host, db, { filter: { q: "zara", page: 1, per_page: 25 } });
    assert.equal(res.count, 2);
    assert.deepEqual(res.performers.map((p) => [p.id, p.name]), [
      [onStash.id, "Zara Prime"],
      [`tpdb-${onlyTpdb.id}`, "Zara Nova"],
    ]);
    assert.equal(tpdb.received.length, 1);

    // Name filter criteria also query ThePornDB (reusing cached response).
    const byFilter = await find(host, db, { filter: { page: 1, per_page: 25 }, performer_filter: { name: { value: "zara", modifier: "INCLUDES" } } });
    assert.equal(byFilter.count, 2);
    assert.equal(tpdb.received.length, 1, "10-minute cache reused");
  }));

  it("deduplicates paired Performers, StashDB-linked Performers, and same-name Performers unless whole birthdays differ", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    const paired = tpdbPerformer(1, "Paired Star", { extras: { gender: "Female", birthday: null } });
    const linked = tpdbPerformer(2, "Linked Star", { extras: { gender: "Female", links: { StashDB: `https://stashdb.org/performers/${stashUuid(99)}` } } });
    const sameName = tpdbPerformer(3, "Maya Fox", { extras: { gender: "Female", birthday: "1995-03-04" } });
    const sameNameNoBday = tpdbPerformer(4, "Lexi Ray", { extras: { gender: "Female", birthday: null } });
    const diffBday = tpdbPerformer(5, "Maya Fox", { extras: { gender: "Female", birthday: "1998-07-08" } });
    const aliasMatch = tpdbPerformer(6, "M. Fox", { extras: { gender: "Female", birthday: null } });
    tpdb.performers = [paired, linked, sameName, sameNameNoBday, diffBday, aliasMatch];

    const sMaya = stashPerformer(1, { name: "Maya Fox", aliases: ["M. Fox"], birth_date: "1995-03-04" });
    const sLexi = stashPerformer(2, { name: "Lexi Ray", birth_date: "1992-01-01" });
    const { host, db } = await setupHost({
      settings: { stashdbScope: "recent", recentDays: 30, listGenders: ["FEMALE"] },
      stashPerformers: [sMaya, sLexi],
      importCatalogue: true,
      tpdb,
    });
    await writePair(host.kv, `tpdb-${paired.id}`, { id: stashUuid(50), name: "Paired Star", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null }, T0);

    const res = await find(host, db, { filter: { q: " ", page: 1, per_page: 25 } });
    // q trimmed empty should not search ThePornDB
    assert.equal(tpdb.received.length, 0);
    assert.equal(res.count, 2);

    const searched = await find(host, db, { filter: { q: "a", sort: "name", page: 1, per_page: 25 } });
    assert.deepEqual(
      searched.performers.map((p) => p.id),
      [sLexi.id, sMaya.id, `tpdb-${diffBday.id}`],
      "paired, StashDB-linked, same-name, and alias matches are dropped; different whole birthday stays",
    );
    assert.equal(searched.count, 3);
  }));

  it("applies gender filtering (listGenders and explicit gender criterion) to ThePornDB extras", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    const female = tpdbPerformer(1, "Alex Woman", { extras: { gender: "Female" } });
    const male = tpdbPerformer(2, "Alex Man", { extras: { gender: "Male" } });
    tpdb.performers = [female, male];
    const { host, db } = await setupHost({
      settings: { stashdbScope: "recent", recentDays: 30, listGenders: ["FEMALE"] },
      stashPerformers: [],
      importCatalogue: true,
      tpdb,
    });

    const listed = await find(host, db, { filter: { q: "alex", page: 1, per_page: 25 } });
    assert.deepEqual(listed.performers.map((p) => p.id), [`tpdb-${female.id}`]);

    const explicitMale = await find(host, db, { filter: { q: "alex", page: 1, per_page: 25 }, performer_filter: { gender: { value: "MALE", modifier: "EQUALS" } } });
    assert.deepEqual(explicitMale.performers.map((p) => p.id), [`tpdb-${male.id}`]);
  }));

  it("paginates cleanly across the boundary between StashDB and ThePornDB extras", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    tpdb.performers = [
      tpdbPerformer(1, "Ruby T1"),
      tpdbPerformer(2, "Ruby T2"),
      tpdbPerformer(3, "Ruby T3"),
    ];
    const stash = [
      stashPerformer(1, { name: "Ruby S1" }),
      stashPerformer(2, { name: "Ruby S2" }),
      stashPerformer(3, { name: "Ruby S3" }),
    ];
    const { host, db } = await setupHost({
      settings: { stashdbScope: "recent", recentDays: 30, listGenders: ["FEMALE"] },
      stashPerformers: stash,
      importCatalogue: true,
      tpdb,
    });

    const p1 = await find(host, db, { filter: { q: "ruby", page: 1, per_page: 2, sort: "name" } });
    assert.equal(p1.count, 6);
    assert.deepEqual(p1.performers.map((p) => p.name), ["Ruby S1", "Ruby S2"]);

    const p2 = await find(host, db, { filter: { q: "ruby", page: 2, per_page: 2, sort: "name" } });
    assert.equal(p2.count, 6);
    assert.deepEqual(p2.performers.map((p) => p.name), ["Ruby S3", "Ruby T1"]);

    const p3 = await find(host, db, { filter: { q: "ruby", page: 3, per_page: 2, sort: "name" } });
    assert.equal(p3.count, 6);
    assert.deepEqual(p3.performers.map((p) => p.name), ["Ruby T2", "Ruby T3"]);
  }));

  it("does not duplicate ThePornDB rows across pages when earlier rows are dropped", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    const rows: TpdbPerformer[] = [];
    // 5 StashDB-linked rows dropped on page 1, followed by 25 kept rows spanning pages 1 and 2.
    for (let i = 1; i <= 5; i++) {
      rows.push(tpdbPerformer(i, `Drop ${i}`, { extras: { gender: "Female", links: { StashDB: `https://stashdb.org/performers/${stashUuid(500 + i)}` } } }));
    }
    for (let i = 6; i <= 30; i++) rows.push(tpdbPerformer(i, `Kept ${String(i).padStart(2, "0")}`));
    tpdb.performers = rows;
    const { host, db } = await setupHost({
      settings: { stashdbScope: "recent", recentDays: 30, listGenders: ["FEMALE"] },
      stashPerformers: [],
      importCatalogue: true,
      tpdb,
    });

    const p1 = await find(host, db, { filter: { q: "e", page: 1, per_page: 25 } });
    const p2 = await find(host, db, { filter: { q: "e", page: 2, per_page: 25 } });
    const ids1 = p1.performers.map((p) => p.id);
    const ids2 = p2.performers.map((p) => p.id);
    assert.equal(p1.count, 25);
    assert.equal(p2.count, 25);
    assert.equal(ids1.length, 25);
    assert.deepEqual(ids2, [], "no duplicates spilled onto page 2");
  }));

  it("does not insert ThePornDB extras into short filtered StashDB pages", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    tpdb.performers = [tpdbPerformer(1, "Mix Extra")];
    const stash = [
      stashPerformer(1, { name: "Mix Empty", scene_count: 0 }),
      stashPerformer(2, { name: "Mix Held 1", scene_count: 5 }),
      stashPerformer(3, { name: "Mix Held 2", scene_count: 5 }),
    ];
    const { host, db } = await setupHost({
      settings: { stashdbScope: "recent", recentDays: 30, listGenders: ["FEMALE"] },
      stashPerformers: stash,
      importCatalogue: false,
      tpdb,
    });

    const p1 = await find(host, db, { filter: { q: "mix", page: 1, per_page: 2, sort: "name" } });
    assert.deepEqual(p1.performers.map((p) => p.name), ["Mix Held 1"], "short StashDB page stays StashDB-only");
    const p2 = await find(host, db, { filter: { q: "mix", page: 2, per_page: 2, sort: "name" } });
    assert.deepEqual(p2.performers.map((p) => p.name), ["Mix Held 2", "Mix Extra"]);
  }));

  it("never errors when ThePornDB is paced, cooling down, unreachable, or past deadline", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    tpdb.performers = [tpdbPerformer(1, "Nova Extra")];
    const s = stashPerformer(1, { name: "Nova Stash" });
    const { host, db } = await setupHost({
      settings: { stashdbScope: "recent", recentDays: 30, listGenders: ["FEMALE"] },
      stashPerformers: [s],
      importCatalogue: true,
      tpdb,
    });

    // Past deadline: ThePornDB not even called.
    const pastDeadline = await find(host, db, { filter: { q: "nova", page: 1, per_page: 25 } }, Date.now() - 100);
    assert.deepEqual(pastDeadline.performers.map((p) => p.name), ["Nova Stash"]);
    assert.equal(tpdb.received.length, 0);

    // Paced / cooling down: returns StashDB alone.
    await host.kv.put(PACE_KEY, JSON.stringify({ v: 1, next: Date.now() + 60_000, until: Date.now() + 60_000, cooldownMs: 60_000 }));
    const cooled = await find(host, db, { filter: { q: "nova", page: 1, per_page: 25 } });
    assert.deepEqual(cooled.performers.map((p) => p.name), ["Nova Stash"]);

    // Unreachable: returns StashDB alone.
    await host.kv.delete(PACE_KEY);
    tpdb.down = "network down";
    const down = await find(host, db, { filter: { q: "nova", page: 1, per_page: 25 } });
    assert.deepEqual(down.performers.map((p) => p.name), ["Nova Stash"]);
  }));

  it("FindPerformer resolves a ThePornDB-only Performer even with both keys saved, and remembers name and numeric _id", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    const p = tpdbPerformer(7, "Solo Tpdb", { _id: 777, aliases: ["SoloT"], extras: { gender: "Female", birthday: "1996-02-03" } });
    tpdb.performers = [p];
    const { host } = await setupHost({
      settings: { stashdbScope: "recent", recentDays: 30, listGenders: ["FEMALE"] },
      stashPerformers: [],
      tpdb,
    });

    const id = `tpdb-${p.id}`;
    const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12" }, body: JSON.stringify({ operationName: "FindPerformer", query: FIND_PERFORMER_Q, variables: { id } }) }, host);
    const body = (typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { data: { findPerformer: Record<string, unknown> }; errors?: unknown };
    assert.equal(body.errors, undefined);
    assert.equal(body.data.findPerformer.id, id);
    assert.equal(body.data.findPerformer.name, "Solo Tpdb");
    assert.equal(body.data.findPerformer.gender, "FEMALE");
    assert.equal(body.data.findPerformer.birthdate, "1996-02-03");
    assert.equal(body.data.findPerformer.image_path, p.image);
    assert.deepEqual(body.data.findPerformer.alias_list, ["SoloT"]);
    assert.equal((await thePornDBNames(host, "performer", [id])).get(id), "Solo Tpdb");
    assert.equal(await kvIds(host.kv).get(`performers/${p.id.toLowerCase()}`), 777);
  }));
});
