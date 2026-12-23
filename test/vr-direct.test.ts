// A VR Scene's Play (ether-0330 spec, ticket 01): Ether leaves a Release it reads as 3D out of an
// automatic Play, so the resolver's reply for a Scene carrying one of StashDB's VR Tags allows it
// (`allowStereo`, ether#1803), and Direct names only a Viewer's
// remembered pick. Driven through the resolver and the
// adapter as StashFlow and Kodi ask (MemoryHost).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { KindItemInput } from "../src/host.ts";
import { releaseToken } from "../src/playback/choice.ts";
import type { Candidate } from "../src/playback/search.ts";
import { resolve } from "../src/playback/resolve.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { answer } from "../src/stash/graphql.ts";
import { stashRoute } from "../src/stash/routes.ts";
import type { StashScene } from "../src/stashdb/client.ts";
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

const play = async (tags: string[]) => {
  const { host, ready } = hostWith(tags, [SBS, LOWER]);
  await ready;
  return (await resolve(host, { item: sceneToItem(scene(tags), true) })) as { sources: { id: string }[]; allowStereo?: boolean };
};

describe("Play of a VR Scene", () => {
  it("lets Ether open its 3D Releases unasked, for each of StashDB's VR Tags and no other", async () => {
    for (const tag of ["Virtual Reality", "180°", "190°", "200°", "220°", "360°", "Fisheye", "3D Available", "Augmented Reality"]) assert.equal((await play(["Blowjob", tag])).allowStereo, true, tag);
    for (const tag of ["Blowjob", "Reality Porn", "Virtual Sex", "Virtual Date", "Side-by-Side", "Spatial Audio"]) assert.equal((await play([tag])).allowStereo, undefined, tag);
  });

  it("hands over every Release in Play's order, the 3D one first", async () => {
    assert.deepEqual((await play(["Virtual Reality"])).sources.map((s) => s.id), [`r-${releaseToken(SBS)}`, `r-${releaseToken(LOWER)}`]);
  });
});

describe("Direct on a VR Scene", () => {
  it("names nothing in StashFlow or Kodi: Ether chooses, as for any Scene", async () => {
    const { host, minted, ready } = hostWith(["Virtual Reality"], [SBS, LOWER]);
    await ready;
    await findScene(host);
    await answer(host, { operationName: "SceneStreams", variables: { id: SCENE_ID } });
    const query = kodiFixture.operations.find((o) => o.name === "findScene")!.query;
    await answer(host, { query, variables: { id: SCENE_ID } }, { viewer: "7", kodi: true });
    assert.deepEqual(minted, [undefined, undefined, { absolute: true }]);
  });

  it("shows the file of the Release Play tries first", async () => {
    const { host, ready } = hostWith(["180°"], [SBS, LOWER]);
    await ready;
    assert.equal((await findScene(host)).files[0]!.path, "somestudio_grand_chateau_4k_180_sbs.mp4");
  });

  it("plays the Viewer's remembered pick, and Ether falls back to the others", async () => {
    const { host, minted, ready } = hostWith(["Virtual Reality"], [SBS, LOWER]);
    await ready;
    await stashRoute(host, { method: "GET", path: `/scene/${SCENE_ID}/stream.m3u8`, query: { resolution: releaseToken(LOWER) }, headers: { "X-Ether-Viewer": "1" } });
    await findScene(host, "1");
    assert.deepEqual(minted.at(-1), { source: `r-${releaseToken(LOWER)}`, fallback: true });
  });
});
