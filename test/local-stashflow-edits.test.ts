// StashFlow edits for Local Scenes (local library ticket 13): StashFlow's scene edit screen saves
// with `SceneUpdate` (StashFlow 1.44.0, `saveScrapedScene`): `id`, `organized: true`, the full
// `performer_ids` and `tag_ids`, and `title`, `details`, `date`, `urls`, `studio_id` only when
// set. A Local Scene takes it, with Catalogue ids only, through the console editor's write; a
// StashDB Scene stays rating-only. Driven through the plugin's GraphQL answer as StashFlow asks it
// (MemoryHost, FakeStashDB, the folders fake), asserting what StashFlow and Ether then show.
// The Saves are the Viewer's the Owner named in settings; who may save is `local-owner-edits.test.ts`.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { localScanStep } from "../src/local/scan.ts";
import { answer } from "../src/stash/graphql.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { facetFilter, MemoryHost } from "../src/testing/memory-host.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";

const ROOT = "/Volumes/media/own";
const MD5 = "9e107d9d372bb6826bd81d3542a419d6";
const LOCAL = `local-${MD5}`;
const STASHDB_SCENE = "11111111-1111-4111-8111-111111111111";
const FILE = "Brazzers Exxtra - 2024-03-15 - Nomi Carter - Pool Day.mp4";

const performer = (id: string, name: string) => ({
  as: null,
  performer: { id, name, aliases: [], disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null },
});

/** A Catalogue Scene (StashDB's) that makes its Studio, Performers and Tags known. */
const catalogueScene = (): StashScene =>
  ({
    id: STASHDB_SCENE,
    title: "Garden Party",
    release_date: "2023-01-01",
    production_date: null,
    duration: 1800,
    code: null,
    director: null,
    details: null,
    deleted: false,
    created: "2026-11-01T00:00:00Z",
    updated: "2026-11-01T00:00:00Z",
    urls: [],
    studio: { id: "st-bx", name: "Brazzers Exxtra", parent: null },
    performers: [performer("p-nomi", "Nomi Carter"), performer("p-kira", "Kira Noir")],
    tags: [
      { id: "t-pool", name: "Pool" },
      { id: "t-outdoors", name: "Outdoors" },
    ],
    images: [],
  }) as unknown as StashScene;

const video = (): FakeFile => ({ size: 700_000_000, mtime: 1_732_000_000, md5: MD5, video: { durationSec: 1260, width: 1280, height: 720 } });

const values = (item: KindItemInput, field: string): string[] => {
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

async function setup() {
  const host = new MemoryHost({ folders: { [ROOT]: { [FILE]: video() } } });
  const h = host as unknown as Record<string, unknown>;
  // The Owner named Viewer 7 as the one who may edit from StashFlow (#208, `local-owner-edits.test.ts`).
  h.settings = { get: () => ({ localEditInApp: true, localEditViewer: 7 }) };
  h.kinds = {
    ...host.kinds,
    browse: (kind: string, q: KindBrowseQuery) => {
      const list = host.storedItems(kind).filter(facetFilter(q, values));
      return { items: list.slice(0, q.limit ?? 200), total: list.length };
    },
  };
  h.frontend = { streamURL: (ref: string) => ({ url: `/stash/.ether-media/ticket-for-${ref.split(":").at(-1)}` }) };
  const db = new FakeStashDB();
  db.scenes = [catalogueScene()];
  for (let i = 0; i < 50; i++) if ((await localScanStep(host, { stashdb: db })).done) break;
  // The StashDB Scene is in the library too.
  await host.kinds.upsert("scene", [{ id: STASHDB_SCENE, level: "scene", playable: true, title: "Garden Party", fields: { stashId: STASHDB_SCENE } }]);
  return { host, db };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

const SAVE = `mutation SceneUpdate($input: SceneUpdateInput!) { sceneUpdate(input: $input) { id __typename } __typename }`;

/** A `SceneUpdate` as StashFlow sends it, from Viewer 7. */
async function save(ctx: Ctx, input: Record<string, unknown>, viewer: string | null = "7") {
  return (await answer(ctx.host, { operationName: "SceneUpdate", query: SAVE, variables: { input } }, { stashdb: ctx.db, viewer })) as {
    data?: { sceneUpdate: Record<string, unknown> };
    errors?: { message: string; extensions: { code: string } }[];
  };
}

const SCENE_QUERY = `query FindScene($id: ID) { findScene(id: $id) { id title date details rating100 studio { id name } performers { id name }
  tags { name } } }`;

/** The Scene as StashFlow shows it to Viewer 7. */
async function shown(ctx: Ctx, id = LOCAL): Promise<Record<string, any>> {
  const r = (await answer(ctx.host, { operationName: "FindScene", query: SCENE_QUERY, variables: { id } }, { stashdb: ctx.db, viewer: "7", names: async () => [] })) as {
    data?: { findScene: Record<string, any> | null };
    errors?: unknown;
  };
  assert.equal(r.errors, undefined);
  const scene = r.data!.findScene!;
  return {
    title: scene.title,
    date: scene.date,
    details: scene.details,
    rating100: scene.rating100,
    studio: scene.studio ? scene.studio.id : null,
    performers: (scene.performers as { id: string }[]).map((p) => p.id),
    tags: (scene.tags as { name: string }[]).map((t) => t.name),
  };
}

const item = (ctx: Ctx, id = LOCAL) => ctx.host.storedItems("scene").find((i) => i.id === id)!;

describe("StashFlow's Save on a Local Scene", () => {
  it("is applied and answered, as StashFlow sends it", async () => {
    const ctx = await setup();
    const r = await save(ctx, {
      id: LOCAL,
      organized: true,
      title: "Pool Day at Noon",
      details: "Shot in the garden.",
      date: "2024-03-16",
      studio_id: "st-bx",
      performer_ids: ["p-kira", "p-nomi"],
      tag_ids: ["t-pool", "t-outdoors"],
    });
    assert.equal(r.errors, undefined);
    assert.deepEqual(r.data!.sceneUpdate, { id: LOCAL, __typename: "Scene" });
    assert.deepEqual(await shown(ctx), {
      title: "Pool Day at Noon",
      date: "2024-03-16",
      details: "Shot in the garden.",
      rating100: null,
      studio: "st-bx",
      performers: ["p-kira", "p-nomi"],
      tags: ["Pool", "Outdoors"],
    });
    assert.equal(item(ctx).title, "Pool Day at Noon");
    assert.deepEqual(values(item(ctx), "performers"), ["Kira Noir", "Nomi Carter"]);
    assert.deepEqual(values(item(ctx), "guessed"), [], "every edited detail is confirmed");
  });

  it("with a title and Performers only leaves the rest, and the Tags it sends (none) replace them", async () => {
    const ctx = await setup();
    await save(ctx, { id: LOCAL, organized: true, performer_ids: ["p-nomi"], tag_ids: ["t-pool"] });
    const before = await shown(ctx);
    assert.deepEqual(before.tags, ["Pool"]);
    const r = await save(ctx, { id: LOCAL, organized: true, title: "Just a title", performer_ids: ["p-kira"], tag_ids: [] });
    assert.equal(r.errors, undefined);
    assert.deepEqual(await shown(ctx), { ...before, title: "Just a title", performers: ["p-kira"], tags: [] });
    assert.deepEqual(values(item(ctx), "guessed"), ["Date", "Studio"]);
  });

  it("moves the Scene's updated_at to the time of the Save, and leaves created_at", async () => {
    // Live trial 2026-11-27: updated_at stayed the same, and StashFlow may cache by it.
    const ctx = await setup();
    const times = async () => {
      const r = (await answer(ctx.host, { operationName: "FindScene", query: `query FindScene($id: ID) { findScene(id: $id) { created_at updated_at } }`, variables: { id: LOCAL } }, { stashdb: ctx.db, viewer: "7", names: async () => [] })) as { data: { findScene: { created_at: string; updated_at: string } } };
      const { created_at, updated_at } = r.data.findScene;
      return { created_at, updated_at };
    };
    const before = await times();
    const at = Date.parse(before.created_at) + 3_600_000;
    const realNow = Date.now;
    Date.now = () => at;
    try {
      assert.equal((await save(ctx, { id: LOCAL, organized: true, title: "Pool Day at Noon", performer_ids: [], tag_ids: [] })).errors, undefined);
    } finally {
      Date.now = realNow;
    }
    assert.deepEqual(await times(), { created_at: before.created_at, updated_at: new Date(at).toISOString() });
  });

  it("still takes a rating alone, for the Viewer who rates", async () => {
    const ctx = await setup();
    assert.equal((await save(ctx, { id: LOCAL, rating100: 80 })).errors, undefined);
    assert.equal((await shown(ctx)).rating100, 80);
  });

  it("refuses a bad date, and saves nothing", async () => {
    const ctx = await setup();
    const before = await shown(ctx);
    const r = await save(ctx, { id: LOCAL, organized: true, title: "x", date: "15.03.2024", performer_ids: [], tag_ids: [] });
    assert.match(r.errors![0]!.message, /not a date/);
    assert.deepEqual(await shown(ctx), before);
  });
});

describe("a Local Scene's Performers", () => {
  const photo = "https://stashdb.org/images/aaaaaaaa-0000-4000-8000-000000000001";
  const photos = async (ctx: Ctx) => {
    const r = (await answer(ctx.host, { operationName: "FindScene", query: `query FindScene($id: ID) { findScene(id: $id) { performers { id image_path } } }`, variables: { id: LOCAL } }, { stashdb: ctx.db, viewer: "7", names: async () => [] })) as { data: { findScene: { performers: { id: string; image_path: string | null }[] } } };
    return r.data.findScene.performers.map(({ id, image_path }) => ({ id, image_path }));
  };

  it("show StashDB's photo, as on a StashDB Scene, asked of StashDB once", async () => {
    // Live trial 2026-11-27: a Local Scene's Performer had no image_path.
    const ctx = await setup();
    ctx.db.details.performer = (p) => (p.id === "p-nomi" ? { images: [{ url: photo, width: 600 }] } : {});
    await save(ctx, { id: LOCAL, organized: true, performer_ids: ["p-nomi", "p-kira"], tag_ids: [] });
    const want = [
      { id: "p-nomi", image_path: `${photo}?size=600` },
      { id: "p-kira", image_path: null },
    ];
    ctx.db.performersByIdAsked = [];
    assert.deepEqual(await photos(ctx), want);
    assert.deepEqual(await photos(ctx), want);
    assert.deepEqual(ctx.db.performersByIdAsked, [["p-nomi", "p-kira"]]);
  });

  it("show without a photo while StashDB does not answer, asked for only briefly and not again for some minutes", async () => {
    const ctx = await setup();
    ctx.db.details.performer = () => ({ images: [{ url: photo, width: 600 }] });
    await save(ctx, { id: LOCAL, organized: true, performer_ids: ["p-nomi"], tag_ids: [] });
    const answers = ctx.db.performersById.bind(ctx.db);
    const timeouts: (number | undefined)[] = [];
    ctx.db.performersById = async (_ids, timeoutMs) => {
      timeouts.push(timeoutMs);
      throw new Error("StashDB unreachable: context deadline exceeded");
    };
    const realNow = Date.now;
    try {
      assert.deepEqual(await photos(ctx), [{ id: "p-nomi", image_path: null }]);
      assert.deepEqual(await photos(ctx), [{ id: "p-nomi", image_path: null }]);
      assert.deepEqual(timeouts, [2_000]);
      ctx.db.performersById = answers;
      const at = realNow() + 6 * 60_000;
      Date.now = () => at;
      assert.deepEqual(await photos(ctx), [{ id: "p-nomi", image_path: `${photo}?size=600` }]);
    } finally {
      Date.now = realNow;
    }
  });
});

describe("Catalogue ids only", () => {
  it("refuses a Studio, Performer or Tag id the Catalogue does not have, and saves nothing", async () => {
    const ctx = await setup();
    const before = await shown(ctx);
    for (const more of [{ studio_id: "st-nowhere" }, { performer_ids: ["p-kira", "p-nobody"] }, { performer_ids: [LOCAL] }, { tag_ids: ["t-pool", "t-made-up"] }]) {
      const r = await save(ctx, { id: LOCAL, organized: true, title: "New title", performer_ids: [], tag_ids: [], ...more });
      assert.equal(r.errors?.[0]?.extensions.code, "NOT_FOUND", JSON.stringify(more));
      assert.match(r.errors![0]!.message, /Nothing was saved\. No (Studio|Performer|Tag) in the Catalogue has the id/);
    }
    assert.deepEqual(await shown(ctx), before);
  });
});

describe("a Tag no source gives an id", () => {
  it("is kept by the name StashFlow sends back for it; a name the Scene does not carry is refused", async () => {
    const ctx = await setup();
    assert.equal((await save(ctx, { id: LOCAL, organized: true, title: "Pool Day", performer_ids: [], tag_ids: ["t-pool", "t-outdoors"] })).errors, undefined);
    // StashDB has neither Tag any more: StashFlow then has their names for ids.
    ctx.db.scenes = [];
    const tagsOf = () => item(ctx, LOCAL).fields!.tags;
    assert.deepEqual(tagsOf(), ["Pool", "Outdoors"]);
    assert.equal((await save(ctx, { id: LOCAL, organized: true, title: "Pool Night", performer_ids: [], tag_ids: ["Outdoors"] })).errors, undefined);
    assert.deepEqual([item(ctx, LOCAL).title, tagsOf()], ["Pool Night", ["Outdoors"]]);
    const r = await save(ctx, { id: LOCAL, organized: true, title: "Nothing", performer_ids: [], tag_ids: ["Outdoors", "Poolside"] });
    assert.match(r.errors![0]!.message, /No Tag in the Catalogue has the id Poolside/);
    assert.equal(item(ctx, LOCAL).title, "Pool Night");
  });
});

describe("a StashDB Scene", () => {
  it("refuses the same Save as read-only, as today", async () => {
    const ctx = await setup();
    const r = await save(ctx, { id: STASHDB_SCENE, organized: true, title: "Mine now", performer_ids: ["p-kira"], tag_ids: [] });
    assert.equal(r.errors?.[0]?.extensions.code, "READ_ONLY");
    assert.equal(item(ctx, STASHDB_SCENE).title, "Garden Party");
  });

  it("still takes a rating", async () => {
    const ctx = await setup();
    assert.equal((await save(ctx, { id: STASHDB_SCENE, rating100: 60 })).errors, undefined);
  });
});
