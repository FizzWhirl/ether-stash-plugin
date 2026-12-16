// What a check's verdict does to a Scene's Releases (play-tiers spec, "applyVerdict"; grilling
// notes decisions 18, 19): one rule for the prepare job's Usenet checks (`checkRound`), the
// recent-release feed's, the Pack check queue's (`pack-checks.ts`) and the torrent check before Play
// and in Recheck (`checkLength`). Each caller keeps its own budget (rounds and `CheckLedger`;
// `MAX_PACK_FILES_TRIED`; the day's allowance) and decides when a verdict counts; this module
// decides what it changes.
//
// | Verdict          | The Release checked                                     | Its Pack                                         |
// |------------------|---------------------------------------------------------|--------------------------------------------------|
// | good             | *good* from now (`asGood`), the probe's facts on the file probed | —                                       |
// | incomplete (bad) | put aside (`incomplete`, by `PutAside`'s table) and dropped | —                                           |
// | file not found   | put aside (`notFound`, 30 min) and dropped               | —                                                |
// | wrong length     | put aside, replaced in place by the Pack's next Matching file, unchecked | none left: the whole Pack put aside for the Scene, its files dropped |
//
// The Pack's next file is the next the in-pack rule Matches (`RuleChoice.ranked`) in the Pack's
// remembered list (`PackStore`), never one put aside, one the Scene holds already, or one a
// Favourite's Match gave another Scene or left tied (`pack-match-record.ts`). A Release with no file
// chosen, or a Pack not remembered, has none. A verdict is the file's checked (Ether v0.3.29, #1025),
// or its archive set's: `checkRound` applies it to the Releases that check answers for (`checkKey`).

import type { Host } from "../host.ts";
import type { SceneFacts } from "../matching/rule-f.ts";
import { withProbe } from "./length-check.ts";
import { barredFor, readPackFileOwners } from "./pack-match-record.ts";
import { PackStore } from "./pack-store.ts";
import { ruleChoice } from "./pack-rule.ts";
import { withFile, type PackLead } from "./pack-leads.ts";
import { PutAside, type Aside, type PutAsideReason } from "./put-aside.ts";
import { asGood, withoutState } from "./readiness.ts";
import { keptKeyOf, releaseKey, sameFile, type Candidate } from "./search.ts";
import type { NzbResult } from "./usenet.ts";

/** Files of one Pack tried for a Scene in one check at most, the first included (`applyVerdict`'s callers: the feed, `checkLength`). */
export const MAX_PACK_FILES_TRIED = 3;

/** A check's verdict: Ether's answer (`outcome`), and what its probe read (`probed`, `wrongLength`). */
export type Verdict = Pick<NzbResult, "outcome" | "probed" | "wrongLength" | "notFound">;

/** A running time read outside the Scene's (a torrent's `media.probe`, `checkLength`). */
export const WRONG_LENGTH: Verdict = { outcome: "good", wrongLength: true };

/** What a verdict changes: a Scene's Releases and what it has put aside. */
export interface VerdictRecord {
  releases: Candidate[];
  putAside?: PutAside;
}

export interface VerdictContext {
  /** The Scene, for the Pack's next Matching file. Absent: a Pack's file of the wrong length takes its Pack with it. */
  facts?: SceneFacts;
  /** The Scene's id: its next file is never one a Favourite's Match gave another Scene or left tied. */
  sceneId: string;
  now: number;
}

/**
 * The record once `release` came to `result`, and the Pack's next file when one took its place (to
 * be checked in turn). A good or bad verdict changes the record's own copy of `release` (the same
 * file); a Release the record does not hold is left out, but put aside all the same. Any other
 * outcome (`limited`, `unavailable`, `failed`) changes nothing.
 */
export async function applyVerdict<R extends VerdictRecord>(host: Host, record: R, release: Candidate, result: Verdict, context: VerdictContext): Promise<{ record: R; next: Candidate | null }> {
  const { now } = context;
  const before = record.putAside ?? PutAside.none;
  if (result.outcome === "good" && result.wrongLength) {
    // A trailer or another Scene: put aside, and a Pack's next Matching file takes its place.
    const { reason, next } = context.facts
      ? await afterWrongLength(host, context.facts, release, before.at(now), record.releases, context.sceneId)
      : { reason: release.file ? ("noFileLeft" as const) : ("wrongLength" as const), next: null };
    return { record: putAsideIn(record, release, reason, now, next), next };
  }
  if (result.outcome === "good") {
    const probed = result.probed;
    const releases = record.releases.map((r) => {
      if (!sameFile(r, release)) return r;
      const good = asGood(r, now);
      return probed && probed.fileIndex === r.fileIndex ? withProbe(good, probed.facts) : good;
    });
    return { record: { ...record, releases }, next: null };
  }
  if (result.outcome === "bad") return { record: putAsideIn(record, release, result.notFound ? "notFound" : "incomplete", now, null), next: null };
  return { record, next: null };
}

/**
 * `release` put aside for `reason`: dropped with whatever else that covers (a whole Pack, its other
 * files), and `next` in its place when there is one.
 */
function putAsideIn<R extends VerdictRecord>(record: R, release: Candidate, reason: PutAsideReason, now: number, next: Candidate | null): R {
  const putAside = (record.putAside ?? PutAside.none).add(release, reason, now);
  const justPutAside = PutAside.none.add(release, reason, now).at(now);
  const releases = record.releases.flatMap((r) => (sameFile(r, release) ? (next ? [next] : []) : justPutAside.has(r) ? [] : [r]));
  return { ...record, releases, putAside };
}

/**
 * Why a running time outside the Scene's puts `c` aside for it: `wrongLength`, a Pack's file alone,
 * when the Pack has a next Matching file (`next`, to check instead), one neither put aside (`gone`)
 * nor among the Scene's Releases (`held`) nor barred by a Favourite's Match; else the whole
 * Release, as for a Release of one file (`noFileLeft` for a Pack's file).
 */
async function afterWrongLength(
  host: Host,
  facts: SceneFacts,
  c: Candidate,
  gone: Aside,
  held: readonly Candidate[],
  sceneId: string,
): Promise<{ reason: "wrongLength" | "noFileLeft"; next: Candidate | null }> {
  // A Scene a Favourite's Match gave one of this Pack's files never takes a file it gave another
  // Scene or left tied (`pack-match-record.ts`).
  const barred = c.file ? barredFor(await readPackFileOwners(host, keptKeyOf(c)), sceneId) : () => false;
  const skip = (next: Candidate) => gone.has(next) || held.some((r) => sameFile(r, next)) || barred(next);
  const next = await nextPackFile(host, facts, c, skip);
  return { reason: next || !c.file ? "wrongLength" : "noFileLeft", next };
}

/**
 * The Pack's next file for the Scene, once its file `c` was found the wrong length: the next the
 * in-pack rule Matches (`RuleChoice.ranked`), from the Pack's remembered list, less those `skip`
 * holds. Unchecked: no verdict or facts of `c` carry over. Null for a Release with no file chosen,
 * a Pack not remembered, or none left.
 */
async function nextPackFile(host: Host, facts: SceneFacts, c: Candidate, skip: (next: Candidate) => boolean): Promise<Candidate | null> {
  if (!c.file) return null;
  const files = await new PackStore(host).get(releaseKey(c));
  if (!files) return null;
  const { file: _f, fileSize: _s, fileIndex: _i, insideArchive: _a, probe: _p, ...pack } = withoutState(c);
  const lead: PackLead = { candidate: pack };
  // Less `c` itself: a Pack's other file of the day is then its only one left, and is checked next.
  const left = files.filter((f) => !sameFile(withFile(lead, f), c));
  for (const file of ruleChoice(facts, left, undefined, pack.title).ranked) {
    const next = withFile(lead, file);
    if (!skip(next)) return next;
  }
  return null;
}
