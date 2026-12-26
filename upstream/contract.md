# What this plugin relies on from Ether

**Read at Ether v0.4.1** (tag `v0.4.1`, commit `ddf83ae46`, 2026-12-15), but for "New in v0.4.2",
read at v0.4.2-beta.10 (commit `0e9887a2e`, 2026-12-23): the oldest supported
(`.github/ether-release`, the manifest's `minEther`) and the newest checked (`.github/ether-latest`)
until stable v0.4.2 is out, when every row is read again. `.github/ether-release.sha256` holds its builds.

Each line names where the behaviour is in Ether's source (paths under `internal/` at that tag,
with the symbol), or where it was measured, and where the plugin depends on it. For each new
stable Ether release the `ether-watch` workflow opens an issue and a draft pull request; adopting
it means reading the changes since `.github/ether-latest` against every row here and fixing the rows
that moved, keeping what the oldest supported Ether needs.

## Loading and running

| Behaviour | Ether source or evidence | Plugin |
|---|---|---|
| A hosted plugin is one script run in QuickJS; Ether finds a global `handle`. A top-level `export` is a syntax error. | `exportProbe`, `plugins/wasm/js.go` | `src/entry.ts`, `scripts/build.mjs` |
| The guest has no `URL` or `URLSearchParams`; `TextEncoder`, `atob` and friends may be missing or slow. | Measured on the first install | `httpParts` in `src/qs.ts`, `src/sources/bytes.ts` |
| `toLocaleString` ignores the locale. | Measured on v0.3.15 | `n` in `src/numbers.ts` |
| Limits come from `runtime.limits` in the manifest, each capped by the Owner's ceilings; `poolSize` up to the Owner's ceiling (4 by default, at most 16). Memory is per instance, so in-memory caches are per instance and kv is shared. | `runtimeLimitsWithCeilings`, `plugins/runtime_limits.go`; `wasm.MaxPoolSize` | `manifest.json`, `DECLARED_LIMITS` in `src/limits.ts`, `src/instance-memory.ts` |
| Each route has its own deadline: `/ether/health` and `/ether/configure` 5 s, `/ether/view/` and `/ether/options/` 2 s, `/ether/test` 15 s, a resolve 12 s, an adapter request and a schedule 30 s; jobs, actions, `/ether/v1/setup/` and `/ether/event` run on the granted `deadline`. A timed-out call is recorded as slow and costs only its instance (#628). | `DeadlineFor`, `GrantedLimitsPath`, `plugins/wasm/background.go`; `Call`, `plugins/manager.go` | `IMAGE_TIMEOUT_MS` in `src/stash/images.ts`, `src/playback/call-clock.ts`, `src/words/inline.ts` |
| Host calls are synchronous: `Promise.all` over them runs one at a time. Per call: `http.fetch` 60 s, `http.fetchMany` 2 min, `sources.resolve` and `ai.complete` 35 s, `media.probe` 15 s, `folders.*` and `cache.*` 10 min, the rest 30 s. | `hostCallTimeout`, `plugins/wasm/wasm.go` | `src/http-many.ts`, `src/playback/call-clock.ts` |
| A host call past its time throws `host call <name> exceeded its 30 s deadline`, or `host call timed out` for a deadline met further in; when the whole request is over, `call exceeded its … deadline` or `context canceled`, and no host call answers after it. The database's own words (`canceling statement due to …`, `interrupted (9)`, `sql: transaction has already been committed or rolled back`) can come instead (read at v0.4.2-beta.10). | `dispatch`, `timeoutMessage`, `plugins/wasm/wasm.go`; `mapHostError`, `plugins/hosted.go` | `src/ether-error.ts` |
| Five failures within ten minutes, with no success between, disable the plugin. Pool waits (`ErrPoolBusy`), calls cut by a restart, and temporary upstream failures (429, 503, `rate_limited`, `upstream_unavailable`) do not count. | `recordFailure`, `recordUnhealthy`, `plugins/manager.go` | StashDB trouble never fails a call (`src/catalogue/job.ts`); a work step that throws ends its run with a line (`jobCall` in `src/plugin.ts`) |
| `minEther` makes an older Ether refuse the install (409 `plugin_needs_newer_ether`). | `CheckMinEther`, `plugins/manifest.go` | `manifest.json`; `test/manifest.test.ts` |

## Ether's own routes

| Route | Contract | Source | Plugin |
|---|---|---|---|
| Any `/ether/*` error | Status ≥ 400 with `{"error":{"code","message"}}` | `plugins/kit/check.go` | `pluginError` in `src/http.ts` |
| `/ether/health`, `/ether/view/`, `/ether/action/`, `/ether/job/`, `/ether/schedule/`, `/ether/event`, `/ether/test`, `/ether/configure`, `/ether/options/`, `/ether/v1/setup/`, `/ether/v1/kinds/` | Ether parses the body itself: it must be a JSON object, not a JSON string. A string fails silently (a schedule's `{job}` is ignored), a resolve with "cannot unmarshal string into … KindResolveResponse", since v0.4.1 every settings save with 500, and health (`{status, reason}`; only `attention` and `error` are shown) as Healthy. | `runScheduledCall`, `plugins/events.go`; `configureResponse`, `CheckHealth`, `plugins/install.go` | `forEther` in `src/plugin.ts`, for every `/ether/` route |
| `GET /ether/health` | `{status, reason}`; status `ok`, `attention` or `error`. `attention` is recorded with its reason and counts no failure; `error` marks the plugin failing. | `CheckHealth`, `plugins/install.go`; `plugins/kit/check.go` | `health` in `src/plugin.ts` |
| `POST /ether/test` | `{ok, message}` | `TestResult`, `plugins/install.go` | `testVerdict` in `src/status/test-button.ts` |
| `POST /ether/configure` | `{errors: {}}`; the save waits for it, and a non-2xx or unreadable reply fails the save | `configureResponse`, `plugins/install.go` | `src/plugin.ts` |
| `GET /ether/options/<key>?q=` | The choices of a `search` setting as the Owner types | `Options`, `plugins/install.go` | `scopeOptions` in `src/catalogue/scope-options.ts`, `indexerOptions` in `src/playback/indexers.ts`, `editorOptions` in `src/local/pickers.ts` |
| Pages (`/ether/view/<key>`) | 2 s. A top-level `job` in the answer starts that job, so a page never carries one. | `QueueViewJob`, `plugins/action_jobs.go` | `src/status/page.ts`, `src/status/diagnostics.ts`, `src/local/page.ts` |
| Actions (`/ether/action/<key>`) | Ether starts a `{job}` the answer names, as interactive (no yielding to playback); the console shows `toast`. | `handleAction`, `plugins/http.go` | `src/work/status.ts`, `src/catalogue/sync-now.ts`, `src/local/` |
| Schedule (`/ether/schedule/work`, every 15 min, the shortest Ether allows) | Answering `{job}` makes Ether start that job | `runScheduledCall`, `plugins/events.go`; `ether.schedule[].every`, `plugins/manifest.go` | `workSchedule` in `src/work/job.ts` |
| Jobs (`/ether/job/work`, `/ether/job/run-now`, `/ether/job/prepare`) | `{progress, done?, continueInMs?, continuation?, label?}`; Ether calls again after `continueInMs` with the last `continuation` (≤ 64 KiB). A `progress` or `failed` over 1,024 bytes fails the job. Two jobs per plugin at once, a third refused, not queued; a Play's job has four places of its own. A scheduled job yields to playback. | `runActionJob`, `startResolverJob`, `ActionJobConcurrency`, `ResolverJobConcurrency`, `plugins/action_jobs.go` | `src/work/job.ts`, `src/work/run-now.ts`, `prepare` in `src/playback/resolve.ts`, `fitJobReply` in `src/job-reply.ts`, `withJobLabel` in `src/plugin.ts` |
| `POST /ether/event` | `{events: [{id, name, payload}]}`; the ids answered in `{ack}` are not delivered again | `DeliverOutbox`, `plugins/events.go` | `foldersChangedEvent` in `src/local/roots.ts` |
| `POST /ether/v1/setup/stashdb` (the StashDB card's test) | POST with no body; Ether reads `ok` only | `handleContentIntegration`, `plugins/content_integrations.go` | `keyTest` in `src/status/test-button.ts` |
| `POST /ether/v1/kinds/scene/resolve` | `{sources}`, or `{pending, retryInMs, job}` (with `sources` to try first), or `{sources: []}`; Ether ignores anything else. Ether retries a pending resolve for up to 25 s, then answers the client 503 "preparing". It sends `source` for a source-scoped ticket, and `client.exclude` with the releases that failed (`client.host_refused`, those it refused at open, for 10 minutes). It reopens a working source for 15 minutes without asking. | `KindResolveRequest`, `KindResolveResponse`, `core/kinditem.go`; `ResolverTotal`, `plugins/pending.go`; `plugins/adapters/kindresolver.go`, `kindresolver_refused.go`; `defaultKindCandidateCacheTTL` | `resolve` in `src/playback/resolve.ts` |
| A source | `pattern: "release"` with `release` (`infoHash`, `magnet`, `torrentRef`, `nzbRef`, `candidate`, `file`/`fileIndex`/`fileHint`); `pattern: "file"` with an absolute `path` inside a picked folder; `durationSec` with `durationToleranceSec` makes Ether refuse a copy of another length; `tier` lets Ether reorder equal sources by measured speed | `PlayableSource`, `core/kinditem.go`; `releaseFromHint`, `plugins/adapters/kindresolver.go` | `toSource` in `src/playback/resolve.ts`, `localFileSources` in `src/local/sources.ts` |

## The frontend adapter

| Behaviour | Source | Plugin |
|---|---|---|
| Requests arrive as `/ether/v1/frontend/stash/<path>` | `pluginPath`, `plugins/frontendadapter/adapter.go` | `routeOf` in `src/plugin.ts` |
| Every path under the mount is relayed, `/stash/ether/…` included, so any Viewer's token reaches `/ether/v1/frontend/stash/ether/…` | `proxyHandler`, `plugins/frontendadapter/proxy.go` | adapter paths go to the Stash routes only (`handle` in `src/plugin.ts`) |
| The proxy writes the body verbatim, so JSON must leave as an object | Measured on v0.3.15 | `forEther` in `src/plugin.ts` |
| `auth: "ether_token"`: a sign-in from Connect apps; the client sends it as Bearer or Basic. Ether answers 401 without it, before the plugin. | `authenticate`, `plugins/frontendadapter/auth.go` | `manifest.json` |
| `X-Ether-Viewer` names the Viewer (numeric id) and `X-Ether-Origin` the address the app used; Ether sets both and never copies a client's | `outboundHeaders`, `plugins/frontendadapter/headers.go` | `viewerOf` in `src/stash/viewer-state.ts`, `src/playback/away.ts` |
| A `media` reply (`{itemRef, partIndex?, source?}`, no body): Ether serves the Scene at the adapter URL with Range, checking on every request that the Viewer may see it (404 otherwise); `source` opens that source alone | `FrontendMedia`, `plugins/contract.go`; `writeHostMedia`, `plugins/frontendadapter/hostmedia.go` | `/scene/<id>/stream` and Local Scene pictures in `src/stash/routes.ts` |
| A `blob` reply (`{libraryKey, ref}`) has no `body` key at all (`body: ""` is 502 "invalid blob response"), and Ether checks it against the library only, not the Scene | `writeBlob`, `plugins/frontendadapter/blob.go`; `OpenFrontendBlob`, `app/frontend_adapter.go` | `withoutBodyWhenBlob` in `src/plugin.ts`, `blobReply` in `src/stash/routes.ts` |
| A ticket from `frontend.streamURL` during an adapter request is `/stash/.ether-media/<ticket>`, served before the adapter's auth; it lives 2 minutes and renews while its prepared play is live (#1413, #1451) | `proxyHandler`; `DefaultStreamTicketTTL`, `renew`, `plugins/frontendadapter/tickets.go` | `ticketURL` in `src/stash/stash-scene.ts` |
| `searchPaths: ["/graphql"]` with `permissions.ai: "complete+search"`: `ai.complete` is allowed on that path with a non-empty `searchQuery`, 10 a minute per Viewer, 20 s, answers cached 10 minutes per query; refused on every other client path | `isFrontendAdapterSearchPath`, `isClientRequestPath`, `DefaultAISearchCompletePerMin`, `plugins/host_ai.go` | `src/words/inline.ts`, `src/words/model.ts` |
| `present.adapterOnly` keeps the Scenes and Performers out of Ether's own apps | `AdapterOnly`, `core/library.go` | `manifest.json` |

## Plugin setup (read at v0.4.1)

| Behaviour | Source | Plugin |
|---|---|---|
| `contributes.setup`: `intro` and `closing`, and `steps` with a title ≤ 60 and a one-paragraph body ≤ 300 (Markdown links), button labels ≤ 40, `fieldHelp` ≤ 120, sentence case, no dashes, `!`, "just", "simply" or "easily". A `waitFor` or `link` step needs a `test`. | `validateSetup`, `plugins/setup.go`; `LintCopy`, `plugins/manifest.go`; `SetupMeta`, `plugins/contract.go` | `manifest.json`; `test/guided-setup.test.ts` |
| A step's test is `POST <test>` with `{step, fields}` (non-secret fields only), 20 s; Ether reads `{ok, detail, fields}` itself and masks the plugin's known secrets in `detail`. A result changes only when the wizard asks. | `TestSetupStep`, `saveSetupTestResult` | `src/status/guided-setup.ts`, `keyTest` in `src/status/test-button.ts` |
| A `waitFor` step's test runs every 4 s while the drawer is open on it; an unchanged answer is not written again. | `SetupWizard.tsx` (`web/`), `saveSetupTestResult` | the tests read small records, no network |
| A step's action is `POST /ether/action/<key>` with `{}`; Ether reads `{ok, detail, toast, job}`, `toast` a string. | `RunSetupAction` | `setupBuildAction` in `src/status/guided-setup.ts` |
| A required step not passed or skipped hides the plugin's libraries and stops their sync. | `SetupBlockers`; `recordAllowsCatalogSync`, `plugins/adapters/kindcatalog.go` | only `stashdb` is required |
| The drawer's Overview tab always has a "Plugin setup" row ("Continue setup" while a step is neither passed nor skipped) that opens the guided set-up again, on step 1 once every step has passed; a passed step keeps its action's button. Plugin pages are in no menu: only search and links reach them. (v0.4.2-beta.10) | `openSetup`, `InstalledPluginDrawer.tsx`; `SetupWizard.tsx`; `extend-nav.test.tsx` (`web/`) | `SETUP_PLACE` in `src/catalogue/scope.ts` |
| A `grant: "folders"` step picks the folders the plugin may read (needs `permissions.folders: "read"`) | `validateSetup` | the `folders` step |
| An `appToken` step makes a Connect apps sign-in for a Viewer; its Server address is the adapter's path prefix (`/stash`), no `/graphql`. | `adapterServerURL`, `admin/connect_apps.go` | `POST /` answered as `/graphql`, `src/stash/routes.ts` |
| A plugin's frontend adapter starts turned off: until the Owner turns it on in **Apps** (`PUT /api/frontends/{id}/enabled`), its path answers 404 and Connect apps cannot make a sign-in for it ("app unavailable"). | `frontendControl.Toggle`, `app/frontend_admin.go`; `admin/connect_apps.go` | the `stashflow` step links `/apps/plugin:community.fizzwhirl.adult-scenes:stash` |
| Settings: `multiSelect` with `search`, `advanced` groups, and `visibleWhen: {key, equals \| in}` (#1464, v0.4.1), linted at install | `lintSettingsVisibility`, `plugins/manifest.go` | `settings.schema.json` |

## Host calls

| Call | What the plugin relies on | Source | Plugin |
|---|---|---|---|
| `kv.get`, `kv.put`, `kv.delete` | Durable and shared by all instances. 50 MiB and 10,000 keys per plugin, counting 256 bytes per key; a put past either fails with `plugins: storage quota exceeded` and writes nothing. No per-value limit besides that. | `plugins/store.go` (`KVQuotaBytes`, `KVQuotaKeys`, `KVKeyChargeBytes`, `kvPut`), `plugins/contract.go` (`ErrQuotaExceeded`) | `src/storage.ts`, `src/playback/store.ts`, `src/stash/viewer-state.ts` |
| `kv.list(prefix)` | Every key under the prefix; answers `null`, not `[]`, when nothing matches | `kvList`, `plugins/store.go` (a Go nil slice) | `withKvListFixed` in `src/host.ts` |
| `kv.usage()` | `{bytes, keys, quotaBytes, quotaKeys}`, the same sums `kvPut` checks | `kvUsage`, `plugins/store.go` | `kvUsage` in `src/storage.ts` |
| `secret.get` | A declared secret setting. One never saved throws `unavailable: secret <name> is not saved`; any other failure means it could not be read. | `permissions.secrets`; `secretFromSettings`, `plugins/host.go` | `readSecret` in `src/secret.ts` |
| `settings.get` | The Owner's settings as an object | | `src/catalogue/filters.ts`, `src/playback/indexers.ts`, `src/local/scan.ts`, `src/hints/providers.ts` |
| `log(text)` | Stored as `info: <text>`, cut at 2,000 bytes; the newest 200 lines kept | `Log`, `plugins/host.go`; `LogsCap`, `plugins/store.go` | `src/job-reply.ts` |
| `http.fetch` | Only the hosts in `permissions.network`. Honours `timeoutMs` (30 s unset, 60 s at most); text comes back as text, anything not UTF-8 as `bodyBase64`; capped at 10 MiB whatever `fetchBytes` grants | `FetchResult`, `plugins/hosted.go`; `clampHostHTTPFetchTimeout`, `plugins/host_fetch_many.go`; `wasm.MaxFetchBodyBytes` | `src/stashdb/client.ts`, `src/stash/images.ts`, `src/hints/tpb.ts` |
| `http.fetchMany(requests)` | Up to 64 requests in one call, 8 at once, 6 per origin across the server; one answer or error each, in order | `plugins/host_fetch_many.go` | `src/http-many.ts` |
| `cache.put` | Answers `{blob: "<ref>"}`, not a bare string; with `{durable: true}` the blob is never evicted (`permissions.storage: "durable"`) | `plugins/wasm/js.go`, `plugins/host_storage.go` | `blobRef` in `src/stash/images.ts`, `src/playback/pack-store.ts` |
| `cache.open`, `cache.delete`, `cache.usage({durable: true})` | A blob's bytes; deleting one; `{bytes, files, quotaBytes, quotaFiles}` against the Owner's durable quota | `CacheUsage`, `plugins/host_storage.go` | `PackStore` in `src/playback/pack-store.ts` |
| `cache.rasterize(libraryKey, name, sourceBlob, {width, height, format})` | SVG up to 512 KiB, sides up to 2048; a refused document throws "artwork: SVG cannot be safely rasterized". Answers `{blob, contentType, width, height, size}`. | `CacheRasterize`, `plugins/host_data.go`; `artwork/svg.go` | `svgLogo` in `src/stash/images.ts`, `src/local/pictures.ts` |
| `frontend.streamURL(itemRef, {source?, fallback?, absolute?})` | A short-lived, Viewer-scoped ticket URL. `source` opens that source first, and with `fallback: true` the others after it; `absolute` prefixes the address the app used (`X-Ether-Origin`, else the adapter's published address). Unknown options are refused. | `StreamURLWithOptions`, `plugins/host_kinds.go`; `adapterStreamOrigin`, `app/frontend_adapter.go`; `OpenKindPartSourceWithFallback`, `matchPlayableSource`, `plugins/adapters/kindresolver.go` | `ticketURL` in `src/stash/stash-scene.ts`, `src/stash/kodi.ts`, `src/playback/choice.ts` |
| `kinds.upsert`, `kinds.delete` | At most 1,000 items per upsert (`MaxKindUpsertItems`); fields replaced on every write; ids must match `^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$`; `sync.undo: "ids"` keeps no copy of replaced items | `plugins/host_kinds.go`; `ValidExternalID`, `core/kinditem.go` | `src/catalogue/job.ts`, `src/catalogue/performers.ts`, `src/playback/availability.ts` |
| `kinds.items(kind, cursor, limit)` | Works from jobs, applies no Rules, pages by external id; its `total` is Ether's own count of the kind | `KindItems`, `plugins/host_kinds.go`; `countKindItems`, `pluginitems/sync.go` | `src/catalogue/job.ts`, `src/stash/counts.ts`, `src/playback/recheck.ts` |
| `kinds.browse` | Only while answering an adapter request, as that Viewer, with the library's Rules applied. Facets (OR within a field, AND across), `allFacets`, `excludeFacets`, `anyGroups` (≤ 32), `empty`, `excludeQuery`, `lo..hi` ranges, `total` (`exact`, `cheap`, `none`); sorts by declared item columns and `field:<key>` for indexed number and date fields; limit at most 1,000. A text `query` is answered best first whatever `sort` asks, and from the first whatever `cursor`: neither reaches its search; its facets do. | `KindBrowse`, `plugins/host_kinds.go`; `KindBrowseRequest`, `core/kinditem.go`; `pluginitems/browse.go`, `MaxBrowseLimit`; `adapterKindBrowse`, `app/frontend_adapter.go` | `src/stash/graphql.ts`, `src/stash/criteria.ts`, `src/stash/scenes.ts`, `src/stash/directory.ts`, `src/stash/paging.ts` |
| `kinds.state`, `kinds.played`, `kinds.rate` | The adapter Viewer's plays and ratings (0–10) in Ether's own stores, at most 500 ids a call | `plugins/host_viewer_state.go` (`MaxKindStateIDs`) | `etherStateOf` in `src/stash/viewer-state.ts` |
| `sources.resolve` | `indexer_search` with category `adult`, with a term or none for the newest, `firstResults`, `skipIndexers`; results carry the Owner's quality-profile `score` and `cachedBy`. `debrid_check` by info hashes (`cachedOnly` the Owner's policy); `release_files` by candidate or info hash; `indexers` and `debrid` read the Owner's set-up. A scheduled job's `indexer_search` with a term asks no indexer: it answers from saved results, each indexer with none `skipped`. Needs `permissions.sources` and the `kind_resolver` capability. | `UnattendedIndexerSearch`, `core/indexer_purpose.go`; `ResolveSourcesWithResult`, `plugins/host_kinds.go`; `plugins/adapters/kindresolver.go`; `SourceQuery`, `core/kinditem.go` | `src/playback/search.ts`, `src/playback/feed.ts`, `src/playback/pack-leads.ts`, `src/playback/indexers.ts`, `src/status/guided-setup.ts` |
| `sources.resolve({kind: "usenet_check", candidate, probe?})` | One candidate with `usenetCheck: {available, checked, missing, cached?, playbackFailed?, reason?, checkedAt?}`, per file when `fileIndex` names one, and with `probe: true` its length. Verdicts cached per NZB and file. On request paths 20 a minute per plugin, then `rate_limited`; in background calls (schedules, scheduled jobs) only with `"search+check"`, within the Owner's daily allowance (20 by default; a cached verdict is free). | `ResolveSourcesWithResult`, `DefaultUsenetCheckPerMin`, `isBackgroundCall`, `plugins/host_kinds.go`; `checkUsenetCandidate`, `plugins/adapters/kindresolver_usenet_check.go`; `DefaultPluginUsenetChecksPerDay`, `config/availability.go` | `checkRound` in `src/playback/usenet.ts`, `src/playback/prepare.ts` |
| `media.probe(source)` | Length and picture size of a source; refused on Viewer and client paths (resolve, pages, adapter requests), so only from jobs and actions | `MediaProbeAllowedPath`, `plugins/host_media.go` | `src/playback/length-check.ts`, `src/local/claim.ts`, `src/local/moves.ts` |
| `ai.complete` | The Owner's language model (`permissions.ai`), 20 a minute per plugin, 30 s; on adapter search paths see above | `plugins/host_ai.go` (`DefaultAICompletePerMin`, `DefaultAITimeout`) | `src/matching/tiebreak.ts`, `src/playback/pack-ai.ts`, `src/words/model.ts`, `src/model-ledger.ts` |
| `folders.roots()` and the `plugin.folders.changed` event | The folders the Owner picked for the plugin (#883) | `FoldersRoots`, `plugins/folder_list.go`; `EventPluginFoldersChanged`, `plugins/contract.go` | `src/local/roots.ts` |
| `folders.list`, `folders.stat` | Name-sorted pages `{entries, nextCursor, truncated}`; one entry's size and time | `FoldersList`, `plugins/folder_list.go`; `FoldersStat`, `plugins/host.go` | `src/local/scan.ts`, `src/local/claim.ts` |
| `folders.hashStart`, `folders.hashPoll`, `folders.hashCancel` | A file's `md5` or Stash-compatible `phash` as a job polled across calls and cancelled on timeout | `FoldersHashStart`, `FoldersHashPoll`, `FoldersHashCancel`, `plugins/hash_jobs.go` | `src/local/claim.ts` |
| `folders.frame` | A frame of a Local file as a PNG blob ref | `FoldersFrame`, `plugins/folder_video.go` | `src/local/frames.ts` |

## New in v0.4.2

Read at v0.4.2-beta.10.

| Behaviour | Source | Plugin |
|---|---|---|
| `hidden: true` on an upserted item leaves it out of Ether's own browse, search and shelves. `kinds.items`, the adapter's `kinds.browse` and direct reads still have it, so the adapter keeps its own filter. A write without it lists the item again (ether#1801). | `docs/plugin-kinds.md`; checked on a test Ether | `src/local/file-marks.ts` |
| `allowStereo: true` on a resolve reply lets an automatic Play open its sources read as 3D (ether#1803) | `ResolveAllowStereo`, `plugins/adapters/kindresolver.go` | `resolve` in `src/playback/resolve.ts` |
| `art[].blobRef` in place of `url`: a stored image as an item's artwork (ether#1802) | `validateKindItem`, `plugins/host_kinds.go` | `src/local/scenes.ts` |
| `frontend.artURL({blobRef, absolute})`: a link to a stored image that needs no sign-in, for 20 minutes, minted only while answering an adapter request. Any query on it answers 404. | `adapterDirectoryArtwork`, `ServeAdapterArtwork`, `app/frontend_adapter_art.go` | `src/stash/kodi-pictures.ts` |
| `visibleWhen` can name a field an integration card owns: `equals: true` while it is saved, in the Settings drawer and guided set-up (ether#1807). A field takes one condition. | `IntegrationSettingPresence`, `plugins/content_integrations.go`; checked on a test Ether | `settings.schema.json`; `test/settings-visible.test.ts` |

## Upstream changes not used yet

- ether#1446 (v0.4.2): a set-up step can pair an app (`pairing: {adapter}`). StashFlow cannot pair, so
  the app step hands out a sign-in to paste.
- ether#1505 (v0.4.2): adapter plays count as started,
  and watched time, resume and completion need `frontend.streamURL(item, {deviceName})` and
  `frontend.reportPlayback`. Adopting it adds a row under Host calls.
