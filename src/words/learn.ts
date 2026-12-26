// Learned words: asks the owner's language model what words the search rules left most likely
// mean, and keeps the answers the library confirms (plan §7, "Search learns new words";
// built 2026-11-22).
//
// **A task of Background work** (`words/work-task.ts`, `work/job.ts`), Learned words, a long queue:
//
// - Ether allows the model in jobs and declared scheduled routes and refuses it on adapter
//   requests (`AICompleteAllowedPath`, `host_ai.go`), but for a declared search route under
//   `permissions.ai: "complete+search"` (v0.3.18, #702). A poor StashFlow search asks there once,
//   with a short timeout (`inline.ts`); whatever it could not settle in time is asked here, with
//   Ether's full 30 s, and the answer reaches the Scene search through plugin storage.
// - A model call can take 30 s; a model failure ends only this task's run, never the others'.
//
// **Wanted only when there is something to ask** (searches waiting in `words/misses`) and Ether
// has a model to ask; with no model lent (no `ai`) it never runs, so there is nothing in health.
// After `not_configured`, `forbidden` or a missing service it waits `QUIET_AFTER_REFUSAL_MS`
// before trying again, unless the Owner presses Run now.
//
// **One question per call, paced**: `PACE_MS` after a question of one model call, twice that
// after one that took the schema-less retry, so at most 15 calls a minute, under Ether's 20 a
// minute per plugin, which leaves room for Play's tie-breaker. At most
// `MAX_CALLS_PER_RUN` calls a run, retries included; the rest waits for the task's next run. The
// waits between calls are Background work's other tasks' time. Each
// question asks about `BATCH` searches.
//
// **How the question is asked** (`model.ts`): a loose schema (`answers`, an array) with the exact
// JSON shape and an example in the prompt; on `invalid_output` once more without a schema, the text
// read here. On 2026-11-22 the first live run (DeepSeek `deepseek-flash`) sent a strict schema (a
// `oneOf` of candidate enums per answer) and every reply came back `invalid_output`.
//
// **Never throws.** `rate_limited` waits a minute and tries once more; `timeout`,
// `unavailable` or an unreadable reply count a try against those searches, which leave the queue
// after `MAX_TRIES` **without** their words being marked unknown, so they are asked about again
// the next time they are searched. A refusal or a second rate limit ends the run as `failed`, so
// Background work rests the task 15 minutes; it is shown on the Diagnostics page (its "Search
// words" line, `status/diagnostics.ts`).
//
// **Every answer is checked before it is kept** (`readMeaning`): the words must be ones the search
// left, the name must resolve to one of the candidates offered (`vocab.ts`, `resolveName`: exactly,
// or the only one equal once case and accents are folded) and one the library has a Scene with
// (`LibraryReader.has`), the age range inside 18–99 and narrower than it. A Studio or Performer
// must also be what the words spell (`fitsWord`): on 2026-11-22 deepseek-flash read "petit" (petite,
// a body type) as the Studio "Petited", whose name merely starts with it. Words are marked
// `unknown` (not asked about again for a month) only when the model answered for them: "unknown",
// or a name the library refuses. A word the reply left out stays pending like a failed question.
//
// **What it keeps looks after itself** (2026-11-28, saved filters 02, `learned.ts`): a learned word
// no search used for 30 days is forgotten, and its words are then asked about again when searched.
// The owner can clear every learned word from the Diagnostics page (`words-clear`).

import { plural } from "../actions.ts";
import { countsSentence, endJobRun, NOTHING_NEW } from "../job-reply.ts";
import type { Host } from "../host.ts";
import { libraryReader, type LibraryReader } from "../stash/directory.ts";
import type { StashDB } from "../stashdb/client.ts";
import { fold, type Meaning } from "../stash/understand.ts";
import { askModel, failureText, hasModel, type ModelFailure } from "./model.ts";
import { addLearned, MAX_TRIES, readMisses, writeMisses, type LastRun, type Learned, type Miss } from "./learned.ts";
import { candidatesFor, closeTag, fitCandidates, LOOK_FIELDS, phrasesFor, resolveName, spellsName, type Candidates, type LookField } from "./vocab.ts";

/**
 * Searches asked about in one model call. One (2026-11-22): a reasoning model (deepseek-flash) took
 * past Ether's 30 s host-call ceiling on three searches with their candidate lists. A run's
 * `MAX_CALLS_PER_RUN` calls still cover that many searches.
 */
export const BATCH = 1;
let batchSize = BATCH;
/** Tests only: ask about `n` searches per call (the multi-search answers they script). */
export function setLearnBatchForTests(n: number = BATCH): void {
  batchSize = n;
}
export const PACE_MS = 4000;
export const MAX_CALLS_PER_RUN = 8;
export const RATE_WAIT_MS = 60_000;
export const QUIET_AFTER_REFUSAL_MS = 6 * 3600_000;
/** The most answers one reply is read for. */
export const MAX_ANSWERS = 40;

/** Failures that say the model cannot be used now, as opposed to this question failing. */
const REFUSALS: ReadonlySet<ModelFailure> = new Set(["absent", "not_configured", "forbidden"]);

/** Wanted when there are searches to ask about and a model to ask, and the model has not refused lately. */
export async function wordsWanted(host: Host, now = Date.now()): Promise<boolean> {
  if (!hasModel(host)) return false;
  const store = await readMisses(host.kv).catch(() => null);
  if (!store || store.misses.length === 0) return false;
  return !(store.last?.failure && REFUSALS.has(store.last.failure) && now - store.last.at < QUIET_AFTER_REFUSAL_MS);
}

/** Run now: the quiet after a refusal lifted; false when no search waits or there is no model to ask. */
export async function runWordsNow(host: Host, now = Date.now()): Promise<boolean> {
  if (!hasModel(host)) return false;
  const store = await readMisses(host.kv);
  if (store.misses.length === 0) return false;
  if (store.last?.failure && REFUSALS.has(store.last.failure)) {
    delete store.last.failure;
    await writeMisses(host.kv, store, now);
  }
  return true;
}

/** Its name in the plugin's log. */
const LOG_NAME = "Search words";

export interface JobReply {
  progress?: string;
  continueInMs?: number;
  continuation?: unknown;
  done?: boolean;
  /** The run ended on the model's refusal or a second rate limit: not tried again for a while. */
  failed?: true;
}

interface Turn {
  /** Model calls this run, retries included. */
  calls: number;
  rateWaits: number;
  /** New words learned this run, for its last line. */
  learned: number;
}

const turnOf = (body: unknown): Turn => {
  const c = (body as { continuation?: Partial<Turn> } | null)?.continuation;
  return { calls: Number(c?.calls) || 0, rateWaits: Number(c?.rateWaits) || 0, learned: Number(c?.learned) || 0 };
};

/** The answer's exact shape, shown to the model in the prompt. */
const ANSWER_EXAMPLE = '{"answers": [{"search": 0, "words": "stokings", "meaning": {"tag": "Stockings"}}, {"search": 1, "words": "hd", "meaning": {"filler": true}}, {"search": 1, "words": "zorp", "meaning": {"unknown": true}}]}';

export const LEARN_SYSTEM = [
  "Answer at once, without long deliberation: a short JSON reply is all that is needed.",
  "Each search below was typed into the search box of a video library. Some of its words were not understood: they are listed under \"unclear\", as single words and as pairs of neighbouring words.",
  "For each unclear word or pair, say what it most likely means, as one of these meanings:",
  '- a name from the lists given, copied exactly as written there: {"tag": "<a name from lists.tags>"}, {"performer": "<from lists.performers>"}, {"studio": "<from lists.studios>"}, {"hair": "<from lists.hair>"}, {"eyes": "<from lists.eyes>"}, {"ethnicity": "<from lists.ethnicity>"} or {"country": "<from lists.country>"};',
  '- a performer age range in whole years from 18 to 99: {"age": {"min": 18, "max": 25}};',
  '- {"filler": true} when it adds nothing to the search (words like "video", "scenes", "hd");',
  '- {"unknown": true} when unsure, or when no name in the lists fits. Never invent a name, and never use a name that is not in the lists.',
  "An ordinary word, or a misspelling of one, means a tag or a look (hair, eyes, ethnicity, body type and the like) before a studio or performer: \"petit\" is the tag \"Petite\", not a studio whose name merely starts with it. Choose a studio or performer only when the word clearly is that name, or that name misspelt by a letter (\"vixn\" for \"Vixen\").",
  'Only when you are certain the word means a studio or performer whose name it does not spell (a well-known nickname or abbreviation), add "sure": true to that answer, next to "meaning".',
  "Answer with one JSON object and nothing else: no markdown, no code fence, no other keys. Exactly this shape:",
  ANSWER_EXAMPLE,
  '- "search": the search\'s number, a whole number.',
  '- "words": the unclear word or pair, exactly as listed.',
  '- "meaning": one object with exactly one key, as above.',
  "Give one answer for every unclear word; a pair only when the two words mean one thing together.",
].join("\n");

/**
 * The schema Ether checks the reply against, kept loose: an object with an `answers` array. Every
 * bound (search numbers, words, names from the lists, the age range) is checked by `readAnswers`,
 * where a near miss is read rather than lost to `invalid_output`.
 */
export function learnSchema(): Record<string, unknown> {
  return {
    type: "object",
    required: ["answers"],
    properties: {
      answers: { type: "array", description: 'One {"search", "words", "meaning"} object per unclear word or pair.' },
    },
  };
}

/** The question for one batch: only the search words and candidate names. */
export function learnQuestion(batch: Miss[], c: Candidates): { messages: { role: "system" | "user"; content: string }[]; schema: Record<string, unknown> } {
  const lists = Object.fromEntries(Object.entries(c).filter(([, v]) => v.length > 0));
  const user = { searches: batch.map((m, i) => ({ search: i, words: m.q, unclear: phrasesFor(m.left) })), lists };
  return { messages: [{ role: "system", content: LEARN_SYSTEM }, { role: "user", content: JSON.stringify(user) }], schema: learnSchema() };
}

/** What one answer said about its words: a meaning the library confirms, or why there is none. */
export type Reading = Meaning | "unknown" | "refused";

/** A model's spelling of a key: `Tag`, `hair_color`, `eye`. */
const KEY_ALIASES: Record<string, string> = { tags: "tag", performers: "performer", studios: "studio", network: "studio", hair_color: "hair", haircolor: "hair", eye: "eyes", eye_color: "eyes", eyecolor: "eyes", nationality: "country", ages: "age" };
const keyOf = (k: string) => {
  const key = k.trim().toLowerCase();
  return KEY_ALIASES[key] ?? key;
};
const truthy = (v: unknown) => v === true || (typeof v === "string" && v.trim().toLowerCase() === "true");
const whole = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\d+\s*$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) ? n : null;
};

/**
 * One answer's meaning, read defensively and checked against the candidates and the library.
 * `"unknown"` when the model said so; `"refused"` when it named something that is not one
 * candidate the library has, or an age range that is not one; null when it is not a meaning at all
 * (then the words count as unanswered). Near misses are read: a key or name in another case or
 * with other accents, a number as a string, `"filler"` or `"unknown"` as a bare string.
 */
export async function readMeaning(raw: unknown, c: Candidates, reader: LibraryReader): Promise<Reading | null> {
  if (typeof raw === "string") {
    const s = raw.trim().toLowerCase();
    return s === "filler" ? { kind: "filler" } : s === "unknown" ? "unknown" : null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const m: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) m[keyOf(k)] ??= v;
  const has = (field: string, value: string) => reader.has(field, value).catch(() => false);
  const named = (key: string) => (Array.isArray(m[key]) && (m[key] as unknown[]).length === 1 ? (m[key] as unknown[])[0] : m[key]);

  if (truthy(m.unknown)) return "unknown";
  if ("tag" in m) {
    const tag = resolveName(named("tag"), c.tags);
    return tag && (await has("tags", tag)) ? { kind: "tag", name: tag } : "refused";
  }
  if ("performer" in m) {
    const performer = resolveName(named("performer"), c.performers);
    return performer && (await has("performers", performer)) ? { kind: "performer", name: performer } : "refused";
  }
  if ("studio" in m) {
    const studio = resolveName(named("studio"), c.studios);
    if (!studio) return "refused";
    if (await has("network", studio)) return { kind: "studio", name: studio, field: "network" };
    return (await has("studio", studio)) ? { kind: "studio", name: studio, field: "studio" } : "refused";
  }
  for (const field of LOOK_FIELDS as readonly LookField[]) {
    if (!(field in m)) continue;
    const value = resolveName(named(field), c[field]);
    return value && (await has(field, value)) ? { kind: "look", field, value } : "refused";
  }
  if ("age" in m) {
    const age = m.age && typeof m.age === "object" ? (m.age as Record<string, unknown>) : null;
    if (!age) return "refused";
    const lo = age.min === undefined || age.min === null ? 18 : whole(age.min);
    const hi = age.max === undefined || age.max === null ? 99 : whole(age.max);
    if (lo === null || hi === null || lo < 18 || hi > 99 || lo > hi || (lo === 18 && hi === 99)) return "refused";
    return { kind: "age", lo, hi };
  }
  if (truthy(m.filler)) return { kind: "filler" };
  return null;
}

/**
 * Whether a meaning fits the words it is for. A Tag, look, age or filler always does (the library
 * checked the name). A Studio or Performer must be what the words spell (`spellsName`: the name,
 * or one letter off); a looser one ("petit" for the Studio "Petited") only when the model said it
 * is `sure` and no Tag on offer is close to the words, which would be the ordinary reading.
 */
export function fitsWord(phrase: string, meaning: Meaning, tags: readonly string[], sure: boolean): boolean {
  if (meaning.kind !== "studio" && meaning.kind !== "performer") return true;
  return spellsName(phrase, meaning.name) || (sure && !closeTag(phrase, tags));
}

/** One readable answer: the search it is for, its folded words, and what it said. */
export interface ReadAnswer {
  miss: Miss;
  phrase: string;
  reading: Reading;
  /** A Studio or Performer kept only on the model's word (`fitsWord`): stored so a re-read keeps it. */
  sure?: true;
}

/**
 * The answers in a reply that hold: a search number on the batch (a whole number, or one written
 * as a string), words that search left (compared folded), and a readable meaning. Anything else is
 * passed over; the first answer for a search's words is the one kept.
 */
export async function readAnswers(json: unknown, batch: Miss[], c: Candidates, reader: LibraryReader): Promise<ReadAnswer[]> {
  const list = (json as { answers?: unknown } | null)?.answers;
  if (!Array.isArray(list)) return [];
  const out: ReadAnswer[] = [];
  const seen = new Set<string>();
  for (const raw of list.slice(0, MAX_ANSWERS)) {
    if (!raw || typeof raw !== "object") continue;
    const a = raw as Record<string, unknown>;
    const at = whole(a.search);
    const miss = at === null ? undefined : batch[at];
    if (!miss || typeof a.words !== "string") continue;
    const phrase = fold(a.words);
    // Only words this search left: never a word the rules read, or one the model made up.
    if (!phrasesFor(miss.left).includes(phrase) || seen.has(`${at}\n${phrase}`)) continue;
    let reading = await readMeaning(a.meaning, c, reader);
    if (reading === null) continue;
    const sure = truthy(a.sure) || truthy((a.meaning as { sure?: unknown } | null)?.sure);
    let onWord = false;
    if (typeof reading === "object") {
      if (!fitsWord(phrase, reading, c.tags, sure)) reading = "refused";
      else onWord = (reading.kind === "studio" || reading.kind === "performer") && !spellsName(phrase, reading.name);
    }
    seen.add(`${at}\n${phrase}`);
    out.push({ miss, phrase, reading, ...(onWord ? { sure: true as const } : {}) });
  }
  return out;
}

/** One call of Learned words. `db` is for tests. Never throws: every outcome is a progress line. */
export async function learnStep(host: Host, body: unknown = {}, db?: StashDB, now = Date.now()): Promise<JobReply> {
  const turn = turnOf(body);
  const store = await readMisses(host.kv);
  if (store.misses.length === 0) return endJobRun(host, LOG_NAME, NOTHING_NEW, "No searches to learn from.");
  if (!hasModel(host)) return { done: true, progress: failureText("absent") };

  const batch = [...store.misses].sort((a, b) => b.n - a.n || b.at - a.at).slice(0, batchSize);
  const reader = libraryReader(host, db);
  const phrases = [...new Set(batch.flatMap((m) => phrasesFor(m.left)))];
  const candidates = fitCandidates(await candidatesFor(host, reader, phrases));
  const { messages, schema } = learnQuestion(batch, candidates);
  // The schema-less retry is a second call: only when the run has room for it.
  const reply = await askModel(host, messages, schema, { mayRetry: () => turn.calls + 2 <= MAX_CALLS_PER_RUN });
  const calls = turn.calls + reply.calls;
  /** Call again while searches wait and the run has calls left; else the Owner's sentence, with `progress` to the log. */
  const keepGoing = (progress: string, waiting: number, learnedNow = 0): JobReply => {
    const learned = turn.learned + learnedNow;
    return waiting > 0 && calls < MAX_CALLS_PER_RUN
      ? { progress, continueInMs: PACE_MS * Math.max(1, reply.calls), continuation: { ...turn, calls, learned } }
      : endJobRun(host, LOG_NAME, countsSentence([[learned, `${plural(learned, "new search word", "new search words")} learned`]]), progress);
  };
  const asked = new Set(batch.map((m) => m.q));

  if (!reply.ok) {
    store.last = { at: now, asked: batch.length, learned: 0, failure: reply.failure, message: failureText(reply.failure), detail: reply.message?.slice(0, 300) };
    if (reply.failure === "rate_limited" && turn.rateWaits < 1) {
      await writeMisses(host.kv, store, now);
      return { progress: "The language model is busy; trying again in a minute.", continueInMs: RATE_WAIT_MS, continuation: { ...turn, calls, rateWaits: turn.rateWaits + 1 } };
    }
    if (REFUSALS.has(reply.failure) || reply.failure === "rate_limited") {
      await writeMisses(host.kv, store, now);
      return { done: true, failed: true, progress: `Not learning now: ${failureText(reply.failure)}` };
    }
    // This question failed: a try against these searches; tried enough, they leave the queue, but
    // their words are never marked unknown for it (the model said nothing about them).
    for (const m of store.misses) if (asked.has(m.q)) m.tries = (m.tries ?? 0) + 1;
    store.misses = store.misses.filter((m) => (m.tries ?? 0) < MAX_TRIES);
    await writeMisses(host.kv, store, now);
    return keepGoing(`The model gave no usable answer (${reply.failure}${reply.retried ? ", asked twice" : ""}); ${store.misses.length} searches wait.`, store.misses.length);
  }

  const read = await readAnswers(reply.json, batch, candidates, reader);
  const { learned, waiting } = await keepAnswers(host.kv, batch, read, now, { countTries: true, last: { at: now, asked: batch.length, learned: 0 } });
  const how = reply.retried ? " (asked twice: the first reply did not fit the schema)" : "";
  return keepGoing(`Asked about ${batch.length} searches${how}; learned ${learned} new ${learned === 1 ? "word" : "words"}. ${waiting} searches wait.`, waiting, learned);
}

/**
 * Keeps what a readable reply said, as the job does and as a search's own question does
 * (`inline.ts`): the meanings as learned words, the words it placed nowhere as unknown (not asked
 * about again for a month), and every search all of whose words were answered out of the queue.
 * With `countTries`, a queued search the reply left words of counts a try, as a failed question
 * does. `last` (with the count learned filled in) is the job's outcome for the Diagnostics page.
 * Returns how many words were new and how many searches still wait.
 */
export async function keepAnswers(kv: Host["kv"], batch: Miss[], read: ReadAnswer[], now: number, { countTries, last }: { countTries: boolean; last?: LastRun }): Promise<{ learned: number; waiting: number }> {
  const fresh: Learned[] = [];
  const placed = new Set<string>();
  const refused = new Set<string>();
  const answered = new Map<string, Set<string>>();
  for (const { miss, phrase, reading, sure } of read) {
    const words = phrase.split(" ");
    const mine = answered.get(miss.q) ?? new Set<string>();
    for (const w of words) mine.add(w);
    answered.set(miss.q, mine);
    if (reading === "unknown" || reading === "refused") for (const w of words) refused.add(w);
    else {
      fresh.push({ phrase, meaning: reading, at: now, from: miss.q, ...(sure ? { sure } : {}) });
      for (const w of words) placed.add(w);
    }
  }
  const learned = await addLearned(kv, fresh, now);
  // A search whose every word was answered leaves the queue; one with words the reply left out is
  // a try, as a failed question is.
  const asked = new Set(batch.map((m) => m.q));
  const done = new Set(batch.filter((m) => m.left.every((w) => answered.get(m.q)?.has(w))).map((m) => m.q));
  const left = await readMisses(kv);
  if (countTries) for (const m of left.misses) if (asked.has(m.q) && !done.has(m.q)) m.tries = (m.tries ?? 0) + 1;
  left.misses = left.misses.filter((m) => !done.has(m.q) && (m.tries ?? 0) < MAX_TRIES);
  const already = new Set(left.unknown.map((u) => u.w));
  left.unknown.push(...[...refused].filter((w) => !placed.has(w) && !already.has(w)).map((w) => ({ w, at: now })));
  if (last) left.last = { ...last, learned };
  await writeMisses(kv, left, now);
  return { learned, waiting: left.misses.length };
}
