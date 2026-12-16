// applyVerdict (play-tiers spec, "applyVerdict"; grilling notes decisions 18, 19): each verdict ×
// a Release of one file, a Pack's file with a next Matching file, one without, one whose next file
// a Favourite's Match gave another Scene, and a file inside an archive set.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { beforeEach, describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import { updatePackFileMatch } from "../src/playback/pack-match-record.ts";
import { PackStore } from "../src/playback/pack-store.ts";
import { PutAside } from "../src/playback/put-aside.ts";
import { stateOf } from "../src/playback/readiness.ts";
import { factsFromItem, keptKeyOf, releaseKey, type Candidate } from "../src/playback/search.ts";
import { applyVerdict, WRONG_LENGTH, type Verdict, type VerdictRecord } from "../src/playback/verdict.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const json = async (path: string) => JSON.parse(await readFile(new URL(`./fixtures/${path}`, import.meta.url), "utf8"));
const realScene = ((await json("stashdb-2026-11-19/query-scenes-page.json")).data.queryScenes.scenes as StashScene[])[0]!;
const SCENE_ID = "c2000000-0000-4000-8000-000000000002";
const facts = factsFromItem(
  sceneToItem(
    {
      ...realScene,
      id: SCENE_ID,
      title: "Hungry For More",
      release_date: "2020-04-02",
      code: null,
      duration: 2400,
      studio: { id: "s1", name: "Analized", parent: null },
      performers: [{ as: null, performer: { id: "p1", name: "Kate Kennedy", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
    },
    false,
  ),
);

const T = 1_800_000_000_000;
const LATER = T + 30 * 60_000 + 1;
/** Two files of the Scene's day (the in-pack rule ties them, the larger first), one of another day, and an archive set's two members. */
const FILES: ReleaseFile[] = [
  { index: 0, path: "Kate Kennedy Pack/Analized.20.04.02.Kate.Kennedy.XXX.1080p.mp4", size: 2e9 },
  { index: 1, path: "Kate Kennedy Pack/Analized.20.04.02.Kate.Kennedy.XXX.720p.part2.mp4", size: 1e9 },
  { index: 2, path: "Kate Kennedy Pack/Analized.21.04.12.Kate.Kennedy.All.Natural.Anal.Loving.Whore.1080p.mp4", size: 2e9 },
];
const PACK: Candidate = { title: "Kate.Kennedy.Mega.Pack.1080p", nzbRef: "https://indexer.example/getnzb/kate-kennedy-pack", indexer: "x", score: 10 };
const fileOf = (f: ReleaseFile): Candidate => ({ ...PACK, fileIndex: f.index, file: f.path, fileSize: f.size, ...(f.insideArchive ? { insideArchive: true } : {}) });
const FIRST = fileOf(FILES[0]!);
const SECOND = fileOf(FILES[1]!);
/** Two members of one archive set: one index, two paths. */
const IN_SET_A = fileOf({ index: 5, path: "Kate Kennedy Pack/set/Analized.20.04.02.a.mkv", size: 1e9, insideArchive: true });
const IN_SET_B = fileOf({ index: 5, path: "Kate Kennedy Pack/set/Analized.20.04.02.b.mkv", size: 1e9, insideArchive: true });
/** A Release of one file. */
const ONE: Candidate = { title: "Analized 20 04 02 Kate Kennedy Hungry For More XXX 1080p", nzbRef: "https://indexer.example/getnzb/one", indexer: "x", score: 9 };
const FACTS = { height: 1080, width: 1920, container: "mp4" };

const GOOD: Verdict = { outcome: "good", probed: { fileIndex: 0, facts: FACTS } };
const BAD: Verdict = { outcome: "bad" };

let host: MemoryHost;
beforeEach(async () => {
  host = new MemoryHost();
  await new PackStore(host).put(releaseKey(PACK), FILES, T, PACK);
});

const apply = (record: VerdictRecord, release: Candidate, verdict: Verdict, withFacts = true) =>
  applyVerdict(host, record, release, verdict, { ...(withFacts ? { facts } : {}), sceneId: SCENE_ID, now: T });
const files = (record: VerdictRecord) => record.releases.map((c) => c.file ?? c.title);
const states = (record: VerdictRecord) => record.releases.map((c) => stateOf(c).is);

describe("applyVerdict: good", () => {
  it("makes the Release good from now, with the probe's facts on the file probed, and nothing else", async () => {
    const { record, next } = await apply({ releases: [FIRST, ONE] }, FIRST, GOOD);
    assert.deepEqual(states(record), ["good", "neverChecked"]);
    assert.equal(record.releases[0]!.usenetCheckedAt, T);
    assert.deepEqual(record.releases[0]!.probe, FACTS);
    assert.equal(next, null);
    assert.equal((record.putAside ?? PutAside.none).size, 0);
  });

  it("keeps no facts on a file the probe did not read (a file inside an archive set), and leaves its set's other member", async () => {
    const { record } = await apply({ releases: [IN_SET_A, IN_SET_B] }, IN_SET_A, { outcome: "good" });
    assert.deepEqual(states(record), ["good", "neverChecked"]);
    assert.equal(record.releases[0]!.probe, undefined);
  });

  it("changes nothing for a Release the record does not hold", async () => {
    const { record } = await apply({ releases: [ONE] }, FIRST, GOOD);
    assert.deepEqual(states(record), ["neverChecked"]);
  });
});

describe("applyVerdict: incomplete", () => {
  it("drops a Pack's file, put aside for good (decision 35); the Pack's other file stays", async () => {
    const { record, next } = await apply({ releases: [FIRST, SECOND, ONE] }, FIRST, BAD);
    assert.deepEqual(files(record), [SECOND.file, ONE.title]);
    assert.equal(record.putAside!.has(FIRST, T), true);
    assert.equal(record.putAside!.has(FIRST, LATER), true);
    assert.equal(record.putAside!.has(SECOND, LATER), false);
    assert.equal(record.putAside!.has(PACK, T), false);
    assert.equal(next, null);
  });

  it("drops a Release of one file, put aside for good", async () => {
    const { record } = await apply({ releases: [FIRST, ONE] }, ONE, BAD);
    assert.deepEqual(files(record), [FIRST.file]);
    assert.equal(record.putAside!.has(ONE, LATER), true);
  });

  it("drops one member of an archive set alone", async () => {
    const { record } = await apply({ releases: [IN_SET_A, IN_SET_B] }, IN_SET_B, BAD);
    assert.deepEqual(files(record), [IN_SET_A.file]);
  });

  it("puts aside a Release the record does not hold", async () => {
    const { record } = await apply({ releases: [FIRST] }, ONE, BAD);
    assert.deepEqual(files(record), [FIRST.file]);
    assert.equal(record.putAside!.has(ONE, T), true);
  });
});

describe("applyVerdict: the wrong length", () => {
  it("puts a Pack's file aside for good and puts the Pack's next Matching file in its place, unchecked", async () => {
    const good = { ...FIRST, usenetOk: true, usenetCheckedAt: T - 1 };
    const { record, next } = await apply({ releases: [good, ONE] }, good, { outcome: "good", wrongLength: true });
    assert.equal(next?.file, SECOND.file);
    assert.deepEqual(files(record), [SECOND.file, ONE.title], "in its place");
    assert.deepEqual(states(record), ["neverChecked", "neverChecked"]);
    assert.equal(record.putAside!.has(FIRST, LATER), true);
    assert.equal(record.putAside!.has(SECOND, LATER), false);
  });

  it("with no next file (the other put aside already), puts the whole Pack aside and drops its files", async () => {
    const before = PutAside.none.add(SECOND, "wrongLength", T - 1);
    const { record, next } = await apply({ releases: [FIRST, ONE], putAside: before }, FIRST, WRONG_LENGTH);
    assert.equal(next, null);
    assert.deepEqual(files(record), [ONE.title]);
    assert.equal(record.putAside!.has(PACK, LATER), true, "the whole Pack, for good");
  });

  it("takes no next file the Scene holds already", async () => {
    const { record, next } = await apply({ releases: [FIRST, SECOND] }, FIRST, WRONG_LENGTH);
    assert.equal(next, null);
    assert.deepEqual(files(record), []);
  });

  it("takes no next file a Favourite's Match gave another Scene", async () => {
    await updatePackFileMatch(host, keptKeyOf(PACK), { "0": [5, SCENE_ID], "1": [5, "c1000000-0000-4000-8000-000000000001"] });
    const { record, next } = await apply({ releases: [FIRST] }, FIRST, WRONG_LENGTH);
    assert.equal(next, null);
    assert.equal(record.putAside!.has(PACK, LATER), true);
  });

  it("with no Scene to Match the next file by, puts the whole Pack aside", async () => {
    const { record, next } = await apply({ releases: [FIRST] }, FIRST, WRONG_LENGTH, false);
    assert.equal(next, null);
    assert.equal(record.putAside!.has(PACK, LATER), true);
  });

  it("puts a Release of one file aside for good, with no next file", async () => {
    const { record, next } = await apply({ releases: [ONE, FIRST] }, ONE, WRONG_LENGTH);
    assert.equal(next, null);
    assert.deepEqual(files(record), [FIRST.file]);
    assert.equal(record.putAside!.has(ONE, LATER), true);
  });

  it("puts a member of an archive set aside alone, not its set", async () => {
    await new PackStore(host).put(releaseKey(PACK), [...FILES, { index: 5, path: IN_SET_A.file!, size: 1e9, insideArchive: true }, { index: 5, path: IN_SET_B.file!, size: 1e9, insideArchive: true }], T, PACK);
    const { record } = await apply({ releases: [IN_SET_A] }, IN_SET_A, WRONG_LENGTH);
    assert.equal(record.putAside!.has(IN_SET_A, LATER), true);
    assert.equal(record.putAside!.has(IN_SET_B, LATER), false);
  });
});

describe("applyVerdict: no verdict", () => {
  for (const outcome of ["limited", "unavailable", "failed"] as const) {
    it(`changes nothing when Ether answered ${outcome}`, async () => {
      const before = { releases: [FIRST, ONE] };
      const { record, next } = await apply(before, FIRST, { outcome });
      assert.deepEqual(record, before);
      assert.equal(next, null);
    });
  }
});
