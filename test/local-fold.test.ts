// Recheck and fold (local library ticket 16; grilling decisions 9 and 17): Local Scenes are looked
// up again on StashDB by their stored fingerprints on a slow schedule, and a Fingerprint match folds
// the Local Scene into the StashDB Scene: its Local file moves across, each Viewer's Watch history
// is merged, the Local Scene and its edits go, and the console lists the fold. A name Match alone
// never folds. Driven through the scan job, StashFlow's answers and the Local library page.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { localScanStep } from "../src/local/scan.ts";
import { LOCAL_LIBRARY_PAGE, localScanCountRows, type LocalLibraryPage } from "../src/local/page.ts";
import { handle } from "../src/plugin.ts";
import { resolve } from "../src/playback/resolve.ts";
import { UNMATCHED_GROUP } from "../src/stash/groups.ts";
import { countLibrary } from "../src/stash/counts.ts";
import { answer } from "../src/stash/graphql.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { EtherStores, REPORT_TRIP_MS } from "../src/testing/ether-stores.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { facetFilter, MemoryHost } from "../src/testing/memory-host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const ROOT = "/Volumes/media/own";
const MD5 = "9e107d9d372bb6826bd81d3542a419d6";
const LOCAL = `local-${MD5}`;
const ABSTINENCE = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
const OSHASH = "a1b2c3d4e5f60718";
const PHASH = "f0e1d2c3b4a59687";
const FILE = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4";
const DAY = 86_400_000;
const T = Date.UTC(2026, 10, 1);

const video = (more: Partial<FakeFile> = {}): FakeFile => ({
  size: 1_500_000_000,
  mtime: 1_732_000_000,
  md5: MD5,
  oshash: OSHASH,
  phash: PHASH,
  video: { durationSec: 1795, width: 1920, height: 1080 },
  ...more,
});

/** The StashDB Scene the file is, with the fingerprints StashDB holds for it (none at first). */
const abstinence = (fingerprints: { hash: string; algorithm: "OSHASH" | "PHASH"; duration: number }[] = []): StashScene =>
  ({
    id: ABSTINENCE,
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
    tags: [],
    images: [{ id: "img1", url: "https://stashdb.org/images/0193a6c2-0000-7000-8000-00000000abcd", width: 1280, height: 720 }],
    fingerprints: fingerprints.map((f) => ({ ...f, submissions: 2, reports: 0 })),
  }) as unknown as StashScene;

const values = (item: KindItemInput, field: string): string[] => {
  if (field === "released") return item.released ? [String(item.released)] : [];
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

function setup(files: Record<string, FakeFile>) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => ({}) };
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
  const db = new FakeStashDB();
  // StashDB does not know the file yet: the Scene is there, but not by fingerprint, and of another
  // length, so no name Match (by date, or by the scene search of ticket 26) takes the file.
  db.scenes = [{ ...abstinence(), release_date: "2021-01-01", duration: 3600 }];
  // The time of the Viewers' plays, as the adapter and Ether stamp them: the test's, never the machine's.
  const clock = { now: T };
  ether.clock = () => clock.now;
  return { host, db, ether, clock };
}
type Ctx = ReturnType<typeof setup>;

async function scan({ host, db }: Ctx, at: number) {
  for (let i = 0; i < 2000; i++) if ((await localScanStep(host, { stashdb: db, now: () => at })).done) return;
  throw new Error("the scan did not finish");
}

type Reply = { data?: Record<string, any>; errors?: { message: string }[] };
async function gql(ctx: Ctx, op: string, variables: Record<string, unknown> = {}, viewer = "7", query?: string): Promise<Reply> {
  ctx.ether.viewer = viewer;
  try {
    return (await answer(ctx.host, { operationName: op, ...(query ? { query } : {}), variables }, { stashdb: ctx.db, viewer, names: async () => [], now: () => ctx.clock.now })) as Reply;
  } finally {
    ctx.ether.viewer = null;
  }
}

/** Whether StashFlow's Scenes list shows the Scene. */
async function listed(ctx: Ctx, id: string): Promise<boolean> {
  restartInstanceForTest(ctx.host);
  const r = await gql(ctx, "FindScenes", { filter: { per_page: 100 } });
  return (r.data!.findScenes.scenes as { id: string }[]).some((s) => s.id === id);
}

/** The Local files Play would play for the Scene. */
async function localFiles(host: MemoryHost, id: string): Promise<string[]> {
  const item = (host.storedItems("scene").find((i) => i.id === id) ?? { id, title: "", level: "scene", playable: true, fields: { stashId: id } }) as KindItemInput;
  const answered = (await resolve(host, { item })) as { sources?: { pattern: string; path?: string }[] };
  return (answered.sources ?? []).filter((s) => s.pattern === "file").map((s) => s.path!.slice(ROOT.length + 1));
}

const exists = (host: MemoryHost, id: string) => host.storedItems("scene").some((i) => i.id === id);

async function unmatched(ctx: Ctx): Promise<string[]> {
  const r = await gql(ctx, "FindScenes", { filter: { per_page: 25 }, scene_filter: { groups: { value: [UNMATCHED_GROUP], modifier: "INCLUDES" } } });
  return (r.data!.findScenes.scenes as { id: string }[]).map((s) => s.id);
}

/** The page's panels, each by its title's string key. */
async function panelKeys(host: MemoryHost): Promise<string[]> {
  const { spec } = (await handle({ method: "GET", path: LOCAL_LIBRARY_PAGE }, host)).body as unknown as LocalLibraryPage;
  return (spec.body as readonly { title: string }[]).map((b) => b.title.slice(3));
}

async function page(host: MemoryHost): Promise<LocalLibraryPage["data"]> {
  return ((await handle({ method: "GET", path: LOCAL_LIBRARY_PAGE }, host)).body as unknown as LocalLibraryPage).data;
}

/** StashDB now holds the file's oshash for the Scene, and its real date. */
const stashdbLearns = (ctx: Ctx) => {
  ctx.db.scenes = [abstinence([{ hash: OSHASH, algorithm: "OSHASH", duration: 1796 }])];
};

describe("a Local Scene whose file StashDB now fingerprints", () => {
  it("is folded into the StashDB Scene on the next slow recheck", async () => {
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    assert.deepEqual(await localFiles(ctx.host, LOCAL), [FILE], "a Local Scene at first");
    stashdbLearns(ctx);
    await scan(ctx, T + 60 * 60_000);
    assert.equal(exists(ctx.host, LOCAL), true, "an hour later it is not looked up again yet");
    await scan(ctx, T + 8 * DAY);
    assert.deepEqual(await localFiles(ctx.host, ABSTINENCE), [FILE]);
    assert.deepEqual([await localFiles(ctx.host, LOCAL), await listed(ctx, LOCAL)], [[], false], "the Local Scene goes from every list");
  });

  it("is kept out of sight while Viewers' history is merged, then goes after 30 days", async () => {
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    stashdbLearns(ctx);
    await scan(ctx, T + 8 * DAY);
    assert.equal(await listed(ctx, LOCAL), false);
    await scan(ctx, T + 30 * DAY);
    assert.equal(exists(ctx.host, LOCAL), true, "kept for Viewers to come back");
    await scan(ctx, T + 39 * DAY);
    assert.equal(exists(ctx.host, LOCAL), false);
  });

  it("leaves the very next list while another Local Scene stays hidden (ticket 27)", async () => {
    const other = "Holiday at the Lake.mp4";
    // Other videos StashDB does not know, so losing one is a small share of the folder.
    const own = (i: number, md5: string) => video({ md5, oshash: md5.slice(0, 16), phash: md5.slice(16), size: 700_000_000 + i, video: { durationSec: 600 + i, width: 1920, height: 1080 } });
    const others = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`more/clip ${i}.mp4`, own(i + 1, (i + 1).toString(16).padStart(32, "a"))]));
    const ctx = setup({ [FILE]: video(), [other]: own(0, "0cc175b9c0f1b6a831c399e269772661"), ...others });
    await scan(ctx, T);
    // Counted, so lists remember their pages; the other Local Scene hidden, so hiding stays on.
    await countLibrary(ctx.host.kv, ctx.host.storedItems("scene"));
    delete ctx.host.fakeFolders.tree[ROOT]![other];
    await scan(ctx, T + 60 * 60_000);
    const ids = async () => ((await gql(ctx, "FindScenes", { filter: { per_page: 100 } })).data!.findScenes.scenes as { id: string }[]).map((s) => s.id);
    assert.equal((await ids()).includes(LOCAL), true);
    stashdbLearns(ctx);
    await scan(ctx, T + 8 * DAY);
    const after = await ids();
    assert.deepEqual([after.includes(ABSTINENCE), after.includes(LOCAL)], [true, false], "the folded Local Scene gone from the next list");
  });

  it("leaves the Unmatched Group and shows StashDB's details and picture", async () => {
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    assert.deepEqual(await unmatched(ctx), [LOCAL]);
    stashdbLearns(ctx);
    await scan(ctx, T + 8 * DAY);
    restartInstanceForTest(ctx.host);
    assert.deepEqual(await unmatched(ctx), []);
    const query = `query FindScene($id: ID) { findScene(id: $id) { id title date studio { name } paths { screenshot } } }`;
    const s = (await gql(ctx, "FindScene", { id: ABSTINENCE }, "7", query)).data!.findScene;
    assert.deepEqual([s.title, s.date, s.studio?.name], ["Corrupting Abstinence", "2024-03-15", "Brazzers Exxtra"]);
    assert.ok(s.paths.screenshot && !s.paths.screenshot.includes(LOCAL), "StashDB's picture, not the Local Scene's");
  });

  it("is listed among the folds on the Local library page, and its edits go", async () => {
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    assert.ok((await page(ctx.host)).scenes.some((s) => s.id === LOCAL));
    assert.equal((await panelKeys(ctx.host)).includes("localFoldsPanel"), false, "no Folds panel before a fold");
    stashdbLearns(ctx);
    await scan(ctx, T + 8 * DAY);
    const data = await page(ctx.host);
    assert.deepEqual(data.folds.map((f) => [f.from, f.to]), [["BrazzersExxtra 24 03 15 Nomi Carter Corrupting Abstinence XXX 1080p", "Corrupting Abstinence"]]);
    assert.equal(data.scenes.some((s) => s.id === LOCAL), false);
    assert.equal((await localScanCountRows(ctx.host)).find((r) => r.key === "folded")?.value, "1");
    assert.equal((await panelKeys(ctx.host)).at(-1), "localFoldsPanel", "the Folds panel is at the foot");
  });

  it("brings its copies across too", async () => {
    const ctx = setup({ [FILE]: video(), "copy/again.mp4": video({ mtime: 1_732_000_500 }) });
    await scan(ctx, T);
    assert.deepEqual((await localFiles(ctx.host, LOCAL)).sort(), ["copy/again.mp4", FILE].sort());
    stashdbLearns(ctx);
    await scan(ctx, T + 8 * DAY);
    assert.deepEqual((await localFiles(ctx.host, ABSTINENCE)).sort(), ["copy/again.mp4", FILE].sort());
    assert.deepEqual(await localFiles(ctx.host, LOCAL), []);
  });
});

describe("a phash Ether could not give", () => {
  it("is asked for again on the slow relook, not on every scan, and its match folds the Local Scene", async () => {
    const ctx = setup({ [FILE]: video() });
    // StashDB holds only the file's phash; Ether cannot give one at first (no ffmpeg, say).
    ctx.db.scenes = [{ ...abstinence([{ hash: PHASH, algorithm: "PHASH", duration: 1796 }]), release_date: "2021-01-01", duration: 3600 }];
    const folders = ctx.host.folders!;
    const hashStart = folders.hashStart.bind(folders);
    let phashWorks = false;
    folders.hashStart = (root, path, options) => {
      if (options?.algorithms?.includes("phash") && !phashWorks) throw new Error("folders: ffmpeg is unavailable");
      return hashStart(root, path, options);
    };
    await scan(ctx, T);
    assert.equal(exists(ctx.host, LOCAL), true, "a Local Scene at first");
    phashWorks = true;
    const phashes = () => ctx.host.fakeFolders.hashesStarted.filter((h) => h.algorithms?.includes("phash")).length;
    const before = phashes();
    await scan(ctx, T + 60 * 60_000);
    assert.equal(phashes(), before, "not asked again an hour later");
    await scan(ctx, T + 8 * DAY);
    assert.equal(phashes(), before + 1);
    assert.deepEqual(await localFiles(ctx.host, ABSTINENCE), [FILE]);
  });

  it("is asked for again when the file changes", async () => {
    const ctx = setup({ [FILE]: video() });
    ctx.db.scenes = [{ ...abstinence([{ hash: PHASH, algorithm: "PHASH", duration: 1796 }]), release_date: "2021-01-01", duration: 3600 }];
    const folders = ctx.host.folders!;
    const hashStart = folders.hashStart.bind(folders);
    let phashWorks = false;
    folders.hashStart = (root, path, options) => {
      if (options?.algorithms?.includes("phash") && !phashWorks) throw new Error("folders: ffmpeg is unavailable");
      return hashStart(root, path, options);
    };
    await scan(ctx, T);
    phashWorks = true;
    ctx.host.fakeFolders.tree[ROOT]![FILE] = video({ mtime: 1_732_100_000 });
    await scan(ctx, T + 60 * 60_000);
    assert.deepEqual(await localFiles(ctx.host, ABSTINENCE), [FILE]);
  });
});

describe("a fold while a move is still unconfirmed", () => {
  it("leaves the file paired as moved with the StashDB Scene: undone and found again, it is the StashDB Scene's", async () => {
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    const folders = ctx.host.folders!;
    const hash = folders.hash.bind(folders);
    let readWorks = false;
    folders.hash = (root, path, options) => {
      if (options?.algorithms?.includes("oshash") && !readWorks) throw new Error("folders: the file could not be read");
      return hash(root, path, options);
    };
    // Renamed, it seems: the same size and length, its contents not read yet.
    const tree = ctx.host.fakeFolders.tree[ROOT]!;
    delete tree[FILE];
    tree["moved/other.mp4"] = video({ md5: "0123456789abcdef0123456789abcdef", oshash: "0011223344556677", phash: "8899aabbccddeeff" });
    await scan(ctx, T + 60 * 60_000);
    stashdbLearns(ctx);
    await scan(ctx, T + 8 * DAY);
    assert.deepEqual(await localFiles(ctx.host, ABSTINENCE), ["moved/other.mp4"], "folded while the move waits for its contents");
    // Its oshash says it is another file: the pairing is undone and the first file is Missing ...
    readWorks = true;
    await scan(ctx, T + 8 * DAY + 60 * 60_000);
    // ... until it is found again: it is the StashDB Scene's, not the folded Local Scene's.
    tree[FILE] = video();
    await scan(ctx, T + 8 * DAY + 2 * 60 * 60_000);
    assert.ok((await localFiles(ctx.host, ABSTINENCE)).includes(FILE));
    assert.deepEqual(await localFiles(ctx.host, LOCAL), []);
  });
});

describe("a name Match alone", () => {
  it("never folds a Local Scene, even when its file is read again", async () => {
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    // StashDB now has the Scene the name reads, on the right date, but no fingerprint of the file.
    ctx.db.scenes = [abstinence()];
    ctx.host.fakeFolders.tree[ROOT]![FILE] = video({ mtime: 1_732_100_000 });
    await scan(ctx, T + 8 * DAY);
    assert.deepEqual([await localFiles(ctx.host, LOCAL), await localFiles(ctx.host, ABSTINENCE)], [[FILE], []]);
    assert.equal((await page(ctx.host)).folds.length, 0);
  });
});

describe("Watch history on a fold", () => {
  it("is merged per Viewer: plays and O-count added, the later play's resume point, an existing rating kept", async () => {
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    // Viewer 7 watched the StashDB Scene first, then the Local Scene.
    await gql(ctx, "SceneAddPlay", { id: ABSTINENCE });
    await gql(ctx, "SceneSaveActivity", { id: ABSTINENCE, resume_time: 300, play_duration: 100 });
    await gql(ctx, "SceneAddO", { id: ABSTINENCE });
    await gql(ctx, "SceneAddO", { id: ABSTINENCE });
    await gql(ctx, "SceneUpdate", { input: { id: ABSTINENCE, rating100: 80 } });
    ctx.clock.now += 60_000;
    await gql(ctx, "SceneAddPlay", { id: LOCAL });
    await gql(ctx, "SceneAddPlay", { id: LOCAL });
    await gql(ctx, "SceneSaveActivity", { id: LOCAL, resume_time: 95, play_duration: 40 });
    await gql(ctx, "SceneAddO", { id: LOCAL });
    await gql(ctx, "SceneUpdate", { input: { id: LOCAL, rating100: 60 } });
    // Viewer 8 watched only the Local Scene, and rated it.
    await gql(ctx, "SceneAddPlay", { id: LOCAL }, "8");
    await gql(ctx, "SceneSaveActivity", { id: LOCAL, resume_time: 12, play_duration: 12 }, "8");
    await gql(ctx, "SceneUpdate", { input: { id: LOCAL, rating100: 40 } }, "8");

    stashdbLearns(ctx);
    await scan(ctx, T + 8 * DAY);
    const query = `query FindScene($id: ID) { findScene(id: $id) { id resume_time play_count o_counter rating100 play_duration } }`;
    const seven = (await gql(ctx, "FindScene", { id: ABSTINENCE }, "7", query)).data!.findScene;
    assert.deepEqual([seven.play_count, seven.o_counter, seven.resume_time, seven.rating100, seven.play_duration], [3, 3, 95, 80, 140]);
    const eight = (await gql(ctx, "FindScene", { id: ABSTINENCE }, "8", query)).data!.findScene;
    assert.deepEqual([eight.play_count, eight.o_counter, eight.resume_time, eight.rating100], [1, 0, 12, 40]);
  });

  const HISTORY = `query FindScene($id: ID) { findScene(id: $id) { id play_count last_played_at rating100 } }`;

  it("carries plays and ratings Ether keeps in its own stores, from the Viewer's next request", async () => {
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    // Viewer 7 played the Local Scene twice in Ether's own apps and rated it there; StashFlow never saw it.
    const lastPlay = Date.UTC(2026, 10, 3, 20, 0);
    ctx.ether.set("7", LOCAL, { playCount: 2, lastPlayedAt: lastPlay, rating: 7 });
    // And the StashDB Scene once, earlier, there too.
    ctx.ether.set("7", ABSTINENCE, { playCount: 1, lastPlayedAt: lastPlay - DAY });
    stashdbLearns(ctx);
    await scan(ctx, T + 8 * DAY);
    const seven = (await gql(ctx, "FindScene", { id: ABSTINENCE }, "7", HISTORY)).data!.findScene;
    assert.deepEqual([seven.play_count, seven.last_played_at, seven.rating100], [3, new Date(lastPlay).toISOString(), 70]);
    const again = (await gql(ctx, "FindScene", { id: ABSTINENCE }, "7", HISTORY)).data!.findScene;
    assert.equal(again.play_count, 3, "merged once");
    // The rating is Ether's too, for every Ether app.
    assert.equal(ctx.ether.byViewer.get("7")!.get(ABSTINENCE)!.rating, 7);
  });

  it("drops the resume point when the Viewer played later in another Ether app, not for Ether's copy of the same play", async () => {
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    await gql(ctx, "SceneAddPlay", { id: LOCAL });
    await gql(ctx, "SceneSaveActivity", { id: LOCAL, resume_time: 95 });
    await gql(ctx, "SceneAddPlay", { id: LOCAL }, "8");
    await gql(ctx, "SceneSaveActivity", { id: LOCAL, resume_time: 50 }, "8");
    // Viewers 9 and 10 played it in StashFlow too, then again in Ether's own apps 59 and 61 seconds
    // after StashFlow's play: within `OWN_REPORT_MS` Ether's play is taken for StashFlow's own.
    for (const [viewer, resume] of [["9", 30], ["10", 40]] as const) {
      await gql(ctx, "SceneAddPlay", { id: LOCAL }, viewer);
      await gql(ctx, "SceneSaveActivity", { id: LOCAL, resume_time: resume }, viewer);
    }
    /** Viewer `v` played it again in Ether's own apps, `ms` after StashFlow's play (Ether stamped that one `REPORT_TRIP_MS` late). */
    const playedElsewhere = (v: string, ms: number) => {
      const after = ctx.ether.byViewer.get(v)!.get(LOCAL)!;
      ctx.ether.set(v, LOCAL, { playCount: after.playCount + 1, lastPlayedAt: after.lastPlayedAt! - REPORT_TRIP_MS + ms });
    };
    // Viewer 8 played it again two hours later in Ether's own apps.
    playedElsewhere("8", 2 * 3_600_000);
    playedElsewhere("9", 59_000);
    playedElsewhere("10", 61_000);
    stashdbLearns(ctx);
    await scan(ctx, T + 8 * DAY);
    const query = `query FindScene($id: ID) { findScene(id: $id) { id resume_time } }`;
    const resume = async (v: string) => (await gql(ctx, "FindScene", { id: ABSTINENCE }, v, query)).data!.findScene.resume_time;
    assert.equal(await resume("7"), 95, "the same play");
    assert.equal(await resume("8"), null, "a later play elsewhere");
    assert.equal(await resume("9"), 30, "59 s later: taken for the same play");
    assert.equal(await resume("10"), null, "61 s later: a later play elsewhere");
  });

  it("keeps the StashDB Scene's rating, wherever the Viewer gave it", async () => {
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    await gql(ctx, "SceneUpdate", { input: { id: LOCAL, rating100: 60 } });
    // Rated in Ether's own apps, never in StashFlow.
    ctx.ether.set("7", ABSTINENCE, { rating: 9 });
    stashdbLearns(ctx);
    await scan(ctx, T + 8 * DAY);
    const seven = (await gql(ctx, "FindScene", { id: ABSTINENCE }, "7", HISTORY)).data!.findScene;
    assert.equal(seven.rating100, 90);
    assert.equal(ctx.ether.byViewer.get("7")!.get(ABSTINENCE)!.rating, 9);
  });

  it("is merged for a Viewer who does not come back within the 30 days from what the add-on keeps", async () => {
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    await gql(ctx, "SceneAddPlay", { id: LOCAL }, "8");
    stashdbLearns(ctx);
    await scan(ctx, T + 8 * DAY);
    await scan(ctx, T + 39 * DAY);
    const eight = (await gql(ctx, "FindScene", { id: ABSTINENCE }, "8", HISTORY)).data!.findScene;
    assert.equal(eight.play_count, 1);
  });
});

// Grilling decision 25 (live check 2026-11-28): a Local Scene's file replaced in place, as by a
// better copy downloaded over it, is still that Local Scene's file. New contents StashDB knows by
// fingerprint fold it; a name Match alone still never does.
describe("a Local Scene's file replaced in place", () => {
  const NEW_MD5 = "0cc175b9c0f1b6a831c399e269772661";
  const NEW_OSHASH = "0f1e2d3c4b5a6978";
  const better = () => video({ size: 1_600_000_000, mtime: 1_732_200_000, md5: NEW_MD5, oshash: NEW_OSHASH, phash: "0102030405060708" });

  it("by contents StashDB fingerprints folds the Local Scene, with its Watch history", async () => {
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    await gql(ctx, "SceneAddPlay", { id: LOCAL });
    await gql(ctx, "SceneSaveActivity", { id: LOCAL, resume_time: 95, play_duration: 40 });
    await gql(ctx, "SceneAddO", { id: LOCAL });

    ctx.db.scenes = [abstinence([{ hash: NEW_OSHASH, algorithm: "OSHASH", duration: 1796 }])];
    ctx.host.fakeFolders.tree[ROOT]![FILE] = better();
    await scan(ctx, T + DAY);

    assert.deepEqual(await localFiles(ctx.host, ABSTINENCE), [FILE]);
    assert.equal(await listed(ctx, LOCAL), false);
    assert.equal((await page(ctx.host)).folds.length, 1);
    const query = `query FindScene($id: ID) { findScene(id: $id) { id resume_time play_count o_counter } }`;
    const seven = (await gql(ctx, "FindScene", { id: ABSTINENCE }, "7", query)).data!.findScene;
    assert.deepEqual([seven.play_count, seven.o_counter, seven.resume_time], [1, 1, 95]);
  });

  // Live 2026-11-28: the new contents were a copy of a file already in the library, which takes
  // the same-contents path (`twins.copied`), not the fingerprint lookup.
  it("by a copy of a file already identified by fingerprint folds the Local Scene too", async () => {
    const OTHER = "elsewhere/abstinence.mp4";
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    await gql(ctx, "SceneAddPlay", { id: LOCAL });
    ctx.db.scenes = [abstinence([{ hash: NEW_OSHASH, algorithm: "OSHASH", duration: 1796 }])];
    ctx.host.fakeFolders.tree[ROOT]![OTHER] = better();
    await scan(ctx, T + DAY);
    assert.deepEqual(await localFiles(ctx.host, ABSTINENCE), [OTHER]);

    ctx.host.fakeFolders.tree[ROOT]![FILE] = better();
    await scan(ctx, T + 2 * DAY);
    assert.deepEqual((await localFiles(ctx.host, ABSTINENCE)).sort(), [OTHER, FILE].sort());
    assert.equal((await page(ctx.host)).folds.length, 1);
    const query = `query FindScene($id: ID) { findScene(id: $id) { id play_count } }`;
    assert.equal((await gql(ctx, "FindScene", { id: ABSTINENCE }, "7", query)).data!.findScene.play_count, 1);
  });

  it("after going Missing, coming back with contents StashDB fingerprints folds the Local Scene too", async () => {
    const OTHER = "other.mp4";
    const ctx = setup({ [FILE]: video(), [OTHER]: video({ size: 900_000_000, md5: "e4d909c290d0fb1ca068ffaddf22cbd0", oshash: "1122334455667788", phash: "8877665544332211" }) });
    (ctx.host as unknown as Record<string, unknown>).settings = { get: () => ({ localLossPercent: 100 }) };
    await scan(ctx, T);
    await gql(ctx, "SceneAddPlay", { id: LOCAL });
    delete ctx.host.fakeFolders.tree[ROOT]![FILE];
    await scan(ctx, T + DAY);
    assert.deepEqual(await localFiles(ctx.host, LOCAL), [], "Missing");

    ctx.db.scenes = [abstinence([{ hash: NEW_OSHASH, algorithm: "OSHASH", duration: 1796 }])];
    ctx.host.fakeFolders.tree[ROOT]![FILE] = better();
    await scan(ctx, T + 2 * DAY);
    assert.deepEqual(await localFiles(ctx.host, ABSTINENCE), [FILE]);
    assert.equal((await page(ctx.host)).folds.length, 1);
    const query = `query FindScene($id: ID) { findScene(id: $id) { id play_count } }`;
    assert.equal((await gql(ctx, "FindScene", { id: ABSTINENCE }, "7", query)).data!.findScene.play_count, 1);
  });

  it("by contents StashDB does not know becomes a new Local Scene; the old one leaves, its history kept", async () => {
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    await gql(ctx, "SceneAddPlay", { id: LOCAL });
    ctx.host.fakeFolders.tree[ROOT]![FILE] = better();
    await scan(ctx, T + DAY);
    const NEW_LOCAL = `local-${NEW_MD5}`;
    assert.deepEqual(await localFiles(ctx.host, NEW_LOCAL), [FILE]);
    assert.deepEqual(await unmatched(ctx), [NEW_LOCAL], "the old Local Scene leaves");
    assert.equal(exists(ctx.host, LOCAL), false);
    assert.equal((await page(ctx.host)).folds.length, 0);
    // Its Watch history stays in the add-on's store: the old contents back bring it back.
    ctx.host.fakeFolders.tree[ROOT]![FILE] = video({ mtime: 1_732_400_000 });
    await scan(ctx, T + 2 * DAY);
    const query = `query FindScene($id: ID) { findScene(id: $id) { id play_count } }`;
    assert.equal((await gql(ctx, "FindScene", { id: LOCAL }, "7", query)).data!.findScene.play_count, 1);
  });

  it("matched by name alone does not fold", async () => {
    const ctx = setup({ [FILE]: video() });
    await scan(ctx, T);
    // StashDB has the Scene the name reads, on the right date, with no fingerprint of either copy.
    ctx.db.scenes = [abstinence()];
    ctx.host.fakeFolders.tree[ROOT]![FILE] = better();
    await scan(ctx, T + DAY);
    assert.equal((await page(ctx.host)).folds.length, 0);
  });
});
