// A Scene StashDB deletes is not kept for its Local file (local library ticket 25; grilling
// decisions 17 and 23): the Scene leaves the library, and each of its Local files becomes a Local
// Scene in Unmatched with the StashDB Scene's details copied in as Guessed details, each Viewer's
// Watch history and rating moved to it. Driven through the plugin as Ether sees it (MemoryHost,
// FakeStashDB, the folders fake, StashFlow's answers).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { catalogueStep } from "../src/catalogue/job.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { LocalSceneDetailsStore } from "../src/local/details.ts";
import { localRemoveAction, localRestoreAction } from "../src/local/ignored.ts";
import { LOCAL_SCAN_MINUTES_SETTING, localScanStep } from "../src/local/scan.ts";
import { resolve } from "../src/playback/resolve.ts";
import { UNMATCHED_GROUP } from "../src/stash/groups.ts";
import { answer } from "../src/stash/graphql.ts";
import { chosenVersion, rememberVersion } from "../src/stash/versions.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { EtherStores } from "../src/testing/ether-stores.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { facetFilter, MemoryHost } from "../src/testing/memory-host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const ROOT = "/Volumes/media/scenes";
const SCENE = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
const OTHER = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f61";
const MD5 = "9e107d9d372bb6826bd81d3542a419d6";
/** The file's Local Scene: identified by its oshash alone, it takes its oshash when StashDB deletes its Scene (#133). */
const LOCAL = `local-${"0".repeat(16)}${MD5.slice(16)}`;
/** The Local Scene the scan made of it, from its MD5. */
const OWN_LOCAL = `local-${MD5}`;
const FILE = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4";
const DAY = 86_400_000;
const T = Date.UTC(2026, 10, 1);

const sceneOf = (id: string, title: string, date: string): StashScene =>
  ({
    id,
    title,
    release_date: date,
    production_date: null,
    duration: 1800,
    code: null,
    director: null,
    details: "Nomi keeps a promise.",
    deleted: false,
    created: "2026-11-01T00:00:00Z",
    updated: "2026-11-01T00:00:00Z",
    urls: [],
    studio: { id: "0193a6c2-0000-7000-8000-0000000000s1", name: "Brazzers Exxtra", parent: null },
    performers: [{ as: null, performer: { id: "0193a6c2-0000-7000-8000-0000000000p1", name: "Nomi Carter", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
    tags: [{ id: "0193a6c2-0000-7000-8000-0000000000t1", name: "Blowjob" }],
    images: [{ id: "img1", url: "https://stashdb.org/images/0193a6c2-0000-7000-8000-00000000abcd", width: 1280, height: 720 }],
  }) as unknown as StashScene;

/** A file's oshash here is its MD5's last 16 digits. */
const video = (more: Partial<FakeFile> = {}): FakeFile => ({
  size: 1_500_000_000,
  mtime: 1_732_000_000,
  md5: MD5,
  oshash: (more.md5 ?? MD5).slice(16),
  video: { durationSec: 1795, width: 1920, height: 1080 },
  ...more,
});
/** The Local Scene a file identified by its oshash alone becomes when its Scene is deleted (#133). */
const unfolded = (md5: string) => `local-${"0".repeat(16)}${md5.slice(16)}`;

const values = (item: KindItemInput, field: string): string[] => {
  if (field === "released") return item.released ? [String(item.released)] : [];
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

function setup(files: Record<string, FakeFile>, settings: Record<string, unknown> = {}) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => settings };
  const ether = new EtherStores(host);
  h.kinds = {
    ...host.kinds,
    state: ether.state,
    played: ether.played,
    rate: ether.rate,
    browse: (_kind: string, q: KindBrowseQuery) => {
      const list = host.storedItems("scene").filter(facetFilter(q, values));
      const start = Number(q.cursor ?? 0);
      const limit = q.limit ?? 200;
      return { items: list.slice(start, start + limit), total: list.length, ...(start + limit < list.length ? { nextCursor: String(start + limit) } : {}) };
    },
  };
  host.secrets.set(API_KEY_SECRET, "key");
  const db = new FakeStashDB();
  db.scenes = [sceneOf(SCENE, "Corrupting Abstinence", "2024-03-15"), sceneOf(OTHER, "Something Else", "2024-02-01")];
  return { host, db, ether };
}
type Ctx = ReturnType<typeof setup>;

async function scan({ host, db }: Ctx, at = T) {
  for (let i = 0; i < 200; i++) if ((await localScanStep(host, { stashdb: db, now: () => at })).done) return;
  throw new Error("the scan did not finish");
}

async function catalogue({ host, db }: Ctx) {
  for (let i = 0; i < 200; i++) {
    const step = await catalogueStep(host, { stashdb: db });
    if (step.done || step.continueInMs === undefined) return;
  }
  throw new Error("the catalogue did not finish");
}

/** StashDB deletes the Scene, and the next sync reads the deletion. */
async function stashdbDeletes(ctx: Ctx, id = SCENE) {
  const scene = ctx.db.scenes.find((s) => s.id === id)!;
  scene.deleted = true;
  ctx.db.editsBy["scene-destroys"] = [{ id: "e1", operation: "DESTROY", closed: new Date(Date.now() + 60_000).toISOString(), target: { id }, merge_sources: [] }];
  await catalogue(ctx);
}

type Reply = { data?: Record<string, any>; errors?: { message: string }[] };
async function gql(ctx: Ctx, op: string, variables: Record<string, unknown> = {}, viewer = "7", query?: string): Promise<Reply> {
  ctx.ether.viewer = viewer;
  try {
    return (await answer(ctx.host, { operationName: op, ...(query ? { query } : {}), variables }, { stashdb: ctx.db, viewer, names: async () => [] })) as Reply;
  } finally {
    ctx.ether.viewer = null;
  }
}

async function listed(ctx: Ctx): Promise<string[]> {
  restartInstanceForTest(ctx.host);
  const r = await gql(ctx, "FindScenes", { filter: { per_page: 100 } });
  return (r.data!.findScenes.scenes as { id: string }[]).map((s) => s.id);
}

async function unmatched(ctx: Ctx): Promise<string[]> {
  restartInstanceForTest(ctx.host);
  const r = await gql(ctx, "FindScenes", { filter: { per_page: 25 }, scene_filter: { groups: { value: [UNMATCHED_GROUP], modifier: "INCLUDES" } } });
  return (r.data!.findScenes.scenes as { id: string }[]).map((s) => s.id).sort();
}

const DETAILS = `query FindScene($id: ID) { findScene(id: $id) { id title date details studio { name } performers { name } tags { name } } }`;
async function details(ctx: Ctx, id: string) {
  const s = (await gql(ctx, "FindScene", { id }, "7", DETAILS)).data!.findScene;
  return s && { title: s.title, date: s.date, details: s.details, studio: s.studio?.name ?? null, performers: s.performers.map((p: { name: string }) => p.name), tags: s.tags.map((t: { name: string }) => t.name) };
}

/** The Local files Play would play for the Scene. */
async function localFiles(host: MemoryHost, id: string): Promise<string[]> {
  const item = (host.storedItems("scene").find((i) => i.id === id) ?? { id, title: "", level: "scene", playable: true, fields: { stashId: id } }) as KindItemInput;
  const answered = (await resolve(host, { item })) as { sources?: { pattern: string; path?: string }[] };
  return (answered.sources ?? []).filter((s) => s.pattern === "file").map((s) => s.path!.slice(ROOT.length + 1));
}

const guessed = (host: MemoryHost, id: string) => (host.storedItems("scene").find((i) => i.id === id)?.fields ?? {}).guessed;

describe("a Scene StashDB deletes while it has a Local file", () => {
  it("leaves the library, and its file becomes a Local Scene in Unmatched with the Scene's details, Guessed", async () => {
    const ctx = setup({ [FILE]: video() });
    await catalogue(ctx);
    await scan(ctx);
    assert.deepEqual(await localFiles(ctx.host, SCENE), [FILE], "the file is the StashDB Scene's at first");
    await stashdbDeletes(ctx);
    assert.equal((await listed(ctx)).includes(SCENE), false, "the StashDB Scene is no longer listed");
    assert.deepEqual(await unmatched(ctx), [LOCAL]);
    assert.deepEqual(await localFiles(ctx.host, LOCAL), [FILE], "the file plays as the Local Scene");
    assert.deepEqual(await localFiles(ctx.host, SCENE), []);
    assert.deepEqual(await details(ctx, LOCAL), {
      title: "Corrupting Abstinence",
      date: "2024-03-15",
      details: "Nomi keeps a promise.",
      studio: "Brazzers Exxtra",
      performers: ["Nomi Carter"],
      tags: ["Blowjob"],
    });
    assert.deepEqual(guessed(ctx.host, LOCAL), ["Title", "Date", "Details", "Studio", "Performers", "Tags"]);
  });
});

describe("Watch history of a Scene StashDB deletes", () => {
  const HISTORY = `query FindScene($id: ID) { findScene(id: $id) { id resume_time play_count o_counter rating100 } }`;
  const history = async (ctx: Ctx, viewer: string) => {
    const s = (await gql(ctx, "FindScene", { id: LOCAL }, viewer, HISTORY)).data!.findScene;
    return [s.play_count, s.o_counter, s.resume_time, s.rating100];
  };

  it("moves to the Local Scene for each Viewer: plays, O-count, resume point and rating", async () => {
    const ctx = setup({ [FILE]: video() });
    await catalogue(ctx);
    await scan(ctx);
    await gql(ctx, "SceneAddPlay", { id: SCENE });
    await gql(ctx, "SceneAddPlay", { id: SCENE });
    await gql(ctx, "SceneSaveActivity", { id: SCENE, resume_time: 300, play_duration: 100 });
    await gql(ctx, "SceneAddO", { id: SCENE });
    await gql(ctx, "SceneUpdate", { input: { id: SCENE, rating100: 80 } });
    await gql(ctx, "SceneAddPlay", { id: SCENE }, "8");
    await gql(ctx, "SceneUpdate", { input: { id: SCENE, rating100: 40 } }, "8");
    await stashdbDeletes(ctx);
    assert.deepEqual(await history(ctx, "7"), [2, 1, 300, 80]);
    assert.deepEqual(await history(ctx, "8"), [1, 0, null, 40]);
  });

  it("carries the plays and rating Ether keeps in its own stores, from the Viewer's next request", async () => {
    const ctx = setup({ [FILE]: video() });
    await catalogue(ctx);
    await scan(ctx);
    // Viewer 7 watched and rated it in another Ether app only.
    ctx.ether.set("7", SCENE, { playCount: 3, lastPlayedAt: Date.now(), rating: 9 });
    await stashdbDeletes(ctx);
    const [plays, , , rating] = await history(ctx, "7");
    assert.deepEqual([plays, rating], [3, 90]);
    assert.equal(ctx.ether.byViewer.get("7")!.get(LOCAL)?.rating, 9, "the rating is Ether's on the Local Scene too");
  });

  it("is merged for a Viewer who does not come back, and the StashDB Scene's item goes after 30 days", async () => {
    const ctx = setup({ [FILE]: video() });
    await catalogue(ctx);
    await scan(ctx);
    await gql(ctx, "SceneAddPlay", { id: SCENE }, "9");
    await stashdbDeletes(ctx);
    assert.ok(ctx.host.storedItems("scene").some((i) => i.id === SCENE), "kept, hidden, for Viewers to come back");
    await scan(ctx, Date.now() + 31 * DAY);
    assert.equal(ctx.host.storedItems("scene").some((i) => i.id === SCENE), false);
    assert.equal((await history(ctx, "9"))[0], 1);
  });

  it("forgets the version a Viewer picked for the deleted Scene", async () => {
    const ctx = setup({ [FILE]: video() });
    await catalogue(ctx);
    await scan(ctx);
    await rememberVersion(ctx.host.kv, "7", SCENE, `l-${MD5.slice(0, 6)}`);
    await stashdbDeletes(ctx);
    assert.equal(await chosenVersion(ctx.host, "7", SCENE), undefined);
    await gql(ctx, "FindScene", { id: LOCAL });
    assert.equal(await chosenVersion(ctx.host, "7", LOCAL), undefined, "and it does not follow the file");
  });
});

describe("Watch history that moves more than once", () => {
  // A Local Scene folded into a StashDB Scene, back as a Local Scene when StashDB deletes that one,
  // then folded again: each move is its own, merged for every Viewer (ticket 28).
  const CLIP = "clip one.mp4";
  const OSHASH = "a1b2c3d4e5f60718";
  const N = Date.now();
  const PLAYS = `query FindScene($id: ID) { findScene(id: $id) { play_count } }`;
  const plays = async (ctx: Ctx, id: string, viewer = "7") => (await gql(ctx, "FindScene", { id }, viewer, PLAYS)).data!.findScene.play_count;
  const fingerprinted = (ctx: Ctx, id: string) => {
    for (const s of ctx.db.scenes) (s as unknown as { fingerprints: unknown[] }).fingerprints = s.id === id ? [{ hash: OSHASH, algorithm: "OSHASH", duration: 1796, submissions: 2, reports: 0 }] : [];
  };
  /** A Local Scene at N - 20 days, folded into SCENE at N - 12 days. */
  async function folded() {
    const ctx = setup({ [CLIP]: video({ oshash: OSHASH }) });
    for (const s of ctx.db.scenes) (s as unknown as { fingerprints: unknown[] }).fingerprints = [];
    await catalogue(ctx);
    await scan(ctx, N - 20 * DAY);
    assert.deepEqual(await localFiles(ctx.host, OWN_LOCAL), [CLIP], "a Local Scene at first");
    return ctx;
  }

  it("is merged into the second StashDB Scene too", async () => {
    const ctx = await folded();
    await gql(ctx, "SceneAddPlay", { id: OWN_LOCAL });
    fingerprinted(ctx, SCENE);
    await scan(ctx, N - 12 * DAY);
    assert.deepEqual(await localFiles(ctx.host, SCENE), [CLIP]);
    await gql(ctx, "SceneAddPlay", { id: SCENE });
    assert.equal(await plays(ctx, SCENE), 2);
    fingerprinted(ctx, OTHER);
    await stashdbDeletes(ctx);
    assert.deepEqual(await localFiles(ctx.host, OWN_LOCAL), [CLIP], "a Local Scene again");
    await gql(ctx, "SceneAddPlay", { id: OWN_LOCAL });
    const before = await plays(ctx, OWN_LOCAL);
    assert.ok(before >= 3, "both Scenes' plays came back with it");
    await scan(ctx, N + DAY);
    assert.deepEqual(await localFiles(ctx.host, OTHER), [CLIP], "folded again, into the other Scene");
    assert.equal(await plays(ctx, OTHER), before);
  });

  it("is not moved into the hidden Scene when the first move expires while the Local Scene is back", async () => {
    const ctx = await folded();
    // Viewer 9 played the Local Scene and picked its file, then made no request after the fold.
    await gql(ctx, "SceneAddPlay", { id: OWN_LOCAL }, "9");
    await rememberVersion(ctx.host.kv, "9", OWN_LOCAL, `l-${MD5.slice(0, 6)}`);
    fingerprinted(ctx, SCENE);
    await scan(ctx, N - 12 * DAY);
    for (const s of ctx.db.scenes) (s as unknown as { fingerprints: unknown[] }).fingerprints = [];
    await stashdbDeletes(ctx);
    // The fold's 30 days are over; the deletion's are not.
    await scan(ctx, N + 19 * DAY);
    assert.equal(await plays(ctx, OWN_LOCAL, "9"), 1);
    assert.equal(await chosenVersion(ctx.host, "9", OWN_LOCAL), `l-${MD5.slice(0, 6)}`, "the pick stays the Local Scene's");
  });
});

describe("several Local files of a Scene StashDB deletes", () => {
  const SMALL = "720p/BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.720p.mp4";
  const SMALL_MD5 = "0123456789abcdef0123456789abcdef";
  const SMALL_LOCAL = unfolded(SMALL_MD5);

  it("become one Local Scene each, with the Scene's details, and the history goes to the one that played by default", async () => {
    const ctx = setup({ [FILE]: video(), [SMALL]: video({ md5: SMALL_MD5, size: 700_000_000, video: { durationSec: 1795, width: 1280, height: 720 } }) });
    await catalogue(ctx);
    await scan(ctx);
    assert.deepEqual((await localFiles(ctx.host, SCENE)).sort(), [FILE, SMALL].sort());
    await gql(ctx, "SceneAddPlay", { id: SCENE });
    await stashdbDeletes(ctx);
    assert.deepEqual(await unmatched(ctx), [LOCAL, SMALL_LOCAL].sort());
    assert.deepEqual(await localFiles(ctx.host, SMALL_LOCAL), [SMALL]);
    assert.equal((await details(ctx, SMALL_LOCAL))!.title, "Corrupting Abstinence");
    const plays = async (id: string) => (await gql(ctx, "FindScene", { id }, "7", `query FindScene($id: ID) { findScene(id: $id) { play_count } }`)).data!.findScene.play_count;
    assert.deepEqual([await plays(LOCAL), await plays(SMALL_LOCAL)], [1, 0], "the 1080p file's Local Scene takes the history");
  });
});

describe("a Scene StashDB deletes while its Local file is Missing", () => {
  /** The file, and twenty other videos, so losing it is a small share of the folder. */
  const many = () => ({ [FILE]: video(), ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`more/clip ${i}.mp4`, video({ size: 1000 + i, md5: `${i}`.padStart(32, "a"), video: { durationSec: 600 + i } })])) });

  it("becomes a hidden Local Scene that the returning file brings back with the Scene's details", async () => {
    const ctx = setup(many());
    await catalogue(ctx);
    await scan(ctx);
    const file = ctx.host.fakeFolders.tree[ROOT]![FILE]!;
    delete ctx.host.fakeFolders.tree[ROOT]![FILE];
    await scan(ctx, T + 60 * 60_000);
    await stashdbDeletes(ctx);
    assert.equal((await listed(ctx)).includes(SCENE), false);
    assert.equal((await unmatched(ctx)).includes(LOCAL), false, "hidden while its file is Missing");
    ctx.host.fakeFolders.tree[ROOT]![FILE] = file;
    await scan(ctx, T + 2 * 60 * 60_000);
    // Shown again (lists read while it was hidden keep their remembered pages until the library's
    // stamp changes, the next catalogue sync: `paging.ts`), Play and details as the Scene's.
    assert.equal((ctx.host.storedItems("scene").find((i) => i.id === LOCAL)?.fields ?? {}).localFile, "yes");
    assert.equal((await details(ctx, LOCAL))!.title, "Corrupting Abstinence");
    assert.deepEqual(await localFiles(ctx.host, LOCAL), [FILE]);
  });

  it("keeps its Missing wait: the file goes when the wait that began before the deletion is over", async () => {
    // Scanned daily, the owner's 7 days.
    const ctx = setup(many(), { [LOCAL_SCAN_MINUTES_SETTING]: 1440 });
    await catalogue(ctx);
    await scan(ctx, T);
    delete ctx.host.fakeFolders.tree[ROOT]![FILE];
    for (let d = 0; d <= 4; d++) await scan(ctx, T + d * DAY + 60 * 60_000);
    await stashdbDeletes(ctx);
    assert.ok(ctx.host.storedItems("scene").some((i) => i.id === LOCAL), "a hidden Local Scene");
    for (let d = 5; d <= 6; d++) await scan(ctx, T + d * DAY + 60 * 60_000);
    assert.ok(ctx.host.storedItems("scene").some((i) => i.id === LOCAL), "still waiting after 6 days");
    for (let d = 7; d <= 9; d++) await scan(ctx, T + d * DAY + 60 * 60_000);
    assert.equal(ctx.host.storedItems("scene").some((i) => i.id === LOCAL), false, "removed once the 7 days are over");
  });
});

/** The owner removes (Ignores) or restores a file on the Local library page. */
const ignore = (ctx: Ctx, file: string) => localRemoveAction(ctx.host, { params: { values: { file } } }, { stashdb: ctx.db });
const unignore = (ctx: Ctx, file: string) => localRestoreAction(ctx.host, { params: { values: { file } } }, { stashdb: ctx.db });

describe("a Scene StashDB deletes while its only Local file is Ignored", () => {
  it("is deleted, and the file restored later is a Local Scene", async () => {
    const ctx = setup({ [FILE]: video() });
    await catalogue(ctx);
    await scan(ctx);
    await ignore(ctx, FILE);
    await stashdbDeletes(ctx);
    assert.equal(ctx.host.storedItems("scene").some((i) => i.id === SCENE), false);
    const restored = (await unignore(ctx, FILE)) as { toast?: { kind: string }; job?: string };
    assert.equal(restored.toast?.kind, "success", "restored at once, not left for a scan");
    assert.deepEqual(await unmatched(ctx), [LOCAL]);
    assert.deepEqual(await localFiles(ctx.host, LOCAL), [FILE]);
    assert.deepEqual(await localFiles(ctx.host, SCENE), []);
  });
});

describe("an Ignored file of a Scene StashDB deletes beside a present one", () => {
  const SMALL = "720p/BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.720p.mp4";
  const SMALL_MD5 = "0123456789abcdef0123456789abcdef";
  const SMALL_LOCAL = unfolded(SMALL_MD5);

  it("makes no Local Scene and gets no details until it is restored", async () => {
    const ctx = setup({ [FILE]: video(), [SMALL]: video({ md5: SMALL_MD5, size: 700_000_000, video: { durationSec: 1795, width: 1280, height: 720 } }) });
    await catalogue(ctx);
    await scan(ctx);
    await ignore(ctx, SMALL);
    await stashdbDeletes(ctx);
    assert.deepEqual(await unmatched(ctx), [LOCAL]);
    assert.equal(await new LocalSceneDetailsStore(ctx.host.kv).get(SMALL_LOCAL), null, "no details for a Local Scene that does not exist");
    await unignore(ctx, SMALL);
    assert.deepEqual(await unmatched(ctx), [LOCAL, SMALL_LOCAL].sort());
    assert.deepEqual(await localFiles(ctx.host, SMALL_LOCAL), [SMALL]);
  });
});

describe("a Scene StashDB deletes with no Local file", () => {
  it("is deleted as before, and no Local Scene is made", async () => {
    const ctx = setup({ [FILE]: video() });
    await catalogue(ctx);
    await scan(ctx);
    await stashdbDeletes(ctx, OTHER);
    assert.equal(ctx.host.storedItems("scene").some((i) => i.id === OTHER), false);
    assert.deepEqual(await unmatched(ctx), []);
    assert.deepEqual(await localFiles(ctx.host, SCENE), [FILE], "the other Scene keeps its file");
  });
});
