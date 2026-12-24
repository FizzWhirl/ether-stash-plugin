// The folders the owner picks for the add-on in Ether (spec stories 1-2; ticket 23): the scan reads
// `folders.roots()`, local disks and network shares alike, with no setting to enter. Picking a
// folder makes a scan due at once (Ether's `plugin.folders.changed` event); un-picking one is a
// loss of its files, held back until the owner confirms; with no folder picked the page says to
// pick some and a scan changes nothing. Driven through the plugin as Ether sees it (MemoryHost,
// FakeStashDB, the folders fake).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import type { KindItemInput } from "../src/host.ts";
import { LOCAL_CONFIRM_LOSS_ACTION } from "../src/local/missing.ts";
import { LOCAL_LIBRARY_PAGE, type LocalLibraryPage } from "../src/local/page.ts";
import { LOCAL_SCAN_MINUTES_SETTING, localScanStep, localScanWanted } from "../src/local/scan.ts";
import { WORK_JOB, WORK_SCHEDULE } from "../src/work/job.ts";
import { resolve } from "../src/playback/resolve.ts";
import { handle } from "../src/plugin.ts";
import { foldersChanged, type FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { panelTitles } from "./status-helpers.ts";

const DISK = "/Volumes/media/scenes";
const SHARE = "/mnt/nas/videos";
const T0 = Date.parse("2026-11-27T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const video = (n: number, more: Partial<FakeFile> = {}): FakeFile => ({ size: 1_000_000 + n, mtime: 1_732_000_000, md5: `${n}`.padStart(32, "c"), video: { durationSec: 600 + n }, ...more });
const clips = (n: number, from = 0) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`clip ${i + from}.mp4`, video(i + from)]));

function setup(trees: Record<string, Record<string, FakeFile>>) {
  return { host: new MemoryHost({ folders: trees }), db: new FakeStashDB() };
}

async function scan(host: MemoryHost, db: FakeStashDB, now = T0) {
  host.fakeFolders.route = WORK_JOB;
  try {
    for (let i = 0; i < 2000; i++) if ((await localScanStep(host, { stashdb: db, now: () => now })).done) return;
  } finally {
    delete host.fakeFolders.route;
  }
  throw new Error("the scan did not finish");
}

/** The page, served as Ether serves it: a client route, where `folders.roots()` is refused. */
async function page(host: MemoryHost): Promise<LocalLibraryPage> {
  host.fakeFolders.route = LOCAL_LIBRARY_PAGE;
  try {
    return (await handle({ method: "GET", path: LOCAL_LIBRARY_PAGE }, host)).body as unknown as LocalLibraryPage;
  } finally {
    delete host.fakeFolders.route;
  }
}
const scanRow = async (host: MemoryHost, key: string) => (await page(host)).data.scan.find((r) => r.key === key)?.value ?? "";
const heldRow = async (host: MemoryHost) => (await page(host)).data.held[0]!;
/** The page's panels, each by its title's string key. */
const panelKeys = async (host: MemoryHost) => panelTitles((await page(host)).spec).map((t) => t!.slice(3));
const localScenes = (host: MemoryHost) => host.storedItems("scene").filter((i) => i.fields?.localFile === "yes").length;

/** Ether's delivery of the add-on's picks after the owner changed them; answers the reply. */
async function deliver(host: MemoryHost, id = "e1") {
  return (await handle({ method: "POST", path: "/ether/event", body: foldersChanged(host.fakeFolders, id) }, host)).body as unknown as { ack?: string[] };
}
async function schedule(host: MemoryHost, now: number) {
  host.fakeFolders.route = WORK_SCHEDULE;
  try {
    return await localScanWanted(host, now);
  } finally {
    delete host.fakeFolders.route;
  }
}

/** Where Play opens each Local Scene: its file's full path. */
async function playPaths(host: MemoryHost): Promise<string[]> {
  const out: string[] = [];
  for (const item of host.storedItems("scene") as KindItemInput[]) {
    const r = (await resolve(host, { item })) as { sources?: { path?: string }[] };
    out.push(...(r.sources ?? []).map((s) => s.path!));
  }
  return out.sort();
}

describe("the folders picked in Ether", () => {
  it("are all scanned with no setting entered, and each file plays from its own folder", async () => {
    const { host, db } = setup({ [DISK]: { "a.mp4": video(1) }, [SHARE]: { "sub/b.mp4": video(2) } });
    await scan(host, db);
    assert.deepEqual(await playPaths(host), [`${DISK}/a.mp4`, `${SHARE}/sub/b.mp4`].sort());
    assert.equal(await scanRow(host, "folders"), `${DISK}, ${SHARE}`);
  });

  it("are each judged on their own share of losses", async () => {
    const { host, db } = setup({ [DISK]: clips(20), [SHARE]: clips(2, 100) });
    await scan(host, db);
    delete host.fakeFolders.tree[DISK]!["clip 0.mp4"];
    await scan(host, db, T0 + HOUR);
    assert.deepEqual((await page(host)).data.held, [], "1 of the disk's 20 is under 10%");
    delete host.fakeFolders.tree[SHARE]!["clip 100.mp4"];
    await scan(host, db, T0 + 2 * HOUR);
    assert.match((await heldRow(host)).value, new RegExp(`1 of 2 files in ${SHARE}`));
  });

  it("one picked later makes a scan due at once, and the page shows it", async () => {
    const { host, db } = setup({ [DISK]: { "a.mp4": video(1) }, [SHARE]: { "b.mp4": video(2) } });
    host.fakeFolders.picked = [DISK];
    await scan(host, db);
    assert.equal(await schedule(host, T0 + 20 * 60_000), false, "the next scan is an hour away");
    host.fakeFolders.picked = [DISK, SHARE];
    assert.deepEqual(await deliver(host, "e7"), { ack: ["e7"] });
    assert.equal(await scanRow(host, "folders"), `${DISK}, ${SHARE}`);
    assert.equal(await scanRow(host, "next"), "Within 15 minutes");
    assert.equal(await schedule(host, T0 + 20 * 60_000), true);
    await scan(host, db, T0 + 20 * 60_000);
    assert.deepEqual(await playPaths(host), [`${DISK}/a.mp4`, `${SHARE}/b.mp4`]);
    assert.equal(await schedule(host, T0 + 40 * 60_000), false, "scanned: not due again");
  });

  it("picked with no event Ether delivers still makes a scan due at the next schedule", async () => {
    const { host, db } = setup({ [DISK]: { "a.mp4": video(1) }, [SHARE]: { "b.mp4": video(2) } });
    host.fakeFolders.picked = [DISK];
    await scan(host, db);
    host.fakeFolders.picked = [DISK, SHARE];
    assert.equal(await schedule(host, T0 + 20 * 60_000), true);
  });

  it("one un-picked is a loss of its files, held back until the owner confirms", async () => {
    const { host, db } = setup({ [DISK]: clips(5), [SHARE]: clips(3, 100) });
    await scan(host, db);
    host.fakeFolders.picked = [DISK];
    await deliver(host);
    assert.equal(await scanRow(host, "folders"), DISK);
    assert.equal(await schedule(host, T0 + 20 * 60_000), true);
    await scan(host, db, T0 + 20 * 60_000);
    assert.equal(localScenes(host), 8, "nothing hidden yet");
    assert.match((await heldRow(host)).value, new RegExp(`${SHARE} is no longer picked in Ether: its 3 files would go`));
    await handle({ method: "POST", path: `/ether/action/${LOCAL_CONFIRM_LOSS_ACTION}`, body: {} }, host);
    await scan(host, db, T0 + 2 * HOUR);
    assert.equal(localScenes(host), 5, "the share's files are Missing");
  });

  it("the last one un-picked, or access revoked, is a loss held back until the owner confirms", async () => {
    const { host, db } = setup({ [DISK]: clips(5) });
    await scan(host, db);
    host.fakeFolders.picked = [];
    assert.deepEqual(await deliver(host), { ack: ["e1"] });
    assert.deepEqual(await panelKeys(host), ["localAboutPanel"], "the page says where to pick folders");
    assert.equal(await schedule(host, T0 + 20 * 60_000), true);
    await scan(host, db, T0 + 20 * 60_000);
    assert.equal(localScenes(host), 5, "nothing hidden yet");
    assert.match((await heldRow(host)).value, new RegExp(`${DISK} is no longer picked in Ether: its 5 files would go`));
    await handle({ method: "POST", path: `/ether/action/${LOCAL_CONFIRM_LOSS_ACTION}`, body: {} }, host);
    await scan(host, db, T0 + 2 * HOUR);
    assert.equal(localScenes(host), 0, "the files are Missing");
  });

  it("none picked with only Missing files stored: a scan is not healthy, so their wait does not run", async () => {
    const { host, db } = setup({ [DISK]: clips(5) });
    (host as unknown as Record<string, unknown>).settings = { get: () => ({ [LOCAL_SCAN_MINUTES_SETTING]: 1440 }) };
    await scan(host, db);
    host.fakeFolders.picked = [];
    await scan(host, db, T0 + DAY);
    await handle({ method: "POST", path: `/ether/action/${LOCAL_CONFIRM_LOSS_ACTION}`, body: {} }, host);
    await scan(host, db, T0 + 2 * DAY);
    assert.equal(localScenes(host), 0, "the files are Missing");
    for (let d = 3; d <= 12; d++) await scan(host, db, T0 + d * DAY);
    assert.equal(host.storedItems("scene").length, 5, "kept, hidden: the 7 days never ran");
    assert.deepEqual(await panelKeys(host), ["localMissingPanel", "localAboutPanel"]);
    assert.ok(JSON.stringify((await page(host)).spec).includes("$t:localAboutMissing"), "the page says the Missing files wait for a folder");
  });

  it("none picked and nothing stored: the page says to pick folders in Ether, and Scan now says so", async () => {
    const fresh = setup({}).host;
    assert.deepEqual(await panelKeys(fresh), ["localAboutPanel"]);
    assert.equal(await schedule(fresh, T0), false);
    const toast = ((await handle({ method: "POST", path: `/ether/action/local-scan`, body: {} }, fresh)).body as unknown as { toast?: { text: string } }).toast;
    assert.equal(toast?.text, "No folder picked. Pick folders for this add-on in Ether.");
  });

  it("a folder Ether refuses mid-scan changes nothing, and the page says so", async () => {
    const { host, db } = setup({ [DISK]: { "a.mp4": video(1) }, [SHARE]: { "b.mp4": video(2) } });
    await scan(host, db);
    host.fakeFolders.tree[DISK]!["new.mp4"] = video(3);
    // Ether lists SHARE, then refuses it: the grant was revoked between the two calls.
    host.fakeFolders.listFault = (call) => (call.root === SHARE ? Object.assign(new Error('__ETHER_FAULT__{"code":"forbidden","message":"folder was not picked for this plugin"}'), { code: "forbidden" }) : undefined);
    await scan(host, db, T0 + HOUR);
    assert.equal(host.storedItems("scene").length, 2, "the new file waits too");
    assert.match(await scanRow(host, "last"), new RegExp(`${SHARE} could not be read: Ether says it is not a folder picked`));
  });
});

describe("the manifest and settings", () => {
  it("subscribe to Ether's picked-folders event and ask for no folder setting", async () => {
    const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
    assert.ok(manifest.ether.capabilities.includes("events"));
    assert.ok(manifest.ether.contributes.events.subscribe.includes("plugin.folders.changed"));
    const schema = JSON.parse(await readFile(new URL("../settings.schema.json", import.meta.url), "utf8"));
    const fields = schema.groups.flatMap((g: { fields: { key: string; kind: string }[] }) => g.fields);
    assert.deepEqual(fields.filter((f: { key: string; kind: string }) => f.kind === "folder" || /^localFolders?$/.test(f.key)), []);
  });
});
