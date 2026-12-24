// Scans that only look at changes (local library ticket 07): a scan reads the listings, compares
// each file's path, size and modified time with what it stored, and only probes and hashes new or
// changed files. A non-video is set aside after one probe. A folder of more than 1,000 files is
// read completely, page after page (ticket 19). Scans start from the schedule (an owner setting for how often)
// and from the console's Scan now, and the console's Local library page shows the progress.
// Driven through the plugin as Ether sees it (MemoryHost, FakeStashDB, the folders fake).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it, mock } from "node:test";

import { LOCAL_LIBRARY_PAGE, LOCAL_LIBRARY_SPEC, localScanCountRows, type LocalLibraryPage } from "../src/local/page.ts";
import { LOCAL_SCAN_ACTION, LOCAL_SCAN_MINUTES_SETTING, localScanStep, localScanWanted } from "../src/local/scan.ts";
import { WORK_JOB, WORK_SCHEDULE } from "../src/work/job.ts";
import { RUN_NOW_JOB } from "../src/work/routes.ts";
import { handle } from "../src/plugin.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { backgroundJob, MemoryHost } from "../src/testing/memory-host.ts";
import { checkSpecStrings, validatePluginSpec } from "./viewspec.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
const en: Record<string, string> = manifest.ether.strings.en;

const ROOT = "/Volumes/media/scenes";
const MIN = 60_000;
const T0 = Date.parse("2026-11-27T12:00:00Z");

const video = (durationSec = 1800, more: Partial<FakeFile> = {}): FakeFile => ({ size: 1_000_000_000, mtime: 1_732_000_000, video: { durationSec }, ...more });

function setup(files: Record<string, FakeFile>, settings: Record<string, unknown> = {}) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  (host as unknown as Record<string, unknown>).settings = { get: () => ({ ...settings }) };
  return { host, db: new FakeStashDB() };
}

/** The scan job, call after call until done, as Ether runs a job. */
async function scan(host: MemoryHost, db: FakeStashDB, now = T0) {
  for (let i = 0; i < 2000; i++) {
    const step = await localScanStep(host, { stashdb: db, now: () => now });
    if (step.done) return step;
  }
  throw new Error("the scan did not finish");
}

/** What the scan probed and hashed (its oshash read, #133) since the last call. */
function work(host: MemoryHost) {
  const probed = host.fakeFolders.probed.splice(0).map((p) => p.path).sort();
  const hashed = host.fakeFolders.hashed.splice(0).map((p) => p.path).sort();
  return { probed, hashed };
}

async function page(host: MemoryHost): Promise<LocalLibraryPage> {
  const res = await handle({ method: "GET", path: LOCAL_LIBRARY_PAGE }, host);
  assert.equal(res.status, 200);
  return res.body as unknown as LocalLibraryPage;
}

const value = (p: LocalLibraryPage, key: string) => p.data.scan.find((r) => r.key === key)?.value ?? "";

describe("a scan looks only at what changed", () => {
  it("probes and hashes nothing on a second scan of an unchanged folder", async () => {
    const { host, db } = setup({ "a.mp4": video(), "sub/b.mkv": video(), "notes.txt": { size: 10, mtime: 5 } });
    await scan(host, db);
    assert.deepEqual(work(host), { probed: ["a.mp4", "notes.txt", "sub/b.mkv"], hashed: ["a.mp4", "sub/b.mkv"] });
    await scan(host, db);
    assert.deepEqual(work(host), { probed: [], hashed: [] });
  });

  it("probes and hashes a file again when its size or modified time changes", async () => {
    const { host, db } = setup({ "a.mp4": video(), "b.mp4": video(), "c.mp4": video() });
    await scan(host, db);
    work(host);
    const tree = host.fakeFolders.tree[ROOT]!;
    tree["a.mp4"] = video(1800, { size: 2_000_000_000 });
    tree["b.mp4"] = video(1800, { mtime: 1_732_000_999 });
    await scan(host, db);
    assert.deepEqual(work(host), { probed: ["a.mp4", "b.mp4"], hashed: ["a.mp4", "b.mp4"] });
  });

  it("probes a non-video once, sets it aside unhashed, and probes it again only once it changes", async () => {
    const { host, db } = setup({ "cover.jpg": { size: 40_000, mtime: 7 } });
    const first = await scan(host, db);
    assert.equal(first.progress, "1 new or changed file, 1 passed over (not a video, or unreadable).");
    assert.deepEqual(host.logs, ["info: Local scan: Listed 1 file, 1 new or changed; 0 identified as Scenes, 0 made Local Scenes, 1 passed over (not videos, or unreadable)."]);
    assert.deepEqual(work(host), { probed: ["cover.jpg"], hashed: [] });
    assert.equal((await scan(host, db)).progress, "Nothing new.", "every count is 0");
    assert.equal(host.logs.length, 2, "one log line a job run");
    assert.match(host.logs[1]!, /Listed 1 file, 0 new or changed/);
    assert.deepEqual(work(host), { probed: [], hashed: [] }, "set aside quietly, not looked at again");
    host.fakeFolders.tree[ROOT]!["cover.jpg"] = { size: 41_000, mtime: 8 };
    await scan(host, db);
    assert.deepEqual(work(host), { probed: ["cover.jpg"], hashed: [] }, "changed: probed again, still never hashed");
  });
});

describe("a folder of more than 1,000 files", () => {
  /** `n` non-videos named `<prefix>0000.txt`… (cheap: one probe each, never hashed). */
  const many = (prefix: string, n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${prefix}${String(i).padStart(4, "0")}.txt`, { size: 10, mtime: 5 }]));

  it("is read completely, page after page: files and subfolders past the first 1,000 are seen", async () => {
    // Ether lists by name, 1,000 a page: `zz` and the subfolder `zsub` sort past the first page.
    const { host, db } = setup({ ...many("f", 1200), "zz last.mp4": video(), "zsub/inner.mp4": video() });
    const first = await scan(host, db);
    assert.match(host.logs.at(-1)!, /Listed 1202 files/);
    assert.equal(host.logs.length, 1, "one log line a job run, however many calls it took");
    const { probed, hashed } = work(host);
    assert.equal(probed.length, 1202, "every file probed once");
    assert.deepEqual(hashed, ["zsub/inner.mp4", "zz last.mp4"]);
    // Changes past the first page are seen too; unchanged files are left alone.
    host.fakeFolders.tree[ROOT]!["zz last.mp4"] = video(1800, { mtime: 1_800_000_000 });
    host.fakeFolders.tree[ROOT]!["f1100.txt"] = { size: 11, mtime: 6 };
    await scan(host, db);
    assert.deepEqual(work(host), { probed: ["f1100.txt", "zz last.mp4"], hashed: ["zz last.mp4"] });
  });

  it("is not flagged on the Local library page: nothing is left unread", async () => {
    const { host, db } = setup(many("f", 1200));
    await scan(host, db);
    const p = await page(host);
    assert.equal(p.data.scan.some((r) => /1,000/.test(r.value)), false);
  });
});

describe("starting a scan", () => {
  it("starts from the Local library page's Scan now", async () => {
    const { host } = setup({ "a.mp4": video() });
    await localScanWanted(host, T0); // a background route: the add-on learns its picked folder
    const spec = JSON.stringify((await page(host)).spec);
    assert.ok(spec.includes(`"action":"${LOCAL_SCAN_ACTION}"`), "the page has a Scan now button");
    const started = await handle({ method: "POST", path: `/ether/action/${LOCAL_SCAN_ACTION}`, body: {} }, host);
    assert.deepEqual(backgroundJob(started.body), { path: RUN_NOW_JOB, title: "Run now" });
  });

  it("does not start a second scan while one runs", async () => {
    const { host, db } = setup({ "a.mp4": video(), "b.mp4": video() });
    await localScanStep(host, { stashdb: db }); // the listing: the scan is under way
    const again = (await handle({ method: "POST", path: `/ether/action/${LOCAL_SCAN_ACTION}`, body: {} }, host)).body as unknown as { job?: string; toast?: { text: string } };
    assert.equal(again.job, RUN_NOW_JOB, "the Run now job carries it on");
    assert.equal(again.toast?.text, "Folder scan is running");
  });

  it("is wanted by Background work's schedule, hourly by default", async () => {
    const { host, db } = setup({ "a.mp4": video() });
    const scheduled = await handle({ method: "POST", path: WORK_SCHEDULE, body: {} }, host);
    assert.deepEqual(backgroundJob(scheduled.body), { path: WORK_JOB, title: "Background work" }, "never scanned: due now");
    await scan(host, db, T0);
    assert.equal(await localScanWanted(host, T0 + 59 * MIN), false);
    assert.equal(await localScanWanted(host, T0 + 60 * MIN), true);
  });

  it("follows the owner's interval, never more often than Ether's 15 minutes", async () => {
    const every = (minutes: unknown) => setup({ "a.mp4": video() }, { [LOCAL_SCAN_MINUTES_SETTING]: minutes });
    const { host: daily, db } = every(1440);
    await scan(daily, db, T0);
    assert.equal(await localScanWanted(daily, T0 + 23 * 60 * MIN), false);
    assert.equal(await localScanWanted(daily, T0 + 24 * 60 * MIN), true);
    const { host: often } = every(1);
    await scan(often, db, T0);
    assert.equal(await localScanWanted(often, T0 + 14 * MIN), false);
    assert.equal(await localScanWanted(often, T0 + 15 * MIN), true);
  });

  it("says so plainly when Ether gives no folders service", async () => {
    const { host } = setup({ "a.mp4": video() });
    (host as unknown as Record<string, unknown>).folders = undefined;
    const started = (await handle({ method: "POST", path: `/ether/action/${LOCAL_SCAN_ACTION}`, body: {} }, host)).body as unknown as { toast?: { text: string } };
    assert.equal(started.toast?.text, "Could not start: something went wrong in the add-on.");
    assert.ok(host.logs.some((l) => l.includes("folders service missing")), "the log has the whole error");
    const step = await localScanStep(host).catch((caught: Error) => ({ done: true, progress: caught.message }));
    assert.equal(step.done, true);
    assert.match(step.progress, /folders service missing/);
  });

  it("waits while there is no folder picked", async () => {
    const host = new MemoryHost({ folders: { [ROOT]: {} } });
    host.fakeFolders.picked = [];
    assert.equal(await localScanWanted(host, T0), false);
  });

  it("is declared to Ether: Background work's schedule, and the interval setting", async () => {
    assert.ok(manifest.ether.schedule.some((s: { call: string; every: string }) => s.call === WORK_SCHEDULE && s.every === "15m"));
    const schema = JSON.parse(await readFile(new URL("../settings.schema.json", import.meta.url), "utf8"));
    const field = schema.groups.flatMap((g: { fields: { key: string }[] }) => g.fields).find((f: { key: string }) => f.key === LOCAL_SCAN_MINUTES_SETTING);
    assert.equal(field?.kind, "number");
    assert.equal(field?.default, 60);
  });
});

describe("the Local library page", () => {
  it("is declared and passes Ether's page checks", async () => {
    const pages = manifest.ether.contributes.pages as { label: string; route: string }[];
    const declared = pages.find((p) => p.route === LOCAL_LIBRARY_PAGE);
    assert.ok(declared && en[declared.label.slice(3)]);
    assert.deepEqual(validatePluginSpec(JSON.parse(JSON.stringify(LOCAL_LIBRARY_SPEC))), []);
    assert.deepEqual(checkSpecStrings(LOCAL_LIBRARY_SPEC, en), []);
  });

  it("says when nothing has been scanned yet", async () => {
    const { host } = setup({});
    await localScanWanted(host, T0); // a background route: the add-on learns its picked folder
    const p = await page(host);
    assert.equal(typeof (await handle({ method: "GET", path: LOCAL_LIBRARY_PAGE }, host)).body, "object");
    assert.match(value(p, "last"), /Not scanned yet/);
    assert.match(value(p, "files"), /Nothing listed yet/);
  });

  it("shows a scan's progress, and counts it for the Diagnostics page", async () => {
    const { host, db } = setup({ "a.mp4": video(), "b.mp4": video(), "c.txt": { size: 1, mtime: 1 } });
    await localScanStep(host, { stashdb: db, now: () => T0 }); // the listing
    // The page reads the real clock: read it a second after the listing, or a scan that started
    // more than ten minutes ago would show as stopped once today passes T0.
    mock.timers.enable({ apis: ["Date"], now: T0 + 1000 });
    let p: LocalLibraryPage;
    try {
      p = await page(host);
    } finally {
      mock.timers.reset();
    }
    const counts = async () => Object.fromEntries((await localScanCountRows(host)).map((r) => [r.key, r.value]));
    assert.match(value(p, "next"), /^Scanning now/);
    assert.match(value(p, "files"), /^3 listed/);
    assert.equal((await counts()).waiting, "3");
    await scan(host, db);
    p = await page(host);
    assert.match(value(p, "last"), /^Finished/);
    assert.equal(value(p, "files"), "3 listed, 2 Local Scenes, 0 unreadable videos");
    assert.deepEqual(await counts(), { changed: "3", waiting: "0", identified: "0", unmatched: "2" });
    // A second scan lists the same files and has nothing new to look at.
    await scan(host, db);
    p = await page(host);
    assert.match(value(p, "files"), /^3 listed/);
    assert.equal((await counts()).changed, "0");
  });

  it("lists the videos Ether could not read, the first 100 by path with a count, and no file of another type", async () => {
    const broken = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`extras/clip ${String(i).padStart(3, "0")}.avi`, { size: 10 + i, mtime: 1 }]));
    const { host, db } = setup({ "a.mp4": video(), "cover.jpg": { size: 5, mtime: 1 }, "broken.wmv": { size: 7, mtime: 1 }, ...broken });
    await scan(host, db);
    const p = await page(host);
    const paths = p.data.unreadable.map((r) => r.path);
    assert.equal(paths.length, 100);
    assert.equal(paths[0], "broken.wmv");
    assert.equal(paths.includes("a.mp4") || paths.includes("cover.jpg"), false);
    assert.match(p.data.unreadableNote, /^102 videos Ether could not read, the first 100 shown\./);
  });
});

// Issue #81, after Ether 0.4's own scanner (`internal/localmedia/scan`): a file still being copied
// is not probed or hashed half-written, and a marked folder is left out.
describe("a file still being copied", () => {
  const NOW_SEC = Math.floor(T0 / 1000);

  it("is left for a scan a few minutes later when it was modified under a minute before the listing", async () => {
    const { host, db } = setup({ "done.mp4": video(), "copying.mp4": video(1800, { mtime: NOW_SEC - 10 }) });
    const first = await scan(host, db);
    assert.deepEqual(work(host).probed, ["done.mp4"]);
    assert.match(first.progress, /1 file still being copied, read again in a few minutes/);
    assert.equal(await localScanWanted(host, T0 + MIN), false, "not at once: the copy is under way");
    assert.equal(await localScanWanted(host, T0 + 5 * MIN), true, "a few minutes later, not at the hourly scan");
    await scan(host, db, T0 + 5 * MIN);
    assert.deepEqual(work(host).probed, ["copying.mp4"], "settled: read now");
    assert.equal(await localScanWanted(host, T0 + 10 * MIN), false, "back to the hourly scan");
  });

  it("is left when its size changed between the listing and its probe", async () => {
    const { host, db } = setup({ "growing.mp4": video() });
    let step = await localScanStep(host, { stashdb: db, now: () => T0 });
    assert.match(step.progress, /^Listed 1 file/);
    host.fakeFolders.tree[ROOT]!["growing.mp4"] = video(1800, { size: 1_500_000_000 });
    for (let i = 0; i < 100 && !step.done; i++) step = await localScanStep(host, { stashdb: db, now: () => T0 });
    assert.deepEqual(work(host).probed, [], "not probed half-written");
    assert.match(step.progress, /1 file still being copied/);
    await scan(host, db, T0 + 5 * MIN);
    assert.deepEqual(work(host).probed, ["growing.mp4"]);
  });
});

describe("a folder marked to be left out", () => {
  it("is skipped with everything under it when it holds a .ignore or .nomedia file", async () => {
    const { host, db } = setup({
      "keep.mp4": video(),
      "extras/.ignore": { size: 0, mtime: 5 },
      "extras/trailer.mp4": video(),
      "extras/deeper/more.mp4": video(),
      "samples/.nomedia": { size: 0, mtime: 5 },
      "samples/sample.mp4": video(),
    });
    await scan(host, db);
    assert.deepEqual(work(host).probed, ["keep.mp4"]);
  });
});
