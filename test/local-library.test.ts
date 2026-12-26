// The local library's first file (local library ticket 03): the owner picks a folder in Ether, a
// scan finds a video, probes it, has Ether MD5 it, and Matches its filename to one StashDB Scene
// whose length agrees. That Scene is then Available, and Play in StashFlow plays the file from disk
// ahead of any Release. Driven through the plugin as Ether sees it (MemoryHost, FakeStashDB).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { catalogueStep } from "../src/catalogue/job.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";

import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { LOCAL_SCAN_ACTION, localScanStep } from "../src/local/scan.ts";
import { RUN_NOW_JOB } from "../src/work/routes.ts";
import { handle } from "../src/plugin.ts";
import { resolve } from "../src/playback/resolve.ts";
import { answer } from "../src/stash/graphql.ts";
import { stashRoute } from "../src/stash/routes.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { backgroundJob, MemoryHost } from "../src/testing/memory-host.ts";

const ROOT = "/Volumes/media/scenes";
const SCENE_ID = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
const FILE = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4";
const MD5 = "9e107d9d372bb6826bd81d3542a419d6";

const sceneOf = (id: string, title: string, date: string, performer: string, duration: number | null = 1800): StashScene =>
  ({
    id,
    title,
    release_date: date,
    production_date: null,
    duration,
    code: null,
    director: null,
    details: null,
    deleted: false,
    created: "2026-11-01T00:00:00Z",
    updated: "2026-11-01T00:00:00Z",
    urls: [],
    studio: { id: "st1", name: "Brazzers Exxtra", parent: null },
    performers: [{ as: null, performer: { id: `p-${performer}`, name: performer, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
    tags: [],
    images: [],
  }) as unknown as StashScene;

const UHD: Candidate = { title: "BrazzersExxtra 24 03 15 Nomi Carter Corrupting Abstinence XXX 2160p MP4-WRB", infoHash: "aa".repeat(20), cached: true, size: 4e9, resolution: 2160 };

const video = (durationSec: number, more: Partial<FakeFile> = {}): FakeFile => ({ size: 1_500_000_000, mtime: 1_732_000_000, md5: MD5, video: { durationSec, width: 1920, height: 1080 }, ...more });

/** A host with one picked folder, StashDB's Scene, and `kinds.browse` over what the plugin upserted. */
function setup(files: Record<string, FakeFile>, scenes: StashScene[] = [sceneOf(SCENE_ID, "Corrupting Abstinence", "2024-03-15", "Nomi Carter")]) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => ({}) };
  h.kinds = {
    ...host.kinds,
    browse: (_kind: string, q: KindBrowseQuery) => {
      const items = host.storedItems("scene").filter((i) => !q.facets?.stashId || q.facets.stashId.includes(String((i.fields ?? {}).stashId)));
      return { items, total: items.length };
    },
  };
  const db = new FakeStashDB();
  db.scenes = scenes;
  return { host, db };
}

/** The scan job, run by hand to the end as Ether runs a job: call after call until done. */
async function scan(host: MemoryHost, db: FakeStashDB) {
  for (let i = 0; i < 50; i++) {
    const step = await localScanStep(host, { stashdb: db });
    if (step.done) return step;
  }
  throw new Error("the scan did not finish");
}

const stored = (host: MemoryHost, id: string) => host.storedItems("scene").find((i) => i.id === id) as KindItemInput | undefined;

describe("the first Local file", () => {
  it("plays from disk when StashFlow presses play, ahead of any Release", async () => {
    const { host, db } = setup({ [FILE]: video(1795) });
    await scan(host, db);
    // StashFlow's Play: the adapter's stream route hands Ether the item, and Ether asks the resolver.
    const stream = await stashRoute(host, { method: "GET", path: `/scene/${SCENE_ID}/stream` });
    assert.equal(stream.media?.itemRef, `pk:community.fizzwhirl.adult-scenes:scene:${SCENE_ID}`);
    const item = stored(host, SCENE_ID)!;
    assert.equal(item.playable, true, "Ether asks the resolver only for a playable item");
    // A Release a debrid service holds was found for it earlier: the file still goes first.
    await new ReleaseStore(host).update(SCENE_ID, () => ({ releases: [UHD], checkedAt: 1 }));
    const answered = (await resolve(host, { item })) as { sources: { pattern: string; path?: string; mime: string }[] };
    assert.deepEqual(
      answered.sources.map(({ pattern, path, mime }) => ({ pattern, path, mime })),
      [
        { pattern: "file", path: `${ROOT}/${FILE}`, mime: "video/mp4" },
        { pattern: "release", path: undefined, mime: "video/mp4" },
      ],
    );
  });

  it("makes its Scene Available, in Ether and in StashFlow", async () => {
    const { host, db } = setup({ [FILE]: video(1795) });
    await scan(host, db);
    assert.equal(stored(host, SCENE_ID)?.fields?.availability, "yes");
    const r = (await answer(host, { operationName: "FindScene", query: "query FindScene($id: ID) { findScene(id: $id) { id organized } }", variables: { id: SCENE_ID } }, { stashdb: db })) as {
      data: { findScene: { id: string; organized: boolean } };
    };
    assert.deepEqual([r.data.findScene.id, r.data.findScene.organized], [SCENE_ID, true], "StashFlow's Organized is Available");
  });

  it("stays Available when the catalogue next writes its Scene", async () => {
    const { host, db } = setup({ [FILE]: video(1795) });
    await scan(host, db);
    host.secrets.set(API_KEY_SECRET, "key");
    for (let i = 0; i < 100; i++) {
      const step = await catalogueStep(host, { stashdb: db });
      if (step.done || step.continueInMs === undefined) break;
    }
    assert.equal(stored(host, SCENE_ID)?.fields?.availability, "yes");
  });

  it("is read by its oshash, never in full, in a subfolder too (#133)", async () => {
    const other = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.720p.mp4";
    const { host, db } = setup({ [FILE]: video(1795), [`old/${other}`]: video(1801, { md5: "0".repeat(31) + "1" }) });
    host.fakeFolders.hashPolls = 3;
    await scan(host, db);
    assert.deepEqual(host.fakeFolders.hashed.map((h) => [h.path, h.algorithms]).sort(), [[FILE, ["oshash"]], [`old/${other}`, ["oshash"]]], "oshash reads");
    assert.deepEqual(host.fakeFolders.hashesStarted.filter((h) => !h.algorithms?.includes("phash")), [], "no MD5 jobs");
    const sources = (await resolve(host, { item: stored(host, SCENE_ID)! })) as { sources: { path: string }[] };
    assert.deepEqual(sources.sources.map((s) => s.path).sort(), [`${ROOT}/${FILE}`, `${ROOT}/old/${other}`], "a file in a subfolder counts too");
  });
});

describe("a file that does not become a Local file", () => {
  it("is set aside, never hashed, when it is not a video", async () => {
    const { host, db } = setup({ [FILE]: { size: 3_000, mtime: 1 } });
    const done = await scan(host, db);
    assert.deepEqual(host.fakeFolders.probed.map((p) => p.path), [FILE]);
    assert.deepEqual(host.fakeFolders.hashesStarted, []);
    assert.equal(stored(host, SCENE_ID), undefined);
    assert.match(done.progress, /1 passed over \(not a video, or unreadable\)\.$/);
  });

  it("is tried again next scan when it went between listing and probing", async () => {
    const tree: Record<string, FakeFile> = { [FILE]: video(1795) };
    const { host, db } = setup(tree);
    await localScanStep(host, { stashdb: db }); // the listing
    delete host.fakeFolders.tree[ROOT]![FILE];
    await scan(host, db);
    assert.equal(stored(host, SCENE_ID), undefined);
    host.fakeFolders.tree[ROOT]![FILE] = video(1795);
    await scan(host, db);
    assert.equal(stored(host, SCENE_ID)?.fields?.availability, "yes");
  });

  it("is not matched when its length is more than about 5% from the Scene's (a trailer)", async () => {
    const { host, db } = setup({ [FILE]: video(1700) });
    await scan(host, db);
    assert.equal(stored(host, SCENE_ID), undefined);
    const item = { id: SCENE_ID, title: "Corrupting Abstinence", level: "scene", playable: true, fields: { stashId: SCENE_ID } } as unknown as KindItemInput;
    const answered = (await resolve(host, { item })) as { sources?: { pattern: string }[] };
    assert.ok(!(answered.sources ?? []).some((s) => s.pattern === "file"));
  });
});

describe("running the scan", () => {
  it("starts from the owner's action, and runs in the Run now job", async () => {
    const { host } = setup({ [FILE]: video(1795) });
    const started = await handle({ method: "POST", path: `/ether/action/${LOCAL_SCAN_ACTION}`, body: {} }, host);
    assert.deepEqual(backgroundJob(started.body), { path: RUN_NOW_JOB, title: "Run now" });
    const step = await handle({ method: "POST", path: RUN_NOW_JOB, body: {} }, host);
    assert.equal(step.status, 200);
    assert.match((step.body as unknown as { progress: string }).progress, /^Folder scan: /, "the Owner's scan first");
    assert.equal((step.body as unknown as { done: boolean }).done, false, "the listing, then the files");
  });

  it("is declared to Ether: read-only folders, and no folder setting", async () => {
    const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
    assert.equal(manifest.ether.permissions.folders, "read");
    assert.equal(manifest.ether.permissions.media, "probe");
    const schema = JSON.parse(await readFile(new URL("../settings.schema.json", import.meta.url), "utf8"));
    const folderFields = schema.groups.flatMap((g: { fields: { key: string; kind: string }[] }) => g.fields).filter((f: { kind: string }) => f.kind === "folder");
    // The scan reads the folders picked in Ether (`folders.roots()`), not a setting.
    assert.deepEqual(folderFields, []);
  });
});
