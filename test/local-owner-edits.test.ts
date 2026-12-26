// Who may edit a Local Scene from StashFlow (#208): the one Viewer the Owner names in settings,
// and nobody while the switch is off. Ether tells the adapter which Viewer asks, not whether they
// are the Owner (`outboundHeaders`, internal/plugins/frontendadapter/headers.go, v0.4.1). Driven
// through the adapter's GraphQL route as StashFlow's edit screen saves (`SceneUpdate`), each
// request carrying Ether's `X-Ether-Viewer`, asserting what StashFlow is answered and then shows.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { KindBrowseQuery } from "../src/host.ts";
import { localScanStep } from "../src/local/scan.ts";
import { stashRoute } from "../src/stash/routes.ts";
import { etherBrowse, type EtherBrowse } from "../src/testing/ether-browse.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const ROOT = "/Volumes/media/own";
const MD5 = "9e107d9d372bb6826bd81d3542a419d6";
const LOCAL = `local-${MD5}`;
const video: FakeFile = { size: 700_000_000, mtime: 1_732_000_000, md5: MD5, video: { durationSec: 1260, width: 1280, height: 720 } };

/** The Owner's choice in settings: the switch, and the Viewer Ether's picker saved (a number). */
const NOBODY = {};
const VIEWER_7 = { localEditInApp: true, localEditViewer: 7 };

/** A scanned folder with one Local Scene, the plugin's settings, and the Scenes Ether lists for the asking Viewer (`rule`). */
async function library(settings: Record<string, unknown>) {
  const host = new MemoryHost({ folders: { [ROOT]: { "holidays/Holiday at the Lake.mp4": video } } });
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => settings };
  const ether: Pick<EtherBrowse, "rule"> = {};
  const browse = (kind: string, q: KindBrowseQuery) => Object.assign(etherBrowse(host.storedItems("scene")), { rule: ether.rule }).browse(kind, q);
  h.kinds = { ...host.kinds, browse };
  const db = new FakeStashDB();
  for (let i = 0; i < 50; i++) if ((await localScanStep(host, { stashdb: db })).done) break;
  return { host, db, ether };
}
type Library = Awaited<ReturnType<typeof library>>;

interface Reply {
  data?: Record<string, any>;
  errors?: { message: string; extensions: { code: string } }[];
}

/** One GraphQL request from a Viewer's StashFlow, through the adapter. */
async function ask(lib: Library, viewer: string, operationName: string, query: string, variables: Record<string, unknown>): Promise<Reply> {
  const reply = await stashRoute(lib.host, { method: "POST", path: "/graphql", headers: { "X-Ether-Viewer": viewer, "X-Ether-Viewer-Name": `Viewer ${viewer}` }, body: JSON.stringify({ operationName, query, variables }) }, { stashdb: lib.db });
  assert.equal(reply.status, 200);
  return JSON.parse(reply.body) as Reply;
}

const SAVE = `mutation SceneUpdate($input: SceneUpdateInput!) { sceneUpdate(input: $input) { id __typename } __typename }`;

/** StashFlow's edit screen Save: `organized` and both id lists every time, the rest when set. */
const save = (lib: Library, viewer: string, input: Record<string, unknown>) => ask(lib, viewer, "SceneUpdate", SAVE, { input: { id: LOCAL, organized: true, performer_ids: [], tag_ids: [], ...input } });

/** The Local Scene as a Viewer's StashFlow shows it; null when it is not listed for them. */
async function shown(lib: Library, viewer: string): Promise<{ title: string; details: string | null; rating100: number | null } | null> {
  const r = await ask(lib, viewer, "FindScene", `query FindScene($id: ID) { findScene(id: $id) { title details rating100 } }`, { id: LOCAL });
  assert.equal(r.errors, undefined);
  const scene = r.data!.findScene as { title: string; details: string | null; rating100: number | null } | null;
  return scene && { title: scene.title, details: scene.details || null, rating100: scene.rating100 };
}

const refusedAsOwnersOnly = (r: Reply) => {
  assert.equal(r.errors?.[0]?.extensions.code, "READ_ONLY");
  assert.equal(
    r.errors![0]!.message,
    "Nothing was saved. The Owner edits a Local Scene's details on the plugin's Local library page in Ether. " +
      "The Owner can let one Viewer edit them here: Edit a Local Scene in StashFlow, under Local files in the plugin's settings.",
  );
};

describe("StashFlow's Save on a Local Scene, by who asks", () => {
  it("is refused for everyone while the Owner has named nobody, saying where the Owner edits and how to allow it", async () => {
    const lib = await library(NOBODY);
    const before = await shown(lib, "7");
    refusedAsOwnersOnly(await save(lib, "7", { title: "Mine now", details: "Rewritten." }));
    assert.deepEqual(await shown(lib, "7"), before);
  });

  it("is refused for any Viewer but the one named", async () => {
    const lib = await library(VIEWER_7);
    const before = await shown(lib, "8");
    refusedAsOwnersOnly(await save(lib, "8", { title: "Mine now" }));
    // 70 starts with the named Viewer's number: the id is matched whole.
    refusedAsOwnersOnly(await save(lib, "70", { title: "Mine now" }));
    assert.deepEqual(await shown(lib, "8"), before);
  });

  it("is refused while the switch is off, though a Viewer is still chosen under it, and while it is on with none chosen", async () => {
    // Ether keeps a hidden field's saved value (`visibleWhen`), so the switch alone turns it off.
    for (const settings of [{ localEditInApp: false, localEditViewer: 7 }, { localEditInApp: true }, { localEditInApp: true, localEditViewer: "" }]) {
      const lib = await library(settings);
      refusedAsOwnersOnly(await save(lib, "7", { title: "Mine now" }));
    }
  });

  it("is saved for the Viewer named", async () => {
    const lib = await library(VIEWER_7);
    const r = await save(lib, "7", { title: "Holiday at the Lake, day two", details: "Shot from the jetty." });
    assert.equal(r.errors, undefined);
    assert.deepEqual(r.data!.sceneUpdate, { id: LOCAL, __typename: "Scene" });
    assert.deepEqual(await shown(lib, "8"), { title: "Holiday at the Lake, day two", details: "Shot from the jetty.", rating100: null });
  });

  it("is not found for the Viewer named when their Rules hide the Scene, and saves nothing", async () => {
    const lib = await library(VIEWER_7);
    const before = await shown(lib, "8");
    lib.ether.rule = (item) => item.id !== LOCAL;
    const r = await save(lib, "7", { title: "Seen through a Rule" });
    assert.equal(r.errors?.[0]?.extensions.code, "NOT_FOUND");
    assert.equal(r.errors![0]!.message, `Nothing was saved. No Local Scene has the id ${LOCAL}.`);
    delete lib.ether.rule;
    assert.deepEqual(await shown(lib, "8"), before);
  });

  it("holds a title to 200 characters and details to 5,000, refusing a longer one with the limit", async () => {
    const lib = await library(VIEWER_7);
    const before = await shown(lib, "7");
    const long = await save(lib, "7", { title: "t".repeat(201), details: "Fine." });
    assert.equal(long.errors?.[0]?.extensions.code, "BAD_REQUEST");
    assert.equal(long.errors![0]!.message, "Nothing was saved. A title can be 200 characters at most; this one is 201.");
    const wordy = await save(lib, "7", { title: "Fine", details: "d".repeat(5001) });
    assert.equal(wordy.errors?.[0]?.extensions.code, "BAD_REQUEST");
    assert.equal(wordy.errors![0]!.message, "Nothing was saved. Details can be 5,000 characters at most; these are 5,001.");
    assert.deepEqual(await shown(lib, "7"), before);
    // At the limit both are kept.
    assert.equal((await save(lib, "7", { title: "t".repeat(200), details: "d".repeat(5000) })).errors, undefined);
    assert.deepEqual(await shown(lib, "7"), { title: "t".repeat(200), details: "d".repeat(5000), rating100: null });
  });
});

describe("rating a Local Scene", () => {
  it("is saved for any Viewer, whoever may edit: a rating is their own", async () => {
    for (const settings of [NOBODY, VIEWER_7]) {
      const lib = await library(settings);
      const r = await ask(lib, "8", "SceneUpdate", SAVE, { input: { id: LOCAL, rating100: 80 } });
      assert.equal(r.errors, undefined);
      assert.equal((await shown(lib, "8"))!.rating100, 80);
      assert.equal((await shown(lib, "7"))!.rating100, null, "Viewer 8's alone");
    }
  });

  it("is not saved from a Save of details the Viewer may not make", async () => {
    const lib = await library(VIEWER_7);
    refusedAsOwnersOnly(await save(lib, "8", { title: "Mine now", rating100: 60 }));
    assert.equal((await shown(lib, "8"))!.rating100, null);
  });
});
