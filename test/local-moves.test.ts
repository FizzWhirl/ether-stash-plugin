// Moves and copies (local library ticket 09; grilling decision 6): a file's identity is its MD5,
// and its path is only where it is now. A new file with the same size and duration as one gone is
// that file moved, at once, keeping its Scene, the owner's edits and Watch history, and is split
// off again if its MD5 later disagrees. A copy is a second Local file of the same Scene. Driven
// through the plugin as Ether sees it (MemoryHost, FakeStashDB, the folders fake), asserting what
// StashFlow, Play and the owner's console page show.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { localEditAction } from "../src/local/edit.ts";
import type { LocalLibraryPage } from "../src/local/page.ts";
import { localScanStep } from "../src/local/scan.ts";
import { resolve } from "../src/playback/resolve.ts";
import { handle } from "../src/plugin.ts";
import { answer } from "../src/stash/graphql.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { facetFilter, MemoryHost } from "../src/testing/memory-host.ts";

const ROOT = "/Volumes/media/scenes";
const HOUR = 3_600_000;
const T0 = Date.parse("2026-11-27T12:00:00Z");

/** A StashDB Scene under a Tag the import leaves out, and the file that Matches it by name. */
const EXCLUDED = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
const MATCHED = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4";
const MATCHED_MD5 = "3f2a4b5c6d7e8f90a1b2c3d4e5f60718";
/** A video StashDB does not know: a Local Scene of its own. */
const OWN = "Holiday at the Lake.mp4";
const OWN_MD5 = "9e107d9d372bb6826bd81d3542a419d6";
const LOCAL = `local-${OWN_MD5}`;
const OTHER_MD5 = "e4d909c290d0fb1ca068ffaddf22cbd0";

const stashScene = (): StashScene =>
  ({
    id: EXCLUDED,
    title: "Corrupting Abstinence",
    release_date: "2024-03-15",
    production_date: null,
    duration: 1800,
    code: null,
    director: null,
    details: null,
    deleted: false,
    created: "2026-11-01T00:00:00Z",
    updated: "2026-11-01T00:00:00Z",
    urls: [],
    studio: { id: "st1", name: "Brazzers Exxtra", parent: null },
    performers: [{ as: null, performer: { id: "p-nomi", name: "Nomi Carter", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
    tags: [{ id: "t-vr", name: "Virtual Reality" }],
    images: [],
  }) as unknown as StashScene;

const video = (durationSec: number, more: Partial<FakeFile> = {}): FakeFile => ({ size: 900_000_000, mtime: 1_732_000_000, video: { durationSec, width: 1920, height: 1080 }, ...more });

/** `n` other videos StashDB does not know, so one loss is a small share of the folder. */
const others = (n: number, folder = "more") => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${folder}/clip ${String(i).padStart(3, "0")}.mp4`, video(600 + i, { size: 500_000 + i })]));

const values = (item: KindItemInput, field: string): string[] => {
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

/** One picked folder, StashDB with the excluded Scene, and a `kinds.browse` over what was written. */
function setup(files: Record<string, FakeFile>, hashPolls = 1) {
  const host = new MemoryHost({ folders: { [ROOT]: files }, hashPolls });
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => ({ excludeTags: ["Virtual Reality"] }) };
  h.kinds = {
    ...host.kinds,
    browse: (_kind: string, q: KindBrowseQuery) => {
      const list = host.storedItems("scene").filter(facetFilter(q, values));
      const start = Number(q.cursor ?? 0);
      const limit = q.limit ?? 200;
      return { items: list.slice(start, start + limit), total: list.length, ...(start + limit < list.length ? { nextCursor: String(start + limit) } : {}) };
    },
  };
  h.frontend = { streamURL: (ref: string) => ({ url: `/stash/.ether-media/ticket-for-${ref.split(":").at(-1)}` }) };
  const db = new FakeStashDB();
  db.scenes = [stashScene()];
  return { host, db, tree: host.fakeFolders.tree[ROOT]! };
}

type Ctx = ReturnType<typeof setup>;

/** A whole scan at `now`, call after call, as Ether runs the job; `between` runs after each call. */
async function scan(ctx: Ctx, now = T0, between?: () => Promise<void>) {
  for (let i = 0; i < 500; i++) {
    const step = await localScanStep(ctx.host, { stashdb: ctx.db, now: () => now });
    await between?.();
    if (step.done) return step;
  }
  throw new Error("the scan did not finish");
}

type Reply = { data?: Record<string, any>; errors?: { message: string }[] };
const gql = (ctx: Ctx, op: string, variables: Record<string, unknown> = {}, viewer = "7") =>
  answer(ctx.host, { operationName: op, variables }, { stashdb: ctx.db, viewer, names: async () => [] }) as Promise<Reply>;

/** The Scenes StashFlow's Scenes tab lists. */
async function listed(ctx: Ctx): Promise<string[]> {
  const r = await gql(ctx, "FindScenes", { filter: { per_page: 100 } });
  assert.equal(r.errors, undefined);
  return (r.data!.findScenes.scenes as { id: string }[]).map((s) => s.id);
}

/** StashFlow's FindScene: the Scene, its Organized (Available) and plays, or null. */
async function scene(ctx: Ctx, id: string) {
  const s = (await gql(ctx, "FindScene", { id })).data!.findScene as { id: string; organized: boolean; play_count: number } | null;
  return s ? { id: s.id, organized: s.organized, plays: s.play_count } : null;
}

/** What Play would open for a Scene: its Local files' paths, best first. */
async function plays(ctx: Ctx, id: string): Promise<string[]> {
  const item = ctx.host.storedItems("scene").find((i) => i.id === id);
  if (!item) return [];
  const r = (await resolve(ctx.host, { item })) as { sources?: { pattern?: string; path?: string }[] };
  return (r.sources ?? []).filter((s) => s.pattern === "file").map((s) => s.path!);
}

async function missingOnPage(host: MemoryHost): Promise<string[]> {
  const res = await handle({ method: "GET", path: "/ether/view/local-library" }, host);
  const p = res.body as unknown as LocalLibraryPage;
  return (p.data.missing as { key: string; label: string }[]).filter((r) => r.key !== "none").map((r) => r.label);
}

describe("a moved or renamed file", () => {
  it("keeps its Local Scene, the owner's edits and Watch history, with no Missing period", async () => {
    // Hashing takes several calls, as a large file does.
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5, size: 1_234_567 }), ...others(20) }, 4);
    await scan(ctx);
    await gql(ctx, "SceneAddPlay", { id: LOCAL });
    const edited = await localEditAction(ctx.host, { params: { values: { scene: LOCAL, title: "Lake holiday, 2019" } } }, { stashdb: ctx.db });
    assert.equal(edited.toast?.kind, "success", edited.toast?.text);

    const file = ctx.tree[OWN]!;
    delete ctx.tree[OWN];
    ctx.tree["2019/holiday.mp4"] = { ...file, mtime: 1_733_000_000 };
    const seen: boolean[] = [];
    await scan(ctx, T0 + HOUR, async () => {
      seen.push((await listed(ctx)).includes(LOCAL) && (await plays(ctx, LOCAL)).length === 1);
    });
    assert.ok(seen.every(Boolean), "listed and playable after every call of the scan");
    assert.deepEqual(await scene(ctx, LOCAL), { id: LOCAL, organized: true, plays: 1 });
    assert.equal(ctx.host.storedItems("scene").find((i) => i.id === LOCAL)?.title, "Lake holiday, 2019");
    assert.deepEqual(await plays(ctx, LOCAL), [`${ROOT}/2019/holiday.mp4`]);
    assert.deepEqual(await missingOnPage(ctx.host), []);
    assert.equal(ctx.host.storedItems("scene").length, 21, "no new Scene");
  });

  it("keeps a StashDB Scene, Available and with its history, under a name that no longer reads", async () => {
    const ctx = setup({ [MATCHED]: video(1795, { md5: MATCHED_MD5, size: 2_222_222 }), ...others(20) }, 4);
    await scan(ctx);
    await gql(ctx, "SceneAddPlay", { id: EXCLUDED });
    const file = ctx.tree[MATCHED]!;
    delete ctx.tree[MATCHED];
    ctx.tree["sorted/favourite one.mp4"] = file;
    const seen: boolean[] = [];
    await scan(ctx, T0 + HOUR, async () => {
      seen.push((await scene(ctx, EXCLUDED))?.organized === true);
    });
    assert.ok(seen.every(Boolean), "Available after every call of the scan");
    assert.deepEqual(await scene(ctx, EXCLUDED), { id: EXCLUDED, organized: true, plays: 1 });
    assert.deepEqual(await plays(ctx, EXCLUDED), [`${ROOT}/sorted/favourite one.mp4`]);
    assert.equal(ctx.host.storedItems("scene").length, 21, "no Local Scene made of it");
    assert.deepEqual(await missingOnPage(ctx.host), []);
  });

  it("is not a loss: a renamed folder is not held back", async () => {
    const trip = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`trip/day ${i}.mp4`, video(900 + i, { size: 7_000_000 + i, md5: `${i}`.repeat(32) })]));
    const ctx = setup({ ...trip, ...others(5) });
    await scan(ctx);
    const before = (await listed(ctx)).sort();
    for (let i = 0; i < 5; i++) {
      ctx.tree[`Trip to the coast/day ${i}.mp4`] = ctx.tree[`trip/day ${i}.mp4`]!;
      delete ctx.tree[`trip/day ${i}.mp4`];
    }
    await scan(ctx, T0 + HOUR);
    assert.deepEqual((await listed(ctx)).sort(), before);
    assert.deepEqual(await plays(ctx, `local-${"3".repeat(32)}`), [`${ROOT}/Trip to the coast/day 3.mp4`]);
    assert.deepEqual(await missingOnPage(ctx.host), []);
  });

  it("that went Missing in an earlier scan comes back at its new place", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5, size: 1_234_567 }), ...others(20) }, 4);
    await scan(ctx);
    await gql(ctx, "SceneAddPlay", { id: LOCAL });
    const file = ctx.tree[OWN]!;
    delete ctx.tree[OWN];
    await scan(ctx, T0 + HOUR);
    assert.deepEqual(await missingOnPage(ctx.host), [OWN]);
    ctx.tree["found/lake.mp4"] = file;
    await scan(ctx, T0 + 2 * HOUR);
    assert.deepEqual(await scene(ctx, LOCAL), { id: LOCAL, organized: true, plays: 1 });
    assert.deepEqual(await plays(ctx, LOCAL), [`${ROOT}/found/lake.mp4`]);
    assert.deepEqual(await missingOnPage(ctx.host), []);
  });
});

describe("a pairing by size and duration", () => {
  it("that its contents contradict is undone, and the file is identified on its own", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5, size: 1_234_567 }), ...others(20) }, 4);
    await scan(ctx);
    delete ctx.tree[OWN];
    // Another video, by chance the same size and length.
    ctx.tree["other/Picnic.mp4"] = video(1260, { md5: OTHER_MD5, size: 1_234_567 });
    // Its contents cannot be read at first: the pairing stands meanwhile.
    const folders = ctx.host.folders!;
    const hash = folders.hash.bind(folders);
    let readWorks = false;
    folders.hash = (root, path, options) => {
      if (options?.algorithms?.includes("oshash") && !readWorks) throw new Error("folders: the file could not be read");
      return hash(root, path, options);
    };
    await scan(ctx, T0 + HOUR);
    assert.equal((await plays(ctx, LOCAL)).length, 1, "taken for the file moved once the listings are judged");
    readWorks = true;
    await scan(ctx, T0 + HOUR + 30 * 60_000);
    const ids = await listed(ctx);
    assert.equal(ids.includes(`local-${OTHER_MD5}`), true, "a Local Scene of its own");
    assert.equal(ids.includes(LOCAL), false, "the first file's Scene is Missing again");
    assert.deepEqual(await plays(ctx, `local-${OTHER_MD5}`), [`${ROOT}/other/Picnic.mp4`]);
    assert.deepEqual(await missingOnPage(ctx.host), [OWN]);
    // The first file comes back where it was, as it was.
    ctx.tree[OWN] = video(1260, { md5: OWN_MD5, size: 1_234_567 });
    await scan(ctx, T0 + 2 * HOUR);
    assert.deepEqual(await plays(ctx, LOCAL), [`${ROOT}/${OWN}`]);
    assert.deepEqual(await missingOnPage(ctx.host), []);
  });
});

describe("a copy in another folder", () => {
  it("is a second Local file of the same StashDB Scene, whatever it is called", async () => {
    const ctx = setup({ [MATCHED]: video(1795, { md5: MATCHED_MD5, size: 2_222_222 }) });
    await scan(ctx);
    ctx.tree["backup/copy 1.mp4"] = video(1795, { md5: MATCHED_MD5, size: 2_222_222 });
    await scan(ctx, T0 + HOUR);
    assert.deepEqual(await listed(ctx), [EXCLUDED], "not a new Scene");
    assert.deepEqual((await plays(ctx, EXCLUDED)).sort(), [`${ROOT}/${MATCHED}`, `${ROOT}/backup/copy 1.mp4`].sort());
  });

  it("is a second Local file of the same Local Scene", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), ...others(20) });
    await scan(ctx);
    ctx.tree["backup/lake copy.mp4"] = video(1260, { md5: OWN_MD5 });
    await scan(ctx, T0 + HOUR);
    assert.equal((await listed(ctx)).filter((id) => id === LOCAL).length, 1);
    assert.equal(ctx.host.storedItems("scene").length, 21, "not a new Scene");
    assert.equal((await plays(ctx, LOCAL)).length, 2);
    // Either one going leaves the Scene playing from the other, not Missing.
    delete ctx.tree[OWN];
    await scan(ctx, T0 + 2 * HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), true);
    assert.deepEqual(await plays(ctx, LOCAL), [`${ROOT}/backup/lake copy.mp4`]);
  });
});
