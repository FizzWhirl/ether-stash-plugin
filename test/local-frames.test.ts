// Frames as pictures for Local Scenes (local library ticket 20): a Local Scene with no image beside
// its video shows a frame from the video, taken by the scan with Ether's `folders.frame` (background
// routes only, 20 uncached frames a minute) and served from Ether's cache. An image beside the video
// still wins; a frame that fails leaves the placeholder card, not tried again until the file changes.
// Driven through the plugin as Ether and StashFlow see it.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { localScanStep } from "../src/local/scan.ts";
import { answer } from "../src/stash/graphql.ts";
import { stashRoute } from "../src/stash/routes.ts";
import { localPictureLink } from "../src/stash/stash-scene.ts";
import { fault, type FakeFile } from "../src/testing/fake-folders.ts";
import { md5 } from "../src/testing/digest.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { facetFilter, MemoryHost } from "../src/testing/memory-host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const ROOT = "/Volumes/media/own";
const MD5 = "9e107d9d372bb6826bd81d3542a419d6";
const LOCAL = `local-${MD5}`;

const video = (md5sum = MD5, mtime = 1_732_000_000): FakeFile => ({ size: 700_000_000, mtime, md5: md5sum, video: { durationSec: 1260, width: 1280, height: 720 } });
const jpeg = (): FakeFile => ({ size: 80_000, mtime: 1_732_000_000 });

const clipMd5 = (i: number) => md5(new TextEncoder().encode(`clip ${i}`));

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
  let now = 1_800_000_000_000;
  const clock = { now: () => now, advance: (ms: number) => (now += ms) };
  host.fakeFolders.clock = clock.now;
  return { host, db: new FakeStashDB(), clock };
}

type Ctx = ReturnType<typeof setup>;

/** A scan to its end, as Ether runs the job: each call after the wait the last one asked for. */
async function scan(ctx: Ctx): Promise<number> {
  for (let calls = 1; calls <= 200; calls++) {
    const step = await localScanStep(ctx.host, { stashdb: ctx.db, now: ctx.clock.now });
    if (step.done) return calls;
    ctx.clock.advance(Math.max(step.continueInMs ?? 0, 10));
  }
  throw new Error("the scan did not finish");
}

/** The Scene's picture as StashFlow loads it: FindScene's screenshot link, through the adapter. */
async function picture(ctx: Ctx, id: string) {
  const query = `query FindScene($id: ID) { findScene(id: $id) { id paths { screenshot } } }`;
  const r = (await answer(ctx.host, { operationName: "FindScene", query, variables: { id } }, { stashdb: ctx.db, viewer: "7", names: async () => [] })) as {
    data?: { findScene: { paths: { screenshot: string | null } } };
  };
  const url = new URL(r.data!.findScene.paths.screenshot!, "http://ether.local");
  return stashRoute(ctx.host, { method: "GET", path: url.pathname.slice("/stash".length), query: Object.fromEntries(url.searchParams) });
}

/** What a served blob shows: the fake frame's description (`<root>/<path>@<sec>w<width>`), or "card". */
function shown(ctx: Ctx, reply: Awaited<ReturnType<typeof picture>>): string {
  assert.equal(reply.status, 200);
  if (reply.media) return "image beside";
  assert.ok(reply.blob, "a blob from Ether's cache");
  const bytes = ctx.host.blob(reply.blob.ref)!;
  if (ctx.host.rasterized.some((r) => r.name.startsWith("card-"))) return "card";
  assert.deepEqual([...bytes.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "a PNG");
  return new TextDecoder().decode(bytes.slice(8));
}

describe("a Local Scene with no image beside its video", () => {
  it("shows a frame from a third of the way into its video", async () => {
    const ctx = setup({ "holidays/Holiday at the Lake.mp4": video() });
    await scan(ctx);
    const reply = await picture(ctx, LOCAL);
    assert.equal(reply.headers?.["Content-Type"], "image/png");
    assert.equal(shown(ctx, reply), `${ROOT}/holidays/Holiday at the Lake.mp4@420w640`);
  });

  it("takes the frame once: a later scan of the unchanged file takes none", async () => {
    const ctx = setup({ "holidays/Holiday at the Lake.mp4": video() });
    await scan(ctx);
    await scan(ctx);
    assert.equal(ctx.host.fakeFolders.frames.length, 1);
  });
});

describe("the picture link StashFlow keeps the picture by (#125)", () => {
  const link = (ctx: Ctx) => {
    const item = ctx.host.storedItems("scene").find((i) => i.id === LOCAL)!;
    return localPictureLink(LOCAL, item.title, (item.hints as { picture?: string } | undefined)?.picture);
  };

  it("changes once the frame is taken, so the app does not keep the card it loaded first", async () => {
    const ctx = setup({ "holidays/Holiday at the Lake.mp4": video() });
    const folders = ctx.host.folders!;
    const frame = folders.frame.bind(folders);
    let busy = true;
    (folders as { frame: typeof frame }).frame = (root, path, options) => {
      if (busy) throw fault("unavailable", "folders: media tool is not ready");
      return frame(root, path, options);
    };
    await scan(ctx);
    const card = link(ctx);
    assert.equal(card, localPictureLink(LOCAL, "Holiday at the Lake"), "the card's link: the title alone");
    busy = false;
    await scan(ctx);
    assert.notEqual(link(ctx), card, "a frame Ether could not take now is asked for again, and the link changes");
    assert.equal(ctx.host.fakeFolders.frames.length, 1);
  });
});

describe("an image beside the video", () => {
  it("still wins over a frame, and no frame is taken", async () => {
    const ctx = setup({ "holidays/Holiday at the Lake.mp4": video(), "holidays/poster.jpg": jpeg() });
    await scan(ctx);
    assert.equal(shown(ctx, await picture(ctx, LOCAL)), "image beside");
    assert.equal(ctx.host.fakeFolders.frames.length, 0);
  });
});

describe("a frame that fails", () => {
  function failing(ctx: Ctx) {
    const folders = ctx.host.folders!;
    const frame = folders.frame.bind(folders);
    let fail = true;
    let tries = 0;
    (folders as { frame: typeof frame }).frame = (root, path, options) => {
      tries++;
      if (fail) throw fault("host_error", "folders: media tool could not read the video");
      return frame(root, path, options);
    };
    return { tries: () => tries, heal: () => (fail = false) };
  }

  it("leaves the placeholder card, and is not tried again until the file changes", async () => {
    const ctx = setup({ "holidays/Holiday at the Lake.mp4": video() });
    const frames = failing(ctx);
    await scan(ctx);
    const card = await picture(ctx, LOCAL);
    assert.equal(shown(ctx, card), "card");
    assert.equal(card.headers?.["Cache-Control"], "private, max-age=600", "the app asks again soon: a frame may come later");
    frames.heal();
    await scan(ctx);
    assert.equal(frames.tries(), 1, "an unchanged file is not tried again");
    ctx.host.fakeFolders.tree[ROOT]!["holidays/Holiday at the Lake.mp4"] = video(MD5, 1_732_100_000);
    await scan(ctx);
    assert.equal(frames.tries(), 2);
    restartInstanceForTest(ctx.host);
    ctx.host.rasterized.length = 0;
    assert.equal(shown(ctx, await picture(ctx, LOCAL)), `${ROOT}/holidays/Holiday at the Lake.mp4@420w640`);
  });
});

describe("the frame limit", () => {
  it("is respected: a large first scan takes its frames over several job calls", async () => {
    const files: Record<string, FakeFile> = {};
    for (let i = 0; i < 45; i++) files[`clips/Clip ${String(i).padStart(2, "0")}.mp4`] = video(clipMd5(i));
    const ctx = setup(files);
    const refused: number[] = [];
    const folders = ctx.host.folders!;
    const frame = folders.frame.bind(folders);
    (folders as { frame: typeof frame }).frame = (root, path, options) => {
      try {
        return frame(root, path, options);
      } catch (caught) {
        refused.push(ctx.clock.now());
        throw caught;
      }
    };
    await scan(ctx);
    for (let i = 0; i < 45; i++) {
      restartInstanceForTest(ctx.host);
      assert.equal(shown(ctx, await picture(ctx, `local-${clipMd5(i)}`)), `${ROOT}/clips/Clip ${String(i).padStart(2, "0")}.mp4@420w640`);
    }
    // 45 frames at 20 a minute: two waits, each after a single refused call.
    assert.equal(ctx.host.fakeFolders.frames.length, 45 + refused.length);
    assert.equal(refused.length, 2);
    assert.ok(refused[1]! - refused[0]! >= 60_000, "a minute's wait between them");
  });
});

describe("Ether's folder workers staying busy", () => {
  it("ends the scan after one wait; the next scan takes the rest", async () => {
    const files: Record<string, FakeFile> = {};
    for (let i = 0; i < 25; i++) files[`clips/Clip ${String(i).padStart(2, "0")}.mp4`] = video(clipMd5(i));
    const ctx = setup(files);
    // Ether's minute does not pass for the frames: every uncached frame past 20 is refused.
    let frameTime = 0;
    ctx.host.fakeFolders.clock = () => frameTime;
    await scan(ctx);
    const taken = () => new Set(ctx.host.fakeFolders.frames.map((f) => f.path)).size;
    assert.equal(taken(), 21, "20 taken, the 21st refused twice");
    frameTime += 60_000;
    ctx.clock.advance(2 * 60 * 60_000);
    await scan(ctx);
    assert.equal(taken(), 25);
    restartInstanceForTest(ctx.host);
    assert.equal(shown(ctx, await picture(ctx, `local-${clipMd5(24)}`)), `${ROOT}/clips/Clip 24.mp4@420w640`);
  });
});
