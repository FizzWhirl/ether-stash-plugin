// A language-model tie-breaker for finding a Scene's file inside a pack. On Play's path since
// 2026-11-22 through `playback/pack-ai.ts` (the prepare job only), and evaluated by the
// research build's action (`src/eval/ai-tiebreak.ts`, `/ether/action/ai-tiebreak-eval`).
//
// The idea: when
// the in-pack rule (`in-pack.ts`) sees several equally good files, or none, the owner's language
// model (`host.ai`, #669) is shown the Scene's facts and a shortlist of the pack's files and asked
// for one file or "none". Its pick is used only if it also passes `checkPick`: the same refusals
// the rule makes (numbers, extras, dates) plus an anchor in the file's own name, a performer who is
// not someone else, and a name no other file in the pack shares. A model may never make the rule
// looser than it is; it may only choose among files the rule cannot tell apart, or name a file the
// rule missed whose name still carries the Scene.

import type { AIService, ReleaseFile } from "../host.ts";
import { firstJsonObject } from "../model-json.ts";
import { isVideoFile } from "../playback/pack-rule.ts";
import { codeMatches, datesIn, performerMatches, studioMatches, type SceneFacts } from "./rule-f.ts";
import { dayGap, DVD_GAP_DAYS, EXTRA, numbersAgree, packMatcher, squashedNumberAgrees, titleFound, yearIn } from "./in-pack.ts";

/** The most files one question shows the model. */
export const TIEBREAK_MAX_FILES = 120;
/** The most bytes of file names one question carries (Ether allows 32 KiB of input in all). */
export const TIEBREAK_MAX_LIST_BYTES = 20_000;
/** How long one question may take. Play's pack window is 30 s, so a question must fit well inside. */
export const TIEBREAK_TIMEOUT_MS = 20_000;
/** How much of the Pack's name the question carries. */
const PACK_NAME_MAX = 300;
/** How long the model's reason may be. */
const REASON_MAX = 200;

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== "");
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const basename = (path: string) => path.split(/[\\/]/).pop() ?? path;
const stemOf = (path: string) => basename(path).replace(/\.[a-z0-9]{2,4}$/i, "");

// ---- What the model is shown ---------------------------------------------------------------------

/** How much a file's own name says about the Scene, to choose what a long pack's shortlist keeps. */
function signal(facts: SceneFacts, path: string, ruled: boolean): number {
  if (ruled) return 100;
  const stem = squash(stemOf(path));
  let s = 0;
  if (facts.performers.some((n) => squash(n).length >= 6 && stem.includes(squash(n)))) s += 4;
  else if (facts.performers.some((n) => (squash(words(n)[0] ?? "").length >= 4 && stem.includes(squash(words(n)[0]!))))) s += 1;
  s += 2 * titleFound(facts, path).found;
  const gap = dayGap(facts, path);
  if (gap !== null && gap <= 31) s += 3;
  if (studioMatches(facts, path)) s += 2;
  if (codeMatches(facts, path, true)) s += 8;
  if (sharedRun(facts, path) >= 8) s += 3;
  return s;
}

/**
 * The files the model is shown: every video file of a short pack, in the pack's order; for a long
 * one, the rule's candidates (read with the Pack's name, `packName`, as `ruleChoice` reads them)
 * and then the files whose names carry something of the Scene, best first, within
 * `TIEBREAK_MAX_FILES` and `TIEBREAK_MAX_LIST_BYTES`.
 */
export function shortlist(facts: SceneFacts, files: ReleaseFile[], packName?: string): ReleaseFile[] {
  const videos = files.filter(isVideoFile);
  const bytes = (list: ReleaseFile[]) => list.reduce((n, f) => n + basename(f.path).length + 6, 0);
  if (videos.length <= TIEBREAK_MAX_FILES && bytes(videos) <= TIEBREAK_MAX_LIST_BYTES) return videos;
  const score = packMatcher(facts, { name: packName, videos: videos.map((f) => f.path) });
  const ranked = videos
    .map((f, at) => ({ f, at, s: signal(facts, f.path, score(f.path) !== null) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s || a.at - b.at);
  const out: ReleaseFile[] = [];
  let used = 0;
  for (const { f } of ranked) {
    const cost = basename(f.path).length + 6;
    if (out.length >= TIEBREAK_MAX_FILES || used + cost > TIEBREAK_MAX_LIST_BYTES) break;
    out.push(f);
    used += cost;
  }
  return out;
}

/**
 * Which question this is: the prompt, the schema and how the answer is read. The evaluation keeps
 * its answers under this too, so a changed question starts a fresh run.
 */
export const TIEBREAK_VERSION = "3";

/** The answer's exact shape, shown to the model in the prompt. */
const ANSWER_EXAMPLE = '{"file": 3, "confidence": "high", "reason": "the date 2018.05.06 and two title words"}';

export const TIEBREAK_SYSTEM = [
  "You identify which video file in a multi-video pack is one particular adult-site Scene, from file names alone.",
  "You are given the Scene's facts from StashDB, the pack's name when known, and a numbered list of file names from one pack.",
  "Answer with the number of the file that is this Scene, or -1 when no file is clearly this Scene.",
  "Rules:",
  "- Playing the wrong video is much worse than playing nothing. When unsure, answer -1.",
  "- A file is this Scene only if its name points at this Scene specifically: its date, its title words, its scene code, or a performer's name with the Scene's own title or number.",
  "- A performer's name alone is not enough: a pack holds many Scenes of the same performer.",
  "- The pack's name says whose pack it is: a Studio's pack holds that Studio's Scenes, a performer's pack her Scenes of many Studios. A Studio's name run into a longer one ('BlackedRaw' for Blacked) may be another Studio.",
  "- Numbers must agree: 'Part Four' is not '2', 'Scene 3' is not 'sc2', '#7' is not '11'. A title without a number may be the first of a series, never the second.",
  "- A different performer with the same first name is a different person ('crystalrush' is not Crystal Lopez; 'alyssa' may not be 'Alyssa R').",
  "- Behind-the-scenes, interview or bonus files are not the main Scene, and the reverse.",
  "- Several files with the same bare name cannot be told apart: answer -1 rather than choose one.",
  "Answer with one JSON object and nothing else: no markdown, no code fence, no other keys. Exactly this shape:",
  ANSWER_EXAMPLE,
  '- "file": a whole number from the list, or -1. Not a string, not the file name.',
  '- "confidence": "high", "medium" or "low", in lower case; "high" only when the name settles it.',
  '- "reason": one short sentence, at most 20 words; do not repeat the file name.',
].join("\n");

/** The Scene's facts as the model sees them: no ids, nothing the file names could not carry. */
function factsForModel(facts: SceneFacts): Record<string, unknown> {
  return {
    title: facts.title,
    date: facts.date,
    studio: facts.studio,
    studioOtherNames: facts.studioAliases?.length ? facts.studioAliases : undefined,
    performers: facts.credited?.length ? facts.credited : facts.performers,
    performerOtherNames: facts.credited?.length ? facts.performers.filter((n) => !facts.credited!.includes(n)) : undefined,
    code: facts.code ?? undefined,
  };
}

/**
 * The reply budget. The answer is about 40 tokens, but a reasoning model's thinking counts against
 * it (DeepSeek's reasoning models do), and a reply cut short is not JSON.
 */
// Ether's ceiling: at 1,024, DeepSeek `deepseek-flash` spent it all thinking and replied empty (2026-11-22).
export const TIEBREAK_MAX_TOKENS = 4096;

/**
 * The question for `ai.complete`: messages, the answer's JSON schema, and its bounds. With
 * `schema` false (the retry after `invalid_output`) the same question goes without one, and the
 * text is read here.
 */
export function tiebreakRequest(facts: SceneFacts, list: ReleaseFile[], timeoutMs: number = TIEBREAK_TIMEOUT_MS, schema = true, packName?: string) {
  const lines = list.map((f, i) => `${i}: ${basename(f.path)}`).join("\n");
  // The name as the indexer gave it, cut to what a Release name runs to (within Ether's 32 KiB).
  const pack = packName ? `\nPack: ${packName.slice(0, PACK_NAME_MAX)}\n` : "";
  return {
    messages: [
      { role: "system" as const, content: TIEBREAK_SYSTEM },
      { role: "user" as const, content: `Scene:\n${JSON.stringify(factsForModel(facts))}\n${pack}\nFiles:\n${lines}\n\nAnswer with the JSON object only.` },
    ],
    ...(schema ? { schema: tiebreakSchema() } : {}),
    maxTokens: TIEBREAK_MAX_TOKENS,
    temperature: 0,
    timeoutMs,
  };
}

/**
 * The schema Ether checks the reply against, kept loose: an object with a `file`. Ether sends a
 * schema to an OpenAI-compatible provider only as prose in a system message (with
 * `response_format: json_object`), not as a constrained output, then validates the reply; with a
 * strict one (`additionalProperties: false`, an enum, `maxLength: 200`, integer bounds) 39 of 138
 * DeepSeek replies came back `invalid_output` on 2026-11-22, with no text to say which part. Every
 * bound is checked in `readAnswer` instead, where a near miss (`"High"`, `"3"`, a long reason, an
 * extra key) is read rather than lost.
 */
export function tiebreakSchema(): Record<string, unknown> {
  return {
    type: "object",
    required: ["file"],
    properties: {
      file: { type: ["integer", "string"], description: "The file's number from the list, or -1 for none." },
      confidence: { type: "string", description: "high, medium or low." },
      reason: { type: "string", description: "One short sentence." },
    },
  };
}

export type Confidence = "high" | "medium" | "low";

/** The model's answer, read defensively: Ether checks only the loose schema, and the retry none. */
export interface TiebreakAnswer {
  file: number;
  confidence: Confidence;
  reason: string;
}

export { firstJsonObject };

/**
 * The answer in `reply` (Ether's `{text, json?}`), or null when it is not one: no object, a file
 * that is not a whole number on the list, a confidence not one of the three. A file written as a
 * numeral (`"3"`) or as its name, when the list holds that name once, is read as its number; a
 * confidence in another case is read in lower case; a long reason is cut.
 */
export function readAnswer(reply: unknown, list: number | ReleaseFile[]): TiebreakAnswer | null {
  if (!reply || typeof reply !== "object") return null;
  const count = typeof list === "number" ? list : list.length;
  const r = reply as { text?: unknown; json?: unknown };
  let value = r.json;
  if ((value === undefined || value === null) && typeof r.text === "string") value = firstJsonObject(r.text);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  let file: number | null = null;
  if (typeof v.file === "number") file = v.file;
  else if (typeof v.file === "string") {
    const s = v.file.trim();
    if (/^-?\d+$/.test(s)) file = +s;
    else if (typeof list !== "number" && s !== "") {
      const named = list.flatMap((f, i) => (basename(f.path) === s || f.path === s ? [i] : []));
      if (named.length === 1) file = named[0]!;
    }
  }
  if (file === null || !Number.isInteger(file) || file < -1 || file >= count) return null;
  const confidence = typeof v.confidence === "string" ? v.confidence.trim().toLowerCase() : "";
  if (confidence !== "high" && confidence !== "medium" && confidence !== "low") return null;
  const reason = typeof v.reason === "string" ? v.reason.slice(0, REASON_MAX) : "";
  return { file, confidence, reason };
}

/** Whether an `ai.complete` failure is `invalid_output` (as a `code`, or named in the message). */
const isInvalidOutput = (caught: unknown) =>
  (caught as { code?: unknown } | null)?.code === "invalid_output" || String(caught instanceof Error ? caught.message : caught).includes("invalid_output");

/** One question asked: the answer (null when unreadable), the model calls it took, and whether it took the retry. */
export interface TiebreakAsked {
  answer: TiebreakAnswer | null;
  calls: number;
  retried: boolean;
}

/**
 * Ask the model with the schema; when Ether answers `invalid_output`, ask once more without one
 * and read the text here by the same rules (`readAnswer`). `mayRetry` is asked before the retry
 * and must count it against Ether's 20 calls a minute; when it says no, the first failure is
 * thrown. Any other failure (timeout, rate limit) is thrown as it came. `timeoutMs` may be a
 * function, read before each call, so a retry gets only the time that is left.
 */
export async function askTiebreak(
  ai: AIService,
  facts: SceneFacts,
  list: ReleaseFile[],
  {
    timeoutMs = TIEBREAK_TIMEOUT_MS,
    mayRetry = () => true,
    packName,
  }: { timeoutMs?: number | (() => number); mayRetry?: () => boolean; packName?: string } = {},
): Promise<TiebreakAsked> {
  const timeout = () => Math.max(1000, Math.round(typeof timeoutMs === "function" ? timeoutMs() : timeoutMs));
  try {
    const reply = await ai.complete(tiebreakRequest(facts, list, timeout(), true, packName));
    return { answer: readAnswer(reply, list), calls: 1, retried: false };
  } catch (caught) {
    if (!isInvalidOutput(caught) || !mayRetry()) throw caught;
  }
  const reply = await ai.complete(tiebreakRequest(facts, list, timeout(), false, packName));
  return { answer: readAnswer(reply, list), calls: 2, retried: true };
}

// ---- What a pick must pass -----------------------------------------------------------------------

/**
 * The longest run of letters and digits the file's name shares with the Scene's title (its
 * performers' names taken out) or its code: `alyssar4` of `…tan-linesalyssa-r-4`.
 */
function sharedRun(facts: SceneFacts, path: string): number {
  const stem = squash(stemOf(path));
  // Words of three letters or more: an alias such as `Jenna S` must not take the `s` of `It's`.
  const performer = new Set(facts.performers.flatMap(words).filter((w) => w.length >= 3));
  const title = words(facts.title).filter((w) => !performer.has(w)).join("");
  let best = 0;
  for (const s of [title, squash(facts.code ?? "")]) {
    for (let i = 0; i < s.length; i++) {
      for (let len = best + 1; i + len <= s.length && stem.includes(s.slice(i, i + len)); len++) best = len;
    }
  }
  return best;
}

/** A name Ether cut to one word (#700: an unquoted NZB subject keeps its last word): `Facial].mp4`, `Squirt.mp4`. */
export const isCutName = (path: string) => words(stemOf(path)).length <= 1;

/**
 * How the name stands to the Scene's performers: `named` (a whole name, or a first name followed
 * by nothing, a number or the start of the surname: `alyssa_r4` for Alyssa Reece), `other` (a
 * first name followed by another surname: `crystalrush` for Crystal Lopez, `alyssavid1` for Alyssa
 * R), or `absent`.
 */
export function performerInName(facts: SceneFacts, path: string): "named" | "other" | "absent" {
  const stem = squash(stemOf(path));
  let other = false;
  for (const name of facts.performers) {
    const parts = words(name);
    if (parts.length === 0) continue;
    if (squash(name).length >= 6 && stem.includes(squash(name))) return "named";
    const first = parts[0]!;
    const rest = parts.slice(1).join("");
    if (first.length < 4 || rest === "") continue;
    for (let at = stem.indexOf(first); at >= 0; at = stem.indexOf(first, at + 1)) {
      const after = /^[a-z]*/.exec(stem.slice(at + first.length))![0];
      if (after === "" || rest.startsWith(after) || after.startsWith(rest)) return "named";
      other = true;
    }
  }
  return other ? "other" : "absent";
}

export type PickVerdict = { ok: true } | { ok: false; why: string };

/**
 * Whether the model's pick may be played.
 *
 * First the rule's own refusals: numbers that disagree (`Part Four` is not `2`, and in a site
 * rip's squashed name `…_slaveorders2` is not an unnumbered `Slave Orders`), an extra the Scene
 * is not (BTS, interview), a date too far, a year too far without the Studio; a Scene code settles
 * the date as it does for the rule. Then what a file name must carry for the model's reading to be
 * checkable at all:
 *
 * - no other performer in the performer's place (`crystalrush_…` for Crystal Lopez);
 * - more than one word (Ether's cut names: `Squirt.mp4` fits `Study My Squirt` and `Master Makes Me
 *   Squirt` alike), and a name no other video in the pack shares;
 * - something of this Scene beyond its performer, who is in most of a performer's pack: its code,
 *   a telling word of its title, a date within a day, eight letters of its title or code in a row,
 *   or its Studio with a second of its performers (a DVD scene named for its co-star).
 */
export function checkPick(facts: SceneFacts, file: ReleaseFile, pack: ReleaseFile[]): PickVerdict {
  if (!isVideoFile(file)) return { ok: false, why: "not a video file" };
  const name = basename(file.path);
  // A Scene code settles it for the rule (`packFileScore`), numbers and dates included.
  const code = codeMatches(facts, file.path, true);
  const agree = numbersAgree(facts, file.path);
  if (!code && agree < 0) return { ok: false, why: "a scene or part number disagrees" };
  // A number run into a squashed name, as the rule reads it: `jessicaryan_slaveorders2` is not
  // `Jessica Ryan POV Slave Orders` (only `…_slaveorders` or `…_slaveorders1` is).
  if (!code && squashedNumberAgrees(facts, file.path) < 0) return { ok: false, why: "the number in a squashed name disagrees" };
  if (EXTRA.test(facts.title) !== EXTRA.test(name.replace(/[._]/g, " "))) return { ok: false, why: "an extra (BTS, interview) on one side only" };
  const studio = studioMatches(facts, file.path);
  const gap = dayGap(facts, file.path);
  if (!code && gap !== null && gap > 31 && !(gap <= DVD_GAP_DAYS && studio && agree > 0)) return { ok: false, why: `dated ${Math.round(gap)} days away` };
  if (!code && !studio && gap === null && datesIn(name).length === 0) {
    const year = yearIn(name);
    const sceneYear = facts.date ? +facts.date.slice(0, 4) : null;
    if (year !== null && sceneYear !== null && Math.abs(year - sceneYear) > 1) return { ok: false, why: `year ${year} is not the Scene's` };
  }
  if (performerInName(facts, file.path) === "other") return { ok: false, why: "names another performer" };
  if (isCutName(file.path)) return { ok: false, why: "a one-word name (cut by Ether)" };
  const key = name.toLowerCase();
  if (pack.some((f) => f !== file && f.index !== file.index && isVideoFile(f) && basename(f.path).toLowerCase() === key)) {
    return { ok: false, why: "another file in the pack has the same name" };
  }
  // People named in full, counted by first name: `Jenna Sativa` and her alias `Jenna S` are one.
  const people = new Set(facts.performers.filter((n) => words(n).length >= 2 && performerMatches({ ...facts, performers: [n] }, file.path)).map((n) => words(n)[0])).size;
  const anchored =
    code || titleFound(facts, file.path).found > 0 || (gap !== null && gap <= 1) || sharedRun(facts, file.path) >= 8 || (studio && people >= 2);
  if (!anchored) return { ok: false, why: "nothing of this Scene beyond its performer" };
  return { ok: true };
}

/**
 * What the rule says about a pack for a Scene, read with the Pack's name as `ruleChoice` reads it:
 * its candidates, best first, and whether the best is tied.
 */
export function ruleView(facts: SceneFacts, files: ReleaseFile[], packName?: string): { candidates: ReleaseFile[]; tied: boolean } {
  const videos = files.filter(isVideoFile);
  const score = packMatcher(facts, { name: packName, videos: videos.map((f) => f.path) });
  const scored = videos.flatMap((f) => {
    const s = score(f.path);
    return s === null ? [] : [{ f, s }];
  });
  scored.sort((a, b) => b.s - a.s || b.f.size - a.f.size);
  const top = scored[0];
  const tied = !!top && scored.some((x) => x !== top && x.s === top.s && basename(x.f.path).toLowerCase() !== basename(top.f.path).toLowerCase());
  return { candidates: scored.map((x) => x.f), tied };
}
