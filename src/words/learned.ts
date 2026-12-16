// Searches the rules did not understand, and what the learning job learned from them
// (plan §7, "Search learns new words"; built 2026-11-22).
//
// **Two kv keys, both small.**
//
// - `words/misses`: StashFlow Scene searches (page 1) that left words no rule understood
//   (`leftoverWords`) **and** came back with fewer than `GOOD_RESULTS` Scenes. Folded (case,
//   accents and punctuation gone), deduplicated by the folded search, counted, at most
//   `MAX_MISSES` (the least asked and oldest go first) and `MAX_QUERY_CHARS` each. No viewer is
//   stored: a miss is the words alone. Also the words the model could not place (`unknown`, kept
//   `UNKNOWN_TTL_MS` so they are not asked about again) and the job's last outcome (`last`).
//   About 15 KB at most.
// - `words/learned`: what the model said a phrase means, **after** the add-on checked it against
//   the library (`learn.ts`): a Tag, Performer, Studio, look, age range or filler, at most
//   `MAX_LEARNED`, each forgotten once `UNUSED_TTL_MS` (30 days) pass with no search using it
//   (2026-11-28, saved filters 02). The whole list is ignored when its
//   `version` is not `LEARN_VERSION`, which is bumped whenever a meaning's shape or the question
//   asked changes, so nothing learned under other rules is used. About 30 KB at most.
//
// **Recording costs a search nothing it did not already pay**, and only on a poor one: no model,
// one kv read and write. (A poor search first asks the model itself, briefly, `inline.ts`; it is
// recorded here only when that did not settle it.) It is skipped altogether when Ether has no `ai` service (no model lent). Two poor searches at the same instant can lose one miss; it
// comes back the next time it is typed.
//
// **Last use.** A search that reads a learned word (`searchReader`, `understand`'s `onLearned`)
// stores when (`used`), at most once a day per word (`USE_REFRESH_MS`): an instance remembers what
// it refreshed today and asks storage nothing more for it, so most searches cost nothing; the
// first that day costs one read and, at most, one write. A word never used counts from when it
// was learned. A forgotten word is free to be asked about again (`toAsk` asks about a word not
// learned).
//
// **A search that already came back well is never recorded**: its words found Scenes as text
// (titles, Performers), and learning a meaning for them could only narrow a search that worked.

import type { Host, KvService } from "../host.ts";
import { fold, type Meaning } from "../stash/understand.ts";
import { hasModel, type ModelFailure } from "./model.ts";
import { spellsName } from "./vocab.ts";
import { plural, type ActionResult } from "../actions.ts";

export const MISSES_KEY = "words/misses";
export const LEARNED_KEY = "words/learned";

/** Bumped when what a learned entry means, or the question that taught it, changes. */
export const LEARN_VERSION = 2;

/** A search with at least this many Scenes on its first page went well: it is never learned from. */
export const GOOD_RESULTS = 10;
export const MAX_MISSES = 100;
export const MAX_QUERY_CHARS = 120;
/** Leftover words per search, at most: a longer one is mostly a title. */
export const MAX_LEFT = 6;
export const MAX_UNKNOWN = 300;
export const UNKNOWN_TTL_MS = 30 * 86_400_000;
export const MAX_LEARNED = 300;
/** A learned word no search used for this long is forgotten. */
export const UNUSED_TTL_MS = 30 * 86_400_000;
/** A word's last use is stored at most this often. */
export const USE_REFRESH_MS = 86_400_000;

/** One search no rule fully understood. */
export interface Miss {
  /** The search, folded. */
  q: string;
  /** Its words no rule understood, folded, in order. */
  left: string[];
  /** Times searched since first recorded. */
  n: number;
  /** Last searched, ms. */
  at: number;
  /** Scenes the last search found. */
  results: number;
  /**
   * Questions about it that gave no readable answer for all its words (timeout, unavailable,
   * `invalid_output` twice, a word left out); it leaves the queue after `MAX_TRIES`, its words
   * not marked unknown, so the next time it is searched it is asked about again.
   */
  tries?: number;
}

/** What the learning job did last, for the Diagnostics page. */
export interface LastRun {
  at: number;
  asked: number;
  learned: number;
  failure?: ModelFailure;
  message?: string;
  /** What the model actually returned when it failed (an excerpt), for diagnosis. */
  detail?: string;
}

/**
 * The miss store's shape. 2 (2026-11-22): a word is marked unknown only when the model answered
 * that it is (or named something the library refuses), never because a question failed.
 */
export const MISS_STORE_VERSION = 2;

export interface MissStore {
  v: typeof MISS_STORE_VERSION;
  misses: Miss[];
  unknown: { w: string; at: number }[];
  last?: LastRun;
}

/** One learned phrase. */
export interface Learned {
  /** Folded words, one to three. */
  phrase: string;
  meaning: Meaning;
  /** When learned, ms. */
  at: number;
  /** When a search last used it, ms, to within `USE_REFRESH_MS`; absent: never since it was learned. */
  used?: number;
  /** The folded search it was learned from. */
  from: string;
  /**
   * A Studio or Performer the words do not spell, kept because the model was sure of it and no
   * close Tag was on offer (`fitsWord`, `learn.ts`). Without it such an entry is dropped on read.
   */
  sure?: true;
}

/**
 * Whether a stored entry still passes today's rules: a Studio or Performer must be what its words
 * spell (`spellsName`) unless it was kept on the model's word (`sure`). Checked on every read, so
 * an entry learned before the rule (2026-11-22: "petit" as the Studio "Petited") is dropped while
 * every good one stays, without bumping `LEARN_VERSION`.
 */
export function stillHolds(e: Learned): boolean {
  const m = e.meaning;
  if (m.kind !== "studio" && m.kind !== "performer") return true;
  return e.sure === true || spellsName(e.phrase, m.name);
}

export interface LearnedStore {
  version: number;
  entries: Learned[];
}

export const MAX_TRIES = 2;

async function readJSON<T>(kv: KvService, key: string): Promise<T | null> {
  const raw = await kv.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function readMisses(kv: KvService): Promise<MissStore> {
  const s = await readJSON<MissStore>(kv, MISSES_KEY).catch(() => null);
  if (!s || s.v !== MISS_STORE_VERSION || !Array.isArray(s.misses)) return { v: MISS_STORE_VERSION, misses: [], unknown: [] };
  return { ...s, unknown: Array.isArray(s.unknown) ? s.unknown.filter((u) => u && typeof u.w === "string") : [] };
}

export async function writeMisses(kv: KvService, store: MissStore, now = Date.now()): Promise<void> {
  const unknown = store.unknown.filter((u) => now - u.at < UNKNOWN_TTL_MS).slice(-MAX_UNKNOWN);
  // The most asked, then the most recent, are kept.
  const misses = [...store.misses].sort((a, b) => b.n - a.n || b.at - a.at).slice(0, MAX_MISSES);
  await kv.put(MISSES_KEY, JSON.stringify({ ...store, misses, unknown }));
}

/** Learned entries in force, as the reader wants them; empty when there are none or the version differs. */
export async function readLearnedEntries(kv: KvService, now = Date.now()): Promise<Learned[]> {
  const s = await readJSON<LearnedStore>(kv, LEARNED_KEY).catch(() => null);
  if (!s || s.version !== LEARN_VERSION || !Array.isArray(s.entries)) return [];
  return s.entries.filter((e) => e && typeof e.phrase === "string" && e.meaning && now - lastUse(e) < UNUSED_TTL_MS && stillHolds(e));
}

const lastUse = (e: Learned) => (typeof e.used === "number" ? e.used : e.at);

/** Per instance (by its storage), the phrases whose use was stored, and when. */
const refreshed = new WeakMap<object, Map<string, number>>();

/**
 * Notes that a search used these learned phrases: each one's `used` becomes `now` when it is a day
 * old or more. Two writers at once can lose one refresh (it is made again on the next day's use).
 */
export async function noteLearnedUse(kv: KvService, phrases: string[], now = Date.now()): Promise<void> {
  const mine = refreshed.get(kv) ?? new Map<string, number>();
  refreshed.set(kv, mine);
  const due = [...new Set(phrases)].filter((p) => now - (mine.get(p) ?? -Infinity) >= USE_REFRESH_MS);
  if (due.length === 0) return;
  const entries = await readLearnedEntries(kv, now);
  let changed = false;
  for (const e of entries) {
    if (!due.includes(e.phrase)) continue;
    if (now - lastUse(e) >= USE_REFRESH_MS) {
      e.used = now;
      changed = true;
    }
    mine.set(e.phrase, lastUse(e));
  }
  if (changed) await kv.put(LEARNED_KEY, JSON.stringify({ version: LEARN_VERSION, entries } satisfies LearnedStore));
}

/** Learned meanings by folded phrase, for `understand` (`searchReader`). */
export async function readLearned(kv: KvService, now = Date.now()): Promise<Map<string, Meaning>> {
  return new Map((await readLearnedEntries(kv, now)).map((e) => [e.phrase, e.meaning]));
}

/** Adds entries (a phrase already learned keeps its first meaning); returns how many were new. */
export async function addLearned(kv: KvService, entries: Learned[], now = Date.now()): Promise<number> {
  const kept = await readLearnedEntries(kv, now);
  const known = new Set(kept.map((e) => e.phrase));
  const fresh = entries.filter((e) => !known.has(e.phrase) && (known.add(e.phrase), true));
  if (fresh.length === 0) return 0;
  const all = [...kept, ...fresh].sort((a, b) => a.at - b.at).slice(-MAX_LEARNED);
  await kv.put(LEARNED_KEY, JSON.stringify({ version: LEARN_VERSION, entries: all } satisfies LearnedStore));
  return fresh.length;
}

/** Forgets everything learned and every pending search. */
export async function clearWords(kv: KvService): Promise<{ learned: number; misses: number }> {
  const learned = (await readLearnedEntries(kv)).length;
  const misses = (await readMisses(kv)).misses.length;
  await kv.delete(LEARNED_KEY);
  await kv.delete(MISSES_KEY);
  return { learned, misses };
}

/** The owner's "Clear learned words": the Diagnostics page's button (`status/diagnostics.ts`). */
export const CLEAR_WORDS_ACTION = "words-clear";

export async function clearWordsAction(kv: KvService): Promise<ActionResult> {
  const { learned, misses } = await clearWords(kv);
  return { toast: { text: `Forgot ${plural(learned, "learned word", "learned words")} and ${plural(misses, "waiting search", "waiting searches")}.`, kind: "success" }, refresh: true };
}

/**
 * What a search would be asked about: its folded words no rule understood, when there is a model
 * to ask, it found fewer than `GOOD_RESULTS` Scenes, it left 1 to `MAX_LEFT` words, and not every
 * one of them was learned or marked unknown already. Null otherwise. The one test a search passes
 * both to be recorded (`recordMiss`) and to be asked about at once (`inline.ts`).
 */
export async function toAsk(host: Host, q: string, left: string[], results: number, now = Date.now()): Promise<{ key: string; words: string[]; store: MissStore } | null> {
  if (!hasModel(host) || results >= GOOD_RESULTS) return null;
  const words = left.map(fold).filter(Boolean);
  if (words.length === 0 || words.length > MAX_LEFT) return null;
  const key = fold(q).slice(0, MAX_QUERY_CHARS);
  const store = await readMisses(host.kv);
  const learned = await readLearned(host.kv, now);
  const unknown = new Set(store.unknown.filter((u) => now - u.at < UNKNOWN_TTL_MS).map((u) => u.w));
  // Nothing new to ask about: every word was learned or tried already.
  if (words.every((w) => unknown.has(w) || learned.has(w))) return null;
  return { key, words, store };
}

/**
 * Notes a StashFlow search that left words no rule understood and found fewer than
 * `GOOD_RESULTS` Scenes. Never throws; does nothing without a model service.
 */
export async function recordMiss(host: Host, q: string, left: string[], results: number, now = Date.now()): Promise<boolean> {
  try {
    const ask = await toAsk(host, q, left, results, now);
    if (!ask) return false;
    const { key, words, store } = ask;
    const old = store.misses.find((m) => m.q === key);
    if (old) {
      old.n += 1;
      old.at = now;
      old.results = results;
      old.left = words;
    } else store.misses.push({ q: key, left: words, n: 1, at: now, results });
    await writeMisses(host.kv, store, now);
    return true;
  } catch {
    return false;
  }
}
