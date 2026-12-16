// A Scene's Local files that are numbered parts of it (#176): some Studios' clips come in parts,
// each fingerprinted under the whole Scene on StashDB. The parts are split off, a Local Scene each,
// titled by their part, so each shows and plays on its own; whole versions of one Scene stay its versions.
// Driven through the scan job, as Ether runs it.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { localSceneId } from "../src/catalogue/scene-id.ts";
import { LocalSceneDetailsStore } from "../src/local/details.ts";
import { localRemoveAction } from "../src/local/ignored.ts";
import { partNumber } from "../src/local/parts.ts";
import { localScanStep, PARTS_SPLIT_KEY } from "../src/local/scan.ts";
import { LOCAL_FILE_FIELD } from "../src/local/scenes.ts";
import { LocalFileStore } from "../src/local/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const ROOT = "/Volumes/media/clips";
const SCENE_ID = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
const DIR = "Sandy & Yana";
const name = (n: number) => `${DIR}/Sandy & Yana - Vacation Sex 0${n}w.wmv`;
const oshash = (n: number) => `a1b2c3d4e5f6071${n}`;
const md5 = (n: number) => `9e107d9d372bb6826bd81d3542a419d${n}`;

const part = (n: number): FakeFile => ({ size: 80_000_000 + n, mtime: 1_732_000_000, md5: md5(n), oshash: oshash(n), video: { durationSec: 300, width: 640, height: 480 } });

const SCENE = {
  id: SCENE_ID,
  title: "Lesbians In Hawaii - Vacation Sex",
  release_date: "2007-09-09",
  production_date: null,
  duration: 1800,
  code: null,
  director: null,
  details: "Sandy and Yana on holiday.",
  deleted: false,
  created: "2026-11-01T00:00:00Z",
  updated: "2026-11-01T00:00:00Z",
  urls: [],
  studio: { id: "st-ftv", name: "FTV Girls", parent: null },
  performers: [{ as: null, performer: { id: "p-sandy", name: "Sandy", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
  tags: [],
  images: [],
  fingerprints: [1, 2, 3, 4].map((n) => ({ hash: oshash(n), algorithm: "OSHASH", duration: 300, submissions: 2, reports: 0 })),
} as unknown as StashScene;

/** A video of its own contents, `durationSec` long. */
const video = (n: number, durationSec: number): FakeFile => ({ ...part(n), video: { durationSec, width: 640, height: 480 } });

/** The Scene, `duration` long on StashDB (null: it gives none), holding file `n`'s fingerprint at each length given. */
const sceneWith = (lengths: Record<number, number>, duration: number | null = 1800): StashScene =>
  ({ ...SCENE, duration, fingerprints: Object.entries(lengths).map(([n, sec]) => ({ hash: oshash(+n), algorithm: "OSHASH", duration: sec, submissions: 2, reports: 0 })) }) as unknown as StashScene;

/** Settings under which a file gone from a small folder goes Missing rather than being held back as a large loss. */
const ANY_LOSS = { localLossPercent: 100 };

function setup(files: Record<string, FakeFile>, scene: StashScene = SCENE, settings: Record<string, unknown> = {}) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  (host as unknown as Record<string, unknown>).settings = { get: () => settings };
  const db = new FakeStashDB();
  db.scenes = [scene];
  return { host, db, files };
}

async function scan(host: MemoryHost, db: FakeStashDB) {
  for (let i = 0; i < 2000; i++) if ((await localScanStep(host, { stashdb: db })).done) return;
  throw new Error("the scan did not finish");
}

const titles = (host: MemoryHost) =>
  host
    .storedItems("scene")
    .filter((i) => i.id.startsWith("local-"))
    .map((i) => i.title)
    .sort();
const sceneItem = (host: MemoryHost) => host.storedItems("scene").find((i) => i.id === SCENE_ID);
/** How many Local files the StashDB Scene has: its versions. */
const versions = (host: MemoryHost) => new LocalFileStore(host.kv).forScene(SCENE_ID).then((f) => f.filter((r) => r.state === "identified").length);

describe("a part number in a file's name", () => {
  it("is a trailing number after a separator or a part word, one letter allowed after it", () => {
    assert.deepEqual(partNumber("a/Sandy & Yana - Vacation Sex 06w.wmv"), { stem: "a/sandy & yana - vacation sex", n: 6, marked: true });
    assert.deepEqual([partNumber("Title - Part 2.mp4")?.marked, partNumber("title_cd1.avi")?.marked, partNumber("Title-2.mp4")?.marked], [true, true, false], "a part word or a letter marks it; a number alone does not");
    assert.equal(partNumber("Title - Part 2.mp4")?.n, 2);
    assert.equal(partNumber("title.pt3.mkv")?.n, 3);
    assert.equal(partNumber("title_cd1.avi")?.n, 1);
    assert.equal(partNumber("Research Dept 2.mp4")?.stem, "research dept", "a word ending in a part word is no part word");
    assert.equal(partNumber("Studio.24.03.15.Title.1080p.mp4"), null, "a resolution is no part");
    assert.equal(partNumber("Scene2.mp4"), null, "no separator, no part");
  });

  it("is never a resolution, nor the last field of a date (#199)", () => {
    for (const name of ["Title 4k.mp4", "Title 8K.mp4", "Title.2k.mkv", "Title_5k.mp4", "Title - 60p.mp4"]) assert.equal(partNumber(name), null, name);
    for (const name of ["Title - 2024-05-17.mp4", "Studio.24.05.17.mp4", "Studio 2024 05 17.mp4"]) assert.equal(partNumber(name), null, name);
    assert.equal(partNumber("Studio.24.05.12.01.mp4")?.n, 1, "a number after a whole date is one");
    assert.equal(partNumber("Studio.24.05.17.Title.Part.2.mp4")?.n, 2);
    assert.equal(partNumber("Title 17.mp4")?.n, 17, "a number that ends no date");
  });

  it("after a part word, whatever letter follows: the word wins over a resolution's look", () => {
    for (const name of ["Title Part 1p.mp4", "Title - Part 2k.mp4", "title_cd1i.avi"]) assert.equal(partNumber(name)?.marked, true, name);
    assert.equal(partNumber("Title Part 1p.mp4")?.n, 1);
  });
});

describe("copies of a Scene whose names end in a number (#199)", () => {
  const WHOLE = { 1: 1800, 2: 1800, 3: 1800, 4: 1800 };

  it("that is their resolution stay its versions", async () => {
    // A letter after the number marks a part whatever the lengths: but `k` makes it a resolution.
    const { host, db } = setup({ [`${DIR}/Vacation Sex 4k.wmv`]: video(1, 1800), [`${DIR}/Vacation Sex 8k.wmv`]: video(2, 1800) }, sceneWith(WHOLE, null));
    await scan(host, db);
    assert.deepEqual(titles(host), []);
    assert.equal(await versions(host), 2);
    assert.equal((sceneItem(host)?.fields as Record<string, unknown> | undefined)?.[LOCAL_FILE_FIELD], "yes");
  });

  it("that is the day of a date stay its versions, though each is shorter than the Scene", async () => {
    const { host, db } = setup({ [`${DIR}/FTV Girls - 2007-09-08.wmv`]: video(1, 600), [`${DIR}/FTV Girls - 2007-09-09.wmv`]: video(2, 600) }, sceneWith({ 1: 600, 2: 600 }));
    await scan(host, db);
    assert.deepEqual(titles(host), []);
    assert.equal(await versions(host), 2);
  });

  it("numbered plainly, each about as long as the Scene, stay its versions", async () => {
    for (const names of [
      ["Vacation Sex-1.wmv", "Vacation Sex-2.wmv"],
      ["Vacation Sex 01.wmv", "Vacation Sex 02.wmv"],
    ]) {
      // The second a little shorter, as another encode of the whole Scene is.
      const { host, db } = setup({ [`${DIR}/${names[0]}`]: video(1, 1800), [`${DIR}/${names[1]}`]: video(2, 1740) }, sceneWith({ 1: 1800, 2: 1740 }));
      await scan(host, db);
      assert.deepEqual(titles(host), [], names[0]);
      assert.equal(await versions(host), 2, names[0]);
    }
  });

  it("are not what a part word or a letter names: such files are parts whatever their lengths", async () => {
    // StashDB's length for a Scene held in parts may be one part's: each file is then as long as "the Scene".
    for (const names of [
      ["Vacation Sex 01w.wmv", "Vacation Sex 02w.wmv"],
      ["Vacation Sex - Part 1.wmv", "Vacation Sex - Part 2.wmv"],
      ["Vacation Sex.pt1.wmv", "Vacation Sex.pt2.wmv"],
      ["Vacation Sex_cd1.wmv", "Vacation Sex_cd2.wmv"],
    ]) {
      const { host, db } = setup({ [`${DIR}/${names[0]}`]: video(1, 300), [`${DIR}/${names[1]}`]: video(2, 310) }, sceneWith({ 1: 300, 2: 310 }, 300));
      await scan(host, db);
      assert.deepEqual(titles(host), [1, 2].map((n) => `Lesbians In Hawaii - Vacation Sex (Part ${n} of 2)`), names[0]);
      assert.equal(await versions(host), 0, names[0]);
    }
  });

  it("each a cut of it, together longer than the Scene, stay its versions", async () => {
    const { host, db } = setup({ [`${DIR}/Vacation Sex-1.wmv`]: video(1, 1200), [`${DIR}/Vacation Sex-2.wmv`]: video(2, 1100) }, sceneWith({ 1: 1200, 2: 1100 }));
    await scan(host, db);
    assert.deepEqual(titles(host), []);
    assert.equal(await versions(host), 2);
  });

  it("are told from its parts by their lengths: the whole copy stays the Scene's, the shorter files beside it are split", async () => {
    const { host, db } = setup(
      { [`${DIR}/Vacation Sex-1.wmv`]: video(1, 900), [`${DIR}/Vacation Sex-2.wmv`]: video(2, 880), [`${DIR}/Vacation Sex-3.wmv`]: video(3, 1800) },
      sceneWith({ 1: 900, 2: 880, 3: 1800 }),
    );
    await scan(host, db);
    assert.deepEqual(titles(host), [1, 2].map((n) => `Lesbians In Hawaii - Vacation Sex (Part ${n} of 2)`));
    assert.deepEqual(await new LocalFileStore(host.kv).forScene(SCENE_ID).then((f) => f.map((r) => r.path)), [`${DIR}/Vacation Sex-3.wmv`]);
    assert.equal((sceneItem(host)?.fields as Record<string, unknown> | undefined)?.[LOCAL_FILE_FIELD], "yes");
  });

  it("of a Scene StashDB gives no length, numbered plainly, stay its versions; a part word or a letter still says parts", async () => {
    // Each file's length agrees with its own fingerprint's; nothing says how long the whole Scene is.
    const files = (a: string, b: string) => ({ [`${DIR}/${a}`]: video(1, 900), [`${DIR}/${b}`]: video(2, 900) });
    const scene = sceneWith({ 1: 900, 2: 900 }, null);
    for (const [a, b] of [
      ["Vacation Sex-1.wmv", "Vacation Sex-2.wmv"],
      ["Vacation Sex 01.wmv", "Vacation Sex 02.wmv"],
    ]) {
      const { host, db } = setup(files(a!, b!), scene);
      await scan(host, db);
      assert.deepEqual(titles(host), [], a);
      assert.equal(await versions(host), 2, a);
    }
    for (const [a, b] of [
      ["Vacation Sex 01w.wmv", "Vacation Sex 02w.wmv"],
      ["Vacation Sex - Part 1.wmv", "Vacation Sex - Part 2.wmv"],
      ["Vacation Sex.pt1.wmv", "Vacation Sex.pt2.wmv"],
      ["Vacation Sex_cd1.wmv", "Vacation Sex_cd2.wmv"],
    ]) {
      const { host, db } = setup(files(a!, b!), scene);
      await scan(host, db);
      assert.deepEqual(titles(host), [1, 2].map((n) => `Lesbians In Hawaii - Vacation Sex (Part ${n} of 2)`), a);
      assert.equal(await versions(host), 0, a);
    }
  });
});

describe("a Scene's Local files in numbered parts (#176)", () => {
  it("become a Local Scene each, titled by their part, with the Scene's details; the Scene keeps none", async () => {
    const { host, db } = setup({ [name(1)]: part(1), [name(2)]: part(2), [name(3)]: part(3) });
    await scan(host, db);
    assert.deepEqual(titles(host), [1, 2, 3].map((n) => `Lesbians In Hawaii - Vacation Sex (Part ${n} of 3)`));
    // Its id is its file's (read by its oshash, `localSceneIdOf`); its details are StashDB's, not Guessed.
    const details = await new LocalSceneDetailsStore(host.kv).get(localSceneId("0".repeat(16) + oshash(1)));
    assert.deepEqual(
      [details?.date, details?.studio?.name, details?.performers.map((p) => p.name), details?.details, details?.guessed],
      ["2007-09-09", "FTV Girls", ["Sandy"], "Sandy and Yana on holiday.", []],
    );
    assert.equal(await new LocalFileStore(host.kv).forScene(SCENE_ID).then((f) => f.length), 0, "no Local file left on the StashDB Scene");
    assert.notEqual((sceneItem(host)?.fields as Record<string, unknown> | undefined)?.[LOCAL_FILE_FIELD], "yes");
  });

  it("stay split when scanned again, and a part found later joins them, the others' titles following", async () => {
    const { host, db, files } = setup({ [name(1)]: part(1), [name(2)]: part(2) });
    await scan(host, db);
    // The owner tagged part 1 and named part 2 themself.
    const details = new LocalSceneDetailsStore(host.kv);
    const idOf = (n: number) => localSceneId("0".repeat(16) + oshash(n));
    const one = (await details.get(idOf(1)))!;
    await details.put(idOf(1), { ...one, tags: [{ id: "t1", name: "Outdoors" }], editedAt: 5 });
    await details.put(idOf(2), { ...(await details.get(idOf(2)))!, title: "Beach, the second half", editedAt: 6 });
    files[name(4)] = part(4);
    await scan(host, db);
    await scan(host, db);
    assert.deepEqual(titles(host), ["Beach, the second half", ...[1, 4].map((n) => `Lesbians In Hawaii - Vacation Sex (Part ${n} of 4)`)]);
    assert.deepEqual((await details.get(idOf(1)))?.tags, [{ id: "t1", name: "Outdoors" }], "the owner's Tag stays");
    assert.equal(await new LocalFileStore(host.kv).forScene(SCENE_ID).then((f) => f.length), 0);
  });

  it("identified before this split are split off once, at the end of the next scan", async () => {
    const { host, db } = setup({ [name(1)]: part(1), [name(2)]: part(2) });
    await scan(host, db);
    // As an earlier version left them: both the Scene's Local files.
    const store = new LocalFileStore(host.kv);
    for (const n of [1, 2]) {
      const r = (await store.get(ROOT, name(n)))!;
      const back = { ...r, state: "identified" as const, sceneId: SCENE_ID, matchedBy: "fingerprint" as const };
      delete back.partOf;
      await store.put(back);
    }
    await host.kv.delete(PARTS_SPLIT_KEY);
    assert.equal(await store.forScene(SCENE_ID).then((f) => f.length), 2);
    await scan(host, db);
    assert.equal(await store.forScene(SCENE_ID).then((f) => f.length), 0);
    assert.equal(await host.kv.get(PARTS_SPLIT_KEY), "1");
  });

  it("a lone numbered file, or copies with no part number, stay the Scene's Local files", async () => {
    const copy = (n: number): FakeFile => ({ ...part(n), size: 90_000_000 + n });
    const { host, db } = setup({ [name(1)]: part(1), [`${DIR}/Vacation Sex.wmv`]: copy(2), [`other/Vacation Sex.wmv`]: copy(3) });
    await scan(host, db);
    assert.deepEqual(titles(host), []);
    assert.equal(await new LocalFileStore(host.kv).forScene(SCENE_ID).then((f) => f.length), 3);
  });
});

describe("a split part, later", () => {
  const T0 = 1_800_000_000_000;
  async function scanAt(host: MemoryHost, db: FakeStashDB, now: number) {
    for (let i = 0; i < 2000; i++) if ((await localScanStep(host, { stashdb: db, now: () => now })).done) return;
    throw new Error("the scan did not finish");
  }

  it("keeps its Local Scene through a second file of its contents and the slow relook", async () => {
    const { host, db, files } = setup({ [name(1)]: part(1), [name(2)]: part(2) });
    await scanAt(host, db, T0);
    files["Backup/Vacation Sex.wmv"] = part(1);
    await scanAt(host, db, T0 + 1000);
    await scanAt(host, db, T0 + 8 * 86_400_000);
    await scanAt(host, db, T0 + 8 * 86_400_000 + 1000);
    assert.deepEqual(titles(host), [1, 2].map((n) => `Lesbians In Hawaii - Vacation Sex (Part ${n} of 2)`));
    assert.equal(await new LocalFileStore(host.kv).forScene(SCENE_ID).then((f) => f.length), 0, "nothing folded back");
    files[name(3)] = part(3);
    await scanAt(host, db, T0 + 9 * 86_400_000);
    assert.deepEqual(titles(host), [1, 2, 3].map((n) => `Lesbians In Hawaii - Vacation Sex (Part ${n} of 3)`));
  });

  it("Missing while the others were split, joins them when it comes back", async () => {
    // A file that stays, so the folder still lists something: a scan that lists nothing changes nothing.
    const { host, db, files } = setup({ [name(1)]: part(1), [`${DIR}/notes.txt`]: { size: 120 } }, SCENE, ANY_LOSS);
    await scanAt(host, db, T0);
    delete files[name(1)];
    await scanAt(host, db, T0 + 1000);
    assert.equal((await new LocalFileStore(host.kv).get(ROOT, name(1)))?.state, "missing");
    files[name(2)] = part(2);
    files[name(3)] = part(3);
    await scanAt(host, db, T0 + 2000);
    files[name(1)] = part(1);
    await scanAt(host, db, T0 + 3000);
    assert.deepEqual(titles(host), [1, 2, 3].map((n) => `Lesbians In Hawaii - Vacation Sex (Part ${n} of 3)`));
    assert.equal(await new LocalFileStore(host.kv).forScene(SCENE_ID).then((f) => f.length), 0);
  });
});

// The split is asked at the claim's last step (identified) and its first (returned), over every file
// the Scene has by then: so a copy that came by an earlier step (`CLAIM_ORDER`: returned, paired,
// Ignored, moved, copied) is tried here as one of the files a new one is judged beside.
describe("copies of a Scene, numbered, that came by the claim's earlier steps (#199)", () => {
  const T0 = 1_800_000_000_000;
  const WHOLE = sceneWith({ 1: 1800, 2: 1800, 3: 1800 });
  const numbered = (n: number) => `${DIR}/Vacation Sex-${n}.wmv`;
  async function scanAt(host: MemoryHost, db: FakeStashDB, now: number) {
    for (let i = 0; i < 2000; i++) if ((await localScanStep(host, { stashdb: db, now: () => now })).done) return;
    throw new Error("the scan did not finish");
  }
  const states = async (host: MemoryHost) => Object.fromEntries((await new LocalFileStore(host.kv).all()).map((r) => [r.path.slice(DIR.length + 1), r.state]));

  it("returned: Missing, and back beside another copy, both stay its versions", async () => {
    // A copy under a name with no number stays throughout: a folder that lists nothing proves nothing.
    const { host, db, files } = setup({ [numbered(1)]: video(1, 1800), [`${DIR}/whole.wmv`]: video(3, 1800) }, WHOLE, ANY_LOSS);
    await scanAt(host, db, T0);
    delete files[numbered(1)];
    await scanAt(host, db, T0 + 1000);
    assert.equal((await states(host))["Vacation Sex-1.wmv"], "missing");
    files[numbered(2)] = video(2, 1800);
    await scanAt(host, db, T0 + 2000);
    files[numbered(1)] = video(1, 1800);
    await scanAt(host, db, T0 + 3000);
    assert.deepEqual(titles(host), []);
    assert.equal(await versions(host), 3);
  });

  it("paired: renamed to numbered names, they stay its versions when a third copy comes", async () => {
    const { host, db, files } = setup({ [`${DIR}/first.wmv`]: video(1, 1800), [`${DIR}/second.wmv`]: video(2, 1800) }, WHOLE);
    await scanAt(host, db, T0);
    for (const [was, n] of [["first", 1], ["second", 2]] as const) {
      files[numbered(n)] = files[`${DIR}/${was}.wmv`]!;
      delete files[`${DIR}/${was}.wmv`];
    }
    await scanAt(host, db, T0 + 1000);
    files[numbered(3)] = video(3, 1800);
    await scanAt(host, db, T0 + 2000);
    assert.deepEqual(titles(host), []);
    assert.deepEqual(await states(host), { "Vacation Sex-1.wmv": "identified", "Vacation Sex-2.wmv": "identified", "Vacation Sex-3.wmv": "identified" });
  });

  it("moved: a Missing copy's contents under a numbered name, it stays a version beside the others", async () => {
    const { host, db, files } = setup({ [`${DIR}/first.wmv`]: video(1, 1800), [numbered(2)]: video(2, 1800) }, WHOLE, ANY_LOSS);
    await scanAt(host, db, T0);
    delete files[`${DIR}/first.wmv`];
    await scanAt(host, db, T0 + 1000);
    assert.equal((await states(host))["first.wmv"], "missing");
    // Probed a few seconds off, so it is no pairing: its contents say it is the Missing file.
    files[numbered(1)] = video(1, 1795);
    files[numbered(3)] = video(3, 1800);
    await scanAt(host, db, T0 + 2000);
    assert.deepEqual(titles(host), []);
    assert.deepEqual(await states(host), { "Vacation Sex-1.wmv": "identified", "Vacation Sex-2.wmv": "identified", "Vacation Sex-3.wmv": "identified" });
  });

  it("Ignored: an Ignored copy's contents under a numbered name stay Ignored, and the copies beside it its versions", async () => {
    const { host, db, files } = setup({ [numbered(1)]: video(1, 1800), [`${DIR}/second.wmv`]: video(2, 1800) }, WHOLE);
    await scanAt(host, db, T0);
    const removed = await localRemoveAction(host, { params: { values: { file: `${DIR}/second.wmv` } } }, { stashdb: db });
    assert.equal(removed.toast?.kind, "success", removed.toast?.text);
    files[numbered(2)] = video(2, 1800);
    files[numbered(3)] = video(3, 1800);
    await scanAt(host, db, T0 + 1000);
    assert.deepEqual(titles(host), []);
    assert.deepEqual(await states(host), { "Vacation Sex-1.wmv": "identified", "second.wmv": "ignored", "Vacation Sex-2.wmv": "ignored", "Vacation Sex-3.wmv": "identified" });
  });

  it("copied: the same contents twice under numbered names, and a third copy, all stay its versions", async () => {
    const { host, db } = setup({ [numbered(1)]: video(1, 1800), [numbered(2)]: video(1, 1800), [numbered(3)]: video(3, 1800) }, WHOLE);
    await scanAt(host, db, T0);
    assert.deepEqual(titles(host), []);
    assert.equal(await versions(host), 3);
  });
});
