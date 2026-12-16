// An "incomplete" verdict on a Usenet Pack's file, or a playback failure Ether reports, is that
// file's own (Ether v0.3.29, #1025; play-tiers decisions 34–37): the check names the file
// (`fileIndex`) and Ether records a playback failure against the file played. So the Scene's file
// is put aside for good, as a one-file Release, and another Scene's file of the same Pack is left
// as it is. A file inside an archive set is checked with its whole volume set, which may hold other
// Scenes' files, so it is put aside for Ether's 30 minutes only.
//
// The MemoryHost double answers per file as Ether v0.3.29 does: `usenet.bad` lists `<url>#<index>`
// for one file, the URL for every file. Emptying it models Ether's 30-minute verdict lapsing.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import { failedReleaseKeys, resolve, type PrepareStep } from "../src/playback/resolve.ts";
import { PutAside } from "../src/playback/put-aside.ts";
import { storedReleases } from "../src/stash/stash-scene.ts";
import { sha256Hex } from "../src/playback/sha256.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const json = async (path: string) => JSON.parse(await readFile(new URL(`./fixtures/${path}`, import.meta.url), "utf8"));
const realScene = ((await json("stashdb-2026-11-19/query-scenes-page.json")).data.queryScenes.scenes as StashScene[])[0]!;

const sceneLike = (id: string, title: string, date: string, duration: number): StashScene => ({
  ...realScene,
  id,
  title,
  release_date: date,
  code: null,
  duration,
  studio: { id: "s1", name: "Analized", parent: null },
  performers: [{ as: null, performer: { id: "p1", name: "Kate Kennedy", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
});
/** Two Scenes of one Pack, on different days: each Matches its own file. */
const first = sceneToItem(sceneLike("c1000000-0000-4000-8000-000000000001", "Come Over And Open My Ass", "2020-04-02", 1800), false);
const second = sceneToItem(sceneLike("c2000000-0000-4000-8000-000000000002", "All Natural Anal Loving Whore", "2021-04-12", 2400), false);

const FILES: ReleaseFile[] = [
  { index: 0, path: "Kate Kennedy Pack/Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4", size: 2e9 },
  { index: 1, path: "Kate Kennedy Pack/Analized.21.04.12.Kate.Kennedy.All.Natural.Anal.Loving.Whore.1080p.mp4", size: 2e9 },
];
const NZB = "https://indexer.example/getnzb/kate-kennedy-pack";
const T = 1_800_000_000_000;
const MIN = 60_000;
/** Long after Ether's 30 minutes: what is put aside then is put aside for good. */
const WELL_AFTER = T + 24 * 60 * MIN;
const pack = { title: "Kate.Kennedy.Mega.Pack.1080p", indexer: "x", indexerId: "7", nzbRef: NZB };

const ONE = "https://indexer.example/getnzb/one-scene";
const single = { title: "Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.XXX.1080p", indexer: "x", indexerId: "7", nzbRef: ONE };

function packHost(bad: string[] = [`${NZB}#0`], search: (q: string) => Record<string, unknown>[] = (q) => (q === "Kate Kennedy pack" ? [{ ...pack }] : []), files: ReleaseFile[] = FILES) {
  const calls: Array<Record<string, unknown>> = [];
  const usenet = { bad: [...bad] };
  const host = new MemoryHost({ sources: { calls, search: (q) => search(q), nzbFiles: { [NZB]: files }, usenet } });
  /** Ether's 30-minute bad verdict has lapsed. */
  const lapse = () => void (usenet.bad = []);
  /** Ether finds the file bad from now on (a check, or a playback failure). */
  const turnBad = () => void (usenet.bad = [...bad]);
  const checks = () => calls.filter((c) => c.kind === "usenet_check");
  return { host, lapse, turnBad, checks };
}

async function runJob(host: MemoryHost, item: typeof first, start: number): Promise<PrepareStep[]> {
  const steps: PrepareStep[] = [];
  let now = start;
  while (!steps.at(-1)?.done) {
    if (steps.length > 40) throw new Error("the job never finished");
    steps.push(await prepare(host, { item }, now));
    now += steps.at(-1)!.continueInMs ?? 1000;
  }
  return steps;
}

type Source = { release: { fileIndex?: number; nzbRef?: string } };
const offered = async (host: MemoryHost, item: typeof first, now: number) => ((await resolve(host, { item }, now)) as { sources?: Source[] }).sources ?? [];
/** Ask for the Scene again from scratch, as a Play after its record's search is stale does. */
async function searchAgain(host: MemoryHost, item: typeof first, at: number) {
  const store = new ReleaseStore(host);
  await store.update(item.id, (r) => ({ ...r, checkedAt: 0 }));
  await runJob(host, item, at);
}

const asOffered = (sources: Source[]) => sources.map((s) => [s.release.nzbRef, s.release.fileIndex]);

describe("an incomplete verdict on a Usenet Pack's file (the prepare job)", () => {
  it("checks the Scene's own file: another Scene's file missing articles does not fail it", async () => {
    const { host, checks } = packHost([`${NZB}#1`]);
    await runJob(host, first, T);
    assert.deepEqual(asOffered(await offered(host, first, T + MIN)), [[NZB, 0]]);
    assert.deepEqual(checks().map((c) => (c.candidate as { fileIndex?: number }).fileIndex), [0], "the check names the file");
    assert.equal((await new ReleaseStore(host).get(first.id))!.releases[0]!.usenetOk, true, "known good: it starts at once");
  });

  it("puts the Scene's file aside for good, and leaves another Scene's file of the Pack as it is", async () => {
    const { host, lapse } = packHost();
    await runJob(host, first, T);
    assert.match(host.logs.at(-1)!, /1 Usenet release Ether found incomplete left out\./, "the live symptom");
    await runJob(host, second, T + 5 * MIN);
    assert.deepEqual(asOffered(await offered(host, second, T + 6 * MIN)), [[NZB, 1]], "the other Scene's file, checked good");
    lapse();
    await searchAgain(host, first, WELL_AFTER);
    assert.deepEqual(await offered(host, first, WELL_AFTER + MIN), [], "still put aside");
  });

  it("puts aside at most the Scene's file of the Pack, never the Pack's whole key", async () => {
    const { host } = packHost();
    await runJob(host, first, T);
    const putAside = (await new ReleaseStore(host).get(first.id))!.putAside;
    assert.equal(putAside?.has(pack, WELL_AFTER), false, "the whole Pack is put aside");
    assert.equal(putAside?.has({ ...pack, file: FILES[0]!.path, fileIndex: 0 }, WELL_AFTER), true, "the Scene's file, for good");
  });

  it("does not check the Scene's file again once put aside", async () => {
    const { host, checks } = packHost();
    await runJob(host, first, T);
    const before = checks().length;
    await searchAgain(host, first, T + 10 * MIN);
    assert.deepEqual(await offered(host, first, T + 12 * MIN), []);
    assert.equal(checks().length, before);
  });

  it("puts a Release of one file aside for good, as before", async () => {
    const { host, lapse } = packHost([ONE], (q) => (q.includes("Kate Kennedy") ? [{ ...single }] : []));
    await runJob(host, first, T);
    lapse();
    await searchAgain(host, first, T + 60 * MIN);
    assert.deepEqual(await offered(host, first, T + 70 * MIN), []);
  });

  it("a known Pack's file found incomplete gives way to the searches, and stays put aside", async () => {
    const { host, lapse, turnBad } = packHost([`${NZB}#1`]);
    lapse();
    // The first Scene's Play lists the Pack while it is good: the second Scene's job knows it.
    await runJob(host, first, T);
    turnBad();
    const steps = await runJob(host, second, T + 5 * MIN);
    assert.ok(steps.some((s) => /its file failed the Usenet check: searching the indexers instead/.test(s.progress ?? "")), "the known-Pack branch ran");
    assert.deepEqual(await offered(host, second, T + 10 * MIN), []);
    lapse();
    await searchAgain(host, second, WELL_AFTER);
    assert.deepEqual(await offered(host, second, WELL_AFTER + MIN), []);
    assert.deepEqual(asOffered(await offered(host, first, WELL_AFTER + MIN)), [[NZB, 0]], "the first Scene's file untouched");
  });
});

describe("an incomplete verdict on a file inside a Usenet Pack's archive set", () => {
  /** One RAR set holding both Scenes' files: one index, its volume's. */
  const ARCHIVE: ReleaseFile[] = [
    { index: 0, path: "Kate Kennedy Pack/kkp.part01.rar", size: 4e9, members: [{ path: FILES[0]!.path, size: 2e9, stored: true }, { path: FILES[1]!.path, size: 2e9, stored: true }] },
  ] as ReleaseFile[];

  it("is checked by its volume set's index, put aside for Ether's 30 minutes, then offered again", async () => {
    const { host, lapse, checks } = packHost([`${NZB}#0`], undefined, ARCHIVE);
    await runJob(host, first, T);
    const asked = checks().map((c) => c.candidate as { fileIndex?: number; file?: string });
    assert.ok(asked.length > 0 && asked.every((c) => c.fileIndex === 0 && c.file === undefined), "the volume's index, no member path");
    assert.deepEqual(await offered(host, first, T + MIN), []);
    lapse();
    await searchAgain(host, first, T + 60 * MIN);
    assert.deepEqual((await offered(host, first, T + 70 * MIN)).map((s) => s.release.fileIndex), [0]);
  });
});

describe("a playback failure of a Usenet Pack's file (resolve)", () => {
  /** Ether's id for a file of an NZB played by `nzbRef`: sha256 of the ref, then the file target's (`assignKindReleaseID`, b6a22ac22). */
  const fileTarget = `:file:${"0f".repeat(32)}`;
  const etherIds = { sha: `kind:${sha256Hex(NZB)}${fileTarget}`, mirror: `kind:ether-nzb:${NZB}${fileTarget}` };

  /** The Scene's file of the Pack handed to Ether, which then fails to play it. */
  async function served() {
    const ctx = packHost([`${NZB}#0`]);
    ctx.lapse();
    await runJob(ctx.host, first, T);
    assert.deepEqual((await offered(ctx.host, first, T + MIN)).map((s) => s.release.fileIndex), [0], "handed to Ether");
    ctx.turnBad();
    return ctx;
  }

  it("reads Ether's ids for an NZB named by its reference: the ether-nzb mirror, and the sha256 of the reference", () => {
    const held = [{ ...pack, file: FILES[0]!.path, fileIndex: 0 }];
    const request = (id: string) => ({ item: first, client: { exclude: [id] } });
    assert.deepEqual(failedReleaseKeys(request(etherIds.mirror)), [`n:${NZB}`]);
    assert.deepEqual(failedReleaseKeys(request(etherIds.sha), held), [`n:${NZB}`]);
    assert.deepEqual(failedReleaseKeys(request(`kind:${sha256Hex("another")}`), held), [], "an NZB the Scene was not handed");
  });

  for (const [name, id] of Object.entries(etherIds)) {
    it(`puts the Scene's file aside for good, and not the Pack (${name} id)`, async () => {
      const { host, lapse } = await served();
      await resolve(host, { item: first, client: { exclude: [id] } }, T + 2 * MIN);
      const putAside = (await new ReleaseStore(host).get(first.id))!.putAside;
      assert.equal(putAside?.has(pack, WELL_AFTER), false, "the whole Pack is put aside");
      lapse();
      await searchAgain(host, first, WELL_AFTER);
      assert.deepEqual(await offered(host, first, WELL_AFTER + MIN), []);
      await runJob(host, second, WELL_AFTER);
      assert.deepEqual(asOffered(await offered(host, second, WELL_AFTER + MIN)), [[NZB, 1]], "another Scene's file of it");
    });
  }

  it("puts each file aside for 30 minutes when the Scene holds several files of the failed NZB (decision 37)", async () => {
    const host = new MemoryHost();
    const files = FILES.map((f) => ({ ...pack, file: f.path, fileIndex: f.index, usenetOk: true, usenetCheckedAt: T }));
    await new ReleaseStore(host).update(first.id, () => ({ releases: files, checkedAt: T }));
    await resolve(host, { item: first, client: { exclude: [etherIds.mirror] } }, T + MIN);
    const putAside = (await new ReleaseStore(host).get(first.id))!.putAside!;
    assert.deepEqual(files.map((f) => putAside.has(f, T + 2 * MIN)), [true, true]);
    assert.deepEqual(files.map((f) => putAside.has(f, T + MIN + 30 * MIN + 1)), [false, false]);
  });

  it("puts each aside for good when Ether names as many failed files of the NZB as the Scene holds", async () => {
    const host = new MemoryHost();
    const files = FILES.map((f) => ({ ...pack, file: f.path, fileIndex: f.index, usenetOk: true, usenetCheckedAt: T }));
    await new ReleaseStore(host).update(first.id, () => ({ releases: files, checkedAt: T }));
    const other = `kind:ether-nzb:${NZB}:file:${"1e".repeat(32)}`;
    await resolve(host, { item: first, client: { exclude: [etherIds.mirror, other, other] } }, T + MIN);
    const putAside = (await new ReleaseStore(host).get(first.id))!.putAside!;
    assert.deepEqual(files.map((f) => putAside.has(f, WELL_AFTER)), [true, true]);
  });

  it("an NZB the Scene holds no Release of is put aside whole, but only until the lapse", async () => {
    const { host, lapse } = await served();
    // Asked again within its memory: the Releases handed over are put aside and the record emptied.
    await resolve(host, { item: first }, T + 2 * MIN);
    await resolve(host, { item: first, client: { exclude: [etherIds.mirror] } }, T + 3 * MIN);
    const putAside = (await new ReleaseStore(host).get(first.id))!.putAside;
    assert.equal(putAside?.has(pack, WELL_AFTER), false, "the whole Pack is put aside for good");
    assert.equal(putAside?.has(pack, T + 4 * MIN), true, "the whole NZB while Ether remembers it");
  });

  it("asked again within its memory, puts aside the Scene's file handed over for 30 minutes only: Ether named no file", async () => {
    const { host } = await served();
    assert.ok("pending" in ((await resolve(host, { item: first }, T + 2 * MIN)) as object), "Ether asked again: the Releases it was given failed");
    const putAside = (await new ReleaseStore(host).get(first.id))!.putAside;
    const file = { ...pack, file: FILES[0]!.path, fileIndex: 0 };
    assert.equal(putAside?.has(pack, WELL_AFTER), false, "the whole Pack is put aside");
    assert.equal(putAside?.has(file, T + 3 * MIN), true, "the Scene's file, now");
    assert.equal(putAside?.has(file, WELL_AFTER), false, "and not once Ether's memory lapses");
  });

  it("puts a torrent Pack aside whole for good when Ether names one of the Scene's two files of it", async () => {
    const host = new MemoryHost();
    const H = "ab".repeat(20);
    const files = FILES.map((f) => ({ title: "Kate.Kennedy.Mega.Pack.1080p", infoHash: H, cached: true, file: f.path, fileIndex: f.index }));
    await new ReleaseStore(host).update(first.id, () => ({ releases: files, checkedAt: T }));
    await resolve(host, { item: first, client: { exclude: [`kind:${H}:file:${"0f".repeat(32)}`] } }, T + MIN);
    const putAside = (await new ReleaseStore(host).get(first.id))!.putAside!;
    assert.equal(putAside.has({ title: "x", infoHash: H }, WELL_AFTER), true);
  });

  it("puts the Scene's one file of a failed NZB aside for 30 minutes when another file of it was put aside before: Ether may mean that one", async () => {
    const host = new MemoryHost();
    const [a, b] = FILES.map((f) => ({ ...pack, file: f.path, fileIndex: f.index, usenetOk: true, usenetCheckedAt: T }));
    // File A was handed over, then found the wrong length and replaced by file B (`applyVerdict`).
    await new ReleaseStore(host).update(first.id, () => ({ releases: [b!], checkedAt: T, putAside: PutAside.none.add(a!, "wrongLength", T) }));
    await resolve(host, { item: first, client: { exclude: [etherIds.mirror] } }, T + MIN);
    const putAside = (await new ReleaseStore(host).get(first.id))!.putAside!;
    assert.equal(putAside.has(b!, T + 2 * MIN), true);
    assert.equal(putAside.has(b!, WELL_AFTER), false);
  });
});

describe("the stream menu and a file put aside for a while", () => {
  it("leaves the file out until it lapses", async () => {
    const host = new MemoryHost();
    const file = { ...pack, file: FILES[0]!.path, fileIndex: 0, insideArchive: true, usenetOk: true, usenetCheckedAt: T };
    await new ReleaseStore(host).update(first.id, () => ({ releases: [file], checkedAt: T, putAside: PutAside.none.add(file, "incomplete", T) }));
    assert.deepEqual(await storedReleases(host, first.id, T + 10 * MIN), []);
    assert.equal((await storedReleases(host, first.id, T + 31 * MIN)).length, 1);
  });
});

describe("sha256Hex (the guest's sha256 of an NZB reference)", () => {
  it("agrees with Node's on references, other scripts and block edges", () => {
    for (const text of ["", "abc", NZB, `r1:${"ab".repeat(32)}`, "é漢😀".repeat(30), "x".repeat(55), "x".repeat(56), "x".repeat(64), "x".repeat(119)]) {
      assert.equal(sha256Hex(text), createHash("sha256").update(text, "utf8").digest("hex"), `${text.length} characters`);
    }
  });
});
