// Ignored files (local library ticket 10; grilling decision 15; stories 49-53): the owner removes a
// Local file from the library on the Local library page, and it is Ignored by MD5 and path. Its
// Local Scene goes, scans skip it wherever it moves, the page's Ignored list restores it, and one
// deleted from disk is dropped at once, never Missing. Driven through the plugin as Ether sees it
// (MemoryHost, FakeStashDB, the folders fake), asserting what StashFlow, Play and the page show.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { localEditAction } from "../src/local/edit.ts";
import { LOCAL_FILE_ACTION, localRemoveAction, localRestoreAction } from "../src/local/ignored.ts";
import { LOCAL_LIBRARY_SPEC, type LocalLibraryPage } from "../src/local/page.ts";
import { localScanStep, localScanWanted } from "../src/local/scan.ts";
import { resolve } from "../src/playback/resolve.ts";
import { handle } from "../src/plugin.ts";
import { answer } from "../src/stash/graphql.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { facetFilter, MemoryHost } from "../src/testing/memory-host.ts";
import { checkSpecStrings, validatePluginSpec } from "./viewspec.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
const en: Record<string, string> = manifest.ether.strings.en;

const ROOT = "/Volumes/media/scenes";
const HOUR = 3_600_000;
const T0 = Date.parse("2026-11-27T12:00:00Z");

/** A StashDB Scene the import keeps, and the file that Matches it by name. */
const STASHDB_SCENE = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
const MATCHED = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4";
const MATCHED_MD5 = "3f2a4b5c6d7e8f90a1b2c3d4e5f60718";
/** A video StashDB does not know: a Local Scene of its own. */
const OWN = "Holiday at the Lake.mp4";
const OWN_MD5 = "9e107d9d372bb6826bd81d3542a419d6";
const LOCAL = `local-${OWN_MD5}`;

const stashScene = (): StashScene =>
  ({
    id: STASHDB_SCENE,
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
    tags: [{ id: "t-pool", name: "Pool" }],
    images: [],
  }) as unknown as StashScene;

const video = (durationSec: number, more: Partial<FakeFile> = {}): FakeFile => ({ size: 900_000_000, mtime: 1_732_000_000, video: { durationSec, width: 1920, height: 1080 }, ...more });

/** `n` other videos StashDB does not know, so one loss is a small share of the folder. */
const others = (n: number, folder = "more") => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${folder}/clip ${String(i).padStart(3, "0")}.mp4`, video(600 + i, { size: 500_000 + i, md5: `${i}`.padStart(32, "a") })]));

const values = (item: KindItemInput, field: string): string[] => {
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

function setup(files: Record<string, FakeFile>, hashPolls = 1) {
  const host = new MemoryHost({ folders: { [ROOT]: files }, hashPolls });
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => ({}) };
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

async function scan(ctx: Ctx, now = T0) {
  for (let i = 0; i < 500; i++) {
    const step = await localScanStep(ctx.host, { stashdb: ctx.db, now: () => now });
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

async function scene(ctx: Ctx, id: string) {
  const s = (await gql(ctx, "FindScene", { id })).data!.findScene as { id: string; title: string; organized: boolean; play_count: number } | null;
  return s ? { id: s.id, title: s.title, organized: s.organized, plays: s.play_count } : null;
}

/** What Play would open for a Scene: its Local files' paths. */
async function plays(ctx: Ctx, id: string): Promise<string[]> {
  const item = ctx.host.storedItems("scene").find((i) => i.id === id);
  if (!item) return [];
  const r = (await resolve(ctx.host, { item })) as { sources?: { pattern?: string; path?: string }[] };
  return (r.sources ?? []).filter((s) => s.pattern === "file").map((s) => s.path!);
}

/** A page form's post, as Ether sends it (`stashdb` is the actions' test seam). */
const form = (file: string) => ({ params: { values: { file } } });
type Answer = { toast?: { text: string; kind: string }; refresh?: boolean; job?: string };
const remove = (ctx: Ctx, file: string): Promise<Answer> => localRemoveAction(ctx.host, form(file), { stashdb: ctx.db });
const restore = (ctx: Ctx, file: string): Promise<Answer> => localRestoreAction(ctx.host, form(file), { stashdb: ctx.db });

async function page(ctx: Ctx): Promise<LocalLibraryPage> {
  const res = await handle({ method: "GET", path: "/ether/view/local-library" }, ctx.host);
  return res.body as unknown as LocalLibraryPage;
}
const ignoredOnPage = async (ctx: Ctx) => (await page(ctx)).data.ignored.map((r) => r.path);
const missingOnPage = async (ctx: Ctx) => ((await page(ctx)).data.missing as { key: string; label: string }[]).filter((r) => r.key !== "none").map((r) => r.label);
const scenesOnPage = async (ctx: Ctx) => (await page(ctx)).data.scenes.map((r) => r.id);

describe("removing a Local file", () => {
  it("marks it Ignored and its Local Scene disappears, for good", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), ...others(5) });
    await scan(ctx);
    assert.equal((await listed(ctx)).includes(LOCAL), true);

    const r = await remove(ctx, OWN);
    assert.equal(r.toast?.kind, "success", r.toast?.text);
    assert.equal(r.refresh, true);
    assert.equal((await listed(ctx)).includes(LOCAL), false);
    assert.equal(await scene(ctx, LOCAL), null);
    assert.deepEqual(await ignoredOnPage(ctx), [OWN]);
    assert.equal((await scenesOnPage(ctx)).includes(LOCAL), false, "not among the page's Local Scenes");

    await scan(ctx, T0 + HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), false, "the next scan skips it");
    assert.deepEqual(await ignoredOnPage(ctx), [OWN]);
    assert.deepEqual(await missingOnPage(ctx), []);
  });

  it("can name the file by its full path, or by its Scene id", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), "b/Second.mp4": video(700, { md5: "b".repeat(32), size: 42 }) });
    await scan(ctx);
    assert.equal((await remove(ctx, `${ROOT}/${OWN}`)).toast?.kind, "success");
    assert.equal((await remove(ctx, `local-${"b".repeat(32)}`)).toast?.kind, "success");
    assert.deepEqual(await listed(ctx), []);
    assert.deepEqual((await ignoredOnPage(ctx)).sort(), ["b/Second.mp4", OWN].sort());
  });

  it("refuses a name that is no Local file in the library", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }) });
    await scan(ctx);
    const r = await remove(ctx, "nothing here.mp4");
    assert.equal(r.toast?.kind, "error");
    assert.match(r.toast!.text, /No Local file/);
    assert.equal((await listed(ctx)).includes(LOCAL), true);
  });

  it("from a StashDB Scene ignores only the file: the Scene stays in the Catalogue", async () => {
    const ctx = setup({ [MATCHED]: video(1795, { md5: MATCHED_MD5 }) });
    await scan(ctx);
    assert.equal((await scene(ctx, STASHDB_SCENE))?.organized, true);
    assert.equal((await remove(ctx, MATCHED)).toast?.kind, "success");
    assert.deepEqual(await listed(ctx), [STASHDB_SCENE]);
    assert.equal((await scene(ctx, STASHDB_SCENE))?.organized, false, "no longer Available through the file");
    assert.deepEqual(await plays(ctx, STASHDB_SCENE), []);
    await scan(ctx, T0 + HOUR);
    assert.deepEqual(await plays(ctx, STASHDB_SCENE), [], "the scan does not take it again");
    assert.deepEqual(await ignoredOnPage(ctx), [MATCHED]);
  });
});

describe("an Ignored file", () => {
  it("moved or renamed stays Ignored", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5, size: 1_234_567 }), ...others(20) }, 3);
    await scan(ctx);
    await remove(ctx, OWN);
    const file = ctx.tree[OWN]!;
    delete ctx.tree[OWN];
    ctx.tree["sorted/lake.mp4"] = { ...file, mtime: 1_733_000_000 };
    await scan(ctx, T0 + HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), false);
    assert.deepEqual(await ignoredOnPage(ctx), ["sorted/lake.mp4"]);
    assert.deepEqual(await missingOnPage(ctx), []);
    await scan(ctx, T0 + 2 * HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), false);
  });

  it("moved stays Ignored when the scan that finds it moved cannot hash it yet", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5, size: 1_234_567 }), ...others(20) });
    await scan(ctx);
    await remove(ctx, OWN);
    const file = ctx.tree[OWN]!;
    delete ctx.tree[OWN];
    ctx.tree["sorted/lake.mp4"] = { ...file, mtime: 1_733_000_000 };
    const folders = ctx.host.folders as { hashStart: (root: string, path: string) => unknown };
    const hashStart = folders.hashStart;
    folders.hashStart = (root, path) => {
      if (path === "sorted/lake.mp4") throw new Error("read error");
      return hashStart(root, path);
    };
    await scan(ctx, T0 + HOUR);
    folders.hashStart = hashStart;
    assert.equal((await listed(ctx)).includes(LOCAL), false);
    await scan(ctx, T0 + 2 * HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), false, "still Ignored once its MD5 is read");
    assert.deepEqual(await ignoredOnPage(ctx), ["sorted/lake.mp4"]);
  });

  it("deleted from disk is dropped at once, never Missing, however many go", async () => {
    const ctx = setup({ ...others(10, "keep"), ...others(10, "junk") });
    await scan(ctx);
    for (let i = 0; i < 10; i++) assert.equal((await remove(ctx, `junk/clip ${String(i).padStart(3, "0")}.mp4`)).toast?.kind, "success");
    assert.equal((await ignoredOnPage(ctx)).length, 10);
    for (const p of Object.keys(ctx.tree)) if (p.startsWith("junk/")) delete ctx.tree[p];
    await scan(ctx, T0 + HOUR);
    assert.deepEqual((await page(ctx)).data.held, [], "not held back as a loss");
    assert.deepEqual(await missingOnPage(ctx), []);
    assert.deepEqual(await ignoredOnPage(ctx), []);
    assert.equal((await listed(ctx)).length, 10);
  });
});

describe("restoring from the Ignored list", () => {
  it("brings the file and its Local Scene back, with the owner's edits and Watch history", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), ...others(5) });
    await scan(ctx);
    await gql(ctx, "SceneAddPlay", { id: LOCAL });
    const edited = await localEditAction(ctx.host, { params: { values: { scene: LOCAL, title: "Lake holiday, 2019" } } }, { stashdb: ctx.db });
    assert.equal(edited.toast?.kind, "success", edited.toast?.text);
    await remove(ctx, OWN);

    const r = await restore(ctx, OWN);
    assert.equal(r.toast?.kind, "success", r.toast?.text);
    assert.deepEqual(await scene(ctx, LOCAL), { id: LOCAL, title: "Lake holiday, 2019", organized: true, plays: 1 });
    assert.deepEqual(await plays(ctx, LOCAL), [`${ROOT}/${OWN}`]);
    assert.deepEqual(await ignoredOnPage(ctx), []);
    await scan(ctx, T0 + HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), true);
  });

  it("by Scene id brings a StashDB Scene's file back, Available", async () => {
    const ctx = setup({ [MATCHED]: video(1795, { md5: MATCHED_MD5 }) });
    await scan(ctx);
    await remove(ctx, STASHDB_SCENE);
    assert.equal((await scene(ctx, STASHDB_SCENE))?.organized, false);
    assert.equal((await restore(ctx, STASHDB_SCENE)).toast?.kind, "success");
    assert.equal((await scene(ctx, STASHDB_SCENE))?.organized, true);
    assert.deepEqual(await plays(ctx, STASHDB_SCENE), [`${ROOT}/${MATCHED}`]);
  });

  it("without StashDB starts a scan, which finds the file anew", async () => {
    const ctx = setup({ [MATCHED]: video(1795, { md5: MATCHED_MD5 }) });
    await scan(ctx);
    await remove(ctx, MATCHED);
    const r = await localRestoreAction(ctx.host, form(MATCHED), { stashdb: null });
    assert.deepEqual(r, { job: "/ether/job/run-now", toast: { text: "1 file returns with the folder scan, which runs next.", kind: "info" }, refresh: true });
    assert.equal(await localScanWanted(ctx.host, T0 + 1), true, "the scan asked for");
    assert.deepEqual(await ignoredOnPage(ctx), []);
    await scan(ctx, T0 + HOUR);
    assert.equal((await scene(ctx, STASHDB_SCENE))?.organized, true);
    assert.deepEqual(await plays(ctx, STASHDB_SCENE), [`${ROOT}/${MATCHED}`]);
  });

  it("without StashDB and with no folder picked any more, does not say the file is restored", async () => {
    const ctx = setup({ [MATCHED]: video(1795, { md5: MATCHED_MD5 }) });
    await scan(ctx);
    await remove(ctx, MATCHED);
    delete ctx.host.fakeFolders.tree[ROOT];
    const r = await localRestoreAction(ctx.host, form(MATCHED), { stashdb: null });
    assert.equal(r.job, undefined, "no scan to run");
    assert.deepEqual(r.toast, { text: "1 file will be read again by a folder scan once a folder is picked.", kind: "info" });
  });

  it("of a moved Ignored file brings back its Scene at the new place", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), ...others(20) });
    await scan(ctx);
    await remove(ctx, LOCAL);
    ctx.tree["moved/here.mp4"] = ctx.tree[OWN]!;
    delete ctx.tree[OWN];
    await scan(ctx, T0 + HOUR);
    assert.equal((await restore(ctx, "moved/here.mp4")).toast?.kind, "success");
    assert.deepEqual(await plays(ctx, LOCAL), [`${ROOT}/moved/here.mp4`]);
  });

  it("refuses a file that is not Ignored", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }) });
    await scan(ctx);
    const r = await restore(ctx, OWN);
    assert.equal(r.toast?.kind, "error");
    assert.match(r.toast!.text, /not Ignored/);
  });
});

describe("the Local library page", () => {
  it("routes its one form to remove and to restore, as chosen", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }) });
    await scan(ctx);
    for (const change of ["remove", "restore"]) {
      const res = await handle({ method: "POST", path: `/ether/action/${LOCAL_FILE_ACTION}`, body: JSON.stringify({ params: { values: { file: OWN, change } } }) }, ctx.host);
      assert.equal((res.body as unknown as { toast: { kind: string } }).toast.kind, "success");
      assert.equal((await listed(ctx)).includes(LOCAL), change === "restore");
    }
    assert.equal((await listed(ctx)).includes(LOCAL), true);
  });

  it("draws the Ignored list and the form with checked strings", () => {
    assert.deepEqual(validatePluginSpec(LOCAL_LIBRARY_SPEC), []);
    assert.deepEqual(checkSpecStrings(LOCAL_LIBRARY_SPEC, en), []);
  });
});
