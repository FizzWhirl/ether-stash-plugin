// The plugin's own count of calls to the owner's language model (`ether.ai.complete`, #669), shared
// through storage by every instance and job.
//
// Ether allows 20 model calls a minute per plugin (a sliding minute, `rate_limited` past it,
// `internal/plugins/host_ai.go`). Several things here ask the model: the search-learning job
// (`words/`), the tie-breaker's evaluation action (`eval/`) and Play's
// tie-breaker inside packs (`playback/pack-ai.ts`). Each caller records its calls here under its
// own name and asks for room within its own share and the plugin's whole minute, so Play's
// tie-breaker yields to a running evaluation instead of meeting `rate_limited`. A count, not a lock:
// two calls can both see room, so every caller must still take Ether's `rate_limited` gracefully. After one, `hold`
// keeps everyone off the model for the rest of the minute.
//
// **Calls asked during a viewer's search are counted apart** (`SEARCH_CALLER`, `words/inline.ts`).
// Ether v0.3.18 (#702, `executeAISearchCached`, `internal/plugins/host_ai.go`) counts a model call
// made on an opted-in search route (`permissions.ai: "complete+search"`) in a bucket of its own,
// 10 a minute per plugin and viewer, and not in the plugin's 20. So here a search call never takes
// room from the jobs and actions, they never take room from it, and each has its own hold: a
// `rate_limited` on a search stops searches for the minute, one in a job stops the rest.

import type { KvService } from "./host.ts";
import { isQuotaError } from "./storage.ts";

/** Ether's limit on model calls a minute per plugin. */
export const MODEL_CALLS_PER_MINUTE = 20;
/** The plugin's own count stays below Ether's, leaving room for a call the count missed. */
export const MODEL_CALLS_KEPT_PER_MINUTE = 18;

/** The caller name of model calls made while a viewer searches: their own pool (see above). */
export const SEARCH_CALLER = "search";
/** The caller name of the learning job's model calls (`words/model.ts`, its default). */
export const WORDS_CALLER = "words";
/** Ether's search bucket: 10 a minute per plugin and viewer (`DefaultAISearchCompletePerMin`). */
export const SEARCH_CALLS_PER_MINUTE = 10;
/** Kept below Ether's, and counted for the whole plugin (every viewer), so the owner's model is spared. */
export const SEARCH_CALLS_KEPT_PER_MINUTE = 8;

const LEDGER_KEY = "ai/calls";
const MINUTE = 60_000;

interface LedgerRecord {
  /** Calls in the last minute: `[time, caller]`. */
  calls: [number, string][];
  /** Ether answered `rate_limited`: no caller asks before then. */
  holdUntil?: number;
  /** The same for calls during a search (`SEARCH_CALLER`), which Ether limits apart. */
  searchHoldUntil?: number;
}

const isSearch = (caller: string) => caller === SEARCH_CALLER;

/** The code an `ai.complete` failure carries: a `code` property, or one named in the message; else "error". */
export function modelFailureCode(caught: unknown): string {
  const code = (caught as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code !== "") return code;
  const message = caught instanceof Error ? caught.message : String(caught);
  // A provider out of credit (Ether passes its reply on: "llm chat: 402 Payment Required: Insufficient Balance").
  if (/\b402\b|payment required|insufficient balance/i.test(message)) return "payment_required";
  return /not_configured|forbidden|rate_limited|invalid_input|invalid_output|timeout|unavailable/.exec(message)?.[0] ?? "error";
}

export class ModelLedger {
  private readonly kv: KvService;
  constructor(kv: KvService) {
    this.kv = kv;
  }

  private async read(now: number): Promise<LedgerRecord> {
    try {
      const raw = await this.kv.get(LEDGER_KEY);
      const parsed = raw ? (JSON.parse(raw) as Partial<LedgerRecord>) : {};
      const calls = Array.isArray(parsed.calls)
        ? parsed.calls.filter((c): c is [number, string] => Array.isArray(c) && typeof c[0] === "number" && typeof c[1] === "string" && c[0] > now - MINUTE && c[0] <= now + MINUTE)
        : [];
      const holdUntil = typeof parsed.holdUntil === "number" && parsed.holdUntil > now ? parsed.holdUntil : undefined;
      const searchHoldUntil = typeof parsed.searchHoldUntil === "number" && parsed.searchHoldUntil > now ? parsed.searchHoldUntil : undefined;
      return { calls, ...(holdUntil !== undefined ? { holdUntil } : {}), ...(searchHoldUntil !== undefined ? { searchHoldUntil } : {}) };
    } catch {
      return { calls: [] };
    }
  }

  private async write(record: LedgerRecord): Promise<void> {
    try {
      await this.kv.put(LEDGER_KEY, JSON.stringify(record));
    } catch (caught) {
      if (!isQuotaError(caught)) throw caught;
    }
  }

  /**
   * How many calls `caller` may make now: within its `share` a minute and the plugin's whole
   * minute. Search calls (`SEARCH_CALLER`) are a pool of their own (`SEARCH_CALLS_KEPT_PER_MINUTE`).
   */
  async room(now: number, caller: string, share?: number): Promise<number> {
    const record = await this.read(now);
    const search = isSearch(caller);
    if ((search ? record.searchHoldUntil : record.holdUntil) !== undefined) return 0;
    const pool = record.calls.filter(([, who]) => isSearch(who) === search);
    const own = pool.filter(([, who]) => who === caller).length;
    const whole = search ? SEARCH_CALLS_KEPT_PER_MINUTE : MODEL_CALLS_KEPT_PER_MINUTE;
    return Math.max(0, Math.min((share ?? whole) - own, whole - pool.length));
  }

  /** Count `count` calls `caller` made at `now`. */
  async record(now: number, caller: string, count = 1): Promise<void> {
    if (count <= 0) return;
    const record = await this.read(now);
    for (let i = 0; i < count; i++) record.calls.push([now, caller]);
    await this.write(record);
  }

  /**
   * Ether answered `rate_limited`: nobody asks for the rest of the minute. With `SEARCH_CALLER`,
   * only searches stop, for `ms` (a minute; longer after a refusal, `words/inline.ts`).
   */
  async hold(now: number, caller?: string, ms = MINUTE): Promise<void> {
    const record = await this.read(now);
    await this.write(caller !== undefined && isSearch(caller) ? { ...record, searchHoldUntil: now + ms } : { ...record, holdUntil: now + ms });
  }

  /** The last minute's calls by caller and any holds, for the owner's Diagnostics page; one read. */
  async minute(now: number): Promise<{ byCaller: Record<string, number>; holdUntil?: number; searchHoldUntil?: number }> {
    const record = await this.read(now);
    const byCaller: Record<string, number> = {};
    for (const [at, who] of record.calls) if (at <= now) byCaller[who] = (byCaller[who] ?? 0) + 1;
    return { byCaller, ...(record.holdUntil !== undefined ? { holdUntil: record.holdUntil } : {}), ...(record.searchHoldUntil !== undefined ? { searchHoldUntil: record.searchHoldUntil } : {}) };
  }

  /** Whether searches are held (after `rate_limited` or a refusal), without counting anything. */
  async searchHeld(now: number): Promise<boolean> {
    return (await this.read(now)).searchHoldUntil !== undefined;
  }
}
