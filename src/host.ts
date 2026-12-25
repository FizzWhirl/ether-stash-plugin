// The host surface this plugin uses, and the two implementations behind it.
//
// In Ether the runtime injects a global `ether` object; in a sidecar it is an
// HTTP or tunnel client with the same methods. Both are synchronous or async
// depending on the transport, so every call here is awaited.
//
// The shape is deliberately narrow. This plugin asks for six things and nothing
// else, and three of them do not exist yet — see tickets #474, #476 and #477 in
// docs/upstream/. A missing service must fail loudly at the call site rather
// than silently returning an empty answer, because an empty answer from an
// identity lookup looks exactly like "this file is unknown".

/** Ether's `kv` service: durable, 50 MiB and 10,000 keys per plugin. */
export interface KvService {
  get(key: string): string | null | Promise<string | null>;
  put(key: string, value: string): void | Promise<void>;
  delete(key: string): void | Promise<void>;
  list(prefix?: string): string[] | Promise<string[]>;
  /**
   * What the plugin has stored and its limits (Ether v0.3.15, ether#591): the same sums `kvPut`
   * enforces, so `bytes` already includes the 256-byte charge per key.
   */
  usage(): KvUsage | Promise<KvUsage>;
}

/** `kv.usage()`: bytes and keys stored, against the quota (50 MiB and 10,000 keys at v0.3.15). */
export interface KvUsage {
  bytes: number;
  keys: number;
  quotaBytes: number;
  quotaKeys: number;
}

export interface HostFetchRequest {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  bodyBase64?: string;
  /** Give up after this long (`FetchRequest.TimeoutMS`). */
  timeoutMs?: number;
}

/**
 * Ether's `http.fetch` answer.
 *
 * The runtime sends **text as text** and only base64-encodes a body that is not
 * valid UTF-8 (`internal/plugins/hosted.go`, `FetchResult`), so a DAT arrives in
 * `body` and a ZIP arrives in `bodyBase64`. A caller must therefore check the
 * second field first; a range that splits a multi-byte character comes back as
 * base64 even when the resource is text.
 */
export interface HostFetchResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  bodyBase64?: string;
}

/**
 * `http.hash`: the host streams a URL and returns its digests, without the bytes entering the
 * guest.
 *
 * The only way to verify a remote file without downloading it inside a viewer call (ether#534).
 */
export interface HostHashRequest {
  url: string;
  /** Required by the host, which validates it: `sha256`, `sha1` or `md5`. */
  algo: "sha256" | "sha1" | "md5";
  /** Optional. The host rejects a value above its own cap (64 GiB on v0.3.13). */
  expectSize?: number;
}

export interface HostHashResponse {
  /**
   * The digest is not ready. The host computes it in the background, deduplicated per URL, and
   * caches the answer, so the next call for the same URL usually returns it.
   */
  pending?: boolean;
  /** How long the host suggests waiting, when `pending`. */
  retryInMs?: number;
  size: number;
  /** Returned regardless of the `algo` asked for: one read produces all three. */
  sha256?: string;
  sha1?: string;
  md5?: string;
}

export interface HttpService {
  fetch(request: HostFetchRequest): HostFetchResponse | Promise<HostFetchResponse>;
  fetchToCache?(request: FetchCacheRequest): FetchCacheResult | Promise<FetchCacheResult>;
  hash?(request: HostHashRequest): HostHashResponse | Promise<HostHashResponse>;
  /**
   * Several requests in one host call (Ether v0.3.18, ether#703): the
   * host runs them in parallel while the single guest call waits, and answers in input order, each
   * entry either a response (any status, as `fetch`) or `{error: {code, message}}` where `fetch`
   * would have thrown. Bounds (`internal/plugins/host_fetch_many.go`): at most 64 requests a call;
   * `concurrency` defaults to and is clamped at 8; 10 MiB of response bodies buffered across the
   * whole call (and 10 MiB each); each item's `timeoutMs` clamped as `fetch`'s (30 s unset, 60 s
   * at most); the whole call ends after 2 minutes. Ether also lets at most 6 fetches run at once
   * per origin across the server, shared with `fetch`. Use `fetchAll` (`http-many.ts`).
   */
  fetchMany(
    requests: HostFetchRequest[],
    options?: { concurrency?: number },
  ): HostFetchManyResult[] | Promise<HostFetchManyResult[]>;
}

/** One answer of `http.fetchMany`: a response as `fetch` gives, or the fault `fetch` would have thrown. */
export type HostFetchManyResult =
  | (HostFetchResponse & { error?: undefined })
  | { status?: undefined; error: { code: string; message: string } };

/** A half-open byte range inside a cached blob or an archive member. */
export interface DataRange {
  offset: number;
  length: number;
}

/**
 * `http.fetchToCache`: download into the host's library blob cache and describe
 * the result, without the bytes entering the guest.
 *
 * `libraryKey` must name one of this plugin's own kinds — `core.PluginLibraryKey`
 * (`pk-<plugin>-<kind>`), not a library id — because the cache namespace follows
 * from it. GET only.
 */
export interface FetchCacheRequest {
  url: string;
  headers?: Record<string, string>;
  libraryKey: string;
  name: string;
  /**
   * As on `fetch`: it bounds the request and the copy into the cache, and a timeout throws (code
   * "timeout") (ether#627).
   */
  timeoutMs?: number;
}

/**
 * What the host reports after caching a download.
 *
 * `blob` is `blob:<sha256>` of the stored bytes. The three classic digests come
 * from the same host-side pass, which is the whole point: a plugin can compare a
 * download against a catalogue without ever holding it.
 */
export interface FetchCacheResult {
  blob: string;
  size: number;
  crc32: string;
  md5: string;
  sha1: string;
  status: number;
}

/** One entry of an archive's central directory. */
export interface ArchiveMember {
  index: number;
  name: string;
  size: number;
}

/**
 * Host-side archive reads. ZIP only, and the archive must already be a cached
 * blob — owner-granted folders are not archive inputs.
 *
 * `open` returns at most 1 MiB of the **uncompressed** member. A Deflate member
 * is inflated from the start on every call, so read sequentially in large chunks
 * rather than jumping around.
 */
export interface ArchiveService {
  list(blobRef: string): ArchiveMember[] | Promise<ArchiveMember[]>;
  /**
   * **`unknown`, deliberately, and every caller must pass it through `toBytes`.**
   *
   * The guest prelude answers a data range with `{bodyBase64, size}` — not a `Uint8Array` — so a
   * signature promising bytes was a lie that the compiler enforced at every call site. That cost
   * two bugs: a DAT parsed as empty, and every BIOS in the pack failing to verify while the
   * digests in fact matched. Typing it as bytes is what let the second one ship, because the
   * memory host really does return bytes and only Ether sends the envelope.
   */
  open(blobRef: string, member: number, range: DataRange): unknown;
  /**
   * Read several member ranges in one call.
   *
   * (our #552). Up to 4,096 reads per call, returned in request
   * order, whose requested lengths sum to at most {@link RuntimeLimitsService.readBytes}. Asking
   * for more is an **error rather than a truncation**, so the batch has to be sized from the live
   * grant instead of a constant.
   *
   * This is what makes a dump read fast: `archive.open` pays a host crossing, a cache ownership
   * check and a directory lookup per member, and a Hasheous dump is thousands of 37 KiB members.
   */
  read?(
    blobRef: string,
    reads: ReadonlyArray<{ member: number; offset: number; length: number }>,
  ): ArchiveReadResult[] | Promise<ArchiveReadResult[]>;
  /**
   * Extract one member into the plugin's own cache and report its digests.
   *
   * (`7842117fc`, our #548). This is the call that makes a
   * SHA-1-only record servable: the guest has no hashing, so before this the only way to check a
   * member was to read it out (1 MiB at a time) and CRC it here — and a record publishing SHA-1
   * with no CRC32 had nothing to check at all.
   *
   * The host streams the member straight into the blob cache, hashing as it writes, so nothing is
   * buffered in guest memory. `ref` is `blob:<sha256>` and `crc32` is `%08x`, matching `cache.put`.
   */
  extract?(blobRef: string, member: number, options?: ArchiveExtractOptions): ArchiveExtractResult | Promise<ArchiveExtractResult>;
}

/**
 * One member's bytes from a batch read, in request order.
 *
 * **The bytes arrive as `bodyBase64`, not as a byte array.** The guest envelope for every host
 * data call is `{bodyBase64, size}` — `archive.open` uses the same one. A typing that said
 * `body: Uint8Array` was a lie, and `toBytes(result.body)` therefore threw for every batch, which
 * the caller caught and treated as "batching unavailable": a dump then read 1,006 ms per member
 * while the fast path looked present. Measured on a live install.
 */
export interface ArchiveReadResult {
  /** Position in the request, 0-based. */
  index: number;
  /** The member this result belongs to, echoed back. */
  member: number;
  size: number;
  bodyBase64: string;
}

/**
 * The limits this plugin is actually running under.
 *
 * `readBytes` is the one that matters here: it is `clamp(memoryBytes / 4, 8 MiB, 512 MiB)`, so the
 * per-call ceiling for `cache.read`, `archive.open` and `archive.read` follows the granted memory.
 */
export interface RuntimeLimitsService {  limits(): PluginRuntimeLimits | Promise<PluginRuntimeLimits>;
}

export interface PluginRuntimeLimits {
  memoryBytes?: number;
  deadline?: string;
  unitBudget?: number;
  fetchBytes?: number;
  archiveMemberBytes?: number;
  archiveExpandedBytes?: number;
  archiveMembers?: number;
  /** The most bytes one read call may request. At least 8 MiB on v0.3.14. */
  readBytes?: number;
}

/** Options for `archive.extract`: a name to store it under. */
export interface ArchiveExtractOptions {
  libraryKey?: string;
  name?: string;
}

/** What `archive.extract` reports, in the same shape as `cache.put`. */
export interface ArchiveExtractResult {
  ref: string;
  size: number;
  sha1: string;
  md5: string;
  crc32: string;
}

/** One item as the kind declaration describes it. */
export interface KindItemInput {
  id: string;
  level: string;
  parentId?: string;
  index?: number;
  /**
   * Whether Ether may open this item's bytes (`core.KindItem.Playable`, JSON `playable`).
   *
   * Not optional in Ether's own model: an item that is not playable is a container, and a
   * container with no playable children answers "no playable source" rather than serving bytes.
   */
  playable?: boolean;
  title: string;
  /** The title as Ether sorts it, which Ether works out and gives with each item it lists (`core.KindItem.SortTitle`). */
  sortTitle?: string;
  summary?: string;
  year?: number;
  /** A sortable number (`core.KindItem.Rating`, the `rating` sort); Ether does not range-check it. */
  rating?: number;
  /** Unix seconds (`core.KindItem.Released`). */
  released?: number;
  /** Stored by Ether with the item (`core.KindItem.ETag`); v0.3.15 does not use it to skip writes. */
  etag?: string;
  /**
   * Artwork references, stored by Ether in `plugin_item_art`.
   *
   * `core.KindItem.Art` is what the store writes (`internal/pluginitems/store.go`), and a role
   * must be one Ether knows: `poster`, `backdrop`, `thumb` and `logo` are built in, anything else
   * has to be declared in the manifest's `mediaKinds[].art`.
   *
   * `blobRef` in place of `url` names an image in the item's library cache or the plugin's durable
   * storage (Ether v0.4.2, ether#1802).
   */
  art?: Array<{ role: string; url: string; blobRef?: never; width?: number; height?: number } | { role: string; blobRef: string; url?: never; width?: number; height?: number }>;
  /**
   * Left out of Ether's own browse, search and shelves, and still in `kinds.items` and the adapter's
   * reads (Ether v0.4.2, ether#1801). A write without it lists the item again.
   */
  hidden?: boolean;
  hints?: unknown;
  fields?: Record<string, unknown>;
}

/**
 * The plugin's own library items, as Ether stores them.
 *
 * This is the second representation of the catalogue: the adapter answers Grout
 * from the packed index, and these items are what the console browses, what
 * facets count and what owner rules filter.
 */
export interface KindsService {
  /** Upsert by external id; returns how many were written. */
  upsert(kind: string, items: KindItemInput[]): number | Promise<number>;
  /** Remove by external id. A missing id is not an error. */
  delete(kind: string, externalIds: string[]): void | Promise<void>;
  /**
   * The plugin's own items of the kind, every level, keyset-paged by external id: those after
   * `cursor` ("" for the first page), at most `limit` (1,000), with the kind's `total` and the
   * next page's cursor (the last id) when there is one (`kinds.items`, `pluginitems/store.go`
   * `KindItems`, v0.3.17). A catalog provider may call it anywhere, the job included; no Rules.
   */
  items(kind: string, cursor: string, limit: number): KindPage | Promise<KindPage>;
  /**
   * A page of the kind with the library's Rules and the viewer's access applied (Ether v0.3.16,
   * #615). Only callable while answering a frontend adapter request, for the viewer Ether
   * authenticated. Limit at most 1,000; `total` is absent when content-safety filtering ran, and
   * from v0.3.18 unless it was free or `query.total` asked `"exact"` (ether#682).
   */
  browse?(kind: string, query: EtherBrowseQuery): KindPage | Promise<KindPage>;
  /** Which of these ids (at most 500) the adapter's viewer may see, in order (v0.3.16). */
  visible?(kind: string, ids: string[]): string[] | Promise<string[]>;
  /**
   * The adapter viewer's own state for these items (at most 500) in Ether's stores, the same every
   * Ether app reads and writes (ether lab after v0.3.20). Adapter requests only.
   */
  state?(kind: string, ids: string[]): KindItemState[] | Promise<KindItemState[]>;
  /** Records a completed play of one item for the adapter viewer. */
  played?(kind: string, id: string): void | Promise<void>;
  /** The adapter viewer's rating of one item, 0–10; 0 clears it. */
  rate?(kind: string, id: string, rating: number): void | Promise<void>;
  /** Stars (or unstars) these items (at most 500) as the adapter viewer's favourites. */
  favorite?(kind: string, ids: string[], on: boolean): void | Promise<void>;
  /**
   * The adapter viewer's favourites of this add-on's items of the kind, newest first, at most
   * `limit` (1,000; `MaxKindFavorites`, `internal/plugins/host_viewer_state.go`, v0.4.1).
   */
  favorites?(kind: string, query?: { level?: string; limit?: number }): KindFavorite[] | Promise<KindFavorite[]>;
  /** The adapter viewer's playlists, each with this add-on's items of the kind in it, in order. */
  playlists?(kind: string): KindPlaylist[] | Promise<KindPlaylist[]>;
  /** One of the adapter viewer's playlists, read afresh. */
  playlist?(kind: string, id: string): KindPlaylist | Promise<KindPlaylist>;
  /** Edits one of the adapter viewer's playlists: `remove` (positions in the whole playlist) before `add` (appended). */
  playlistUpdate?(kind: string, id: string, update: KindPlaylistUpdate): unknown;
}

/**
 * One of a viewer's playlists as Ether hands it to the add-on (`kinds.playlists`,
 * `internal/plugins/host_viewer_state.go`, v0.4.1): `items` are the add-on's own items of the kind,
 * in order, and `indexes` their positions in the whole playlist, which `total` counts.
 */
export interface KindPlaylist {
  id: string;
  title: string;
  summary?: string;
  smart?: boolean;
  createdAt: number;
  updatedAt: number;
  total: number;
  items?: string[];
  indexes?: number[];
}

export interface KindPlaylistUpdate {
  title?: string;
  summary?: string;
  add?: string[];
  remove?: number[];
}

/** One of the adapter viewer's favourites (`kinds.favorites`, `KindFavorite`, v0.4.1). */
export interface KindFavorite {
  id: string;
  level: string;
  /** Unix ms. */
  addedAt: number;
}

/** One item's state for a viewer in Ether's stores (`kinds.state`). */
export interface KindItemState {
  id: string;
  playCount: number;
  /** Unix ms. */
  lastPlayedAt?: number;
  favorite: boolean;
  /** 0–10; 0 or absent: unrated. */
  rating?: number;
}

/** One field's values in an any-of group. */
export interface BrowseFacetAlt {
  field: string;
  values: string[];
}

/**
 * An Age in the Scene asked of the Performers of some genders: what a list asks, before it is
 * written as a browse. A query carries these as they were asked (`KindBrowseQuery.ages`), and
 * everything that needs them reads them from there (`stash/age-query.ts`): `writeAges` for Ether, the walk and the
 * saved-filter check, `agesCounted` for the Scene counts. Nothing reads an age back out of the
 * ranges written for Ether, so a question cannot be asked here that the counts do not know of.
 */
export interface AgesAsked {
  /** StashDB's genders (`AGE_FIELDS`' keys, `catalogue/item.ts`) whose Performers are asked. */
  genders: string[];
  /** Every one with a known age is at least `lo` and at most `hi`, and the Scene has one of them with a known age. */
  lo: number;
  hi: number;
  /**
   * The opposite question ("no men over 50"): none is known to be `lo` to `hi`, and a Scene
   * without the genders passes. `holes` and `strict` do not apply.
   */
  not?: boolean;
  /**
   * With `not`, a gender left out altogether ("no men"): the Scene credits no Performer of these
   * genders, whatever the age and whether or not it is known. `lo` and `hi` are not read.
   */
  atAll?: boolean;
  /**
   * Ages between `lo` and `hi` that none may have ("not between", "not equals"). Two numbers a
   * gender cannot say who is between them, so these are asked of the text `ages`: the ages of the
   * Featured Performers, whatever `genders` says.
   */
  holes?: number[];
  /** A Scene with a Performer of these genders whose age is not known is left out. */
  strict?: boolean;
}

/**
 * A browse as Ether takes it: any-of groups as `{field, values}` (ether#767) or, across fields,
 * `{any: [{field, values}, …]}` (ether#807, v0.3.22), all ANDed.
 */
export type EtherBrowseQuery = Omit<KindBrowseQuery, "anyGroups" | "anyOf" | "ages"> & { anyGroups?: (BrowseFacetAlt | { any: BrowseFacetAlt[] })[] };

export interface KindBrowseQuery {
  level?: string;
  cursor?: string;
  limit?: number;
  /** One of the kind's declared sorts. */
  sort?: string;
  desc?: boolean;
  /** Field key to accepted values, any of them; a people field takes names. */
  facets?: Record<string, string[]>;
  /** Field key to values the item must all have (v0.3.17, #626). */
  allFacets?: Record<string, string[]>;
  /** Field key to values the item must have none of (v0.3.17, #626). All three maps AND together. */
  excludeFacets?: Record<string, string[]>;
  /**
   * More any-of groups per field, each of which must hold too ("a Tag of family A and one of
   * family B", 2026-11-24). Kept by field here; `forEther` (`stash/browse-match.ts`) sends them as Ether's
   * `anyGroups` list (ether#767). Their values count toward Ether's 256 a browse.
   */
  anyGroups?: Record<string, string[][]>;
  /**
   * Any-of groups across fields (ether#807, v0.3.22): each group holds when any of its
   * alternatives does ("a Studio's sub-studios' Scenes, by `network`, or its own, by `studio`").
   * Sent in Ether's `anyGroups` list as `{any: [...]}`; every alternative's values count toward
   * Ether's 256 a browse.
   */
  anyOf?: BrowseFacetAlt[][];
  /**
   * Ages in the Scene asked of the Performers' numbers, as they were asked (`stash/age-query.ts`).
   * The add-on's own: `forEther` (`stash/browse-match.ts`) writes them as `empty`, any-of groups and
   * `excludeFacets` (`writeAges`), and the Scene counts read them as they are (`agesCounted`).
   */
  ages?: AgesAsked[];
  /**
   * Fields that must have no value (`true`) or some value (`false`) (ether#807, v0.3.22): a
   * declared field or an item column (`released`, `year`, …). Counts toward no value bound; an
   * undeclared field fails the browse.
   */
  empty?: Record<string, boolean>;
  /** Full-text search, best first: `sort` and `cursor` are ignored (`stash/paging.ts`, `newestText`). */
  query?: string;
  /** Drops items the same text search as `query` would match (ether#807, v0.3.22). */
  excludeQuery?: string;
  /**
   * How hard Ether works for the page's `total` (ether#682, Ether v0.3.18): `"cheap"` (the
   * default) gives it only when it is free (Ether's tallies: no facets, a tallied facet, or a
   * filtered count it holds from an earlier page), `"exact"` always counts, `"none"` never. Ask
   * `"exact"` wherever the count matters and nothing else gives it.
   */
  total?: BrowseTotal;
}

/** What a browse's `total` costs Ether (ether#682, v0.3.18): see `KindBrowseQuery.total`. */
export type BrowseTotal = "cheap" | "none" | "exact";

export interface KindPage {
  items: (KindItemInput & { unavailable?: unknown })[];
  nextCursor?: string;
  total?: number;
}

/**
 * The bytes `cache.put` takes, as Ether decodes them (`callCachePut`, `internal/plugins/host_storage.go`):
 * text, or `{body}` (text) or `{bodyBase64}` (bytes). Never a `Uint8Array`: the guest binding
 * stringifies its arguments, so raw bytes arrive as an object Ether stores nothing of.
 */
export type CachePutData = string | { body?: string; bodyBase64?: string };

/** The per-library blob cache. 2 GiB by default; the only place large bytes go. */
export interface CacheService {
  /**
   * Store bytes and get back a content-addressed ref.
   *
   * **A hosted host answers `{blob: "<ref>"}`, not the bare string**, because every guest call
   * returns a JSON object (`wasm/js.go`: `cache.put` → `result(map[string]any{"blob": ref})`) and
   * nothing unwraps a single-key result. Declaring `string` here was wrong and cost real data:
   * measured on a live install, a LaunchBox platform record held
   * `{"blob":{"blob":"blob:e3b0…"}}` and every later read was handed an object. Callers go
   * through `BlobStore.put`, which normalises this, rather than trusting the shape.
   */
  put(
    libraryKey: string,
    name: string,
    data: CachePutData,
    /**
     * `{durable: true}` (v0.3.23, #856; `permissions.storage: "durable"`): kept for good, apart from
     * the evictable cache, as `durable:<sha256>`; `libraryKey` must then be "". Never evicted, removed
     * only by `delete` or uninstall; 1 GiB and 10,000 blobs a plugin by default, a new blob past
     * either refused with "plugins: storage quota exceeded". A wrapper must pass this argument on.
     */
    options?: { durable?: boolean },
  ): string | { blob?: string; ref?: string } | Promise<string | { blob?: string; ref?: string }>;
  open(blobRef: string): Uint8Array | Promise<Uint8Array>;
  /** Remove a blob; a durable one too (`host_kinds.go` `CacheDelete`). */
  delete(blobRef: string): void | Promise<void>;
  /** The plugin's durable blobs and their quota (`host_storage.go` `CacheUsage`). */
  usage(options: { durable: true }): DurableUsage | Promise<DurableUsage>;
  /** A bounded read of a cached blob. */
  read(blobRef: string, range: DataRange): Uint8Array | Promise<Uint8Array>;
  /**
   * Rasterise an SVG already in this plugin's cache into a new cached bitmap, with Ether's bounded
   * SVG rasteriser (ether#630). Throws for a document it refuses
   * ("artwork: SVG cannot be safely rasterized"), for an SVG over 512 KiB, or when a side would
   * pass 2048; a render taking over 2 s times out. Same cache permission as `put`.
   */
  rasterize(libraryKey: string, name: string, sourceBlob: string, options?: RasterizeOptions): RasterizeResult | Promise<RasterizeResult>;
}

/** `cache.usage({durable: true})`: the plugin's durable blobs, bytes and count, and the quota. */
export interface DurableUsage {
  bytes: number;
  files: number;
  quotaBytes: number;
  quotaFiles: number;
}

/** `cache.rasterize` output: a zero side keeps the SVG's shape; both zero is 500 wide. */
export interface RasterizeOptions {
  width?: number;
  height?: number;
  /** `png` (the default) or `jpeg`. */
  format?: "png" | "jpeg";
}

/** What `cache.rasterize` stored: `blob` is `blob:<sha256>`, content-addressed. */
export interface RasterizeResult {
  blob: string;
  contentType: string;
  width: number;
  height: number;
  size: number;
}

/**
 * Options for `frontend.streamURL` (Ether v0.3.17, ether#661, SDK `StreamUrlOptions`).
 *
 * `partIndex` scopes the URL to one zero-based part of a multi-part item; v0.3.17 refuses it
 * (not found) for an item that declares no parts. `source` is an opaque source id, normally the
 * `id` of a `PlayableSource` the resolver returned: Ether keeps it in the ticket, passes it to
 * `resolve` as `source`, and opens exactly that source, with no fail-over (409 `no_source` when
 * the answer has no source with that id).
 */
export interface StreamUrlOptions {
  partIndex?: number;
  source?: string;
  /**
   * With `source`: Ether opens that source first and, when it is missing or fails to open, the
   * item's other sources in the usual order (ether#895). Without `source` Ether refuses the call.
   */
  fallback?: boolean;
  /**
   * An absolute URL, `<origin>/stash/.ether-media/<ticket>` (minted during an adapter request,
   * Ether v0.4.1-beta.2; `/ether/v1/kind-media/<ticket>` otherwise): Ether prepends the address the app
   * used (`X-Ether-Origin`), else the adapter's first published address (ether#772). For apps
   * that open a link exactly as given, such as Kodi.
   */
  absolute?: boolean;
}

/**
 * Ether's `frontend.streamURL`: mints a short-lived, viewer-scoped URL for one
 * of this plugin's items and returns it. Ether serves the bytes, never us.
 *
 * The second argument scopes the URL (ether#576, ether#661): see `StreamUrlOptions`.
 */
export interface FrontendService {
  streamURL(itemRef: string, options?: StreamUrlOptions): { url: string } | Promise<{ url: string }>;
  /**
   * A link to an image in the plugin's storage that needs no sign-in, for the adapter request's
   * Viewer, good for 20 minutes (Ether v0.4.2, ether#1802). Only while answering an
   * adapter request. A link with any query added answers 404.
   */
  artURL(options: { blobRef: string; absolute?: boolean }): { url: string } | Promise<{ url: string }>;
}

/** One entry of `folders.list` or `folders.stat`; `path` is relative to the picked folder. */
export interface FolderEntry {
  name: string;
  path: string;
  dir: boolean;
  size?: number;
  /** Unix seconds. */
  mtime?: number;
}

/** `folders.list` options: names strictly after `cursor`, at most `limit` (1,000, the default). */
export interface FolderListOptions {
  cursor?: string;
  limit?: number;
}

/**
 * One page of `folders.list` (v0.3.24), name-sorted (ascending UTF-8 bytes). `nextCursor` is empty
 * at the end; pass it back with the same root and path for the next page. `truncated`: more follow.
 */
export interface FolderPage {
  entries: FolderEntry[];
  nextCursor: string;
  truncated: boolean;
}

/** The digests `folders.hash`/`hashStart` compute; `phash` (video) only by `hashStart`. */
export type FolderHashAlgorithm = "crc32" | "md5" | "sha1" | "oshash" | "phash";

/** Without `algorithms`: CRC32, MD5, SHA1, and `oshash` for files of at least 64 KiB. */
export interface FolderHashOptions {
  algorithms?: FolderHashAlgorithm[];
}

/** Lowercase hex digests; only those asked for (or the defaults) are present. */
export interface FolderHash {
  size: number;
  /** Unix seconds. */
  modTime: number;
  crc32?: string;
  md5?: string;
  sha1?: string;
  /** The OpenSubtitles hash, 16 hex digits (files of at least 64 KiB). */
  oshash?: string;
  /** Stash v0.31.1's video perceptual hash, 16 hex digits. */
  phash?: string;
}

/** A background hash job (`folders.hashStart`/`hashPoll`/`hashCancel`): one per plugin. */
export interface FolderHashJob {
  id: string;
  state: "running" | "done" | "canceled" | "error";
  bytes: number;
  result?: FolderHash;
  error?: string;
}

/** `folders.frame` options: a nonnegative time, a width of 16 to 1,024 px, the cache library. */
export interface FolderFrameOptions {
  atSec: number;
  width: number;
  /** Defaults to the plugin's first declared media kind. */
  libraryKey?: string;
}

/** A PNG frame in the plugin's media cache: read it with `cache.read`, or answer it as a blob. */
export interface FolderFrame {
  ref: string;
  libraryKey: string;
}

/**
 * Ether's folder services (`permissions.folders: "read"`, v0.3.24), on the folders the owner
 * picked. `root` must be exactly a picked folder string, `path` relative to it. Hosted only; a
 * sidecar cannot call them. `list` answers pages (read on until `nextCursor` is empty) and is
 * refused on client routes; `phash` and `frame` run only on job, action and background routes.
 */
export interface FoldersService {
  /**
   * The absolute folders the owner picked for the add-on (v0.3.25, #883), `[]` with none or with
   * the grant revoked. Each is a `root` for the other calls. Refused on client routes (pages,
   * adapter, options): those read the copy `local/roots.ts` keeps.
   */
  roots(): string[] | Promise<string[]>;
  list(root: string, path?: string, options?: FolderListOptions): FolderPage | Promise<FolderPage>;
  stat(root: string, path: string): FolderEntry | Promise<FolderEntry>;
  /** Synchronous: whole-file digests up to 256 MiB, `oshash` alone at any size; never `phash`. */
  hash(root: string, path: string, options?: FolderHashOptions): FolderHash | Promise<FolderHash>;
  hashStart(root: string, path: string, options?: FolderHashOptions): FolderHashJob | Promise<FolderHashJob>;
  hashPoll(id: string): FolderHashJob | Promise<FolderHashJob>;
  hashCancel(id: string): FolderHashJob | Promise<FolderHashJob>;
  /** Ten seconds a call, 20 uncached frames a minute. */
  frame(root: string, path: string, options: FolderFrameOptions): FolderFrame | Promise<FolderFrame>;
}

export interface Host {
  /**
   * A line in the add-on's log (Ether's console, the add-on's Logs). One text is logged as
   * `info: <text>` (`hosted.go`, case "log"; `host.Log`): the line, prefix included, is cut at
   * 2,000 UTF-8 bytes on a whole character (`addLog`, internal/plugins/store.go; `textclip.Bytes`),
   * and the newest 200 are kept (`LogsCap`); past 600 a minute an add-on a line is dropped. Never
   * an error. Allowed on every path. Absent in a test double that has no log. Read at 50d70b575.
   */
  log?: (...parts: unknown[]) => void;
  kv: KvService;
  frontend: FrontendService;
  http: HttpService;
  cache?: CacheService;
  archive?: ArchiveService;
  /** Present when the plugin declares a content kind. */
  kinds?: KindsService;
  secret?: { get(name: string): string | Promise<string> };
  /** Absent in a runtime that has no folder services, which includes a sidecar. */
  folders?: FoldersService;
  settings?: { get(): Record<string, unknown> | Promise<Record<string, unknown>> };
  /**
   * The owner's configured language model (#669; Ether v0.3.18, `permissions.ai: "complete"` or
   * `"complete+search"`); absent when the owner has not lent one. Refused on viewer and frontend-adapter paths
   * (`forbidden`), except a declared search route under `"complete+search"` with a `searchQuery`
   * (#702: its own 10 a minute per viewer, 20 s at most, cached per query; `words/inline.ts`).
   * Actions, jobs, events, tools, setup, tests and scheduled calls may use it. Bounds: 20 calls a minute per plugin, 1–20 messages,
   * 32 KiB input and schema, `maxTokens` ≤ 4096 (default 1024), `timeoutMs` ≤ 30 s, 64 KiB reply.
   * Errors carry a code: `not_configured`, `forbidden`, `rate_limited`, `invalid_input`,
   * `invalid_output`, `timeout`, `unavailable`. Every answer is checked against the library
   * before it is used.
   */
  ai?: AIService;
  /**
   * The grant this plugin is running under, including `readBytes`. Asking for more than
   * `readBytes` is an error on `archive.read` and a silent short read on `cache.read`.
   */
  runtime?: RuntimeLimitsService;
  /**
   * The operator's own source backends: indexer search and debrid cache checks.
   *
   * In the guest prelude on every host, so its **presence proves nothing** — the call is what
   * enforces `permissions.sources`, and a plugin without it gets a denial at `resolve`, not a
   * missing service. Typed as `unknown`-returning because Ether serialises
   * `core.SourceCandidate` straight through and the plugin only reads a few fields.
   */
  /**
   * Container metadata of a source ahead of Play (Ether v0.3.19, #712; `permissions.media:
   * "probe"`): the `PlayableSource` shape `/resolve` returns, answered `{durationSec, container,
   * width, height, sizeBytes}`. Jobs, actions and sync only (refused on viewer paths), 10 s at most,
   * 60 a minute per plugin, cached per file, and cached-only: an uncached debrid torrent is not
   * started (`playback/length-check.ts`).
   */
  media?: {
    probe(source: unknown): Promise<{ durationSec?: number; container?: string; width?: number; height?: number; sizeBytes?: number }> | { durationSec?: number };
  };
  sources?: {
    resolve(query: {
      kind: "debrid_check" | "indexer_search" | "debrid_acquire" | "release_files" | "usenet_check" | "indexers" | "debrid";
      query?: string;
      infoHash?: string;
      infoHashes?: string[];
      magnet?: string;
      category?: string;
      /**
       * `release_files` (v0.3.17, #644): an `indexer_search` candidate handed back, so an NZB is
       * fetched through its own indexer. Answers one candidate with `files` (`ReleaseFile[]`).
       */
      candidate?: unknown;
      /**
       * `usenet_check` (v0.3.17, #665) takes a `candidate` with `nzbRef`, or this: the opaque
       * reference to Ether's stored NZB that `indexer_search` hands out (Ether v0.3.22; plugins
       * never see an indexer link, and Ether blocks plugin HTTP to indexer hosts). Answers one
       * candidate with `usenetCheck: {available, checked, missing, cached?, playbackFailed?,
       * reason?, checkedAt?}`. 20 a minute per plugin (`rate_limited` past that); refused in
       * scheduled calls, catalogue syncs and expands (`src/playback/usenet.ts`).
       */
      nzbRef?: string;
      /**
       * `usenet_check` (v0.3.28, #926): after the articles pass, read the file's `probe:
       * {durationSec, container, width, height, sizeBytes}` (the `candidate.fileIndex` file, else
       * the default file Ether plays), or say why not in `probeError` (`budget_exhausted`, `timeout`,
       * `unavailable`) with the check still passing. Part of the one call: no extra count.
       */
      probe?: boolean;
      /**
       * `indexer_search` (Ether v0.3.19, #733): answer once the fastest indexers have, plus
       * `settleMs`; `minResults` before that; wait at most `timeoutMs`. The rest keep filling
       * Ether's search cache and are listed in the answer's `pending`.
       */
      firstResults?: boolean;
      settleMs?: number;
      minResults?: number;
      /**
       * The most a search waits, then answers with what it has (`core.SourceQuery.TimeoutMS`,
       * capped at 30 s; release_files and usenet_check read it too, v0.3.33).
       */
      timeoutMs?: number;
      skipIndexers?: string[];
      onlyIndexers?: string[];
    }): unknown;
  };
}

/**
 * One file inside a release, from `release_files` (Ether v0.3.17, #644). `index` is the order
 * Ether's file selection counts (the debrid provider's list for a torrent, NZB document order for
 * Usenet): hand it back as `release.fileIndex`, or `path` as `release.file`.
 */
export interface ReleaseFile {
  index: number;
  path: string;
  size: number;
  /**
   * The files inside an archive set (RAR, 7z, ZIP), on its first volume's entry: Ether reads the
   * archive's directory for an NZB (Ether's `docs/plugin-kinds.md`, release_files; `ListArchiveMembers`
   * in `internal/plugins/adapters/kindresolver.go`). `stored` members are uncompressed, the only ones
   * a Usenet release streams (#726).
   */
  members?: { index: number; path: string; size: number; stored?: boolean }[];
  /**
   * The add-on's own: this entry is a file inside the archive set that starts at `index`, at `path`
   * inside it (`listFiles`). Handed to Ether as `release.fileIndex` with `release.fileHint`.
   */
  insideArchive?: boolean;
}

/**
 * Thrown when the plugin needs a host service the runtime does not provide.
 *
 * Distinct from a plain Error so a route can answer 503 with the ticket number
 * instead of pretending the item does not exist.
 */
export class HostServiceMissing extends Error {
  readonly service: string;
  readonly requirement: string;

  constructor(service: string, requirement: string, detail: string) {
    super(`${service} is not available (needs ${requirement}): ${detail}`);
    this.name = "HostServiceMissing";
    this.service = service;
    this.requirement = requirement;
  }
}

type GlobalWithEther = typeof globalThis & { ether?: Host };

/** True when running inside Ether, hosted or over the tunnel. */
export function hasEtherHost(): boolean {
  return typeof (globalThis as GlobalWithEther).ether !== "undefined";
}

/**
 * The runtime host.
 *
 * Cast rather than wrapped: the global is the runtime's object, and copying it
 * into a local shape would drop service properties Ether adds later.
 */
export function etherHost(): Host {
  const raw = (globalThis as GlobalWithEther).ether;
  if (!raw) {
    throw new Error(
      "no host: this module is running outside Ether. Use MemoryHost for tests and the dev server.",
    );
  }
  return withEtherNullsFixed(raw);
}

/**
 * Ether's lists that come back `null` when empty, fixed once at the boundary rather than in each
 * caller: Ether's side is a Go slice that is nil when nothing matches, and a nil slice marshals to
 * JSON `null` rather than `[]`, while the TypeScript shapes say an array.
 *
 * - `kv.list`, when the prefix matches nothing: `cannot read property 'length' of null`, measured
 *   on a real install's first page load, with no data yet.
 * - `kinds.items`' `items`, when no item follows the cursor (`pluginitems/store.go` `KindItems`,
 *   v0.4.1): ThePornDB's sync stopped every run with `cannot read property '0' of null` on a
 *   throwaway install (2026-12-19), reading for a changed Scene whose id sorts after every one held.
 *
 * A wrapper object that passes every other service through untouched, because copying the host
 * into a local shape would drop services Ether adds later.
 */
function withEtherNullsFixed(host: Host): Host {
  const { kv, kinds } = host;
  return {
    ...host,
    ...(kv ? { kv: { ...kv, list: async (prefix: string) => (await kv.list(prefix)) ?? [] } } : {}),
    ...(kinds ? { kinds: kindsFixed(kinds) } : {}),
  } as Host;
}

/**
 * One wrapper per Ether `kinds` object: it is the instance's anchor for what it keeps in memory
 * between requests (`instance-memory.ts`), so a new one each request would forget it all.
 */
const fixedKinds = new WeakMap<KindsService, KindsService>();
function kindsFixed(kinds: KindsService): KindsService {
  let fixed = fixedKinds.get(kinds);
  if (!fixed) {
    fixed = Object.assign(Object.create(kinds) as KindsService, {
      items: async (kind: string, cursor: string, limit: number) => {
        const page = await kinds.items(kind, cursor, limit);
        return { ...page, items: page?.items ?? [] };
      },
    });
    fixedKinds.set(kinds, fixed);
  }
  return fixed;
}

/**
 * The in-memory host lives in `testing/memory-host.ts`, not here.
 *
 * It has to compute MD5, SHA-1 and CRC32 to answer `fetchToCache`, so it imports
 * `node:crypto` and `node:zlib`. This module is reachable from the guest entry
 * point, where neither exists; keeping them apart is what stops a guest import
 * from resolving a built-in it cannot have.
 */

/** One chat message for `ai.complete`. */
export interface AIMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** `ether.ai.complete` (#669). With a `schema` (JSON Schema) the reply is validated and given as `json`. */
export interface AIService {
  complete(request: {
    messages: AIMessage[];
    schema?: Record<string, unknown>;
    maxTokens?: number;
    temperature?: number;
    timeoutMs?: number;
    /**
     * The viewer's search, when asking on an opted-in search route (Ether v0.3.18, #702,
     * `AICompleteRequest.SearchQuery`): required there when the URL has no `?q=` (a GraphQL POST),
     * at most 1,000 bytes; Ether caches the answer per normalized query for 10 minutes.
     */
    searchQuery?: string;
  }): { text: string; json?: unknown } | Promise<{ text: string; json?: unknown }>;
}
