// Local Scenes (local library ticket 05): a valid video in the owner's folders that matches no
// StashDB Scene becomes a Local Scene, browsable, filterable and playable in StashFlow and Ether,
// with Watch history, and listed in the add-on's Unmatched Group. Driven through the plugin as
// Ether sees it (MemoryHost, FakeStashDB, the folders fake).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { beforeEach, describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { API_KEY_SECRET, catalogueStep } from "../src/catalogue/job.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { localScanStep } from "../src/local/scan.ts";
import { countLibrary, forgetCounts } from "../src/stash/counts.ts";
import { resolve } from "../src/playback/resolve.ts";
import { UNMATCHED_GROUP } from "../src/stash/groups.ts";
import { answer } from "../src/stash/graphql.ts";
import { stashRoute } from "../src/stash/routes.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB, T0 } from "../src/testing/fake-stashdb.ts";
import { facetFilter, MemoryHost } from "../src/testing/memory-host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const ROOT = "/Volumes/media/own";
const MD5 = "9e107d9d372bb6826bd81d3542a419d6";
const LOCAL = `local-${MD5}`;
const FILE = "holidays/Holiday_at.the Lake.mp4";

const video = (durationSec: number, more: Partial<FakeFile> = {}): FakeFile => ({
  size: 700_000_000,
  mtime: 1_732_000_000,
  md5: MD5,
  video: { durationSec, width: 1280, height: 720 },
  ...more,
});

/** A StashDB Scene already in the Catalogue, which no file here matches. */
function catalogueScene(): StashScene {
  const s = FakeStashDB.scene(1, T0);
  s.id = "11111111-1111-4111-8111-111111111111";
  s.title = "Garden Party";
  return s;
}

const values = (item: KindItemInput, field: string): string[] => {
  if (field === "released") return item.released ? [String(item.released)] : [];
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

/**
 * A host with one picked folder and a Catalogue Scene, whose `kinds.browse` answers what the add-on
 * upserted, as Ether does for a Viewer: `hidden(viewer, item)` stands for the owner's Rules and
 * the Viewer's library visibility, which Ether applies to every browse.
 */
function setup(files: Record<string, FakeFile>, hidden: (viewer: string | null, item: KindItemInput) => boolean = () => false) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => ({}) };
  let viewer: string | null = null;
  h.kinds = {
    ...host.kinds,
    browse: (_kind: string, q: KindBrowseQuery) => {
      let list = host.storedItems("scene").filter(facetFilter(q, values)).filter((i) => !hidden(viewer, i));
      if (q.query) {
        const words = q.query.toLowerCase().split(/\s+/).filter(Boolean);
        list = list.filter((i) => words.every((w) => i.title.toLowerCase().includes(w)));
      }
      const start = Number(q.cursor ?? 0);
      const limit = q.limit ?? 200;
      return { items: list.slice(start, start + limit), total: list.length, ...(start + limit < list.length ? { nextCursor: String(start + limit) } : {}) };
    },
  };
  h.frontend = { streamURL: (ref: string) => ({ url: `/stash/.ether-media/ticket-for-${ref.split(":").at(-1)}` }) };
  const db = new FakeStashDB();
  db.scenes = [catalogueScene()];
  void host.kinds.upsert("scene", [sceneToItem(db.scenes[0]!, false)]);
  const asViewer = (v: string | null) => {
    viewer = v;
  };
  return { host, db, asViewer };
}

async function scan(host: MemoryHost, db: FakeStashDB) {
  for (let i = 0; i < 50; i++) if ((await localScanStep(host, { stashdb: db })).done) return;
  throw new Error("the scan did not finish");
}

type Reply = { data?: Record<string, any>; errors?: { message: string }[] };
function gql(ctx: ReturnType<typeof setup>, op: string, variables: Record<string, unknown> = {}, query?: string, viewer: string | null = "7") {
  ctx.asViewer(viewer);
  return answer(ctx.host, { operationName: op, ...(query ? { query } : {}), variables }, { stashdb: ctx.db, viewer, names: async () => [] }) as Promise<Reply>;
}
const ids = (r: Reply) => (r.data!.findScenes.scenes as { id: string }[]).map((s) => s.id);

beforeEach(() => {
  forgetCounts();
});

describe("an unmatched video", () => {
  it("becomes one Local Scene, titled from its file name, with no Studio", async () => {
    const ctx = setup({ [FILE]: video(1260) });
    await scan(ctx.host, ctx.db);
    const query = `query FindScene($id: ID) { findScene(id: $id) { id title organized studio { id } stash_ids { stash_id } } }`;
    const r = await gql(ctx, "FindScene", { id: LOCAL }, query);
    assert.equal(r.errors, undefined);
    const { id, title, organized, studio, stash_ids, created_at } = r.data!.findScene;
    assert.deepEqual({ id, title, organized, studio, stash_ids }, { id: LOCAL, title: "Holiday at the Lake", organized: true, studio: null, stash_ids: [] });
    // Stash has it as `Time!`, and StashFlow fails on a null one.
    assert.ok(created_at, "a time it came");
  });

  it("carries its length in whole minutes, for an Owner's Rules, beside the seconds", async () => {
    const ctx = setup({ [FILE]: video(1259) });
    await scan(ctx.host, ctx.db);
    const fields = ctx.host.storedItems("scene").find((i) => i.id === LOCAL)!.fields as Record<string, unknown>;
    assert.deepEqual([fields.duration, fields.lengthMinutes], [1259, 20]);
  });

  it("is tried again next scan, not made a Local Scene, while StashDB cannot be asked", async () => {
    const ctx = setup({ [FILE]: video(1260) });
    for (let i = 0; i < 50; i++) if ((await localScanStep(ctx.host)).done) break; // no API key
    assert.equal(ctx.host.storedItems("scene").some((i) => i.id === LOCAL), false);
    await scan(ctx.host, ctx.db);
    assert.equal(ctx.host.storedItems("scene").some((i) => i.id === LOCAL), true);
  });
});

describe("a Local Scene", () => {
  it("keeps its one id when its file is scanned again, and a very short video counts too", async () => {
    const short = `local-${"0".repeat(31)}7`;
    const ctx = setup({ [FILE]: video(1260), "clip.mkv": video(4, { md5: "0".repeat(31) + "7", size: 900_000 }) });
    await scan(ctx.host, ctx.db);
    ctx.host.fakeFolders.tree[ROOT]![FILE] = video(1260, { mtime: 1_732_100_000 });
    await scan(ctx.host, ctx.db);
    const local = ctx.host.storedItems("scene").filter((i) => i.id.startsWith("local-")).map((i) => [i.id, i.title]);
    assert.deepEqual(local.sort(), [[short, "clip"], [LOCAL, "Holiday at the Lake"]].sort());
  });

  it("plays its Local file, and keeps plays, resume, O-count and rating per Viewer", async () => {
    const ctx = setup({ [FILE]: video(1260) });
    await scan(ctx.host, ctx.db);
    const stream = await stashRoute(ctx.host, { method: "GET", path: `/scene/${LOCAL}/stream` });
    assert.equal(stream.media?.itemRef, `pk:community.fizzwhirl.stash-apps:scene:${LOCAL}`);
    const item = ctx.host.storedItems("scene").find((i) => i.id === LOCAL)!;
    assert.equal(item.playable, true);
    const played = (await resolve(ctx.host, { item })) as { sources: { pattern: string; path: string; mime: string }[] };
    assert.deepEqual(played.sources.map(({ pattern, path, mime }) => ({ pattern, path, mime })), [{ pattern: "file", path: `${ROOT}/${FILE}`, mime: "video/mp4" }]);

    await gql(ctx, "SceneSaveActivity", { id: LOCAL, resume_time: 95, play_duration: 40 });
    await gql(ctx, "SceneAddPlay", { id: LOCAL });
    await gql(ctx, "SceneAddO", { id: LOCAL });
    await gql(ctx, "SceneUpdate", { input: { id: LOCAL, rating100: 80 } });
    const mine = (await gql(ctx, "FindScene", { id: LOCAL })).data!.findScene;
    assert.deepEqual([mine.resume_time, mine.play_count, mine.o_counter, mine.rating100], [95, 1, 1, 80]);
    const theirs = (await gql(ctx, "FindScene", { id: LOCAL }, undefined, "8")).data!.findScene;
    assert.deepEqual([theirs.resume_time, theirs.play_count, theirs.o_counter, theirs.rating100], [null, 0, 0, null]);
  });

  it("is never searched for among Releases, even when its file is not there", async () => {
    const ctx = setup({ [FILE]: video(1260) });
    await scan(ctx.host, ctx.db);
    const item = ctx.host.storedItems("scene").find((i) => i.id === LOCAL)!;
    const elsewhere = setup({});
    const answered = (await resolve(elsewhere.host, { item })) as { sources?: unknown[]; pending?: boolean };
    assert.equal(answered.pending, undefined, "no Release search for a Scene StashDB does not know");
    assert.deepEqual(answered.sources, []);
  });
});

describe("the Unmatched Group", () => {
  const SHORT = `local-${"0".repeat(31)}7`;
  const twoFiles = () => ({ [FILE]: video(1260), "clip.mkv": video(4, { md5: "0".repeat(31) + "7", size: 900_000 }) });
  const inUnmatched = { groups: { value: [UNMATCHED_GROUP], modifier: "INCLUDES" } };

  it("is listed among the Groups, counting every Local Scene", async () => {
    const ctx = setup(twoFiles());
    await scan(ctx.host, ctx.db);
    const r = await gql(ctx, "FindGroups", { filter: { per_page: 25 } });
    const unmatched = (r.data!.findGroups.groups as { id: string; name: string; scene_count: number }[]).find((g) => g.id === UNMATCHED_GROUP);
    assert.deepEqual([unmatched?.name, unmatched?.scene_count], ["Unmatched", 2]);
  });

  it("is still listed while Local Scenes exist after the folder is unpicked, and not before any exist", async () => {
    const groupIds = async (ctx: ReturnType<typeof setup>) => ((await gql(ctx, "FindGroups", { filter: { per_page: 25 } })).data!.findGroups.groups as { id: string }[]).map((g) => g.id);
    const ctx = setup(twoFiles());
    await scan(ctx.host, ctx.db);
    (ctx.host as unknown as Record<string, unknown>).settings = { get: () => ({}) };
    restartInstanceForTest(ctx.host);
    assert.ok((await groupIds(ctx)).includes(UNMATCHED_GROUP));
    const none = setup({});
    (none.host as unknown as Record<string, unknown>).settings = { get: () => ({}) };
    assert.ok(!(await groupIds(none)).includes(UNMATCHED_GROUP));
  });

  it("lists every Local Scene and nothing else", async () => {
    const ctx = setup(twoFiles());
    await scan(ctx.host, ctx.db);
    const r = await gql(ctx, "FindScenes", { filter: { per_page: 25 }, scene_filter: inUnmatched });
    assert.equal(r.errors, undefined);
    assert.deepEqual(ids(r).sort(), [LOCAL, SHORT].sort());
    assert.equal(r.data!.findScenes.count, 2);
    // Everything else, outside it: the Catalogue's Scene alone.
    const out = await gql(ctx, "FindScenes", { filter: { per_page: 25 }, scene_filter: { groups: { value: [UNMATCHED_GROUP], modifier: "EXCLUDES" } } });
    assert.equal(out.errors, undefined);
    assert.deepEqual(ids(out), ["11111111-1111-4111-8111-111111111111"]);
  });

  it("counts the Local Scenes a scan made since it was last counted", async () => {
    // Live trial 2026-11-27: counted before the first scan, it showed 0 Scenes for minutes after.
    const ctx = setup({});
    await scan(ctx.host, ctx.db);
    const count = async () => ((await gql(ctx, "FindGroups", { filter: { per_page: 25 } })).data!.findGroups.groups as { id: string; scene_count: number }[]).find((g) => g.id === UNMATCHED_GROUP)?.scene_count;
    assert.equal(await count(), 0);
    Object.assign(ctx.host.fakeFolders.tree[ROOT]!, twoFiles());
    await scan(ctx.host, ctx.db);
    assert.equal(await count(), 2);
  });

  it("lists only Local Scenes whatever the query's variables are called, or with its criteria written in", async () => {
    // Live trial 2026-11-27: `$f`/`$s` and written-in arguments listed the whole library.
    const ctx = setup(twoFiles());
    await scan(ctx.host, ctx.db);
    const renamed = `query FindScenes($f: FindFilterType, $s: SceneFilterType) { findScenes(filter: $f, scene_filter: $s) { count scenes { id } } }`;
    const r = await gql(ctx, "FindScenes", { f: { per_page: 25 }, s: inUnmatched }, renamed);
    assert.equal(r.errors, undefined);
    assert.deepEqual(ids(r).sort(), [LOCAL, SHORT].sort());
    const inline = `query FindScenes { findScenes(scene_filter: {groups: {value: ["${UNMATCHED_GROUP}"], modifier: INCLUDES}}, filter: {per_page: 1}) { count scenes { id } } }`;
    const written = await gql(ctx, "FindScenes", {}, inline);
    assert.equal(written.errors, undefined);
    assert.equal(written.data!.findScenes.count, 2);
    assert.equal(ids(written).length, 1);
  });

  it("narrows by the Viewer's other criteria, as any Group does", async () => {
    const ctx = setup(twoFiles());
    await scan(ctx.host, ctx.db);
    const r = await gql(ctx, "FindScenes", { filter: { per_page: 25 }, scene_filter: { ...inUnmatched, duration: { value: 60, modifier: "GREATER_THAN" } } });
    assert.deepEqual(ids(r), [LOCAL]);
  });
});

describe("visibility", () => {
  it("follows the Viewer's library visibility and the owner's Rules, as other Scenes do", async () => {
    // A Rule hiding Local Scenes from Viewer 8 (Ether applies it to every browse).
    const ctx = setup({ [FILE]: video(1260) }, (viewer, item) => viewer === "8" && (item.fields ?? {}).localScene === "yes");
    await scan(ctx.host, ctx.db);
    assert.equal((await gql(ctx, "FindScene", { id: LOCAL }, undefined, "7")).data!.findScene?.id, LOCAL);
    assert.equal((await gql(ctx, "FindScene", { id: LOCAL }, undefined, "8")).data!.findScene, null);
    const theirs = await gql(ctx, "FindScenes", { filter: { per_page: 25 }, scene_filter: { groups: { value: [UNMATCHED_GROUP], modifier: "INCLUDES" } } }, undefined, "8");
    assert.deepEqual(ids(theirs), []);
    const everything = await gql(ctx, "FindScenes", { filter: { per_page: 25 } }, undefined, "8");
    assert.deepEqual(ids(everything), ["11111111-1111-4111-8111-111111111111"]);
  });
});

describe("a StashDB Scene with a Local file", () => {
  const MATCHED = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
  const named = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4";
  const brazzers = () =>
    ({
      ...FakeStashDB.scene(2, T0),
      id: MATCHED,
      title: "Corrupting Abstinence",
      release_date: "2024-03-15",
      duration: 1800,
      studio: { id: "st1", name: "Brazzers Exxtra", parent: null },
      performers: [{ as: null, performer: { id: "p-nomi", name: "Nomi Carter", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
      tags: [],
    }) as unknown as StashScene;

  it("is marked as having a Local file, not as a Local Scene, and stays so when the catalogue writes it", async () => {
    const ctx = setup({ [named]: video(1795) });
    ctx.db.scenes.push(brazzers());
    await scan(ctx.host, ctx.db);
    const marks = () => {
      const f = ctx.host.storedItems("scene").find((i) => i.id === MATCHED)?.fields ?? {};
      return [f.localFile, f.localScene, f.availability];
    };
    assert.deepEqual(marks(), ["yes", undefined, "yes"]);
    ctx.host.secrets.set(API_KEY_SECRET, "key");
    for (let i = 0; i < 100; i++) {
      const step = await catalogueStep(ctx.host, { stashdb: ctx.db });
      if (step.done || step.continueInMs === undefined) break;
    }
    assert.deepEqual(marks(), ["yes", undefined, "yes"]);
    // Not in Unmatched.
    const r = await gql(ctx, "FindScenes", { filter: { per_page: 25 }, scene_filter: { groups: { value: [UNMATCHED_GROUP], modifier: "INCLUDES" } } });
    assert.deepEqual(ids(r), []);
  });
});

describe("Ether's console", () => {
  it("can filter to Local Scenes, and to Scenes with a Local file", async () => {
    const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
    const kind = manifest.ether.contributes.mediaKinds.find((k: { key: string }) => k.key === "scene");
    const field = (key: string) => kind.fields.find((f: { key: string }) => f.key === key);
    for (const key of ["localScene", "localFile"]) {
      assert.deepEqual({ ...field(key), label: undefined }, { key, type: "enum", label: undefined, indexed: true, enum: ["yes", "no"] });
      assert.ok(kind.browse.facets.includes(key), `${key} is a console filter`);
    }
    const ctx = setup({ [FILE]: video(1260) });
    await scan(ctx.host, ctx.db);
    const items = ctx.host.storedItems("scene");
    const marked = (key: string) => items.filter((i) => (i.fields ?? {})[key] === "yes").map((i) => i.id);
    assert.deepEqual([marked("localScene"), marked("localFile")], [[LOCAL], [LOCAL]]);
  });
});

describe("searching by title", () => {
  // Live trial 2026-11-27: "beach" was read as StashDB's Tag Beach, which a Local Scene named
  // after its file does not have, and "random clip" (a learned filler and a filler) as nothing at
  // all, so the search listed the whole library.
  const BEACH = "22222222-2222-4222-8222-222222222222";
  async function beachLibrary(files: Record<string, FakeFile>) {
    const ctx = setup(files);
    const shore = { ...FakeStashDB.scene(3, T0), id: BEACH, title: "Sunny Shore", tags: [{ id: "t-beach", name: "Beach" }] } as unknown as StashScene;
    ctx.db.scenes.push(shore);
    const items = ctx.db.scenes.map((s) => sceneToItem(s, false));
    await ctx.host.kinds.upsert("scene", items);
    await countLibrary(ctx.host.kv, items);
    return ctx;
  }
  const search = async (ctx: ReturnType<typeof setup>, q: string) => {
    const r = await gql(ctx, "FindScenes", { filter: { q, per_page: 25 } });
    assert.equal(r.errors, undefined);
    return { count: r.data!.findScenes.count as number, ids: ids(r) };
  };

  it("finds a Local Scene by a word of its title that is also a Tag, before the Scenes with the Tag", async () => {
    const ctx = await beachLibrary({ "inbox/Beach day.mp4": video(1260) });
    await scan(ctx.host, ctx.db);
    assert.deepEqual(await search(ctx, "beach"), { count: 2, ids: [LOCAL, BEACH] });
  });

  it("finds a Local Scene by its title's words when the rules read every word as filler", async () => {
    const ctx = await beachLibrary({ "misc/random clip.mp4": video(600) });
    await ctx.host.kv.put("words/learned", JSON.stringify({ version: 2, entries: [{ phrase: "random", meaning: { kind: "filler" }, at: T0, from: "random clip" }] }));
    await scan(ctx.host, ctx.db);
    assert.deepEqual(await search(ctx, "random clip"), { count: 1, ids: [LOCAL] });
  });
});

describe("a Local Scene's counts (#141)", () => {
  it("carries the number of Performers and Tags, as a StashDB Scene does, for the count filters", async () => {
    const { localSceneItem } = await import("../src/local/scenes.ts");
    const file = { root: "/v", path: "a.mp4", size: 1, state: "unmatched", md5: "0".repeat(32), probe: { durationSec: 60 }, seenAt: 0 } as Parameters<typeof localSceneItem>[0];
    const two = localSceneItem(file, { title: "A", performers: [{ id: "p1", name: "One" }, { id: "p2", name: "Two" }], tags: [{ id: "t", name: "T" }], guessed: [] });
    assert.deepEqual([two.fields!.performerCount, two.fields!.tagCount], [2, 1]);
    const none = localSceneItem(file, { title: "B", performers: [], guessed: [] });
    assert.deepEqual([none.fields!.performerCount, none.fields!.tagCount], [0, 0]);
  });
});

describe("Local Scenes written in an older shape (#148)", () => {
  it("are written again once at a scan's end, so they gain what the add-on writes now", async () => {
    const { LOCAL_SCENE_SHAPE, LOCAL_SCENE_SHAPE_KEY } = await import("../src/local/scan.ts");
    const ctx = setup({ [FILE]: video(60) });
    await scan(ctx.host, ctx.db);
    assert.equal(await ctx.host.kv.get(LOCAL_SCENE_SHAPE_KEY), String(LOCAL_SCENE_SHAPE), "a first scan wrote them in this shape");
    const stored = () => ctx.host.storedItems("scene").find((i) => i.id === LOCAL)!;
    const old = structuredClone(stored());
    delete (old.fields as Record<string, unknown>).performerCount;
    await ctx.host.kinds.upsert("scene", [old]);
    await scan(ctx.host, ctx.db);
    assert.equal((stored().fields as Record<string, unknown>).performerCount, undefined, "the shape is current: not written again");
    await ctx.host.kv.delete(LOCAL_SCENE_SHAPE_KEY);
    await scan(ctx.host, ctx.db);
    assert.equal((stored().fields as Record<string, unknown>).performerCount, 0);
    assert.equal(await ctx.host.kv.get(LOCAL_SCENE_SHAPE_KEY), String(LOCAL_SCENE_SHAPE));
  });
});
