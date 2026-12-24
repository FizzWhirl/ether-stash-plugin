// A Tag on a ThePornDB Scene (#173): it opens, lists its Scenes and is starred, by the id its Scene
// gives and by its bare name, with ThePornDB alone and with both keys. Driven as Ether drives it,
// through `handle`, with both fakes answering over the host's HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { NO_FILTERS } from "../src/catalogue/filters.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { isStashDbId } from "../src/catalogue/scene-id.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";
import { handle } from "../src/plugin.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, STASH_GRAPHQL, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbSite, TpdbTag } from "../src/theporndb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { rememberThePornDBNames } from "../src/theporndb/names.ts";

const T0 = Date.parse("2026-12-25T10:00:00Z");
const solo: TpdbSite = { uuid: tpdbUuid(30300, 1), id: 30300, parent_id: null, network_id: null, name: "Solo Lounge", url: "https://sololounge.com" };
const tag = (n: number, name: string): TpdbTag => ({ id: n, uuid: tpdbUuid(n, 4), name });
/** One StashDB holds too, one it lacks, and one no kept ThePornDB Scene names. */
const outdoors = tag(1, "Outdoors");
const podcast = tag(2, "Video Podcast");
const poolside = tag(3, "Poolside");
const OUTDOORS = "5b0c2b1e-0000-4000-8000-00000000b1b1";
const idOf = (t: TpdbTag) => `tpdb-${t.uuid}`;

/** An install holding two ThePornDB Scenes, and a StashDB Scene with a Tag neither source knows by name any more. */
async function install(keys: "ThePornDB alone" | "both keys") {
  const tpdb = new FakeThePornDB(() => Date.now());
  const sceneOf = (n: number, title: string, date: string, tags: TpdbTag[]) => ({ ...tpdbScene(n, date, T0 - 86_400_000), title, created: `${date}T12:00:00.000000Z`, site: solo, tags, duration: 1800 });
  tpdb.scenes = [sceneOf(1, "Morning Light", "2026-12-11", [outdoors, podcast]), sceneOf(2, "Noon Light", "2026-12-12", [podcast])];
  tpdb.sites = [solo];
  tpdb.tags = [outdoors, podcast, poolside];
  const db = new FakeStashDB();
  const pool: StashScene = { ...FakeStashDB.scene(1, T0 - 5 * 86_400_000), title: "Pool Party", release_date: "2026-12-01", tags: [{ id: OUTDOORS, name: "Outdoors" }] };
  db.scenes = [pool];
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  if (keys === "both keys") h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, recentDays: 0, theporndbRecentDays: 0 }) };
  const stashdb = stashdbFetch(db);
  /** Tag ids StashDB was asked for that are none of its own; StashDB answers such a one with an error. */
  const stash = { down: false, notIds: [] as string[] };
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => {
    if (request.url.startsWith("https://api.theporndb.net/")) return tpdb.fetch(request);
    if (stash.down || keys === "ThePornDB alone") return { status: 503, headers: {}, body: "" };
    const { query, variables } = JSON.parse(String(request.body)) as { query: string; variables: Record<string, unknown> };
    const wrong = /findTag\(id:/.test(query) ? Object.values(variables).map(String).filter((id) => !isStashDbId(id)) : [];
    stash.notIds.push(...wrong);
    if (wrong.length > 0) return { status: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ errors: [{ message: `uuid: incorrect UUID length: ${wrong[0]}` }] }) };
    return stashdb(request);
  });
  (h as unknown as { sources: unknown }).sources = { resolve: () => ({ candidates: [] }) };
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  const old: StashScene = { ...FakeStashDB.scene(2, T0 - 9 * 86_400_000), title: "Old Party", release_date: "2026-11-01", tags: [{ id: "gone", name: "Renamed Since" }, { id: "gone too", name: "Poolside" }] };
  await h.kinds!.upsert(KIND, [pool, old].map((s) => sceneToItem(s, false, NO_FILTERS)));
  const w = { h, tpdb, db, stash };
  await stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: `tpdb-${solo.uuid}`, favorite: true });
  await runBackgroundWork(w);
  return w;
}
type Install = Awaited<ReturnType<typeof install>>;
type Tag = { id: string; name: string; favorite: boolean; description: string | null; created_at: string | null };

const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { title tags { id name } } } }";
async function scenes(w: Install, tagId?: string) {
  const scene_filter = tagId === undefined ? {} : { tags: { value: [tagId], modifier: "INCLUDES_ALL" } };
  const found = (await stashGraphQL(w, "FindScenes", SCENES, { filter: { page: 1, per_page: 25, sort: "title", direction: "ASC" }, scene_filter })).findScenes as { scenes: { title: string; tags: { id: string; name: string }[] }[] };
  return found.scenes;
}
const titles = async (w: Install, tagId: string) => (await scenes(w, tagId)).map((s) => s.title).sort();
const idOnScene = async (w: Install, title: string, name: string) => (await scenes(w)).find((s) => s.title === title)!.tags.find((t) => t.name === name)!.id;
const open = async (w: Install, id: string) => (await stashGraphQL(w, "FindTag", "query FindTag($id: ID!) { findTag(id: $id) { id name favorite description created_at } }", { id })).findTag as Tag | null;
const STAR = "mutation UpdateTagFavorite($id: ID!, $favorite: Boolean!) { tagUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }";
const star = async (w: Install, id: string, favorite = true) => (await stashGraphQL(w, "UpdateTagFavorite", STAR, { id, favorite })).tagUpdate as { id: string; favorite: boolean };
const TAGS = "query FindTags($filter: FindFilterType, $tag_filter: TagFilterType) { findTags(filter: $filter, tag_filter: $tag_filter) { count tags { id name favorite } } }";
const tagsTab = async (w: Install, q: string | null, tag_filter = {}) => ((await stashGraphQL(w, "FindTags", TAGS, { filter: { page: 1, per_page: 25, q }, tag_filter })).findTags as { tags: Tag[] }).tags.map(({ id, name, favorite }) => ({ id, name, favorite }));
/** The error a request answers, in the words the Viewer reads. */
async function refusal(w: Install, operationName: string, query: string, variables: Record<string, unknown>) {
  const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12" }, body: JSON.stringify({ operationName, query, variables }) }, w.h);
  const body = (typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { errors?: { message: string }[] };
  return body.errors?.[0]?.message;
}

for (const keys of ["ThePornDB alone", "both keys"] as const) {
  describe(`a ThePornDB Scene's Tag, with ${keys}`, () => {
    it("has the id ThePornDB's Tags tab gives it, opens, lists its Scenes and is starred", withClock(T0, async () => {
      const w = await install(keys);
      const id = await idOnScene(w, "Noon Light", "Video Podcast");
      assert.equal(id, idOf(podcast));
      assert.equal((await open(w, id))?.name, "Video Podcast");
      assert.deepEqual(await titles(w, id), ["Morning Light", "Noon Light"]);
      assert.deepEqual({ ...(await star(w, id)), __typename: undefined }, { id, favorite: true, __typename: undefined });
      assert.equal((await open(w, id))?.favorite, true);
      assert.deepEqual(await tagsTab(w, null, { filter_favorites: true }), [{ id, name: "Video Podcast", favorite: true }]);
      assert.deepEqual(w.stash.notIds, []);
    }));

    it("opens, lists and is starred by its bare name as by its id", withClock(T0, async () => {
      const w = await install(keys);
      assert.equal((await open(w, "Video Podcast"))?.id, idOf(podcast));
      assert.deepEqual(await titles(w, "Video Podcast"), ["Morning Light", "Noon Light"]);
      assert.equal((await star(w, "Video Podcast")).id, idOf(podcast));
      assert.equal((await open(w, idOf(podcast)))?.favorite, true);
      await star(w, "Video Podcast", false);
      assert.equal((await open(w, idOf(podcast)))?.favorite, false);
      assert.deepEqual(w.stash.notIds, []);
    }));

    it("is found by name from what an earlier build kept, with no Scene written again", withClock(T0, async () => {
      const w = await install(keys);
      for (const key of await w.h.kv.list("theporndb/names/tag-ids")) await w.h.kv.delete(key);
      restartInstanceForTest(w.h);
      const before = JSON.stringify(w.h.storedItems(KIND));
      assert.equal(await idOnScene(w, "Noon Light", "Video Podcast"), idOf(podcast));
      assert.equal(JSON.stringify(w.h.storedItems(KIND)), before);
    }));

    it("one no kept ThePornDB Scene names is asked of ThePornDB by name", withClock(T0, async () => {
      const w = await install(keys);
      assert.equal(await idOnScene(w, "Old Party", "Poolside"), "Poolside");
      assert.equal((await star(w, "Poolside")).id, idOf(poolside));
      assert.equal((await open(w, "Poolside"))?.id, idOf(poolside));
      assert.equal(await idOnScene(w, "Old Party", "Poolside"), idOf(poolside), "and its Scenes give its id from then on");
      assert.deepEqual(await titles(w, idOf(poolside)), ["Old Party"]);
    }));

    it("one neither source knows by name lists its Scenes, and says it cannot be starred", withClock(T0, async () => {
      const w = await install(keys);
      const why = keys === "both keys" ? "neither StashDB nor ThePornDB has a Tag of this name" : "ThePornDB has no Tag of this name";
      const id = await idOnScene(w, "Old Party", "Renamed Since");
      assert.deepEqual(await titles(w, id), ["Old Party"]);
      const opened = await open(w, id);
      assert.equal(opened?.name, "Renamed Since");
      assert.equal(opened?.favorite, false);
      assert.ok(opened?.created_at, "StashFlow fails on a null date");
      assert.equal(opened?.description, `This Tag cannot be starred: ${why}.`);
      assert.equal(await refusal(w, "UpdateTagFavorite", STAR, { id, favorite: true }), `This Tag cannot be starred: ${why}.`);
      assert.equal(await open(w, "No Scene Has This"), null);
      assert.deepEqual(w.stash.notIds, []);
    }));

    it("a Performer's or Studio's bare name opens as nothing and is never asked of StashDB as an id", withClock(T0, async () => {
      const w = await install(keys);
      const asked: string[] = [];
      const http = (w.h as unknown as { http: { fetch: (r: HostFetchRequest) => unknown } }).http;
      const fetch = http.fetch.bind(http);
      http.fetch = (r) => {
        if (String(r.body ?? "").includes("Some Name")) asked.push(String(r.body));
        return fetch(r);
      };
      assert.equal((await stashGraphQL(w, "FindPerformer", "query FindPerformer($id: ID!) { findPerformer(id: $id) { id name } }", { id: "Some Name" })).findPerformer, null);
      assert.equal((await stashGraphQL(w, "FindStudio", "query FindStudio($id: ID!) { findStudio(id: $id) { id name } }", { id: "Some Name" })).findStudio, null);
      for (const criterion of ["performers", "studios"]) {
        const found = (await stashGraphQL(w, "FindScenes", SCENES, { filter: { page: 1, per_page: 25 }, scene_filter: { [criterion]: { value: ["Some Name"], modifier: "INCLUDES" } } })).findScenes as { scenes: unknown[] };
        assert.deepEqual(found.scenes, [], criterion);
      }
      assert.deepEqual(asked, []);
    }));
  });
}

describe("a Tag both sources have", () => {
  it("is StashDB's with both keys, by its name too, and ThePornDB's once StashDB's key is gone", withClock(T0, async () => {
    const w = await install("both keys");
    assert.equal(await idOnScene(w, "Morning Light", "Outdoors"), OUTDOORS);
    assert.equal((await open(w, "Outdoors"))?.id, OUTDOORS);
    assert.equal((await star(w, "Outdoors")).id, OUTDOORS);
    assert.deepEqual(await tagsTab(w, "Outdoors"), [{ id: OUTDOORS, name: "Outdoors", favorite: true }]);
    w.h.secrets.delete(API_KEY_SECRET);
    restartInstanceForTest(w.h);
    const id = await idOnScene(w, "Morning Light", "Outdoors");
    assert.equal((await open(w, id))?.name, "Outdoors", "no dead link");
    assert.equal((await star(w, id)).id, (await tagsTab(w, "Outdoors"))[0]!.id);
  }));

  it("keeps its name, and is not starred as ThePornDB's, while StashDB cannot say whether it has it", withClock(T0, async () => {
    const w = await install("both keys");
    await w.h.kv.delete("stash/tag-ids");
    restartInstanceForTest(w.h);
    w.stash.down = true;
    assert.equal(await idOnScene(w, "Morning Light", "Video Podcast"), "Video Podcast");
    assert.deepEqual(await titles(w, "Video Podcast"), ["Morning Light", "Noon Light"]);
    const opened = await open(w, "Video Podcast");
    assert.deepEqual([opened?.name, opened?.description], ["Video Podcast", null]);
    assert.equal(await refusal(w, "UpdateTagFavorite", STAR, { id: "Video Podcast", favorite: true }), "This Tag was not starred: its Catalogue source did not answer. Try again shortly.");
  }));

  it("StashDB renamed opens under its new name with the Scenes of the old, and its old name lets go of it", withClock(T0, async () => {
    const w = await install("both keys");
    assert.equal(await idOnScene(w, "Morning Light", "Outdoors"), OUTDOORS);
    for (const s of w.db.scenes) s.tags = s.tags.map((t) => (t.id === OUTDOORS ? { ...t, name: "Open Air" } : t));
    restartInstanceForTest(w.h);
    assert.equal((await open(w, OUTDOORS))?.name, "Open Air");
    assert.deepEqual(await titles(w, OUTDOORS), ["Morning Light", "Pool Party"]);
    assert.notEqual(await idOnScene(w, "Morning Light", "Outdoors"), OUTDOORS);
    assert.deepEqual(await titles(w, "Outdoors"), ["Morning Light", "Pool Party"]);
    restartInstanceForTest(w.h);
    mock.timers.setTime(Date.now() + 25 * 3_600_000);
    await scenes(w);
    assert.deepEqual(await titles(w, OUTDOORS), ["Morning Light", "Pool Party"], "still, once the old name was asked about again");
    const without = (await stashGraphQL(w, "FindScenes", SCENES, { filter: { page: 1, per_page: 25 }, scene_filter: { tags: { value: [OUTDOORS], modifier: "EXCLUDES" } } })).findScenes as { scenes: { title: string }[] };
    assert.deepEqual(without.scenes.map((s) => s.title).sort(), ["Noon Light", "Old Party"]);
  }));
});

describe("a ThePornDB Tag's id lost from the ids kept by name", () => {
  for (const keys of ["ThePornDB alone", "both keys"] as const) {
    it(`comes back when the Tag is opened, with ${keys}`, withClock(T0, async () => {
      const w = await install(keys);
      await scenes(w);
      // As two writes at once leave it: the name kept by id, and gone from the ids by name.
      for (const key of await w.h.kv.list("theporndb/names/tag-ids/")) await w.h.kv.put(key, "{}");
      restartInstanceForTest(w.h);
      assert.equal(await idOnScene(w, "Noon Light", "Video Podcast"), "Video Podcast");
      assert.equal((await open(w, "Video Podcast"))?.id, idOf(podcast));
      restartInstanceForTest(w.h);
      assert.equal(await idOnScene(w, "Noon Light", "Video Podcast"), idOf(podcast));
    }));
  }
});

describe("Favourites only, with both keys", () => {
  it("lists a starred Performer and Studio only ThePornDB has, by the names kept Scenes gave", withClock(T0, async () => {
    const w = await install("both keys");
    const vera = `tpdb-${tpdbUuid(7, 2)}`;
    await rememberThePornDBNames(w.h, [["performer", vera, "Vera Lane"]]);
    await stashGraphQL(w, "UpdatePerformerFavorite", "mutation UpdatePerformerFavorite($id: ID!, $favorite: Boolean!) { performerUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: vera, favorite: true });
    type Row = { id: string; name: string; favorite: boolean; created_at: string | null };
    const rows = (list: Row[]) => list.map(({ id, name, favorite, created_at }) => [id, name, favorite, created_at !== null]);
    const performers = (await stashGraphQL(w, "FindPerformers", "query FindPerformers($filter: FindFilterType, $performer_filter: PerformerFilterType) { findPerformers(filter: $filter, performer_filter: $performer_filter) { count performers { id name favorite created_at } } }", { filter: { page: 1, per_page: 25 }, performer_filter: { filter_favorites: true } })).findPerformers as { count: number; performers: Row[] };
    assert.deepEqual([performers.count, rows(performers.performers)], [1, [[vera, "Vera Lane", true, true]]]);
    const studios = (await stashGraphQL(w, "FindStudios", "query FindStudios($filter: FindFilterType, $studio_filter: StudioFilterType) { findStudios(filter: $filter, studio_filter: $studio_filter) { count studios { id name favorite created_at } } }", { filter: { page: 1, per_page: 25, sort: "name" }, studio_filter: { favorite: true } })).findStudios as { count: number; studios: Row[] };
    assert.deepEqual([studios.count, rows(studios.studios)], [1, [[`tpdb-${solo.uuid}`, "Solo Lounge", true, true]]]);
  }));
});
