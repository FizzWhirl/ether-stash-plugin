// The owner's page, "Diagnostics" (`/ether/view/diagnostics`, `contributes.pages`): numbers for
// tracking down a problem, which an Owner never needs to open. The catalogue job's last error and
// its Scene counts, playback (stored Releases and packs, with "Count Releases now"; how full the
// Release store is; Favourites' Packs: Packs kept, their blob space, Scenes Available from Packs,
// and the Usenet checks waiting, read live, with a pointer to Ether's daily budget), Scenes
// Prepared ahead, the language model and the words search learned (with "Clear learned words"),
// the local scan's counts (`localScanCountRows`, which the Local library page does not show), and
// storage by key prefix. What an Owner acts on is the Status page (`page.ts`). A ViewSpec
// document: labels are `$t:` keys, everything that changes is data.
//
// **Cheap, as Status is.** Ether gives a view 2 s (`DeadlineFor`), so rendering makes no network
// call and reads only small keys: at most 12 `kv.get`s, one `kv.list` of key names and `kv.usage`
// (test/diagnostics.test.ts). What would mean reading the 256 Release buckets (up to 32 MiB) comes
// from a summary (`status/playback`) that `countPlayback` writes, on this page's "Count Releases now"
// action.
//
// **Only what Ether's console does not show:**
// Ether shows no storage quota or key count, model call counts or host features. The `ai` and
// `ai.search` grants are Ether's (Settings, More options). Ether's Settings drawer holds no
// buttons, so the two repair actions are buttons here.

import { readThePornDBSync, thePornDBSyncFailure } from "../theporndb/sync.ts";
import { everythingLeftOut, type LeftOut } from "../theporndb/left-out.ts";
import type { Host, KvUsage } from "../host.ts";
import type { CatalogueSourceName } from "../catalogue/source.ts";
import { isSaved } from "../secret.ts";
import { readApiKey } from "../stashdb/key.ts";
import { readThePornDBKey } from "../theporndb/key.ts";
import { lastCallTiming } from "../catalogue/job.ts";
import { readState, type CatalogueState } from "../catalogue/state.ts";
import { n } from "../numbers.ts";
import { timingLine } from "../catalogue/build-timing.ts";
import { readMeta, recountCursor, recountGaveUp, type CountsMeta } from "../stash/counts.ts";
import { dueRetries, readPrewarmState } from "../playback/prewarm-queue.ts";
import { ModelLedger, SEARCH_CALLER, WORDS_CALLER } from "../model-ledger.ts";
import { plural } from "../actions.ts";
import { TRIED_KEY, TRIED_TTL_MS } from "../words/inline.ts";
import { CLEAR_WORDS_ACTION, readLearnedEntries, readMisses, type LastRun } from "../words/learned.ts";
import { fullness, kvUsage, NEAR_FULL, RELEASE_BUCKET_BYTES } from "../storage.ts";
import { FEED_STATE_KEY, type FeedState } from "../playback/feed.ts";
import { DAILY_BUDGET_HINT, packChecksOutlook, type PackChecksOutlook } from "../playback/pack-checks.ts";
import { startsNow } from "../playback/store.ts";
import { localScanCountRows } from "../local/page.ts";
import { readJSON } from "../storage.ts";
import { button, kib, mib, otherPages, PAGES_PANEL, pct, row, table, when, whenIso, type PageRow, type Row } from "./view.ts";

export const DIAGNOSTICS_PAGE = "/ether/view/diagnostics";
/** Counts stored Releases, packs and tie-breaker answers (`countPlayback`). */
export const COUNT_ACTION = "status-count";
/** What `countPlayback` found, for the page. */
export const PLAYBACK_KEY = "status/playback";

export const DIAGNOSTICS_SPEC = {
  specVersion: 1,
  layout: "detail",
  header: [{ kind: "page-header", title: "$t:diagnosticsTitle", description: "$t:diagnosticsDescription" }],
  body: [
    { kind: "panel", title: "$t:statusCataloguePanel", blocks: [table("catalogue")] },
    { kind: "panel", title: "$t:statusPlaybackPanel", blocks: [table("playback"), button("$t:statusCountNow", COUNT_ACTION)] },
    { kind: "panel", title: "$t:diagnosticsPreparedPanel", blocks: [table("prepared")] },
    { kind: "panel", title: "$t:statusModelPanel", blocks: [table("model"), button("$t:statusClearWords", CLEAR_WORDS_ACTION)] },
    { kind: "panel", title: "$t:localScanPanel", blocks: [table("scan")] },
    {
      kind: "panel",
      title: "$t:statusStoragePanel",
      blocks: [
        table("storage"),
        {
          kind: "table",
          variant: "app",
          rows: { $: "prefixes" },
          rowKey: { $: "key" },
          columns: [
            { header: "$t:statusPrefix", cell: { kind: "text", field: { $: "label" } } },
            { header: "$t:statusKeys", align: "right", cell: { kind: "text", field: { $: "keys" }, numeric: true } },
            { header: "$t:statusSize", cell: { kind: "text", field: { $: "size" } } },
          ],
        },
      ],
    },
    PAGES_PANEL,
  ],
} as const;

// ---- The playback summary -----------------------------------------------------------------------

/** What `countPlayback` stores under `PLAYBACK_KEY`. */
export interface PlaybackSummary {
  at: number;
  /** Scenes with a Release record (searched), and those with Releases (Available). */
  scenes: number;
  available: number;
  /** Characters stored per prefix, as measured (about bytes: keys are mostly ASCII). */
  bytes: Record<string, number>;
  packs: { usenet: number; torrent: number };
  /** The durable blob bytes the kept Packs use (their index entries' `z`). */
  packBytes: number;
  /** Scenes Available through a short Pack Release (`PackFileRef`, a Pack file its blob holds). */
  fromPacks: number;
  /** The largest Release bucket, in characters: a bucket past `RELEASE_BUCKET_BYTES` drops Scenes. */
  releasesFullest: number;
  /** The language model's remembered answers inside packs (`pack-ai/`). */
  answers: number;
}

const count = (raw: string, re: RegExp) => raw.match(re)?.length ?? 0;

/** A Release bucket's Scenes that start at once from a Pack Release alone. */
function availableFromPacks(raw: string): number {
  let bucket: Record<string, { releases?: unknown[] }>;
  try {
    bucket = JSON.parse(raw);
  } catch {
    return 0;
  }
  let n = 0;
  for (const record of Object.values(bucket)) {
    const packs = (record?.releases ?? []).filter((r) => typeof (r as { p?: unknown } | null)?.p === "string");
    if (packs.length > 0 && startsNow({ releases: packs } as Parameters<typeof startsNow>[0])) n++;
  }
  return n;
}

/** A Pack index bucket's blob bytes: the `z` of each entry with a blob (`b`); an entry holds no object. */
function blobBytes(raw: string): number {
  let bytes = 0;
  for (const [, entry] of raw.matchAll(/[{,]"(?:n#|[hm]:)[^"]*":\{([^}]*)\}/g)) {
    if (!entry!.includes('"b":')) continue;
    bytes += Number(/"z":(\d+)/.exec(entry!)?.[1] ?? 0);
  }
  return bytes;
}

/**
 * Reads every Release bucket, pack bucket and tie-breaker bucket once (up to ~34 MiB) and stores
 * the counts for the Diagnostics page. Only from its action, never from a view.
 */
export async function countPlayback(host: Host, now = Date.now()): Promise<PlaybackSummary> {
  const summary: PlaybackSummary = { at: now, scenes: 0, available: 0, bytes: {}, packs: { usenet: 0, torrent: 0 }, packBytes: 0, fromPacks: 0, releasesFullest: 0, answers: 0 };
  const add = (prefix: string, raw: string) => (summary.bytes[prefix] = (summary.bytes[prefix] ?? 0) + raw.length);
  for (const key of await host.kv.list("releases/")) {
    const raw = await host.kv.get(key);
    if (!raw) continue;
    add("releases/", raw);
    // `"releases":[` cannot appear inside a string value: JSON escapes the quotes there.
    const scenes = count(raw, /"releases":\[/g);
    summary.scenes += scenes;
    summary.available += scenes - count(raw, /"releases":\[\]/g);
    summary.fromPacks += availableFromPacks(raw);
    summary.releasesFullest = Math.max(summary.releasesFullest, raw.length);
  }
  // A pack kept is a Pack index entry pointing to its durable blob (`PackStore`). Its key is its
  // `keptKey`: `n#…` for an NZB, `h:…` or `m:…` for a torrent; an entry holds no object.
  for (const key of await host.kv.list("pack-index/")) {
    const raw = await host.kv.get(key);
    if (!raw) continue;
    add("pack-index/", raw);
    summary.packs.usenet += count(raw, /[{,]"n#[^"]*":\{[^}]*"b":/g);
    summary.packs.torrent += count(raw, /[{,]"[hm]:[^"]*":\{[^}]*"b":/g);
    summary.packBytes += blobBytes(raw);
  }
  for (const key of await host.kv.list("pack-ai/")) {
    const raw = await host.kv.get(key);
    if (!raw) continue;
    add("pack-ai/", raw);
    summary.answers += count(raw, /"[^"|]*\|[^"]*":\[/g);
  }
  try {
    await host.kv.put(PLAYBACK_KEY, JSON.stringify(summary));
  } catch {
    // A summary only: the page says it was not counted.
  }
  return summary;
}

// ---- Sections -----------------------------------------------------------------------------------

/** What ThePornDB fails on while it answers for the rest (`theporndb/left-out.ts`): how many, the first few, and why. */
function leftOutLine(all: LeftOut[]): string {
  const named = all.slice(0, 3).map((e) => `${e.what} (${e.why})`).join("; ");
  return `${n(all.length)} left out, tried again within the hour or the next day: ${named}${all.length > 3 ? "; and more" : ""}`;
}

type ThePornDBError = NonNullable<Awaited<ReturnType<typeof thePornDBSyncFailure>>>;

/** Each connected source's last sync error in full, how far StashDB has synced, and the Scene counts (the facet numbers). */
function catalogueRows(state: CatalogueState, thePornDB: ThePornDBError | null, connected: Record<CatalogueSourceName, boolean>, meta: CountsMeta | null, thePornDBSynced: boolean, now: number): Row[] {
  const rows: Row[] = [];
  const errorRow = (key: string, label: string, error: string | null, synced: boolean) => {
    if (error !== null) rows.push(row(key, label, error, "negative"));
    else rows.push(synced ? row(key, label, "None since the last finished sync", "positive") : row(key, label, "None, and no sync has finished yet", "muted"));
  };
  if (connected.stashdb) {
    const at = whenIso(state.lastError?.at ?? null, now);
    errorRow("error", "Last StashDB sync error", state.lastError && `${at ? `${at}: ` : ""}${state.lastError.message}`, state.lastFinished !== null);
  }
  if (connected.theporndb) errorRow("theporndb-error", "Last ThePornDB sync error", thePornDB && `${when(thePornDB.failedAt, now)}: ${thePornDB.lastError}`, thePornDBSynced);
  const since = whenIso(state.scenesSince, now);
  if (since) rows.push(row("since", "Synced up to", since));
  // Recounted from Ether when a walk could not count them.
  const gaveUp = recountGaveUp(meta);
  if (gaveUp) rows.push(row("counts", "Scene counts", `Recounting from Ether failed; trying again within a day (${gaveUp})`, "warning"));
  else if (recountCursor(meta)) rows.push(row("counts", "Scene counts", "Being recounted from Ether", "default"));
  else if (meta?.live) {
    const at = whenIso(meta.live.at, now);
    const cover = meta.live.coverage < 1 ? `, from ${pct(meta.live.coverage, 1)} of the library` : "";
    rows.push(row("counts", "Scene counts", `Counted ${at ?? "earlier"}${cover}`));
  } else rows.push(row("counts", "Scene counts", meta?.next ? "Being counted by the import" : "Not counted yet", "muted"));
  const call = lastCallTiming(state);
  if (call) rows.push(row("call", "Last call of the run under way", call));
  // Where the last whole build's time went: what building it elsewhere could save (`build-timing.ts`).
  const build = state.lastBuild;
  if (build?.finishedAt) rows.push(row("build", "Last full build", `${timingLine(build, "Scenes")}; finished ${when(build.finishedAt, now)}`));
  return rows;
}

/** The Release store's keys, `releases/00` to `releases/ff` (`bucketOf`). */
const RELEASE_BUCKETS = 256;
/** A Release bucket this full or fuller is about to drop Scenes (`trim`). */
const RELEASE_KEY_NEAR_FULL = 0.9;

/** "Favourites' Packs": what the feature keeps, from the count, and the Usenet checks waiting, read now. */
function favouritesPacksRow(summary: PlaybackSummary | null, checks: PackChecksOutlook): Row | null {
  const waiting = plural(checks.waiting, "Usenet check", "Usenet checks") + " waiting";
  const hint = checks.pastTheDay ? `. ${DAILY_BUDGET_HINT}` : "";
  const tone = checks.pastTheDay ? "warning" : "default";
  if (!summary) return checks.waiting > 0 ? row("favPacks", "Favourites' Packs", `Not counted yet; ${waiting}${hint}`, tone) : null;
  const kept = summary.packs.usenet + summary.packs.torrent;
  const fromPacks = `${plural(summary.fromPacks, "Scene", "Scenes")} Available from Packs`;
  return row("favPacks", "Favourites' Packs", `${plural(kept, "Pack", "Packs")} kept (${mib(summary.packBytes)}), ${fromPacks}, ${waiting}${hint}`, tone);
}

/** The Release store: its size of the 32 MiB, and its fullest key, which drops Scenes once full. */
function releaseStoreRow(summary: PlaybackSummary): Row {
  const whole = RELEASE_BUCKETS * RELEASE_BUCKET_BYTES;
  const bytes = summary.bytes["releases/"] ?? 0;
  const near = summary.releasesFullest >= RELEASE_KEY_NEAR_FULL * RELEASE_BUCKET_BYTES;
  const fullest = `its fullest key ${pct(summary.releasesFullest, RELEASE_BUCKET_BYTES)} of ${kib(RELEASE_BUCKET_BYTES)}`;
  const value = `About ${kib(bytes)} of ${mib(whole)} (${pct(bytes, whole)}); ${fullest}${near ? ": a full key drops its Scenes used longest ago" : ""}`;
  return row("releaseStore", "Release store", value, near ? "warning" : "default");
}

function playbackRows(summary: PlaybackSummary | null, checks: PackChecksOutlook, now: number): Row[] {
  const favPacks = favouritesPacksRow(summary, checks);
  if (!summary) return [row("counted", "Counted", "Not counted yet: press Count Releases now", "muted"), ...(favPacks ? [favPacks] : [])];
  const packs = summary.packs.usenet + summary.packs.torrent;
  return [
    row("counted", "Counted", when(summary.at, now)),
    row("searched", "Scenes searched for Releases", n(summary.scenes)),
    row("available", "Available to play", summary.scenes > 0 ? `${n(summary.available)} (${pct(summary.available, summary.scenes)} of those searched)` : "0"),
    releaseStoreRow(summary),
    row("packs", "Packs listed", packs > 0 ? `${n(packs)}: ${n(summary.packs.usenet)} Usenet, ${n(summary.packs.torrent)} torrent` : "None yet"),
    favPacks!,
    row("answers", "Tie-breaker answers remembered", n(summary.answers)),
  ];
}

const CALLERS: Record<string, string> = {
  [SEARCH_CALLER]: "viewer searches",
  [WORDS_CALLER]: "learning words",
  "pack-tiebreak": "Play's tie-breaker",
  "ai-tiebreak-eval": "tie-breaker evaluation",
};

/** How many words are learned, how many searches wait, and Learned words' last run. */
export function wordsLine(learned: number, waiting: number, last: LastRun | undefined, now: number): string {
  const words = learned === 0 ? "No words learned" : plural(learned, "word", "words") + " learned";
  const searches = waiting === 0 ? "no searches wait" : waiting === 1 ? "1 search waits" : `${n(waiting)} searches wait`;
  const run = last
    ? `last run ${when(last.at, now)}: ${last.failure ? last.message ?? last.failure : `asked about ${plural(last.asked, "search", "searches")}, learned ${n(last.learned)}`}`
    : "Learned words has not run yet";
  return `${words}, ${searches}; ${run}`;
}

// ---- The page -----------------------------------------------------------------------------------

export interface DiagnosticsPage {
  spec: typeof DIAGNOSTICS_SPEC;
  data: {
    catalogue: Row[];
    playback: Row[];
    prepared: Row[];
    model: Row[];
    scan: Row[];
    storage: Row[];
    prefixes: { key: string; label: string; keys: string; size: string }[];
    /** The plugin's other pages. */
    pages: PageRow[];
  };
}

/** What each prefix holds, for the storage table. */
const PREFIXES: Record<string, string> = {
  "releases/": "Releases per Scene",
  "images/": "Image references",
  "pack-index/": "Packs in brief, and their blobs",
  "pack-search/": "Pack searches (a day)",
  "pack-ai/": "Tie-breaker answers",
  "pack-runs/": "Plays being prepared",
  "watch/": "Viewers' watch state",
  "favourites/": "Viewers' favourites",
  "presets/": "Saved filters",
  "prewarm/": "Prepared ahead queue",
  "counts/": "Scene counts",
  "stash/": "Adapter caches",
  "words/": "Search words",
  "catalogue/": "Catalogue job",
  "ai/": "Model call count",
  "usenet/": "Usenet checks",
  "status/": "The Status and Diagnostics pages",
  "ether/": "Ether upgrade notes",
};

/** Design budgets for the capped caches (`storage.ts`). */
const BUDGETS: Record<string, number> = { "releases/": 32 * 1024 * 1024, "images/": 8 * 1024 * 1024, "pack-index/": 4 * 1024 * 1024 };

function storageRows(usage: KvUsage | null, keys: string[], playback: PlaybackSummary | null) {
  const rows: Row[] = [];
  if (usage) {
    const full = fullness(usage);
    rows.push(row("bytes", "Stored", `${mib(usage.bytes)} of ${mib(usage.quotaBytes)} (${pct(usage.bytes, usage.quotaBytes)})`, full >= NEAR_FULL ? "warning" : "default"));
    rows.push(row("keys", "Keys", `${n(usage.keys)} of ${n(usage.quotaKeys)} (${pct(usage.keys, usage.quotaKeys)})`, full >= NEAR_FULL ? "warning" : "default"));
    if (full >= NEAR_FULL) rows.push(row("full", "Note", "Nearly full: old Releases are being dropped to make room", "warning"));
  } else {
    rows.push(row("bytes", "Stored", "Ether did not answer how much is stored", "muted"));
    rows.push(row("keys", "Keys", n(keys.length)));
  }
  const byPrefix = new Map<string, number>();
  for (const key of keys) {
    const at = key.indexOf("/");
    const prefix = at >= 0 ? key.slice(0, at + 1) : key;
    byPrefix.set(prefix, (byPrefix.get(prefix) ?? 0) + 1);
  }
  const measured = playback?.bytes ?? {};
  const size = (prefix: string, keyCount: number) => {
    const bytes = measured[prefix];
    const budget = BUDGETS[prefix];
    if (bytes !== undefined) return `About ${kib(bytes + keyCount * 256)}${budget ? ` of ${mib(budget)}` : ""}`;
    return budget ? `Up to ${mib(budget)}` : "Small";
  };
  const prefixes = [...byPrefix]
    .sort((a, b) => (measured[b[0]] ?? 0) - (measured[a[0]] ?? 0) || b[1] - a[1])
    .slice(0, 10)
    .map(([prefix, keyCount]) => ({ key: prefix, label: PREFIXES[prefix] ? `${prefix} (${PREFIXES[prefix]})` : prefix, keys: n(keyCount), size: size(prefix, keyCount) }));
  return { rows, prefixes, full: usage ? fullness(usage) : null };
}

/** The page: about a dozen small reads, no network. */
export async function diagnosticsPage(host: Host, now = Date.now()): Promise<DiagnosticsPage> {
  const kv = host.kv;
  const [state, meta, prewarm, minute, tried, playback, usage, keys, feed, learned, misses, packChecks, thePornDBFailure, stashdb, theporndb] = await Promise.all([
    readState(host).catch(() => null),
    readMeta(kv).catch(() => null),
    readPrewarmState(kv),
    new ModelLedger(kv).minute(now).catch(() => ({ byCaller: {} as Record<string, number> }) as Awaited<ReturnType<ModelLedger["minute"]>>),
    readJSON<Record<string, number>>(kv, TRIED_KEY),
    readJSON<PlaybackSummary>(kv, PLAYBACK_KEY),
    kvUsage(kv),
    Promise.resolve(kv.list("")).catch(() => [] as string[]),
    readJSON<FeedState>(kv, FEED_STATE_KEY),
    readLearnedEntries(kv, now).catch(() => []),
    readMisses(kv).catch(() => null),
    packChecksOutlook(host, now),
    thePornDBSyncFailure(host).catch(() => null),
    isSaved(readApiKey(host)),
    isSaved(readThePornDBKey(host)),
  ]);

  const thePornDBSync = await readThePornDBSync(host).catch(() => null);
  const catalogue = catalogueRows(state ?? { version: 1, scenesSince: null, editsSince: null, run: null, lastError: null, lastFinished: null }, thePornDBFailure, { stashdb, theporndb }, meta, thePornDBSync?.lastFinished !== undefined, now);

  const without = await everythingLeftOut(kv, keys).catch(() => []);
  if (without.length > 0) catalogue.push(row("left-out", "ThePornDB and StashDB failures", leftOutLine(without), "warning"));
  // Changes ThePornDB's sync could not read (`theporndb/sync.ts`).
  const passedOver = thePornDBSync?.passedOverAt;
  if (passedOver !== undefined) catalogue.push(row("passed-over", "ThePornDB changes passed over", `${when(passedOver, now)}: older changes could not be read (ThePornDB lists 10,000 at most, or failed on a page). Its days to import are walked again; older Scenes stay as they were until ThePornDB changes them again`, "warning"));

  // Playback.
  const summary = playback && typeof playback.at === "number" && playback.packs && typeof playback.fromPacks === "number" ? playback : null;
  const playbackTable = playbackRows(summary, packChecks, now);

  // Prepared ahead: the retries and the totals. What waits and today's count are on Status.
  const retries = prewarm.retries ?? [];
  const due = dueRetries(prewarm, now).length;
  const later = retries.filter((r) => r.dueAt > now);
  const nextRetry = later.length ? Math.min(...later.map((r) => r.dueAt)) : null;
  const prepared: Row[] = [
    row(
      "retries",
      "Retries scheduled",
      retries.length ? `${n(retries.length)}${due ? `, ${n(due)} due now` : ""}${nextRetry !== null ? `; next ${when(nextRetry, now)}` : ""}` : "None",
    ),
    row("prepared", "Prepared ahead so far", `${n(prewarm.prewarmed)} ready to play, ${n(prewarm.nothing)} with nothing yet, ${n(prewarm.skipped)} skipped`),
  ];
  // Recent releases matched to Scenes without searching (`playback/feed.ts`).
  const lastFeed = feed?.last;
  prepared.push(
    lastFeed
      ? row("feed", "Recent releases", `${when(lastFeed.at, now)}: ${n(lastFeed.fresh)} new, ${n(lastFeed.matched)} matched a Scene, ${n(lastFeed.stored)} stored, ${n(lastFeed.ready)} ready now`)
      : row("feed", "Recent releases", "Not read yet", "muted"),
  );

  // Language model: use, and the words search learned. The grants are Ether's.
  const calls = Object.entries(minute.byCaller).sort((a, b) => b[1] - a[1]);
  const totalCalls = calls.reduce((sum, [, c]) => sum + c, 0);
  const hold = minute.holdUntil;
  const triedLately = tried ? Object.values(tried).filter((at) => typeof at === "number" && now - at < TRIED_TTL_MS).length : 0;
  const modelTable: Row[] = [
    row("calls", "Calls in the last minute", totalCalls ? `${n(totalCalls)}: ${calls.map(([who, c]) => `${CALLERS[who] ?? who} ${n(c)}`).join(", ")}` : "None"),
  ];
  if (hold !== undefined) modelTable.push(row("hold", "Paused", `Ether said too many calls; jobs ask again ${when(hold, now)}`, "warning"));
  modelTable.push(row("tried", "Searches tried lately without an answer", `${n(triedLately)} (not asked again for an hour)`));
  modelTable.push(row("words", "Search words", wordsLine(learned.length, misses?.misses.length ?? 0, misses?.last, now)));

  // Storage: Ether shows the bytes only, in a tooltip; the quota, keys and kinds of data are here.
  const storage = storageRows(usage, keys, summary);

  // The local scan's counts, of the run in hand or the last one; a line saying so before any scan.
  const counted = await localScanCountRows(host).catch(() => []);
  const scan = counted.length > 0 ? counted : [row("none", "Local scan", "No scan has run yet", "muted")];

  return {
    spec: DIAGNOSTICS_SPEC,
    data: { catalogue, playback: playbackTable, prepared, model: modelTable, scan, storage: storage.rows, prefixes: storage.prefixes, pages: otherPages("diagnostics") },
  };
}

/** "Count Releases now": the playback summary, and a toast saying what it found. */
export async function countAction(host: Host): Promise<{ toast: { text: string; kind: "success" | "error" }; refresh: boolean }> {
  const s = await countPlayback(host);
  return {
    toast: { text: `Counted ${plural(s.scenes, "Scene", "Scenes")} searched, ${n(s.available)} Available, ${plural(s.packs.usenet + s.packs.torrent, "pack", "packs")} listed.`, kind: "success" },
    refresh: true,
  };
}
