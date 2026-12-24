// Regression tests for local file scan infinite loops and Background work's 12h timeout (#98):
// - Every CALL_BUDGET_MS-bounded scan phase makes at least one unit of progress per call even when
//   loading state or skipping already-done items already used the 4 s budget.
// - takeFrames persists a cursor so later calls skip already-checked Local Scenes.
// - Stuck phash/md5 hash jobs are cancelled via folders.hashCancel after their timeout; slot
//   contention and probeForMoves rate_limited waits are bounded.
// - Background work exits cleanly after WORK_MAX_RUN_MS (10 h) so the 15-minute schedule restarts
//   it before Ether's 12 h ActionJobTotal limit.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { takeFrames } from "../src/local/frames.ts";
import { probeForMoves } from "../src/local/moves.ts";
import { localScanStep, readScanState, writeScanState } from "../src/local/scan.ts";
import { LocalFileStore } from "../src/local/store.ts";
import { fault, type FakeFile } from "../src/testing/fake-folders.ts";
import { md5 } from "../src/testing/digest.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { QUEUE } from "../src/work/chooser.ts";
import { workStep } from "../src/work/job.ts";
import type { Task } from "../src/work/task.ts";

const ROOT = "/Volumes/media/own";
const T0 = Date.parse("2026-12-21T00:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;

const video = (n: number, more: Partial<FakeFile> = {}): FakeFile => ({
  size: 700_000_000 + n,
  mtime: 1_732_000_000,
  md5: md5(new TextEncoder().encode(`clip-${n}`)),
  video: { durationSec: 1200, width: 1280, height: 720 },
  ...more,
});

function setup(files: Record<string, FakeFile>) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  (host as unknown as Record<string, unknown>).settings = { get: () => ({}) };
  let now = T0;
  const clock = { now: () => now, advance: (ms: number) => (now += ms) };
  host.fakeFolders.clock = clock.now;
  return { host, db: new FakeStashDB(), clock };
}

describe("every CALL_BUDGET_MS-bounded local scan phase makes progress per call", () => {
  it("lists at least one folder even when loading stored records exceeds 4 s", async () => {
    const ctx = setup({ "a.mp4": video(1) });
    const origList = ctx.host.kv.list.bind(ctx.host.kv);
    let slowed = false;
    ctx.host.kv.list = (prefix: string) => {
      if (prefix === "local/files/" && !slowed) {
        slowed = true;
        ctx.clock.advance(5_000);
      }
      return origList(prefix);
    };
    const step = await localScanStep(ctx.host, { stashdb: ctx.db, now: ctx.clock.now });
    assert.equal(step.done, false);
    const state = await readScanState(ctx.host);
    assert.equal(state.run!.folders.length, 0, "root folder listed despite budget already spent");
    assert.equal(state.run!.counts.listed, 1);
  });

  it("probeForMoves probes at least one candidate even when inTime() is already false", async () => {
    const ctx = setup({ "moved.mp4": video(1) });
    const probed = await probeForMoves(
      ctx.host,
      [{ root: ROOT, path: "moved.mp4", size: 700_000_001, mtime: 1_732_000_000 }],
      [{ root: ROOT, path: "old.mp4", size: 700_000_001, mtime: 1_732_000_000, state: "identified", sceneId: "s1", seenAt: T0, probe: { durationSec: 1200 }, fingerprints: { oshash: "0123456789abcdef" } }],
      new Set(),
      () => false,
    );
    assert.equal(probed, true);
    assert.equal(ctx.host.fakeFolders.probed.length, 1);
  });

  it("claims at least one queued file even when setup exceeds 4 s", async () => {
    const ctx = setup({ "a.mp4": video(1) });
    await writeScanState(ctx.host, {
      v: 2,
      run: {
        startedAt: T0,
        lastCallAt: T0,
        folders: [],
        settled: true,
        queue: [{ root: ROOT, path: "a.mp4", size: 700_000_001, mtime: 1_732_000_000, counted: true }],
        counts: { listed: 1, changed: 1, setAside: 0, identified: 0, unmatched: 0, retry: 0 },
        unlisted: [],
      },
    });
    const origGet = ctx.host.kv.get.bind(ctx.host.kv);
    let slowed = false;
    ctx.host.kv.get = (key: string) => {
      if (key === "local/scan" && !slowed) {
        slowed = true;
        ctx.clock.advance(5_000);
      }
      return origGet(key);
    };
    await localScanStep(ctx.host, { stashdb: ctx.db, now: ctx.clock.now });
    assert.equal(ctx.host.fakeFolders.probed.length, 1, "first queued file probed despite budget already spent");
  });

  it("takeFrames attempts at least one unframed scene when more() is false and advances its cursor", async () => {
    const ctx = setup({ "a.mp4": video(1), "b.mp4": video(2), "c.mp4": video(3) });
    const store = new LocalFileStore(ctx.host.kv);
    for (const [i, name] of ["a.mp4", "b.mp4", "c.mp4"].entries()) {
      await store.put({
        root: ROOT,
        path: name,
        size: 700_000_001 + i,
        mtime: 1_732_000_000,
        state: "unmatched",
        sceneId: `local-${md5(new TextEncoder().encode(`s-${i}`))}`,
        probe: { durationSec: 1200, width: 1280, height: 720 },
        seenAt: T0,
      });
    }
    const seen: string[] = [];
    const first = await takeFrames(ctx.host, () => false, async () => {}, { onCursor: (id) => seen.push(id) });
    assert.deepEqual(first, { wait: 0 });
    assert.equal(ctx.host.fakeFolders.frames.length, 1, "one frame taken even when more() started false");
    assert.equal(seen.length, 1);

    const cursor1 = seen.at(-1)!;
    const second = await takeFrames(ctx.host, () => false, async () => {}, { after: cursor1, onCursor: (id) => seen.push(id) });
    assert.deepEqual(second, { wait: 0 });
    assert.equal(ctx.host.fakeFolders.frames.length, 2, "next call advances past cursor");
    assert.notEqual(seen.at(-1), cursor1);

    const cursor2 = seen.at(-1)!;
    const third = await takeFrames(ctx.host, () => false, async () => {}, { after: cursor2, onCursor: (id) => seen.push(id) });
    assert.equal(third, null, "finishes after last scene");
    assert.equal(ctx.host.fakeFolders.frames.length, 3);
  });

  it("relook, reshape, and splitEarlierParts each process at least one item when setup exceeds 4 s", async () => {
    // Relook
    const ctxRelook = setup({ "a.mp4": video(1) });
    const storeR = new LocalFileStore(ctxRelook.host.kv);
    const localId = `local-${md5(new TextEncoder().encode("clip-1"))}`;
    await storeR.put({
      root: ROOT,
      path: "a.mp4",
      size: 700_000_001,
      mtime: 1_732_000_000,
      md5: md5(new TextEncoder().encode("clip-1")),
      state: "unmatched",
      sceneId: localId,
      probe: { durationSec: 1200, width: 1280, height: 720 },
      fingerprints: { oshash: "0123456789abcdef", phash: "fedcba9876543210" },
      seenAt: T0,
    });
    await writeScanState(ctxRelook.host, {
      v: 2,
      relookedAt: T0 - 10 * 86_400_000,
      run: {
        startedAt: T0,
        lastCallAt: T0,
        folders: [],
        settled: true,
        queue: [],
        relook: [localId],
        counts: { listed: 1, changed: 0, setAside: 0, identified: 0, unmatched: 0, retry: 0 },
        unlisted: [],
      },
    });
    const origGetR = ctxRelook.host.kv.get.bind(ctxRelook.host.kv);
    let slowedR = false;
    ctxRelook.host.kv.get = (key: string) => {
      if (key === "local/scan" && !slowedR) {
        slowedR = true;
        ctxRelook.clock.advance(5_000);
      }
      return origGetR(key);
    };
    await localScanStep(ctxRelook.host, { stashdb: ctxRelook.db, now: ctxRelook.clock.now });
    const afterRelook = await readScanState(ctxRelook.host);
    assert.equal(afterRelook.run?.relook, undefined, "relook processed its item despite budget spent");

    // Reshape
    const ctxReshape = setup({ "a.mp4": video(1) });
    const storeS = new LocalFileStore(ctxReshape.host.kv);
    await storeS.put({
      root: ROOT,
      path: "a.mp4",
      size: 700_000_001,
      mtime: 1_732_000_000,
      md5: md5(new TextEncoder().encode("clip-1")),
      state: "unmatched",
      sceneId: localId,
      probe: { durationSec: 1200, width: 1280, height: 720 },
      seenAt: T0,
    });
    await writeScanState(ctxReshape.host, {
      v: 2,
      last: { listed: 1, changed: 0, setAside: 0, identified: 0, unmatched: 1, retry: 0, startedAt: T0 - MIN, at: T0 - MIN },
      relookedAt: T0,
      run: {
        startedAt: T0,
        lastCallAt: T0,
        folders: [],
        settled: true,
        queue: [],
        reshaping: [localId],
        counts: { listed: 1, changed: 0, setAside: 0, identified: 0, unmatched: 0, retry: 0 },
        unlisted: [],
      },
    });
    const origGetS = ctxReshape.host.kv.get.bind(ctxReshape.host.kv);
    let slowedS = false;
    ctxReshape.host.kv.get = (key: string) => {
      if (key === "local/scan" && !slowedS) {
        slowedS = true;
        ctxReshape.clock.advance(5_000);
      }
      return origGetS(key);
    };
    await localScanStep(ctxReshape.host, { stashdb: ctxReshape.db, now: ctxReshape.clock.now });
    const afterReshape = await readScanState(ctxReshape.host);
    assert.equal(afterReshape.run?.reshaping, undefined, "reshape processed its item despite budget spent");

    // splitEarlierParts
    const ctxSplit = setup({});
    await writeScanState(ctxSplit.host, {
      v: 2,
      relookedAt: T0,
      run: {
        startedAt: T0,
        lastCallAt: T0,
        folders: [],
        settled: true,
        queue: [],
        splitting: ["00000000-0000-4000-8000-000000000001"],
        counts: { listed: 0, changed: 0, setAside: 0, identified: 0, unmatched: 0, retry: 0 },
        unlisted: [],
      },
    });
    const origGetP = ctxSplit.host.kv.get.bind(ctxSplit.host.kv);
    let slowedP = false;
    ctxSplit.host.kv.get = (key: string) => {
      if (key === "local/scan" && !slowedP) {
        slowedP = true;
        ctxSplit.clock.advance(5_000);
      }
      return origGetP(key);
    };
    await localScanStep(ctxSplit.host, { stashdb: ctxSplit.db, now: ctxSplit.clock.now });
    const afterSplit = await readScanState(ctxSplit.host);
    assert.equal(afterSplit.run?.splitting, undefined, "splitEarlierParts processed its item despite budget spent");
  });
});

describe("unbounded local scan waits are capped", () => {
  it("cancels a stuck phash job after 5 minutes, sets phash null, and finishes the scan", async () => {
    const ctx = setup({ "stuck.mp4": video(1) });
    const cancelled: string[] = [];
    ctx.host.folders!.hashStart = () => ({ id: "hash-stuck", state: "running", bytes: 0 });
    ctx.host.folders!.hashPoll = (id) => ({ id, state: "running", bytes: 0 });
    ctx.host.folders!.hashCancel = (id) => {
      cancelled.push(id);
      return { id, state: "canceled", bytes: 0 };
    };

    let done = false;
    for (let i = 0; i < 400; i++) {
      const step = await localScanStep(ctx.host, { stashdb: ctx.db, now: ctx.clock.now });
      if (step.done) {
        done = true;
        break;
      }
      ctx.clock.advance(Math.max(step.continueInMs ?? 0, 1000));
    }
    assert.equal(done, true, "scan finishes after cancelling stuck phash job");
    // Once for phash (5 min), then once for md5 when the unmatched file becomes a Local Scene (5 min).
    assert.deepEqual(cancelled, ["hash-stuck", "hash-stuck"]);
    assert.equal((await readScanState(ctx.host)).last?.retry, 1);
  });

  it("cancels a stalled md5 job with no byte progress after 5 minutes and finishes the scan", async () => {
    const ctx = setup({ "tiny.mp4": { size: 1024, mtime: 1_732_000_000, video: { durationSec: 10, width: 640, height: 360 } } });
    const cancelled: string[] = [];
    ctx.host.folders!.hashStart = () => ({ id: "hash-md5", state: "running", bytes: 100 });
    ctx.host.folders!.hashPoll = (id) => ({ id, state: "running", bytes: 100 });
    ctx.host.folders!.hashCancel = (id) => {
      cancelled.push(id);
      return { id, state: "canceled", bytes: 100 };
    };

    let done = false;
    for (let i = 0; i < 300; i++) {
      const step = await localScanStep(ctx.host, { stashdb: ctx.db, now: ctx.clock.now });
      if (step.done) {
        done = true;
        break;
      }
      ctx.clock.advance(Math.max(step.continueInMs ?? 0, 1000));
    }
    assert.equal(done, true, "scan finishes after cancelling stalled md5 job");
    assert.deepEqual(cancelled, ["hash-md5"]);
    assert.equal((await readScanState(ctx.host)).last?.retry, 1);
  });

  it("gives up waiting for a busy hash job slot after 10 minutes instead of polling forever", async () => {
    const ctx = setup({ "slot.mp4": video(1) });
    ctx.host.folders!.hashStart = () => {
      throw new Error("folders.hash: global job limit reached; retry later");
    };

    let done = false;
    for (let i = 0; i < 700; i++) {
      const step = await localScanStep(ctx.host, { stashdb: ctx.db, now: ctx.clock.now });
      if (step.done) {
        done = true;
        break;
      }
      ctx.clock.advance(Math.max(step.continueInMs ?? 0, 1000));
    }
    assert.equal(done, true, "scan finishes after hash slot timeout");
    assert.equal((await readScanState(ctx.host)).last?.retry, 1);
  });

  it("stops waiting on probeForMoves rate_limited after MAX_PROBE_RATE_WAITS tries", async () => {
    const ctx = setup({ "moved.mp4": video(1) });
    const store = new LocalFileStore(ctx.host.kv);
    await store.put({
      root: ROOT,
      path: "old.mp4",
      size: 700_000_001,
      mtime: 1_732_000_000,
      state: "identified",
      sceneId: "00000000-0000-4000-8000-000000000001",
      probe: { durationSec: 1200 },
      fingerprints: { oshash: "0123456789abcdef" },
      seenAt: T0,
    });
    let probes = 0;
    ctx.host.media!.probe = () => {
      probes++;
      throw fault("rate_limited", "probe limit reached");
    };

    let done = false;
    for (let i = 0; i < 20; i++) {
      const step = await localScanStep(ctx.host, { stashdb: ctx.db, now: ctx.clock.now });
      if (step.done) {
        done = true;
        break;
      }
      ctx.clock.advance(Math.max(step.continueInMs ?? 0, 1000));
    }
    assert.equal(done, true, "scan does not wait forever on probeForMoves rate_limited");
    assert.equal(probes, 4, "1 initial attempt plus MAX_PROBE_RATE_WAITS (3) retries");
  });
});

describe("Background work exits cleanly before Ether's 12h job limit", () => {
  it("ends a run after WORK_MAX_RUN_MS (10 h) when idle-waiting on dueAt", async () => {
    const host = new MemoryHost();
    let now = T0;
    const clock = () => now;
    const tasks: Task[] = [
      {
        id: "recheck",
        name: "Recheck",
        does: "",
        periodMs: 15 * MIN,
        runNow: async () => true,
        wanted: async () => null,
        nextDueAt: async (_h, t) => t + 10 * MIN,
        step: async () => ({ done: true, progress: "ok" }),
      },
    ];
    const first = await workStep(host, {}, clock, tasks);
    assert.equal(first.done, false);
    now = T0 + 10 * HOUR + MIN;
    const ended = await workStep(host, { continuation: first.continuation }, clock, tasks);
    assert.equal(ended.done, true, "idle wait ends cleanly after 10 h");
  });

  it("ends a run after WORK_MAX_RUN_MS (10 h) after stepping a task that still has work", async () => {
    const host = new MemoryHost();
    let now = T0;
    const clock = () => now;
    let remaining = 100;
    const tasks: Task[] = [
      {
        id: "queue",
        name: "Long queue",
        does: "",
        periodMs: 15 * MIN,
        runNow: async () => true,
        wanted: async () => (remaining > 0 ? QUEUE : null),
        step: async () => {
          remaining--;
          return { done: remaining === 0, progress: `${remaining} left` };
        },
      },
    ];
    const first = await workStep(host, {}, clock, tasks);
    assert.equal(first.done, false);
    now = T0 + 10 * HOUR + MIN;
    const ended = await workStep(host, { continuation: first.continuation }, clock, tasks);
    assert.equal(ended.done, true, "active queue ends cleanly after 10 h so schedule restarts it");
    assert.ok(remaining > 0, "work remains for the next run");
  });
});
