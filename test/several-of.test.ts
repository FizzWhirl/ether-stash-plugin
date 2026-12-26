// StashFlow v1.43.0's several-of Scene criteria the plugin had wrong or refused (2026-11-25):
// a Studio with its sub-studios (`depth`), Galleries left out, and Groups left out, "in none" or
// "in any". Measured on live first: a network with depth found 1 Scene. Galleries were removed later
// the same day.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import { TRENDING_KEY } from "../src/catalogue/trending.ts";
import { PREPARED_KEY } from "../src/playback/prepared.ts";
import { countRecords } from "../src/stash/counts.ts";
import { answer } from "../src/stash/graphql.ts";
import { forEther } from "../src/stash/browse-match.ts";
import { sceneQuery } from "../src/stash/scenes.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const A = "0a0a0a0a-0000-4000-8000-000000000001";
const B = "0b0b0b0b-0000-4000-8000-000000000002";
const names = async (_k: string, ids: string[]) => ids.map((id) => ({ "st-net": "Network A", "st-0": "Studio 0", "st-1": "Studio 1" })[id] ?? id);

describe("a Studio with its sub-studios", () => {
  const isNetwork = async (n: string) => n === "Network A";
  it("reads a network with depth as its sub-studios' Scenes and its own, in one any-of across fields", async () => {
    const plan = await sceneQuery({}, { studios: { value: ["st-net"], modifier: "INCLUDES", depth: -1 } }, { names, isNetwork });
    assert.equal(plan.query.facets, undefined);
    assert.deepEqual(plan.query.anyOf, [[{ field: "network", values: ["Network A"] }, { field: "studio", values: ["Network A"] }]]);
    const own = await sceneQuery({}, { studios: { value: ["st-net"], modifier: "INCLUDES", depth: 0 } }, { names, isNetwork });
    assert.deepEqual(own.query.anyOf, plan.query.anyOf, "whatever the depth, as the sources list and count it");
    const left = await sceneQuery({}, { studios: { value: ["st-net"], modifier: "EXCLUDES", depth: 0 } }, { names, isNetwork });
    assert.deepEqual(left.query.excludeFacets, { studio: ["Network A"] }, "left out without depth, only its own go");
    const plain = await sceneQuery({}, { studios: { value: ["st-1"], modifier: "INCLUDES", depth: -1 } }, { names, isNetwork });
    assert.deepEqual(plain.query.facets, { studio: ["Studio 1"] }, "a Studio with no sub-studios is itself");
  });

  it("asks a network with other Studios as one group, and leaves a network and its sub-studios out", async () => {
    const both = await sceneQuery({}, { studios: { value: ["st-net", "st-1"], modifier: "INCLUDES", depth: -1 } }, { names, isNetwork });
    assert.deepEqual(both.query.anyOf, [[{ field: "network", values: ["Network A"] }, { field: "studio", values: ["Network A", "Studio 1"] }]]);
    const out = await sceneQuery({}, { studios: { value: ["st-net"], modifier: "EXCLUDES", depth: -1 } }, { names, isNetwork });
    assert.deepEqual(out.query.excludeFacets, { network: ["Network A"], studio: ["Network A"] });
  });

  it("finds a network's own Scenes beside its sub-studios', and other Studios asked with it", async () => {
    const scenes: StashScene[] = Array.from({ length: 4 }, (_, n) => FakeStashDB.scene(n, Date.UTC(2026, 0, 1 + n)));
    scenes[0]!.studio = { id: "st-sub", name: "Sub A", parent: { id: "st-net", name: "Network A" } } as StashScene["studio"];
    scenes[1]!.studio = { id: "st-net", name: "Network A" } as StashScene["studio"];
    scenes[2]!.studio = { id: "st-1", name: "Studio 1" } as StashScene["studio"];
    scenes[3]!.studio = { id: "st-0", name: "Studio 0" } as StashScene["studio"];
    const items = scenes.map((s) => sceneToItem(s, true));
    const ether = etherBrowse(items);
    const plan = await sceneQuery({}, { studios: { value: ["st-net", "st-1"], modifier: "INCLUDES", depth: -1 } }, { names, isNetwork });
    const page = ether.browse("scene", forEther(plan.query));
    assert.deepEqual(page.items.map((i) => i.id).sort(), [scenes[0]!.id, scenes[1]!.id, scenes[2]!.id].sort());
  });
});

describe("Galleries", () => {
  it("are none (removed 2026-11-25): no Scene is in one", async () => {
    const plan = (galleries: Record<string, unknown>) => sceneQuery({}, { galleries }, { names });
    assert.equal((await plan({ value: [`g-${A}`], modifier: "INCLUDES" })).empty, true);
    assert.equal((await plan({ value: [`g-${A}`, `g-${B}`], modifier: "INCLUDES_ALL" })).empty, true);
    assert.equal((await plan({ value: [], modifier: "NOT_NULL" })).empty, true);
    for (const kept of [{ value: [`g-${A}`], modifier: "EXCLUDES" }, { value: [], modifier: "IS_NULL" }, { value: [], modifier: "INCLUDES", excludes: [`g-${B}`] }]) {
      const p = await plan(kept);
      assert.equal(p.empty, false, JSON.stringify(kept));
      assert.equal(p.query.excludeFacets, undefined);
    }
  });
});

describe("Groups left out, in none or in any", () => {
  async function setUp() {
    const scenes: StashScene[] = Array.from({ length: 12 }, (_, n) => FakeStashDB.scene(n, Date.UTC(2026, 0, 1)));
    const items = scenes.map((s, n) => sceneToItem(s, n % 2 === 0));
    const host = new MemoryHost();
    host.secrets.set(API_KEY_SECRET, "key");
    (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: etherBrowse(items).browse };
    for (const [k, v] of countRecords(items)) await host.kv.put(k, v);
    await host.kv.put(TRENDING_KEY, JSON.stringify({ at: 1, tried: 1, ids: ["s1", "s2", "s3"] }));
    await host.kv.put(PREPARED_KEY, JSON.stringify({ entries: [{ id: "s4", at: 1 }] }));
    return host;
  }
  const ids = async (host: MemoryHost, groups: Record<string, unknown>) => {
    const r = (await answer(host, { operationName: "FindScenes", variables: { filter: { per_page: 50 }, scene_filter: { groups } } }, { names })) as { data?: any; errors?: { message: string }[] };
    if (r.errors) return r.errors[0]!.message;
    return (r.data.findScenes.scenes as { id: string }[]).map((s) => s.id).sort();
  };

  it("leaves a Group's Scenes out", async () => {
    const host = await setUp();
    const got = await ids(host, { value: ["trending"], modifier: "EXCLUDES" });
    assert.ok(Array.isArray(got) && got.length === 9 && !got.some((id) => ["s1", "s2", "s3"].includes(id)), JSON.stringify(got));
  });

  it("finds the Scenes in no listed Group, or in any", async () => {
    const host = await setUp();
    const none = await ids(host, { value: [], modifier: "IS_NULL" });
    assert.ok(Array.isArray(none) && none.length === 8 && !none.some((id) => ["s1", "s2", "s3", "s4"].includes(id)), JSON.stringify(none));
    assert.deepEqual(await ids(host, { value: [], modifier: "NOT_NULL" }), ["s1", "s2", "s3", "s4"]);
  });
});

describe("production date", () => {
  it("asks Ether for the item's production field, a range as the release date is", async () => {
    const plan = await sceneQuery({}, { production_date: { value: "2024-01-01", value2: "2024-12-31", modifier: "BETWEEN" } }, { names });
    const range = plan.query.facets?.production;
    assert.equal(range?.length, 1);
    assert.equal(range![0], `${Date.UTC(2024, 0, 1) / 1000}..${Date.UTC(2024, 11, 31) / 1000 + 86_399}`);
    const not = await sceneQuery({}, { production_date: { value: "2024-01-01", value2: "2024-12-31", modifier: "NOT_BETWEEN" } }, { names });
    assert.equal(not.query.facets?.production?.length, 2, "before or after");
  });
});
