// Availability (`src/playback/availability.ts`, play-tiers ticket 12): `settle` is the only way a
// Scene's Available changes. It reads the stored record through readiness and the Scene's Local
// files (ADR 0005), writes Available yes or no, and a Scene newly Available joins one queue:
// `recheck/packs` for a Pack Match or a Pack's file check, `prepared/recent` for anything else.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import { settle, writeReleases, type Cause } from "../src/playback/availability.ts";
import { notePrepared, PACK_RECHECK_KEY, readPrepared } from "../src/playback/prepared.ts";
import { RECHECK_EVERY_MS, RECHECK_KEY, recheckStep } from "../src/playback/recheck.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { scanLocalFile } from "./local-file.ts";

const NOW = 1_800_000_000_000;
const CACHED: Candidate = { title: "Studio.26.01.01.Scene.1080p", infoHash: "a".repeat(40), cached: true };
const NOT_HELD: Candidate = { title: "Studio.26.01.01.Scene.720p", infoHash: "b".repeat(40), cached: false };
const NEVER_CHECKED: Candidate = { title: "Studio.26.01.01.Scene.1080p.nzb", nzbRef: "https://nzb.example/1" };

// A Scene a file's name can Match: dated, with a Performer.
const NOMI = { id: "p-nomi", name: "Nomi Carter", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null };

function setUp() {
  const host = new MemoryHost();
  const db = new FakeStashDB();
  const scene = { ...FakeStashDB.scene(1, NOW), title: "Corrupting Abstinence", release_date: "2026-01-01", performers: [{ as: null, performer: NOMI }], duration: 1800 };
  db.scenes = [scene];
  return { host, db, scene };
}

/** The Catalogue holding the Scene, not Available. */
const hold = (host: MemoryHost, scene: Parameters<typeof sceneToItem>[0]) => host.kinds.upsert(KIND, [sceneToItem(scene, false)]);
const fieldsOf = (host: MemoryHost, id: string) => host.storedItems(KIND).find((i) => i.id === id)?.fields as Record<string, unknown> | undefined;
const packQueue = async (host: MemoryHost) => ((JSON.parse((await host.kv.get(PACK_RECHECK_KEY)) ?? '{"entries":[]}') as { entries: { id: string }[] }).entries.map((e) => e.id));
const prepared = async (host: MemoryHost) => (await readPrepared(host.kv)).entries.map((e) => e.id);

describe("settling whether a Scene is Available", () => {
  it("writes Ether's item Available once a Release starts at once, and not Available once none does", async () => {
    const { host, scene } = setUp();
    const item = sceneToItem(scene, false);
    await hold(host, scene);
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...CACHED }], checkedAt: NOW }));
    assert.equal(await settle(host, scene.id, "search", { item }), "yes");
    assert.equal(fieldsOf(host, scene.id)?.availability, "yes");
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...NOT_HELD }, { ...NEVER_CHECKED }], checkedAt: NOW }));
    assert.equal(await settle(host, scene.id, "play", { item: sceneToItem(scene, true) }), "no");
    assert.equal(fieldsOf(host, scene.id)?.availability, "no");
  });

  it("settles in the same step as a write of the Scene's Releases, and not for a write of nothing (#163)", async () => {
    const { host, scene } = setUp();
    const store = new ReleaseStore(host);
    await hold(host, scene);
    const why = { cause: "search", scene: { item: sceneToItem(scene, false) } } as const;
    const cached = await writeReleases(host, scene.id, why, () => store.update(scene.id, () => ({ releases: [{ ...CACHED }], checkedAt: NOW })));
    assert.equal(cached.available, "yes");
    assert.equal(fieldsOf(host, scene.id)?.availability, "yes");
    const nothing = await writeReleases(host, scene.id, { cause: "play", scene: { item: sceneToItem(scene, true) } }, () => store.update(scene.id, () => null));
    assert.deepEqual(nothing, { record: null, available: null }, "nothing written, nothing settled");
    // A write that can only add a start settles nothing while none starts.
    const other = { ...FakeStashDB.scene(2, NOW), release_date: "2026-01-02" };
    const onceStarting = await writeReleases(host, other.id, { cause: "check", scene: { item: sceneToItem(other, true) }, onceStarting: true }, () => store.update(other.id, () => ({ releases: [{ ...NOT_HELD }], checkedAt: NOW })));
    assert.equal(onceStarting.available, null, "left Available until its pass ends");
  });

  it("settles a write that can only add a start once, when it makes the Scene start, not on each later round (#172)", async () => {
    const { host, scene } = setUp();
    const store = new ReleaseStore(host);
    await hold(host, scene);
    // The job's own item, read before it began: not Available, for every round of its check.
    const why = { cause: "check", scene: { item: sceneToItem(scene, false) }, onceStarting: true } as const;
    await store.update(scene.id, () => ({ releases: [{ ...NEVER_CHECKED }], checkedAt: NOW }));
    const first = await writeReleases(host, scene.id, why, () => store.update(scene.id, () => ({ releases: [{ ...CACHED }], checkedAt: NOW })));
    assert.equal(first.available, "yes", "the round that makes it start settles it");
    let upserts = 0;
    const upsert = host.kinds.upsert.bind(host.kinds);
    host.kinds.upsert = async (...args) => {
      upserts++;
      return upsert(...args);
    };
    const later = await writeReleases(host, scene.id, why, () => store.update(scene.id, (latest) => ({ ...latest, releases: [...latest.releases, { ...NOT_HELD }] })));
    assert.equal(later.available, null, "a later round finds it starting already");
    assert.equal(upserts, 0, "nothing written to Ether again");
  });

  it("writes nothing when Ether's item already says so", async () => {
    const { host, scene } = setUp();
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...CACHED }], checkedAt: NOW }));
    assert.equal(await settle(host, scene.id, "search", { item: sceneToItem(scene, true) }), null);
    assert.equal(host.storedItems(KIND).length, 0);
    assert.deepEqual(await prepared(host), [], "not newly Available");
  });

  it("keeps a Scene with a Local file Available whatever its Releases do", async () => {
    const { host, db, scene } = setUp();
    await scanLocalFile(host, db, "2026-01-01 Nomi Carter - Corrupting Abstinence.mp4", 1795, NOW);
    assert.equal(fieldsOf(host, scene.id)?.localFile, "yes", "the scan matched the file to the Scene");
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...NOT_HELD }], checkedAt: NOW }));
    assert.equal(await settle(host, scene.id, "play", { item: sceneToItem(scene, true) }), null);
    assert.equal(await settle(host, scene.id, "recheck", { stash: scene, shown: true }), null);
    assert.equal(fieldsOf(host, scene.id)?.availability, "yes");
    // Made Available from a Release, it keeps its "has a Local file" mark.
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...CACHED }], checkedAt: NOW }));
    assert.equal(await settle(host, scene.id, "packMatch", { stash: scene, shown: false }), "yes");
    assert.deepEqual([fieldsOf(host, scene.id)?.availability, fieldsOf(host, scene.id)?.localFile], ["yes", "yes"]);
  });

  for (const cause of ["search", "check", "play", "hint", "feed", "lengthProbe", "recheck"] satisfies Cause[]) {
    it(`puts a Scene newly Available for cause ${cause} in "Newly prepared"`, async () => {
      const { host, scene } = setUp();
      await hold(host, scene);
      await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...CACHED }], checkedAt: NOW }));
      await settle(host, scene.id, cause, { item: sceneToItem(scene, false) });
      assert.deepEqual(await prepared(host), [scene.id]);
      assert.deepEqual(await packQueue(host), []);
    });
  }

  for (const cause of ["packMatch", "packCheck"] satisfies Cause[]) {
    it(`queues a Scene newly Available for cause ${cause} for Recheck, not "Newly prepared"`, async () => {
      const { host, scene } = setUp();
      await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...CACHED }], checkedAt: NOW }));
      assert.equal(await settle(host, scene.id, cause, { stash: scene, shown: false }), "yes");
      assert.deepEqual(await packQueue(host), [scene.id]);
      assert.deepEqual(await prepared(host), []);
      const item = host.storedItems(KIND).find((i) => i.id === scene.id)!;
      assert.equal(item.title, scene.title, "the whole item, built from StashDB");
    });
  }

  it("leaves alone a Scene StashDB no longer has, or one the Owner's settings leave out", async () => {
    const { host, scene } = setUp();
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...NOT_HELD }], checkedAt: NOW }));
    assert.equal(await settle(host, scene.id, "recheck", { stash: async () => null, shown: true }), null);
    assert.equal(await settle(host, scene.id, "recheck", { stash: { ...scene, deleted: true }, shown: true }), null);
    assert.equal(host.storedItems(KIND).length, 0);
  });

  it("is corrected by Recheck: a Scene marked Available whose Releases no longer start at once", async () => {
    const { host, db, scene } = setUp();
    host.kinds!.upsert(KIND, [sceneToItem(scene, true)]);
    // Stored with a cached torrent, made Available, then left with only Releases that do not start at once.
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...NEVER_CHECKED }, { ...NOT_HELD }], checkedAt: NOW - RECHECK_EVERY_MS }));
    await host.kv.put(RECHECK_KEY, JSON.stringify({ v: 1, since: NOW - RECHECK_EVERY_MS, next: 0, freshSeen: NOW - 2000, unmark: [], lastAt: 0, cycle: { checked: 0, dropped: 0, probed: 0, wrong: 0, unmarked: 0, startedAt: NOW } }));
    await notePrepared(host.kv, scene.id, NOW - 1000);
    await recheckStep(host, NOW);
    assert.equal(fieldsOf(host, scene.id)?.availability, "no");
    assert.equal(host.storedItems(KIND)[0]!.title, scene.title, "the whole item");
  });
});
