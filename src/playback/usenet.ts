// Checking Usenet Releases before offering them (plan §5.5, ether#665).
//
// Ether v0.3.17 checks an NZB's articles on request: `sources.resolve({kind: "usenet_check",
// candidate})` samples at most 32 articles (15 s at most) and answers one candidate with
// `usenetCheck: {available, checked, missing, cached?, playbackFailed?, reason?, checkedAt?}`.
// Ether caches each verdict (good for 15 minutes, bad for 30) and records a real playback failure
// against the same entry (`playbackFailed: true`, `available: false`). Since v0.3.29 (#1025) a
// check naming a file (`fileIndex`, `file`) is that file's alone, cached and failed per file
// (`CheckFileArticles`, `internal/stream/check_articles.go` at b6a22ac22): a RAR or split volume's
// index checks its whole volume set. A check naming none samples the whole NZB.
//
// **Where it may run** (read from the v0.3.17 preview source, `dfbdedb`): Ether refuses it in a
// call marked background (`isBackgroundCall`, `internal/plugins/host_kinds.go:491`), which is a
// scheduled call (`runScheduledCall`, `events.go:452`), a catalogue sync (`pluginitems/sync.go:709`,
// `:749`) and a container expand (`adapters/kindexpand.go`). It is allowed in `resolve`
// (`kindresolver.go:2518`, no mark), in the prepare job a pending resolve starts
// (`startResolverJob` runs it on `context.Background()`, `action_jobs.go:300`) and in the frontend
// adapter's requests (`frontendadapter/proxy.go:122`).
//
// **Only the prepare job checks** (2026-11-22). Every NZB it keeps is checked before the job ends,
// in its own calls after the searches (`checkRound`): a few at once (`USENET_CHECKS_PER_CALL`),
// none started once a call has run `SLOW_STEP_BEFORE_MS`, so a call holds its plugin instance for
// one check's time (up to 15 s) and not the searches' too. The first live run (2026-11-21) checked
// in the call that had searched, after 12 s of it at most, and the searches had taken 28–44 s:
// 47 of 56 NZBs kept were never checked, and Ether failed every NZB of two Scenes at Play. The
// stream menu no longer checks (one check could hold it 15 s; it took 6–17 s live), and `resolve`
// never did (it has 5 s).
//
// **20 checks a minute per plugin** (`DefaultUsenetCheckPerMin`, host_kinds.go:441; past that the
// call fails `rate_limited`). Jobs for several Scenes run at once (Ether allows four), so the add-on
// keeps its own count in storage (`CheckLedger`, 18 a minute) and waits for room; a `rate_limited`
// answer waits too. A check Ether cannot make at all (Usenet not set up, the day's checks spent, a
// background call) stops checking for that job and leaves every NZB not yet checked as it was
// (play-tiers decision 33). A check that fails for one NZB (its indexer did not answer) leaves that
// one, kept *couldn't be checked*, unless the job then stops as above. Neither fails the job. A
// file Ether cannot find answers as Usenet not serving does ("not available yet"): another file of
// its Pack is asked once to tell them apart, and a file Ether cannot find is put aside for 30
// minutes (`askFile`, decisions 43 to 45).
//
// Each round's verdicts are written to the Scene's stored record as they land (`applyVerdict`,
// play-tiers decision 19), then to the job's own list of what it still checks.
//
// A bad verdict puts the Release aside for the Scene (`PutAside`, "incomplete"), like a Release
// Ether reported failed: it leaves the menu and Direct's ranked list, and later searches skip it.
// A Pack's file is checked alone (`checkQuery`, play-tiers decision 34) and put aside alone: for
// good, or for Ether's 30 minutes inside an archive set, whose check is the whole volume set's
// (`PutAside`'s table). Each file is checked once a round (`uniqueChecks`); members of one archive
// set share their volume's check.
//
// **Running time** (Ether v0.3.28, #926). The checks ask `probe: true`: after the articles
// pass, Ether reads the file Play would open (`fileIndex`) and answers its `probe: {durationSec,
// container, width, height, sizeBytes}`, or a `probeError` with the check still passing. A file
// inside an archive set is checked without a probe (`probedQuery`): it gets no length verdict. A running
// time outside the Scene's length (`fitsScene`, the torrent check's tolerance) is a bad verdict:
// for a Pack's file, that file alone is put aside and the Pack's next Matching file is checked in
// its place, in a later round within `CheckLedger` (`applyVerdict`); the whole Release only
// when no Matching file of it is left, or it has no file chosen. Inside it, the facts are kept on
// the Release as a torrent's are (`length-check.ts`); none leaves the verdict as it was. A probe is part of its check's one call (`ResolveSourcesWithResult`,
// `internal/plugins/host_kinds.go` at 9e06f652a): it counts once against the 20 a minute, or once
// against the daily allowance in a background call, and its downloads share the daily
// verification byte allowance, so `CheckLedger` counts a probed check as one. It lengthens the
// call by up to 10 s (`MediaProbeTimeout`), within `sources.resolve`'s 35 s. The feed checks the
// same way (`checkForScene`): it Matches the Scene first, so its NZBs are held to its length too.
//
// **Playback failures.** Ether records one against the played file's verdict (kept 30 minutes) and
// leaves it out of its own cached candidates, but it does not tell the plugin: a frontend adapter's
// stream opens with no `client.exclude` (`KindResolver.OpenKind`), and Ether asks `resolve` again
// only when its cached candidates run out or after 15 minutes (`defaultKindCandidateCacheTTL`).
// A good verdict is trusted from then on (`readiness.ts`): Viewers press Play once
// or twice within about 30 s, inside Ether's own memory, then come back weeks later. The 32-article
// sample can miss parts missing only at the end of a release (seen live: `lacks 3 of 71 parts
// (first: 69)`); only a playback failure finds those.
//
// Each NZB carries its own state (`readiness.ts`): a check's good verdict is kept on it
// (`asGood`), and the job's end marks each NZB it kept without reaching it *couldn't be checked*
// (`afterPass`, `prepare.ts`).

import type { Host, KvService } from "../host.ts";
import { isQuotaError } from "../storage.ts";
import { maySlowStep, tookSlowStep, type CallClock } from "./call-clock.ts";
import type { CheckState } from "./prepare.ts";
import { BAD_VERDICT_KEPT_MS, PutAside } from "./put-aside.ts";
import { candidatesOf, keptKeyOf, MAX_RELEASES, releaseKey, sameFile, type Candidate } from "./search.ts";
import type { SceneFacts } from "../matching/rule-f.ts";
import { fitsScene, probedFacts } from "./length-check.ts";
import { isUsenet, knownToPlay, needsCheck, withoutState } from "./readiness.ts";
import { applyVerdict, type VerdictContext, type VerdictRecord } from "./verdict.ts";
import { withFile } from "./pack-leads.ts";
import { PackStore } from "./pack-store.ts";
import type { SceneReleases } from "./store.ts";

/** Ether's per-plugin limit on `usenet_check` (`DefaultUsenetCheckPerMin`). */
export const USENET_CHECKS_PER_MINUTE = 20;
/** The add-on's own count stays below Ether's, leaving room for a count that missed a write. */
export const USENET_CHECKS_KEPT_PER_MINUTE = 18;
/** Checks asked at once in one round of a job call (each up to 15 s, run together). */
export const USENET_CHECKS_PER_CALL = 4;
/** A job gives up checking after this many rounds and keeps what is left *couldn't be checked*. */
export const MAX_CHECK_ROUNDS = 8;
/** After Ether answers `rate_limited`, wait this long before checking again. */
export const RATE_LIMITED_WAIT_MS = 20_000;
/** A good verdict at least this old is checked again when the job checks a stored record. */
export const USENET_RECHECK_MS = 5 * 60 * 1000;
/** How long Ether keeps a resolver's answer before asking again (`defaultKindCandidateCacheTTL`). */
const CANDIDATES_KEPT_MS = 15 * 60 * 1000;
/** After handing Releases to Ether, a Play this long after may follow a playback failure Ether still remembers. */
export const PLAYBACK_FAILURE_MEMORY_MS = CANDIDATES_KEPT_MS + BAD_VERDICT_KEPT_MS;

/** What one check came to. */
export type CheckOutcome = "good" | "bad" | "limited" | "unavailable" | "failed";

/** A wait longer than this in Ether's 429 is the daily allowance, not the per-minute limit. */
const DAILY_WAIT_SEC = 5 * 60;


/**
 * Ether's answer to a check naming a file it cannot find (`ErrWrongContent` wraps
 * `ErrNotAvailable`), and to every check while Usenet is not serving (`kindresolver_usenet_check.go`
 * at b6a22ac22): the plugin sees only this text (harvest Ether, 2026-12-04).
 */
const NOT_AVAILABLE = /not available yet/i;

/** An answer that means Ether cannot check at all here (wrong version, not set up, background). */
const CANNOT_CHECK = new RegExp(`permission denied|unknown source query kind|${NOT_AVAILABLE.source}|no sources service|no usenetCheck`, "i");

/** A check's verdict, and what its probe read of the file (`probe: true`, Ether v0.3.28). */
interface Answer {
  outcome: CheckOutcome;
  probe?: unknown;
  /** Ether answered "not available yet" (`NOT_AVAILABLE`). */
  notAvailable?: boolean;
  /** Ether checks the NZB but cannot find the file this check named (`askFile`). */
  notFound?: true;
}

type UsenetCheckQuery = { kind: "usenet_check"; candidate: Candidate; probe?: true };

/**
 * A check alone, of the candidate as the indexer gave it, so Ether fetches the NZB through that
 * indexer, naming the file checked (Ether v0.3.29, #1025): a Pack's file by `fileIndex` and its
 * posted name (`file`); a file inside an archive set by its volume's `fileIndex` alone, which
 * checks the volume set (its `file` is a member's path, not a posted file's). A one-file Release
 * names none: the whole NZB.
 */
function checkQuery(c: Candidate): UsenetCheckQuery {
  const { file, fileSize: _s, fileIndex, insideArchive, probe: _p, ...candidate } = withoutState(c);
  const named = fileIndex === undefined ? {} : insideArchive || !file ? { fileIndex } : { fileIndex, file };
  return { kind: "usenet_check", candidate: { ...candidate, ...named } };
}

/**
 * A check that also reads the running time of the file Play would open, the file the check names.
 * Not a file inside an archive set: Play names that by `fileHint` as well, and `usenet_check` takes
 * nothing that names a member (its probe keeps `fileIndex` and the posted `file`,
 * `usenetProbeSource` at b6a22ac22), so its probe would read the set's first volume.
 */
function probedQuery(c: Candidate): UsenetCheckQuery {
  const query = checkQuery(c);
  return c.insideArchive ? query : { ...query, probe: true };
}

async function ask(host: Host, query: UsenetCheckQuery): Promise<Answer> {
  try {
    if (!host.sources) throw new Error("no sources service");
    const answer = await host.sources.resolve(query);
    const check = candidatesOf(answer)[0] as { usenetCheck?: { available?: unknown; playbackFailed?: unknown; probe?: unknown } } | undefined;
    const verdict = check?.usenetCheck;
    if (!verdict || typeof verdict.available !== "boolean") throw new Error("no usenetCheck in Ether's answer");
    return verdict.available && verdict.playbackFailed !== true ? { outcome: "good", probe: verdict.probe } : { outcome: "bad" };
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    if (/rate.?limit|429/i.test(message)) {
      // A job's checks come from a daily allowance (Ether v0.3.19, #735: 20 a UTC day by default);
      // spent, Ether says to come back at midnight. That is "cannot check now", not the per-minute
      // limit a short wait clears.
      const after = /retryAfterSec\\?"?\s*[:=]\s*(\d+)/i.exec(message) ?? /retry[- ]after\D{0,4}(\d+)/i.exec(message);
      return { outcome: after && Number(after[1]) > DAILY_WAIT_SEC ? "unavailable" : "limited" };
    }
    return { outcome: CANNOT_CHECK.test(message) ? "unavailable" : "failed", ...(NOT_AVAILABLE.test(message) ? { notAvailable: true } : {}) };
  }
}

/**
 * A check naming a file that Ether answers "not available yet" asks another file of its Pack once,
 * from the Pack's remembered list (`PackStore`), to tell a file Ether cannot find from Usenet not
 * serving (`NOT_AVAILABLE`, decisions 43 and 44). Never the whole NZB: Ether's good verdict on it
 * answers every file's check of that NZB for 15 minutes (`lookupSelectedUsenetCheck` at
 * b6a22ac22), which would judge the Pack's other files by the whole NZB's 32 articles. A verdict
 * on the other file means Ether checks the NZB but cannot find this file by the name the check
 * gives, the name Play gives too: "bad", `notFound` (put aside for 30 minutes, `PutAside`'s table).
 * Ether busy (`limited`) or the other file's own check failing (`failed`) stand as this file's
 * answer; no other file known, or it not available either, stops checking (decision 33). The extra
 * check is not in `CheckLedger`'s count: it is rare, and the count keeps two of Ether's 20 a
 * minute spare.
 */
async function askFile(host: Host, c: Candidate, query: UsenetCheckQuery): Promise<Answer> {
  const answer = await ask(host, query);
  if (!answer.notAvailable || !c.file || c.fileIndex === undefined) return answer;
  const other = await otherFileOf(host, c);
  if (!other) return answer;
  const told = await ask(host, checkQuery(other));
  if (told.outcome === "good" || told.outcome === "bad") return { outcome: "bad", notFound: true };
  return told.outcome === "unavailable" ? answer : { outcome: told.outcome };
}

/** A file of `c`'s Pack checked apart from `c`'s (another `fileIndex`), from its remembered list; a loose one first. */
async function otherFileOf(host: Host, c: Candidate): Promise<Candidate | null> {
  const files = (await new PackStore(host).get(releaseKey(c))) ?? [];
  const others = files.filter((f) => f.index !== c.fileIndex);
  const file = others.find((f) => !f.insideArchive) ?? others[0];
  if (!file) return null;
  const { file: _f, fileSize: _s, fileIndex: _i, insideArchive: _a, probe: _p, ...pack } = withoutState(c);
  return withFile({ candidate: pack }, file);
}

const LEDGER_KEY = "usenet/checks";

/**
 * The checks this plugin asked in the last minute, kept in storage so the prepare jobs Ether runs
 * at once (up to four) share Ether's 20 a minute. A count, not a lock: two calls can both see room.
 */
export class CheckLedger {
  private readonly kv: KvService;
  constructor(kv: KvService) {
    this.kv = kv;
  }

  private async times(now: number): Promise<number[]> {
    try {
      const raw = await this.kv.get(LEDGER_KEY);
      const list = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(list) ? list.filter((t): t is number => typeof t === "number" && t > now - 60_000 && t <= now + 60_000) : [];
    } catch {
      return [];
    }
  }

  /** How many checks may start now, and when the next one may if none can. */
  async room(now: number): Promise<{ free: number; freeAt: number }> {
    const times = (await this.times(now)).sort((a, b) => a - b);
    const free = Math.max(0, USENET_CHECKS_KEPT_PER_MINUTE - times.length);
    const freeAt = free > 0 ? now : times[times.length - USENET_CHECKS_KEPT_PER_MINUTE]! + 60_000;
    return { free, freeAt };
  }

  async record(now: number, count: number): Promise<void> {
    const times = [...(await this.times(now)), ...Array.from({ length: count }, () => now)];
    try {
      await this.kv.put(LEDGER_KEY, JSON.stringify(times));
    } catch (caught) {
      if (!isQuotaError(caught)) throw caught;
    }
  }
}

/** The Releases a check state would keep: the first `MAX_RELEASES`, bad ones already out. */
const keptOf = (state: CheckState) => state.releases.slice(0, MAX_RELEASES);

/**
 * What one check answers for (`checkQuery`): an NZB, or one file of it; the members of one archive
 * set share their volume's index, so their check.
 */
const checkKey = (c: Candidate) => (c.fileIndex === undefined ? releaseKey(c) : `${releaseKey(c)}#${c.fileIndex}`);

/** `checkKey` as kept in a stored run (`CheckState.skipped`): no indexer key. */
const keptCheckKey = (c: Candidate) => (c.fileIndex === undefined ? keptKeyOf(c) : `${keptKeyOf(c)}#${c.fileIndex}`);

/** One check per `checkKey`, the first-ranked Release of it asked about. */
function uniqueChecks(list: Candidate[]): Candidate[] {
  const byCheck = new Map<string, Candidate>();
  for (const c of list) if (!byCheck.has(checkKey(c))) byCheck.set(checkKey(c), c);
  return [...byCheck.values()];
}

/** What one check came to for its NZB or file: the verdict, and what its probe read of the file asked about. */
export interface NzbResult {
  outcome: CheckOutcome;
  /** The file the probe read (`fileIndex`), and its facts when its running time is the Scene's. */
  probed?: { fileIndex?: number; facts: NonNullable<Candidate["probe"]> };
  /** Its running time is not the Scene's: a trailer or another Scene. */
  wrongLength?: boolean;
  /** Its running time was read and is the Scene's: false when either side has none. */
  ofSceneLength?: boolean;
  /** "bad" because Ether cannot find the file the check named, though it checks the NZB (`askFile`). */
  notFound?: true;
}

/**
 * Ask Ether about one NZB or one file of it, reading the running time of the file Play would open (`probedQuery`),
 * held to the Scene's length (`sceneSec`, `fitsScene`). The outcome is "good" (playable), "bad"
 * (articles missing, or a playback failure recorded), "limited" (Ether's 20 a minute),
 * "unavailable" (Ether cannot check), "failed" (this one could not be checked, e.g. its indexer
 * did not answer). A running time outside the Scene's is `wrongLength`; none (no running time read,
 * or the Scene has none) leaves the verdict as the article check gave it, and `ofSceneLength` false:
 * Play takes such a file as the article check found it, a Favourite's Pack check does not. Used by the prepare job (`checkRound`) and the feed. Never throws.
 */
export async function checkForScene(host: Host, c: Candidate, sceneSec: number | undefined): Promise<NzbResult> {
  const answer = await askFile(host, c, probedQuery(c));
  const read = answer.outcome === "good" && answer.probe ? probedFacts(answer.probe) : undefined;
  if (!read) return { outcome: answer.outcome, ...(answer.notFound ? { notFound: true as const } : {}) };
  const measured = read.seconds !== undefined && sceneSec !== undefined;
  if (measured && !fitsScene(read.seconds!, sceneSec!)) return { outcome: answer.outcome, wrongLength: true };
  return { outcome: answer.outcome, probed: { fileIndex: c.fileIndex, facts: read.facts }, ofSceneLength: measured };
}

/**
 * Check the NZBs among the Releases the job will keep (the first `keep`), a round of a few at once
 * while the call may still start a slow step. A bad one leaves `state.releases` (the next Release
 * moves up and is checked in turn); a good one carries its verdict. Done when every kept NZB has a
 * fresh verdict or cannot be checked; otherwise `waitMs` says when to call again (Ether's limit).
 */
export interface CheckRoundOptions {
  /** After each round: the prepare job hands over what it will keep (`handOver`). */
  afterRound?: () => Promise<void>;
  /** The Scene's length (`sceneSeconds`): a probed running time outside it puts the Release aside. */
  sceneSec?: number;
  /** The Scene, for a Pack's next Matching file once its file is the wrong length (`applyVerdict`). */
  facts?: SceneFacts;
  /** The Scene's id: its next file is never one a Favourite's Match gave another Scene or left tied. */
  sceneId: string;
  /**
   * Write a round's verdicts to the Scene's stored record (`change`, applied to the latest one) and
   * answer what it puts aside now: never checked again, nor taken as a Pack's next file.
   */
  write: (change: (record: SceneReleases) => Promise<SceneReleases>) => Promise<PutAside>;
}

/**
 * Each check's verdict on each of `record`'s Releases it answers for (`checkKey`: the file checked,
 * or the members of its archive set, `applyVerdict`); a probe's running time is the probed file's
 * alone (`asked`), so another member found the wrong length is left alone. Counts what the
 * verdicts put aside, by why.
 *
 * A Release found incomplete or the wrong length that `record` does not hold is put aside in it
 * all the same (`PutAside`'s table), and nothing is added to its Releases: the Scene's stored
 * record may be one the job did not write (`handOver` leaves a record that plays alone), and a
 * later search must skip what the check found. The job's own list holds every Release it checks,
 * so its counts are those of the Releases it holds.
 */
async function verdictsOn<R extends VerdictRecord>(host: Host, record: R, results: Map<string, { asked: Candidate; result: NzbResult }>, context: VerdictContext): Promise<{ record: R; incomplete: number; wrongLength: number }> {
  let out = record;
  let incomplete = 0;
  let wrongLength = 0;
  const landed = new Set<string>();
  for (const c of record.releases) {
    const got = results.get(checkKey(c));
    if (!got || (got.result.wrongLength && !sameFile(c, got.asked))) continue;
    landed.add(checkKey(c));
    out = (await applyVerdict(host, out, c, got.result, context)).record;
    if (got.result.outcome === "bad" && !got.result.notFound) incomplete++;
    else if (got.result.outcome === "good" && got.result.wrongLength) wrongLength++;
  }
  for (const [key, { asked, result }] of results) {
    if (landed.has(key) || (result.outcome !== "bad" && !result.wrongLength)) continue;
    out = (await applyVerdict(host, out, asked, result, context)).record;
  }
  return { record: out, incomplete, wrongLength };
}

export async function checkRound(host: Host, state: CheckState, now: number, budget: CallClock, options: CheckRoundOptions): Promise<{ done: boolean; waitMs?: number }> {
  const { afterRound, sceneSec, facts, sceneId, write } = options;
  const failed = new Set<string>(state.skipped ?? []);
  for (;;) {
    const pending = uniqueChecks(keptOf(state).filter((c) => needsCheck(c, now, USENET_RECHECK_MS) && !failed.has(keptCheckKey(c))));
    if (pending.length === 0 || state.unavailable || state.rounds >= MAX_CHECK_ROUNDS) return { done: true };
    if (state.waitUntil !== undefined && state.waitUntil > now) return { done: false, waitMs: state.waitUntil - now };
    if (!maySlowStep(budget)) return { done: false };
    tookSlowStep(budget);
    const ledger = new CheckLedger(host.kv);
    const room = await ledger.room(now);
    if (room.free === 0) {
      state.waitUntil = room.freeAt;
      return { done: false, waitMs: Math.max(0, room.freeAt - now) };
    }
    // Ether runs a call's checks one after another (about 6 s each, 2026-11-26): while nothing is
    // known to play yet, the best NZB alone, so its verdict lands after one check's time and
    // `afterRound` lifts it into the first tier and makes the Scene Available.
    const nothingYet = !state.releases.some(knownToPlay);
    const first = afterRound && nothingYet ? 1 : USENET_CHECKS_PER_CALL;
    const batch = pending.slice(0, Math.min(first, room.free));
    await ledger.record(now, batch.length);
    state.rounds++;
    const answers = await Promise.all(batch.map((c) => checkForScene(host, c, sceneSec)));
    const outcomes = answers.map((a) => a.outcome);
    const results = new Map(batch.map((c, i) => [checkKey(c), { asked: c, result: answers[i]! }]));
    const context = { facts, sceneId, now };
    // The verdicts land in the Scene's stored record first (play-tiers decision 19): a Play reads
    // them there at once, whoever wrote the record. Then in the job's own list: what it still
    // checks, a Pack's next file in its place.
    const aside = await write((record) => verdictsOn(host, record, results, context).then((on) => on.record));
    const onList = await verdictsOn(host, { releases: state.releases, putAside: aside }, results, context);
    state.leftOut = { incomplete: state.leftOut.incomplete + onList.incomplete, wrongLength: state.leftOut.wrongLength + onList.wrongLength };
    // A Pack put aside whole takes its other files with it.
    const gone = (onList.record.putAside ?? PutAside.none).at(now);
    state.releases = onList.record.releases.filter((c) => !gone.has(c));
    for (const [i, c] of batch.entries()) if (outcomes[i] === "failed") failed.add(keptCheckKey(c));
    state.skipped = [...failed];
    if (outcomes.includes("unavailable")) state.unavailable = true;
    if (outcomes.includes("limited")) state.waitUntil = now + RATE_LIMITED_WAIT_MS;
    if (afterRound) await afterRound();
  }
}
