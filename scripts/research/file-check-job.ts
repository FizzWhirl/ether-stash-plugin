// Does Ether v0.3.29 check one file of an NZB when a `usenet_check` names it (#1025)? The add-on's
// play-tiers ticket 16 relies on it, and `CODING_STANDARDS.md` wants a live check behind the test
// double (`usenet` in `src/testing/memory-host.ts`). Not part of the add-on: routed in
// `scripts/research/entry.ts` for a run on the throwaway harvest Ether (`live-harvest run
// file-check`), never on live. It costs a search or two and six checks from the daily allowance.
//
// One step a call (a check can take 15 s), its state in `research/file-check`, the last run's
// answers in `research/file-check/report`:
//   1. find a mid-sized NZB Pack (a few Pack-like queries; the torrent sites skipped, below);
//   2. one check a step, files first, since a good whole-NZB verdict answers every file check for
//      its 15 minutes: index 999 and a name no posted file has (each expected refused), file 0,
//      file 0 again (expected `cached: true`), file 1, then the whole NZB.
// A background job cannot list an NZB (`release_files`: "host service unavailable"), so files are
// named by index alone. Run 2026-12-04 on Ether v0.3.29 (b6a22ac22): play-tiers grilling notes,
// "Verified Ether facts, v0.3.29".
import type { Host } from "../../src/host.ts";
import { candidatesOf, type Candidate } from "../../src/playback/search.ts";

export const FILE_CHECK_ACTION = "/ether/action/file-check";
export const FILE_CHECK_JOB = "/ether/job/file-check";
const STATE = "research/file-check";

const QUERIES = ["MegaPack", "SiteRip pack", "pack 1080p", "SiteRip"];
/**
 * A job's search is a warm-up: Ether lets the first two enabled indexers by priority search live
 * and the rest only read its cache (`reuseWarmSearch`, `maxWarmSources`, internal/newznab at
 * b6a22ac22). The torrent sites come first here, so they are skipped to let the NZB indexer search.
 */
const SKIP = ["XXXClub", "The Pirate Bay"];
const PACKISH = /pack|siterip|collection|compilation/i;
interface State {
  step: number;
  candidate?: Candidate;
  tried?: string[];
  results: Record<string, unknown>;
  note?: string;
}

const NO_SUCH_NAME = "no.such.file.in.this.release.mp4";

async function findPack(host: Host, state: State): Promise<void> {
  state.tried = [];
  for (const query of QUERIES) {
    state.tried.push(query);
    const answer = await host.sources!.resolve({ kind: "indexer_search", query, category: "adult", skipIndexers: SKIP });
    const found = candidatesOf(answer);
    const nzbs = found.filter((c) => c.nzbRef);
    // Mid-sized: many files, and a check of the whole NZB within its 15 s.
    const packs = nzbs.filter((c) => PACKISH.test(c.title ?? "") && (c.size ?? 0) > 2e9 && (c.size ?? 0) < 60e9).sort((x, y) => (x.size ?? 0) - (y.size ?? 0));
    state.results[`search ${query}`] = { results: found.length, nzbs: nzbs.length, packs: packs.slice(0, 5).map((c) => `${c.title} (${((c.size ?? 0) / 1e9).toFixed(1)} GB)`) };
    // The second: the first was checked whole in an earlier run, and a good whole verdict answers
    // every file check for its 15 minutes (`lookupSelectedUsenetCheck`), which would hide the rest.
    if (packs[1]) {
      state.candidate = packs[1];
      return;
    }
  }
}

async function check(host: Host, candidate: Record<string, unknown>): Promise<unknown> {
  const started = Date.now();
  try {
    const answer = candidatesOf(await host.sources!.resolve({ kind: "usenet_check", candidate }))[0] as { usenetCheck?: unknown } | undefined;
    return { ms: Date.now() - started, usenetCheck: answer?.usenetCheck ?? null };
  } catch (e) {
    return { ms: Date.now() - started, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function fileCheckStep(host: Host): Promise<{ done?: boolean; continueInMs?: number; progress: string }> {
  const raw = await host.kv.get(STATE);
  // A finished run's state starts over: each run is a fresh one.
  const kept = raw ? (JSON.parse(raw) as State) : undefined;
  const state: State = kept && !kept.note ? kept : { step: 0, results: {} };
  if (state.step === 0) {
    await findPack(host, state);
    if (!state.candidate) state.note = "no NZB Pack with two videos found";
  } else if (state.candidate) {
    // A background job cannot list an NZB (`release_files` answers "host service unavailable":
    // the grab is foreground work), so the files are named by index alone: 0 and 1 exist in any
    // Pack of many files, 999 in none, and no posted file is called NO_SUCH_NAME.
    const base = state.candidate as unknown as Record<string, unknown>;
    const plan: Array<[string, Record<string, unknown>] | null> = [
      ["no-such-index", { ...base, fileIndex: 999 }],
      ["no-such-name", { ...base, fileIndex: 0, file: NO_SUCH_NAME }],
      ["file-0", { ...base, fileIndex: 0 }],
      ["file-0-again", { ...base, fileIndex: 0 }],
      ["file-1", { ...base, fileIndex: 1 }],
      ["whole", base],
    ];
    const turn = plan[state.step - 1];
    if (turn) state.results[turn[0]] = await check(host, turn[1]);
    if (state.step >= plan.length) state.note = "done";
  }
  state.step++;
  await host.kv.put(STATE, JSON.stringify(state));
  const summary = {
    step: state.step,
    pack: state.candidate?.title ?? null,
    results: state.candidate ? state.results : undefined,
    note: state.note,
  };
  const progress = JSON.stringify(summary).slice(0, 1000);
  await host.kv.put(`${STATE}/report`, JSON.stringify({ candidate: state.candidate?.title, results: state.results }));
  return state.note ? { done: true, progress } : { continueInMs: 1000, progress };
}
