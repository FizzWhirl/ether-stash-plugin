// The Usenet checks of Favourites' NZB Pack files (pack-favourites-match, ticket 04).
//
// A Scene the Match gives a file of an NZB Pack (`writeAssigned`, `pack-matching.ts`) is stored
// with that file unchecked, and the file is queued here for a check of its own: one check never
// stands for the whole Pack, which can be complete for one file and not another. The "Packs of
// Favourites" job asks them one a call (`checkNextPackFile`), each with a probe of that file
// (`checkForScene`: `fileIndex`, `probe: true`):
//
// - complete and of the Scene's length: the verdict is kept on the Release and the Scene is
//   written Available (not "Newly prepared") and queued for Recheck. A check whose
//   probe read no running time, or of a Scene StashDB gives none, says nothing of the file: the
//   Release stays unchecked, for Play;
// - the wrong length: that file alone is put aside for the Scene (`PutAside`) and the Pack's next
//   Matching file takes its place, unchecked, queued in its turn (`applyVerdict`, never a
//   file the Match gave another Scene); with none left the Pack is put aside for the Scene;
// - articles missing: the file's Release leaves the Scene's record and that file alone is put aside
//   for good ("incomplete": the check names the file, Ether v0.3.29, play-tiers decision 35).
//
// Incomplete, or the Pack put aside, the file leaves the Scene's record and the rest is as the
// Match found it: each Release carries its own state (`readiness.ts`).
//
// A file inside an archive set is never queued (play-tiers decision 39): a probe cannot name it, so
// its check could not make the Scene Available, only put its volume set aside for 30 minutes.
// Play decides.
//
// **The queue holds only files whose check could make a Scene Available** (play-tiers decision 13):
// a file of a Scene already Available (an extra version) is held beside it (`x: 1`), never checked
// and not counted as waiting; it stays *never checked* and Play hands it in the second tier
// (ADR 0007). A Scene that leaves Available has its held files checked in their turn. Whether a
// Scene is Available is read when its check is picked (`startsNow`), and each call reads it again
// for a few more of those waiting or held (`REFRESH_PER_CALL`), first those not read today
// (`PackCheck.a`), then in turn: so a held file's Scene is read at least once a UTC day, and the
// job starts for that read alone when nothing else is due (`packCheckDue`). A check that cannot be
// made (its indexer did not answer `CHECK_TRIES` times) ends the entry, its file *couldn't be
// checked*: as a Play's pass leaves an NZB it could not reach, it starts at once (tier 1), so the
// Scene is Available.
//
// **The day's background checks** are Ether's (#735: 20 uncached a UTC day per plugin by default,
// then a 429 asking to come back at midnight; the Owner raises it in Ether). They go first to the
// feed's new releases: no Pack file is checked while the feed has releases waiting to be Matched
// (`feed.ts`, which checks as it Matches). Then to Pack files of Scenes not yet Available, newest
// release date first. Once Ether says the day's are spent, the rest wait in kv (`pack-fav/checks`)
// for the next UTC day, in the same order.

import type { Host, KindItemInput } from "../host.ts";
import { sceneFacts } from "../matching/facts.ts";
import type { StashScene } from "../stashdb/client.ts";
import type { CatalogueSources } from "../catalogue/sources.ts";
import { readFeedState } from "./feed.ts";
import { packFileIdOf } from "./pack-match-record.ts";
import { writeReleases } from "./availability.ts";
import { utcDay } from "./prewarm-queue.ts";
import { PutAside } from "./put-aside.ts";
import { keptKeyOf, rank, sameFile, type Candidate } from "./search.ts";
import { ReleaseStore, startsNow, type SceneReleases } from "./store.ts";
import { readJSON } from "../storage.ts";
import { sourceOfId } from "../catalogue/scene-id.ts";
import { keptThePornDBItem } from "../theporndb/keep.ts";
import { thePornDBWaiting } from "../theporndb/refusals.ts";
import { checkForScene, RATE_LIMITED_WAIT_MS } from "./usenet.ts";
import { afterPass, checkedGood } from "./readiness.ts";
import { applyVerdict } from "./verdict.ts";

export const PACK_CHECKS_KEY = "pack-fav/checks";
/** Checks kept waiting, at most (~150 bytes each); past it the last in the order are dropped. */
export const MAX_PACK_CHECKS = 2000;
/** A check that fails (its indexer did not answer) is asked this many times, then ends *couldn't be checked*. */
const CHECK_TRIES = 3;
/** Checks waiting or held whose Scene is read again for Availability each call. */
export const REFRESH_PER_CALL = 20;
/** A pick whose Scene changed side is followed by another, this many in all. */
const PICK_TRIES = 5;

/** One Pack file waiting for its check. */
export interface PackCheck {
  /** The Scene. */
  s: string;
  /** The Pack's `keptKey`. */
  p: string;
  /** The file (`packFileId`). */
  f: string;
  /** The Scene's release date (`YYYY-MM-DD`, "" unknown): newest first. */
  d: string;
  /** 1: the Scene was Available when last read (an extra version): held, never checked, not counted. */
  x: 0 | 1;
  /** The UTC day its Scene was last read for Availability (`refreshSides`). */
  a?: string;
  /** The Favourite whose Match queued it (`kind:id`): un-starred, its checks are dropped (ticket 06). */
  k: string;
  /** Checks of it that failed. */
  t?: number;
}

interface PackChecks {
  entries: PackCheck[];
  /** The UTC day Ether said its background checks are spent. */
  spent?: string;
  /** Where the next call's Availability reading starts (`REFRESH_PER_CALL`). */
  r?: number;
}

const order = (a: PackCheck, b: PackCheck) => a.x - b.x || (a.d === b.d ? 0 : a.d > b.d ? -1 : 1);
const idOf = (e: PackCheck) => `${e.s}|${e.p}|${e.f}`;

/** The checks waiting; unreadable, none. */
const read = async (host: Pick<Host, "kv">): Promise<PackChecks> => (await readJSON<PackChecks>(host.kv, PACK_CHECKS_KEY, (q) => Array.isArray(q.entries))) ?? { entries: [] };

const write = (host: Pick<Host, "kv">, q: PackChecks) => host.kv.put(PACK_CHECKS_KEY, JSON.stringify(q));

/** In the order checks are asked; `first` go ahead of equals already waiting. Each file once. */
function ordered(first: PackCheck[], rest: PackCheck[]): PackCheck[] {
  const seen = new Set<string>();
  const out = [...first, ...rest].filter((e) => !seen.has(idOf(e)) && seen.add(idOf(e)));
  return out.sort(order).slice(0, MAX_PACK_CHECKS);
}

/** Queue Pack files for their checks, in their place in the order. */
export async function queuePackChecks(host: Pick<Host, "kv">, entries: PackCheck[]): Promise<void> {
  if (entries.length === 0) return;
  const q = await read(host);
  await write(host, { ...q, entries: ordered([], [...q.entries, ...entries]) });
}

/** Waiting for its check: its Scene not Available when last read. */
const waits = (e: PackCheck) => e.x === 0;

/** How many Pack files wait for their check. */
export async function packChecksWaiting(host: Pick<Host, "kv">): Promise<number> {
  return (await read(host)).entries.filter(waits).length;
}

/** What the Owner reads of the checks waiting, on the job's last line and Diagnostics (ticket 07). */
export interface PackChecksOutlook {
  waiting: number;
  /** Checks wait past the day: Ether's daily allowance ran out today or yesterday with these left. */
  pastTheDay: boolean;
}

/** What points the Owner to Ether's daily budget when checks wait past the day. */
export const DAILY_BUDGET_HINT = "Usenet checks wait past the day: raise Ether's daily budget (Sources › Indexers › Daily budgets).";

/** How many Pack files wait for their check, and whether they waited past the day's allowance. */
export async function packChecksOutlook(host: Pick<Host, "kv">, now: number): Promise<PackChecksOutlook> {
  const q = await read(host);
  const waiting = q.entries.filter(waits).length;
  return { waiting, pastTheDay: waiting > 0 && (q.spent === utcDay(now) || q.spent === utcDay(now - 86_400_000)) };
}

/**
 * Drop the checks waiting that a Favourite no Viewer has any more queued (ticket 06): it gets no new
 * work. Its files stay stored unchecked, for Play. Answers how many were dropped.
 */
export async function dropUnstarredChecks(host: Pick<Host, "kv">, starred: ReadonlySet<string>): Promise<number> {
  const q = await read(host);
  const kept = q.entries.filter((e) => starred.has(e.k));
  const dropped = q.entries.length - kept.length;
  if (dropped > 0) await write(host, { ...q, entries: kept, r: 0 });
  return dropped;
}

/**
 * Whether a Pack file's check may be asked now: one waits, or a held one's Scene was not read today
 * (it may have left Available); the day's are not spent; and the feed has none waiting.
 */
export async function packCheckDue(host: Host, now: number): Promise<boolean> {
  const q = await read(host);
  const today = utcDay(now);
  if (q.spent === today || !q.entries.some((e) => waits(e) || e.a !== today)) return false;
  const feed = await readFeedState(host);
  return feed.queue.length === 0 && (feed.stashIds?.length ?? 0) === 0;
}

/** What one call's check did. */
export interface PackCheckStep {
  progress: string;
  /** Scenes it made Available. */
  available: number;
  /** Ether's per-minute limit: call again after this long. */
  waitMs?: number;
}

/**
 * Read again whether the Scenes of a few checks waiting or held are Available: those not read today
 * first, else from where the last call stopped. A read that fails counts as today's, so a held
 * file's daily read cannot keep the job calling.
 */
async function refreshSides(store: ReleaseStore, q: PackChecks, today: string): Promise<void> {
  if (q.entries.length === 0) return;
  const unread = q.entries.filter((e) => e.a !== today).slice(0, REFRESH_PER_CALL);
  const from = (q.r ?? 0) % q.entries.length;
  const slice = unread.length > 0 ? unread : [...q.entries, ...q.entries].slice(from, from + Math.min(REFRESH_PER_CALL, q.entries.length));
  const available = await store.availability([...new Set(slice.map((e) => e.s))]).catch(() => null);
  for (const e of slice) {
    e.a = today;
    if (available) e.x = available.has(e.s) ? 1 : 0;
  }
  if (unread.length === 0) q.r = from + slice.length;
}

/**
 * A Scene of the Catalogue from its own source, with a ThePornDB Scene's item as Ether holds it
 * (what a write of its Available starts from); null when unknown, or a ThePornDB Scene the
 * Catalogue does not keep (no request then). Throws ThePornDB's pace (`thePornDBWaiting`); any
 * other failure answers null, as a Scene not found.
 */
export async function catalogueScene(host: Host, sources: CatalogueSources, id: string): Promise<{ stash: StashScene; held?: KindItemInput } | null> {
  try {
    const held = sourceOfId(id) === "theporndb" ? await keptThePornDBItem(host, id) : undefined;
    if (held === null) return null;
    const stash = await sources.scene(id);
    return stash && { stash, ...(held ? { held } : {}) };
  } catch (caught) {
    if (thePornDBWaiting(caught)) throw caught;
    return null;
  }
}

/** Ask the check of the first Pack file waiting, and act on its verdict. */
export async function checkNextPackFile(host: Host, sources: CatalogueSources, now: number): Promise<PackCheckStep> {
  const q = await read(host);
  const today = utcDay(now);
  const store = new ReleaseStore(host);
  await refreshSides(store, q, today);
  q.entries.sort(order);
  // The first waiting, its Scene's side read now: one whose Scene is Available now is held.
  let entry: PackCheck | undefined;
  let record: SceneReleases | null = null;
  for (let pick = 0; pick < PICK_TRIES; pick++) {
    entry = q.entries.find(waits);
    if (!entry) break;
    record = await store.get(entry.s).catch(() => null);
    entry.a = today;
    entry.x = startsNow(record) ? 1 : 0;
    if (waits(entry)) break;
    q.entries.sort(order);
  }
  if (!entry || !waits(entry)) {
    await write(host, q);
    return { progress: entry ? "Favourites' Packs: the Scenes of checks waiting are Available now." : "Favourites' Packs: no Usenet check waits.", available: 0 };
  }
  const picked = entry;
  const others = () => q.entries.filter((e) => e !== picked);
  const done = async (more: PackCheck[] = []) => write(host, { ...q, entries: ordered(more, others()) });
  const c = record?.releases.find((r) => keptKeyOf(r) === picked.p && packFileIdOf(r) === picked.f);
  // Gone since (a Play searched again, or put it aside) or checked since (a Play's check).
  if (!record || !c || checkedGood(c) || c.insideArchive) {
    await done();
    return { progress: "Favourites' Packs: a Pack file waiting for its check was dropped or checked since.", available: 0 };
  }
  // ThePornDB's pace is thrown, the check left waiting (`pack-favourites.ts` comes back later).
  const found = await catalogueScene(host, sources, picked.s);
  if (!found || found.stash.deleted) {
    await done();
    return { progress: "Favourites' Packs: a Scene waiting for its Pack file's check is gone from its Catalogue source.", available: 0 };
  }
  const { stash } = found;
  const sceneSec = typeof stash.duration === "number" && stash.duration > 0 ? stash.duration : undefined;
  const result = await checkForScene(host, c, sceneSec);
  const name = c.file ?? c.title ?? "a Pack file";
  if (result.outcome === "limited") {
    await write(host, q);
    return { progress: "Favourites' Packs: Ether's Usenet checks are busy; waiting.", available: 0, waitMs: RATE_LIMITED_WAIT_MS };
  }
  if (result.outcome === "unavailable") {
    // The day's background checks are spent (or Ether cannot check): the rest wait for tomorrow.
    await write(host, { ...q, spent: today });
    return { progress: `Favourites' Packs: today's Usenet checks are used; ${q.entries.length} wait for tomorrow.`, available: 0 };
  }
  if (result.outcome === "failed") {
    const tries = (picked.t ?? 0) + 1;
    if (tries < CHECK_TRIES) {
      picked.t = tries;
      await write(host, q);
      return { progress: `Favourites' Packs: ${name} could not be checked.`, available: 0 };
    }
    // The check cannot be made: the file is *couldn't be checked*, which starts at once (tier 1).
    // Available, queued for Recheck and not "Newly prepared"; a Scene the Owner's settings leave out is not.
    const { available } = await writeReleases(host, picked.s, { cause: "packCheck", scene: { ...found, shown: false } }, () =>
      store.update(picked.s, (latest) => ({ ...latest, releases: latest.releases.map((r) => (sameFile(r, c) ? afterPass(r, now) : r)) })),
    );
    await done();
    const made = available === "yes";
    return { progress: `Favourites' Packs: ${name} could not be checked; Play hands it over unchecked${made ? ", and its Scene is Available" : ""}.`, available: made ? 1 : 0 };
  }
  const verdict = (of: SceneReleases) => applyVerdict(host, of, c, result, { facts: sceneFacts(stash), sceneId: picked.s, now });
  if (result.outcome === "bad") {
    // What lapsed is dropped as the record is written after a check (`PutAside.current`).
    await store.update(picked.s, async (latest) => (await verdict({ ...latest, putAside: (latest.putAside ?? PutAside.none).current(now) })).record);
    await done();
    return { progress: `Favourites' Packs: ${name} ${result.notFound ? "is not a file Ether finds in its NZB; put aside for 30 minutes" : "is incomplete on Usenet"}.`, available: 0 };
  }
  if (result.wrongLength) {
    // That file alone is put aside; the Pack's next Matching file for the Scene is checked in turn.
    // The next file is never checked (`applyVerdict`): it waits for its own check as this one did.
    let next = null as Candidate | null;
    await store.update(picked.s, async (latest) => {
      const out = await verdict(latest);
      next = out.next;
      return out.record;
    });
    const queued = next && !next.insideArchive ? packFileIdOf(next) : null;
    await done(queued ? [{ ...picked, f: queued, t: undefined }] : []);
    return { progress: `Favourites' Packs: ${name} is not the Scene's length; ${next ? "the Pack's next file takes its place" : "the Pack is put aside for the Scene"}.`, available: 0 };
  }
  if (!result.probed || !result.ofSceneLength) {
    // No running time read, or StashDB gives the Scene none: nothing says the file is the Scene's
    // (decision 2). Play checks it.
    await done();
    return { progress: `Favourites' Packs: ${name}'s running time could not be held to the Scene's; Play checks it.`, available: 0 };
  }
  const { available } = await writeReleases(host, picked.s, { cause: "packCheck", scene: { ...found, shown: false } }, () =>
    store.update(picked.s, async (latest) => {
      const checked = (await verdict(latest)).record;
      return { ...checked, releases: rank(checked.releases) };
    }),
  );
  await done();
  const made = available === "yes";
  return { progress: `Favourites' Packs: ${name} checked${made ? "; its Scene is Available" : ""}.`, available: made ? 1 : 0 };
}
