// Undated file names (local library ticket 26; grilling decision 23): a file name with no date, or
// whose date names no Scene, is looked up on StashDB by the Performer and title words read from it
// (one StashDB scene search per read). A candidate must pass rule (f) as an undated Release name
// does (a Performer's full name, and the title words), the read must name exactly one Scene, and
// the file's length must agree within about 5%. Fingerprints still come first. Driven through the
// scan job and the resolver, as Ether sees them.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { KindItemInput } from "../src/host.ts";
import { localScanStep } from "../src/local/scan.ts";
import { resolve } from "../src/playback/resolve.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const ROOT = "/Volumes/media/scenes";
const ABSTINENCE = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
const OTHER = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f61";

const sceneOf = (id: string, title: string, duration = 1800, date = "2024-03-15", performer = "Nomi Carter"): StashScene =>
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
    fingerprints: [],
  }) as unknown as StashScene;

const video = (durationSec: number, md5 = "9e107d9d372bb6826bd81d3542a419d6"): FakeFile => ({
  size: 1_500_000_000,
  mtime: 1_732_000_000,
  md5,
  video: { durationSec, width: 1920, height: 1080 },
});

/** A picked folder holding `files`, and StashDB holding `scenes`, scanned to the end. */
async function scanned(files: Record<string, FakeFile>, scenes: StashScene[] = [sceneOf(ABSTINENCE, "Corrupting Abstinence")]) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  (host as unknown as Record<string, unknown>).settings = { get: () => ({}) };
  const db = new FakeStashDB();
  db.scenes = scenes;
  for (let i = 0; i < 50; i++) if ((await localScanStep(host, { stashdb: db })).done) break;
  return { host, db };
}

/** The Local files Play in StashFlow would play for the Scene, as paths inside the picked folder. */
async function localFiles(host: MemoryHost, id: string): Promise<string[]> {
  const item = (host.storedItems("scene").find((i) => i.id === id) ?? { id, title: "", level: "scene", playable: true, fields: { stashId: id } }) as KindItemInput;
  const answered = (await resolve(host, { item })) as { sources?: { pattern: string; path?: string }[] };
  return (answered.sources ?? []).filter((s) => s.pattern === "file").map((s) => s.path!.slice(ROOT.length + 1));
}

describe("an undated file name", () => {
  it("naming one Performer and the title matches its Scene", async () => {
    const file = "Nomi Carter - Corrupting Abstinence.mp4";
    const { host } = await scanned({ [file]: video(1795) });
    assert.deepEqual(await localFiles(host, ABSTINENCE), [file]);
  });

  it("that says it is an image set matches no Scene, though the rest names one (docs/image-sets/)", async () => {
    const file = "Nomi Carter - Corrupting Abstinence - XXX IMAGESET-GRP.mp4";
    const { host } = await scanned({ [file]: video(1795) });
    assert.deepEqual(await localFiles(host, ABSTINENCE), []);
  });

  it("is read without its Studio and tech tail, as a Release name", async () => {
    const file = "[1080p] Brazzers Exxtra - Nomi Carter - Corrupting Abstinence - XXX 1080p.mkv";
    const { host } = await scanned({ [file]: video(1810) });
    assert.deepEqual(await localFiles(host, ABSTINENCE), [file]);
  });

  it("is matched through its undated folders when the filename says too little", async () => {
    const file = "Nomi Carter/Corrupting Abstinence/clip.mp4";
    const { host } = await scanned({ [file]: video(1795) });
    assert.deepEqual(await localFiles(host, ABSTINENCE), [file]);
  });

  it("naming no Performer stays a Local Scene", async () => {
    const { host } = await scanned({ "Corrupting Abstinence.mp4": video(1795) });
    assert.deepEqual(await localFiles(host, ABSTINENCE), []);
  });

  it("naming the Performer without the title stays a Local Scene", async () => {
    const { host } = await scanned({ "Nomi Carter - Office Hours.mp4": video(1795) });
    assert.deepEqual(await localFiles(host, ABSTINENCE), []);
  });

  it("naming two Scenes stays a Local Scene", async () => {
    const both = [sceneOf(ABSTINENCE, "Corrupting Abstinence"), sceneOf(OTHER, "Corrupting Abstinence", 1800, "2025-01-10")];
    const { host } = await scanned({ "Nomi Carter - Corrupting Abstinence.mp4": video(1795) }, both);
    assert.deepEqual([await localFiles(host, ABSTINENCE), await localFiles(host, OTHER)], [[], []]);
  });

  it("naming two Scenes is not settled by which Scene's length agrees", async () => {
    const both = [sceneOf(ABSTINENCE, "Corrupting Abstinence"), sceneOf(OTHER, "Corrupting Abstinence", 3600, "2025-01-10")];
    const { host } = await scanned({ "Nomi Carter - Corrupting Abstinence.mp4": video(1795) }, both);
    assert.deepEqual([await localFiles(host, ABSTINENCE), await localFiles(host, OTHER)], [[], []]);
  });

  for (const [label, sec] of [["shorter", 1700], ["longer", 1900]] as const) {
    it(`of the wrong length stays a Local Scene (${label})`, async () => {
      const { host } = await scanned({ "Nomi Carter - Corrupting Abstinence.mp4": video(sec) });
      assert.deepEqual(await localFiles(host, ABSTINENCE), []);
    });
  }

  it("never lands on a Scene StashDB deleted", async () => {
    const { host } = await scanned({ "Nomi Carter - Corrupting Abstinence.mp4": video(1795) }, [{ ...sceneOf(ABSTINENCE, "Corrupting Abstinence"), deleted: true }]);
    assert.deepEqual(await localFiles(host, ABSTINENCE), []);
  });
});

describe("a dated file name whose date names no Scene", () => {
  it("is searched the same way and matches its Scene when that Scene's date is within 2 days", async () => {
    const file = "BrazzersExxtra.24.03.13.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4";
    const { host } = await scanned({ [file]: video(1795) });
    assert.deepEqual(await localFiles(host, ABSTINENCE), [file]);
  });

  // Grilling decision 24: a dated name's date must agree with a dated candidate, as rule (f) asks of a dated Release name.
  it("stays a Local Scene when the only candidate is dated more than 2 days away", async () => {
    const { host } = await scanned({ "BrazzersExxtra.24.01.02.Nomi.Carter.Corrupting.Abstinence.mp4": video(1795) });
    assert.deepEqual(await localFiles(host, ABSTINENCE), []);
  });

  it("matches a candidate StashDB gives no date on its title, as an undated name does", async () => {
    const file = "BrazzersExxtra.24.01.02.Nomi.Carter.Corrupting.Abstinence.mp4";
    const { host } = await scanned({ [file]: video(1795) }, [{ ...sceneOf(ABSTINENCE, "Corrupting Abstinence"), release_date: null } as StashScene]);
    assert.deepEqual(await localFiles(host, ABSTINENCE), [file]);
  });

  it("is not settled by a far-dated Scene beside the one whose date agrees", async () => {
    const both = [sceneOf(ABSTINENCE, "Corrupting Abstinence"), sceneOf(OTHER, "Corrupting Abstinence", 1800, "2025-01-10")];
    const file = "BrazzersExxtra.24.03.14.Nomi.Carter.Corrupting.Abstinence.mp4";
    const { host } = await scanned({ [file]: video(1795) }, both);
    assert.deepEqual([await localFiles(host, ABSTINENCE), await localFiles(host, OTHER)], [[file], []]);
  });

  it("is searched the same way and stays a Local Scene when it names two", async () => {
    const both = [sceneOf(ABSTINENCE, "Corrupting Abstinence"), sceneOf(OTHER, "Corrupting Abstinence", 1800, "2024-03-16")];
    const { host } = await scanned({ "BrazzersExxtra.24.03.14.Nomi.Carter.Corrupting.Abstinence.mp4": video(1795) }, both);
    assert.deepEqual([await localFiles(host, ABSTINENCE), await localFiles(host, OTHER)], [[], []]);
  });

  it("is not searched when its date names a Scene", async () => {
    const { db } = await scanned({ "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.mp4": video(1795) });
    assert.deepEqual(db.searchesAsked, []);
  });
});

describe("StashDB searches", () => {
  it("are one per read of a file no fingerprint settled", async () => {
    const { db } = await scanned({ "Nomi Carter/Unknown Words.mp4": video(1795), "Corrupting Abstinence Nomi Carter.mp4": video(1795, "0123456789abcdef0123456789abcdef") });
    assert.deepEqual(db.searchesAsked.sort(), ["Corrupting Abstinence Nomi Carter", "Nomi Carter Unknown Words", "Unknown Words"]);
  });

  it("are not made for a one-word read", async () => {
    const { db } = await scanned({ "clip.mp4": video(1795) });
    assert.deepEqual(db.searchesAsked, []);
  });

  it("are not made for a file its fingerprint settled, whatever its name", async () => {
    const file = "Nomi Carter - Office Hours.mp4";
    const host = new MemoryHost({ folders: { [ROOT]: { [file]: { ...video(1795), oshash: "0123456789abcdef" } } } });
    (host as unknown as Record<string, unknown>).settings = { get: () => ({}) };
    const db = new FakeStashDB();
    db.scenes = [{ ...sceneOf(ABSTINENCE, "Corrupting Abstinence"), fingerprints: [{ hash: "0123456789abcdef", algorithm: "OSHASH", duration: 1800, submissions: 3, reports: 0 }] } as StashScene];
    for (let i = 0; i < 50; i++) if ((await localScanStep(host, { stashdb: db })).done) break;
    assert.deepEqual([await localFiles(host, ABSTINENCE), db.searchesAsked], [[file], []]);
  });

  it("are not made again for a file left as a Local Scene, even when it is read again", async () => {
    const file = "Nomi Carter - Office Hours.mp4";
    const { host, db } = await scanned({ [file]: video(1795) });
    const first = db.searchesAsked.length;
    // Touched (same contents): read again, and still the Local Scene; StashDB now has a Scene of that name.
    host.fakeFolders.tree[ROOT]![file] = { ...video(1795), mtime: 1_732_100_000 };
    db.scenes.push(sceneOf(OTHER, "Office Hours"));
    for (let i = 0; i < 50; i++) if ((await localScanStep(host, { stashdb: db, now: () => Date.now() + 3_600_000 })).done) break;
    assert.deepEqual([first, db.searchesAsked.length, await localFiles(host, OTHER)], [1, 1, []]);
  });
});
