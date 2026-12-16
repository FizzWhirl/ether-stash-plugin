// A Usenet Release's running time read with its availability check (Ether v0.3.28, #926): the
// prepare job asks `usenet_check` with `probe: true`, and a Release of the wrong length is put
// aside before anyone presses Play, as a torrent's is (`length-check.ts`).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { resolve, type PrepareStep } from "../src/playback/resolve.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { CheckLedger, USENET_CHECKS_KEPT_PER_MINUTE } from "../src/playback/usenet.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { MemoryHost, type FakeSourcesOptions } from "../src/testing/memory-host.ts";

const realScenes = JSON.parse(
  await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8"),
).data.queryScenes.scenes as StashScene[];

const T = 1_800_000_000_000;
/** The Scene's length: 1800 s, so a file within 36 s of it fits (`lengthTolerance`). */
const SCENE_SEC = 1800;
const own = sceneToItem({
  ...realScenes[0]!, id: "a3f0c2d4-0000-4000-8000-000000000026", title: "Corrupting Abstinence", release_date: "2026-11-17", code: null, duration: SCENE_SEC,
  studio: { id: "s1", name: "Brazzers Exxtra", parent: null },
  performers: [{ as: null, performer: { id: "p1", name: "Nomi Carter", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
} as StashScene, false);
const name = (p: string) => `BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX ${p} MP4-WRB`;
const TRAILER: Candidate = { title: name("2160p"), nzbRef: "https://nzb/trailer", indexer: "nzbgeek", score: 10 };
const RIGHT: Candidate = { title: name("WEB"), nzbRef: "https://nzb/right", indexer: "nzbgeek", score: 5 };
const NOFACTS: Candidate = { title: name("720p"), nzbRef: "https://nzb/nofacts", indexer: "nzbgeek", score: 1 };
const RIGHT_FACTS = { durationSec: SCENE_SEC - 20, container: "mp4", width: 1920, height: 1080, sizeBytes: 1_600_000_000 };
const TRAILER_FACTS = { durationSec: 95, container: "mp4", width: 3840, height: 2160, sizeBytes: 90_000_000 };

const usenetCalls = (calls: Array<Record<string, unknown>>) => calls.filter((c) => c.kind === "usenet_check");

function hostWith(found: Candidate[], usenet: NonNullable<FakeSourcesOptions["usenet"]>) {
  const calls: Array<Record<string, unknown>> = [];
  const search = () => found.map((c) => ({ ...c })) as unknown as Array<Record<string, unknown>>;
  return { host: new MemoryHost({ sources: { calls, search, usenet } }), calls };
}

/** Call the job as Ether does until it is done. */
async function runJob(host: MemoryHost, start = T, item = own, clock?: { now: number }) {
  const steps: PrepareStep[] = [];
  let now = start;
  while (!steps.at(-1)?.done) {
    if (steps.length > 30) throw new Error("the job never finished");
    if (clock) clock.now = now;
    steps.push(await prepare(host, { item }, now));
    now += steps.at(-1)!.continueInMs ?? 1000;
  }
  return now;
}

describe("a Usenet Release's running time, read with its availability check (#926)", () => {
  it("asks each check with probe: true, and a Release of the right length keeps its facts", async () => {
    const { host, calls } = hostWith([RIGHT], { probe: { [RIGHT.nzbRef!]: RIGHT_FACTS } });
    await runJob(host);
    assert.ok(usenetCalls(calls).length > 0 && usenetCalls(calls).every((c) => c.probe === true));
    const record = await new ReleaseStore(host).get(own.id);
    const kept = record!.releases[0]!;
    assert.equal(kept.nzbRef, RIGHT.nzbRef);
    assert.equal(kept.usenetOk, true);
    assert.deepEqual(kept.probe, { container: "mp4", width: 1920, height: 1080, sizeBytes: 1_600_000_000 });
    assert.equal(kept.resolution, 1080, "its height places it for the away-from-home cap");
  });

  it("puts aside a Release of the wrong length, and a later search does not offer it again", async () => {
    const { host, calls } = hostWith([TRAILER, RIGHT], { probe: { [TRAILER.nzbRef!]: TRAILER_FACTS, [RIGHT.nzbRef!]: RIGHT_FACTS } });
    await runJob(host);
    const store = new ReleaseStore(host);
    const record = await store.get(own.id);
    assert.deepEqual(record!.releases.map((c) => c.nzbRef), [RIGHT.nzbRef]);
    assert.ok(record!.putAside!.has(TRAILER, Number.MAX_SAFE_INTEGER), "for good");
    assert.match(host.logs.at(-1)!, /1 Usenet release of the wrong length left out\./);
    assert.doesNotMatch(host.logs.at(-1)!, /found incomplete/);

    // Searched again (the record's search is old): the trailer is skipped, not checked again.
    await store.update(own.id, () => ({ ...record!, checkedAt: 0 }));
    const before = usenetCalls(calls).length;
    await runJob(host, T + 3_600_000);
    const again = await store.get(own.id);
    assert.deepEqual(again!.releases.map((c) => c.nzbRef), [RIGHT.nzbRef]);
    assert.ok(usenetCalls(calls).slice(before).every((c) => (c.candidate as Candidate).nzbRef !== TRAILER.nzbRef));
  });

  it("keeps a Release whose check passed with no running time, as the check gave it", async () => {
    const { host } = hostWith([NOFACTS], {});
    await runJob(host);
    const kept = (await new ReleaseStore(host).get(own.id))!.releases;
    assert.deepEqual(kept.map((c) => [c.nzbRef, c.usenetOk, c.probe]), [[NOFACTS.nzbRef, true, undefined]]);
  });

  it("marks a Scene not Available when its only Release that plays now is the wrong length", async () => {
    const { host } = hostWith([TRAILER], { probe: { [TRAILER.nzbRef!]: TRAILER_FACTS } });
    const available = { ...own, fields: { ...own.fields, availability: "yes" } };
    await host.kinds!.upsert("scene", [available]);
    await runJob(host, T, available);
    assert.deepEqual((await new ReleaseStore(host).get(own.id))!.releases, []);
    const stored = host.storedItems("scene").find((i) => i.id === own.id);
    assert.equal((stored?.fields as { availability?: string }).availability, "no");
  });

  it("checks the whole NZB and a file inside its archive set apart, when a Play's search and its Pack step bring both (decision 34)", async () => {
    // One NZB, found twice: whole by the Scene's own search (its name Matches, and says it is a
    // Pack), and by the Pack step with the Scene's file chosen inside its RAR set, which no probe
    // can read (`probedQuery`). Each verdict is its own: the whole NZB's, and the volume set's.
    const PACK: Candidate = { title: name("Complete"), nzbRef: "https://nzb/pack", indexer: "nzbgeek", score: 5 };
    const inSet = { index: 0, path: "BrazzersExxtra.26.11.17.Nomi.Carter.Corrupting.Abstinence.mkv", size: 1e9, stored: true };
    const calls: Array<Record<string, unknown>> = [];
    const nzbFiles = { [PACK.nzbRef!]: [{ index: 0, path: "set.part01.rar", size: 1e9, members: [inSet] }] };
    const host = new MemoryHost({ sources: { calls, search: () => [{ ...PACK }] as unknown as Array<Record<string, unknown>>, nzbFiles, usenet: { probe: { [PACK.nzbRef!]: RIGHT_FACTS } } } });
    await runJob(host);
    const checked = usenetCalls(calls).map((c) => [c.probe ?? false, (c.candidate as Candidate).fileIndex, (c.candidate as Candidate).file]);
    assert.deepEqual(checked.sort(), [[false, 0, undefined], [true, undefined, undefined]], "the volume set unprobed, the whole NZB probed");
    const kept = (await new ReleaseStore(host).get(own.id))!.releases;
    assert.deepEqual(kept.map((c) => [c.file ?? null, c.usenetOk, c.probe?.height]), [[inSet.path, true, undefined], [null, true, 1080]], "both good; the facts on the one probed");
  });

  it("keeps checking the whole NZB when the check of a file inside its archive set fails", async () => {
    const PACK: Candidate = { title: name("Complete"), nzbRef: "https://nzb/pack", indexer: "nzbgeek", score: 5 };
    const inSet = { index: 0, path: "BrazzersExxtra.26.11.17.Nomi.Carter.Corrupting.Abstinence.mkv", size: 1e9, stored: true };
    const calls: Array<Record<string, unknown>> = [];
    const nzbFiles = { [PACK.nzbRef!]: [{ index: 0, path: "set.part01.rar", size: 1e9, members: [inSet] }, { index: 1, path: "BrazzersExxtra.26.11.10.Another.Scene.mp4", size: 1e9 }] };
    const usenet = { probe: { [PACK.nzbRef!]: RIGHT_FACTS }, fail: [`${PACK.nzbRef!}#0`] };
    const host = new MemoryHost({ sources: { calls, search: () => [{ ...PACK }] as unknown as Array<Record<string, unknown>>, nzbFiles, usenet } });
    await runJob(host);
    const kept = (await new ReleaseStore(host).get(own.id))!.releases;
    assert.equal(kept.find((c) => !c.file)?.usenetOk, true, "the whole NZB checked good");
  });

  it("stops checking for the job when a Pack that is one archive set has no other file to ask (decision 45)", async () => {
    const PACK: Candidate = { title: name("Complete"), nzbRef: "https://nzb/pack", indexer: "nzbgeek", score: 5 };
    const inSet = { index: 0, path: "BrazzersExxtra.26.11.17.Nomi.Carter.Corrupting.Abstinence.mkv", size: 1e9, stored: true };
    const calls: Array<Record<string, unknown>> = [];
    const nzbFiles = { [PACK.nzbRef!]: [{ index: 0, path: "set.part01.rar", size: 1e9, members: [inSet] }] };
    const usenet = { probe: { [PACK.nzbRef!]: RIGHT_FACTS }, fail: [`${PACK.nzbRef!}#0`] };
    const host = new MemoryHost({ sources: { calls, search: () => [{ ...PACK }] as unknown as Array<Record<string, unknown>>, nzbFiles, usenet } });
    await runJob(host);
    assert.equal(usenetCalls(calls).some((c) => (c.candidate as Candidate).fileIndex === undefined && c.probe !== true), false, "never the whole NZB to tell them apart");
    const record = (await new ReleaseStore(host).get(own.id))!;
    assert.equal(record.putAside?.has({ ...PACK, file: inSet.path, fileIndex: 0, insideArchive: true } as Candidate, T) ?? false, false, "that file not put aside");
  });

  describe("a check naming a file Ether cannot find: the same \"not available yet\" as Usenet not serving", () => {
    const PACK: Candidate = { title: name("Complete"), nzbRef: "https://nzb/pack", indexer: "nzbgeek", score: 20 };
    const loose = { index: 0, path: "BrazzersExxtra.26.11.17.Nomi.Carter.Corrupting.Abstinence.mp4", size: 1e9 };
    // Another Scene's file of the same Pack: what Ether is asked about to tell the two apart.
    const other = { index: 1, path: "BrazzersExxtra.26.11.10.Another.Scene.mp4", size: 1e9 };
    const whole = (c: Record<string, unknown>) => (c.candidate as Candidate).nzbRef === PACK.nzbRef && (c.candidate as Candidate).fileIndex === undefined;
    function packHost(usenet: NonNullable<FakeSourcesOptions["usenet"]>, files = [loose, other]) {
      const calls: Array<Record<string, unknown>> = [];
      const search = () => [{ ...PACK }, { ...RIGHT }] as unknown as Array<Record<string, unknown>>;
      return { host: new MemoryHost({ sources: { calls, search, nzbFiles: { [PACK.nzbRef!]: files }, usenet } }), calls };
    }

    it("puts that file aside for 30 minutes when Ether checks another file of its Pack, and checks the job's other NZBs (decision 44)", async () => {
      const { host, calls } = packHost({ probe: { [RIGHT.nzbRef!]: RIGHT_FACTS, [`${PACK.nzbRef!}#0`]: RIGHT_FACTS }, fail: [`${PACK.nzbRef!}#0`] });
      const end = await runJob(host);
      const record = (await new ReleaseStore(host).get(own.id))!;
      assert.equal(record.releases.find((c) => c.nzbRef === RIGHT.nzbRef)?.usenetOk, true, "the other NZB checked");
      assert.equal(record.releases.some((c) => c.file === loose.path), false, "the file not offered");
      const file = { ...PACK, file: loose.path, fileIndex: 0 } as Candidate;
      assert.equal(record.putAside!.has(file, end), true, "put aside now");
      assert.equal(record.putAside!.has(file, end + 31 * 60_000), false, "and checked afresh after Ether's good whole verdict lapses");
      assert.equal(usenetCalls(calls).filter((c) => (c.candidate as Candidate).fileIndex === 0).length, 1, "that file asked once");
      assert.doesNotMatch(host.logs.join("\n"), /incomplete left out/, "not counted as incomplete");
      assert.equal(usenetCalls(calls).filter((c) => (c.candidate as Candidate).fileIndex === other.index).length, 1, "the Pack's other file asked");
      // The Pack's own whole Release is checked as itself, probed; never asked unprobed to tell a file's answer apart.
      assert.equal(usenetCalls(calls).some((c) => whole(c) && c.probe !== true), false, "never the whole NZB to tell them apart: its good verdict would answer every file's check for 15 minutes");
    });

    it("stops checking for the job when the Pack has no other file to ask (decision 33)", async () => {
      const { host, calls } = packHost({ probe: { [RIGHT.nzbRef!]: RIGHT_FACTS }, fail: [`${PACK.nzbRef!}#0`] }, [loose]);
      await runJob(host);
      assert.equal(usenetCalls(calls).some((c) => whole(c) && c.probe !== true), false, "not the whole NZB");
      const record = (await new ReleaseStore(host).get(own.id))!;
      assert.equal(record.putAside?.has({ ...PACK, file: loose.path, fileIndex: 0 } as Candidate, T) ?? false, false, "that file not put aside");
    });

    it("waits and asks again when the other file's check meets Ether's 20 a minute, not stopping the job's checks", async () => {
      const clock = { now: T };
      const { host, calls } = packHost({ probe: { [RIGHT.nzbRef!]: RIGHT_FACTS }, fail: [`${PACK.nzbRef!}#0`], perMinute: 2, minute: () => clock.now });
      // Another check this minute: the file's check is Ether's second, the other file's the one past its limit.
      await host.sources!.resolve({ kind: "usenet_check", candidate: { nzbRef: "https://nzb/elsewhere" } });
      const end = await runJob(host, T, own, clock);
      const asked = usenetCalls(calls).map((c) => (c.candidate as Candidate).fileIndex);
      assert.ok(asked.filter((i) => i === 1).length > 1, "the other file asked again after the wait");
      const record = (await new ReleaseStore(host).get(own.id))!;
      assert.equal(record.putAside?.has({ ...PACK, file: loose.path, fileIndex: 0 } as Candidate, end), true, "that file put aside once Ether answered");
    });

    it("leaves that file unchecked, not the job's checks, when the other file's own check fails", async () => {
      const { host } = packHost({ probe: { [RIGHT.nzbRef!]: RIGHT_FACTS }, fail: [`${PACK.nzbRef!}#0`], unreachable: [`${PACK.nzbRef!}#1`] });
      await runJob(host);
      const record = (await new ReleaseStore(host).get(own.id))!;
      assert.equal(record.releases.find((c) => c.nzbRef === RIGHT.nzbRef)?.usenetOk, true, "the other NZB checked");
      assert.equal(record.putAside?.has({ ...PACK, file: loose.path, fileIndex: 0 } as Candidate, T) ?? false, false, "that file not put aside");
    });

    it("stops checking for the job when the Pack's other file is not available either (decision 33)", async () => {
      const { host, calls } = packHost({ off: true });
      await runJob(host);
      assert.deepEqual(usenetCalls(calls).map((c) => (c.candidate as Candidate).fileIndex ?? "whole"), [0, 1], "the file, then the Pack's other file, then no more");
      const kept = (await new ReleaseStore(host).get(own.id))!.releases;
      assert.equal(kept.find((c) => c.nzbRef === RIGHT.nzbRef)?.usenetOk, undefined, "the other NZB left as it was");
    });
  });

  it("starts over a stored run this build cannot read, and the job finishes", async () => {
    const { host } = hostWith([RIGHT], { probe: { [RIGHT.nzbRef!]: RIGHT_FACTS } });
    // A run stored mid-check whose check has no counts (`leftOut`). Written raw: no store call
    // writes this shape (`PackRunStore.get` refuses it).
    const old = {
      leads: [], queries: [], tried: [], searches: 1, startedAt: T - 5_000, touchedAt: T - 1_000, releases: [], ownSearches: 1, phase: "check",
      stats: { seen: 0, packs: 0, uncached: 0, noLink: 0, listings: 0 },
      check: { releases: [{ ...TRAILER }], putAside: [], searches: 1, note: "", inPack: false, rounds: 0 },
    };
    await host.kv.put(`pack-runs/${own.id}`, JSON.stringify(old));
    await runJob(host);
    assert.deepEqual((await new ReleaseStore(host).get(own.id))!.releases.map((c) => c.nzbRef), [RIGHT.nzbRef]);
  });

  it("counts a probed check once against Ether's 20 a minute: the probe is part of the call", async () => {
    const { host, calls } = hostWith([RIGHT], { probe: { [RIGHT.nzbRef!]: RIGHT_FACTS }, perMinute: 1 });
    await new CheckLedger(host.kv).record(T - 10_000, USENET_CHECKS_KEPT_PER_MINUTE - 1);
    await runJob(host);
    assert.equal(usenetCalls(calls).length, 1, "one call, within Ether's limit");
    assert.equal((await new ReleaseStore(host).get(own.id))!.releases[0]!.usenetOk, true);
  });
});

describe("a verdict on an NZB the Scene's stored record does not hold (play-tiers decision 19)", () => {
  // The recent-release feed's NZB, never checked, stored before Prepared ahead's job: the job's
  // hand-over leaves a record that plays alone (`handOver`), so what its checks find is not in it.
  const FEED: Candidate = { title: name("1080p"), nzbRef: "https://nzb/feed", indexer: "nzbgeek", score: 3 };
  const BROKEN: Candidate = { title: name("720p"), nzbRef: "https://nzb/broken", indexer: "nzbgeek", score: 8 };

  async function withFeedRecord(found: Candidate[], usenet: NonNullable<FakeSourcesOptions["usenet"]>) {
    const { host, calls } = hostWith(found, usenet);
    await new ReleaseStore(host).update(own.id, () => ({ releases: [{ ...FEED }], checkedAt: T - 86_400_000 }));
    return { host, calls };
  }

  it("puts aside one found incomplete, for good", async () => {
    const { host } = await withFeedRecord([BROKEN], { bad: [BROKEN.nzbRef!] });
    await runJob(host);
    const record = await new ReleaseStore(host).get(own.id);
    assert.ok(record!.putAside?.has(BROKEN, Number.MAX_SAFE_INTEGER), "put aside in the record");
    assert.match(host.logs.at(-1)!, /1 Usenet release Ether found incomplete left out\./, "counted once");
  });

  it("puts aside one of the wrong length, for good, and adds nothing to the Releases", async () => {
    const { host } = await withFeedRecord([TRAILER], { probe: { [TRAILER.nzbRef!]: TRAILER_FACTS } });
    await runJob(host);
    const record = await new ReleaseStore(host).get(own.id);
    assert.ok(record!.putAside?.has(TRAILER, Number.MAX_SAFE_INTEGER), "put aside in the record");
    assert.ok(!record!.releases.some((c) => c.nzbRef === TRAILER.nzbRef));
    assert.match(host.logs.at(-1)!, /1 Usenet release of the wrong length left out\./, "counted once");
  });
});
