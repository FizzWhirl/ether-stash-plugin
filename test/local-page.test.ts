// The Local library page shows a panel only when it has something to say (console ticket 05; spec
// "Pages", stories 41-46; grilling note 9). Driven through the plugin as Ether sees it (MemoryHost,
// FakeStashDB, the folders fake), asserting the panels and rows the Owner is shown.

import { PAGES_PANEL } from "../src/status/view.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { LOCAL_CONFIRM_LOSS_ACTION, LOCAL_REMOVE_MISSING_ACTION } from "../src/local/missing.ts";
import { LOCAL_LIBRARY_PAGE, LOCAL_LIBRARY_SPEC, localScanCountRows, type LocalLibraryPage } from "../src/local/page.ts";
import { LOCAL_SCAN_ACTION, localScanStep } from "../src/local/scan.ts";
import { handle } from "../src/plugin.ts";
import { DIAGNOSTICS_PAGE, type DiagnosticsPage } from "../src/status/diagnostics.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { LocalFileStore } from "../src/local/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { checkSpecStrings, validatePluginSpec } from "./viewspec.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
const en: Record<string, string> = manifest.ether.strings.en;

const ROOT = "/Volumes/media/scenes";
const HOUR = 3_600_000;
const T0 = Date.parse("2026-11-27T12:00:00Z");

const video = (durationSec = 1800, more: Partial<FakeFile> = {}): FakeFile => ({ size: 1_000_000_000, mtime: 1_732_000_000, video: { durationSec }, ...more });
/** `n` videos StashDB does not know, each its own Local Scene. */
const videos = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`clip ${String(i).padStart(3, "0")}.mp4`, video(600 + i, { size: 500_000 + i })]));

function setup(files?: Record<string, FakeFile>) {
  const host = new MemoryHost(files ? { folders: { [ROOT]: files } } : {});
  (host as unknown as Record<string, unknown>).settings = { get: () => ({}) };
  return { host, db: new FakeStashDB(), tree: files ? host.fakeFolders.tree[ROOT]! : {} };
}
type Ctx = ReturnType<typeof setup>;

/** A whole scan at `now`, call after call, as Ether runs the job. */
async function scan({ host, db }: Ctx, now = T0) {
  for (let i = 0; i < 2000; i++) if ((await localScanStep(host, { stashdb: db, now: () => now })).done) return;
  throw new Error("the scan did not finish");
}

type Block = { kind: string; title?: string; content?: string; widget?: string; props?: Record<string, any>; blocks?: Block[] };

async function page({ host }: Ctx, query: Record<string, string> = {}): Promise<LocalLibraryPage> {
  const res = await handle({ method: "GET", path: LOCAL_LIBRARY_PAGE, query }, host);
  assert.equal(res.status, 200);
  const p = res.body as unknown as LocalLibraryPage;
  // What Ether checks of any page it draws, and what install checks of its text.
  assert.deepEqual(validatePluginSpec(JSON.parse(JSON.stringify(p.spec))), []);
  assert.deepEqual(checkSpecStrings(p.spec, en), []);
  return p;
}

/** The page's blocks, but the panel at the foot of every page (`PAGES_PANEL`). */
const body = (p: LocalLibraryPage) => (p.spec.body as unknown as readonly Block[]).filter((b) => b.title !== PAGES_PANEL.title);
/** The page's panels in order, each by its title as the Owner reads it. */
const panels = (p: LocalLibraryPage) => body(p).map((b) => en[b.title!.slice(3)]);
const panel = (p: LocalLibraryPage, title: string) => body(p).find((b) => en[b.title!.slice(3)] === title)!;
/** The words of a panel's fixed text blocks. */
const words = (b: Block) => (b.blocks ?? []).filter((x) => x.kind === "text" && typeof x.content === "string").map((x) => en[x.content!.slice(3)]).join(" ");

describe("with no folder picked", () => {
  it("shows one panel: what the feature does and where in Ether to pick folders", async () => {
    const p = await page(setup());
    assert.deepEqual(panels(p), ["Your own files"]);
    const text = words(panel(p, "Your own files"));
    assert.match(text, /Videos from the folders you pick for this add-on in Ether\. They are only ever read, never changed\. A video that matches a Catalogue Scene plays from disk first\./);
    assert.match(text, /Folders this plugin can read/);
  });
});

/** The actions of a panel's buttons and forms. */
const actions = (b: Block): string[] => (b.blocks ?? []).flatMap((x) => (x.kind === "widget" ? [x.props!.action as string] : []));
const scanRow = (p: LocalLibraryPage, label: string) => p.data.scan.find((r) => r.label === label)?.value ?? "";
/** A page form's post, as Ether sends it. */
const post = async (ctx: Ctx, action: string, values: Record<string, unknown> = {}) =>
  (await handle({ method: "POST", path: `/ether/action/${action}`, body: JSON.stringify({ params: { values } }) }, ctx.host)).body as unknown as { toast?: { text: string; kind: string }; job?: string };

const HEALTHY = ["Scans", "Local Scenes", "Remove or restore a file"];

describe("with no folder picked (and files left from before)", () => {
  it("still shows a held-back scan, with its button, above the explanation", async () => {
    const ctx = setup(videos(5));
    await scan(ctx);
    ctx.host.fakeFolders.picked = [];
    await scan(ctx, T0 + HOUR);
    const p = await page(ctx);
    assert.deepEqual(panels(p), ["Held-back scans", "Your own files"]);
    assert.deepEqual(actions(panel(p, "Held-back scans")), [LOCAL_CONFIRM_LOSS_ACTION]);
  });

  it("still shows the Missing files, and says they wait for a folder", async () => {
    const ctx = setup(videos(5));
    await scan(ctx);
    ctx.host.fakeFolders.picked = [];
    await scan(ctx, T0 + HOUR);
    await post(ctx, LOCAL_CONFIRM_LOSS_ACTION);
    await scan(ctx, T0 + 2 * HOUR);
    const p = await page(ctx);
    assert.deepEqual(panels(p), ["Missing files", "Your own files"]);
    assert.match(words(panel(p, "Your own files")), /Missing files wait until you pick a folder again, or until you remove them\./);
  });
});

describe("a healthy library", () => {
  it("is three panels: Scans, Local Scenes, Remove or restore a file (the editor opens from a Scene's Edit button)", async () => {
    const ctx = setup(videos(3));
    await scan(ctx);
    assert.deepEqual(panels(await page(ctx)), HEALTHY);
  });

  it("has the same three panels before its first scan", async () => {
    const ctx = setup(videos(3));
    await localScanStep(ctx.host, { stashdb: ctx.db, now: () => Date.now() }); // the listing: the picks are known
    const p = await page(ctx);
    assert.deepEqual(panels(p), HEALTHY);
    assert.equal(scanRow(p, "Last scan"), "Not scanned yet");
    assert.match(scanRow(p, "Next scan"), /^Scanning now.*: started /);
  });

  it("Scans has four rows and Scan now; Files gives listed, Local Scenes and unreadable videos in one value", async () => {
    const ctx = setup({ ...videos(3), "cover.jpg": { size: 5, mtime: 1 }, "notes.txt": { size: 9, mtime: 1 }, "damaged.mkv": { size: 9_000, mtime: 1 } });
    await scan(ctx);
    const p = await page(ctx);
    assert.deepEqual(p.data.scan.map((r) => r.label), ["Folders", "Last scan", "Files", "Next scan"]);
    assert.equal(scanRow(p, "Folders"), ROOT);
    assert.match(scanRow(p, "Last scan"), /^Finished .+ ago \(/);
    assert.equal(scanRow(p, "Files"), "6 listed, 3 Local Scenes, 1 unreadable video");
    assert.equal(scanRow(p, "Next scan"), "Within 15 minutes");
    assert.deepEqual(actions(panel(p, "Scans")), [LOCAL_SCAN_ACTION]);
  });

  it("says in Last scan why a scan changed nothing", async () => {
    const ctx = setup(videos(3));
    await scan(ctx);
    ctx.host.fakeFolders.listFault = () => new Error("the share went away");
    await scan(ctx, T0 + HOUR);
    const p = await page(ctx);
    assert.deepEqual(panels(p), HEALTHY);
    assert.match(scanRow(p, "Last scan"), /changed nothing: .*could not be read.*The next scan tries again\./);
    assert.equal(p.data.scan.length, 4);
  });
});

describe("what needs the Owner comes first, only when there is something", () => {
  it("Held-back scans, with Confirm the loss, above Scans", async () => {
    const ctx = setup(videos(9));
    await scan(ctx);
    delete ctx.tree["clip 000.mp4"];
    delete ctx.tree["clip 001.mp4"];
    await scan(ctx, T0 + HOUR);
    const p = await page(ctx);
    assert.deepEqual(panels(p), ["Held-back scans", ...HEALTHY]);
    assert.deepEqual(actions(panel(p, "Held-back scans")), [LOCAL_CONFIRM_LOSS_ACTION]);
    assert.match(p.data.held[0]!.value, /2 of 9 files/);
  });

  it("Missing files, with Remove Missing files now, above Scans", async () => {
    const ctx = setup(videos(20));
    await scan(ctx);
    delete ctx.tree["clip 000.mp4"];
    await scan(ctx, T0 + HOUR);
    const p = await page(ctx);
    assert.deepEqual(panels(p), ["Missing files", ...HEALTHY]);
    assert.deepEqual(actions(panel(p, "Missing files")), [LOCAL_REMOVE_MISSING_ACTION]);
    assert.deepEqual(p.data.missing.map((r) => r.label), ["clip 000.mp4"]);
    // Removed now, the panel goes.
    await post(ctx, LOCAL_REMOVE_MISSING_ACTION);
    assert.deepEqual(panels(await page(ctx)), HEALTHY);
  });
});

describe("the lists that are only a record come last, only when they hold something", () => {
  // #211: on live the panel listed a `.jpg` and a `.txt` under "a video here may be damaged".
  it("Unreadable videos, once Ether cannot read a file with a video's name, saying what to do", async () => {
    const ctx = setup({ ...videos(3), "cover.jpg": { size: 5, mtime: 1 }, "notes.txt": { size: 9, mtime: 1 }, "old/Damaged.MKV": { size: 9_000, mtime: 1 } });
    await scan(ctx);
    const p = await page(ctx);
    assert.deepEqual(panels(p), [...HEALTHY, "Unreadable videos"]);
    assert.deepEqual(p.data.unreadable.map((r) => r.path), ["old/Damaged.MKV"]);
    assert.equal(
      p.data.unreadableNote,
      "1 video Ether could not read. A video here is damaged, or in a format Ether cannot read: check it in another player, then replace it or convert it to MP4 or MKV. Each is read again when its file changes.",
    );
  });

  it("Unreadable videos of types that do not play here too: a damaged .vob, .rmvb or .mts is listed", async () => {
    const odd = ["a.asf", "b.rmvb", "c.vob", "d.divx", "e.3gp", "f.mts", "g.ogv", "h.mxf", "i.m2v"];
    const ctx = setup({ ...videos(3), ...Object.fromEntries(odd.map((name) => [name, { size: 9_000, mtime: 1 }])) });
    await scan(ctx);
    const p = await page(ctx);
    assert.deepEqual(p.data.unreadable.map((r) => r.path), odd);
    assert.equal(scanRow(p, "Files"), `${3 + odd.length} listed, 3 Local Scenes, ${odd.length} unreadable videos`);
  });

  it("no such panel for files that are not videos by their names: a picture, a text file, a subtitle", async () => {
    const ctx = setup({ ...videos(3), "cover.jpg": { size: 5, mtime: 1 }, "notes.txt": { size: 9, mtime: 1 }, "clip 000.srt": { size: 9, mtime: 1 }, "README": { size: 9, mtime: 1 } });
    await scan(ctx);
    const p = await page(ctx);
    assert.deepEqual(panels(p), HEALTHY);
    assert.deepEqual(p.data.unreadable, []);
    assert.equal(scanRow(p, "Files"), "7 listed, 3 Local Scenes, 0 unreadable videos");
  });

  it("Ignored files, once a file is removed from the library", async () => {
    const ctx = setup(videos(3));
    await scan(ctx);
    await post(ctx, "local-file", { file: "clip 001.mp4", change: "remove" });
    const p = await page(ctx);
    assert.deepEqual(panels(p), [...HEALTHY, "Ignored files"]);
    assert.deepEqual(p.data.ignored.map((r) => r.path), ["clip 001.mp4"]);
    assert.match(p.data.ignoredNote, /^1 Ignored file\./);
  });
});

describe("the files Matched to Catalogue Scenes", () => {
  const MATCHED = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
  const FILE = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4";
  function matchedSetup() {
    const ctx = setup({ [FILE]: video(1260), "clip 000.mp4": video(600) });
    ctx.db.scenes.push({
      ...FakeStashDB.scene(2, T0),
      id: MATCHED,
      title: "Corrupting Abstinence",
      release_date: "2024-03-15",
      duration: 1260,
      studio: { id: "st1", name: "Brazzers Exxtra", parent: null },
      performers: [{ as: null, performer: { id: "p-nomi", name: "Nomi Carter", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
    } as unknown as StashScene);
    return ctx;
  }

  it("are listed after the Scans with their Scene's title, Studio and date, the file, and how it was matched", async () => {
    const ctx = matchedSetup();
    await scan(ctx);
    const p = await page(ctx);
    assert.deepEqual(panels(p), ["Scans", "Local Scenes", "Files matched to Catalogue Scenes", "Remove or restore a file"]);
    assert.deepEqual(
      p.data.matched.map(({ title, studio, date, path, by }) => ({ title, studio, date, path, by })),
      [{ title: "Corrupting Abstinence", studio: "Brazzers Exxtra", date: "2024-03-15", path: FILE, by: "Name" }],
    );
    assert.match(p.data.matchedNote, /^1 file Matched to Catalogue Scenes, newest first\./);
    assert.deepEqual(p.data.scenes.map((r) => r.title), ["clip 000"], "the other file is a Local Scene");
  });

  it("no panel when no file is a StashDB Scene's", async () => {
    const ctx = setup(videos(2));
    await scan(ctx);
    assert.equal(panels(await page(ctx)).includes("Files matched to Catalogue Scenes"), false);
  });
});

describe("a list longer than one page", () => {
  it("pages through every Local Scene, 100 a page, with Previous and Next only when there is more than one page", async () => {
    const ctx = setup(videos(105));
    await scan(ctx);
    const first = await page(ctx);
    assert.equal(first.data.scenes.length, 100);
    assert.deepEqual([first.data.scenesTotal, first.data.scenesPage, first.data.scenesPaged, first.data.perPage], [105, 1, true, 100]);
    const second = await page(ctx, { scenesPage: "2" });
    assert.deepEqual(second.data.scenes.map((r) => r.title), ["clip 100", "clip 101", "clip 102", "clip 103", "clip 104"]);
    assert.equal(second.data.scenesPage, 2);
    assert.equal((await page(ctx, { scenesPage: "9" })).data.scenesPage, 2, "past the end: the last page");
    assert.equal((await page(ctx, { scenesPage: "x" })).data.scenesPage, 1);
    const pager = JSON.stringify(panel(first, "Local Scenes"));
    assert.match(pager, /"kind":"pagination","when":\{"\$":"scenesPaged"\}/);
    assert.match(pager, /"pageParamKey":"scenesPage"/);
  });

  it("a short list has no Previous and Next", async () => {
    const ctx = setup(videos(3));
    await scan(ctx);
    assert.equal((await page(ctx)).data.scenesPaged, false);
  });
});

describe("the one form that removes or restores a file", () => {
  it("has the file field and a choice of Remove or Restore, starting at Remove", async () => {
    const ctx = setup(videos(3));
    await scan(ctx);
    const form = panel(await page(ctx), "Remove or restore a file").blocks!.filter((b) => b.kind === "widget");
    assert.equal(form.length, 1);
    const fields = form[0]!.props!.groups[0].fields as { key: string; kind: string; label: string; options?: { value: string; label: string }[] }[];
    assert.deepEqual(fields.map((f) => [f.key, f.kind, en[f.label.slice(3)]]), [["file", "text", "File path or Scene id"], ["change", "select", "What to do"]]);
    assert.deepEqual(fields[1]!.options!.map((o) => [o.value, en[o.label.slice(3)]]), [["remove", "Remove from the library"], ["restore", "Restore to the library"]]);
    assert.deepEqual(form[0]!.props!.values, { change: "remove" });
  });

  it("removes and restores a file by its path", async () => {
    const ctx = setup(videos(3));
    await scan(ctx);
    const action = panel(await page(ctx), "Remove or restore a file").blocks!.find((b) => b.kind === "widget")!.props!.action as string;
    assert.equal((await post(ctx, action, { file: "clip 001.mp4", change: "remove" })).toast?.kind, "success");
    let p = await page(ctx);
    assert.equal(p.data.scenes.length, 2);
    assert.equal(scanRow(p, "Files"), "3 listed, 2 Local Scenes, 0 unreadable videos");
    assert.equal((await post(ctx, action, { file: `${ROOT}/clip 001.mp4`, change: "restore" })).toast?.kind, "success");
    p = await page(ctx);
    assert.equal(p.data.scenes.length, 3);
    assert.deepEqual(panels(p), HEALTHY);
  });

  it("removes and restores all of a Scene's files by its id", async () => {
    const ctx = setup(videos(3));
    await scan(ctx);
    const id = (await page(ctx)).data.scenes[0]!.id;
    assert.match((await post(ctx, "local-file", { file: id, change: "remove" })).toast!.text, /^Ignored 1 file/);
    assert.equal((await page(ctx)).data.scenes.some((r) => r.id === id), false);
    assert.match((await post(ctx, "local-file", { file: id, change: "restore" })).toast!.text, /^Restored 1 file/);
    assert.equal((await page(ctx)).data.scenes.some((r) => r.id === id), true);
  });

  it("changes nothing without a choice", async () => {
    const ctx = setup(videos(3));
    await scan(ctx);
    assert.equal((await post(ctx, "local-file", { file: "clip 001.mp4" })).toast?.kind, "error");
    assert.equal((await page(ctx)).data.scenes.length, 3);
  });
});

describe("the scan's counting rows, kept for the Diagnostics page", () => {
  it("are the four that left the Scans panel", async () => {
    const ctx = setup({ ...videos(3), "cover.jpg": { size: 5, mtime: 1 } });
    assert.deepEqual(await localScanCountRows(ctx.host), [], "none before a scan");
    await scan(ctx);
    assert.deepEqual(
      (await localScanCountRows(ctx.host)).map((r) => [r.label, r.value]),
      [["New or changed", "4"], ["Waiting to be identified", "0"], ["Identified as Scenes", "0"], ["Not matched", "3"]],
    );
    const shown = (await page(ctx)).data.scan.map((r) => r.label);
    for (const label of ["New or changed", "Waiting to be identified", "Identified as Scenes", "Not matched"]) assert.equal(shown.includes(label), false, label);
  });

  it("are shown on the Diagnostics page, which says so when no scan has run", async () => {
    const ctx = setup({ ...videos(3), "cover.jpg": { size: 5, mtime: 1 } });
    const shown = async () => ((await handle({ method: "GET", path: DIAGNOSTICS_PAGE }, ctx.host)).body as unknown as DiagnosticsPage).data.scan.map((r) => [r.label, r.value]);
    assert.deepEqual(await shown(), [["Local scan", "No scan has run yet"]]);
    await scan(ctx);
    assert.deepEqual((await shown()).slice(0, 4), [["New or changed", "4"], ["Waiting to be identified", "0"], ["Identified as Scenes", "0"], ["Not matched", "3"]]);
  });

  it("count the scan that is running", async () => {
    const ctx = setup(videos(3));
    await localScanStep(ctx.host, { stashdb: ctx.db, now: () => T0 }); // the listing
    const rows = Object.fromEntries((await localScanCountRows(ctx.host)).map((r) => [r.label, r.value]));
    assert.equal(rows["Waiting to be identified"], "3");
  });
});

describe("the page's text", () => {
  it("is never a literal: every panel a library can show uses manifest strings that pass Ether's copy check", () => {
    assert.deepEqual(validatePluginSpec(JSON.parse(JSON.stringify(LOCAL_LIBRARY_SPEC))), []);
    assert.deepEqual(checkSpecStrings(LOCAL_LIBRARY_SPEC, en), []);
    assert.equal(LOCAL_LIBRARY_SPEC.body.length, 11);
  });

  it("is never a literal with no folder picked either", async () => {
    const p = await page(setup());
    assert.deepEqual(checkSpecStrings(p.spec, en), []);
    // The check sees a literal when there is one.
    assert.notDeepEqual(checkSpecStrings({ ...p.spec, body: [{ kind: "panel", title: "Your own files", blocks: [] }] }, en), []);
  });
});
