// Ether's folder services and `media.probe` on picked folders, faked as v0.3.24 answers them
// (`integration/0324`: `docs/plugin-kinds.md`, "Listing picked folders" and "File identification
// and frame extraction"; `internal/plugins/folder_list.go`, `folder_hash.go`, `folder_video.go`,
// `hash_jobs.go`, `host_media.go`; the probe and stat as checked live on v0.3.22, ticket 02).
//
// - A pretend tree per folder: `root` must be exactly a picked folder string, else `forbidden`.
//   `path` is relative to it, `/`-separated. `picked` is the owner's picks in Ether (unset: every
//   folder in the tree); a picked folder with no tree is empty.
// - `roots()` answers the picks (v0.3.25, #883), refused on client routes. `foldersChanged(fake,
//   id)` is the `POST /ether/event` body Ether queues when the picks change (`saveGrants`,
//   `internal/plugins/store.go`): `{events: [{id, name: "plugin.folders.changed", at, payload:
//   {roots}}]}`, answered `{ack: [ids]}`.
// - `list(root, path, {cursor?, limit?})` answers one folder's direct entries, subfolders mixed in,
//   as a page `{entries, nextCursor, truncated}`: sorted by name (UTF-8 bytes), names strictly after
//   `cursor`, at most `limit` (and never more than `pageLimit`, Ether's 1,000). `nextCursor` is the
//   page's last name while more follow, else "". Refused on client routes (`route`).
// - `hash(root, path, {algorithms?})` is synchronous: whole-file digests (crc32, md5, sha1) up to
//   256 MiB; `oshash` alone at any size of at least 64 KiB; never `phash`. Without algorithms:
//   crc32, md5, sha1, and oshash when the file is at least 64 KiB.
// - `hashStart`/`hashPoll`/`hashCancel` run one background job per plugin (another file while one
//   runs is refused; the same file and algorithms answer the running job), done after `hashPolls`
//   polls. `phash` only here, only for a video, and not on client routes.
// - `frame(root, path, {atSec, width, libraryKey?})` puts a pretend PNG in the host's cache and
//   answers `{ref, libraryKey}`; 20 uncached frames a minute (`rate_limited`), a cached one free.
// - `media.probe({pattern: "file", path})` takes a path relative to a picked folder or absolute
//   inside one. A file that is not a video fails `host_error`; a missing file, or one outside the
//   folders, fails `forbidden` (Ether cannot tell them apart); `..` is `forbidden`.
//
// Per test: `pageLimit`, `listFault` (fail a listing call), `hashPolls`, `route`, `clock`, and each
// file's digests (`FakeFile`). Errors are thrown as Ether's hosted shim throws them: an Error with
// `code`, its message carrying `__ETHER_FAULT__{code,message}` (as `fake-ai.ts`).

import type { FolderEntry, FolderFrame, FolderHash, FolderHashAlgorithm, FolderHashJob, FolderHashOptions, FoldersService } from "../host.ts";
import { md5 } from "./digest.ts";

/** One pretend file. `video` absent: not a video (the probe fails `host_error`). */
export interface FakeFile {
  size: number;
  /** Unix seconds. */
  mtime?: number;
  /** Defaults to the MD5 of the root and path, so every file differs. */
  md5?: string;
  /** Defaults to one derived from the file's MD5 (the same contents, the same oshash). */
  oshash?: string;
  /** Video only. Defaults to one derived from the file's MD5. */
  phash?: string;
  video?: { durationSec: number; width?: number; height?: number; container?: string };
}

/** Picked folder -> relative path -> file. Tests may change it between scans. */
export type FakeTree = Record<string, Record<string, FakeFile>>;

/** Ether's largest `folders.list` page (`maxFolderPage`). */
export const LIST_LIMIT = 1000;
/** Ether's ceiling on the synchronous whole-file `folders.hash`. */
export const SYNC_HASH_MAX = 256 * 1024 * 1024;
/** The smallest file with an oshash: its first and last 64 KiB. */
export const OSHASH_MIN = 64 * 1024;
/** Uncached `folders.frame` calls a plugin may make a minute. */
export const FRAMES_PER_MINUTE = 20;

export function fault(code: string, message: string): Error {
  const e = new Error(`__ETHER_FAULT__${JSON.stringify({ code, message })}`) as Error & { code: string };
  e.code = code;
  return e;
}

const NOT_PICKED = () => fault("forbidden", "folder was not picked for this plugin");
const OUTSIDE = () => fault("forbidden", "file is outside the folders granted");
/** A plain Go error, which the hosted shim answers `host_error`. */
const failed = (message: string) => fault("host_error", message);

/** Ether's kind background calls (`wasm.KindSyncPath`), which are not viewer requests. */
const KIND_SYNC = /^\/ether\/v1\/kinds\/.*\/(browse|changes|expand)$/;

/**
 * Ether's `isClientRequestPath` (`host_ai.go`, with `wasm.ViewerRequestPath`): viewer, adapter,
 * page, options and kind routes. The kind's browse, changes and expand are background calls.
 */
export function isClientRoute(route: string): boolean {
  const p = route.trim().split("?")[0]!;
  const viewer = ["/stream/", "/catalog/", "/meta/", "/subtitles/", "/ether/open", "/ether/search", "/ether/files/", "/ether/metadata/", "/ether/subtitles/", "/ether/markers"];
  return (
    viewer.some((v) => p.startsWith(v)) ||
    (p.startsWith("/ether/v1/kinds/") && !KIND_SYNC.test(p)) ||
    p.startsWith("/ether/v1/live/") || p.startsWith("/ether/v1/screens/") ||
    p.startsWith("/ether/stream/") || p.startsWith("/ether/v1/frontend/") ||
    p.startsWith("/ether/view/") || p === "/ether/view" ||
    p.startsWith("/ether/options/") || p === "/ether/options" ||
    p === "/ether/health" || p === "/ether/configure" ||
    p.startsWith("/ether/file/") || p.startsWith("/ether/directory/")
  );
}

/** Ascending UTF-8 byte order, as Go compares strings. */
const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));

const ALGORITHMS: readonly FolderHashAlgorithm[] = ["crc32", "md5", "sha1", "oshash", "phash"];
const WHOLE: readonly FolderHashAlgorithm[] = ["crc32", "md5", "sha1"];

export interface ProbeAnswer {
  durationSec: number;
  container: string;
  width: number;
  height: number;
  sizeBytes: number;
}

export interface FakeFoldersOptions {
  hashPolls?: number;
  /** Stores a frame's PNG and answers its ref (the host's `cache.put`). */
  putBlob?: (data: Uint8Array) => string;
  /** The plugin's first declared media kind: `frame`'s default library. */
  libraryKey?: string;
}

/** One listing call, as the plugin made it. */
export interface ListCall {
  root: string;
  path: string;
  cursor: string;
}

export class FakeFolders {
  /** Every background hash started (root, relative path, algorithms asked), and every file probed. */
  readonly hashesStarted: { root: string; path: string; algorithms?: FolderHashAlgorithm[] }[] = [];
  /** Every synchronous hash (root, relative path, algorithms asked). */
  readonly hashed: { root: string; path: string; algorithms?: FolderHashAlgorithm[] }[] = [];
  readonly probed: { root: string; path: string }[] = [];
  /** Every listing call (`cursor` "" for a first page). */
  readonly listed: ListCall[] = [];
  /** Every frame extracted (uncached and cached). */
  readonly frames: { root: string; path: string; atSec: number; width: number }[] = [];
  private readonly jobs = new Map<string, { root: string; path: string; algorithms: string; polls: number; status: FolderHashJob }>();
  private readonly frameRefs = new Map<string, FolderFrame>();
  private readonly frameTimes: number[] = [];
  private sequence = 0;
  private readonly putBlob: (data: Uint8Array) => string;
  private readonly libraryKey: string;

  readonly tree: FakeTree;
  /** Polls a background hash takes before it is done. */
  hashPolls: number;
  /** The largest page `list` answers; a test lowers it to page small folders. */
  pageLimit = LIST_LIMIT;
  /** Answer an Error to make that listing call fail (e.g. a later page: `cursor !== ""`). */
  listFault?: (call: ListCall) => Error | undefined;
  /** The folders the owner picked for the add-on in Ether; unset, every folder in the tree. */
  picked?: string[];
  /** The route being served; client routes are refused `roots`, `list`, `phash` and `frame`. */
  route?: string;
  /** For the frame rate limit (ms). */
  clock: () => number = Date.now;

  constructor(tree: FakeTree, options: FakeFoldersOptions = {}) {
    this.tree = tree;
    this.hashPolls = options.hashPolls ?? 1;
    this.putBlob = options.putBlob ?? ((data) => `blob:${md5(data)}`);
    this.libraryKey = options.libraryKey ?? "scene";
  }

  /** The picks as `roots()` answers them. */
  get roots(): string[] {
    return [...(this.picked ?? Object.keys(this.tree))];
  }

  private files(root: string): Record<string, FakeFile> {
    if (!this.roots.includes(root)) throw NOT_PICKED();
    return this.tree[root] ?? {};
  }

  private file(root: string, path: string): FakeFile {
    if (path.split(/[\\/]/).includes("..") || path.startsWith("/")) throw fault("forbidden", "permission denied");
    const file = this.files(root)[path];
    if (!file) throw failed("folders: a regular file is required");
    return file;
  }

  private refuseOnClient(what: string) {
    if (this.route !== undefined && isClientRoute(this.route)) throw fault("forbidden", `${what} requires a non-client route`);
  }

  private algorithmsOf(options?: FolderHashOptions): FolderHashAlgorithm[] | undefined {
    const asked = options?.algorithms;
    if (!asked || asked.length === 0) return undefined;
    for (const a of asked) if (!ALGORITHMS.includes(a)) throw failed("folders.hash: unsupported algorithm");
    return [...new Set(asked)];
  }

  private digest(root: string, path: string, file: FakeFile, asked: FolderHashAlgorithm[] | undefined): FolderHash {
    const whole = (file.md5 ?? md5(new TextEncoder().encode(`${root}/${path}`))).toLowerCase();
    const want = asked ?? [...WHOLE, ...(file.size >= OSHASH_MIN ? (["oshash"] as const) : [])];
    const out: FolderHash = { size: file.size, modTime: file.mtime ?? 0 };
    if (want.includes("crc32")) out.crc32 = whole.slice(0, 8);
    if (want.includes("md5")) out.md5 = whole;
    if (want.includes("sha1")) out.sha1 = (whole + whole).slice(0, 40);
    if (want.includes("oshash")) {
      if (file.size < OSHASH_MIN) throw failed("folders.hash: oshash requires at least 64 KiB");
      out.oshash = (file.oshash ?? md5(new TextEncoder().encode(`oshash:${whole}`)).slice(0, 16)).toLowerCase();
    }
    if (want.includes("phash")) {
      if (!file.video) throw failed("folders.hash: phash requires a video stream");
      out.phash = (file.phash ?? md5(new TextEncoder().encode(`phash:${whole}`)).slice(0, 16)).toLowerCase();
    }
    return out;
  }

  readonly service: FoldersService = {
    roots: () => {
      this.refuseOnClient("folders.roots");
      return this.roots;
    },
    list: (root, path = "", options = {}) => {
      this.refuseOnClient("folders.list");
      const files = this.files(root);
      const base = path.replace(/^\/+|\/+$/g, "");
      const cursor = options.cursor ?? "";
      const call = { root, path: base, cursor };
      this.listed.push(call);
      const failure = this.listFault?.(call);
      if (failure) throw failure;
      const prefix = base ? `${base}/` : "";
      if (base && !Object.keys(files).some((p) => p.startsWith(prefix))) {
        throw failed(files[base] ? "folders.list requires a directory" : `open ${base}: no such file or directory`);
      }
      const all: FolderEntry[] = [];
      const dirs = new Set<string>();
      for (const [p, f] of Object.entries(files)) {
        if (!p.startsWith(prefix)) continue;
        const rest = p.slice(prefix.length);
        const slash = rest.indexOf("/");
        if (slash < 0) all.push({ name: rest, path: p, dir: false, size: f.size, ...(f.mtime !== undefined ? { mtime: f.mtime } : {}) });
        else {
          const name = rest.slice(0, slash);
          if (!dirs.has(name)) {
            dirs.add(name);
            all.push({ name, path: prefix + name, dir: true });
          }
        }
      }
      const after = all.filter((e) => byBytes(e.name, cursor) > 0).sort((a, b) => byBytes(a.name, b.name));
      const limit = Math.min(options.limit && options.limit > 0 ? options.limit : LIST_LIMIT, this.pageLimit, LIST_LIMIT);
      const entries = after.slice(0, limit);
      const truncated = after.length > limit;
      return { entries, nextCursor: truncated ? entries.at(-1)!.name : "", truncated };
    },
    stat: (root, path) => {
      const files = this.files(root);
      const file = files[path];
      if (file) return { name: path.split("/").pop()!, path, dir: false, size: file.size, ...(file.mtime !== undefined ? { mtime: file.mtime } : {}) };
      if (path === "" || Object.keys(files).some((p) => p.startsWith(`${path}/`))) return { name: path.split("/").pop() ?? "", path, dir: true };
      throw fault("not_found", `no such file: ${path}`);
    },
    hash: (root, path, options) => {
      const asked = this.algorithmsOf(options);
      if (asked?.includes("phash")) throw failed("folders.hash: use hashStart for phash");
      const file = this.file(root, path);
      const whole = !asked || asked.some((a) => WHOLE.includes(a));
      if (whole && file.size > SYNC_HASH_MAX) throw failed("folders.hash: use hashStart for whole-file digests above 256 MiB");
      this.hashed.push({ root, path, ...(asked ? { algorithms: asked } : {}) });
      return this.digest(root, path, file, asked);
    },
    hashStart: (root, path, options) => {
      const asked = this.algorithmsOf(options);
      if (asked?.includes("phash")) this.refuseOnClient("folder video operations");
      this.file(root, path);
      const algorithms = (asked ?? []).slice().sort().join(",");
      for (const job of this.jobs.values()) {
        if (job.status.state !== "running") continue;
        if (job.root === root && job.path === path && job.algorithms === algorithms) return { ...job.status };
        throw failed("folders.hash: plugin already has a running job");
      }
      const id = `hash-${++this.sequence}`;
      const status: FolderHashJob = { id, state: "running", bytes: 0 };
      this.jobs.set(id, { root, path, algorithms, polls: this.hashPolls, status });
      this.hashesStarted.push({ root, path, ...(asked ? { algorithms: asked } : {}) });
      return { ...status };
    },
    hashPoll: (id) => {
      const job = this.jobs.get(id);
      if (!job) throw fault("not_found", "folders.hash: unknown job");
      if (job.status.state === "running" && --job.polls <= 0) {
        const file = this.tree[job.root]?.[job.path];
        const asked = job.algorithms ? (job.algorithms.split(",") as FolderHashAlgorithm[]) : undefined;
        try {
          if (!file) throw failed("folders: a regular file is required");
          job.status = { id, state: "done", bytes: file.size, result: this.digest(job.root, job.path, file, asked) };
        } catch (caught) {
          const message = caught instanceof Error ? (/"message":"([^"]*)"/.exec(caught.message)?.[1] ?? caught.message) : String(caught);
          job.status = { id, state: "error", bytes: 0, error: message };
        }
      }
      return { ...job.status };
    },
    hashCancel: (id) => {
      const job = this.jobs.get(id);
      if (!job) throw fault("not_found", "folders.hash: unknown job");
      if (job.status.state === "running") job.status = { ...job.status, state: "canceled" };
      return { ...job.status };
    },
    frame: (root, path, options) => {
      this.refuseOnClient("folder video operations");
      const { atSec, width } = options;
      if (!Number.isFinite(atSec) || atSec < 0 || !Number.isInteger(width) || width < 16 || width > 1024) {
        throw failed("folders.frame: atSec must be finite and nonnegative and width must be 16–1024");
      }
      const libraryKey = options.libraryKey ?? this.libraryKey;
      const file = this.file(root, path);
      this.frames.push({ root, path, atSec, width });
      const key = JSON.stringify([root, path, file.size, file.mtime ?? 0, file.md5 ?? "", atSec, width, libraryKey]);
      const cached = this.frameRefs.get(key);
      if (cached) return { ...cached };
      const now = this.clock();
      while (this.frameTimes.length > 0 && now - this.frameTimes[0]! >= 60_000) this.frameTimes.shift();
      if (this.frameTimes.length >= FRAMES_PER_MINUTE) throw fault("rate_limited", `folders.frame exceeds ${FRAMES_PER_MINUTE} uncached calls per minute`);
      this.frameTimes.push(now);
      if (!file.video) throw failed("folders: media tool could not read the video");
      if (atSec >= file.video.durationSec) throw failed("folders: no video frame at requested timestamp");
      const frame = { ref: this.putBlob(pretendPng(`${root}/${path}@${atSec}w${width}`)), libraryKey };
      this.frameRefs.set(key, frame);
      return { ...frame };
    },
  };

  /** `media.probe` on a picked folder's file (`permissions.media: "probe"`). */
  probe = async (source: unknown): Promise<ProbeAnswer> => {
    const s = (source ?? {}) as { pattern?: string; path?: string };
    if (s.pattern !== undefined && s.pattern !== "file") throw fault("invalid_input", `this fake probes only file sources, not ${s.pattern}`);
    const path = String(s.path ?? "");
    if (path.split(/[\\/]/).includes("..")) throw fault("forbidden", "path traversal is not allowed");
    for (const [root, files] of Object.entries(this.tree)) {
      if (!this.roots.includes(root)) continue;
      const base = root.replace(/[\\/]+$/, "");
      const relative = path.startsWith(`${base}/`) || path.startsWith(`${base}\\`) ? path.slice(base.length + 1).replace(/\\/g, "/") : path;
      const file = files[relative];
      if (!file) continue;
      this.probed.push({ root, path: relative });
      if (!file.video) throw fault("host_error", "transcode: native probe incomplete: ffprobe: exit status 1");
      return {
        durationSec: file.video.durationSec,
        container: file.video.container ?? "mp4",
        width: file.video.width ?? 1920,
        height: file.video.height ?? 1080,
        sizeBytes: file.size,
      };
    }
    throw OUTSIDE();
  };
}

/** The `POST /ether/event` body Ether queues after the owner changed the picks: the new list. */
export function foldersChanged(folders: FakeFolders, id = "e1", at = "2026-11-28T12:00:00Z") {
  return { events: [{ id, name: "plugin.folders.changed", at, payload: { roots: folders.roots } }] };
}

/** The PNG signature, then the frame's description: distinct bytes per file, time and width. */
function pretendPng(what: string): Uint8Array {
  const text = new TextEncoder().encode(what);
  const out = new Uint8Array(8 + text.length);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  out.set(text, 8);
  return out;
}
