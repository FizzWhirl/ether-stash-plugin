// A VR Scene's Direct (ether-0330 spec, ticket 01): Ether v0.3.30 leaves a Release it reads as 3D
// out of every automatic Play, so for a Scene carrying one of StashDB's VR Tags, Direct's ticket
// names what Play would try first, with `fallback: true`: a named source plays whatever Ether
// reads it as. Driven through the adapter as StashFlow and Kodi ask (MemoryHost).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { KindItemInput } from "../src/host.ts";
import { localScanStep } from "../src/local/scan.ts";
import { releaseToken } from "../src/playback/choice.ts";
import type { Candidate } from "../src/playback/search.ts";
import { resolve } from "../src/playback/resolve.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { answer } from "../src/stash/graphql.ts";
import { stashRoute } from "../src/stash/routes.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const kodiFixture = JSON.parse(await readFile(new URL("./fixtures/kodi-stash-addon-f2cfe6b.json", import.meta.url), "utf8")) as {
  operations: { name: string; query: string }[];
};

const SCENE_ID = "4c3b2a19-0d8e-4f7a-9b6c-5d4e3f2a1b0c";
const GB = 1024 ** 3;

function scene(tags: string[]): StashScene {
  return {
    id: SCENE_ID,
    title: "The Grand Chateau",
    release_date: "2025-05-12",
    production_date: null,
    duration: 2400,
    code: null,
    director: null,
    details: null,
    deleted: false,
    created: "2026-11-01T00:00:00Z",
    updated: "2026-11-01T00:00:00Z",
    urls: [],
    studio: { id: "st1", name: "Some Studio", parent: null },
    performers: [],
    tags: tags.map((name, i) => ({ id: `t${i}`, name })),
    images: [],
  } as unknown as StashScene;
}

const SBS: Candidate = { title: "SomeStudio 25 05 12 The Grand Chateau XXX 2700p MP4-VR", infoHash: "aa".repeat(20), cached: true, size: 9 * GB, resolution: 2700, file: "somestudio_grand_chateau_4k_180_sbs.mp4", fileIndex: 0, fileSize: 9 * GB };
const LOWER: Candidate = { title: "SomeStudio 25 05 12 The Grand Chateau XXX 1920p MP4-VR", nzbRef: "https://nzb/2", size: 4 * GB, resolution: 1920 };

/** A host whose `kinds.browse` finds the Scene, recording the options of each ticket minted. */
function hostWith(tags: string[], releases: Candidate[] = []) {
  const host = new MemoryHost();
  const item = sceneToItem(scene(tags), false) as KindItemInput;
  const minted: unknown[] = [];
  const h = host as unknown as Record<string, unknown>;
  h.kinds = { ...host.kinds, browse: etherBrowse([item]).browse };
  const real = host.frontend.streamURL;
  h.frontend = {
    streamURL: (ref: string, opts?: Record<string, unknown>) => {
      minted.push(opts);
      return real(ref, opts);
    },
  };
  const ready = releases.length > 0 ? new ReleaseStore(host).update(SCENE_ID, () => ({ releases, checkedAt: 1 })) : Promise.resolve();
  return { host, minted, ready };
}

type Stream = { url: string; label: string };
type Found = { paths: { stream: string }; files: { path: string }[]; sceneStreams: Stream[] };
async function findScene(host: MemoryHost, viewer?: string): Promise<Found> {
  const r = (await answer(host, { operationName: "FindScene", variables: { id: SCENE_ID } }, viewer ? { viewer } : {})) as { data: { findScene: Found } };
  return r.data.findScene;
}
async function sceneStreams(host: MemoryHost): Promise<Stream[]> {
  const r = (await answer(host, { operationName: "SceneStreams", variables: { id: SCENE_ID } })) as { data: { findScene: { sceneStreams: Stream[] } } };
  return r.data.findScene.sceneStreams;
}

describe("Direct on a VR Scene", () => {
  it("names the first Release in Play's order and lets Ether fall back to the others", async () => {
    const { host, minted, ready } = hostWith(["Virtual Reality"], [SBS, LOWER]);
    await ready;
    const found = await findScene(host);
    assert.deepEqual(minted, [{ source: `r-${releaseToken(SBS)}`, fallback: true }]);
    assert.match(found.paths.stream, new RegExp(`source=r-${releaseToken(SBS)}&fallback=1`));
    assert.equal(found.sceneStreams[0]!.url, found.paths.stream);
    const streams = await sceneStreams(host);
    assert.match(streams[0]!.url, new RegExp(`source=r-${releaseToken(SBS)}&fallback=1`));
  });
});

describe("Play of a VR Scene", () => {
  it("lets Ether open its 3D Releases unasked (`allowStereo`), and says nothing of another Scene's", async () => {
    for (const [tags, allowed] of [[["Virtual Reality"], true], [["Blowjob"], undefined]] as const) {
      const { host, ready } = hostWith([...tags], [SBS, LOWER]);
      await ready;
      const reply = (await resolve(host, { item: sceneToItem(scene([...tags]), true) })) as { sources: unknown[]; allowStereo?: boolean };
      assert.equal(reply.sources.length, 2);
      assert.equal(reply.allowStereo, allowed);
    }
  });
});

describe("Direct on a VR Scene, more", () => {
  it("shows the named Release's file in the file details", async () => {
    const { host, ready } = hostWith(["180°"], [SBS, LOWER]);
    await ready;
    assert.equal((await findScene(host)).files[0]!.path, "somestudio_grand_chateau_4k_180_sbs.mp4");
  });

  it("plays the Viewer's remembered pick first, as before", async () => {
    const { host, minted, ready } = hostWith(["Virtual Reality"], [SBS, LOWER]);
    await ready;
    await stashRoute(host, { method: "GET", path: `/scene/${SCENE_ID}/stream.m3u8`, query: { resolution: releaseToken(LOWER) }, headers: { "X-Ether-Viewer": "1" } });
    await findScene(host, "1");
    assert.deepEqual(minted.at(-1), { source: `r-${releaseToken(LOWER)}`, fallback: true });
  });

  it("is unscoped when nothing is stored, so the first Play searches", async () => {
    const { host, minted } = hostWith(["Virtual Reality"]);
    assert.doesNotMatch((await findScene(host)).paths.stream, /source=/);
    assert.deepEqual(minted, [undefined]);
  });

  it("names it in Kodi's absolute link too", async () => {
    const { host, minted, ready } = hostWith(["360°"], [SBS, LOWER]);
    await ready;
    const query = kodiFixture.operations.find((o) => o.name === "findScene")!.query;
    await answer(host, { query, variables: { id: SCENE_ID } }, { viewer: "7", kodi: true });
    assert.deepEqual(minted, [{ absolute: true, source: `r-${releaseToken(SBS)}`, fallback: true }]);
  });

  it("is made by each of StashDB's VR Tags, and by no other", async () => {
    for (const tag of ["Virtual Reality", "180°", "190°", "200°", "220°", "360°", "Fisheye", "3D Available", "Augmented Reality"]) {
      const { host, ready } = hostWith(["Blowjob", tag], [SBS]);
      await ready;
      assert.match((await findScene(host)).paths.stream, /source=r-/, tag);
    }
    for (const tag of ["Reality Porn", "Virtual Sex", "Virtual Date", "Side-by-Side", "Spatial Audio"]) {
      const { host, ready } = hostWith([tag], [SBS]);
      await ready;
      assert.doesNotMatch((await findScene(host)).paths.stream, /source=/, tag);
    }
  });
});

describe("Direct on a Scene that is not VR", () => {
  it("names nothing: Ether chooses, as before", async () => {
    const { host, minted, ready } = hostWith(["Blowjob"], [SBS, LOWER]);
    await ready;
    await findScene(host);
    await sceneStreams(host);
    assert.deepEqual(minted, [undefined, undefined]);
  });
});

describe("Direct on a VR Scene with a Local file", () => {
  // As local-versions.test.ts's Scene, which a scan Matches by its file names, with a VR Tag.
  const LOCAL_ID = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
  const NAME = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX";
  const LOCAL_SCENE = {
    ...scene(["Virtual Reality"]),
    id: LOCAL_ID,
    title: "Corrupting Abstinence",
    release_date: "2024-03-15",
    duration: 1800,
    studio: { id: "st1", name: "Brazzers Exxtra", parent: null },
    performers: [{ as: null, performer: { id: "p-nomi", name: "Nomi Carter", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
  } as unknown as StashScene;

  it("names the best Local file, so your own copy still comes first", async () => {
    const ROOT = "/Volumes/media/vr";
    const file = (height: number, size: number, md5: string): FakeFile => ({ size, mtime: 1_732_000_000, md5, video: { durationSec: 1795, width: height * 2, height } });
    const host = new MemoryHost({ folders: { [ROOT]: { [`${NAME}.1080p.mp4`]: file(1080, 4 * GB, "9e107d9d372bb6826bd81d3542a419d6"), [`uhd/${NAME}.2160p.mp4`]: file(2160, 9 * GB, "e4d909c290d0fb1ca068ffaddf22cbd0") } } });
    const h = host as unknown as Record<string, unknown>;
    h.settings = { get: () => ({}) };
    const db = new FakeStashDB();
    db.scenes = [LOCAL_SCENE];
    for (let i = 0; i < 50 && !(await localScanStep(host, { stashdb: db })).done; i++);
    h.kinds = { ...host.kinds, browse: etherBrowse(host.storedItems("scene") as KindItemInput[]).browse };
    const r = (await answer(host, { operationName: "FindScene", variables: { id: LOCAL_ID } }, { stashdb: db })) as { data: { findScene: Found } };
    const best = r.data.findScene.sceneStreams.find((s) => s.label.includes("2160p"))!;
    const named = (await stashRoute(host, { method: "GET", path: best.url.replace(/^\/stash/, "").split("?")[0]!, query: Object.fromEntries(new URLSearchParams(best.url.split("?")[1])) })).media?.source;
    assert.ok(named?.startsWith("l-"), String(named));
    assert.match(r.data.findScene.paths.stream, new RegExp(`source=${named}&fallback=1`));
  });
});
