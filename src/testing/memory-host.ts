// An in-memory Ether, for tests and the dev server.
//
// It answers every service the plugin calls, so a route that reaches for
// something unexpected fails here rather than in production. Where the real host
// is async it stays sync; where the real host has a cap it enforces something
// shaped like it.
//
// Two services only appeared in Ether v0.3.11 and are emulated rather than
// stubbed, because the plugin now depends on them for every source and every
// downloaded file:
//
//   * `fetchToCache` streams into the blob map and reports crc32/md5/sha1 from
//     one pass, so a test can assert the digests the plugin compared.
//   * `archive.*` reads a real ZIP built by `digest.ts`, so a Hasheous-shaped
//     dump exercises the same code path a live one would.
//
// This module is Node-only on purpose. It imports `node:crypto` and `node:zlib`,
// neither of which exists in the guest.

import {
  type AIService,
  type ArchiveMember,
  type ArchiveService,
  type CacheService,
  type DataRange,
  type FetchCacheRequest,
  type FetchCacheResult,
  type FolderEntry,
  type FoldersService,
  type FrontendService,
  type Host,
  type HostFetchRequest,
  type HostFetchResponse,
  type HttpService,
  type KindItemInput,
  type KindsService,
  type KvService,
  type RasterizeOptions,
  type RasterizeResult,
  type ReleaseFile,
  type HostFetchManyResult,
} from "../host.ts";
import { etherFacetTest, type EtherFacets } from "./ether-facets.ts";
import { base64Decode, base64Encode, utf8Encode } from "../sources/bytes.ts";
import { crc32, md5, sha1, sha256, zipDirectory, zipMemberBytes } from "./digest.ts";
import { unsafeMemberName } from "./archive-names.ts";
import { etherRasterRefusal } from "./ether-svg.ts";
import { FakeFolders, type FakeTree } from "./fake-folders.ts";
import { MANIFEST } from "./manifest.ts";

/** The log lines Ether keeps for a plugin (`LogsCap`, internal/plugins/store.go, read at 50d70b575). */
export const LOGS_KEPT = 200;
/** A log line's length in UTF-8 bytes, level included (`addLog`, same file: `truncate(line, 2000)`). */
export const LOG_LINE_BYTES = 2000;

/** The longest prefix of whole characters within `LOG_LINE_BYTES`, as Ether cuts (`textclip.Bytes`). */
function clipLogLine(line: string): string {
  let used = 0;
  let out = "";
  for (const ch of line) {
    used += utf8Encode(ch).length;
    if (used > LOG_LINE_BYTES) break;
    out += ch;
  }
  return out;
}

/** The plugin's plugin strings, as Ether resolves a `$t:` key for its owner's console. */
const PLUGIN_STRINGS = MANIFEST.ether.strings.en;

/** Ether's limit on a job's label, in UTF-8 bytes; a longer one is dropped (`jobLabelLimit`, internal/plugins/action_jobs.go, v0.3.28). */
export const JOB_LABEL_MAX_BYTES = 1024;

/** A job in Ether's Background jobs: its route, and the title the owner reads there. */
export interface BackgroundJob {
  path: string;
  title: string;
}

/**
 * The job a `{job}` reply starts, as Background jobs shows it (v0.3.28: `startResolverJob` keeps
 * the label trimmed, dropped past 1,024 bytes; `handleActionJobs` resolves `$t:<key>` from the
 * plugin strings and falls back to the route, as the console shows `job.label || job.path`).
 * Null when the reply starts no job.
 */
export function backgroundJob(reply: unknown): BackgroundJob | null {
  const r = (typeof reply === "string" ? JSON.parse(reply) : reply) as { job?: unknown; label?: unknown } | null;
  if (!r || typeof r !== "object" || typeof r.job !== "string" || r.job === "") return null;
  const path = r.job.startsWith("/ether/job/") ? r.job : `/ether/job/${r.job.replace(/^\//, "")}`;
  let label = typeof r.label === "string" ? r.label.trim() : "";
  if (utf8Encode(label).length > JOB_LABEL_MAX_BYTES) label = "";
  if (label.startsWith("$t:")) {
    const resolved = PLUGIN_STRINGS[label.slice(3)]?.trim() ?? "";
    label = resolved !== "" && !resolved.startsWith("$t:") ? resolved : "";
  }
  return { path, title: label || path };
}

/** Ether refuses a range longer than 1 MiB; the emulator does too. */
export const MAX_RANGE_BYTES = 1 << 20;

/**
 * The bytes a `cache.put` argument carries, decoded the way the hosted host decodes them.
 *
 * Mirrors `internal/plugins/hosted.go`: a bare string is the body, `{body}` is text,
 * `{bodyBase64}` is binary. Anything else is the bug this exists to make visible.
 *
 * **The argument is JSON round-tripped first, because the guest binding does that.** Ether's
 * hosted shim `JSON.stringify`s the arguments of every host call, so a `Uint8Array` reaches the
 * host as `{"0":12,"1":45,…}` and matches no accepted shape — the host then stores **zero bytes**
 * without failing. A double that accepted the raw array let exactly that bug through: measured on
 * a live install, a LaunchBox platform recorded `entries: 387, size: 287218` while its blob was
 * `blob:e3b0c442…`, the SHA-256 of the empty string, so descriptions silently did not exist.
 *
 * So this reproduces the wire format rather than the caller's intent, and stores an empty blob for
 * a shape the host does not understand — the same silent outcome, in a place a test can see.
 */
function cachePutBytes(value: unknown): Uint8Array {
  // A `Uint8Array` has no JSON representation of its own; stringify then parse turns it into the
  // numeric-keyed object the host actually receives.
  const wired: unknown =
    typeof value === "string" ? value : JSON.parse(JSON.stringify(value ?? null));
  if (typeof wired === "string") return utf8Encode(wired);
  if (wired !== null && typeof wired === "object" && !Array.isArray(wired)) {
    const shaped = wired as { body?: unknown; bodyBase64?: unknown };
    if (typeof shaped.bodyBase64 === "string") return base64Decode(shaped.bodyBase64);
    if (typeof shaped.body === "string") return utf8Encode(shaped.body);
    // A numeric-keyed object, i.e. raw bytes on the wire. The host stores nothing here, so neither
    // does this — returning them would make the double believe bytes were saved.
    if (Object.keys(shaped).every((key) => /^\d+$/.test(key))) return new Uint8Array(0);
  }
  throw new Error(
    `cache.put takes a string, {body} or {bodyBase64}; got ${JSON.stringify(wired)}`,
  );
}

export interface NetworkResource {
  bytes: Uint8Array;
  contentType?: string;
  /** Answer 200 to a Range request, the way a server that ignores ranges does. */
  noRanges?: boolean;
  /** How long `fetch` or `fetchToCache` takes: past the request's `timeoutMs` it throws, as v0.3.17 does. */
  delayMs?: number;
}

export interface MemoryHostOptions {
  /**
   * The folders the owner picked, as a pretend tree (`fake-folders.ts`). Given, the host also has
   * `media.probe` for those files.
   */
  folders?: FakeTree;
  /** Polls a background hash job takes before it is done (default 1). */
  hashPolls?: number;
  /** A fake network: URL to bytes, with an optional declared content type. */
  network?: Record<string, NetworkResource>;
  /**
   * The per-call read ceiling this host enforces, as `runtime.limits().readBytes`.
   *
   * Defaults to 1 MiB, below any real grant (at least 8 MiB), so a test that wants batched reads has to say
   * so, and a batch sized from a constant instead of the grant fails loudly here rather than in
   * production.
   */
  readBytes?: number;
  /** Ether's `sources.resolve`, faked (see `fakeSources`); absent leaves `sources` unset. */
  sources?: FakeSourcesOptions;
}

function encodeBody(bytes: Uint8Array): { body: string; bodyBase64?: string } {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { body: text };
  } catch {
    return { body: "", bodyBase64: Buffer.from(bytes).toString("base64") };
  }
}

function checkRange(range: DataRange): void {
  if (!Number.isSafeInteger(range.offset) || range.offset < 0) {
    throw new Error("Data range needs a nonnegative integer offset");
  }
  if (!Number.isSafeInteger(range.length) || range.length <= 0 || range.length > MAX_RANGE_BYTES) {
    throw new Error(`Data range length must be 1..${MAX_RANGE_BYTES}`);
  }
}

/** When each stored item was added, in seconds: Ether keeps it as the item is written again (`upsert_chunk.go`, `addedAt`, v0.4.2-beta.10). */
const added = new WeakMap<KindItemInput, number>();
export const addedAtOf = (item: KindItemInput): number => added.get(item) ?? 0;
/** An item as if Ether had stored it at this time (seconds), for a test that browses items it wrote nowhere. */
export function addedAt(item: KindItemInput, seconds: number): KindItemInput {
  added.set(item, seconds);
  return item;
}

export class MemoryHost implements Host {
  /** The address the app used, as Ether passes it in `X-Ether-Origin`; absolute links use it. */
  origin: string | null = null;
  /** Told of each `kinds.delete`, as Ether's per-Viewer stores are (`EtherStores`). */
  readonly onKindsDelete: ((kind: string, ids: string[]) => void)[] = [];
  private readonly store = new Map<string, string>();
  /** The pretend picked folders; a test changes `fakeFolders.tree` between scans. */
  readonly fakeFolders: FakeFolders;
  private readonly network: Record<string, NetworkResource>;
  private readonly declaredReadBytes: number | undefined;

  /**
   * The grant this double reports, and the ceiling its `archive.read` enforces.
   *
   * 1 MiB unless the test passes `readBytes` (see `MemoryHostOptions.readBytes`).
   */
  readonly runtime: Host["runtime"];

  readBytes(): number {
    return this.declaredReadBytes ?? 1 << 20;
  }

  readonly kv: KvService;
  /** The KV quota `kv.usage()` reports; Ether's is 50 MiB and 10,000 keys. */
  kvQuotaBytes = 50 * 1024 * 1024;
  kvQuotaKeys = 10_000;
  readonly frontend: FrontendService;
  readonly folders: FoldersService;
  /** `media.probe` on picked-folder files, when the test gave `options.folders`; tests may replace it. */
  media?: Host["media"];
  readonly http: HttpService;
  readonly cache: CacheService;
  readonly archive: ArchiveService;
  readonly kinds: KindsService;
  readonly settings: { get(): Record<string, unknown> };
  /**
   * The owner's language model (`ether.ai`, Ether v0.3.18). Absent by default, as on every older
   * Ether; a test sets one (`testing/fake-ai.ts`).
   */
  ai?: AIService;
  /** Ether's indexers and debrid, when the test gave `options.sources`. Tests may replace it. */
  sources: Host["sources"];
  /**
   * The declared secrets, as Ether serves them.
   *
   * A `Map` rather than a fixed answer, because "no account configured" is the state every
   * install starts in and the interesting case is the one where a secret *is* saved.
   */
  readonly secrets = new Map<string, string>();
  readonly secret: { get(name: string): string };

  /** The plugin's log, oldest first, as Ether keeps it: the newest `LOGS_KEPT` lines, each cut to `LOG_LINE_BYTES`. */
  readonly logs: string[] = [];
  /**
   * `ether.log`: a property, as on Ether's own host object, so a spread copy keeps it. One text is
   * `info: <text>`; two are a level and a text, a third is attributes as JSON (`hosted.go`, case
   * "log"; `host.Log`, internal/plugins/host.go). The line is cut and the oldest dropped as
   * `addLog` does (internal/plugins/store.go, read at 50d70b575). Ether's 600 lines a minute are
   * not modelled: the double has no clock.
   */
  readonly log = (...parts: unknown[]): void => {
    const [level, text] = parts.length === 1 ? ["info", String(parts[0])] : [String(parts[0]), String(parts[1])];
    const attrs = parts.length > 2 && parts[2] && typeof parts[2] === "object" && Object.keys(parts[2]).length > 0 ? ` ${JSON.stringify(parts[2])}` : "";
    this.logs.push(clipLogLine(`${level}: ${text}${attrs}`));
    while (this.logs.length > LOGS_KEPT) this.logs.shift();
  };

  /** Every request the plugin made, so a test can assert what it asked for. */
  readonly requests: HostFetchRequest[] = [];
  /**
   * Every archive call made, so a test can assert *how* a dump was read.
   *
   * Needed because both paths produce the same catalogue: a test that only checked the games would
   * pass whether `archive.read` batched the work or the per-member fallback quietly did it one at a
   * time. Counting is the only way to tell "fast" from "correct but slow".
   */
  readonly archiveCalls: Array<"list" | "open" | "read" | "extract"> = [];
  /** Every `fetchToCache` call, in order. */
  readonly cached: FetchCacheRequest[] = [];
  /** Every `archive.extract` call, in order. */
  readonly extracted: Array<{ blobRef: string; member: number; name: string }> = [];

  private readonly blobs = new Map<string, Uint8Array>();
  /** The item store: kind -> external id -> item. A Map, like Ether's own. */
  private readonly itemsByKind = new Map<string, Map<string, KindItemInput>>();
  /** Upsert and delete call counts, so a test can prove batching and removals. */
  readonly calls = { upserts: 0, deletes: 0, items: 0 };

  constructor(options: MemoryHostOptions = {}) {
    this.fakeFolders = new FakeFolders(options.folders ?? {}, { hashPolls: options.hashPolls ?? 1, putBlob: (data) => this.putBlob(data) });
    this.network = options.network ?? {};
    this.declaredReadBytes = options.readBytes;
    // Absent, not empty, when the caller did not declare a ceiling: that is exactly a host older
    // than v0.3.14, and the plugin has to cope with one.
    this.runtime = options.readBytes === undefined
      ? undefined
      : {
          limits: () => ({
            memoryBytes: 384 * 1024 * 1024,
            readBytes: this.readBytes(),
          }),
        };

    // Stored sizes kept alongside, so each put checks the quota without re-measuring everything.
    const sizes = new Map<string, number>();
    let used = 0;
    const size = (text: string) => new TextEncoder().encode(text).length;
    this.kv = {
      get: (key) => this.store.get(key) ?? null,
      // Ether's check (`storage.kvPut`, v0.3.16): the new total, counting 256 bytes per key, must
      // stay within both quotas, or nothing is written.
      put: (key, value) => {
        const old = sizes.get(key) ?? 0;
        const next = size(value);
        const count = this.store.size + (this.store.has(key) ? 0 : 1);
        if (count > this.kvQuotaKeys || used - old + next + count * 256 > this.kvQuotaBytes) {
          throw new Error("plugins: storage quota exceeded");
        }
        this.store.set(key, value);
        sizes.set(key, next);
        used += next - old;
      },
      delete: (key) => {
        used -= sizes.get(key) ?? 0;
        sizes.delete(key);
        this.store.delete(key);
      },
      list: (prefix = "") => [...this.store.keys()].filter((k) => k.startsWith(prefix)),
      // Ether's sums (`storage.kvUsage`): stored sizes plus 256 bytes per key.
      usage: () => ({ bytes: used + this.store.size * 256, keys: this.store.size, quotaBytes: this.kvQuotaBytes, quotaKeys: this.kvQuotaKeys }),
    };

    this.frontend = {
      // **Root-relative, because the real one is.** Minted during an adapter request, Ether's
      // ticket is `/<mount>/.ether-media/<ticket>` (v0.4.1-beta.2, ether#1413; the plugin mints
      // only there), else `/ether/v1/kind-media/<ticket>`;
      // and its adapter proxy drops any `Location` that carries a scheme or host
      // (`frontendadapter.copyRedirect`). A mock returning an absolute URL passed every test while
      // the real redirect would have been silently discarded — the same class of mismatch as a
      // stringified page body that only a live install caught.
      // The real ticket carries a part or source inside it; shown here in the query to tell them apart.
      streamURL: (itemRef, options) => {
        const opts = options ?? {};
        // Ether refuses `fallback` without a `source` (`host_kinds.go` StreamURLWithOptions, #895).
        if (opts.fallback && opts.source === undefined) throw new Error("stream url: fallback requires a source");
        const query = [
          ...(opts.partIndex === undefined ? [] : [`part=${opts.partIndex}`]),
          ...(opts.source === undefined ? [] : [`source=${encodeURIComponent(opts.source)}`]),
          ...(opts.fallback ? ["fallback=1"] : []),
        ].join("&");
        const path = `/stash/.ether-media/${encodeURIComponent(itemRef)}${query ? `?${query}` : ""}`;
        // `absolute`: Ether prefixes the address the app used (`X-Ether-Origin`, ether#772).
        return { url: opts.absolute && this.origin ? this.origin + path : path };
      },
      // Ether v0.4.2's, for a stored image alone (`adapterArtURL`, internal/app/frontend_adapter_art.go):
      // one that is not stored is not found.
      artURL: ({ blobRef, absolute }) => {
        if (!this.blobs.has(blobRef)) throw new Error("not found");
        const path = `/stash/.ether-art/${encodeURIComponent(blobRef)}`;
        return { url: absolute && this.origin ? this.origin + path : path };
      },
    };

    this.http = {
      fetch: (request) => this.fetchOnce(request),
      fetchToCache: (request) => this.fetchIntoCache(request),
      fetchMany: manyFrom((request) => this.fetchOnce(request)),
    };

    this.cache = {
      // **The host's own decoding, so a double cannot hide a wrong shape.** The real guest
      // binding stringifies its arguments, so `cache.put` receives either a JSON string or
      // `{body}` / `{bodyBase64}` — never a `Uint8Array`. Accepting raw bytes here let a bug
      // through that stored zero bytes of every blob on a live install, and no test noticed
      // because the double was more forgiving than the host.
      put: (libraryKey, _name, data, options) => {
        // The options are JSON on the wire, as the arguments are (`callCachePut`).
        const wired = JSON.parse(JSON.stringify(options ?? null)) as { durable?: unknown } | null;
        if (wired?.durable !== true) return this.putBlob(cachePutBytes(data));
        if (libraryKey !== "") throw new Error("cache.put: expected (libraryKey, name, data[, {durable, fromBlob}])");
        return { blob: this.putDurable(cachePutBytes(data)) };
      },
      open: (ref) => {
        const data = this.blobOrDurable(ref);
        if (!data) throw new Error(`no such blob: ${ref}`);
        return data;
      },
      delete: (ref) => {
        this.blobs.delete(ref);
        this.durable.delete(ref);
      },
      usage: () => ({ bytes: this.durableBytes(), files: this.durable.size, quotaBytes: this.durableQuotaBytes, quotaFiles: this.durableQuotaFiles }),
      read: (ref, range) => {
        checkRange(range);
        const data = this.blobOrDurable(ref);
        if (!data) throw new Error(`no such blob: ${ref}`);
        return data.subarray(range.offset, range.offset + range.length);
      },
      rasterize: (libraryKey, name, source, options) => this.rasterizeBlob(libraryKey, name, source, options),
    };

    // **`archive.read` exists only when the caller declares a v0.3.14 grant.** A host before that
    // has no batch call at all, and a double that always provided one let the fallback path go
    // untested — which is the path every older host actually runs.
    const batchRead = options.readBytes === undefined ? {} : {
      read: (ref: string, reads: ReadonlyArray<{ member: number; offset: number; length: number }>) => {
        this.archiveCalls.push("read");
        if (reads.length === 0) throw new Error("archive.read needs at least one read");
        if (reads.length > 4096) throw new Error(`archive.read takes at most 4096 reads; got ${reads.length}`);
        const requested = reads.reduce((sum, read) => sum + read.length, 0);
        if (requested > this.readBytes()) {
          throw new Error(
            `archive.read requested ${requested} bytes, which is over the ${this.readBytes()}-byte ceiling`,
          );
        }
        const data = this.blobs.get(ref);
        if (!data) throw new Error(`no such blob: ${ref}`);
        // **One refused name fails the whole call**, exactly as Ether does, and it names the
        // member the way the host does. Measured live on the `mac` dump: `unsafe archive member
        // 1398 "chexquest\\chex quest (651563).json": name contains a backslash`. A double that
        // skipped this let a caller poison every batch with one bad name and still pass, while
        // the real host dropped a 240-member slice to one-at-a-time.
        for (const { member } of reads) {
          const name = memberName(data, member);
          if (name !== null && unsafeMemberName(name)) {
            throw new Error(`plugins: unsafe archive member ${member} "${name}": name contains a backslash`);
          }
        }
        return reads.map(({ member, offset, length }, at) => {
          checkRange({ offset, length });
          const bytes = zipMemberBytes(data, member);
          const body = bytes.subarray(offset, offset + length);
          // **`{bodyBase64}`, the envelope the host actually sends.** Answering a `body` byte
          // array made the double more forgiving than Ether: a caller that dereferenced `.body`
          // passed here and threw on a live install, where the fallback then hid it.
          return { index: at, member, size: body.length, bodyBase64: base64Encode(body) };
        });
      },
    };

    this.archive = {
      list: (ref) => {
        this.archiveCalls.push("list");
        return this.archiveDirectory(ref);
      },
      open: (ref, member, range) => {
        this.archiveCalls.push("open");
        checkRange(range);
        const data = this.blobs.get(ref);
        if (!data) throw new Error(`no such blob: ${ref}`);
        const bytes = zipMemberBytes(data, member);
        return bytes.subarray(range.offset, range.offset + range.length);
      },
      ...batchRead,
      /**
       * The real digests of the real member, stored as a real blob.
       *
       * **Computed rather than stubbed**, because the whole point of this call is that the digest
       * is trustworthy: a double returning a fixed sha1 would let a caller "verify" a member it
       * never checked, which is the class of bug the call exists to remove.
       */
      extract: (ref, member, options) => {
        const data = this.blobs.get(ref);
        if (!data) throw new Error(`no such blob: ${ref}`);
        const bytes = zipMemberBytes(data, member);
        const stored = `blob:${sha256(bytes)}`;
        this.blobs.set(stored, bytes);
        const at = this.archiveDirectory(ref).find((entry) => entry.index === member);
        this.extracted.push({ blobRef: ref, member, name: at?.name ?? options?.name ?? "" });
        return {
          ref: stored,
          size: bytes.length,
          sha1: sha1(bytes),
          md5: md5(bytes),
          crc32: crc32(bytes),
        };
      },
    };

    this.kinds = {
      upsert: (kind, items) => {
        this.calls.upserts += 1;
        let store = this.itemsByKind.get(kind);
        if (!store) {
          store = new Map();
          this.itemsByKind.set(kind, store);
        }
        for (const item of items) {
          const held = store.get(item.id);
          added.set(item, held ? addedAtOf(held) : Math.floor(Date.now() / 1000));
          store.set(item.id, item);
        }
        return items.length;
      },
      delete: (kind, externalIds) => {
        // As Ether (`MaxKindUpsertItems`, host_kinds.go, v0.4.1).
        if (externalIds.length > 1000) throw new Error("plugins: kind delete batch larger than 1000 items");
        this.calls.deletes += 1;
        const store = this.itemsByKind.get(kind);
        for (const id of externalIds) store?.delete(id);
        for (const told of this.onKindsDelete) told(kind, externalIds);
      },
      // As Ether's `KindItems` (`pluginitems/store.go`, v0.3.17): ids after the cursor, in byte
      // order, at most 1,000, the next cursor the last id when more follow, the kind's total.
      items: (kind, cursor, limit) => {
        this.calls.items += 1;
        const all = [...(this.itemsByKind.get(kind)?.values() ?? [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        const n = Math.min(limit > 0 ? limit : 200, 1000);
        const after = all.filter((i) => i.id > (cursor ?? ""));
        const items = after.slice(0, n);
        return { items, ...(after.length > n ? { nextCursor: items.at(-1)!.id } : {}), total: all.length };
      },
    };

    this.folders = this.fakeFolders.service;
    if (options.folders) this.media = { probe: this.fakeFolders.probe };

    this.settings = { get: () => ({}) };
    this.sources = options.sources ? fakeSources(options.sources) : undefined;
    // Throws for an undeclared or unsaved name, exactly as `host.SecretGet` does, so a caller
    // that assumes a secret exists fails here rather than silently sending an empty header.
    this.secret = {
      get: (name: string) => {
        const value = this.secrets.get(name);
        if (value === undefined) throw new Error(`secret ${name} is not saved`);
        return value;
      },
    };
  }

  /**
   * Durable blobs (`cache.put` with `{durable: true}`, #856): never evicted, apart from `blobs`. As
   * Ether at 9e06f652a: `callCachePut` and `cachePutDurable` (`internal/plugins/host_storage.go`),
   * `CacheUsage` and `deleteDurableBlob` there too, read through `openDurableBlob`.
   */
  private readonly durable = new Map<string, Uint8Array>();
  /** The plugin's durable quota; Ether's default is 1 GiB and 10,000 blobs (`internal/blobcache/durable.go`). */
  durableQuotaBytes = 1 << 30;
  durableQuotaFiles = 10_000;

  private durableBytes(): number {
    let bytes = 0;
    for (const data of this.durable.values()) bytes += data.length;
    return bytes;
  }

  /** A durable blob: identical bytes share a ref; a new one past either quota is refused, as Ether does. */
  private putDurable(data: Uint8Array): string {
    const ref = `durable:${sha256(data)}`;
    if (this.durable.has(ref)) return ref;
    if (this.durable.size + 1 > this.durableQuotaFiles || this.durableBytes() + data.length > this.durableQuotaBytes) {
      throw new Error("plugins: storage quota exceeded");
    }
    this.durable.set(ref, data);
    return ref;
  }

  private blobOrDurable(ref: string): Uint8Array | undefined {
    return ref.startsWith("durable:") ? this.durable.get(ref) : this.blobs.get(ref);
  }

  /** Ether's cache sweep: every evictable blob goes; durable blobs stay. */
  evictCache(): void {
    this.blobs.clear();
  }

  /** Store bytes and return the content-addressed ref Ether would. */
  putBlob(data: Uint8Array): string {
    const ref = `blob:${sha256(data)}`;
    this.blobs.set(ref, data);
    return ref;
  }

  /** Every `cache.rasterize` call, in order. */
  readonly rasterized: Array<{ libraryKey: string; name: string; source: string; options?: RasterizeOptions }> = [];

  /**
   * `cache.rasterize` (v0.3.17), shaped like `CacheRasterize`: the source must be a cached blob, a
   * document Ether's SVG check (or oksvg after it) refuses is refused with `artwork.ErrSVG`'s
   * message (`ether-svg.ts`, a port), and the "bitmap" is a PNG signature plus the source's digest
   * and size, so equal input gives an equal ref.
   */
  private rasterizeBlob(libraryKey: string, name: string, source: string, options: RasterizeOptions = {}): RasterizeResult {
    this.rasterized.push({ libraryKey, name, source, options });
    const svg = this.blobs.get(source);
    if (!svg) throw new Error(`no such blob: ${source}`);
    if (etherRasterRefusal(new TextDecoder().decode(svg)) !== undefined) throw new Error("artwork: SVG cannot be safely rasterized");
    const width = options.width || 500;
    const height = options.height || width;
    const png = utf8Encode(`\x89PNG\r\n\x1a\n${sha256(svg)}:${width}x${height}`);
    return { blob: this.putBlob(png), contentType: options.format === "jpeg" ? "image/jpeg" : "image/png", width, height, size: png.length };
  }

  /** Every blob currently held, for a test that wants to inspect one. */
  blob(ref: string): Uint8Array | undefined {
    return this.blobs.get(ref);
  }

  /** What the item store holds for one kind, as Ether would have it. */
  storedItems(kind: string): KindItemInput[] {
    return [...(this.itemsByKind.get(kind)?.values() ?? [])];
  }

  private fetchOnce(request: HostFetchRequest): HostFetchResponse {
    this.requests.push(request);
    const resource = this.network[request.url];
    if (!resource) return { status: 404, headers: {}, body: "not found" };
    if (request.timeoutMs && (resource.delayMs ?? 0) > request.timeoutMs) {
      throw Object.assign(new Error("host call timed out"), { code: "timeout" });
    }
    const range = request.headers?.Range ?? request.headers?.range;
    const contentType = resource.contentType ?? "application/octet-stream";
    if (!range || resource.noRanges) {
      return {
        status: 200,
        headers: {
          "content-type": contentType,
          "content-length": String(resource.bytes.length),
          "accept-ranges": resource.noRanges ? "none" : "bytes",
        },
        ...encodeBody(resource.bytes),
      };
    }
    const parsed = /^bytes=(\d+)-(\d+)$/.exec(range);
    if (!parsed) return { status: 400, headers: {}, body: "bad range" };
    const start = Number(parsed[1]);
    const end = Math.min(Number(parsed[2]), resource.bytes.length - 1);
    if (start > end) return { status: 416, headers: {}, body: "range not satisfiable" };
    const slice = resource.bytes.subarray(start, end + 1);
    return {
      status: 206,
      headers: {
        "content-type": contentType,
        "content-range": `bytes ${start}-${end}/${resource.bytes.length}`,
        "content-length": String(slice.length),
        "accept-ranges": "bytes",
      },
      ...encodeBody(slice),
    };
  }

  /**
   * `http.fetchToCache` as `HTTPFetchToCache` behaves: non-2xx is an error, not
   * a reported status, and nothing is stored on the way out.
   */
  private fetchIntoCache(request: FetchCacheRequest): FetchCacheResult {
    this.cached.push(request);
    const resource = this.network[request.url];
    if (!resource) throw new Error(`plugins: fetchToCache HTTP 404 for ${request.url}`);
    if (request.timeoutMs && (resource.delayMs ?? 0) > request.timeoutMs) {
      throw Object.assign(new Error("host call timed out"), { code: "timeout" });
    }
    const data = resource.bytes;
    const ref = this.putBlob(data);
    return {
      blob: ref,
      size: data.length,
      crc32: crc32(data),
      md5: md5(data),
      sha1: sha1(data),
      status: 200,
    };
  }

  private archiveDirectory(ref: string): ArchiveMember[] {
    const data = this.blobs.get(ref);
    if (!data) throw new Error(`no such blob: ${ref}`);
    return zipDirectory(data).map((record, index) => ({
      index,
      name: record.name,
      size: record.uncompressedSize,
    }));
  }
}

/** Decode a fetch body the same way the plugin will, for assertions. */
export function bodyBytes(response: HostFetchResponse): Uint8Array {
  if (response.bodyBase64 !== undefined && response.bodyBase64 !== "") {
    return base64Decode(response.bodyBase64);
  }
  return utf8Encode(response.body ?? "");
}

/**
 * One member's name, or null when the bytes are not a readable ZIP.
 *
 * Only used to mirror Ether's name check inside the `archive.read` double. Re-reading the
 * central directory per call costs nothing on a fixture, and reading it keeps the double
 * honest without the caller having to declare names twice.
 */
function memberName(bytes: Uint8Array, index: number): string | null {
  try {
    return zipDirectory(bytes)[index]?.name ?? null;
  } catch {
    return null;
  }
}

export { MAX_BROWSE_FACET_VALUES } from "./ether-facets.ts";

/**
 * A browse's facets as Ether applies them to one item (`ether-facets.ts`, the doubles' own reading
 * of Ether's browse). `values` gives an item's values for a field (names for a people field).
 * Throws past Ether's bounds, as it does. Text (`query`, `excludeQuery`) is the caller's.
 */
export function facetFilter(q: EtherFacets, values: (item: KindItemInput, field: string) => string[]): (item: KindItemInput) => boolean {
  return etherFacetTest(q, values);
}

/** Ether's `excludeQuery` as the fakes model `query`: drops an item whose title holds every word. */
export const textKept = (excludeQuery: string | undefined) => {
  const words = (excludeQuery ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return (item: KindItemInput) => words.length === 0 || !words.every((w) => item.title.toLowerCase().includes(w));
};

/** What a fake `sources.resolve` knows: search results, the debrid cache, and releases' files. */
export interface FakeSourcesOptions {
  /**
   * While it answers true, `indexer_search` is a scheduled job's: no indexer is asked, and Ether
   * answers from the results it saved (`saved`), else lists each indexer `skipped`
   * (`UnattendedIndexerSearch`, `internal/core/indexer_purpose.go`; `IndexerSkipReasonCacheOnly`,
   * `internal/core/kinditem.go`, at v0.4.2-beta.10; on live 2026-12-23).
   */
  background?: () => boolean;
  /** The results Ether saved, as a `background` search finds them. */
  saved?: Array<Record<string, unknown>>;
  /** `indexer_search` results for a query (candidates as Ether returns them). */
  search?: (query: string) => Array<Record<string, unknown>>;
  /** Info hashes a debrid service holds. */
  cached?: string[];
  /** A torrent's files by info hash; listed only while it is cached, as Ether does. */
  torrentFiles?: Record<string, ReleaseFile[]>;
  /**
   * Torrents known by descriptor alone (`torrentRef`), by that reference: the info hash Ether reads
   * from the torrent it fetches through the indexer (`resolveTorrent` in `release_files`,
   * `internal/plugins/adapters/kindresolver.go` at 9e06f652a). Absent from here, the indexer does
   * not send the torrent and `release_files` fails. An uncached one is answered without `cached`,
   * as Ether answers every torrent (`omitempty`, `internal/core/kinditem.go`).
   */
  descriptors?: Record<string, string>;
  /** An NZB's files by its URL; an absent URL fails like an indexer that will not serve it. */
  nzbFiles?: Record<string, ReleaseFile[]>;
  /**
   * Each enabled indexer's outcome on an `indexer_search`, as Ether lists them beside the
   * candidates (`IndexerSearchStatus`, `internal/core/kinditem.go`; filled by
   * `resolveIndexerSearch`, `internal/plugins/adapters/kindresolver.go`, read at 50d70b575).
   * Absent: one indexer that answered when `search` is given, else none (no indexer set up).
   */
  indexers?: Array<{ indexerId: string; indexer: string; status: "answered" | "pending" | "timed_out" | "skipped" | "error"; results?: number; ms: number }>;
  /**
   * The owner's enabled indexers, as `sources.resolve({kind: "indexers"})` lists them: id, name,
   * kind, and the latency and last error Ether timed, never a URL or key (`resolveIndexersList`,
   * `internal/plugins/adapters/kindresolver_stream.go`; `EnabledIndexers`,
   * `internal/newznab/search_options.go`, read at b6a22ac22). Absent: those `indexers` or `search` say there are.
   */
  listed?: Array<{ indexerId: string; indexer: string; kind?: string; medianMs?: number; lastMs?: number; lastError?: string }>;
  /** The owner's debrid service is on, as `sources.resolve({kind: "debrid"})` answers `enabled`. */
  debridEnabled?: boolean;
  /** Every query asked is pushed here, in order. */
  calls?: Array<Record<string, unknown>>;
  /**
   * `usenet_check` (v0.3.17, #665). `bad`: NZBs whose articles are missing; `playbackFailed`:
   * NZBs Ether failed to play (`available: false, playbackFailed: true`); anything else is
   * available. An entry is an NZB URL (every file of it) or `<url>#<fileIndex>` (that file alone).
   * A check names a file by `candidate.fileIndex` and is answered for that file (Ether v0.3.29,
   * #1025, `CheckFileArticles`); a check naming none samples the whole NZB, so it fails when any
   * file does, and its bad answer lists them in `missingFiles` (paths from `nzbFiles`). Emptying
   * a list stands for Ether's 30-minute verdict lapsing. `perMinute` (default 20, Ether's) checks
   * are allowed in all, then `rate_limited` as Ether throws it. `background` refuses every check,
   * as Ether does in a scheduled call. Absent: the check is refused as an unknown kind (the plugin
   * reads that as "cannot check"). `probe` (v0.3.28, #926): what a check asked with `probe: true`
   * reads of an available NZB's file, by NZB URL, or of one file of it by `<url>#<fileIndex>`; an
   * NZB not listed answers `probeError: "unavailable"` and no facts, as Ether does when it cannot
   * read the file. A probe is part of its check: one call, one count against the 20 a minute.
   * `fail`: NZBs (or `<url>#<fileIndex>`, a check naming that file) whose check throws "not
   * available yet", as Ether's does when it finds no such file (`ErrWrongContent` wraps
   * `ErrNotAvailable`; the plugin sees only that text, harvest Ether 2026-12-04). `off`: Usenet is
   * set up but not serving, and every check throws the same text (`kindresolver_usenet_check.go`
   * at b6a22ac22, before the NZB is fetched). A whole NZB in `fail` reads as `off` to the plugin, as it would from
   * Ether; an NZB whose fetch fails is one `nzbFiles` does not list. `unreachable`: NZBs (or
   * `<url>#<fileIndex>`) whose check throws an indexer's error, a check that fails for that one.
   * `daily` (Ether v0.3.19, #735): the calls are a background job's, which Ether lets check within
   * a daily allowance (`perDay`, default 20, a UTC day of `now()`) and not the 20 a minute; past
   * it every check fails with Ether's 429 asking to come back at the next UTC midnight
   * (`AdmitBackgroundUsenetCheck`, `rateLimitError`, `internal/plugins/host_kinds.go` at 9e06f652a).
   */
  usenet?: {
    daily?: { perDay?: number; now: () => number };
    bad?: string[];
    playbackFailed?: string[];
    fail?: string[];
    unreachable?: string[];
    off?: boolean;
    perMinute?: number;
    /** The clock `perMinute` counts by, a fresh count each minute of it; absent, one count for good. */
    minute?: () => number;
    background?: boolean;
    probe?: Record<string, { durationSec?: number; container?: string; width?: number; height?: number; sizeBytes?: number }>;
  };
  /** The owner's "Cached torrents only", answered at the top of `debrid_check` as Ether does (Ether's `docs/plugin-kinds.md`, "The result also includes the owner's `cachedOnly` policy"; live 2026-11-30). */
  cachedOnly?: boolean;
}

/**
 * `sources.resolve` as Ether v0.3.17 answers it (`KindResolver.ResolveSources`): `release_files`
 * lists a cached torrent through debrid (uncached: `cached: false`, no files) and an NZB through
 * its indexer (`candidate`), each file with its index in Ether's own order.
 */
export function fakeSources(options: FakeSourcesOptions): NonNullable<Host["sources"]> {
  const cached = new Set((options.cached ?? []).map((h) => h.toLowerCase()));
  let usenetChecks = 0;
  let checksMinute = 0;
  const dailyChecks = { day: "", count: 0 };
  return {
    resolve: (q) => {
      options.calls?.push({ ...q });
      switch (q.kind) {
        case "indexer_search":
        {
          if (options.background?.()) {
            const saved = options.saved ?? [];
            const row = { indexerId: "1", indexer: "Fake indexer", ms: 0 };
            return { candidates: saved, indexers: [saved.length > 0 ? { ...row, status: "answered" as const, results: saved.length } : { ...row, status: "skipped" as const, reason: "This search only uses saved results." }] };
          }
          const candidates = options.search?.(q.query ?? "") ?? [];
          const indexers = options.indexers ?? (options.search ? [{ indexerId: "1", indexer: "Fake indexer", status: "answered" as const, results: candidates.length, ms: 1 }] : []);
          return { candidates, indexers };
        }
        case "indexers":
          return { candidates: [], indexers: options.listed ?? (options.indexers ?? (options.search ? [{ indexerId: "1", indexer: "Indexer 1" }] : [])).map(({ indexerId, indexer }) => ({ indexerId, indexer })) };
        case "debrid":
          return { candidates: [], enabled: options.debridEnabled === true };
        case "debrid_check": {
          const hashes = [...(q.infoHashes ?? []), ...(q.infoHash ? [q.infoHash] : [])].map((h) => h.toLowerCase());
          return { candidates: hashes.map((h) => ({ infoHash: h, cached: cached.has(h) })), ...(options.cachedOnly !== undefined ? { cachedOnly: options.cachedOnly } : {}) };
        }
        case "release_files": {
          const cand: Record<string, unknown> = { ...((q.candidate as Record<string, unknown> | undefined) ?? {}) };
          if (q.infoHash) cand.infoHash = q.infoHash;
          if (!cand.infoHash && !cand.magnet && typeof cand.torrentRef === "string") {
            const read = options.descriptors?.[cand.torrentRef as string];
            if (!read) throw new Error(`indexer: could not fetch torrent ${cand.torrentRef}`);
            cand.infoHash = read;
          }
          const hash = typeof cand.infoHash === "string" ? cand.infoHash.toLowerCase() : "";
          if (hash) {
            cand.infoHash = hash;
            // Ether leaves `cached: false` out (`omitempty`, `internal/core/kinditem.go` at 9e06f652a).
            if (!cached.has(hash)) return { candidates: [{ ...cand }] };
            // Ether reads archive members for an NZB only (`ListArchiveMembers`); a torrent listing has none.
            const listed = (options.torrentFiles?.[hash] ?? []).map(({ members: _members, ...f }) => f);
            return { candidates: [{ ...cand, cached: true, ...(listed.length > 0 ? { files: listed } : {}) }] };
          }
          const url = typeof cand.nzbRef === "string" ? cand.nzbRef : "";
          const files = options.nzbFiles?.[url];
          if (!files) throw new Error(`indexer: could not fetch NZB ${url}`);
          return { candidates: [{ ...cand, files }] };
        }
        case "usenet_check": {
          const usenet = options.usenet;
          if (!usenet) break;
          if (usenet.background) throw new Error("plugins: permission denied: usenet_check is on-demand only and cannot run in background tasks");
          if (usenet.daily) {
            const now = usenet.daily.now();
            const day = new Date(now).toISOString().slice(0, 10);
            if (dailyChecks.day !== day) Object.assign(dailyChecks, { day, count: 0 });
            if (dailyChecks.count >= (usenet.daily.perDay ?? 20)) {
              const retryAt = Date.parse(`${day}T00:00:00Z`) + 86_400_000;
              const fault = { code: "rate_limited", message: `background usenet_check daily allowance exhausted (retry after ${new Date(retryAt).toISOString()})`, retryAfterSec: Math.ceil((retryAt - now) / 1000) };
              throw new Error(`__ETHER_FAULT__${JSON.stringify(fault)}`);
            }
            dailyChecks.count++;
          } else {
            const minute = usenet.minute ? Math.floor(usenet.minute() / 60_000) : 0;
            if (minute !== checksMinute) {
              checksMinute = minute;
              usenetChecks = 0;
            }
            usenetChecks++;
            const limit = usenet.perMinute ?? 20;
            if (usenetChecks > limit) throw new Error(`plugins: rate limited: usenet_check is limited to ${limit} per minute`);
          }
          const cand: Record<string, unknown> = { ...((q.candidate as Record<string, unknown> | undefined) ?? {}) };
          const url = (q.nzbRef ?? (typeof cand.nzbRef === "string" ? cand.nzbRef : "")).trim();
          if (!url) throw new Error("validation: usenet_check needs an nzbRef or candidate with nzbRef");
          const probeOf = (nzb: string, fileIndex: unknown) => usenet.probe?.[`${nzb}#${String(fileIndex)}`] ?? usenet.probe?.[nzb];
          // Which files a list fails: the NZB's own entry fails each; `<url>#<n>` file n alone.
          const fileIndex = typeof cand.fileIndex === "number" ? cand.fileIndex : undefined;
          const hits = (list: string[] | undefined) => (list ?? []).filter((e) => e === url || (fileIndex !== undefined ? e === `${url}#${fileIndex}` : e.startsWith(`${url}#`)));
          const notAvailable = () => new Error(`__ETHER_FAULT__${JSON.stringify({ code: "host_error", message: "not available yet" })}`);
          if (usenet.off) throw notAvailable();
          if ((usenet.unreachable ?? []).some((e) => e === url || (fileIndex !== undefined && e === `${url}#${fileIndex}`))) throw new Error(`indexer: could not fetch NZB ${url}`);
          if ((usenet.fail ?? []).some((e) => e === url || (fileIndex !== undefined && e === `${url}#${fileIndex}`))) throw notAvailable();
          const failedEntries = hits(usenet.playbackFailed);
          const failed = failedEntries.length > 0;
          const badEntries = hits(usenet.bad);
          const missing = failed || badEntries.length > 0;
          const paths = options.nzbFiles?.[url] ?? [];
          const missingFiles = badEntries.flatMap((e) => {
            const n = e === url ? fileIndex : Number(e.slice(url.length + 1));
            const at = n === undefined ? undefined : paths.find((f) => f.index === n);
            return at ? [{ index: at.index, path: at.path, missing: 9 }] : [];
          });
          const usenetCheck = {
            available: !missing,
            checked: 32,
            missing: missing && !failed ? 9 : 0,
            ...(missing && !failed && missingFiles.length > 0 ? { missingFiles } : {}),
            ...(failed ? { cached: true, playbackFailed: true, reason: "playback_article_missing" } : missing ? { reason: "articles_missing" } : {}),
            checkedAt: 1_800_000_000,
            ...(q.probe && !missing ? (probeOf(url, cand.fileIndex) ? { probe: probeOf(url, cand.fileIndex) } : { probeError: "unavailable" }) : {}),
          };
          return { candidates: [{ ...cand, nzbRef: url, usenetCheck }] };
        }
      }
      throw new Error(`kindresolver: unknown source query kind "${q.kind}"`);
    },
  };
}

/**
 * `http.fetchMany` as Ether answers it, made of a test's `fetch`: every request in order, each its
 * response or the fault `fetch` threw (`{error: {code, message}}`).
 */
export function manyFrom(fetch: (request: HostFetchRequest) => HostFetchResponse | Promise<HostFetchResponse>) {
  return async (requests: HostFetchRequest[]): Promise<HostFetchManyResult[]> =>
    Promise.all(
      requests.map(async (r): Promise<HostFetchManyResult> => {
        try {
          return await fetch(r);
        } catch (e) {
          const text = (e as Error).message ?? String(e);
          const at = text.indexOf("__ETHER_FAULT__");
          return { error: at >= 0 ? JSON.parse(text.slice(at + 15)) : { code: "host_error", message: text } };
        }
      }),
    );
}

/** A test's own `http`: its `fetch`, and `fetchMany` made of it. */
export function httpOf(fetch: (request: HostFetchRequest) => HostFetchResponse | Promise<HostFetchResponse>) {
  return { fetch, fetchMany: manyFrom(fetch) };
}
