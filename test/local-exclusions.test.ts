// A Local file overrides the import's exclusions (local library ticket 15; grilling decision 21):
// a file that Matches a StashDB Scene the owner's Tag or Studio exclusions leave out brings that one
// Scene into the library anyway, and the Scene leaves again when its last Local file goes. Driven
// through the plugin as Ether sees it (MemoryHost, FakeStashDB, the folders fake).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { catalogueStep } from "../src/catalogue/job.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { localRemoveAction } from "../src/local/ignored.ts";
import { localScanStep } from "../src/local/scan.ts";
import { LocalFileStore } from "../src/local/store.ts";
import { answer } from "../src/stash/graphql.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const ROOT = "/Volumes/media/scenes";
const EXCLUDED = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
const OTHER = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f61";
const FILE = "BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4";

const sceneOf = (id: string, title: string, date: string, performer: string, tags: string[]): StashScene =>
  ({
    id,
    title,
    release_date: date,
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
    performers: [{ as: null, performer: { id: `p-${performer}`, name: performer, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
    tags: tags.map((t) => ({ id: `t-${t}`, name: t })),
    images: [],
  }) as unknown as StashScene;

const video = (durationSec: number, more: Partial<FakeFile> = {}): FakeFile => ({
  size: 1_500_000_000,
  mtime: 1_732_000_000,
  md5: "9e107d9d372bb6826bd81d3542a419d6",
  video: { durationSec, width: 1920, height: 1080 },
  ...more,
});

/** One picked folder; StashDB holds a Scene under the excluded Tag and one the import keeps. */
function setup(files: Record<string, FakeFile>) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => ({ excludeTags: ["Virtual Reality"] }) };
  h.kinds = {
    ...host.kinds,
    browse: (_kind: string, q: KindBrowseQuery) => {
      const items = host.storedItems("scene").filter((i) => !q.facets?.stashId || q.facets.stashId.includes(String((i.fields ?? {}).stashId)));
      return { items, total: items.length };
    },
  };
  host.secrets.set(API_KEY_SECRET, "key");
  const db = new FakeStashDB();
  db.scenes = [
    sceneOf(EXCLUDED, "Corrupting Abstinence", "2024-03-15", "Nomi Carter", ["Virtual Reality"]),
    sceneOf(OTHER, "Something Else", "2024-02-01", "Nomi Carter", []),
  ];
  return { host, db };
}

async function scan(host: MemoryHost, db: FakeStashDB) {
  for (let i = 0; i < 50; i++) if ((await localScanStep(host, { stashdb: db })).done) return;
  throw new Error("the scan did not finish");
}

async function catalogue(host: MemoryHost, db: FakeStashDB) {
  for (let i = 0; i < 200; i++) {
    const step = await catalogueStep(host, { stashdb: db });
    if (step.done || step.continueInMs === undefined) return;
  }
  throw new Error("the catalogue did not finish");
}

/** The Local library page's Remove, for the file at `path`. */
async function removeFile(host: MemoryHost, db: FakeStashDB, path: string) {
  const r = await localRemoveAction(host, { params: { values: { file: path } } }, { stashdb: db });
  assert.equal(r.toast.kind, "success", r.toast.text);
}

const stored = (host: MemoryHost, id: string) => host.storedItems("scene").find((i) => i.id === id) as KindItemInput | undefined;

/** StashFlow's FindScene: the Scene and its Organized (Available), or null when not in the library. */
async function findScene(host: MemoryHost, db: FakeStashDB, id: string) {
  const r = (await answer(host, { operationName: "FindScene", query: "query FindScene($id: ID) { findScene(id: $id) { id organized } }", variables: { id } }, { stashdb: db })) as {
    data: { findScene: { id: string; organized: boolean } | null };
  };
  const scene = r.data.findScene;
  return scene ? { id: scene.id, organized: scene.organized } : null;
}

describe("a Local file of an excluded Scene", () => {
  it("brings that Scene into the library, Available", async () => {
    const { host, db } = setup({ [FILE]: video(1795) });
    await catalogue(host, db);
    assert.equal(await findScene(host, db, EXCLUDED), null, "the import leaves the excluded Scene out");
    assert.ok(stored(host, OTHER), "and keeps the other");
    await scan(host, db);
    assert.deepEqual(await findScene(host, db, EXCLUDED), { id: EXCLUDED, organized: true });
  });

  it("is not removed by the next sync while it has a Local file, and is kept up to date", async () => {
    const { host, db } = setup({ [FILE]: video(1795) });
    await catalogue(host, db);
    await scan(host, db);
    // StashDB edits the Scene, and the Tag's name cannot be looked up this time, so the sync
    // fetches it and the import's own check on each Scene is what leaves it out.
    db.scenes[0] = { ...db.scenes[0]!, title: "Corrupting Abstinence (Remastered)", updated: new Date(Date.now() + 60_000).toISOString() };
    db.tagsNamed = async () => {
      throw new Error("StashDB unreachable");
    };
    await catalogue(host, db);
    assert.deepEqual(await findScene(host, db, EXCLUDED), { id: EXCLUDED, organized: true });
    assert.equal(stored(host, EXCLUDED)?.title, "Corrupting Abstinence (Remastered)");
  });

  // A StashDB deletion of it makes its file a Local Scene: test/local-deleted-scene.test.ts (ticket 25).
});

describe("a Local file of an excluded Scene gone Missing", () => {
  /** The file, and twenty other videos, so losing it is a small share of the folder. */
  const many = () => ({ [FILE]: video(1795), ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`more/clip ${i}.mp4`, video(600 + i, { size: 1000 + i, md5: `${i}`.padStart(32, "a") })])) });

  it("keeps the Scene through a sync during the Missing wait", async () => {
    const { host, db } = setup(many());
    await catalogue(host, db);
    await scan(host, db);
    delete host.fakeFolders.tree[ROOT]![FILE];
    await scan(host, db);
    db.scenes[0] = { ...db.scenes[0]!, title: "Corrupting Abstinence (Remastered)", updated: new Date(Date.now() + 60_000).toISOString() };
    db.tagsNamed = async () => {
      throw new Error("StashDB unreachable");
    };
    await catalogue(host, db);
    assert.deepEqual(await findScene(host, db, EXCLUDED), { id: EXCLUDED, organized: false }, "kept, no longer Available through the file");
  });
});

describe("when the Local file goes", () => {
  it("an excluded Scene leaves the library again", async () => {
    const { host, db } = setup({ [FILE]: video(1795) });
    await catalogue(host, db);
    await scan(host, db);
    // The owner removes it from the library on the Local library page.
    await removeFile(host, db, FILE);
    assert.equal(await findScene(host, db, EXCLUDED), null);
    await catalogue(host, db);
    assert.equal(await findScene(host, db, EXCLUDED), null, "and the next sync leaves it out as before");
  });

  it("a Scene the import keeps stays, no longer Available through the file", async () => {
    const kept = "BrazzersExxtra.24.02.01.Nomi.Carter.Something.Else.XXX.1080p.mp4";
    const { host, db } = setup({ [kept]: video(1801) });
    await catalogue(host, db);
    await scan(host, db);
    assert.deepEqual(await findScene(host, db, OTHER), { id: OTHER, organized: true });
    await removeFile(host, db, kept);
    assert.deepEqual(await findScene(host, db, OTHER), { id: OTHER, organized: false });
  });

  it("leaves when a scan finds the file replaced by one that is not that Scene", async () => {
    const { host, db } = setup({ [FILE]: video(1795) });
    await catalogue(host, db);
    await scan(host, db);
    // The same path now holds something else, not a video at all.
    host.fakeFolders.tree[ROOT]![FILE] = { size: 3_000, mtime: 1_732_100_000 };
    await scan(host, db);
    assert.equal(await findScene(host, db, EXCLUDED), null);
  });

  it("is left with no mark of a file now another Scene's, whichever write the add-on stopped at", async () => {
    let stops = 0;
    for (let failing = 1; ; failing++) {
      const { host, db } = setup({ [FILE]: video(1795) });
      await catalogue(host, db);
      await scan(host, db);
      // Another file under the same name, whose fingerprint is the other Scene's.
      db.scenes[1] = { ...db.scenes[1]!, fingerprints: [{ hash: "2".repeat(16), algorithm: "OSHASH", duration: 1800, submissions: 2, reports: 0 }] } as StashScene;
      host.fakeFolders.tree[ROOT]![FILE] = video(1795, { size: 1_600_000_000, mtime: 1_732_100_000, md5: "a".repeat(32), oshash: "2".repeat(16) });
      let writes = 0;
      const { put, delete: drop } = host.kv;
      const counted = <A extends unknown[], R>(write: (...a: A) => R) => (...a: A): R => {
        if (++writes === failing) throw new Error("stopped");
        return write.apply(host.kv, a);
      };
      Object.assign(host.kv, { put: counted(put), delete: counted(drop) });
      await scan(host, db).catch(() => undefined);
      Object.assign(host.kv, { put, delete: drop });
      await scan(host, db);
      assert.equal(await findScene(host, db, EXCLUDED), null, `its old Scene, left out by the import, stopped at write ${failing}`);
      assert.deepEqual(await findScene(host, db, OTHER), { id: OTHER, organized: true });
      assert.deepEqual([...(await new LocalFileStore(host.kv).scenesWithFiles([EXCLUDED, OTHER]))], [OTHER], `stopped at write ${failing}`);
      if (writes < failing) break;
      stops++;
    }
    assert.ok(stops > 3);
  });

  it("stays while another Local file of it is still there", async () => {
    const copy = "old/BrazzersExxtra.24.03.15.Nomi.Carter.Corrupting.Abstinence.XXX.720p.mp4";
    const { host, db } = setup({ [FILE]: video(1795), [copy]: video(1799, { md5: "0".repeat(31) + "1" }) });
    await catalogue(host, db);
    await scan(host, db);
    await removeFile(host, db, FILE);
    assert.deepEqual(await findScene(host, db, EXCLUDED), { id: EXCLUDED, organized: true });
  });

  it("leaves at the next scan when StashDB could not be asked at the time", async () => {
    const { host, db } = setup({ [FILE]: video(1795), "other.mp4": video(60) });
    await catalogue(host, db);
    await scan(host, db);
    const scene = db.scene.bind(db);
    db.scene = async () => {
      throw new Error("StashDB unreachable");
    };
    await removeFile(host, db, FILE);
    assert.ok(await findScene(host, db, EXCLUDED), "kept until StashDB says what it is now");
    db.scene = scene;
    // The file is gone from disk (Missing past the wait), and another file changed.
    delete host.fakeFolders.tree[ROOT]![FILE];
    host.fakeFolders.tree[ROOT]!["other.mp4"] = video(61, { mtime: 1_732_100_000 });
    await scan(host, db);
    assert.equal(await findScene(host, db, EXCLUDED), null);
  });
});
