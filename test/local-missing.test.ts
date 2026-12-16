// Missing files and the safety rules (local library ticket 08; grilling decision 5): a scan changes
// anything only when every picked folder is reachable and not empty; a scan that would lose more
// than a share of a folder (a setting, 10%) or a whole subfolder only flags the loss until the owner
// confirms it; otherwise a file that is gone becomes Missing. A Local Scene whose only file is
// Missing is hidden but kept, a StashDB Scene stops being Available through the file, and a file
// Missing for the wait (a setting, 7 days, counted in healthy scans) is removed. A file that returns
// brings everything back. Driven through the plugin as Ether sees it (MemoryHost, FakeStashDB, the
// folders fake), asserting what StashFlow and the owner's console page show.

import assert from "node:assert/strict";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { localEditAction } from "../src/local/edit.ts";
import { LOCAL_CONFIRM_LOSS_ACTION, LOCAL_LOSS_PERCENT_SETTING, LOCAL_MISSING_DAYS_SETTING, LOCAL_REMOVE_MISSING_ACTION, removeMissingAction } from "../src/local/missing.ts";
import { LOCAL_LIBRARY_PAGE, LOCAL_LIBRARY_SPEC, type LocalLibraryPage } from "../src/local/page.ts";
import { LOCAL_SCAN_MINUTES_SETTING, localScanStep, localScanWanted } from "../src/local/scan.ts";
import { RUN_NOW_JOB } from "../src/work/routes.ts";
import { resolve } from "../src/playback/resolve.ts";
import { handle } from "../src/plugin.ts";
import { countLibrary } from "../src/stash/counts.ts";
import { answer } from "../src/stash/graphql.ts";
import { exactCount } from "../src/stash/paging.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { fault, type FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { backgroundJob, facetFilter, MemoryHost } from "../src/testing/memory-host.ts";
import { checkSpecStrings, validatePluginSpec } from "./viewspec.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
const en: Record<string, string> = manifest.ether.strings.en;

const ROOT = "/Volumes/media/scenes";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.parse("2026-11-27T12:00:00Z");

/** A StashDB Scene under a Tag the import leaves out, and the file that Matches it. */
const EXCLUDED = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
const MATCHED = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4";
/** A video StashDB does not know: a Local Scene of its own. */
const OWN = "Holiday at the Lake.mp4";
const OWN_MD5 = "9e107d9d372bb6826bd81d3542a419d6";
const LOCAL = `local-${OWN_MD5}`;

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

/** `n` other videos StashDB does not know, each its own Local Scene, so one loss is a small share. */
const others = (n: number, folder = "more") => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${folder}/clip ${String(i).padStart(3, "0")}.mp4`, video(600 + i)]));

const values = (item: KindItemInput, field: string): string[] => {
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

/** One picked folder, StashDB with the excluded Scene, and a `kinds.browse` over what was written. */
function setup(files: Record<string, FakeFile>, settings: Record<string, unknown> = {}) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => ({ excludeTags: ["Virtual Reality"], ...settings }) };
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

/** A whole scan at `now`, call after call, as Ether runs the job. */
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

/** StashFlow's FindScene: the Scene and its Organized (Available), or null. */
async function scene(ctx: Ctx, id: string) {
  const s = (await gql(ctx, "FindScene", { id })).data!.findScene as { id: string; organized: boolean; play_count: number } | null;
  return s ? { id: s.id, organized: s.organized, plays: s.play_count } : null;
}

async function page(host: MemoryHost): Promise<LocalLibraryPage> {
  const res = await handle({ method: "GET", path: LOCAL_LIBRARY_PAGE }, host);
  assert.equal(res.status, 200);
  return res.body as unknown as LocalLibraryPage;
}

const rows = (p: LocalLibraryPage, table: "scan" | "held" | "missing") => (p.data[table] as { key: string; label: string; value: string; tone: string }[]);
const rowValue = (p: LocalLibraryPage, table: "scan" | "held" | "missing", key: string) => rows(p, table).find((r) => r.key === key)?.value ?? "";

describe("a picked folder that is empty or cannot be read", () => {
  it("makes the scan change nothing, and the page warns", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), [MATCHED]: video(1795) });
    await scan(ctx);
    assert.deepEqual((await listed(ctx)).sort(), [EXCLUDED, LOCAL].sort());
    // The share drops: the mount point is left empty.
    ctx.host.fakeFolders.tree[ROOT] = {};
    await scan(ctx, T0 + HOUR);
    assert.deepEqual((await listed(ctx)).sort(), [EXCLUDED, LOCAL].sort(), "nothing hidden or removed");
    assert.deepEqual(await scene(ctx, EXCLUDED), { id: EXCLUDED, organized: true, plays: 0 });
    const p = await page(ctx.host);
    const warning = rows(p, "scan").find((r) => r.key === "last");
    assert.match(warning?.value ?? "", /empty/);
    assert.equal(warning?.tone, "warning");
    assert.deepEqual(rows(p, "missing"), [], "no file is Missing");
  });

  it("changes nothing when the folder cannot be read at all, not even new files", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }) });
    await scan(ctx);
    ctx.host.fakeFolders.tree[ROOT]!["new.mp4"] = video(900);
    ctx.host.fakeFolders.listFault = () => fault("host_error", "open .: input/output error");
    await scan(ctx, T0 + HOUR);
    assert.deepEqual(await listed(ctx), [LOCAL]);
    assert.match(rowValue(await page(ctx.host), "scan", "last"), /could not be read/);
  });
});

describe("a file that is gone", () => {
  it("hides its Local Scene, which keeps its Watch history and comes back with the file", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), ...others(20) });
    await scan(ctx);
    await gql(ctx, "SceneAddPlay", { id: LOCAL });
    // The owner's edit, on the Local library page.
    const edited = await localEditAction(ctx.host, { params: { values: { scene: LOCAL, title: "Lake holiday, 2019" } } }, { stashdb: ctx.db });
    assert.equal(edited.toast?.kind, "success", edited.toast?.text);
    const file = ctx.tree[OWN]!;
    delete ctx.tree[OWN];
    await scan(ctx, T0 + HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), false, "hidden from the Scenes tab");
    const inUnmatched = await gql(ctx, "FindScenes", { filter: { per_page: 100 }, scene_filter: { groups: { value: ["unmatched"], modifier: "INCLUDES" } } });
    assert.equal((inUnmatched.data!.findScenes.scenes as { id: string }[]).some((s) => s.id === LOCAL), false, "and from the Unmatched Group");
    const played = (await resolve(ctx.host, { item: ctx.host.storedItems("scene").find((i) => i.id === LOCAL)! })) as { sources: unknown[] };
    assert.deepEqual(played.sources, [], "nothing to play while Missing");
    assert.equal(ctx.host.storedItems("scene").find((i) => i.id === LOCAL)?.title, "Lake holiday, 2019", "kept with its edits");
    assert.equal((await page(ctx.host)).data.scenes.some((r) => r.id === LOCAL), true, "and still on the page, to edit");
    // It comes back, as it was.
    ctx.tree[OWN] = file;
    await scan(ctx, T0 + 2 * HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), true);
    assert.deepEqual(await scene(ctx, LOCAL), { id: LOCAL, organized: true, plays: 1 });
    assert.equal(ctx.host.storedItems("scene").find((i) => i.id === LOCAL)?.title, "Lake holiday, 2019");
  });

  it("stops a StashDB Scene being Available through it, without leaving the library, until it returns", async () => {
    const ctx = setup({ [MATCHED]: video(1795), ...others(20) });
    await scan(ctx);
    assert.deepEqual(await scene(ctx, EXCLUDED), { id: EXCLUDED, organized: true, plays: 0 });
    const file = ctx.tree[MATCHED]!;
    delete ctx.tree[MATCHED];
    await scan(ctx, T0 + HOUR);
    assert.deepEqual(await scene(ctx, EXCLUDED), { id: EXCLUDED, organized: false, plays: 0 }, "kept, though the import excludes its Tag");
    ctx.tree[MATCHED] = file;
    await scan(ctx, T0 + 2 * HOUR);
    assert.deepEqual(await scene(ctx, EXCLUDED), { id: EXCLUDED, organized: true, plays: 0 });
  });

  it("is listed on the Local library page", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), ...others(20) });
    await scan(ctx);
    delete ctx.tree[OWN];
    await scan(ctx, T0 + HOUR);
    const p = await page(ctx.host);
    const missing = rows(p, "missing");
    assert.equal(missing.length, 1);
    assert.equal(missing[0]!.label, OWN);
    assert.match(missing[0]!.value, /Missing since/);
    assert.match(missing[0]!.value, /removed in 7 days/);
  });

  it("in a folder of more than 1,000 files is found whether it is on the first page or not", async () => {
    const many = Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`big/f${String(i).padStart(4, "0")}.txt`, { size: 1, mtime: 1 }]));
    const ctx = setup({ "big/zz own.mp4": video(1260, { md5: OWN_MD5 }), ...many });
    await scan(ctx);
    await scan(ctx, T0 + HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), true, "past the first page, still there");
    assert.equal(rows(await page(ctx.host), "missing").filter((r) => r.key !== "none").length, 0);
    delete ctx.tree["big/zz own.mp4"];
    await scan(ctx, T0 + 2 * HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), false, "gone from a complete listing: Missing");
    assert.equal(rows(await page(ctx.host), "missing").length, 1);
  });
});

describe("StashFlow's lists while some Local Scene stays hidden (ticket 27)", () => {
  /** Another Local Scene whose file goes Missing, so hiding stays on throughout. */
  const STAYS_GONE = "more/clip 000.mp4";

  /** Scanned, counted (so lists remember their pages), with one Local Scene hidden for good. */
  async function withOneHidden() {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), ...others(20) });
    await scan(ctx);
    await countLibrary(ctx.host.kv, ctx.host.storedItems("scene"));
    delete ctx.tree[STAYS_GONE];
    await scan(ctx, T0 + HOUR);
    return ctx;
  }

  it("shows a Local Scene in the very next list once its Missing file returns", async () => {
    const ctx = await withOneHidden();
    const file = ctx.tree[OWN]!;
    delete ctx.tree[OWN];
    await scan(ctx, T0 + 2 * HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), false, "hidden while Missing");
    ctx.tree[OWN] = file;
    await scan(ctx, T0 + 3 * HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), true, "back in the next list");
  });

  it("leaves a Local Scene out of the very next list once it is hidden", async () => {
    const ctx = await withOneHidden();
    assert.equal((await listed(ctx)).includes(LOCAL), true);
    delete ctx.tree[OWN];
    await scan(ctx, T0 + 2 * HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), false, "gone from the next list");
  });

  // Ticket 28: a filtered list's count, remembered as its pages are, holds only while what is hidden is unchanged.
  it("counts a list that leaves hidden Scenes out afresh once another is hidden", async () => {
    const ctx = await withOneHidden();
    const shown: KindBrowseQuery = { facets: { localFile: ["yes"] }, excludeFacets: { localFile: ["no"] } };
    const before = await exactCount(ctx.host, shown);
    delete ctx.tree[OWN];
    await scan(ctx, T0 + 2 * HOUR);
    assert.equal(await exactCount(ctx.host, shown), before! - 1);
  });

  it("keeps a list's remembered page while nothing hidden changes", async () => {
    const ctx = await withOneHidden();
    const first = await listed(ctx);
    await scan(ctx, T0 + 2 * HOUR);
    const browses: { facets?: Record<string, unknown> }[] = [];
    const browse = ctx.host.kinds.browse!;
    (ctx.host as unknown as { kinds: Record<string, unknown> }).kinds.browse = (kind: string, q: Parameters<typeof browse>[1]) => {
      browses.push(q);
      return browse.call(ctx.host.kinds, kind, q);
    };
    assert.deepEqual(await listed(ctx), first);
    assert.deepEqual(browses.map((q) => Object.keys(q.facets ?? {})), [["stashId"]], "the page read again from its ids alone");
  });
});

describe("a listing that fails part-way", () => {
  /** Ether answers small pages here, so a folder of a few files takes several. */
  function paged(files: Record<string, FakeFile>) {
    const ctx = setup(files);
    ctx.host.fakeFolders.pageLimit = 3;
    return ctx;
  }
  const failLaterPagesOf = (ctx: Ctx, path: string) => {
    ctx.host.fakeFolders.listFault = (call) => (call.path === path && call.cursor !== "" ? new Error("folders.list: read failed") : undefined);
  };

  it("of a subfolder changes nothing in it: no file there goes Missing, none is taken in", async () => {
    const ctx = paged({ ...others(20), "sub/a.txt": { size: 1, mtime: 1 }, "sub/b.txt": { size: 1, mtime: 1 }, "sub/c.txt": { size: 1, mtime: 1 }, "sub/zz own.mp4": video(1260, { md5: OWN_MD5 }) });
    await scan(ctx);
    assert.equal((await listed(ctx)).includes(LOCAL), true);
    delete ctx.tree["sub/zz own.mp4"];
    ctx.tree["sub/a new.mp4"] = video(999);
    failLaterPagesOf(ctx, "sub");
    const items = ctx.host.storedItems("scene").length;
    await scan(ctx, T0 + HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), true, "not Missing: the listing did not finish");
    assert.equal(rows(await page(ctx.host), "missing").filter((r) => r.key !== "none").length, 0);
    assert.equal(ctx.host.storedItems("scene").length, items, "the new file on the first page waits too");
    delete ctx.host.fakeFolders.listFault;
    await scan(ctx, T0 + 2 * HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), false, "read in full again: Missing");
    assert.equal(ctx.host.storedItems("scene").length, items + 1, "and the new file is in");
  });

  it("of a picked folder makes the scan change nothing, and says so", async () => {
    // By name the picked folder's first page is the video, a.txt and b.txt; the second fails.
    const ctx = paged({ ...others(20), [OWN]: video(1260, { md5: OWN_MD5 }), "a.txt": { size: 1, mtime: 1 }, "b.txt": { size: 1, mtime: 1 }, "c.txt": { size: 1, mtime: 1 } });
    await scan(ctx);
    delete ctx.tree[OWN];
    failLaterPagesOf(ctx, "");
    await scan(ctx, T0 + HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), true);
    assert.equal(rows(await page(ctx.host), "missing").filter((r) => r.key !== "none").length, 0);
    assert.match(rowValue(await page(ctx.host), "scan", "last"), /could not be read/);
  });
});

describe("a large loss", () => {
  it("of more than 10% of a folder is held back, changing nothing, until the owner confirms it", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), ...others(8) });
    await scan(ctx);
    delete ctx.tree[OWN];
    delete ctx.tree["more/clip 000.mp4"];
    await scan(ctx, T0 + HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), true, "nothing hidden yet");
    let p = await page(ctx.host);
    assert.match(rowValue(p, "held", "reason"), /2 of 9 files/);
    assert.match(rowValue(p, "held", "files"), /Holiday at the Lake\.mp4/);
    assert.ok(JSON.stringify(p.spec).includes(`"action":"${LOCAL_CONFIRM_LOSS_ACTION}"`), "with a confirm button");
    // A new file waits too: a held-back scan changes nothing.
    ctx.tree["new.mp4"] = video(999);
    await scan(ctx, T0 + 2 * HOUR);
    assert.equal(ctx.host.storedItems("scene").length, 9);
    const confirmed = await handle({ method: "POST", path: `/ether/action/${LOCAL_CONFIRM_LOSS_ACTION}`, body: {} }, ctx.host);
    assert.deepEqual(backgroundJob(confirmed.body), { path: RUN_NOW_JOB, title: "Run now" });
    assert.equal(await localScanWanted(ctx.host, T0 + 2 * HOUR + 1), true, "the scan asked for");
    await scan(ctx, T0 + 3 * HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), false, "Missing once confirmed");
    assert.equal(ctx.host.storedItems("scene").length, 10, "and the new file is in");
    p = await page(ctx.host);
    assert.deepEqual(rows(p, "held"), [], "nothing held back");
    assert.equal(rows(p, "missing").length, 2);
  });

  it("follows the owner's share", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), ...others(8) }, { [LOCAL_LOSS_PERCENT_SETTING]: 25 });
    await scan(ctx);
    delete ctx.tree[OWN];
    delete ctx.tree["more/clip 000.mp4"];
    await scan(ctx, T0 + HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), false, "2 of 9 is under 25%");
  });

  it("of a whole subfolder of 3 files is held back", async () => {
    const ctx = setup({ [`trip/${OWN}`]: video(1260, { md5: OWN_MD5 }), "trip/b.mp4": video(1501), "trip/c.mp4": video(1502), ...others(30) });
    await scan(ctx);
    delete ctx.tree[`trip/${OWN}`];
    delete ctx.tree["trip/b.mp4"];
    delete ctx.tree["trip/c.mp4"];
    await scan(ctx, T0 + HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), true);
    assert.match(rowValue(await page(ctx.host), "held", "reason"), /whole folder trip/);
  });

  for (const n of [1, 2]) {
    it(`of a whole subfolder of ${n} ${n === 1 ? "file" : "files"} is not held back: they go Missing`, async () => {
      const extra: Record<string, FakeFile> = n === 2 ? { "trip/b.mp4": video(1501) } : {};
      const ctx = setup({ [`trip/${OWN}`]: video(1260, { md5: OWN_MD5 }), ...extra, ...others(30) });
      await scan(ctx);
      delete ctx.tree[`trip/${OWN}`];
      delete ctx.tree["trip/b.mp4"];
      await scan(ctx, T0 + HOUR);
      assert.equal((await listed(ctx)).includes(LOCAL), false, "Missing");
      assert.deepEqual(rows(await page(ctx.host), "held"), [], "nothing held back");
    });
  }
});

describe("removal", () => {
  it("comes after the wait, counted in healthy scans only", async () => {
    // Daily scans and a one-day... no: the owner's 7 days, scanned daily.
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), [MATCHED]: video(1795), ...others(30) }, { [LOCAL_SCAN_MINUTES_SETTING]: 1440 });
    await scan(ctx);
    delete ctx.tree[OWN];
    delete ctx.tree[MATCHED];
    await scan(ctx, T0 + DAY); // Missing from here
    for (let d = 2; d <= 4; d++) await scan(ctx, T0 + d * DAY);
    // The share drops for three days: those scans change nothing, and do not count.
    const kept = ctx.host.fakeFolders.tree[ROOT]!;
    ctx.host.fakeFolders.tree[ROOT] = {};
    for (let d = 5; d <= 7; d++) await scan(ctx, T0 + d * DAY);
    ctx.host.fakeFolders.tree[ROOT] = kept;
    for (let d = 8; d <= 10; d++) await scan(ctx, T0 + d * DAY);
    assert.ok(ctx.host.storedItems("scene").some((i) => i.id === LOCAL), "six healthy days: still kept");
    assert.match(rowValue(await page(ctx.host), "missing", OWN), /removed in 1 day/);
    await scan(ctx, T0 + 11 * DAY);
    assert.equal(ctx.host.storedItems("scene").some((i) => i.id === LOCAL), false, "the Local Scene goes with its file");
    assert.equal(await scene(ctx, EXCLUDED), null, "the excluded Scene leaves the library");
    assert.equal(rows(await page(ctx.host), "missing").filter((r) => r.key !== "none").length, 0);
  });

  it("follows the owner's wait", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), ...others(30) }, { [LOCAL_MISSING_DAYS_SETTING]: 1 });
    await scan(ctx);
    delete ctx.tree[OWN];
    for (let h = 1; h <= 24; h++) await scan(ctx, T0 + h * HOUR);
    assert.ok(ctx.host.storedItems("scene").some((i) => i.id === LOCAL), "23 hours of healthy scans");
    await scan(ctx, T0 + 25 * HOUR);
    assert.equal(ctx.host.storedItems("scene").some((i) => i.id === LOCAL), false);
  });

  it("can be done by hand from the Local library page", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), [MATCHED]: video(1795), ...others(30) });
    await scan(ctx);
    delete ctx.tree[OWN];
    delete ctx.tree[MATCHED];
    await scan(ctx, T0 + HOUR);
    assert.ok(JSON.stringify((await page(ctx.host)).spec).includes(`"action":"${LOCAL_REMOVE_MISSING_ACTION}"`));
    const done = await removeMissingAction(ctx.host, { stashdb: ctx.db, now: T0 + 2 * HOUR });
    assert.match(done.toast.text, /Removed 2 Missing files/);
    assert.equal(ctx.host.storedItems("scene").some((i) => i.id === LOCAL), false);
    assert.equal(await scene(ctx, EXCLUDED), null);
    assert.equal((await page(ctx.host)).data.scenes.some((r) => r.id === LOCAL), false, "nor among the page's Local Scenes");
    // A file removed by hand that comes back is new again.
    ctx.tree[OWN] = video(1260, { md5: OWN_MD5 });
    await scan(ctx, T0 + 3 * HOUR);
    assert.ok(ctx.host.storedItems("scene").some((i) => i.id === LOCAL));
    assert.equal((await page(ctx.host)).data.scenes.some((r) => r.id === LOCAL), true);
  });

  it("by hand answers when nothing is Missing", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }) });
    await scan(ctx);
    const r = await handle({ method: "POST", path: `/ether/action/${LOCAL_REMOVE_MISSING_ACTION}`, body: {} }, ctx.host);
    assert.match((r.body as unknown as { toast: { text: string } }).toast.text, /No file is Missing/);
  });
});

describe("the console", () => {
  it("passes Ether's page checks with the new panels", () => {
    assert.deepEqual(validatePluginSpec(JSON.parse(JSON.stringify(LOCAL_LIBRARY_SPEC))), []);
    assert.deepEqual(checkSpecStrings(LOCAL_LIBRARY_SPEC, en), []);
  });

  it("declares the share and the wait as settings", async () => {
    const schema = JSON.parse(await readFile(new URL("../settings.schema.json", import.meta.url), "utf8"));
    const field = (key: string) => schema.groups.flatMap((g: { fields: { key: string }[] }) => g.fields).find((f: { key: string }) => f.key === key);
    assert.deepEqual([field(LOCAL_LOSS_PERCENT_SETTING)?.kind, field(LOCAL_LOSS_PERCENT_SETTING)?.default], ["number", 10]);
    assert.deepEqual([field(LOCAL_MISSING_DAYS_SETTING)?.kind, field(LOCAL_MISSING_DAYS_SETTING)?.default], ["number", 7]);
  });
});

describe("the Matched files Group (#123)", () => {
  const inGroup = async (ctx: Ctx, id: string, modifier = "INCLUDES") => gql(ctx, "FindScenes", { filter: { per_page: 100 }, scene_filter: { groups: { value: [id], modifier } } });
  const ids = (r: Reply) => (r.data!.findScenes.scenes as { id: string }[]).map((s) => s.id);

  it("lists the StashDB Scenes with a Local file, never a Local Scene; Unmatched lists those", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), [MATCHED]: video(1795) });
    await scan(ctx);
    const groups = (await gql(ctx, "FindGroups", { filter: {} })).data!.findGroups.groups as { id: string; name: string }[];
    assert.deepEqual(groups.filter((g) => ["unmatched", "matched"].includes(g.id)).map((g) => g.name), ["Unmatched", "Matched files"]);
    assert.deepEqual(ids(await inGroup(ctx, "matched")), [EXCLUDED]);
    assert.deepEqual(ids(await inGroup(ctx, "unmatched")), [LOCAL]);
    assert.deepEqual(ids(await gql(ctx, "FindScenes", { filter: { per_page: 100 }, scene_filter: { groups: { value: ["unmatched", "matched"], modifier: "INCLUDES_ALL" } } })), [], "in both: none");
  });

  it("refuses leaving it out, which it cannot answer exactly", async () => {
    const ctx = setup({ [MATCHED]: video(1795) });
    await scan(ctx);
    const r = await inGroup(ctx, "matched", "EXCLUDES");
    assert.match(r.errors?.[0]?.message ?? "", /leaving out Matched files/);
  });

  it("leaves a StashDB Scene whose file is Missing", async () => {
    const ctx = setup({ [MATCHED]: video(1795), ...others(20) });
    await scan(ctx);
    delete ctx.tree[MATCHED];
    await scan(ctx, T0 + HOUR);
    assert.deepEqual(ids(await inGroup(ctx, "matched")), []);
  });
});

describe("a folder unpicked, then picked again", () => {
  // The Owner saw the Unmatched Scenes go from StashFlow after doing so (2026-12-14); not reproduced here.
  it("keeps its Local Scenes in StashFlow throughout, Unmatched included", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), ...others(3) });
    await scan(ctx);
    ctx.host.fakeFolders.picked = [];
    await scan(ctx, T0 + HOUR);
    assert.equal((await listed(ctx)).includes(LOCAL), true, "kept while unpicked");
    ctx.host.fakeFolders.picked = [ROOT];
    await scan(ctx, T0 + 2 * HOUR);
    restartInstanceForTest(ctx.host);
    assert.equal((await listed(ctx)).includes(LOCAL), true, "listed again");
    const inUnmatched = await gql(ctx, "FindScenes", { filter: { per_page: 100 }, scene_filter: { groups: { value: ["unmatched"], modifier: "INCLUDES" } } });
    assert.equal((inUnmatched.data!.findScenes.scenes as { id: string }[]).some((s) => s.id === LOCAL), true, "and in Unmatched");
  });
});

describe("a Group opened in StashFlow (#128)", () => {
  // StashFlow opens a Group in its own order, ascending: the add-on reads it as oldest first.
  it("lists Unmatched and Matched files oldest first, undated last, as their counts say", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), [MATCHED]: video(1795) });
    await scan(ctx);
    (ctx.host as unknown as { kinds: { browse: unknown } }).kinds.browse = (kind: string, q: KindBrowseQuery) => etherBrowse(ctx.host.storedItems("scene")).browse(kind, q);
    for (const [group, want] of [["unmatched", LOCAL], ["matched", EXCLUDED]] as const) {
      restartInstanceForTest(ctx.host);
      const r = await gql(ctx, "FindScenes", { filter: { per_page: 40, page: 1, sort: "group_scene_number", direction: "ASC" }, scene_filter: { groups: { value: [group], excludes: [], depth: 0, modifier: "INCLUDES" } } });
      assert.equal(r.errors, undefined);
      assert.deepEqual((r.data!.findScenes.scenes as { id: string }[]).map((s) => s.id), [want], group);
    }
  });
});

describe("sorting in a Group (#130)", () => {
  it("opens newest first, reverses with the direction, and takes StashFlow's other sorts", async () => {
    const ctx = setup({ [OWN]: video(1260, { md5: OWN_MD5 }), [MATCHED]: video(1795) });
    await scan(ctx);
    const eb = { asked: [] as KindBrowseQuery[] };
    (ctx.host as unknown as { kinds: { browse: unknown } }).kinds.browse = (kind: string, q: KindBrowseQuery) => {
      eb.asked.push(q);
      return etherBrowse(ctx.host.storedItems("scene")).browse(kind, q);
    };
    const sortOf = async (sort: string, direction: string) => {
      restartInstanceForTest(ctx.host);
      eb.asked.length = 0;
      const r = await gql(ctx, "FindScenes", { filter: { per_page: 40, page: 1, sort, direction }, scene_filter: { groups: { value: ["matched"], modifier: "INCLUDES" } } });
      assert.equal(r.errors, undefined);
      assert.deepEqual((r.data!.findScenes.scenes as { id: string }[]).map((s) => s.id), [EXCLUDED]);
      return eb.asked.find((q) => q.facets?.localFile)?.sort;
    };
    assert.equal(await sortOf("group_scene_number", "ASC"), "released:desc", "the Group's own order: newest first");
    assert.equal(await sortOf("group_scene_number", "DESC"), "released:asc");
    assert.equal(await sortOf("title", "ASC"), "title:asc");
    assert.equal(await sortOf("date", "ASC"), "released:asc");
  });
});
