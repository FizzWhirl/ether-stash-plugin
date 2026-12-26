// The owner's language model (`ether.ai.complete`, Ether v0.3.18, #669 and #702), as the plugin
// uses it: from the learning job (`learn.ts`), and
// once, briefly, inside a poor StashFlow Scene search (`inline.ts`).
//
// **Where Ether allows it** (`AICompleteAllowedPath`, `internal/plugins/host_ai.go`, v0.3.18
// 140d366): actions (`/ether/action/…`), jobs (`/ether/job/…`), events, tools, setup, `/ether/test`
// and declared scheduled routes. A viewer's or client's request (`/ether/v1/frontend/…`, views,
// health) is refused with `forbidden`, except an interactive search route when the manifest
// declares `permissions.ai: "complete+search"` (#702): for a frontend adapter, a subpath listed in
// its `searchPaths` (this plugin lists `/graphql`), and then only a call carrying a non-empty
// `searchQuery` (a GraphQL POST has no `?q=` Ether could read). Such calls have their own bucket
// (10 a minute per plugin and viewer, not the plugin's 20), a 20 s ceiling, and a 10-minute cache
// per query and question. Ether cannot tell a search from any other operation on `/graphql`, so
// the plugin keeps the rule itself: it asks there only for a StashFlow `FindScenes` on page 1 that
// the rules left words in and that found few Scenes (`inline.ts`). Every other operation, Kodi's
// add-on and later pages only read what was learned from plugin storage.
//
// **Bounds** (same file): 20 calls a minute per plugin in a sliding minute (`rate_limited` past
// it), 1–20 messages, 32 KiB of message text, a 32 KiB schema, `maxTokens` ≤ 4096, 30 s at most.
// With a `schema`, Ether asks the model for JSON only, validates the reply against the schema and
// hands it back as `json`; a reply that is not valid JSON or does not match is `invalid_output`,
// with no text. The schema is not a constrained output: Ether puts it in a system message as prose
// and asks an OpenAI-compatible provider for `json_object` mode. On 2026-11-22 every reply of
// DeepSeek `deepseek-flash` to the learning job's strict schema (a `oneOf` of enums per candidate
// kind, integer bounds, `additionalProperties: false`) came back `invalid_output`.
//
// **So every question here** (like the tie-breaker's, `matching/tiebreak.ts`) sends a loose schema
// (only the top-level key required), shows the exact JSON shape with an example in its prompt, and
// on `invalid_output` asks once more without a schema (`askModel`) and reads the text itself
// (`firstJsonObject`). Every bound a strict schema would hold is checked by the caller, which accepts
// near misses (case, accents, numbers as strings) only when each name still resolves to exactly one
// real candidate (`resolveName`, `vocab.ts`).
//
// **Errors** arrive as a thrown Error whose `code` the hosted shim sets from Ether's fault
// (`servicePrelude`, `internal/plugins/wasm/js.go`): `not_configured` (no model set up),
// `forbidden` (no grant, or a refused path), `rate_limited`, `invalid_input`, `invalid_output`,
// `timeout`, `unavailable`. A host with no `ai` service (a test's; Ether defines it for every
// plugin) is treated like `not_configured`, silently.
//
// **What is sent:** only the words of a search or description and candidate names drawn from the
// library. Never a viewer, a key, a Release or an NZB link.

import type { AIMessage, Host } from "../host.ts";
import { ModelLedger, WORDS_CALLER } from "../model-ledger.ts";
import { firstJsonObject } from "../model-json.ts";

/** Why a model call gave no answer. `absent`: the host has no `ai` service (a test host's). */
export type ModelFailure =
  | "absent"
  | "not_configured"
  | "forbidden"
  | "rate_limited"
  | "invalid_input"
  | "invalid_output"
  | "timeout"
  | "unavailable"
  | "error";

type Outcome = { ok: true; json: unknown } | { ok: false; failure: ModelFailure; message: string };

/** A question's outcome, and the model calls it took (2 when it took the schema-less retry). */
export type ModelAnswer = Outcome & { calls: number; retried: boolean };

export interface AskOptions {
  /**
   * Asked before the schema-less retry after `invalid_output`; it must count the retry against
   * Ether's 20 calls a minute. When it says no, the first failure is the answer.
   */
  mayRetry?: () => boolean;
  /** The caller's name in the shared count (`model-ledger.ts`); `SEARCH_CALLER` counts apart. */
  caller?: string;
  /** Each call's `timeoutMs`; a function is asked before each call (so a retry gets what is left). */
  timeoutMs?: number | (() => number);
  /** The viewer's search, on a search route (`permissions.ai: "complete+search"`, #702). */
  searchQuery?: string;
}

const KNOWN: ReadonlySet<string> = new Set(["not_configured", "forbidden", "rate_limited", "invalid_input", "invalid_output", "timeout", "unavailable"]);

/** The fault code of a host error: the shim's `code`, else the `__ETHER_FAULT__{…}` in its message. */
export function faultCode(caught: unknown): string | null {
  const code = (caught as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code) return code;
  const message = caught instanceof Error ? caught.message : String(caught);
  const at = message.indexOf("__ETHER_FAULT__");
  if (at >= 0) {
    const m = /"code"\s*:\s*"([a-z_]+)"/.exec(message.slice(at));
    if (m) return m[1]!;
  }
  return null;
}

/** Whether this Ether lends the owner's model to plugins at all. */
export const hasModel = (host: Host): boolean => typeof host.ai?.complete === "function";

/** Every reply is small: names chosen from lists. */
/**
 * Ether's ceiling (4,096). A reasoning model (DeepSeek's deepseek-flash) spends reply tokens on its
 * thinking first: at 1,024 every learning question came back as an empty reply, both with the
 * schema and on the retry without it (seen live 2026-11-22).
 */
export const MAX_TOKENS = 4096;
/** Ether's own ceiling; a job or action can wait that long. */
export const TIMEOUT_MS = 30_000;

/**
 * One question, with its (loose) schema; when Ether answers `invalid_output`, asked once more
 * without one, and the first JSON object of the reply's text is the answer. Never throws: a
 * failure is an answer with its reason. The caller checks every value of the answer.
 */
export async function askModel(host: Host, messages: AIMessage[], schema: Record<string, unknown>, options: AskOptions = {}): Promise<ModelAnswer> {
  if (!hasModel(host)) return { ok: false, failure: "absent", message: "This host has no language model service.", calls: 0, retried: false };
  const { mayRetry = () => true } = options;
  const first = await once(host, messages, schema, options);
  if (first.ok || first.failure !== "invalid_output" || !mayRetry()) return { ...first, calls: 1, retried: false };
  return { ...(await once(host, messages, undefined, options)), calls: 2, retried: true };
}

async function once(host: Host, messages: AIMessage[], schema: Record<string, unknown> | undefined, options: AskOptions): Promise<Outcome> {
  // Share Ether's 20 calls a minute with Play's tie-breaker and the evaluation (`model-ledger.ts`).
  const ledger = new ModelLedger(host.kv);
  const caller = options.caller ?? WORDS_CALLER;
  const now = Date.now();
  if ((await ledger.room(now, caller).catch(() => 1)) < 1) {
    return { ok: false, failure: "rate_limited", message: "The plugin's model calls for this minute are used up." };
  }
  await ledger.record(now, caller).catch(() => undefined);
  const timeoutMs = typeof options.timeoutMs === "function" ? options.timeoutMs() : (options.timeoutMs ?? TIMEOUT_MS);
  try {
    const reply = await host.ai!.complete({
      messages,
      ...(schema ? { schema } : {}),
      maxTokens: MAX_TOKENS,
      temperature: 0,
      timeoutMs,
      ...(options.searchQuery ? { searchQuery: options.searchQuery } : {}),
    });
    let json = reply?.json;
    if ((json === undefined || json === null) && typeof reply?.text === "string") json = firstJsonObject(reply.text);
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      // What came back, so the owner (and we) can see why: an empty text usually means a reasoning
      // model spent its whole token budget thinking. Search words and names only, never a secret.
      const text = typeof reply?.text === "string" ? reply.text : "";
      const seen = text.trim() === "" ? "an empty reply" : `${text.length} characters: ${JSON.stringify(text.slice(0, 160))}`;
      return { ok: false, failure: "invalid_output", message: `The model's reply held no JSON object (${seen}).` };
    }
    return { ok: true, json };
  } catch (caught) {
    const code = faultCode(caught);
    const failure = (code && KNOWN.has(code) ? code : "error") as ModelFailure;
    if (failure === "rate_limited") await ledger.hold(Date.now(), caller).catch(() => undefined);
    const message = caught instanceof Error ? caught.message : String(caught);
    return { ok: false, failure, message: message.replace(/__ETHER_FAULT__/g, "").slice(0, 300) };
  }
}

/** The owner-facing reason a model call failed, in a sentence. */
export function failureText(failure: ModelFailure): string {
  switch (failure) {
    case "absent":
      return "This host has no language model service.";
    case "not_configured":
      return "No language model is set up in Ether. Set one up in Ether's settings, then try again.";
    case "forbidden":
      return "Ether did not allow this plugin to use the language model (check the plugin's AI permission).";
    case "rate_limited":
      return "The language model is busy with this plugin's other requests (20 a minute at most). Try again in a minute.";
    case "timeout":
      return "The language model took longer than 30 seconds. It is asked again at the next run.";
    case "invalid_output":
      return "The language model's answer could not be read, even when asked a second time without a schema. Try again.";
    case "invalid_input":
      return "The question was too large for the language model.";
    case "unavailable":
      return "The language model could not be reached.";
    default:
      return "The language model failed.";
  }
}
