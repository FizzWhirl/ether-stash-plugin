// Name and folder Match for Local files (local library ticket 04; grilling decisions 11 and 22):
// until Ether gives oshash, a file is matched only by its name. The filename comes first; when it
// matches nothing, it is read again with its folder names in front, nearest folder first. Either
// way the Match must pick exactly one Scene whose length agrees within about 5%, or the file is
// left for a Local Scene. Driven through the scan job and the resolver, as Ether sees them.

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

const sceneOf = (id: string, title: string, duration = 1800, date = "2024-03-15"): StashScene =>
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
  }) as unknown as StashScene;

const video = (durationSec: number, md5 = "9e107d9d372bb6826bd81d3542a419d6"): FakeFile => ({
  size: 1_500_000_000,
  mtime: 1_732_000_000,
  md5,
  video: { durationSec, width: 1920, height: 1080 },
});

/** A picked folder holding `files`, and StashDB holding `scenes` (Corrupting Abstinence alone by default). */
async function scanned(files: Record<string, FakeFile>, scenes: StashScene[] = [sceneOf(ABSTINENCE, "Corrupting Abstinence")]) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  (host as unknown as Record<string, unknown>).settings = { get: () => ({}) };
  const db = new FakeStashDB();
  db.scenes = scenes;
  for (let i = 0; i < 50; i++) if ((await localScanStep(host, { stashdb: db })).done) break;
  return host;
}

/** The Local files Play in StashFlow would play for the Scene, as paths inside the picked folder. */
async function localFiles(host: MemoryHost, id: string): Promise<string[]> {
  const item = (host.storedItems("scene").find((i) => i.id === id) ?? { id, title: "", level: "scene", playable: true, fields: { stashId: id } }) as KindItemInput;
  const answered = (await resolve(host, { item })) as { sources?: { pattern: string; path?: string }[] };
  return (answered.sources ?? []).filter((s) => s.pattern === "file").map((s) => s.path!.slice(ROOT.length + 1));
}

describe("a file matched by its own name", () => {
  it("becomes the named Scene's Local file", async () => {
    const file = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4";
    const host = await scanned({ [file]: video(1795) });
    assert.deepEqual(await localFiles(host, ABSTINENCE), [file]);
  });

  it("becomes the Scene it names when the Studio put out two with the performer that day, both the same length", async () => {
    // Each Matches by Studio, performer and day; the Match must pick exactly one.
    const day = [sceneOf(ABSTINENCE, "Garden Party - Slow Morning"), sceneOf(OTHER, "Garden Party - Late Swim")];
    const file = "BrazzersExxtra.24.03.15.Nomi.Carter.Late.Swim.XXX.1080p.mp4";
    const host = await scanned({ [file]: video(1800) }, day);
    assert.deepEqual(await localFiles(host, OTHER), [file]);
    assert.deepEqual(await localFiles(host, ABSTINENCE), []);
  });

  it("is read with a four-digit year and dashes between its parts", async () => {
    const file = "Brazzers Exxtra - 2024-03-15 - Nomi Carter - Corrupting Abstinence.mkv";
    const host = await scanned({ [file]: video(1810) });
    assert.deepEqual(await localFiles(host, ABSTINENCE), [file]);
  });
});

describe("a file whose own name says too little", () => {
  it("is matched through its well-named folders, nearest folder first", async () => {
    const file = "BrazzersExxtra/24.03.15 Nomi Carter Corrupting Abstinence/clip.mp4";
    const host = await scanned({ [file]: video(1795) });
    assert.deepEqual(await localFiles(host, ABSTINENCE), [file]);
  });

  it("is matched through a folder named like the release", async () => {
    const file = "downloads/BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.1080p/clip.mp4";
    const host = await scanned({ [file]: video(1795) });
    assert.deepEqual(await localFiles(host, ABSTINENCE), [file]);
  });

  it("is matched through a Studio-and-date folder when the filename has the rest", async () => {
    const file = "Brazzers Exxtra 2024-03-15/Nomi Carter - Corrupting Abstinence.mp4";
    const host = await scanned({ [file]: video(1795) });
    assert.deepEqual(await localFiles(host, ABSTINENCE), [file]);
  });

  it("is matched through Studio and Performer folders with no title, when one Scene fits", async () => {
    const file = "BrazzersExxtra/24.03.15 Nomi Carter/clip.mp4";
    const host = await scanned({ [file]: video(1795) });
    assert.deepEqual(await localFiles(host, ABSTINENCE), [file]);
  });

  it("is decided by its nearest folder when a farther one names another Scene", async () => {
    const file = "BrazzersExxtra.24.09.20.Nomi.Carter.Office.Hours.Overtime/BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence/clip.mp4";
    const host = await scanned({ [file]: video(1795) }, [sceneOf(ABSTINENCE, "Corrupting Abstinence"), sceneOf(OTHER, "Office Hours Overtime", 1800, "2024-09-20")]);
    assert.deepEqual([await localFiles(host, ABSTINENCE), await localFiles(host, OTHER)], [[file], []]);
  });
});

describe("a name fitting two Scenes", () => {
  const both = () => [sceneOf(ABSTINENCE, "Corrupting Abstinence"), sceneOf(OTHER, "Office Hours Overtime")];

  it("is not matched when it is the filename", async () => {
    const host = await scanned({ "BrazzersExxtra.24.03.15.Nomi.Carter.XXX.1080p.mp4": video(1795) }, both());
    assert.deepEqual([await localFiles(host, ABSTINENCE), await localFiles(host, OTHER)], [[], []]);
  });

  it("is not matched when it is the filename with its folders", async () => {
    const host = await scanned({ "BrazzersExxtra/24.03.15 Nomi Carter/clip.mp4": video(1795) }, both());
    assert.deepEqual([await localFiles(host, ABSTINENCE), await localFiles(host, OTHER)], [[], []]);
  });

  it("is not settled by its folders when the filename already fits both", async () => {
    const file = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence/BrazzersExxtra.24.03.15.Nomi.Carter.mp4";
    const host = await scanned({ [file]: video(1795) }, both());
    assert.deepEqual([await localFiles(host, ABSTINENCE), await localFiles(host, OTHER)], [[], []]);
  });

  it("is not settled by which Scene's length agrees", async () => {
    const host = await scanned({ "BrazzersExxtra.24.03.15.Nomi.Carter.XXX.1080p.mp4": video(1795) }, [sceneOf(ABSTINENCE, "Corrupting Abstinence"), sceneOf(OTHER, "Office Hours Overtime", 3600)]);
    assert.deepEqual([await localFiles(host, ABSTINENCE), await localFiles(host, OTHER)], [[], []]);
  });
});

describe("a file about 5% shorter or longer than its Scene (a trailer)", () => {
  for (const [label, sec] of [["shorter", 1700], ["longer", 1900]] as const) {
    it(`is never matched by its filename (${label})`, async () => {
      const host = await scanned({ "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4": video(sec) });
      assert.deepEqual(await localFiles(host, ABSTINENCE), []);
    });

    it(`is never matched through its folders (${label})`, async () => {
      const host = await scanned({ "BrazzersExxtra/24.03.15 Nomi Carter Corrupting Abstinence/trailer.mp4": video(sec) });
      assert.deepEqual(await localFiles(host, ABSTINENCE), []);
    });
  }

  it("is matched just inside 5%", async () => {
    const host = await scanned({ "BrazzersExxtra/24.03.15 Nomi Carter Corrupting Abstinence/clip.mp4": video(1800 * 0.96) });
    assert.equal((await localFiles(host, ABSTINENCE)).length, 1);
  });
});
