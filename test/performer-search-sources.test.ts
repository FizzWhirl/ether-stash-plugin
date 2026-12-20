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
import { answer } from "../src/stash/graphql.ts";
import type { DirectoryQuery, StashDB, StashPerformer } from "../src/stashdb/client.ts";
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

function fakeStashDB(all: StashPerformer[]): StashDB & { asked: DirectoryQuery[] } {
  const asked: DirectoryQuery[] = [];
  return {
    asked,
    performers: async (input: DirectoryQuery) => {
      asked.push(input);
      const q = typeof input.names === "string" ? input.names.toLowerCase() : "";
      let list = all.filter((p) => (!input.gender || p.gender === input.gender) && (!q || [p.name, ...p.aliases].some((n) => n.toLowerCase().includes(q))));
      if (input.sort === "NAME") list = [...list].sort((a, b) => a.name.localeCompare(b.name));
      if (input.direction === "DESC") list.reverse();
      const start = (input.page - 1) * input.per_page;
      return { count: list.length, performers: list.slice(start, start + input.per_page) };
    },
    performer: async (id: string) => all.find((p) => p.id === id) ?? null,
    names: async () => [],
  } as unknown as StashDB & { asked: DirectoryQuery[] };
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
  (host as unknown as { settings: unknown }).settings = { get: () => opts.settings };
  const db = fakeStashDB(opts.stashPerformers);
  if (opts.importCatalogue) {
    let step;
    do step = await performersStep(host, T0, db, 0);
    while (!step.done);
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

      const byQ = await find(host, db, { filter: { q: "beta", page: 1, per_page: 25 } });
      assert.deepEqual(byQ.performers.map((p) => p.name), ["Beta Unheld"]);

      const byName = await find(host, db, { filter: { page: 1, per_page: 25 }, performer_filter: { name: { value: "beta", modifier: "INCLUDES" } } });
      assert.deepEqual(byName.performers.map((p) => p.name), ["Beta Unheld"]);

      const byAlias = await find(host, db, { filter: { page: 1, per_page: 25 }, performer_filter: { aliases: { value: "betsey", modifier: "INCLUDES" } } });
      // `etherBrowse` searches `title` only; verify the query reached Ether without `inLibrary: "no"`.
      const lastBrowse = (host.kinds as unknown as { lastQuery?: Record<string, unknown> }).lastQuery;
      assert.equal(lastBrowse?.query, "betsey");
      assert.equal((lastBrowse?.excludeFacets as Record<string, unknown> | undefined)?.inLibrary, undefined);
      assert.deepEqual(lastBrowse?.facets && (lastBrowse.facets as Record<string, unknown>).sceneCount, ["1..1000000"]);
      assert.ok(Array.isArray(byAlias.performers));

      const askedZero = await find(host, db, { filter: { page: 1, per_page: 25 }, performer_filter: { scene_count: { value: 0, modifier: "EQUALS" } } });
      assert.deepEqual(askedZero.performers.map((p) => p.name), ["Gamma Empty"]);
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

  it("whole Scope preserves inLibrary: 'no' / performers/hidden hiding unchanged", async () => {
    const held = stashPerformer(1, { name: "Alpha Held", scene_count: 5 });
    const unheld = stashPerformer(2, { name: "Beta Unheld", scene_count: 42 });
    const { host, db } = await setupHost({
      settings: { stashdbScope: "whole", listGenders: ["FEMALE"] },
      stashPerformers: [held, unheld],
      hiddenIds: [unheld.id],
      importCatalogue: true,
    });
    const browsed = await find(host, db, { filter: { page: 1, per_page: 25, sort: "name" } });
    assert.deepEqual(browsed.performers.map((p) => p.name), ["Alpha Held"]);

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
