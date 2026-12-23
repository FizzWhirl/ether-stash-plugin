// What a folder scan saves (#130): a call while a file's hash job runs saves the next few files, not
// every file still waiting, so a first scan's writes grow with its files and not with their square.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { localScanCountRows } from "../src/local/page.ts";
import { localScanStep, readScanState, writeScanState, type Queued } from "../src/local/scan.ts";
import { LocalFileStore } from "../src/local/store.ts";
import { type FakeFile } from "../src/testing/fake-folders.ts";
import { md5 } from "../src/testing/digest.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const ROOT = "/Volumes/media/own";
const T0 = Date.parse("2026-12-21T00:00:00Z");
const MTIME = 1_732_000_000;

const video = (n: number): FakeFile => ({
  size: 700_000_000 + n,
  mtime: MTIME,
  md5: md5(new TextEncoder().encode(`clip-${n}`)),
  video: { durationSec: 1200 + n, width: 1280, height: 720 },
});
const nameOf = (n: number) => `Some Studio/a-clip-with-a-longish-name-${String(n).padStart(4, "0")}.mp4`;

/** A library of `files` new videos; each call takes 3 s, and each hash job is polled a few times. */
function library(files: number) {
  const tree: Record<string, FakeFile> = {};
  for (let i = 0; i < files; i++) tree[nameOf(i)] = video(i);
  const host = new MemoryHost({ folders: { [ROOT]: tree } });
  (host as unknown as Record<string, unknown>).settings = { get: () => ({}) };
  host.fakeFolders.hashPolls = 4;
  let now = T0;
  host.fakeFolders.clock = () => now;
  const saved = { bytes: 0 };
  const put = host.kv.put.bind(host.kv);
  host.kv.put = (key, value) => {
    if (key.startsWith("local/scan")) saved.bytes += value.length;
    return put(key, value);
  };
  const db = new FakeStashDB();
  const step = async () => {
    now += 3_000;
    return localScanStep(host, { stashdb: db, now: () => now });
  };
  const finish = async () => {
    for (let i = 0; i < files * 40 + 50; i++) if ((await step()).done) return;
    throw new Error("the scan did not finish");
  };
  return { host, saved, step, finish };
}

const recorded = async (host: MemoryHost) => (await new LocalFileStore(host.kv).all()).map((r) => r.path).sort();
const allNames = (files: number) => Array.from({ length: files }, (_, i) => nameOf(i)).sort();
/** The hash job in hand over, as Ether's ends by itself or with Ether; the fake's runs only as it is polled. */
const endHashJobs = (host: MemoryHost) => (host.fakeFolders as unknown as { jobs: Map<string, unknown> }).jobs.clear();
const parkedKeys = async (host: MemoryHost) => (await host.kv.list("local/scan-")).length;

describe("what a folder scan saves", () => {
  it("grows with the files, not with their square, and every file is read", async () => {
    const small = library(100);
    await small.finish();
    const large = library(400);
    await large.finish();
    assert.deepEqual(await recorded(large.host), allNames(400));
    const each = [small.saved.bytes / 100, large.saved.bytes / 400];
    assert.ok(each[1]! < each[0]! * 1.5, `saved a file: ${each.map(Math.round).join(" and then ")} bytes`);
    // The next scan finds nothing new, and clears what the first left.
    await large.finish();
    assert.equal(await parkedKeys(large.host), 0, "nothing of the waiting files is left behind");
  });

  it("a scan stopped at any storage write loses no file", async () => {
    const files = 120;
    for (let stop = 1; ; stop += 7) {
      const w = library(files);
      const { put, delete: del } = { put: w.host.kv.put.bind(w.host.kv), delete: w.host.kv.delete.bind(w.host.kv) };
      let writes = 0;
      const stopped = (key: string) => {
        if (!key.startsWith("local/scan") || ++writes !== stop) return false;
        endHashJobs(w.host);
        return true;
      };
      w.host.kv.put = (key, value) => {
        if (stopped(key)) throw new Error("Ether stopped");
        return put(key, value);
      };
      w.host.kv.delete = (key) => {
        if (stopped(key)) throw new Error("Ether stopped");
        return del(key);
      };
      let done = false;
      for (let i = 0; i < files * 40 && !done; i++) done = await w.step().then((s) => s.done, () => false);
      // The file whose hash job was in hand may wait for the next scan; no other does.
      assert.ok(done && (await recorded(w.host)).length >= files - 1, `stopped at write ${stop}`);
      if (writes < stop) break;
      if (stop > 60) stop += 60;
    }
  });

  it("a failed read of waiting files is tried again, not passed over", async () => {
    const w = library(120);
    const get = w.host.kv.get.bind(w.host.kv);
    let failed = 0;
    w.host.kv.get = (key) => {
      if (key.startsWith("local/scan-") && failed++ === 0) throw new Error("storage busy");
      return get(key);
    };
    let done = false;
    for (let i = 0; i < 5000 && !done; i++) done = await w.step().then((s) => s.done, () => false);
    assert.ok(failed > 1);
    assert.deepEqual(await recorded(w.host), allNames(120));
  });

  it("a page's button writing back the state it read before loses no file", async () => {
    const w = library(160);
    const waiting = async () => (await readScanState(w.host)).run?.queueParked?.next;
    while ((await waiting()) !== 0) await w.step();
    const before = await readScanState(w.host);
    while ((await waiting()) === 0) await w.step();
    await writeScanState(w.host, before);
    endHashJobs(w.host);
    await w.finish();
    assert.deepEqual(await recorded(w.host), allNames(160));
  });

  it("the Diagnostics page counts every file still waiting", async () => {
    const w = library(200);
    while (!(await readScanState(w.host)).run?.settled) await w.step();
    await w.step();
    const left = (await localScanCountRows(w.host)).map((r) => r.value).join(" ");
    const known = (await recorded(w.host)).length;
    assert.match(left, new RegExp(`\\b${200 - known}\\b`));
  });

  it("carries on a scan an earlier version left under way with every file in its state", async () => {
    const w = library(150);
    const queue: Queued[] = Array.from({ length: 150 }, (_, i) => ({ root: ROOT, path: nameOf(i), size: 700_000_000 + i, mtime: MTIME, counted: true }));
    await writeScanState(w.host, {
      v: 2,
      run: { startedAt: T0, lastCallAt: T0, folders: [], settled: true, queue, counts: { listed: 150, changed: 150, setAside: 0, identified: 0, unmatched: 0, retry: 0 }, unlisted: [] },
    });
    await w.step();
    assert.ok((await w.host.kv.get("local/scan"))!.length < 15_000, "the state holds the next few files alone");
    await w.finish();
    assert.deepEqual(await recorded(w.host), allNames(150));
  });
});
