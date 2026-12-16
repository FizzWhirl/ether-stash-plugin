// The language-model tie-breaker on Play's path (plan §5.4; `matching/tiebreak.ts`, Ether v0.3.18
// `ai.complete`, #669), in the prepare job only (`ai.complete` is refused on `resolve` and every
// client path).
//
// Where: wherever the prepare job matches a pack's files for a Scene (`chooseIn` in `pack-leads.ts`, for
// packs listed now and packs listed before). The in-pack rule goes first:
//
// - a **confident** rule match (one best file, or ties that share one name) is used as it is, and
//   the model is never asked;
// - a **tie** (the best score on files of different names, only the larger size set them apart)
//   asks the model among the tied files; with no usable answer the rule's pick stands, as before;
// - **nothing** found asks the model with the pack's shortlist (`shortlist`); with no usable answer
//   the pack holds nothing, as before.
//
// A pick is played only at `high` confidence and after `checkPick` (the rule's own refusals plus an
// anchor in the file's name). Everything else (no `host.ai`, a failure, `rate_limited`, "none",
// medium or low confidence, a refused pick, no time or room left) behaves exactly as without a model.
//
// **The question is a job step of its own.** `chooseIn` only records it (`AskState.pending`) and
// answers "not here"; the job ends that call (`continueInMs`) and asks in the next one, as its only
// slow step (p95 ~11 s with the schema-less retry, measured 2026-11-22), then ends that call too
// unless the model's pick is played. Other packs wait meanwhile: packs listed before are matched
// after the question, for free.
//
// **Budget.** At most one question per Scene and pack (remembered, below), `MAX_ASKS_PER_RUN` a
// prepare run, none started (nor queued) with less than `MIN_ASK_MS` of the run's `ASK_WINDOW_MS`
// left, and each call's timeout is what is left of the window (a retry only if `MIN_ASK_MS` is
// still left). Calls are counted in the plugin's shared minute (`model-ledger.ts`): the tie-breaker
// takes at most `TIEBREAK_CALLS_PER_MINUTE`, and none while the plugin's minute is used up or Ether
// has just said `rate_limited`.
//
// **Remembered** per Scene and pack (`pack-ai/<hex>`, 16 keys, `MAX_ANSWERS_PER_BUCKET` each,
// oldest out): the file the model chose and was played, or "none" (the model said none, was not
// sure, or its pick was refused), so a later Play neither asks again nor waits. A failed call
// (timeout, `invalid_output` twice, unreadable, rate limit) is not an answer and is not remembered.

import { PACK_WINDOW_MS } from "./pack-leads.ts";
import type { Host, ReleaseFile } from "../host.ts";
import type { SceneFacts } from "../matching/rule-f.ts";
import { askTiebreak, checkPick, shortlist, TIEBREAK_MAX_FILES, TIEBREAK_TIMEOUT_MS, TIEBREAK_VERSION } from "../matching/tiebreak.ts";
import { ModelLedger, modelFailureCode } from "../model-ledger.ts";
import { isQuotaError } from "../storage.ts";
import { filesLeft, withFile, type PackLead, type PackTieBreaker } from "./pack-leads.ts";
import { isVideoFile, ruleChoice } from "./pack-rule.ts";
import { PackStore } from "./pack-store.ts";
import { NOTHING_ASIDE, type Aside } from "./put-aside.ts";
import { keptKeyOf, releaseKey, type Candidate } from "./search.ts";

/** Questions one prepare run may ask (each one or two model calls). */
export const MAX_ASKS_PER_RUN = 3;
/**
 * How long after a prepare run starts its tie-breaker questions may still be asked: the pack window
 * (Play's wait) plus a minute. Live (2026-11-22) a question queued late in the 30 s window had a few
 * seconds and gave no answer (replies take ~2 s, up to ~20 s). After the window no new pack is
 * listed, but questions about packs already listed go on; StashFlow has been told "preparing" by
 * then, and the answer is remembered (`AnswerMemory`), so pressing Play again finds the file.
 */
export const ASK_WINDOW_MS = PACK_WINDOW_MS + 60_000;

/** No question starts, nor is one queued, with less than this left of the run's `ASK_WINDOW_MS`. */
export const MIN_ASK_MS = 5000;
/** The tie-breaker's share of the plugin's model calls a minute (`model-ledger.ts`). */
export const TIEBREAK_CALLS_PER_MINUTE = 6;
/** The tie-breaker's name in the shared ledger. */
export const TIEBREAK_CALLER = "pack-tiebreak";

/** A tied file by index and path: the files inside one archive set share its first volume's index. */
const tieKey = (f: ReleaseFile) => `${f.index}|${f.path}`;
/** Answers kept per `pack-ai/<hex>` key (16 keys: 640 Scene-and-pack answers, ~160 KB in all). */
export const MAX_ANSWERS_PER_BUCKET = 40;
/** A remembered path is cut to this many characters (it only confirms the file is the same). */
const PATH_KEPT = 160;

const basename = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** A question for the model, waiting for its own job step. */
export interface PendingAsk {
  lead: PackLead;
  /** `tied`: the rule's best files tie (`among`, as `tieKey`); `missed`: the rule found nothing. */
  kind: "tied" | "missed";
  among?: string[];
}

/** The tie-breaker's part of a prepare run (`PackRun.ai`). */
export interface AskState {
  /** Questions asked in this run, failures included. */
  asked: number;
  /** Packs (`keptKeyOf`) asked about in this run, whatever came of it. */
  packs: string[];
  pending?: PendingAsk;
  /** Questions answered "none" (or not sure, or a pick refused), and questions with no usable answer. */
  none?: number;
  failed?: number;
  /** Why questions had no usable answer (`modelFailureCode`, or `unreadable`), each once, for the job's last line. */
  failedWhy?: string[];
  /** The model's pick that is being played, for the job's last message. */
  chose?: string;
}

export const newAskState = (): AskState => ({ asked: 0, packs: [] });

// ---- What is remembered -------------------------------------------------------------------------

/** One answer: the file chosen (`-1` for none), its path (cut), and when. */
type Answer = [number, string, number];
interface AnswerBucket {
  /** The question's version: answers to another question are not reused. */
  q: string;
  a: Record<string, Answer>;
}

const ANSWER_PREFIX = "pack-ai/";

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}

/** The model's answers per Scene and pack, in 16 small keys by Scene. A cache: a failed write is skipped. */
export class AnswerMemory {
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
  }

  private static bucketOf(sceneId: string): string {
    return ANSWER_PREFIX + (parseInt(hash(sceneId), 36) % 16).toString(16);
  }

  private static keyOf(sceneId: string, pack: string): string {
    return `${sceneId}|${hash(pack)}`;
  }

  private async bucket(name: string): Promise<AnswerBucket> {
    try {
      const raw = await this.host.kv.get(name);
      const parsed = raw ? (JSON.parse(raw) as Partial<AnswerBucket>) : null;
      if (parsed && parsed.q === TIEBREAK_VERSION && parsed.a && typeof parsed.a === "object") return { q: TIEBREAK_VERSION, a: parsed.a };
    } catch {
      // Unreadable: start afresh.
    }
    return { q: TIEBREAK_VERSION, a: {} };
  }

  /** The answer for this Scene and pack: a file (`index`, `path`), "none", or undefined when never asked. */
  async get(sceneId: string, pack: string): Promise<{ index: number; path: string } | "none" | undefined> {
    const answer = (await this.bucket(AnswerMemory.bucketOf(sceneId))).a[AnswerMemory.keyOf(sceneId, pack)];
    if (!Array.isArray(answer) || typeof answer[0] !== "number") return undefined;
    return answer[0] < 0 ? "none" : { index: answer[0], path: String(answer[1] ?? "") };
  }

  async put(sceneId: string, pack: string, file: ReleaseFile | null, now: number): Promise<void> {
    const name = AnswerMemory.bucketOf(sceneId);
    const bucket = await this.bucket(name);
    bucket.a[AnswerMemory.keyOf(sceneId, pack)] = file ? [file.index, file.path.slice(0, PATH_KEPT), now] : [-1, "", now];
    const oldest = Object.entries(bucket.a).sort(([, a], [, b]) => a[2] - b[2]);
    while (oldest.length > MAX_ANSWERS_PER_BUCKET) delete bucket.a[oldest.shift()![0]];
    try {
      await this.host.kv.put(name, JSON.stringify(bucket));
    } catch (caught) {
      if (!isQuotaError(caught)) throw caught;
    }
  }
}

// ---- Choosing in a pack, and asking -------------------------------------------------------------

/** The pack's key for questions and answers: without an NZB link's API key. */
const packKeyOf = (lead: PackLead) => keptKeyOf(lead.candidate);

/** What asking came to. `asked`: a model call was made (the job then ends its call). */
export interface AskOutcome {
  found: Candidate | null;
  /** `found` is the model's own pick, played at high confidence after `checkPick` (else the rule's). */
  byModel?: boolean;
  asked: boolean;
  /** For the job's message. */
  said: string;
}

/**
 * The tie-breaker for one prepare call: `choose` is the in-pack rule with the model's answers
 * (remembered, or queued as `state.pending`), `askPending` asks the queued question. `timeLeft` is
 * what is left of the run's `ASK_WINDOW_MS`.
 */
export class PackAsker implements PackTieBreaker {
  readonly state: AskState;
  private readonly host: Host;
  private readonly sceneId: string;
  private readonly timeLeft: () => number;
  private readonly memory: AnswerMemory;

  /** What is put aside for the Scene: a Pack's file found the wrong length is never asked about. */
  private readonly aside: Aside;

  constructor(host: Host, sceneId: string, state: AskState, timeLeft: () => number, aside: Aside = NOTHING_ASIDE) {
    this.aside = aside;
    this.host = host;
    this.sceneId = sceneId;
    this.state = state;
    this.timeLeft = timeLeft;
    this.memory = new AnswerMemory(host);
  }

  /** Whether this Ether has a language model for the plugin (v0.3.18, `permissions.ai`). */
  get enabled(): boolean {
    return typeof this.host.ai?.complete === "function";
  }

  /** Whether a question could be asked now: a model, and time left in the window. */
  mayAsk(): boolean {
    return this.enabled && this.timeLeft() >= MIN_ASK_MS;
  }

  private mayQueue(pack: string): boolean {
    return this.mayAsk() && !this.state.pending && this.state.asked < MAX_ASKS_PER_RUN && !this.state.packs.includes(pack);
  }

  /**
   * The pack with the Scene's file chosen, or null. A confident rule match as it is; a tie or a
   * miss from the model's remembered answer, else queued as the pending question (null here),
   * else as the rule has it (`confirmedOnly`: else nothing).
   */
  async choose(facts: SceneFacts, lead: PackLead, files: ReleaseFile[], confirmedOnly = false): Promise<Candidate | null> {
    const rule = ruleChoice(facts, files, lead.pointed, lead.candidate.title);
    const confident = rule.best !== null && rule.tied.length < 2;
    // `confirmedOnly`: a tie or a miss answers only with the model's own pick, never the rule's tie pick.
    const today = rule.best && (confident || !confirmedOnly) ? withFile(lead, rule.best) : null;
    if (!this.enabled) return today;
    const tied = rule.best !== null && rule.tied.length >= 2;
    if (rule.best && !tied) return today;
    const pack = packKeyOf(lead);
    const remembered = await this.memory.get(this.sceneId, pack);
    if (remembered === "none") return today;
    if (remembered) {
      const file = files.find((f) => f.index === remembered.index && f.path.slice(0, PATH_KEPT) === remembered.path);
      if (file && isVideoFile(file) && (!tied || rule.tied.includes(file))) return withFile(lead, file);
      return today;
    }
    if (!this.mayQueue(pack)) return today;
    if (tied) {
      this.state.pending = { lead, kind: "tied", among: rule.tied.map(tieKey) };
      return null;
    }
    if (shortlist(facts, files, lead.candidate.title).length === 0) return null;
    this.state.pending = { lead, kind: "missed" };
    return null;
  }

  /**
   * Ask the pending question (taking it off the run). The answer when the model's pick is played;
   * otherwise what the rule had (a tie's pick, or nothing). `now` is the call's time, for the ledger
   * and the memory.
   */
  async askPending(facts: SceneFacts, now: number): Promise<AskOutcome> {
    const pending = this.state.pending;
    if (!pending) return { found: null, asked: false, said: "" };
    this.state.pending = undefined;
    const pack = packKeyOf(pending.lead);
    if (!this.state.packs.includes(pack)) this.state.packs.push(pack);
    const listed = await new PackStore(this.host).get(releaseKey(pending.lead.candidate));
    if (!listed) return { found: null, asked: false, said: "" };
    const files = filesLeft(pending.lead, listed, this.aside);
    const rule = ruleChoice(facts, files, pending.lead.pointed, pending.lead.candidate.title);
    const today = rule.best ? withFile(pending.lead, rule.best) : null;
    const notAsked = (said: string): AskOutcome => ({ found: today, asked: false, said });
    if (!this.mayAsk()) return notAsked("");
    const ledger = new ModelLedger(this.host.kv);
    const room = await ledger.room(now, TIEBREAK_CALLER, TIEBREAK_CALLS_PER_MINUTE);
    if (room < 1) return notAsked(" The language model's calls this minute are used up.");
    const list =
      pending.kind === "tied"
        ? files.filter((f) => isVideoFile(f) && (pending.among ?? []).includes(tieKey(f))).slice(0, TIEBREAK_MAX_FILES)
        : shortlist(facts, files, pending.lead.candidate.title);
    if (list.length === 0) return notAsked("");

    this.state.asked++;
    await ledger.record(now, TIEBREAK_CALLER, 1);
    let retried = false;
    const failed = (said: string, why: string): AskOutcome => {
      this.state.failed = (this.state.failed ?? 0) + 1;
      if (!(this.state.failedWhy ?? []).includes(why)) this.state.failedWhy = [...(this.state.failedWhy ?? []), why];
      return { found: today, asked: true, said };
    };
    let asked;
    try {
      asked = await askTiebreak(this.host.ai!, facts, list, {
        packName: pending.lead.candidate.title,
        timeoutMs: () => Math.min(TIEBREAK_TIMEOUT_MS, this.timeLeft()),
        mayRetry: () => {
          if (room < 2 || this.timeLeft() < MIN_ASK_MS) return false;
          retried = true;
          return true;
        },
      });
    } catch (caught) {
      if (retried) await ledger.record(now, TIEBREAK_CALLER, 1);
      const code = modelFailureCode(caught);
      if (code === "rate_limited") await ledger.hold(now);
      return failed(` The language model gave no answer (${code}).`, code);
    }
    if (asked.retried) await ledger.record(now, TIEBREAK_CALLER, 1);
    const answer = asked.answer;
    if (!answer) return failed(" The language model's answer could not be read.", "unreadable");

    const among = `${list.length} file${list.length === 1 ? "" : "s"}`;
    const none = async (said: string): Promise<AskOutcome> => {
      this.state.none = (this.state.none ?? 0) + 1;
      await this.memory.put(this.sceneId, pack, null, now);
      return { found: today, asked: true, said };
    };
    if (answer.file < 0) return none(` The language model found none of ${among} in a pack to be this Scene.`);
    const picked = list[answer.file]!;
    const name = basename(picked.path).slice(0, 120);
    if (answer.confidence !== "high") return none(` The language model was not sure of "${name}" (${answer.confidence}) among ${among}.`);
    const verdict = checkPick(facts, picked, files);
    if (!verdict.ok) return none(` The language model's pick "${name}" was refused: ${verdict.why}.`);
    await this.memory.put(this.sceneId, pack, picked, now);
    const chose = ` The language model chose "${name}" among ${among} in a pack.`;
    this.state.chose = chose;
    return { found: withFile(pending.lead, picked), byModel: true, asked: true, said: chose };
  }
}

/** The tie-breaker's part of the job's last message. */
export function askNoteOf(state: AskState | undefined): string {
  if (!state) return "";
  if (state.chose) return state.chose;
  if (state.asked === 0) return "";
  const parts = [state.none ? `${state.none} said none or not sure` : "", state.failed ? `${state.failed} without an answer${state.failedWhy?.length ? ` (${state.failedWhy.join(", ")})` : ""}` : ""].filter(Boolean);
  return ` Asked the language model about ${state.asked} pack${state.asked === 1 ? "" : "s"}${parts.length ? `: ${parts.join(", ")}` : ""}.`;
}
