// A Local Scene's frame is served only to a Viewer who can see the Scene (#207). The frame comes
// from Ether's cache as a blob, which Ether checks against the library only (an image beside the
// video and the stream are `media` replies, checked against the Scene), so the screenshot route
// asks Ether for the Scene as that Viewer first. Driven through the adapter as StashFlow loads a picture.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { KindBrowseQuery } from "../src/host.ts";
import { localScanStep } from "../src/local/scan.ts";
import { answer } from "../src/stash/graphql.ts";
import { stashRoute } from "../src/stash/routes.ts";
import { etherBrowse, type EtherBrowse } from "../src/testing/ether-browse.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const ROOT = "/Volumes/media/own";
const MD5 = "9e107d9d372bb6826bd81d3542a419d6";
const LOCAL = `local-${MD5}`;
const video: FakeFile = { size: 700_000_000, mtime: 1_732_000_000, md5: MD5, video: { durationSec: 1260, width: 1280, height: 720 } };

/** A scanned folder with one Local Scene, and the Scenes Ether lists for the asking Viewer (`rule`). */
async function library() {
  const host = new MemoryHost({ folders: { [ROOT]: { "holidays/Holiday at the Lake.mp4": video } } });
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => ({}) };
  const ether: Pick<EtherBrowse, "rule"> = {};
  // Ether's browse over what the scan has written by then, inside the Viewer's Rules.
  const browse = (kind: string, q: KindBrowseQuery) => Object.assign(etherBrowse(host.storedItems("scene")), { rule: ether.rule }).browse(kind, q);
  h.kinds = { ...host.kinds, browse };
  let now = 1_800_000_000_000;
  host.fakeFolders.clock = () => now;
  const db = new FakeStashDB();
  for (let calls = 0; calls < 200; calls++) {
    const step = await localScanStep(host, { stashdb: db, now: () => now });
    if (step.done) break;
    now += Math.max(step.continueInMs ?? 0, 10);
  }
  const query = `query FindScene($id: ID) { findScene(id: $id) { id paths { screenshot } } }`;
  const found = (await answer(host, { operationName: "FindScene", query, variables: { id: LOCAL } }, { stashdb: db, viewer: "7", names: async () => [] })) as {
    data?: { findScene: { paths: { screenshot: string } } };
  };
  const link = new URL(found.data!.findScene.paths.screenshot, "http://ether.local");
  const picture = () => stashRoute(host, { method: "GET", path: link.pathname.slice("/stash".length), query: Object.fromEntries(link.searchParams), headers: { "X-Ether-Viewer": "8" } });
  return { host, ether, picture };
}

describe("a Local Scene's frame and the Viewer's Rules", () => {
  it("is served to a Viewer who can see the Scene", async () => {
    const { host, picture } = await library();
    const reply = await picture();
    assert.equal(reply.status, 200);
    assert.ok(reply.blob && host.blob(reply.blob.ref), "the frame, from Ether's cache");
    assert.equal(host.fakeFolders.frames.length, 1);
  });

  it("is not found for a Viewer whose Rules hide the Scene, who has its picture link", async () => {
    const { ether, picture } = await library();
    ether.rule = (item) => item.id !== LOCAL;
    const reply = await picture();
    assert.equal(reply.status, 404);
    assert.equal(reply.blob, undefined, "no frame");
  });
});
