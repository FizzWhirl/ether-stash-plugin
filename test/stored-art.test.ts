// What the add-on uses of Ether v0.4.2 where Ether has it, and v0.4.1 beside it, which `minEther`
// still allows: a Local Scene's frame as its item's artwork (ether#1802), links Kodi can load for
// the adapter's own pictures, and hidden items left out of Ether's own library (ether#1801).
// Driven through the plugin as Ether, StashFlow and Kodi see it.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { hiddenFromLists, withLocalFile } from "../src/local/file-marks.ts";
import { localScanStep } from "../src/local/scan.ts";
import { answer } from "../src/stash/graphql.ts";
import type { StashDB } from "../src/stashdb/client.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const ROOT = "/Volumes/media/own";
const CLIP = "holidays/Holiday at the Lake.mp4";
const LOCAL = "local-9e107d9d372bb6826bd81d3542a419d6";
const ORIGIN = "http://ether.local:32720";

const kodiFixture = JSON.parse(await readFile(new URL("./fixtures/kodi-stash-addon-f2cfe6b.json", import.meta.url), "utf8")) as { operations: { name: string; query: string }[] };
const kodiQuery = (name: string) => kodiFixture.operations.find((o) => o.name === name)!.query;

const video = (): FakeFile => ({ size: 700_000_000, mtime: 1_732_000_000, md5: LOCAL.slice("local-".length), video: { durationSec: 1260, width: 1280, height: 720 } });
const jpeg = (): FakeFile => ({ size: 80_000, mtime: 1_732_000_000 });

function setup(files: Record<string, FakeFile>, storedArt: boolean) {
  const host = new MemoryHost({ folders: { [ROOT]: files }, storedArt });
  host.origin = ORIGIN;
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => ({}) };
  (host.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(host.storedItems("scene")).browse(kind, q);
  return { host, files, db: new FakeStashDB() };
}
type Ctx = ReturnType<typeof setup>;

async function scan(ctx: Ctx) {
  for (let i = 0; i < 50; i++) if ((await localScanStep(ctx.host, { stashdb: ctx.db })).done) return;
  throw new Error("the scan did not finish");
}
const item = (ctx: Ctx) => ctx.host.storedItems("scene").find((i) => i.id === LOCAL)!;

/** The Local Scene's thumbnail in Kodi's list. */
async function kodiThumb(ctx: Ctx, answerBy?: number): Promise<string> {
  const r = (await answer(ctx.host, { query: kodiQuery("findScenes"), variables: { filter: { per_page: -1 }, scene_filter: {} } }, { stashdb: ctx.db, viewer: "7", ...(answerBy === undefined ? {} : { answerBy }) })) as {
    data: { findScenes: { scenes: { id: string; paths: { screenshot: string } }[] } };
  };
  return r.data.findScenes.scenes.find((s) => s.id === LOCAL)!.paths.screenshot;
}

/** The stored image a link Kodi was given opens, as text. */
function opened(ctx: Ctx, link: string): string {
  const prefix = `${ORIGIN}/stash/.ether-art/`;
  assert.ok(link.startsWith(prefix), link);
  assert.equal(new URL(link).search, "", "Ether answers a link with a query 404");
  return new TextDecoder().decode(ctx.host.blob(decodeURIComponent(link.slice(prefix.length)))!);
}

describe("a Local Scene's frame as its item's artwork", () => {
  it("is on its item, for Ether's own library", async () => {
    const ctx = setup({ [CLIP]: video() }, true);
    await scan(ctx);
    const art = item(ctx).art!;
    assert.deepEqual(art.map((a) => a.role), ["thumb"]);
    assert.match(new TextDecoder().decode(ctx.host.blob(art[0]!.blobRef!)!), /Holiday at the Lake\.mp4@420w640$/);
  });

  it("is left out on Ether v0.4.1, which refuses it, and written by the next scan once Ether takes it", async () => {
    const ctx = setup({ [CLIP]: video() }, false);
    await scan(ctx);
    assert.equal(item(ctx).art, undefined);
    (ctx.host.frontend as { artURL?: unknown }).artURL = () => ({ url: "" });
    await scan(ctx);
    assert.equal(item(ctx).art?.[0]?.role, "thumb");
    assert.equal(ctx.host.fakeFolders.frames.length, 1, "the frame it had");
  });

  it("is written by the next scan when Ether is updated while a scan waits for its frames", async () => {
    const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`holidays/Clip ${i}.mp4`, { ...video(), size: 700_000_000 + i, md5: i.toString(16).padStart(32, "0") }]));
    const ctx = setup(files, false);
    // Ether refuses the 21st frame in a minute: the scan waits, its Local Scenes already written.
    while (ctx.host.fakeFolders.frames.length <= 20) assert.equal((await localScanStep(ctx.host, { stashdb: ctx.db })).done, false);
    (ctx.host.frontend as { artURL?: unknown }).artURL = () => ({ url: "" });
    await scan(ctx);
    await scan(ctx);
    assert.ok(ctx.host.storedItems("scene").filter((i) => i.art).length >= 20, "every one with a frame");
  });
});

describe("the adapter's pictures in Kodi", () => {
  it("open a Local Scene's frame with no sign-in", async () => {
    const ctx = setup({ [CLIP]: video() }, true);
    await scan(ctx);
    assert.match(opened(ctx, await kodiThumb(ctx)), /Holiday at the Lake\.mp4@420w640$/);
  });

  it("open its card when its picture is an image beside the video, which is a file", async () => {
    const ctx = setup({ [CLIP]: video(), "holidays/poster.jpg": jpeg() }, true);
    await scan(ctx);
    opened(ctx, await kodiThumb(ctx));
    assert.ok(ctx.host.rasterized.some((r) => r.name.startsWith("card-")));
  });

  it("are blank on Ether v0.4.1, and once the answer is due", async () => {
    const old = setup({ [CLIP]: video() }, false);
    await scan(old);
    assert.equal(await kodiThumb(old), "");
    const late = setup({ [CLIP]: video() }, true);
    await scan(late);
    assert.equal(await kodiThumb(late, Date.now() - 1), "");
  });

  it("open a Studio logo StashDB has only as SVG, converted", async () => {
    const svg = "00005001-0000-4000-8000-000000005001";
    const host = new MemoryHost({ storedArt: true, network: { [`https://stashdb.org/images/${svg}`]: { bytes: new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 1"><rect width="4" height="1"/></svg>`) } } });
    host.origin = ORIGIN;
    (host.kinds as { browse?: unknown }).browse = etherBrowse([]).browse;
    const studio = { id: "00000001-0000-4000-8000-000000000001", name: "Studio 1", urls: [], images: [{ url: `https://stashdb.org/images/${svg}`, width: -1 }], parent: null, performers: { count: 0 } };
    const db = { studios: async () => ({ count: 1, studios: [studio] }), studio: async () => studio } as unknown as StashDB;
    const list = async () => {
      const r = (await answer(host, { query: kodiQuery("findStudios"), variables: { filter: { per_page: -1 }, studio_filter: {} } }, { stashdb: db, viewer: "7" })) as { data: { findStudios: { studios: { image_path: string }[] } } };
      return r.data.findStudios.studios[0]!.image_path;
    };
    assert.ok((await list()).startsWith(`${ORIGIN}/stash/.ether-art/`));
    await list();
    assert.equal(host.rasterized.length, 1, "converted once");
  });
});

describe("an item kept but hidden", () => {
  it("is hidden from Ether's own library too, until its file is back", async () => {
    const others = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`clips/Clip ${i}.mp4`, { ...video(), md5: `${i}`.padStart(32, "a") }]));
    const ctx = setup({ [CLIP]: video(), ...others }, true);
    await scan(ctx);
    assert.equal(item(ctx).hidden, undefined);
    const file = ctx.files[CLIP]!;
    delete ctx.files[CLIP];
    await scan(ctx);
    assert.equal(item(ctx).hidden, true);
    ctx.files[CLIP] = file;
    await scan(ctx);
    assert.equal(item(ctx).hidden, undefined);
  });

  it("is listed again when written with a Local file, from the item Ether holds", () => {
    const held = hiddenFromLists({ id: LOCAL, level: "scene", title: "A Scene" });
    assert.equal(held.hidden, true);
    assert.equal("hidden" in withLocalFile(held), false);
  });
});
