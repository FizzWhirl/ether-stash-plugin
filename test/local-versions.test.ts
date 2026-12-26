// A Scene with several Local files (local library ticket 11): the highest resolution plays by
// default (the larger file on a tie), StashFlow's versions menu lists the Local files by resolution
// above any Releases, a Viewer's chosen version plays for that Viewer next time, and opening or
// playing the Scene has the prewarm job search for Releases in the background, while the
// ahead-of-time prewarm search leaves such Scenes alone. Driven through the plugin as Ether sees
// it (MemoryHost, FakeStashDB, the folders fake).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { localScanStep } from "../src/local/scan.ts";
import { localFileSources, localMenuLabel } from "../src/local/sources.ts";
import { LocalFileStore } from "../src/local/store.ts";
import { preparedAheadWanted, prewarmStep } from "../src/playback/prewarm.ts";
import { queueItemsForPrewarm } from "../src/playback/prewarm-queue.ts";
import { resolve } from "../src/playback/resolve.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { answer } from "../src/stash/graphql.ts";
import { stashRoute } from "../src/stash/routes.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost, type FakeSourcesOptions } from "../src/testing/memory-host.ts";
import { shownInMenu } from "../src/testing/stashflow-streams.ts";

const ROOT = "/Volumes/media/scenes";
const SCENE_ID = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
const NAME = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX";
const FHD_FILE = `${NAME}.1080p.mp4`;
const UHD_FILE = `uhd/${NAME}.2160p.mkv`;
const FHD_MD5 = "9e107d9d372bb6826bd81d3542a419d6";
const UHD_MD5 = "e4d909c290d0fb1ca068ffaddf22cbd0";
const GB = 1024 ** 3;

const SCENE = {
  id: SCENE_ID,
  title: "Corrupting Abstinence",
  release_date: "2024-03-15",
  production_date: null,
  duration: 1800,
  code: null,
  director: null,
  details: null,
  deleted: false,
  created: "2026-11-01T00:00:00Z",
  updated: "2026-11-01T00:00:00Z",
  urls: [],
  studio: { id: "st1", name: "Brazzers Exxtra", parent: null },
  performers: [{ as: null, performer: { id: "p-nomi", name: "Nomi Carter", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
  tags: [],
  images: [],
} as unknown as StashScene;

const video = (height: number, size: number, md5: string): FakeFile => ({ size, mtime: 1_732_000_000, md5, video: { durationSec: 1795, width: Math.round((height * 16) / 9), height } });
const FHD = video(1080, 1.5 * GB, FHD_MD5);
const UHD = video(2160, 6 * GB, UHD_MD5);

const RELEASE_TITLE = "BrazzersExxtra 24 03 15 Nomi Carter Corrupting Abstinence XXX 720p MP4-WRB";
const RELEASE: Candidate = { title: RELEASE_TITLE, infoHash: "aa".repeat(20), cached: true, size: 900 * 1024 ** 2, resolution: 720 };

/** A host with one picked folder, StashDB's Scene, and `kinds.browse` over what the plugin upserted. */
function setup(files: Record<string, FakeFile>, sources?: FakeSourcesOptions) {
  const host = new MemoryHost({ folders: { [ROOT]: files }, ...(sources ? { sources } : {}) });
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
  db.scenes = [SCENE];
  return { host, db };
}

async function scan(host: MemoryHost, db: FakeStashDB) {
  for (let i = 0; i < 50; i++) if ((await localScanStep(host, { stashdb: db })).done) return;
  throw new Error("the scan did not finish");
}

const item = (host: MemoryHost) => host.storedItems("scene").find((i) => i.id === SCENE_ID) as KindItemInput;
const viewer = (id: string) => ({ "X-Ether-Viewer": id });

type Source = { id: string; pattern: string; path?: string };
const play = async (host: MemoryHost, source?: string) => (await resolve(host, { item: item(host), ...(source ? { source } : {}) })) as { sources: Source[] };

type Stream = { url: string; label: string };
async function openScene(host: MemoryHost, db: FakeStashDB, who?: string) {
  const r = (await answer(host, { operationName: "FindScene", variables: { id: SCENE_ID } }, { stashdb: db, ...(who ? { viewer: who } : {}) })) as {
    data: { findScene: { paths: { stream: string }; sceneStreams: Stream[] } };
  };
  return { ...r.data.findScene, sceneStreams: shownInMenu(r.data.findScene.sceneStreams) };
}

/** The menu link of a stream, as StashFlow opens it: through the adapter, with the Viewer named. */
async function openLink(host: MemoryHost, url: string, who?: string) {
  const [path, query] = url.replace(/^\/stash/, "").split("?");
  const params = Object.fromEntries(new URLSearchParams(query ?? ""));
  return stashRoute(host, { method: "GET", path: path!, query: params, ...(who ? { headers: viewer(who) } : {}) });
}

describe("a Scene with several Local files", () => {
  it("plays the highest resolution by default", async () => {
    const { host, db } = setup({ [FHD_FILE]: FHD, [UHD_FILE]: UHD });
    await scan(host, db);
    const { sources } = await play(host);
    assert.deepEqual(sources.filter((s) => s.pattern === "file").map((s) => s.path), [`${ROOT}/${UHD_FILE}`, `${ROOT}/${FHD_FILE}`]);
  });

  it("plays the larger file when two have the same resolution", async () => {
    const big = `copy/${NAME}.1080p.mp4`;
    const { host, db } = setup({ [FHD_FILE]: FHD, [big]: video(1080, 2.5 * GB, UHD_MD5) });
    await scan(host, db);
    const { sources } = await play(host);
    assert.equal(sources[0]!.path, `${ROOT}/${big}`);
  });

  it("lists the Local files by resolution in the versions menu, then the Releases", async () => {
    const { host, db } = setup({ [FHD_FILE]: FHD, [UHD_FILE]: UHD });
    await scan(host, db);
    await new ReleaseStore(host).update(SCENE_ID, () => ({ releases: [RELEASE], checkedAt: 1 }));
    const { sceneStreams } = await openScene(host, db);
    assert.deepEqual(sceneStreams.map((s) => s.label), [
      "Direct stream",
      "MKV 2160p · 6.0 GB · Local file",
      "MP4 1080p · 1.5 GB · Local file",
      "MP4 720p · 900 MB · Debrid",
    ]);
    // No folder in the menu: the label says resolution, size and that it is on disk.
    assert.ok(!sceneStreams.some((s) => s.label.includes("uhd")));
    // Each Local file's link plays that file alone.
    const link = await openLink(host, sceneStreams[2]!.url);
    const { sources } = await play(host, link.media?.source);
    assert.deepEqual(sources.map((s) => s.path), [`${ROOT}/${FHD_FILE}`]);
  });
});

describe("copies of one file", () => {
  it("each have their own entry in the versions menu, and a pick plays that copy alone, also next time", async () => {
    const copy = `backup/${NAME}.1080p.mp4`;
    const { host, db } = setup({ [FHD_FILE]: FHD, [copy]: FHD });
    await scan(host, db);
    const menu = (await openScene(host, db, "1")).sceneStreams.filter((s) => s.label.includes("Local file"));
    assert.equal(menu.length, 2);
    // Told apart without a folder (live trial 2026-11-27: two identical entries).
    assert.deepEqual(menu.map((s) => s.label), ["MP4 1080p · 1.5 GB · Local file", "MP4 1080p · 1.5 GB · Local file 2"]);
    const ids = await Promise.all(menu.map(async (s) => (await openLink(host, s.url)).media?.source));
    assert.notEqual(ids[0], ids[1], "two ids");
    const played = await Promise.all(ids.map(async (id) => (await play(host, id)).sources.map((s) => s.path)));
    assert.deepEqual(played.map((p) => p.length), [1, 1]);
    assert.deepEqual(played.flat().sort(), [`${ROOT}/${FHD_FILE}`, `${ROOT}/${copy}`].sort());
    // Viewer 1 picks the second copy, and it plays for them next time.
    await openLink(host, menu[1]!.url, "1");
    const again = await openLink(host, `/stash/scene/${SCENE_ID}/stream`, "1");
    assert.deepEqual((await play(host, again.media?.source)).sources.map((s) => s.path), played[1]);
  });
});

describe("a Viewer's chosen version", () => {
  it("plays next time for that Viewer only", async () => {
    const { host, db } = setup({ [FHD_FILE]: FHD, [UHD_FILE]: UHD });
    await scan(host, db);
    const menu = (await openScene(host, db, "1")).sceneStreams;
    const fhd = menu.find((s) => s.label.includes("1080p"))!;
    // Viewer 1 picks the 1080p file.
    await openLink(host, fhd.url, "1");

    // Next time, Viewer 1's Play (the Scene's own stream, through the route or the ticket) plays it.
    const again = await openLink(host, `/stash/scene/${SCENE_ID}/stream`, "1");
    assert.deepEqual((await play(host, again.media?.source)).sources.map((s) => s.path), [`${ROOT}/${FHD_FILE}`]);
    const opened = await openScene(host, db, "1");
    assert.match(opened.paths.stream, new RegExp(`source=${again.media!.source}`));
    // A remembered pick that fails to open falls back to the Scene's other versions (ether#895).
    assert.match(opened.paths.stream, /fallback=1/);
    assert.equal(opened.sceneStreams[0]!.url, opened.paths.stream);

    // Viewer 2 still gets the default, the 2160p file first.
    const other = await openLink(host, `/stash/scene/${SCENE_ID}/stream`, "2");
    assert.equal(other.media?.source, undefined);
    assert.equal((await play(host, other.media?.source)).sources[0]!.path, `${ROOT}/${UHD_FILE}`);
    assert.doesNotMatch((await openScene(host, db, "2")).paths.stream, /source=/);
  });

  // Ticket 29: only a remembered pick falls back; a pick from the menu plays that version alone.
  it("falls back from the SceneStreams ticket when remembered; a menu pick stays strict", async () => {
    const { host, db } = setup({ [FHD_FILE]: FHD, [UHD_FILE]: UHD });
    await scan(host, db);
    const fhd = (await openScene(host, db, "1")).sceneStreams.find((s) => s.label.includes("1080p"))!;
    assert.doesNotMatch(fhd.url, /fallback/, "the menu's link names its version alone");
    const picked = await openLink(host, fhd.url, "1");
    assert.equal(picked.media?.source !== undefined, true);
    assert.equal((picked.media as Record<string, unknown>).fallback, undefined, "the pick itself is strict");
    const r = (await answer(host, { operationName: "SceneStreams", variables: { id: SCENE_ID } }, { stashdb: db, viewer: "1" })) as {
      data: { findScene: { sceneStreams: Stream[] } };
    };
    const [direct, ...menu] = shownInMenu(r.data.findScene.sceneStreams);
    assert.match(direct!.url, new RegExp(`source=${picked.media!.source}`));
    assert.match(direct!.url, /fallback=1/);
    for (const s of menu) assert.doesNotMatch(s.url, /fallback/, s.label);
  });

  it("is never asked to fall back without a source (the fake refuses it, as Ether does)", async () => {
    const host = new MemoryHost();
    await assert.rejects(async () => host.frontend.streamURL(`pk:x:scene:${SCENE_ID}`, { fallback: true }), /fallback requires a source/);
    assert.match((await host.frontend.streamURL(`pk:x:scene:${SCENE_ID}`, { source: "s1", fallback: true })).url, /source=s1&fallback=1/);
  });

  // Grilling decision 24: a second ask for the named source is not read as a failure (a cancelled
  // pre-warm looks the same). The pick stays until it is no longer offered or the Viewer picks again.
  it("stays when Ether asks for it again soon after, for every Viewer who picked it", async () => {
    const { host, db } = setup({ [FHD_FILE]: FHD, [UHD_FILE]: UHD });
    await scan(host, db);
    const fhd = (await openScene(host, db, "1")).sceneStreams.find((s) => s.label.includes("1080p"))!;
    const source = (await openLink(host, fhd.url, "1")).media!.source!;
    await openLink(host, fhd.url, "2");
    const T = Date.parse("2026-11-28T12:00:00Z");
    await resolve(host, { item: item(host), source }, T);
    await resolve(host, { item: item(host), source }, T + 60_000);
    for (const who of ["1", "2"]) {
      const next = await openLink(host, `/stash/scene/${SCENE_ID}/stream`, who);
      assert.equal(next.media?.source, source, `Viewer ${who}: still the pick`);
      assert.equal((await play(host, next.media?.source)).sources[0]!.path, `${ROOT}/${FHD_FILE}`);
    }
    assert.deepEqual((await host.kv.list("versions-asked/")) ?? [], [], "nothing kept about asks");
  });

  it("is a Release when the Viewer picked one, and is forgotten once that Release is gone", async () => {
    const { host, db } = setup({ [FHD_FILE]: FHD });
    await scan(host, db);
    await new ReleaseStore(host).update(SCENE_ID, () => ({ releases: [RELEASE], checkedAt: 1 }));
    const release = (await openScene(host, db, "1")).sceneStreams.find((s) => s.label.includes("Debrid"))!;
    await openLink(host, release.url, "1");
    const again = await openLink(host, `/stash/scene/${SCENE_ID}/stream`, "1");
    assert.equal((await play(host, again.media?.source)).sources[0]!.pattern, "release");
    // Ether reported it failed: the Viewer's Play goes back to the Local file.
    await new ReleaseStore(host).update(SCENE_ID, () => ({ releases: [], checkedAt: 1 }));
    const later = await openLink(host, `/stash/scene/${SCENE_ID}/stream`, "1");
    assert.equal(later.media?.source, undefined);
  });
});

describe("the background Release search", () => {
  const indexer = () => {
    const calls: Array<Record<string, unknown>> = [];
    const sources: FakeSourcesOptions = {
      calls,
      cached: [RELEASE.infoHash!],
      search: (q) => (/Nomi Carter|BrazzersExxtra|Corrupting/.test(q) ? [{ title: RELEASE_TITLE, infoHash: RELEASE.infoHash, size: 900 * 1024 ** 2, seeders: 20, indexer: "x" }] : []),
    };
    return { calls, sources };
  };

  async function runPrewarm(host: MemoryHost) {
    let now = Date.now();
    for (let i = 0; i < 200; i++) {
      let t = now;
      const step = await prewarmStep(host, now, () => (t += 4000));
      if (step.done) return step;
      now += step.continueInMs ?? 1000;
    }
    throw new Error("prewarm job did not finish");
  }

  it("starts when a Viewer opens the Scene, and the Local file still plays at once", async () => {
    const { calls, sources } = indexer();
    const { host, db } = setup({ [FHD_FILE]: FHD }, sources);
    await scan(host, db);
    assert.equal(await preparedAheadWanted(host, Date.now(), db), null, "nothing asked for yet");

    await openScene(host, db, "1");
    // The Play answers from disk straight away, no preparation job.
    const now = await play(host);
    assert.deepEqual(now.sources.map((s) => s.pattern), ["file"]);
    assert.equal(await preparedAheadWanted(host, Date.now(), db), "opened");

    await runPrewarm(host);
    assert.ok(calls.some((c) => c.kind === "indexer_search"), "the owner's indexers searched");
    const labels = (await openScene(host, db, "1")).sceneStreams.map((s) => s.label);
    assert.deepEqual(labels, ["Direct stream", "MP4 1080p · 1.5 GB · Local file", "MP4 720p · 900 MB · Debrid"]);
    assert.equal((await play(host)).sources[0]!.pattern, "file", "the Local file still plays first");
  });

  it("starts when a Viewer plays the Scene", async () => {
    const { sources } = indexer();
    const { host, db } = setup({ [FHD_FILE]: FHD }, sources);
    await scan(host, db);
    await openLink(host, `/stash/scene/${SCENE_ID}/stream`, "1");
    assert.equal(await preparedAheadWanted(host, Date.now(), db), "opened");
  });

  it("starts for a Scene holding no Release that starts at once, but not within the hour after its search (play-tiers decision 27)", async () => {
    const { sources } = indexer();
    const { host, db } = setup({ [FHD_FILE]: FHD }, sources);
    await scan(host, db);
    const never: Candidate = { title: RELEASE_TITLE, nzbRef: "https://nzb/never" };
    await new ReleaseStore(host).update(SCENE_ID, () => ({ releases: [never], checkedAt: Date.now() - 60_000, searchedAt: Date.now() - 60_000 }));
    await openScene(host, db, "1");
    assert.equal(await preparedAheadWanted(host, Date.now(), db), null, "searched lately");
    await new ReleaseStore(host).update(SCENE_ID, () => ({ releases: [never], checkedAt: Date.now() - 2 * 60 * 60_000, searchedAt: Date.now() - 2 * 60 * 60_000 }));
    await openScene(host, db, "1");
    assert.equal(await preparedAheadWanted(host, Date.now(), db), "opened", "only a never-checked NZB, searched two hours ago");
  });

  it("starts for a Scene the recent-release feed stored a never-checked NZB for a minute ago: the feed's is no search (play-tiers decision 29)", async () => {
    const { sources } = indexer();
    const { host, db } = setup({ [FHD_FILE]: FHD }, sources);
    await scan(host, db);
    const never: Candidate = { title: RELEASE_TITLE, nzbRef: "https://nzb/never" };
    // As the feed writes it: its Releases refreshed, no search.
    await new ReleaseStore(host).update(SCENE_ID, () => ({ releases: [never], checkedAt: Date.now() - 60_000 }));
    await openScene(host, db, "1");
    assert.equal(await preparedAheadWanted(host, Date.now(), db), "opened");
  });

  it("is not started again for a Scene already searched", async () => {
    const { calls, sources } = indexer();
    const { host, db } = setup({ [FHD_FILE]: FHD }, sources);
    await scan(host, db);
    await openScene(host, db, "1");
    await runPrewarm(host);
    const searched = calls.length;
    await openScene(host, db, "1");
    assert.equal(await preparedAheadWanted(host, Date.now(), db), null);
    await runPrewarm(host);
    assert.equal(calls.length, searched);
  });
});

describe("the ahead-of-time prewarm search", () => {
  it("skips a Scene with a Local file", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { host, db } = setup({ [FHD_FILE]: FHD }, { calls, search: () => [] });
    await scan(host, db);
    // Queued from a Group page as StashFlow listed it (even if its item said not Available).
    await queueItemsForPrewarm(host.kv, [sceneToItem(SCENE, false)], Date.now());
    let t = Date.now();
    let step;
    for (let i = 0; i < 20; i++) {
      step = await prewarmStep(host, t, () => (t += 4000));
      if (step.done) break;
      t += step.continueInMs ?? 1000;
    }
    assert.deepEqual(calls.filter((c) => c.kind === "indexer_search"), []);
    assert.match(host.logs.at(-1)!, /Local file/);
  });
});

describe("a Local file's type in the versions menu", () => {
  it("is the file's own: WMV, not MP4 (#174)", async () => {
    const host = new MemoryHost();
    await new LocalFileStore(host.kv).put({ root: ROOT, path: "clip.wmv", size: 80e6, state: "identified", sceneId: SCENE_ID, probe: { durationSec: 300, width: 640, height: 480 }, seenAt: 1 });
    assert.deepEqual((await localFileSources(host, SCENE_ID)).map(localMenuLabel), ["WMV 480p · 76 MB · Local file"]);
  });
});
