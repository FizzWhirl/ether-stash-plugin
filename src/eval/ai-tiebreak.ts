// The owner's evaluation of the language-model tie-breaker (`matching/tiebreak.ts`): an action,
// never on Play's path and in the research build alone (`scripts/research/entry.ts`), that asks `host.ai` about each case of a fixed set built from real pack
// listings (`ai-tiebreak-cases.ts`) and reports how often the model, and the model behind the
// safety checks, would have played the right file, the wrong one, or nothing.
//
// `POST /ether/action/ai-tiebreak-eval` runs as many cases as fit in one call (Ether allows 20
// model calls a minute per plugin, and the action should answer within a minute), saves each
// answer as it comes, and says how far it got; call it again to go on. `{"reset": true}` starts
// over. The finished report is kept in kv under `ai-eval/report`. A run is kept under the set's
// version and the question's (`evalVersion`): a changed set or prompt starts afresh by itself.

import type { Host, ReleaseFile } from "../host.ts";
import { askTiebreak, checkPick, shortlist, TIEBREAK_VERSION } from "../matching/tiebreak.ts";
import { ModelLedger } from "../model-ledger.ts";
import { EVAL_SET, type EvalCase, type EvalCategory, type EvalSet } from "./ai-tiebreak-cases.ts";

/** The evaluation's name in the plugin's shared count of model calls (`model-ledger.ts`). */
export const AI_EVAL_CALLER = "ai-tiebreak-eval";

export const AI_EVAL_PATH = "/ether/action/ai-tiebreak-eval";
export const AI_EVAL_STATE_KEY = "ai-eval/state";
export const AI_EVAL_REPORT_KEY = "ai-eval/report";

/** The version a run and its report are kept under: the set's and the question's. */
export const evalVersion = (set: EvalSet) => `${set.version}/q${TIEBREAK_VERSION}`;

/** Ether's limit: 20 model calls a minute per plugin (a retry counts). One is left for anything else running. */
export const AI_CALLS_PER_MINUTE = 19;
/** Model calls one action call makes at most. */
export const AI_CALLS_PER_STEP = 19;
/** Start no new question after this long in one action call. */
export const AI_STEP_BUDGET_MS = 40_000;

const AI_CODES = ["not_configured", "forbidden", "rate_limited", "invalid_input", "invalid_output", "timeout", "unavailable"] as const;
export type AICode = (typeof AI_CODES)[number] | "error";

/** The code an `ai.complete` failure carries: a `code` property, or one named in the message. */
export function aiErrorCode(caught: unknown): AICode {
  const code = (caught as { code?: unknown } | null)?.code;
  if (typeof code === "string" && (AI_CODES as readonly string[]).includes(code)) return code as AICode;
  const message = caught instanceof Error ? caught.message : String(caught);
  return AI_CODES.find((c) => message.includes(c)) ?? "error";
}

/** How one case went. `pick` is the pack file the model chose (its pack index), -1 for none. */
export interface CaseResult {
  id: string;
  category: EvalCategory;
  ms: number;
  /** Set when the model did not answer usably: the error code, or `unreadable`. */
  failed?: AICode | "unreadable";
  /** Set when Ether answered `invalid_output` and the question was asked again without a schema. */
  retried?: true;
  pick?: number;
  path?: string;
  confidence?: string;
  reason?: string;
  /** Why the safety checks refused the pick; absent when accepted or when there was no pick. */
  refused?: string;
  /** The model alone, then the model behind the checks. */
  raw: Grade;
  final: Grade;
}

/** right; wrong (a file that is not the Scene); none (no file, though the Scene's file is there); abstained (no usable answer); unscored (truth unknown). */
export type Grade = "right" | "wrong" | "none" | "abstained" | "unscored";

interface EvalState {
  version: string;
  results: CaseResult[];
  /** When this run's model calls were made, for the per-minute limit. */
  calls: number[];
}

type Tally = Record<Grade, number>;
const emptyTally = (): Tally => ({ right: 0, wrong: 0, none: 0, abstained: 0, unscored: 0 });

export interface EvalReport {
  version: string;
  cases: number;
  finishedAt: number;
  byCategory: Record<string, { cases: number; raw: Tally; final: Tally }>;
  latencyMs: { p50: number; p95: number; max: number };
  /** Every pick of a file that is not the Scene's, accepted by the checks or not. */
  wrongPicks: { scene: string; category: EvalCategory; file: string; confidence?: string; accepted: boolean }[];
  /** Picks where nobody knows the right answer, for a person to look at. */
  unknownPicks: { scene: string; category: EvalCategory; file: string; confidence?: string; accepted: boolean }[];
  refusedBySafety: number;
  failures: Record<string, number>;
  /** Cases Ether answered `invalid_output` with the schema and that were asked again without it. */
  retried: number;
}

/** The case's pack as the model sees it, without the files a trap takes out. */
export const packFiles = (c: EvalCase, packs: EvalSet["packs"] = EVAL_SET.packs): ReleaseFile[] =>
  (packs[c.pack] ?? []).filter(([index]) => !c.without?.includes(index)).map(([index, path]) => ({ index, path, size: 0 }));

/** Grade a pick (pack index, -1 for none) against the case's truth. */
export function grade(c: EvalCase, pick: number | null): Grade {
  if (pick === null) return "abstained";
  if (c.truth === "unknown") return "unscored";
  if (c.truth === "none") return pick === -1 ? "right" : "wrong";
  if (pick === -1) return "none";
  return c.truth.includes(pick) ? "right" : "wrong";
}

/** Ask the model about one case and grade the answer, before and after the safety checks. */
export async function runCase(
  host: Host,
  c: EvalCase,
  packs: EvalSet["packs"] = EVAL_SET.packs,
  clock: () => number = Date.now,
  mayRetry: () => boolean = () => true,
): Promise<CaseResult> {
  const files = packFiles(c, packs);
  const list = shortlist(c.scene, files);
  const started = clock();
  let asked;
  try {
    asked = await askTiebreak(host.ai!, c.scene, list, { mayRetry });
  } catch (caught) {
    const failed = aiErrorCode(caught);
    return { id: c.id, category: c.category, ms: clock() - started, failed, raw: "abstained", final: "abstained" };
  }
  const ms = clock() - started;
  const { answer } = asked;
  const retried = asked.retried ? { retried: true as const } : {};
  if (!answer) return { id: c.id, category: c.category, ms, failed: "unreadable", ...retried, raw: "abstained", final: "abstained" };
  const file = answer.file >= 0 ? list[answer.file]! : null;
  const base = { id: c.id, category: c.category, ms, ...retried, pick: file ? file.index : -1, confidence: answer.confidence, reason: answer.reason };
  if (!file) return { ...base, raw: grade(c, -1), final: grade(c, -1) };
  const raw = grade(c, file.index);
  let refused: string | undefined;
  if (answer.confidence !== "high") refused = `confidence ${answer.confidence}`;
  else {
    const verdict = checkPick(c.scene, file, files);
    if (!verdict.ok) refused = verdict.why;
  }
  return { ...base, path: file.path, refused, raw, final: refused ? grade(c, -1) : raw };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

export function buildReport(results: CaseResult[], version: string, now: number): EvalReport {
  const byCategory: EvalReport["byCategory"] = {};
  const failures: Record<string, number> = {};
  const wrongPicks: EvalReport["wrongPicks"] = [];
  const unknownPicks: EvalReport["unknownPicks"] = [];
  let refusedBySafety = 0;
  let retried = 0;
  for (const r of results) {
    if (r.retried) retried++;
    const row = (byCategory[r.category] ??= { cases: 0, raw: emptyTally(), final: emptyTally() });
    row.cases++;
    row.raw[r.raw]++;
    row.final[r.final]++;
    if (r.failed) failures[r.failed] = (failures[r.failed] ?? 0) + 1;
    if (r.refused) refusedBySafety++;
    const pick = { scene: r.id, category: r.category, file: r.path ?? "", confidence: r.confidence, accepted: !r.refused };
    if (r.raw === "wrong") wrongPicks.push(pick);
    if (r.raw === "unscored" && r.path) unknownPicks.push(pick);
  }
  const times = results.filter((r) => r.failed !== "rate_limited").map((r) => r.ms).sort((a, b) => a - b);
  return {
    version,
    cases: results.length,
    finishedAt: now,
    byCategory,
    latencyMs: { p50: percentile(times, 50), p95: percentile(times, 95), max: times[times.length - 1] ?? 0 },
    wrongPicks,
    unknownPicks,
    refusedBySafety,
    failures,
    retried,
  };
}

/** One line a person reads: per category, the model behind the checks, and the hazards. */
export function summarise(report: EvalReport): string {
  const cats = Object.entries(report.byCategory)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}: ${v.final.right} right, ${v.final.wrong} wrong, ${v.final.none} none, ${v.final.abstained} abstained${v.final.unscored ? `, ${v.final.unscored} unscored` : ""} of ${v.cases}`);
  const accepted = report.wrongPicks.filter((w) => w.accepted).length;
  return (
    `${report.cases} cases. After the safety checks — ${cats.join("; ")}. ` +
    `The model alone picked ${report.wrongPicks.length} wrong files; ${accepted} passed the checks. ` +
    `Latency p50 ${Math.round(report.latencyMs.p50)} ms, p95 ${Math.round(report.latencyMs.p95)} ms.`
  );
}

async function readState(host: Host, set: EvalSet): Promise<EvalState> {
  const raw = await host.kv.get(AI_EVAL_STATE_KEY);
  if (raw) {
    try {
      const state = JSON.parse(raw) as EvalState;
      if (state.version === evalVersion(set) && Array.isArray(state.results)) return { ...state, calls: state.calls ?? [] };
    } catch {
      // A broken record starts the run over.
    }
  }
  return { version: evalVersion(set), results: [], calls: [] };
}

export interface EvalStepAnswer {
  status: number;
  body: Record<string, unknown>;
}

const refusal = (status: number, code: string, message: string): EvalStepAnswer => ({ status, body: { error: { code, message } } });

/**
 * One action call: refuse without a model; otherwise ask about the next cases within the minute's
 * calls and the step's time, saving after each, and report when the set is done.
 */
export async function aiEvalStep(
  host: Host,
  request: { reset?: unknown } = {},
  { clock = Date.now, set = EVAL_SET }: { clock?: () => number; set?: EvalSet } = {},
): Promise<EvalStepAnswer> {
  if (!host.ai || typeof host.ai.complete !== "function") {
    return refusal(503, "ai_unavailable", "No language model: this Ether has no ai service (needs v0.3.18 and permissions.ai granted).");
  }
  if (request.reset === true) {
    await host.kv.delete(AI_EVAL_STATE_KEY);
    await host.kv.delete(AI_EVAL_REPORT_KEY);
  }
  const state = await readState(host, set);
  const done = new Set(state.results.map((r) => r.id));
  const todo = set.cases.filter((c) => !done.has(c.id));
  const started = clock();
  let asked = 0;
  let stopped = "";
  for (const c of todo) {
    const now = clock();
    state.calls = state.calls.filter((t) => now - t < 60_000);
    if (asked >= AI_CALLS_PER_STEP) break;
    if (now - started >= AI_STEP_BUDGET_MS) break;
    if (state.calls.length >= AI_CALLS_PER_MINUTE) {
      stopped = `The minute's ${AI_CALLS_PER_MINUTE} model calls are used; call again in ${Math.ceil((60_000 - (now - state.calls[0]!)) / 1000)} s.`;
      break;
    }
    state.calls.push(now);
    asked++;
    // The retry after `invalid_output` is a second call: made only within the minute's and the
    // step's calls; otherwise the case is left to ask again next time, not counted as failed.
    let deferred = false;
    const mayRetry = () => {
      const at = clock();
      state.calls = state.calls.filter((t) => at - t < 60_000);
      if (state.calls.length >= AI_CALLS_PER_MINUTE || asked >= AI_CALLS_PER_STEP) {
        deferred = true;
        return false;
      }
      state.calls.push(at);
      asked++;
      return true;
    };
    const result = await runCase(host, c, set.packs, clock, mayRetry);
    if (deferred) {
      stopped = `A case needs its retry and the minute's ${AI_CALLS_PER_MINUTE} model calls are used; call again in a minute.`;
      break;
    }
    if (result.failed === "not_configured" || result.failed === "forbidden") {
      await host.kv.put(AI_EVAL_STATE_KEY, JSON.stringify(state));
      return result.failed === "not_configured"
        ? refusal(409, "not_configured", "The owner has not configured a language model in Ether.")
        : refusal(403, "forbidden", "Ether refused this plugin the language model here.");
    }
    if (result.failed === "rate_limited") {
      stopped = "Ether said the minute's model calls are used; call again in a minute.";
      break;
    }
    state.results.push(result);
    await host.kv.put(AI_EVAL_STATE_KEY, JSON.stringify(state));
  }
  await host.kv.put(AI_EVAL_STATE_KEY, JSON.stringify(state));
  // Counted in the plugin's shared minute, so Play's tie-breaker (`playback/pack-ai.ts`) waits for it.
  await new ModelLedger(host.kv).record(clock(), AI_EVAL_CALLER, asked);
  const total = set.cases.length;
  if (state.results.length < total) {
    return {
      status: 200,
      body: {
        ok: true,
        finished: false,
        done: state.results.length,
        total,
        message: `${state.results.length} of ${total} cases asked (${asked} model calls this time). ${stopped || "Call again to go on."}`.trim(),
      },
    };
  }
  const report = buildReport(state.results, evalVersion(set), clock());
  await host.kv.put(AI_EVAL_REPORT_KEY, JSON.stringify(report));
  return { status: 200, body: { ok: true, finished: true, done: total, total, message: summarise(report), report: compactReport(report) } };
}

/** The report without its long lists, for the action's answer; the whole one is in kv. */
function compactReport(report: EvalReport) {
  return { ...report, wrongPicks: report.wrongPicks.slice(0, 20), unknownPicks: report.unknownPicks.slice(0, 20) };
}
