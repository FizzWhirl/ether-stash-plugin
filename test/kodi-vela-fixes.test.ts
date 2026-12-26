// What Kodi's Stash add-on and Vela need of the adapter and of Ether's own items: pictures they can
// load, lists read whole (`per_page: -1`), a Local Scene's length, a hint's running time, the Scene
// type facet, and Play on a Local Scene folded away.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { thePornDbId } from "../src/catalogue/scene-id.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import { addPendingMerge } from "../src/local/fold-merges.ts";
import { localSceneItem } from "../src/local/scenes.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";
import { lookUpFoundScenes, openAsks, type LookupAdapter } from "../src/lookups/lookups.ts";
import { fromHint, lengthTolerance, resolve } from "../src/playback/resolve.ts";
import { sceneFinder } from "../src/stash/scene-finder.ts";
import { answer } from "../src/stash/graphql.ts";
import { forKodi } from "../src/stash/kodi.ts";
import { artLink, toStashScene } from "../src/stash/stash-scene.ts";
import { countLibrary, forgetCounts } from "../src/stash/counts.ts";
import { thePornDBPerformers, thePornDBStudios, thePornDBTags } from "../src/stash/theporndb-directory.ts";
import { thePornDBNames } from "../src/theporndb/names.ts";
import { kvIds } from "../src/theporndb/source.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { TpdbPerformer, TpdbSite, TpdbTag } from "../src/theporndb/client.ts";

const T0 = Date.parse("2026-12-21T10:00:00Z");

const site = (n: number, name: string): TpdbSite => ({
  uuid: tpdbUuid(n, 1),
  id: n,
  parent_id: null,
  network_id: null,
  name,
  short_name: name,
  url: `https://site${n}.example`,
  logo: null,
});

const performer = (n: number, name: string): TpdbPerformer => ({
  id: tpdbUuid(n, 2),
  _id: n,
  name,
  disambiguation: null,
  aliases: [],
  image: null,
  extras: { gender: "Female", birthday: null },
});

const tag = (n: number, name: string): TpdbTag => ({ id: n, uuid: tpdbUuid(n, 4), name });

describe("Kodi ThePornDB-only fixes", () => {
  it("remembers Tag, Studio, and Performer names and numeric IDs from directory calls", withClock(T0, async () => {
    const w = thePornDBInstall(new FakeThePornDB(() => Date.now()));
    w.tpdb.sites = [site(10, "Brazzers")];
    w.tpdb.performers = [performer(20, "Jane Doe")];
    w.tpdb.tags = [tag(30, "Anal")];

    await thePornDBStudios(w.h, { page: 1, per_page: 25 }, {}, []);
    await thePornDBPerformers(w.h, { page: 1, per_page: 25 }, {}, []);
    await thePornDBTags(w.h, { page: 1, per_page: 25 }, {}, []);

    const studioId = thePornDbId(tpdbUuid(10, 1));
    const performerId = thePornDbId(tpdbUuid(20, 2));
    const tagId = thePornDbId(tpdbUuid(30, 4));
    const ids = kvIds(w.h.kv);

    assert.equal((await thePornDBNames(w.h, "studio", [studioId])).get(studioId), "Brazzers");
    assert.equal((await thePornDBNames(w.h, "performer", [performerId])).get(performerId), "Jane Doe");
    assert.equal((await thePornDBNames(w.h, "tag", [tagId])).get(tagId), "Anal");
    assert.equal(await ids.get(`sites/${tpdbUuid(10, 1)}`), 10);
    assert.equal(await ids.get(`performers/${tpdbUuid(20, 2)}`), 20);
  }));

  it("caps Kodi per_page: -1 in ThePornDB directory lists to 50 rows (2 pages)", withClock(T0, async () => {
    const w = thePornDBInstall(new FakeThePornDB(() => Date.now()));
    w.tpdb.sites = Array.from({ length: 80 }, (_, i) => site(100 + i, `Site ${i}`));

    const res = await thePornDBStudios(w.h, { page: 1, per_page: -1 }, {}, []);
    assert.equal(res.count, 80);
    assert.equal(res.studios.length, 50);
    assert.equal(w.tpdb.received.length, 2);
  }));

  it("treats an unstarted StashDB state (ThePornDB-only) as having performerIds", async () => {
    const host = new MemoryHost();
    host.secrets.set(THEPORNDB_KEY_SECRET, "tpdb-token");
    (host.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(host.storedItems(KIND)).browse(kind, q);
    restartInstanceForTest(host);
    // Write a ThePornDB-like item with performerIds and no StashDB catalogue state.
    await host.kinds!.upsert(KIND, [
      {
        id: "tpdb-00000000-0000-4000-8000-000000000001",
        level: "scene",
        playable: true,
        title: "TPDB Scene",
        fields: {
          stashId: "tpdb-00000000-0000-4000-8000-000000000001",
          performerIds: ["tpdb-00000000-0000-4000-8000-000000000099"],
          performers: [{ name: "Someone" }],
          featured: [{ name: "Someone" }],
        },
      },
    ]);
    const finder = sceneFinder(host, { names: async () => [] });
    const result = await finder.find({ per_page: 20 }, { performers: { modifier: "INCLUDES_ALL", value: ["tpdb-00000000-0000-4000-8000-000000000099"] } }, false);
    assert.equal(result.count, 1);
    assert.equal(result.items[0]?.id, "tpdb-00000000-0000-4000-8000-000000000001");
  });

  it("lets Kodi drill into a ThePornDB Tag immediately after findTags", withClock(T0, async () => {
    const w = thePornDBInstall(new FakeThePornDB(() => Date.now()));
    const t = tag(7, "Outdoors");
    w.tpdb.tags = [t];

    const listQuery = `query findTags($filter: FindFilterType, $tag_filter: TagFilterType) {
      findTags(filter: $filter, tag_filter: $tag_filter) { count tags { id name } } }`;
    const listed = (await stashGraphQL(w, "findTags", listQuery, { filter: { per_page: -1 }, tag_filter: {} })).findTags as { tags: { id: string; name: string }[] };
    assert.equal(listed.tags.length, 1);
    assert.equal((await thePornDBNames(w.h, "tag", [listed.tags[0]!.id])).get(listed.tags[0]!.id), "Outdoors");
  }));
});

describe("Kodi partial StashDB Scope, thumbnails, and mixed studio logos", () => {
  it("keeps StashDB Studios and Tags for Kodi on partial Scopes despite scene_count > 0", async () => {
    const host = new MemoryHost();
    (host as unknown as { settings: unknown }).settings = { get: () => ({ stashdbScope: "recent", recentDays: 30 }) };
    host.secrets.set(API_KEY_SECRET, "stash-key");
    forgetCounts(host);
    await countLibrary(host, [{ id: "other", level: "scene", playable: true, title: "Other", fields: { studio: "Gamma", tags: ["Other"] } }]);
    const db = new FakeStashDB();
    db.studios = async () => ({
      count: 1,
      studios: [{ id: "s1", name: "Alpha", parent: null, urls: [], images: [], deleted: false, is_favorite: false, performers: { count: 0 }, sub_studios: { studios: [] } }] as never,
    });
    db.tags = async () => ({
      count: 1,
      tags: [{ id: "t1", name: "Beta", description: "", aliases: [], deleted: false, category: null }] as never,
    });

    const studiosRes = await answer(
      host,
      {
        operationName: "findStudios",
        query: "query findStudios($filter: FindFilterType, $studio_filter: StudioFilterType) { findStudios(filter: $filter, studio_filter: $studio_filter) { count studios { id name scene_count } } }",
        variables: { filter: { per_page: -1, sort: "name" }, studio_filter: { scene_count: { modifier: "GREATER_THAN", value: 0 } } },
      },
      { stashdb: db },
    );
    const studios = (studiosRes.data as { findStudios: { studios: { id: string; scene_count: number }[] } }).findStudios.studios;
    assert.equal(studios.length, 1);
    assert.equal(studios[0]!.id, "s1");
    assert.equal(studios[0]!.scene_count, 0);

    const tagsRes = await answer(
      host,
      {
        operationName: "findTags",
        query: "query findTags($filter: FindFilterType, $tag_filter: TagFilterType) { findTags(filter: $filter, tag_filter: $tag_filter) { count tags { id name scene_count } } }",
        variables: { filter: { per_page: -1, sort: "name" }, tag_filter: { scene_count: { modifier: "GREATER_THAN", value: 0 } } },
      },
      { stashdb: db },
    );
    const tags = (tagsRes.data as { findTags: { tags: { id: string; scene_count: number }[] } }).findTags.tags;
    assert.equal(tags.length, 1);
    assert.equal(tags[0]!.id, "t1");
    assert.equal(tags[0]!.scene_count, 0);
  });

  it("uses direct https poster URL for ThePornDB Scenes in Kodi and screenshot route in StashFlow", () => {
    const poster = "https://cdn.theporndb.net/scenes/1/cover.jpg";
    const tpdbItem = {
      id: "tpdb-00000000-0000-4000-8000-000000000010",
      level: "scene",
      playable: true,
      title: "Cover Test",
      art: [{ role: "poster", url: poster }],
      fields: {},
    } as never;

    assert.equal(artLink(tpdbItem, false), "/stash/scene/tpdb-00000000-0000-4000-8000-000000000010/screenshot?v=" + artLink(tpdbItem, false)!.split("?v=")[1]);
    assert.equal(artLink(tpdbItem, true), poster);

    const kodiScene = forKodi(toStashScene(tpdbItem, undefined, undefined, true)) as { paths: { screenshot: string } };
    assert.equal(kodiScene.paths.screenshot, poster);
    const stashflowScene = toStashScene(tpdbItem, undefined, undefined, false);
    assert.match(stashflowScene.paths.screenshot ?? "", /^\/stash\/scene\//);
  });

  it("filters out tpdb- Studio IDs before querying StashDB studioImages", async () => {
    const host = new MemoryHost();
    (host.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(host.storedItems(KIND)).browse(kind, q);
    host.secrets.set(API_KEY_SECRET, "stash-key");
    const db = new FakeStashDB();
    const askedIds: string[] = [];
    db.studioImages = async (ids: string[]) => {
      askedIds.push(...ids);
      return [];
    };

    const stashItem = {
      id: "11111111-1111-4111-8111-111111111111",
      level: "scene",
      playable: true,
      title: "Stash Scene",
      fields: { stashId: "11111111-1111-4111-8111-111111111111" },
      hints: { stash: { studio: { id: "22222222-2222-4222-8222-222222222222", name: "Stash Studio" }, performers: [], urls: [], director: null } },
    };
    const tpdbItem = {
      id: "tpdb-33333333-3333-4333-8333-333333333333",
      level: "scene",
      playable: true,
      title: "TPDB Scene",
      fields: { stashId: "tpdb-33333333-3333-4333-8333-333333333333" },
      hints: { stash: { studio: { id: "tpdb-44444444-4444-4444-8444-444444444444", name: "TPDB Studio" }, performers: [], urls: [], director: null } },
    };
    await host.kinds!.upsert(KIND, [stashItem, tpdbItem]);

    await answer(
      host,
      {
        operationName: "FindScenes",
        query: "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count scenes { id studio { id image_path } } } }",
        variables: { filter: { per_page: 20 } },
      },
      { stashdb: db },
    );

    assert.deepEqual(askedIds, ["22222222-2222-4222-8222-222222222222"]);
  });
});

describe("Vela fixes", () => {
  it("sets item.index to rounded duration on localSceneItem", () => {
    const item = localSceneItem(
      {
        path: "/videos/sample.mp4",
        sceneId: "local-0123456789abcdef0123456789abcdef",
        size: 1000,
        seenAt: T0,
        state: "matched",
        probe: { durationSec: 1234.4, width: 1920, height: 1080 },
      } as never,
      { title: "Sample", performers: [], guessed: [] },
    );
    assert.equal(item.index, 1234);
  });

  it("includes durationSec and durationToleranceSec in fromHint sources", async () => {
    const host = new MemoryHost();
    const scene = sceneToItem(
      {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        title: "Hint Duration Test",
        release_date: "2026-12-01",
        duration: 1800,
        studio: { id: "s1", name: "Studio", parent: null },
        performers: [],
        tags: [],
        urls: [],
        images: [],
        fingerprints: [],
        deleted: false,
      } as unknown as StashScene,
      false,
    );
    const infoHash = "0123456789abcdef0123456789abcdef01234567";
    (host as unknown as { sources: unknown }).sources = {
      resolve: () => ({ candidates: [{ kind: "torrent", infoHash, cached: true }] }),
    };
    (host as unknown as { http: unknown }).http = httpOf(() => ({
      status: 200,
      headers: {},
      body: JSON.stringify({
        streams: [
          {
            infoHash,
            title: "Studio 26 12 01 Hint Duration Test XXX 1080p\n👤 10 💾 2.0 GB",
          },
        ],
      }),
    }));
    const res = (await fromHint(host, scene, null, T0, true)) as { sources: { durationSec?: number; durationToleranceSec?: number }[] } | null;
    assert.ok(res && res.sources.length === 1);
    assert.equal(res.sources[0]!.durationSec, 1800);
    assert.equal(res.sources[0]!.durationToleranceSec, lengthTolerance(1800));
  });

  it("hides Trending on StashDB in ThePornDB-only mode and keeps it with StashDB", withClock(T0, async () => {
    const w = thePornDBInstall(new FakeThePornDB(() => Date.now()));
    const query = `query FindSavedFiltersByMode($mode: FilterMode) { findSavedFilters(mode: $mode) { id name } }`;
    const tpdbOnly = (await stashGraphQL(w, "FindSavedFiltersByMode", query, { mode: "SCENES" })).findSavedFilters as { id: string; name: string }[];
    assert.equal(tpdbOnly.some((f) => f.id === "trending"), false);

    const stashHost = new MemoryHost();
    stashHost.secrets.set(API_KEY_SECRET, "stash-key");
    const db = new FakeStashDB();
    const withStash = (await answer(stashHost, { operationName: "FindSavedFiltersByMode", query, variables: { mode: "SCENES" } }, { stashdb: db })).data as {
      findSavedFilters: { id: string }[];
    };
    assert.equal(withStash.findSavedFilters.some((f) => f.id === "trending"), true);
  }));

  it("queues background fetch when Kodi asks per_page: -1 and page 1 succeeds with more scenes", withClock(T0, async () => {
    const host = new MemoryHost();
    const hundred = Array.from({ length: 100 }, (_, i) => `scene-${i}`);
    const adapter: LookupAdapter = {
      source: "stashdb",
      perPage: 100,
      lastPage: 100,
      owns: () => true,
      keyId: (id) => id,
      connect: async () => ({
        reader: () => ({
          page: async () => ({ count: 250, scenes: 100, written: hundred, shown: hundred, whole: true }),
          finish: async () => {},
        }),
      }),
    };

    const studioId = "22222222-2222-4222-8222-222222222222";
    const out = await lookUpFoundScenes(
      host,
      [adapter],
      { page: 1, per_page: -1 },
      { studios: { modifier: "INCLUDES_ALL", value: [studioId] } },
      T0 + 10_000,
      T0,
    );
    const open = await openAsks(host, adapter, T0);
    assert.equal(out.total, 250);
    assert.equal(open.length, 1);
    assert.deepEqual(open[0]!.record.ask, { kind: "studio", id: studioId });
    assert.equal(open[0]!.record.total, 250);
    assert.equal(open[0]!.record.fetched, 1);
  }));

  it("exposes sceneType in Vela browse.facets", async () => {
    const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8")) as {
      ether: { contributes: { mediaKinds: { key: string; browse: { facets: string[] } }[] } };
    };
    const sceneKind = manifest.ether.contributes.mediaKinds.find((k) => k.key === "scene")!;
    assert.equal(sceneKind.browse.facets.includes("sceneType"), true);
  });

  it("redirects a hidden folded Local Scene (localFile: no) to its target while playing un-folded files normally", async () => {
    const host = new MemoryHost();
    (host.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(host.storedItems(KIND)).browse(kind, q);
    const localId = "local-0123456789abcdef0123456789abcdef";
    const targetId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    await host.kinds!.upsert(KIND, [
      { id: targetId, level: "scene", playable: true, title: "Target", fields: { stashId: targetId, duration: 1200 } },
    ]);
    await addPendingMerge(host.kv, { from: localId, to: targetId, at: T0 });

    const out = (await resolve(host, { item: { id: localId, level: "scene", title: "Hidden Local", fields: { stashId: localId, localFile: "no" } } }, T0)) as {
      pending?: boolean;
      reasons?: string[];
    };
    assert.equal(out.reasons, undefined);
    assert.equal(out.pending, true);

    // The job Play waits for writes where Play reads: it waited for good (#151).
    const hidden = { item: { id: localId, level: "scene", title: "Hidden Local", fields: { stashId: localId, localFile: "no" } } };
    await prepare(host, hidden, T0);
    assert.ok(!("pending" in (await resolve(host, hidden, T0))), "Play has its answer");
  });
});
