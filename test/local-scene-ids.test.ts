// A Local Scene's id (local library ticket 01): a Scene whose id is not a StashDB UUID works
// everywhere StashFlow touches a Scene, through the Stash adapter, and StashDB Scenes behave as
// before (their own suites).

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { ITEM_SHAPE, sceneToItem } from "../src/catalogue/item.ts";
import { emptyState, STATE_KEY } from "../src/catalogue/job.ts";
import { isLocalSceneId, localSceneId } from "../src/catalogue/scene-id.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { countLibrary, forgetCounts } from "../src/stash/counts.ts";
import { answer } from "../src/stash/graphql.ts";
import { stashRoute } from "../src/stash/routes.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB, T0 } from "../src/testing/fake-stashdb.ts";
import { facetFilter, MemoryHost, textKept } from "../src/testing/memory-host.ts";

/** Ether's rule for an item's external id (`internal/plugins/host_kinds.go`). */
const ETHER_ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/;
const STASHDB_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MD5 = "9E107D9D372BB6826BD81D3542A419D6";
const LOCAL = localSceneId(MD5);

let n = 0;
function scene(id: string, title: string): StashScene {
  const s = FakeStashDB.scene(++n, T0 - n * 60_000);
  s.id = id;
  s.title = title;
  s.release_date = `2024-01-${String(n).padStart(2, "0")}`;
  return s;
}

const scenes = [
  scene("11111111-1111-4111-8111-111111111111", "Garden Party"),
  scene(LOCAL, "Holiday Tape From The Lake"),
  scene("33333333-3333-4333-8333-333333333333", "Rooftop Sunset"),
];
const items = scenes.map((s) => sceneToItem(s, true));

const values = (item: KindItemInput, field: string): string[] => {
  if (field === "released") return item.released ? [String(item.released)] : [];
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

async function library() {
  const host = new MemoryHost();
  await host.kv.put(STATE_KEY, JSON.stringify({ ...emptyState(), itemShape: ITEM_SHAPE }));
  await countLibrary(host.kv, items);
  const h = host as unknown as Record<string, unknown>;
  h.kinds = {
    ...host.kinds,
    browse: (_kind: string, q: KindBrowseQuery) => {
      let list = items.filter(facetFilter(q, values)).filter(textKept(q.excludeQuery));
      if (q.query) {
        const words = q.query.toLowerCase().split(/\s+/).filter(Boolean);
        list = list.filter((i) => words.every((w) => i.title.toLowerCase().includes(w)));
      } else list = [...list].sort((a, b) => (b.released ?? 0) - (a.released ?? 0));
      const start = Number(q.cursor ?? 0);
      const limit = q.limit ?? 200;
      return { items: list.slice(start, start + limit), total: list.length, ...(start + limit < list.length ? { nextCursor: String(start + limit) } : {}) };
    },
  };
  h.frontend = { streamURL: (ref: string) => ({ url: `/stash/.ether-media/ticket-for-${ref.split(":").at(-1)}` }) };
  h.http = {
    ...host.http,
    fetch: () => ({ status: 200, headers: { "Content-Type": "image/png" }, body: "", bodyBase64: "iVBORw0KGgo=" }),
  };
  return host;
}

type Reply = { data?: Record<string, any>; errors?: { message: string; extensions?: { code?: string } }[] };
const db = new FakeStashDB();
db.scenes = scenes;
const gql = (host: MemoryHost, op: string, variables: Record<string, unknown> = {}, viewer: string | null = "7", query?: string) =>
  answer(host, { operationName: op, ...(query ? { query } : {}), variables }, { stashdb: db, viewer, names: async () => [] }) as Promise<Reply>;
const ids = (r: Reply) => (r.data!.findScenes.scenes as { id: string }[]).map((s) => s.id);

beforeEach(() => {
  forgetCounts();
});

describe("a Local Scene id", () => {
  it("is minted from the file's MD5, fits Ether's item ids, and can never be a StashDB UUID", () => {
    assert.equal(LOCAL, "local-9e107d9d372bb6826bd81d3542a419d6");
    assert.match(LOCAL, ETHER_ITEM_ID);
    assert.doesNotMatch(LOCAL, STASHDB_UUID);
    assert.equal(isLocalSceneId(LOCAL), true);
    assert.equal(isLocalSceneId(scenes[0]!.id), false);
    assert.throws(() => localSceneId("not an md5"));
  });
});

describe("a Local Scene through StashFlow", () => {
  it("is found by its id, with no StashDB ids", async () => {
    const host = await library();
    const query = `query FindScene($id: ID) { findScene(id: $id) { id title stash_ids { endpoint stash_id } } }`;
    const r = await gql(host, "FindScene", { id: LOCAL }, "7", query);
    assert.equal(r.errors, undefined);
    assert.equal(r.data!.findScene.id, LOCAL);
    assert.deepEqual(r.data!.findScene.stash_ids, []);
    // A StashDB Scene still tells its id.
    const s = await gql(host, "FindScene", { id: scenes[0]!.id }, "7", query);
    assert.equal(s.data!.findScene.stash_ids[0].stash_id, scenes[0]!.id);
  });

  it("is paged once, in its place", async () => {
    const host = await library();
    const seen: string[] = [];
    for (let page = 1; page <= 3; page++) {
      const r = await gql(host, "FindScenes", { filter: { page, per_page: 1, sort: "date", direction: "DESC" } });
      assert.equal(r.data!.findScenes.count, 3);
      seen.push(...ids(r));
    }
    assert.deepEqual(seen, [scenes[2]!.id, LOCAL, scenes[0]!.id]);
  });

  it("is found by its title", async () => {
    const host = await library();
    const r = await gql(host, "FindScenes", { filter: { q: "Holiday Tape From The Lake", per_page: 25 }, scene_filter: {} });
    assert.equal(r.errors, undefined);
    assert.deepEqual(ids(r), [LOCAL]);
  });

  it("keeps plays, resume, O-count and a rating, and is left out or kept by them", async () => {
    const host = await library();
    await gql(host, "SceneSaveActivity", { id: LOCAL, resume_time: 95, play_duration: 40 });
    assert.equal((await gql(host, "SceneAddPlay", { id: LOCAL })).data!.sceneAddPlay.count, 1);
    assert.equal((await gql(host, "SceneAddO", { id: LOCAL })).data!.sceneAddO.count, 1);
    assert.equal((await gql(host, "SceneUpdate", { input: { id: LOCAL, rating100: 60 } })).data!.sceneUpdate.rating100, 60);
    const s = (await gql(host, "FindScene", { id: LOCAL })).data!.findScene;
    assert.deepEqual([s.resume_time, s.play_count, s.o_counter, s.rating100], [95, 1, 1, 60]);
    const played = await gql(host, "FindScenes", { filter: { per_page: 25 }, scene_filter: { play_count: { value: 0, modifier: "GREATER_THAN" } } });
    assert.deepEqual(ids(played), [LOCAL]);
    const unplayed = await gql(host, "FindScenes", { filter: { per_page: 25 }, scene_filter: { play_count: { value: 0, modifier: "EQUALS" } } });
    assert.deepEqual(ids(unplayed).sort(), [scenes[0]!.id, scenes[2]!.id].sort());
  });

  it("is streamed and screenshotted through the adapter", async () => {
    const host = await library();
    const stream = await stashRoute(host, { method: "GET", path: `/scene/${LOCAL}/stream` });
    assert.deepEqual([stream.status, stream.media], [200, { itemRef: `pk:community.fizzwhirl.stash-apps:scene:${LOCAL}` }]);
    const chosen = await stashRoute(host, { method: "GET", path: `/scene/${LOCAL}/stream.m3u8`, query: { resolution: "abcdef" } });
    assert.equal(chosen.media?.source, "r-abcdef");
    const shot = await stashRoute(host, { method: "GET", path: `/scene/${LOCAL}/screenshot`, query: { i: "21111111-1111-4111-8111-111111111111" } });
    assert.equal(shot.status, 200);
    assert.equal((await stashRoute(host, { method: "GET", path: "/scene/local-../stream" })).status, 404, "nothing else that isn't a Scene id");
  });
});
