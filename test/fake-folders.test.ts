// The folders fake answers as Ether 0.3.24 documents its folder calls (`docs/plugin-kinds.md` at
// `integration/0324`, "Listing picked folders" and "File identification and frame extraction"), so
// tests built on it (scans, fingerprints, pictures) can trust it. Driven through `host.folders` as
// the plugin calls it, with expected values from those docs.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { FolderEntry } from "../src/host.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const ROOT = "/Volumes/media/scenes";
const MIB = 1024 * 1024;
const video = (durationSec = 1800, size = 900 * MIB) => ({ size, mtime: 1_732_000_000, video: { durationSec } });

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return "no error";
};

describe("folders.roots (v0.3.25, #883)", () => {
  it("answers the folders picked, [] with none, and a folder no longer picked is refused", async () => {
    const host = new MemoryHost({ folders: { [ROOT]: { "a.mp4": video() }, "/mnt/share": {} } });
    assert.deepEqual(await host.folders.roots(), [ROOT, "/mnt/share"]);
    host.fakeFolders.picked = ["/mnt/share"];
    assert.deepEqual(await host.folders.roots(), ["/mnt/share"]);
    assert.equal(code(() => host.folders.list(ROOT, "")), "forbidden");
    host.fakeFolders.picked = [];
    assert.deepEqual(await host.folders.roots(), []);
  });

  it("is refused on client routes", () => {
    const host = new MemoryHost({ folders: { [ROOT]: {} } });
    host.fakeFolders.route = "/ether/view/local-library";
    assert.equal(code(() => host.folders.roots()), "forbidden");
  });
});

describe("folders.list pages", () => {
  it("sorts by name, pages with nextCursor until it is empty, and says truncated while more follow", async () => {
    const host = new MemoryHost({ folders: { [ROOT]: { "b.mp4": video(), "a.mp4": video(), "sub/x.mp4": video(), "C.mp4": video() } } });
    host.fakeFolders.pageLimit = 2;
    const first = await host.folders.list(ROOT, "");
    assert.deepEqual(first.entries.map((e: FolderEntry) => e.name), ["C.mp4", "a.mp4"], "UTF-8 byte order: capitals first");
    assert.equal(first.truncated, true);
    assert.equal(first.nextCursor, "a.mp4");
    const second = await host.folders.list(ROOT, "", { cursor: first.nextCursor });
    assert.deepEqual(second.entries.map((e: FolderEntry) => [e.name, e.dir]), [["b.mp4", false], ["sub", true]]);
    assert.deepEqual([second.nextCursor, second.truncated], ["", false]);
  });

  it("answers at most 1,000 entries a page, and fewer when asked", async () => {
    const files = Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`f${String(i).padStart(4, "0")}.txt`, { size: 1 }]));
    const host = new MemoryHost({ folders: { [ROOT]: files } });
    const page = await host.folders.list(ROOT, "", { limit: 5000 });
    assert.equal(page.entries.length, 1000);
    assert.equal(page.nextCursor, "f0999.txt");
    assert.equal((await host.folders.list(ROOT, "", { limit: 10 })).entries.length, 10);
  });

  it("is refused on client routes", () => {
    const host = new MemoryHost({ folders: { [ROOT]: { "a.mp4": video() } } });
    host.fakeFolders.route = "/ether/v1/frontend/stash/graphql";
    assert.equal(code(() => host.folders.list(ROOT, "")), "forbidden");
    host.fakeFolders.route = "/ether/job/work";
    assert.equal((host.folders.list(ROOT, "") as { entries: unknown[] }).entries.length, 1);
  });
});

describe("folders.hash and hashStart", () => {
  it("by default give CRC32, MD5, SHA1 and the oshash, without oshash under 64 KiB", async () => {
    const host = new MemoryHost({ folders: { [ROOT]: { "a.mp4": { ...video(1800, 200 * MIB), md5: "9e107d9d372bb6826bd81d3542a419d6", oshash: "8e245d9679d31e12" }, "tiny.txt": { size: 100 } } } });
    const h = await host.folders.hash(ROOT, "a.mp4", {});
    assert.equal(h.md5, "9e107d9d372bb6826bd81d3542a419d6");
    assert.equal(h.oshash, "8e245d9679d31e12");
    assert.match(String(h.crc32), /^[0-9a-f]{8}$/);
    assert.match(String(h.sha1), /^[0-9a-f]{40}$/);
    const tiny = await host.folders.hash(ROOT, "tiny.txt");
    assert.equal(tiny.oshash, undefined);
  });

  it("give only the oshash when asked, at any size, but whole-file digests only up to 256 MiB", async () => {
    const host = new MemoryHost({ folders: { [ROOT]: { "big.mkv": video(1800, 4096 * MIB) } } });
    const h = await host.folders.hash(ROOT, "big.mkv", { algorithms: ["oshash"] });
    assert.deepEqual(Object.keys(h).sort(), ["modTime", "oshash", "size"]);
    assert.match(String(h.oshash), /^[0-9a-f]{16}$/);
    assert.equal(code(() => host.folders.hash(ROOT, "big.mkv")), "host_error");
  });

  it("give a copy (same contents) the same oshash and phash", async () => {
    const same = { md5: "0123456789abcdef0123456789abcdef" };
    const host = new MemoryHost({ folders: { [ROOT]: { "a.mp4": { ...video(), ...same }, "copy/a.mp4": { ...video(), ...same } } } });
    const os = (p: string) => (host.folders.hash(ROOT, p, { algorithms: ["oshash"] }) as { oshash: string }).oshash;
    assert.equal(os("a.mp4"), os("copy/a.mp4"));
  });

  it("give a video's phash only from a background job, never synchronously or for a non-video", async () => {
    const host = new MemoryHost({ folders: { [ROOT]: { "a.mp4": { ...video(), phash: "c0f0e0d0b0a09080" }, "notes.txt": { size: 100_000 } } } });
    assert.equal(code(() => host.folders.hash(ROOT, "a.mp4", { algorithms: ["phash"] })), "host_error");
    const job = await host.folders.hashStart(ROOT, "a.mp4", { algorithms: ["phash"] });
    assert.equal(job.state, "running");
    const again = await host.folders.hashStart(ROOT, "a.mp4", { algorithms: ["phash"] });
    assert.equal(again.id, job.id, "the same start answers the running job");
    assert.equal(code(() => host.folders.hashStart(ROOT, "notes.txt", { algorithms: ["oshash"] })), "host_error", "one job per plugin");
    const done = await host.folders.hashPoll(job.id);
    assert.deepEqual([done.state, done.result?.phash, done.result?.md5], ["done", "c0f0e0d0b0a09080", undefined]);
    const text = await host.folders.hashStart(ROOT, "notes.txt", { algorithms: ["phash"] });
    const failed = await host.folders.hashPoll(text.id);
    assert.equal(failed.state, "error");
    assert.match(failed.error ?? "", /video stream/);
    assert.deepEqual(host.fakeFolders.hashesStarted.map((h) => h.algorithms), [["phash"], ["phash"]]);
  });

  it("refuse phash on client routes", () => {
    const host = new MemoryHost({ folders: { [ROOT]: { "a.mp4": video() } } });
    host.fakeFolders.route = "/ether/view/local-library";
    assert.equal(code(() => host.folders.hashStart(ROOT, "a.mp4", { algorithms: ["phash"] })), "forbidden");
  });
});

describe("folders.frame", () => {
  it("puts a PNG in the plugin's cache and answers its ref and library", async () => {
    const host = new MemoryHost({ folders: { [ROOT]: { "a.mp4": video(1800) } } });
    const frame = await host.folders.frame(ROOT, "a.mp4", { atSec: 90, width: 640 });
    assert.equal(frame.libraryKey, "scene", "the first declared media kind");
    const png = await host.cache.read!(frame.ref, { offset: 0, length: 8 });
    assert.deepEqual([...png], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const other = await host.folders.frame(ROOT, "a.mp4", { atSec: 900, width: 640 });
    assert.notEqual(other.ref, frame.ref);
  });

  it("refuses a bad time or width, a non-video, a client route, and a 21st uncached frame a minute", async () => {
    const host = new MemoryHost({ folders: { [ROOT]: { "a.mp4": video(1800), "notes.txt": { size: 10 } } } });
    let now = 0;
    host.fakeFolders.clock = () => now;
    assert.equal(code(() => host.folders.frame(ROOT, "a.mp4", { atSec: -1, width: 640 })), "host_error");
    assert.equal(code(() => host.folders.frame(ROOT, "a.mp4", { atSec: 1, width: 8 })), "host_error");
    assert.equal(code(() => host.folders.frame(ROOT, "notes.txt", { atSec: 1, width: 640 })), "host_error");
    host.fakeFolders.route = "/ether/v1/frontend/stash/graphql";
    assert.equal(code(() => host.folders.frame(ROOT, "a.mp4", { atSec: 1, width: 640 })), "forbidden");
    delete host.fakeFolders.route;
    // One was already spent on the non-video; 19 more fill the minute.
    for (let i = 0; i < 19; i++) await host.folders.frame(ROOT, "a.mp4", { atSec: 10 + i, width: 320 });
    await host.folders.frame(ROOT, "a.mp4", { atSec: 10, width: 320 }); // cached: free
    assert.equal(code(() => host.folders.frame(ROOT, "a.mp4", { atSec: 500, width: 320 })), "rate_limited");
    now = 60_000;
    assert.ok((await host.folders.frame(ROOT, "a.mp4", { atSec: 500, width: 320 })).ref);
  });
});
