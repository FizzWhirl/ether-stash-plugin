// A ThePornDB id (`tpdb-<uuid>`) is never reported or fetched as a StashDB id (ADR-0008, #5):
// each place that took any UUID for StashDB's reads the source from the id instead.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem, stashImageId } from "../src/catalogue/item.ts";
import type { KindBrowseQuery } from "../src/host.ts";
import { answer } from "../src/stash/graphql.ts";
import { isSceneId, isStashDbId, isThePornDbId, sourceOfId } from "../src/catalogue/scene-id.ts";
import { findPerformer, findStudio, findTag } from "../src/stash/directory.ts";
import { stashRoute } from "../src/stash/routes.ts";
import { sceneQuery, type NameLookup } from "../src/stash/scenes.ts";
import { stashIdOf, THEPORNDB_URL } from "../src/stash/stash-ids.ts";
import { tagIds } from "../src/stash/tag-ids.ts";
import { ViewerState } from "../src/stash/viewer-state.ts";
import { STASHDB_URL } from "../src/stashdb/client.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const UUID = "1f0c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const TPDB = `tpdb-${UUID}`;

describe("an id names its source", () => {
  it("tells a ThePornDB id from a StashDB and a Local Scene id", () => {
    assert.equal(sourceOfId(UUID), "stashdb");
    assert.equal(sourceOfId(TPDB), "theporndb");
    assert.equal(sourceOfId(`local-${"0".repeat(32)}`), "local");
    assert.equal(isStashDbId(TPDB), false, "never a StashDB id");
    assert.equal(isThePornDbId(TPDB), true);
    assert.equal(isThePornDbId(UUID), false);
    assert.equal(isSceneId(TPDB), true, "a Scene id the adapter's routes take");
  });

  it("reports a ThePornDB id's stash_ids at ThePornDB, with its bare UUID", () => {
    assert.deepEqual(stashIdOf(TPDB), { endpoint: THEPORNDB_URL, stash_id: UUID });
    assert.deepEqual(stashIdOf(UUID), { endpoint: STASHDB_URL, stash_id: UUID });
    assert.equal(stashIdOf(`local-${"0".repeat(32)}`), null);
  });

  it("shows StashFlow a ThePornDB Scene's stash_ids at ThePornDB, and no StashDB path", async () => {
    const host = new MemoryHost();
    const ether = etherBrowse([sceneToItem({ ...FakeStashDB.scene(1, T0), id: TPDB }, false)]);
    const h = host as unknown as Record<string, unknown>;
    h.kinds = { ...host.kinds, browse: (kind: string, q: KindBrowseQuery) => ether.browse(kind, q) };
    const query = `query FindScene($id: ID) { findScene(id: $id) { id files { path } stash_ids { endpoint stash_id } } }`;
    const r = (await answer(host, { operationName: "FindScene", query, variables: { id: TPDB } }, { stashdb: new FakeStashDB(), viewer: "7", names: async () => [] })) as { data: { findScene: { files: { path: string }[]; stash_ids: unknown[] } } };
    assert.deepEqual(r.data.findScene.stash_ids, [{ __typename: "StashID", endpoint: THEPORNDB_URL, stash_id: UUID }]);
    assert.ok(!r.data.findScene.files[0]!.path.startsWith("stashdb:"), r.data.findScene.files[0]!.path);
  });

  it("never takes a ThePornDB id for StashDB's in a StashDB ID filter", async () => {
    const names: NameLookup = async (_k, ids) => ids;
    const asked = async (stash_id_endpoint: Record<string, unknown>) => {
      const plan = await sceneQuery({}, { stash_id_endpoint }, { names });
      return { facets: plan.query.facets, none: plan.empty };
    };
    assert.equal((await asked({ endpoint: STASHDB_URL, stash_id: TPDB, modifier: "EQUALS" })).none, true);
    assert.equal((await asked({ stash_id: TPDB, modifier: "EQUALS" })).none, true, "no endpoint is StashDB's");
    assert.deepEqual((await asked({ endpoint: THEPORNDB_URL, stash_id: UUID, modifier: "EQUALS" })).facets!.stashId, [TPDB], "ThePornDB's own, by its bare UUID");
    assert.deepEqual((await asked({ endpoint: STASHDB_URL, stash_id: UUID, modifier: "EQUALS" })).facets!.stashId, [UUID]);
  });

  it("never reads a ThePornDB image address as a StashDB image, nor fetches a ThePornDB id from StashDB's images", async () => {
    assert.equal(stashImageId(`https://cdn.theporndb.net/scenes/${UUID}`), undefined);
    assert.equal(stashImageId(`https://stashdb.org/images/${UUID}`), UUID);
    const host = new MemoryHost();
    const fetched: string[] = [];
    (host as unknown as { http: unknown }).http = { fetch: async (r: { url: string }) => (fetched.push(r.url), { status: 200, body: "" }) };
    for (const path of ["/studio/x/image", "/performer/x/image", "/studio/x/logo"]) {
      const r = await stashRoute(host, { method: "GET", path, query: { i: TPDB } });
      assert.equal(r.status, 404, path);
    }
    assert.deepEqual(fetched, []);
  });

  it("never asks StashDB for a Performer, Studio or Tag by a ThePornDB id", async () => {
    const host = new MemoryHost();
    const db = new FakeStashDB();
    const asked: string[] = [];
    db.performer = async (id) => (asked.push(id), null);
    db.studio = async (id) => (asked.push(id), null);
    db.tag = async (id) => (asked.push(id), null);
    db.tagsNamed = async (names) => (asked.push(...names), names.map(() => null));
    assert.equal(await findPerformer(host, db, TPDB), null);
    assert.equal(await findStudio(host, db, TPDB), null);
    assert.equal(await findTag(host, db, TPDB), null);
    assert.deepEqual(asked, []);
  });

  it("keeps only StashDB's ids in the Tag id map", async () => {
    const host = new MemoryHost();
    const db = new FakeStashDB();
    db.tagsNamed = async (names) => names.map((name) => ({ id: TPDB, name, aliases: [], description: null }) as never);
    assert.equal((await tagIds(host, db, ["Outdoors"], T0)).size, 0, "another source's id is no StashDB Tag id");
  });

  it("keeps ThePornDB Scenes' watch history apart by their UUIDs, not all under the prefix", async () => {
    const host = new MemoryHost();
    const state = new ViewerState(host.kv, "7");
    await state.update(`tpdb-1${UUID.slice(1)}`, (w) => ({ ...w, plays: 1 }));
    await state.update(`tpdb-2${UUID.slice(1)}`, (w) => ({ ...w, plays: 1 }));
    const keys = (await host.kv.list("watch/7/")).map((k: string | { key: string }) => (typeof k === "string" ? k : k.key));
    assert.deepEqual(keys.sort(), ["watch/7/1", "watch/7/2"]);
  });
});
