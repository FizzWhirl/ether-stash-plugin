// Fingerprint match for Local files (local library ticket 18; grilling decisions 11 and 22): with
// Ether 0.3.24's oshash and phash on picked folders, a file is looked up on StashDB by its
// fingerprints before any name Match. A fingerprint beats a name; a fingerprint on several Scenes
// goes to the clearly closest duration or to none; a duration more than about 5% off blocks it.
// Every file is fingerprinted from its first scan.
// Driven through the scan job and the resolver, as Ether sees them.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { KindItemInput } from "../src/host.ts";
import { localScanStep } from "../src/local/scan.ts";
import { localSceneId } from "../src/catalogue/scene-id.ts";
import { resolve } from "../src/playback/resolve.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const ROOT = "/Volumes/media/scenes";
const ABSTINENCE = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
const OTHER = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f61";
const THIRD = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f62";
const OSHASH = "a1b2c3d4e5f60718";
const PHASH = "f0e1d2c3b4a59687";
const NAMED = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4";

type Fingerprint = { hash: string; algorithm: "OSHASH" | "PHASH"; duration: number };

const sceneOf = (id: string, title: string, fingerprints: Fingerprint[] = [], duration: number | null = 1800, date = "2024-03-15"): StashScene =>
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
    performers: [{ as: null, performer: { id: "p-nomi", name: "Nomi Carter", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
    tags: [],
    images: [],
    fingerprints: fingerprints.map((f) => ({ ...f, submissions: 2, reports: 0 })),
  }) as unknown as StashScene;

const video = (durationSec: number, digests: Partial<FakeFile> = {}): FakeFile => ({
  size: 1_500_000_000,
  mtime: 1_732_000_000,
  md5: "9e107d9d372bb6826bd81d3542a419d6",
  oshash: OSHASH,
  phash: PHASH,
  video: { durationSec, width: 1920, height: 1080 },
  ...digests,
});

function setup(files: Record<string, FakeFile>, scenes: StashScene[]) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  (host as unknown as Record<string, unknown>).settings = { get: () => ({}) };
  const db = new FakeStashDB();
  db.scenes = scenes;
  return { host, db };
}

async function scan(host: MemoryHost, db: FakeStashDB) {
  for (let i = 0; i < 2000; i++) if ((await localScanStep(host, { stashdb: db })).done) return;
  throw new Error("the scan did not finish");
}

async function scanned(files: Record<string, FakeFile>, scenes: StashScene[]) {
  const { host, db } = setup(files, scenes);
  await scan(host, db);
  return { host, db };
}

/** The Local files Play in StashFlow would play for the Scene, as paths inside the picked folder. */
async function localFiles(host: MemoryHost, id: string): Promise<string[]> {
  const item = (host.storedItems("scene").find((i) => i.id === id) ?? { id, title: "", level: "scene", playable: true, fields: { stashId: id } }) as KindItemInput;
  const answered = (await resolve(host, { item })) as { sources?: { pattern: string; path?: string }[] };
  return (answered.sources ?? []).filter((s) => s.pattern === "file").map((s) => s.path!.slice(ROOT.length + 1));
}

const isLocalScene = (host: MemoryHost, md5 = "9e107d9d372bb6826bd81d3542a419d6") => host.storedItems("scene").some((i) => i.id === localSceneId(md5));

describe("a file whose oshash StashDB holds", () => {
  it("becomes that Scene's Local file, whatever its name", async () => {
    const { host } = await scanned({ "clip.mp4": video(1795) }, [sceneOf(ABSTINENCE, "Corrupting Abstinence", [{ hash: OSHASH, algorithm: "OSHASH", duration: 1796 }])]);
    assert.deepEqual(await localFiles(host, ABSTINENCE), ["clip.mp4"]);
    assert.equal(isLocalScene(host), false);
  });
});

describe("when fingerprint and name disagree", () => {
  it("the fingerprint wins", async () => {
    const scenes = [sceneOf(ABSTINENCE, "Corrupting Abstinence"), sceneOf(OTHER, "Office Hours Overtime", [{ hash: OSHASH, algorithm: "OSHASH", duration: 1800 }], 1800, "2024-09-20")];
    const { host } = await scanned({ [NAMED]: video(1795) }, scenes);
    assert.deepEqual([await localFiles(host, OTHER), await localFiles(host, ABSTINENCE)], [[NAMED], []]);
  });

  it("the name still counts when the fingerprint's length is more than about 5% off (a trailer of another Scene)", async () => {
    const scenes = [sceneOf(ABSTINENCE, "Corrupting Abstinence"), sceneOf(OTHER, "Office Hours Overtime", [{ hash: OSHASH, algorithm: "OSHASH", duration: 120 }], 1800, "2024-09-20")];
    const { host } = await scanned({ [NAMED]: video(1795) }, scenes);
    assert.deepEqual([await localFiles(host, ABSTINENCE), await localFiles(host, OTHER)], [[NAMED], []]);
  });
});

describe("a fingerprint more than about 5% off the file's length", () => {
  it("matches nothing: the file becomes a Local Scene", async () => {
    const { host } = await scanned({ "clip.mp4": video(1795) }, [sceneOf(ABSTINENCE, "Corrupting Abstinence", [{ hash: OSHASH, algorithm: "OSHASH", duration: 1500 }])]);
    assert.deepEqual(await localFiles(host, ABSTINENCE), []);
    assert.equal(isLocalScene(host), true);
  });
});

describe("a fingerprint on several Scenes", () => {
  it("goes to the clearly closest duration", async () => {
    const scenes = [
      sceneOf(ABSTINENCE, "Corrupting Abstinence", [{ hash: OSHASH, algorithm: "OSHASH", duration: 1796 }]),
      sceneOf(OTHER, "Office Hours Overtime", [{ hash: OSHASH, algorithm: "OSHASH", duration: 1740 }]),
    ];
    const { host } = await scanned({ "clip.mp4": video(1795) }, scenes);
    assert.deepEqual([await localFiles(host, ABSTINENCE), await localFiles(host, OTHER)], [["clip.mp4"], []]);
  });

  it("goes to none when no duration is clearly closest, and no name settles it", async () => {
    const scenes = [
      sceneOf(ABSTINENCE, "Corrupting Abstinence", [{ hash: OSHASH, algorithm: "OSHASH", duration: 1796 }]),
      sceneOf(OTHER, "Office Hours Overtime", [{ hash: OSHASH, algorithm: "OSHASH", duration: 1795 }]),
    ];
    const { host } = await scanned({ [NAMED]: video(1795) }, scenes);
    assert.deepEqual([await localFiles(host, ABSTINENCE), await localFiles(host, OTHER)], [[], []]);
    assert.equal(isLocalScene(host), true, "it stays Unmatched");
  });

  it("leaves out a Scene more than about 5% off: it cannot make a tie", async () => {
    // 1,000 s of file: 40 s off a 1,040 s Scene is within 5%; 60 s off a 1,060 s one is not.
    const scenes = [
      sceneOf(ABSTINENCE, "Corrupting Abstinence", [{ hash: OSHASH, algorithm: "OSHASH", duration: 1040 }]),
      sceneOf(OTHER, "Office Hours Overtime", [{ hash: OSHASH, algorithm: "OSHASH", duration: 1060 }]),
    ];
    const { host } = await scanned({ "clip.mp4": video(1000) }, scenes);
    assert.deepEqual([await localFiles(host, ABSTINENCE), await localFiles(host, OTHER)], [["clip.mp4"], []]);
  });
});

describe("a file StashDB knows only by its phash", () => {
  it("is matched once Ether's phash job gives it", async () => {
    const { host } = await scanned({ "clip.mp4": video(1795) }, [sceneOf(ABSTINENCE, "Corrupting Abstinence", [{ hash: PHASH, algorithm: "PHASH", duration: 1790 }])]);
    assert.deepEqual(await localFiles(host, ABSTINENCE), ["clip.mp4"]);
    assert.deepEqual(host.fakeFolders.hashesStarted.map((h) => h.algorithms), [["phash"]]);
  });

  it("is not phashed when its oshash already matched", async () => {
    const { host } = await scanned({ "clip.mp4": video(1795) }, [sceneOf(ABSTINENCE, "Corrupting Abstinence", [{ hash: OSHASH, algorithm: "OSHASH", duration: 1796 }])]);
    assert.deepEqual(host.fakeFolders.hashesStarted, []);
  });
});

describe("reading a file in full (#133)", () => {
  it("is never needed for a file StashDB knows: its oshash reads 128 KiB", async () => {
    const { host } = await scanned({ "clip.mp4": video(1795) }, [sceneOf(ABSTINENCE, "Corrupting Abstinence", [{ hash: OSHASH, algorithm: "OSHASH", duration: 1796 }])]);
    assert.equal(host.fakeFolders.hashesStarted.some((h) => h.algorithms?.includes("md5") ?? true), false);
  });

  it("is only for a file that becomes a Local Scene, and asks Ether for its MD5 alone", async () => {
    const { host } = await scanned({ "clip.mp4": video(1795) }, []);
    assert.deepEqual(host.fakeFolders.hashesStarted.map((h) => h.algorithms), [["phash"], ["md5"]]);
    assert.equal(isLocalScene(host), true);
  });
});

describe("what is sent to StashDB", () => {
  it("is only 16-digit OSHASH and PHASH, never an MD5, never a PHASH of 0", async () => {
    const { db } = await scanned({ "clip.mp4": video(1795, { phash: "0000000000000000" }), "tiny.mp4": { ...video(5), size: 10_000, md5: "0".repeat(32) } }, []);
    const sent = db.fingerprintsAsked.flat(2);
    assert.ok(sent.length > 0);
    for (const f of sent) {
      assert.match(f.hash, /^[0-9a-f]{16}$/);
      assert.notEqual(f.algorithm, "MD5");
      assert.notEqual(f.hash, "0000000000000000");
    }
  });
});

describe("a file scanned with its fingerprints", () => {
  it("is not looked up again on a later scan", async () => {
    const { host, db } = await scanned({ "clip.mp4": video(1795) }, []);
    host.fakeFolders.hashesStarted.length = 0;
    db.fingerprintsAsked.length = 0;
    await scan(host, db);
    assert.deepEqual([host.fakeFolders.hashesStarted, db.fingerprintsAsked], [[], []]);
  });
});
