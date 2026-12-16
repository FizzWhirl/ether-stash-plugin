// Pictures for Local Scenes (local library ticket 14): a Local Scene's picture is an image beside
// its video (`movie.jpg`, `poster.jpg`, or the video's own name), served by Ether from the picked
// folder through the resolver, else a placeholder card with its title and resolution. A Scene
// StashDB knows keeps StashDB's picture. Driven through the plugin as Ether and StashFlow see it.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { localScanStep } from "../src/local/scan.ts";
import { resolve } from "../src/playback/resolve.ts";
import { answer } from "../src/stash/graphql.ts";
import { stashRoute } from "../src/stash/routes.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { fault, type FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB, T0 } from "../src/testing/fake-stashdb.ts";
import { facetFilter, MemoryHost } from "../src/testing/memory-host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const ROOT = "/Volumes/media/own";
const MD5 = "9e107d9d372bb6826bd81d3542a419d6";
const LOCAL = `local-${MD5}`;

const video = (height = 720, md5 = MD5): FakeFile => ({ size: 700_000_000, mtime: 1_732_000_000, md5, video: { durationSec: 1260, width: (height * 16) / 9, height } });
const jpeg = (): FakeFile => ({ size: 80_000, mtime: 1_732_000_000 });

const values = (item: KindItemInput, field: string): string[] => {
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map(String);
};

function setup(files: Record<string, FakeFile>) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => ({}) };
  h.kinds = {
    ...host.kinds,
    browse: (_kind: string, q: KindBrowseQuery) => {
      const list = host.storedItems("scene").filter(facetFilter(q, values));
      return { items: list.slice(0, q.limit ?? 200), total: list.length };
    },
  };
  h.frontend = { streamURL: (ref: string) => ({ url: `/stash/.ether-media/ticket-for-${ref.split(":").at(-1)}` }) };
  return { host, db: new FakeStashDB() };
}

async function scan(ctx: ReturnType<typeof setup>) {
  for (let i = 0; i < 50; i++) if ((await localScanStep(ctx.host, { stashdb: ctx.db })).done) return;
  throw new Error("the scan did not finish");
}

/** The Scene's picture link as StashFlow gets it from FindScene. */
async function screenshotLink(ctx: ReturnType<typeof setup>, id: string): Promise<string | null> {
  const query = `query FindScene($id: ID) { findScene(id: $id) { id paths { screenshot } } }`;
  const r = (await answer(ctx.host, { operationName: "FindScene", query, variables: { id } }, { stashdb: ctx.db, viewer: "7", names: async () => [] })) as {
    data?: { findScene: { paths: { screenshot: string | null } } };
  };
  return r.data!.findScene.paths.screenshot;
}

/** StashFlow loading a relative picture link through the adapter (mounted at `/stash`). */
async function load(ctx: ReturnType<typeof setup>, link: string) {
  const url = new URL(link, "http://ether.local");
  assert.ok(url.pathname.startsWith("/stash/"), `${link} is the adapter's`);
  return stashRoute(ctx.host, { method: "GET", path: url.pathname.slice("/stash".length), query: Object.fromEntries(url.searchParams) });
}

/** What Ether serves for a `media` reply: the resolver's source of that id. */
async function served(ctx: ReturnType<typeof setup>, media: { itemRef: string; source?: string }) {
  const id = media.itemRef.split(":").at(-1)!;
  const item = ctx.host.storedItems("scene").find((i) => i.id === id);
  const answer = (await resolve(ctx.host, { item, source: media.source } as never)) as { sources: { id: string; pattern: string; path: string; mime: string }[] };
  return answer.sources;
}

describe("a Local Scene with an image beside its video", () => {
  for (const name of ["poster.jpg", "movie.jpg", "Holiday at the Lake.jpg"]) {
    it(`shows ${name} as its picture`, async () => {
      const ctx = setup({ "holidays/Holiday at the Lake.mp4": video(), [`holidays/${name}`]: jpeg() });
      await scan(ctx);
      const link = await screenshotLink(ctx, LOCAL);
      assert.ok(link, "it has a picture");
      const reply = await load(ctx, link);
      assert.equal(reply.status, 200);
      assert.ok(reply.media, "Ether serves it from the folder");
      const sources = await served(ctx, reply.media);
      assert.deepEqual(
        sources.map((s) => [s.pattern, s.path, s.mime]),
        [["file", `${ROOT}/holidays/${name}`, "image/jpeg"]],
      );
    });
  }

  it("takes the video's own image over a folder's poster.jpg", async () => {
    const ctx = setup({ "a/Lake.mp4": video(), "a/Lake.png": jpeg(), "a/poster.jpg": jpeg() });
    await scan(ctx);
    const reply = await load(ctx, (await screenshotLink(ctx, LOCAL))!);
    const sources = await served(ctx, reply.media!);
    assert.deepEqual(sources.map((s) => [s.path, s.mime]), [[`${ROOT}/a/Lake.png`, "image/png"]]);
  });

  it("never plays the image: Play opens the video", async () => {
    const ctx = setup({ "holidays/Holiday at the Lake.mp4": video(), "holidays/poster.jpg": jpeg() });
    await scan(ctx);
    const play = await stashRoute(ctx.host, { method: "GET", path: `/scene/${LOCAL}/stream` });
    const sources = await served(ctx, play.media!);
    assert.deepEqual(sources.map((s) => s.mime), ["video/mp4"]);
  });

  it("does not take an image from another folder", async () => {
    const ctx = setup({ "holidays/Holiday at the Lake.mp4": video(), "other/poster.jpg": jpeg() });
    await scan(ctx);
    const reply = await load(ctx, (await screenshotLink(ctx, LOCAL))!);
    assert.equal(reply.media, undefined);
  });
});

/** A Local Scene whose video Ether cannot take a frame from (ticket 20): it shows its card. */
function cardSetup(files: Record<string, FakeFile>) {
  const ctx = setup(files);
  (ctx.host.folders as { frame: unknown }).frame = () => {
    throw fault("host_error", "folders: media tool could not read the video");
  };
  return ctx;
}

describe("a Local Scene with no image beside it and no frame from its video", () => {
  it("shows a placeholder card, drawn once", async () => {
    const ctx = cardSetup({ "holidays/Holiday at the Lake.mp4": video() });
    await scan(ctx);
    const link = (await screenshotLink(ctx, LOCAL))!;
    const reply = await load(ctx, link);
    assert.equal(reply.status, 200);
    assert.equal(reply.media, undefined);
    assert.equal(reply.headers?.["Content-Type"], "image/png");
    assert.ok(reply.blob, "a PNG from Ether's cache");
    const again = await load(ctx, link);
    assert.deepEqual(again.blob, reply.blob);
    assert.equal(ctx.host.rasterized.length, 1, "drawn once, then served from the cache");
  });

  it("shows its title and resolution: a different title or resolution is a different card", async () => {
    const card = async (file: string, height: number) => {
      const ctx = cardSetup({ [file]: video(height) });
      await scan(ctx);
      const reply = await load(ctx, (await screenshotLink(ctx, LOCAL))!);
      assert.ok(reply.blob);
      return ctx.host.blob(reply.blob.ref)!.join();
    };
    const lake = await card("Holiday at the Lake.mp4", 720);
    assert.notEqual(await card("Garden Party.mp4", 720), lake);
    assert.notEqual(await card("Holiday at the Lake.mp4", 2160), lake);
    assert.equal(await card("Holiday at the Lake.mp4", 720), lake);
  });

  it("draws a long or unusual title within Ether's limits", async () => {
    const ctx = cardSetup({ ["Ünïcode ☃ & <odd> \"quotes\" — 8888888888888888888888888888888888888888888888888888888888888888.mp4"]: video(1080) });
    await scan(ctx);
    const reply = await load(ctx, (await screenshotLink(ctx, LOCAL))!);
    assert.ok(reply.blob, "Ether's SVG check accepts the card");
  });
});

describe("a Scene StashDB knows", () => {
  it("keeps StashDB's picture, even with an image beside its Local file", async () => {
    const MATCHED = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
    const IMAGE = "5b3a1c2d-0e9f-4a8b-9c7d-6e5f4a3b2c1d";
    const ctx = setup({ "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4": video(1080), "poster.jpg": jpeg() });
    ctx.db.scenes.push({
      ...FakeStashDB.scene(2, T0),
      id: MATCHED,
      title: "Corrupting Abstinence",
      release_date: "2024-03-15",
      duration: 1260,
      images: [{ id: IMAGE, url: `https://stashdb.org/images/${IMAGE}`, width: 1280, height: 720 }],
      studio: { id: "st1", name: "Brazzers Exxtra", parent: null },
      performers: [{ as: null, performer: { id: "p-nomi", name: "Nomi Carter", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
      tags: [],
    } as unknown as StashScene);
    await scan(ctx);
    assert.ok(ctx.host.storedItems("scene").some((i) => i.id === MATCHED), "identified");
    assert.equal(await screenshotLink(ctx, MATCHED), `https://stashdb.org/images/${IMAGE}?size=600`);
  });
});
