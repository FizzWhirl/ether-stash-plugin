// Ether ends a job whose answer carries `progress` (or `failed`) longer than 1,024 bytes
// (`runActionJob`, internal/plugins/action_jobs.go: "job progress exceeds 1024 bytes"). Seen
// 2026-11-22: the full rewrite stopped at 943,635 Scenes. Every job answer passes through here.

// A job's final line is one sentence for the Owner (console spec, "Words and job lines"); the
// run's detail (searches, waves, pack counts, retries) goes to the add-on's log, one line a job run
// (`ether.log`, kept by Ether as `info: <text>`, cut at 2,000 bytes, the newest 200 lines an add-on).

// A job's name in Background jobs is its reply's `label` (Ether v0.3.28, #974; without one Ether
// shows the route): a plugin string per job route (`JOB_LABELS` in `plugin.ts`, added to every
// `{job}` reply by `withJobLabel`), and for a Play's job `prepareJobLabel` below.

import { utf8Length } from "./catalogue/item.ts";
import type { Host } from "./host.ts";

/** Ether's limit on a job answer's `progress` and `failed`, in UTF-8 bytes. */
export const JOB_TEXT_MAX_BYTES = 1024;

/** Ether's limit on a job's `label`, in UTF-8 bytes; a longer one is dropped (`jobLabelLimit`, internal/plugins/action_jobs.go:30, 9e06f652a). */
export const JOB_LABEL_MAX_BYTES = 1024;

/** `text` cut to at most `max` UTF-8 bytes, ending in "…" when cut; never splits a character. */
export function clipBytes(text: string, max: number = JOB_TEXT_MAX_BYTES): string {
  if (utf8Length(text) <= max) return text;
  const room = max - 3; // "…" is 3 bytes
  let used = 0;
  let out = "";
  for (const ch of text) {
    const size = utf8Length(ch);
    if (used + size > room) break;
    used += size;
    out += ch;
  }
  return `${out}…`;
}

/** A job answer with its texts kept within Ether's limit. */
export function fitJobReply<T extends { progress?: unknown; failed?: unknown }>(reply: T): T {
  const out = { ...reply };
  if (typeof out.progress === "string") out.progress = clipBytes(out.progress);
  if (typeof out.failed === "string") out.failed = clipBytes(out.failed);
  return out;
}

/** The final line of a job run with nothing to report. */
export const NOTHING_NEW = "Nothing new.";

/**
 * One sentence of the counts that are not 0, in the order given, or "Nothing new." when every
 * count is 0. Each part is its count and the words for it ("3 Performers updated from StashDB").
 */
export function countsSentence(parts: readonly (readonly [count: number, words: string])[]): string {
  const said = parts.filter(([count]) => count > 0).map(([, words]) => words);
  return said.length > 0 ? `${said.join(", ")}.` : NOTHING_NEW;
}

/** A Scene's title in a job line is cut to this many characters, so the line stays one short sentence. */
export const TITLE_MAX_CHARS = 60;

/** A Scene's title as a job line names it: on one line, cut to `TITLE_MAX_CHARS`, "A Scene" when it has none. */
export function titleInLine(title: unknown): string {
  const clean = typeof title === "string" ? title.replace(/\s+/g, " ").trim() : "";
  if (clean === "") return "A Scene";
  const chars = [...clean];
  return chars.length <= TITLE_MAX_CHARS ? clean : `${chars.slice(0, TITLE_MAX_CHARS - 1).join("").trimEnd()}…`;
}

/**
 * A Play's job as Background jobs names it: "Finding Releases: <title>", the title as job lines
 * name it. Ether drops a label past `JOB_LABEL_MAX_BYTES`; the title's cut keeps this far within it.
 */
export function prepareJobLabel(title: unknown): string {
  return clipBytes(`Finding Releases: ${titleInLine(title)}`, JOB_LABEL_MAX_BYTES);
}

/** Ether keeps 2,000 bytes of a log line (`addLog`, internal/plugins/store.go); a detail is cut to as many characters first. */
const LOG_MAX_CHARS = 2000;

/**
 * Write a job run's detail to the add-on's log, as `<job>: <detail>`. Never fails the job: Ether
 * drops a line past its limits, and a host without a log has none.
 */
export function logJobRun(host: Pick<Host, "log">, job: string, detail: string): void {
  try {
    host.log?.(`${job}: ${detail}`.slice(0, LOG_MAX_CHARS));
  } catch {
    // The log is never worth a failed job.
  }
}

/** A job run's last answer: the Owner's sentence, with `detail` written to the add-on's log. */
export function endJobRun(host: Pick<Host, "log">, job: string, sentence: string, detail: string): { done: true; progress: string } {
  logJobRun(host, job, detail);
  return { done: true, progress: clipBytes(sentence) };
}
