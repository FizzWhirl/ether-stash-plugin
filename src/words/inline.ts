// A poor StashFlow Scene search asks the owner's language model about its words at once, so this
// search, not only the next one, reads them (plan §7, "Search learns new words"; Ether v0.3.18,
// #702; built 2026-11-22).
//
// **Ether's rule** (`AIComplete`, `internal/plugins/host_ai.go`, v0.3.18 140d366): a frontend
// adapter request may call `ai.complete` only when the manifest declares `permissions.ai:
// "complete+search"`, the subpath is one of the adapter's `searchPaths` (the manifest lists
// `/graphql`; without a list only subpaths ending in `search`, `search2` or `search3` count) and the
// call carries a non-empty `searchQuery` (StashFlow's search is a GraphQL POST, which has no `?q=`
// Ether could read). The owner sees "Uses your language model while a viewer searches" as its own
// line and can revoke it (`ai.search`); the call is then `forbidden`. Such calls are limited to 10 a
// minute per viewer in a bucket apart from the plugin's 20, to 20 s each, and Ether caches an answer
// per normalized query and question for 10 minutes, so the same search typed again asks nothing.
//
// **Ether cannot tell a search from the other operations on `/graphql`**, so the add-on keeps the
// rule itself: it asks only for a StashFlow `FindScenes` (never Kodi's add-on, never another
// operation) on page 1, and only when the search is one it would record as a miss (`toAsk`,
// `learned.ts`: the rules left words, fewer than 10 Scenes, and not every word was learned or
// tried already). Everything else reads only what was learned, as before.
//
// **Bounded well inside the request**: one question (the learning job's, `learnQuestion`, about
// this one search, `maxTokens` 4,096 for a reasoning model) with `INLINE_BUDGET_MS` for every call,
// or the time left until the answer is due, the schema-less retry included only when `RETRY_MIN_MS` are left. Measured 2026-11-22 with
// DeepSeek `deepseek-flash` (a reasoning model): one small question took 5–10 s; simpler ones
// 1.5–2.6 s. 8 s answers the quicker ones while the whole request (a search, the candidate lists,
// the model, the search again) stays near 12 s: well inside Ether's 30 s deadline for an adapter
// request (`DeadlineFor`, `wasm/background.go`) and StashFlow's 60 s. A question that misses it
// costs nothing more: the search is answered as before and recorded, and the learning job asks
// again with Ether's full 30 s.
//
// **Counted apart** in the plugin's model count (`SEARCH_CALLER`, `model-ledger.ts`), as Ether
// counts it apart: at most `SEARCH_CALLS_KEPT_PER_MINUTE` a minute across all viewers, never taking
// room from the learning job or Play's tie-breaker. After `rate_limited`
// searches stop asking for the minute; after `forbidden` or `not_configured` (the owner revoked the
// line, or set no model) for `REFUSAL_HOLD_MS`.
//
// **Every answer is checked as the job checks it** (`readAnswers`: words this search left, names
// from the lists and in the library, `fitsWord`) and kept as the job keeps it (`keepAnswers`), and,
// like every learned word, forgotten once no search has used it for 30 days (`learned.ts`).

import type { Host } from "../host.ts";
import { ModelLedger, SEARCH_CALLER } from "../model-ledger.ts";
import { utf8Encode } from "../sources/bytes.ts";
import { libraryReader, rereadLearned } from "../stash/directory.ts";
import type { StashDB } from "../stashdb/client.ts";
import { keepAnswers, learnQuestion, readAnswers } from "./learn.ts";
import { toAsk, type Miss } from "./learned.ts";
import { askModel, hasModel } from "./model.ts";
import { candidatesFor, fitCandidates, phrasesFor } from "./vocab.ts";

/** Every model call one search may wait for, the retry included. */
export const INLINE_BUDGET_MS = 8000;
/** The schema-less retry is asked only with this much of the budget left. */
export const RETRY_MIN_MS = 3000;
/** After `forbidden` or `not_configured`, searches do not ask for this long. */
export const REFUSAL_HOLD_MS = 3600_000;
/**
 * A search asked about with nothing learned (no answer in time, refused words) is not asked again
 * for this long: Ether caches only successful answers, so each retry would cost the viewer the full
 * wait again (seen live 2026-11-22: "blondee squirtng" took 8 s on every try). The background job
 * still works on it.
 */
export const TRIED_TTL_MS = 3600_000;
export const TRIED_KEY = "words/inline-tried";
const TRIED_MAX = 300;

async function recentlyTried(host: Host, key: string, now: number): Promise<boolean> {
  try {
    const raw = await host.kv.get(TRIED_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    return typeof map[key] === "number" && now - map[key]! < TRIED_TTL_MS;
  } catch {
    return false;
  }
}

async function markTried(host: Host, key: string, now: number): Promise<void> {
  try {
    const raw = await host.kv.get(TRIED_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    map[key] = now;
    const live = Object.entries(map).filter(([, at]) => now - at < TRIED_TTL_MS).sort((a, b) => b[1] - a[1]).slice(0, TRIED_MAX);
    await host.kv.put(TRIED_KEY, JSON.stringify(Object.fromEntries(live)));
  } catch {
    // A memory only: a search not remembered is asked about again.
  }
}

/** Ether's bound on `searchQuery` (`MaxAISearchQueryBytes`). */
export const MAX_SEARCH_QUERY_BYTES = 1000;

/** What a search's own question did; `learned` > 0 means the search should be read again. */
export interface InlineOutcome {
  asked: boolean;
  /** Nothing new in this search to ask about or record (`toAsk`): every word learned or tried, or a good search. */
  nothingToAsk?: true;
  learned: number;
  failure?: string;
}

const NOT_ASKED: InlineOutcome = { asked: false, learned: 0 };

/**
 * Asks about one poor search's leftover words at once. `q` is the search as typed, `left` its
 * words no rule read, `results` the Scenes it found. Never throws. The caller asks only for a
 * StashFlow `FindScenes` on page 1 and reads the search again when something was learned.
 * `answerBy`: when the search's answer is due; a source that took long leaves less than the budget.
 */
export async function learnInline(host: Host, q: string, left: string[], results: number, options: { db?: StashDB; now?: () => number; answerBy?: number } = {}): Promise<InlineOutcome> {
  const clock = options.now ?? Date.now;
  try {
    if (!hasModel(host)) return NOT_ASKED;
    const searchQuery = q.trim();
    if (!searchQuery || utf8Encode(searchQuery).length > MAX_SEARCH_QUERY_BYTES) return NOT_ASKED;
    const start = clock();
    const deadline = Math.min(start + INLINE_BUDGET_MS, options.answerBy ?? Infinity);
    if (deadline - start < RETRY_MIN_MS) return NOT_ASKED;
    const ask = await toAsk(host, q, left, results, start);
    if (!ask) return { ...NOT_ASKED, nothingToAsk: true };
    if (await recentlyTried(host, ask.key, start)) return NOT_ASKED;
    const ledger = new ModelLedger(host.kv);
    if ((await ledger.room(start, SEARCH_CALLER).catch(() => 0)) < 1) return { asked: false, learned: 0, failure: "rate_limited" };

    const batch: Miss[] = [{ q: ask.key, left: ask.words, n: 1, at: start, results }];
    const reader = libraryReader(host, options.db);
    const candidates = fitCandidates(await candidatesFor(host, reader, phrasesFor(ask.words)));
    const { messages, schema } = learnQuestion(batch, candidates);
    const reply = await askModel(host, messages, schema, {
      caller: SEARCH_CALLER,
      searchQuery,
      timeoutMs: () => Math.max(1, deadline - clock()),
      mayRetry: () => deadline - clock() >= RETRY_MIN_MS,
    });
    if (!reply.ok) {
      if (reply.failure === "forbidden" || reply.failure === "not_configured") await ledger.hold(clock(), SEARCH_CALLER, REFUSAL_HOLD_MS).catch(() => undefined);
      else await markTried(host, ask.key, clock());
      return { asked: true, learned: 0, failure: reply.failure };
    }
    const read = await readAnswers(reply.json, batch, candidates, reader);
    // No `last`: the Diagnostics page shows the learning job's runs. No tries: a word left out is
    // simply recorded as a miss, for the job.
    const { learned } = await keepAnswers(host.kv, batch, read, clock(), { countTries: false });
    if (learned > 0) rereadLearned(host);
    else await markTried(host, ask.key, clock());
    return { asked: true, learned };
  } catch {
    return NOT_ASKED;
  }
}
