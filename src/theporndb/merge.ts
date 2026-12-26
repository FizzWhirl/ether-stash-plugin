// A StashDB key added later (#17, spec "Merge across sources", story 11): a held ThePornDB Scene
// that is surely a StashDB Scene is Merged into it, as a folded Local Scene is (`local/fold.ts`), so
// nothing a Viewer did with it is lost. A Merge cannot be undone, so it is strict; anything less
// leaves the ThePornDB Scene as it is (showing a Scene twice beats Merging two Scenes wrongly).
//
// - **Surely the same** (`strictTwin`, `gap-fill.ts`): exactly one StashDB Scene Matches it (`stashDbHolds`: the
//   paired Studio, the same day, a Performer in common), both name Performers (an equal title alone
//   is not enough: two "Compilation" Scenes with none stay apart), the titles agree (case and
//   punctuation aside; "Part 2" is not "Part 1"), and no other held ThePornDB Scene is known to have
//   that same twin (`theporndb/merge/twins/<n>`, every pairing proposed; two for one: neither).
// - **At once** (`mergeIntoStashDB`): the StashDB Scene is written to the Catalogue, as Available as
//   the two are together; only once Ether holds it do the Local files (and Missing ones still waiting)
//   become its own and the stored Releases join its own; its lookup record the later of the two (`scope/seen.ts`); the Merge is logged and the redirect noted (`merged.ts`); and only then is the
//   ThePornDB Scene's item hidden from every list (`hiddenFromLists`), so a failure on the way never
//   leaves an item hidden with no Merge to account for it. A StashDB Scene the Owner's What to
//   import leaves out (`keepScene`) is never Merged into: the ThePornDB Scene stays as it is. The
//   hidden item is never deleted: Ether's plays, rating, favourite and playlist entries of it stay.
// - **Redirected:** every read and write of a Merged `tpdb-` id (StashFlow's requests, the stream
//   route, Play) acts on its StashDB twin (`redirected`); a keep never writes a Merged Scene again,
//   and a pHash match on it is its twin's (`local/fingerprint.ts`).
// - **On each Viewer's next StashFlow request** (`mergeThePornDBFor`; Ether's stores are read and
//   written only for the Viewer of a request): their Watch history and rating are merged as a fold's
//   are (`mergeWatched`, `withEther`), each Merge once (the StashDB Scene's record notes it,
//   `mergedFrom`, in the write that moves it, the record re-read just before), their pick of version
//   moves, an Ether favourite moves to the StashDB Scene (the ThePornDB Scene's is taken off only
//   once that is done), and each playlist holding the ThePornDB Scene gets the StashDB Scene at its
//   end (Ether adds only there). The ThePornDB entry stays where it is: Ether removes only by
//   position, which a playlist changed meanwhile would make the wrong entry, and Play of it plays
//   the StashDB Scene. Ether's state written on the hidden item after the move (from Ether's own
//   apps) stays there: StashFlow's writes and Play are redirected, Ether's own are not.
// - **After `FOLD_MERGE_DAYS`** the log key goes: Viewers who did not come back have the plugin's
//   record merged alone (`expireOldest`); their Ether state stays on the hidden item.
//
// **When.** The task "ThePornDB Scenes into StashDB" runs once after a StashDB key is saved, while a
// ThePornDB token is too (again after a key is removed and saved, however briefly, once any of
// ThePornDB's tasks saw it gone, `key-removed.ts` `KEY_GONE_KEY`): it proposes the
// twin of every held ThePornDB Scene that may have one ("Whom the run asks about"), then Merges each StashDB Scene
// proposed by exactly one, then clears `HELD_KEY` when no ThePornDB Scene is left shown, which stops
// ThePornDB's sync. ThePornDB's hourly sync notes a held Scene it fetches that now has a strict twin
// (`noteStrictTwin`, a key of that Scene's own, with its twin, its day and when); the task Merges it
// after the next daily check (below), so a noted Scene waits up to a day. The run starts by itself
// only once ThePornDB's days to import are walked (`daysLeftToImport`): StashDB is asked about each
// Scene as the walk keeps it, so a request for each again meanwhile would only halve the walk's pace.
//
// **Whom the run asks about.** It reads the held Scenes back from the Catalogue, `PROPOSE_READS` a step,
// and asks StashDB for the paired Studios' Scenes of their days. The strict rule decides on the Scene as
// ThePornDB gives it then (one paced request). A Scene is left out when, going by its item's Studio
// and day, it could not pass: the Studio is paired within the week, and StashDB holds no Scene naming
// Performers of the paired Studios that day (`ofItsStudioAndDay`). Neither title nor Performers leave one out
// here, as an item may lack or have old ones.
// - One whose item has no Studio of ThePornDB's or no date is asked about.
// - A Studio not paired within the week needs its address, which only a fetched Scene has: one of its
//   Scenes is asked about, which pairs it, and the page's others are read again after it (`Pass.page`).
//
// **An item's Studio or day may be old**, and such a Scene left out could be the second proposer that
// keeps a wrong Merge from being made. So before anything is Merged the run looks again (`lookStep`): it
// asks about every held Scene noted out of date (`outdated.ts`) or that ThePornDB failed on before
// (`unreadScenes`), and about every one with the title of a twin found, whatever its item's Studio or day. What stays unseen is a Scene ThePornDB changed and no
// sync noted: found by nobody else, it is left as it is, shown twice; with its title changed as well
// as its Studio or day, its claim on another's twin is not counted.
//
// **A note is a hint, never a decision.** It is Merged only once every held ThePornDB Scene that
// could share its twin has been proposed after it was written: by the run (a note from before it
// started) or by a daily check that started after it, which reads every held Scene on its day,
// however old (`covered`); and only when StashDB, asked again just before, still says it is surely
// that twin (`twinNow`) and it is the twin's one proposer. Every note goes when the run starts afresh
// (`resetPass`: StashDB's key removed, back, or Run now), and every proposal but those of Scenes already
// Merged: the daily check proposes loosely (`proposedFor`), and the run Merges on one proposer alone.
// A Studio found lately to have no StashDB one is passed over for a week, but not by a run the Owner
// starts with Run now (`asksAgain`): it fetches one Scene of each such Studio, at ThePornDB's pace.
//
// **The daily check** (the Owner's decision, 2026-12-19): with both keys, StashDB (community-filled)
// lags on recent days, so a ThePornDB Scene kept because StashDB lacked it may be added to StashDB
// later; ThePornDB's sync notes it only when ThePornDB changes it. So once a day, after the run, the
// task reads the held ThePornDB Scenes released within the last `DAILY_CHECK_DAYS` days back from the
// Catalogue (`kinds.items`, their items' hints: no ThePornDB request and no key of their own) and
// asks StashDB about them (`stashDbHolds`, the paired Studio's days only). A Studio is taken as
// paired only while its pairing is under a week old, as `stashDbStudiosOf` takes one; an older one
// is not renewed (a Scene read back has no Studio address to pair it by), so that Studio's Scenes
// wait until a keep pairs it again (ThePornDB's Recent days walk every Studio releasing).
// Each held Scene it reads is proposed for every StashDB Scene `strictTwin` could give it
// (`proposedFor`: more proposers only stop Merges), each with a strict twin is noted, and at the
// check's end its notes and the sync's from before it are Merged as above, every note proposed
// before any is Merged, so two for one gives neither. An item keeps only
// Performers' names of two words or more (`performerNames`), so any other StashDB Scene of the
// paired Studio that day naming Performers might be a Match through a name it no longer has: it
// counts as one (`mayMatch`), and two for one gives neither.
// Cost: Ether lists items by id alone, and a ThePornDB id says nothing of its date, so the check
// reads every held ThePornDB Scene: `DAILY_CHECK_READS` a step, 500 steps for 100,000 of them,
// and StashDB is asked only about the recent ones (`DAILY_CHECK_ASKS` a step).
// 30 days: StashDB's lag is on the newest days (2026-12-19: 38 of a day's Scenes on StashDB, 263 kept
// from ThePornDB), and each day checked costs StashDB a read of its paired Studios' Scenes every day;
// an older Scene StashDB adds is still noted when ThePornDB's sync fetches it again. A StashDB Scene
// StashDB's sync brings in does not start a check sooner: finding the held Scenes it may be needs a
// StashDB Studio's ThePornDB pairings, which are kept the other way, and a check every sync would read
// StashDB again every hour; a Scene shows twice for a day at most.
//
// **A held Scene ThePornDB fails on every time** (`left-out.ts`) is left out of the run, never taken
// for one with no twin: it might be the twin's second proposer. So the run Merges into no StashDB
// Scene of its title or its day (`mayBeTwin`) and notes those Scenes instead; and none of the run's notes is
// covered by it. The next daily check covers them, and holds back the same ones while
// ThePornDB fails, for 30 days at most (`noticedStep`; what its sync leaves out too), the rest Merged. Just before that
// check ThePornDB is asked for the left-out Scene again, and a twin found then is noted too.
//
// **A Merge that cannot be made** never holds the others: Ether does not take the StashDB Scene
// (`writeScenes`: refused, or not written in time while it writes another), or StashDB fails on that
// Scene while it answers for another (`answersAnother`). The ThePornDB Scene stays as it is, all its
// files and Releases with it, and is noted (`orNoted`): the next daily check covers the note, so it is tried
// again a day later. After `MERGE_TRIES` it is left out and named in the plugin's log, its note kept as it is so that no
// check begins its tries again or puts off the next, and tried once more every `LEFT_OUT_MS`. While Ether writes nothing, or StashDB
// answers nothing, the step fails where it is and no try counts.
//
// **A Merged Scene is noted as not hidden** (`UNHIDDEN_KEY`) before it is Merged, and the note goes once it is hidden: one
// Ether does not hide, or the plugin stopped before, is tried again as often, by the daily checks. Until it is hidden a Viewer sees both Scenes, and the old one opens and plays as StashDB's;
// never neither, as StashDB's is written first. ThePornDB's sync goes on meanwhile (`HELD_KEY` stays).
//
// **StashDB failing on one Studio's day** (or on pairing one Studio) leaves out the held Scenes that ask for it (`stashdb-failing.ts`), as
// ThePornDB failing on a Scene does (`left-out.ts`): after three tries, a minute apart, with StashDB answering
// for another day. They are held as before, hold back what they may be a second proposer of, and are asked about again
// by the next daily check and run. Those a keep imported without StashDB's answer are among them.
//
// **One writer.** Only the task writes the twins, the log and the redirects; the sync writes only
// its notes (a twin's, and `outdated.ts`). Run now can step a task beside Background work (`work/claim.ts`), so the task and the
// sync also take turns (`turns.ts`), as do the task and the removal of untouched Scenes: neither steps
// while the other's step is under way.
//
// **Scale.** A ThePornDB-only Catalogue may hold tens of thousands of Scenes StashDB holds too, so
// the log is kept in keys of `LOG_KEY_HOLDS` Merges (`theporndb/merge/log/<n>`), each Viewer keeps
// only how far into it they are (`theporndb/merge/viewer/<id>`), and a request moves at most
// `PER_REQUEST` (one `kinds.state` call, one `kinds.playlists` call). Several instances share the
// storage: nothing here is kept in memory, and a Merge moved twice is moved once (`mergedFrom`).

import { keepScene, readFilters } from "../catalogue/filters.ts";
import { standInTitle } from "../catalogue/item.ts";
import { readApiKey } from "../stashdb/key.ts";
import { KIND } from "../catalogue/kind.ts";
import { sourceOfId, THEPORNDB_PREFIX, thePornDbId, thePornDBUuidOf } from "../catalogue/scene-id.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import { notTaken, writeScenes } from "../catalogue/write-scenes.ts";
import type { Host, KindItemInput, KindItemState, KvService } from "../host.ts";
import { FOLD_MERGE_DAYS } from "../local/fold-merges.ts";
import { mergeWatched, viewers, withEther } from "../local/fold.ts";
import { markHidden } from "../local/hidden.ts";
import { hiddenFromLists, isHiddenFromLists } from "../local/file-marks.ts";
import { kindsOf } from "../local/scenes.ts";
import { fnv1a, LocalFileStore, matchedScene, type LocalFileRecord } from "../local/store.ts";
import { askTogether } from "../http-many.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import { n } from "../numbers.ts";
import { heldThePornDBScenes } from "./catalogue-counts.ts";
import type { Candidate } from "../playback/search.ts";
import { putMakingRoom } from "../making-room.ts";
import { ReleaseStore } from "../playback/store.ts";
import { carryLookedUp } from "../scope/seen.ts";
import type { StashScene } from "../stashdb/client.ts";
import { moveVersion } from "../stash/versions.ts";
import { etherStateOf, ViewerState, type Watched } from "../stash/viewer-state.ts";
import { UPKEEP } from "../work/chooser.ts";
import { stopped, type Task, type TaskStep } from "../work/task.ts";
import { ThePornDBError, untilNextTurn } from "./client.ts";
import { stashDbBeside, stashDbHolds, stashDbSceneMatches, strictTwin, type HowAsked, type StashDbHolds } from "./gap-fill.ts";
import { plain, sameTitle } from "../matching/fold-name.ts";
import { refused, thePornDBKeyRejected, thePornDBRefused } from "./refusals.ts";
import { listOfItem } from "./jav-movies.ts";
import { answersAnother, leaveOut, leftOut, noLongerLeftOut, STASHDB_FAILING, type LeftOut } from "./left-out.ts";
import { holdsByDay, holdsUnlessFailing, NO_ID } from "./stashdb-failing.ts";
import { HELD_KEY, holdsThePornDBScenes, keptThePornDBItem } from "./keep.ts";
import { readThePornDBKey, thePornDBFor, thePornDBOn } from "./key.ts";
import { KEY_GONE_KEY } from "./key-removed.ts";
import { mendRedirects, mergedInto, noteMergedInto, TWIN_KEYS, twinKey, twinsKept } from "./merged.ts";
import { thePornDBSceneIn } from "./source.ts";
import { freshStashDbStudios, rememberedStashDbStudios } from "./studio-pairs.ts";
import { daysLeftToImport } from "./widening.ts";
import { askedAboutOutdated, forgetOutdated, outdatedScenes } from "./outdated.ts";
import { endTurn, takeTurn, TURN_WAIT_MS } from "./turns.ts";

const DAY_MS = 86_400_000;
const PASS_KEY = "theporndb/merge/pass";
const LOG_KEY = "theporndb/merge/log";
/** The first Merge whose log key is kept: the expiry's own key, so a Merge logged never undoes it. */
const FIRST_KEY = "theporndb/merge/first";
/** A held Scene ThePornDB's sync found a strict twin for, by its id: the StashDB Scene's id. */
const CANDIDATE_PREFIX = "theporndb/merge/candidate/";
/** The proposed StashDB Scenes' titles, as compared (`titleMark`), in the twins' keys: what the look goes by. */
const TITLES_PREFIX = "theporndb/merge/titles/";
const logKey = (k: number) => `${LOG_KEY}/${k}`;
const viewerKey = (viewer: string) => `theporndb/merge/viewer/${viewer}`;
const twinKeyOf = (to: string) => fnv1a(to) % TWIN_KEYS;
/** Merges a log key holds (~120 bytes each). */
export const LOG_KEY_HOLDS = 200;
/** Merges one Viewer's request moves at most: two ids each in one `kinds.state` call (500 at most). */
export const PER_REQUEST = 100;
/** Merged items passed over in one step before it answers, when looking for one still shown. */
const READS_A_STEP = 50;
/** A step this long begins no other write: each one Ether is late with takes 30 s and more. */
const isLong = (startedAt: number): boolean => Date.now() - startedAt > 30_000;
/** Held Scenes the run reads back in one step (one `kinds.items` call), StashDB asked about those of paired Studios. */
const PROPOSE_READS = 25;
/** Held Scenes read in one step of the look (one `kinds.items` call), their titles alone. */
const LOOK_READS = 200;
/** Merges one step makes (a StashDB request each). */
const MERGES_A_STEP = 5;
/** How often a Merge that cannot be made is tried, a day apart, before it is left out; and how long until it is tried once more. */
const MERGE_TRIES = 3;
const LEFT_OUT_MS = 30 * DAY_MS;
/** The daily check looks at held ThePornDB Scenes released within this many days (see the top). */
export const DAILY_CHECK_DAYS = 30;
/** Held ThePornDB Scenes read in one step of the daily check (one `kinds.items` call). */
const DAILY_CHECK_READS = 200;
/** Held ThePornDB Scenes the daily check asks StashDB about in one step. */
const DAILY_CHECK_ASKS = 25;

/** One ThePornDB Scene Merged into a StashDB Scene. */
interface Merge {
  from: string;
  to: string;
  at: number;
}

interface Log {
  v: 1;
  /** The first Merge whose log key is kept (`FIRST_KEY`), and the next Merge's number. */
  first: number;
  next: number;
  /** The time of each kept log key's newest Merge, by its number. */
  newest: Record<string, number>;
}

/** The task's run: propose twins for every held Scene, Merge the twins proposed once, then see whether any ThePornDB Scene is left shown. */
interface Pass {
  v: 1;
  phase: "propose" | "look" | "merge" | "held";
  /** The last held item read (propose, look, held), or the twin key and last StashDB Scene id done (merge). */
  cursor?: string;
  twins?: number;
  /** Propose: the held Scenes checked and those found on StashDB so far; absent in a run begun before they were counted. */
  read?: number;
  found?: number;
  /** Propose: of the held Scenes read back up to `cursor`, those ThePornDB is still to be asked about, and those that wait for their Studio's pairing; absent when none is left. */
  page?: { ask: string[]; wait: string[] };
  /** Look: the Scenes it asked about, and whether one had a twin since the held Scenes were last read from the first. */
  look?: { asked: string[]; found?: true };
  merged: number;
  done?: true;
  /** When the run started: a note written before it is covered by it (`coveredTo`). */
  startedAt?: number;
  /** The Owner pressed Run now: a Studio found before the run to have no StashDB one is asked about again (`noneSince`). */
  asksAgain?: true;
  /** When the last daily check ended (the run's end counts as one). */
  checkedAt?: number;
  /** When the last daily check (or the run) that ended started: notes written up to then may be Merged. */
  coveredTo?: number;
  /** The daily check under way: when it started, the last held ThePornDB Scene read, and the days of the notes it covers. */
  checking?: { startedAt: number; cursor: string; days: string[] };
}

/** A held ThePornDB Scene noted for a Merge (`CANDIDATE_PREFIX`): its twin, when noted, and its day. A hint, never a decision. */
interface Note {
  to: string;
  at: number;
  day: string;
  /** The Merges into that twin that could not be made (`orNoted`). */
  tries?: number;
}

const noteKept = kvRecords<Note | null>((v) => typeof v?.to === "string" && typeof v.at === "number", () => null);
const writeNote = (kv: KvService, from: string, note: Note) => kv.put(`${CANDIDATE_PREFIX}${from}`, JSON.stringify(note));
/** Tried `MERGE_TRIES` times without a Merge, and left be for now. */
const givenUp = (note: Pick<Note, "at" | "tries">, now: number): boolean => (note.tries ?? 0) >= MERGE_TRIES && now - note.at < LEFT_OUT_MS;
/**
 * Notes a twin found: the tries of a Merge into it that could not be made are kept, and one left out
 * stays as it is, its time too, so finding it again never puts off the next try.
 */
async function noteTwin(kv: KvService, from: string, note: Note): Promise<void> {
  const had = await noteKept.read(kv, `${CANDIDATE_PREFIX}${from}`);
  if (had?.tries === undefined || had.to !== note.to) return void (await writeNote(kv, from, note));
  if (had.tries < MERGE_TRIES) await writeNote(kv, from, { ...note, tries: had.tries });
}
/** A Merge put off, no try of it made: the next daily check covers the note, and it is tried then. */
const putOff = (kv: KvService, from: string, note: Note, now: number) =>
  writeNote(kv, from, { ...note, at: Math.max(now, note.at + 1), ...(note.tries === undefined ? {} : { tries: Math.min(note.tries, MERGE_TRIES - 1) }) });
/** The Merged Scenes whose items are not hidden yet: when last tried, and how often (no tries: the plugin stopped, or Ether was down, before one was made). */
const UNHIDDEN_KEY = "theporndb/merge/unhidden";
const unhidden = kvRecords<Record<string, Pick<Note, "at" | "tries">>>(isKeyed, () => ({}), { dropEmpty: true });
/** The notes, those left out at `now` not among them. */
async function readNotes(kv: KvService, now = Infinity): Promise<{ key: string; from: string; note: Note }[]> {
  const out = [];
  for (const key of await kv.list(CANDIDATE_PREFIX)) {
    const note = await noteKept.read(kv, key);
    if (note && !givenUp(note, now)) out.push({ key, from: key.slice(CANDIDATE_PREFIX.length), note });
  }
  return out;
}
/** A note the last daily check (or the run) covered: every held Scene that could share its twin was proposed after it was written. */
const covered = (note: Note, pass: Pass): boolean => note.at <= (pass.coveredTo ?? -1);

/** The run starts afresh: its pass and every note go (a note from before is no hint any more). */
async function resetPass(host: Host): Promise<void> {
  await host.kv.delete(PASS_KEY);
  for (const key of await host.kv.list(CANDIDATE_PREFIX)) await host.kv.delete(key);
}

// All of the Merge's own records are strict (`kv-records.ts`): what cannot be read stops the step, or
// leaves a Viewer where they are, and is tried again.
type LogKept = Omit<Log, "first">;
const logs = kvRecords<LogKept>((v) => v.v === 1 && typeof v.next === "number" && isKeyed(v.newest), () => ({ v: 1, next: 0, newest: {} }));
/** A log key's Merges, each at its number's place; null where a damaged key lost one. */
const logKeys = kvRecords<(Merge | null)[]>(Array.isArray, () => []);
const passes = kvRecords<Pass | null>((v) => v?.v === 1 && typeof v.phase === "string", () => null);

async function readLog(kv: Pick<KvService, "get" | "list">): Promise<Log> {
  const [log, first] = await Promise.all([logs.look(kv, LOG_KEY), kv.get(FIRST_KEY)]);
  const from = Number(first ?? 0) || 0;
  const kept = log.held === "damaged" ? await logFromItsKeys(kv) : log.value;
  // Never short of the first kept: with every log key gone, one put together again would begin at 0.
  return { ...kept, next: Math.max(kept.next, from), first: from };
}

/** A damaged log, from the keys that hold its Merges: begun again at 0, every Viewer would be past the next Merges. */
async function logFromItsKeys(kv: Pick<KvService, "get" | "list">): Promise<LogKept> {
  const log: LogKept = { v: 1, next: 0, newest: {} };
  for (const key of await kv.list(`${LOG_KEY}/`)) {
    const k = Number(key.slice(LOG_KEY.length + 1));
    const { value: merges, held } = await logKeys.look(kv, key);
    // A damaged key's Merges cannot be counted: it is taken as full, so no number is given twice.
    log.next = Math.max(log.next, k * LOG_KEY_HOLDS + (held === "damaged" ? LOG_KEY_HOLDS : merges.length));
    log.newest[k] = merges.at(-1)?.at ?? 0;
  }
  return log;
}

const readPass = (host: Host): Promise<Pass | null> => passes.read(host.kv, PASS_KEY);
const readTwins = (kv: KvService, k: number): Promise<Record<string, string[]>> => twinsKept.read(kv, twinKey(k));

/** How many Merges this Viewer's history has moved past; not a number, none (a Merge moved twice is moved once). */
const readViewer = async (kv: KvService, viewer: string): Promise<number> => Number((await kv.get(viewerKey(viewer))) ?? 0) || 0;

/** The Merges numbered from `from` up to `to` (not included), but those a damaged log key lost. */
async function mergesBetween(kv: KvService, from: number, to: number): Promise<Merge[]> {
  const out: Merge[] = [];
  for (let k = Math.floor(from / LOG_KEY_HOLDS); k * LOG_KEY_HOLDS < to; k++) {
    (await logKeys.read(kv, logKey(k))).forEach((m, i) => {
      const seq = k * LOG_KEY_HOLDS + i;
      if (m && seq >= from && seq < to) out.push(m);
    });
  }
  return out;
}

async function appendMerge(kv: KvService, merge: Merge): Promise<void> {
  const log = await readLog(kv);
  const k = Math.floor(log.next / LOG_KEY_HOLDS);
  // At its number's place, whatever the key holds: one short of it (damaged), or past it (its Merge
  // written, the log's own key not, and the Merge made again).
  await logKeys.change(kv, logKey(k), (had) => [...Array.from({ length: log.next % LOG_KEY_HOLDS }, (_, i) => had[i] ?? null), merge]);
  await logs.change(kv, LOG_KEY, () => ({ v: 1, next: log.next + 1, newest: { ...log.newest, [k]: merge.at } }));
}

/**
 * The stamp the adapter's hiding flag counts while Merged ThePornDB Scenes are kept hidden
 * (`local/missing.ts`): it changes with each Merge. None while nothing was ever Merged.
 */
export async function mergedThePornDBHidden(kv: KvService): Promise<string[]> {
  const log = await readLog(kv);
  return log.next > 0 ? [`${THEPORNDB_PREFIX}merged:${log.next}`] : [];
}

/** A Merge is logged this long after its step began, at most. */
const STEP_MS = 10 * 60_000;

/** The Merges made since then: the StashDB Scene each ThePornDB Scene was Merged into (a few from just before may be among them). */
export async function mergesSince(kv: KvService, since: number): Promise<Map<string, string>> {
  const log = await readLog(kv);
  const from = since - STEP_MS;
  const keys = Object.entries(log.newest).flatMap(([k, newest]) => (newest >= from ? [Number(k)] : []));
  if (keys.length === 0) return new Map();
  const merges = await mergesBetween(kv, Math.max(log.first, Math.min(...keys) * LOG_KEY_HOLDS), log.next);
  return new Map(merges.flatMap((m) => (m.at >= from ? [[m.from, m.to] as const] : [])));
}

/** Propose `to` as `from`'s twin; answers every held ThePornDB Scene proposed for `to`. */
async function propose(kv: KvService, from: string, to: string): Promise<string[]> {
  let froms: string[] = [];
  await twinsKept.change(kv, twinKey(twinKeyOf(to)), (twins) => {
    froms = twins[to] ?? [];
    if (froms.includes(from)) return null;
    froms = [...froms, from];
    return { ...twins, [to]: froms };
  });
  return froms;
}

/**
 * A run's first step: every proposal from before it goes but those of ThePornDB Scenes already
 * Merged, which keep a second one from being Merged into the same StashDB Scene. Damaged redirects
 * are mended from the proposals before any goes.
 */
async function dropOldProposals(host: Host): Promise<void> {
  const { kv } = host;
  await mendRedirects(host);
  await dropTitles(kv);
  const kept = await Promise.all(Array.from({ length: TWIN_KEYS }, (_, k) => readTwins(kv, k)));
  const merged = await mergedInto(kv, kept.flatMap((twins) => Object.values(twins).flat()));
  for (const [k, twins] of kept.entries()) {
    const still = Object.entries(twins).flatMap(([to, froms]) => {
      const done = froms.filter((from) => merged.has(from));
      return done.length > 0 ? [[to, done] as const] : [];
    });
    if (JSON.stringify(Object.fromEntries(still)) !== JSON.stringify(twins)) await kv.put(twinKey(k), JSON.stringify(Object.fromEntries(still)));
  }
}

/** Two Release lists as one, the StashDB Scene's first, each Release once. */
function joined(kept: Candidate[], moved: Candidate[]): Candidate[] {
  const key = (c: Candidate) => c.infoHash?.toLowerCase() ?? c.nzbRef ?? c.torrentRef ?? c.magnet ?? c.title;
  const seen = new Set(kept.map(key));
  return [...kept, ...moved.filter((c) => !seen.has(key(c)))];
}

/** A record of the ThePornDB Scene `from` as the StashDB Scene `to`'s; any other is left as it is. */
function movedRecord(r: LocalFileRecord, from: string, to: StashScene): LocalFileRecord {
  return r.sceneId === from ? { ...r, sceneId: to.id, matched: matchedScene(to) } : r;
}

/** Ether did not take the StashDB Scene of a Merge, while it writes others: nothing was moved. */
class TwinNotWritten extends Error {}

/**
 * Merge the held ThePornDB Scene `from` into the StashDB Scene `to` (`strictTwin`): the StashDB Scene
 * is written, the Local files and Releases move to it, the Merge is logged and noted, and the ThePornDB
 * Scene's item hidden last. Done again after a failure on the way, it finishes what is left. False when
 * nothing is held; throws `TwinNotWritten` when Ether does not take the StashDB Scene.
 */
export async function mergeIntoStashDB(host: Host, from: string, to: StashScene, now: number): Promise<boolean> {
  const held = await keptThePornDBItem(host, from);
  if (!held) return false;
  if (!(await mergedInto(host.kv, [from])).has(from)) {
    // A StashDB Scene the Owner's What to import leaves out is not written: the ThePornDB Scene stays as it is.
    const filters = await readFilters(host);
    if (!keepScene(to, filters)) return false;
    const files = new LocalFileStore(host.kv);
    const releases = new ReleaseStore(host);
    // Both Scenes' files and Releases will be its own.
    const here = async (either: Promise<Set<string>>) => new Set((await either).size > 0 ? [to.id] : []);
    const [local, available] = [await here(files.scenesWithFiles([from, to.id])), await here(releases.availability([from, to.id]))];
    if ((await writeScenes(host, [to], { filters, local, available })).length === 0) throw new TwinNotWritten("Ether did not save StashDB's Scene");
    for (const r of await files.inLibraryFor(from)) {
      const next = movedRecord(r, from, to);
      if (r.pairedWith) next.pairedWith = movedRecord(r.pairedWith, from, to);
      await files.put(next);
    }
    const moving = await releases.get(from);
    if (moving && moving.releases.length > 0) {
      await releases.update(to.id, (kept) => (kept.releases.length === 0 ? moving : { ...kept, releases: joined(kept.releases, moving.releases) }));
    }
    // What kept the ThePornDB Scene in the Catalogue keeps the StashDB Scene.
    await carryLookedUp(host.kv, from, to.id);
    // To be hidden, noted before it is Merged: stopped after that, the daily checks hide it (`hideAgain`).
    await unhidden.change(host.kv, UNHIDDEN_KEY, (all) => ({ ...all, [from]: { at: now } }));
    // Logged before it is noted (a Merge noted is not Merged again), and both before the item is hidden.
    await appendMerge(host.kv, { from, to: to.id, at: now });
    await noteMergedInto(host, from, to.id);
  }
  await hideMerged(host, held, now);
  return true;
}

/**
 * A Merged ThePornDB Scene's item hidden, if it is not yet (a failure after its Merge was noted). One
 * Ether does not hide while it writes others is noted with its tries, and left to the daily checks (`again`).
 */
async function hideMerged(host: Host, held: KindItemInput, now: number, again = false): Promise<void> {
  if (isHiddenFromLists(held) && !again) return;
  const had = (await unhidden.read(host.kv, UNHIDDEN_KEY))[held.id];
  if (had?.tries && !again) return;
  const why = isHiddenFromLists(held) ? null : await notTaken(host, hiddenFromLists(held));
  if (why === null) {
    await markHidden(host.kv, held.id);
    if (had) await noLongerUnhidden(host.kv, held.id);
    return;
  }
  const tries = (had?.tries ?? 0) + 1;
  await unhidden.change(host.kv, UNHIDDEN_KEY, (all) => ({ ...all, [held.id]: { at: now, tries } }));
  if (tries >= MERGE_TRIES) host.log?.(`The ThePornDB Scene ${held.id}, Merged into StashDB's, still shows beside it: ${why instanceof Error ? why.message : String(why)}`);
}

const noLongerUnhidden = (kv: KvService, id: string) => unhidden.change(kv, UNHIDDEN_KEY, ({ [id]: _hidden, ...rest }) => rest);

/** Before a daily check: the next Merged Scene not hidden, and not tried since the last one. Null when none is left. */
async function hideAgain(host: Host, now: number, pass: Pass): Promise<TaskStep | null> {
  const next = Object.entries(await unhidden.read(host.kv, UNHIDDEN_KEY)).find(([, e]) => !e.tries || (e.at <= (pass.checkedAt ?? 0) && !givenUp(e, now)));
  if (!next) return null;
  const [id] = next;
  // One noted and then not Merged, the plugin stopped between the two, still shows as it should.
  const item = (await mergedInto(host.kv, [id])).has(id) ? await keptThePornDBItem(host, id) : null;
  if (item) await hideMerged(host, item, now, true);
  else await noLongerUnhidden(host.kv, id);
  // The last one hidden: whether any ThePornDB Scene is left shown is asked again.
  if (Object.keys(await unhidden.read(host.kv, UNHIDDEN_KEY)).length === 0) await savePass(host, heldPass(pass, pass.merged));
  return { done: false, progress: "Merging ThePornDB Scenes StashDB holds: hiding again those Merged that still show." };
}

/**
 * A held ThePornDB Scene the sync fetched again: true when it is Merged (the sync leaves it); when it
 * has a strict twin, it is noted for the task to Merge (`CANDIDATE_PREFIX`), its only write but for
 * StashDB's failures (`holdsUnlessFailing`). Throws when StashDB cannot be asked (`stashDbRefused` tells the caller what to do).
 */
export async function noteStrictTwin(host: Host, scene: StashScene, now: number): Promise<boolean> {
  if ((await mergedInto(host.kv, [scene.id])).has(scene.id)) return true;
  const twin = strictTwin(scene, (await holdsUnlessFailing(host, [scene], now)).matches.get(scene.id));
  if (twin && scene.release_date) await noteTwin(host.kv, scene.id, { to: twin.id, at: now, day: scene.release_date });
  return false;
}

/** Ether's answer, or null when it failed (thrown at once or later). */
const asked = <T>(call: () => T | Promise<T>): Promise<T | null> => Promise.resolve().then(call).catch(() => null);
/** Whether Ether did it. */
const tried = (call: () => unknown): Promise<boolean> => Promise.resolve().then(call).then(() => true, () => false);

/**
 * Move one Viewer's history of these Merges into the StashDB Scenes: the plugin's records, and,
 * when `withEtherStores` (a request of theirs), Ether's plays, ratings, favourites and playlist
 * entries. Each Merge is moved once: the StashDB Scene's record notes it (`mergedFrom`) in the
 * write that moves it. False when Ether could not answer: tried again on their next request.
 */
async function moveFor(host: Host, viewer: string, merges: Merge[], withEtherStores: boolean): Promise<boolean> {
  const kinds = host.kinds;
  const ether = withEtherStores ? etherStateOf(host) : undefined;
  const shared = new Map<string, KindItemState>();
  if (ether) {
    try {
      for (const st of await ether.state([...new Set(merges.flatMap((m) => [m.from, m.to]))])) shared.set(st.id, st);
    } catch {
      return false;
    }
  }
  const state = new ViewerState(host.kv, viewer);
  const records = await state.records(merges.map((m) => m.from));
  // Each StashDB Scene's record is changed as it is when written (`amend` reads it just before), so
  // a play of it meanwhile is kept; the ThePornDB Scene's record is left as it is.
  const changes = new Map<string, (w: Watched) => Watched>();
  const rate = new Map<string, number>();
  for (const m of merges) {
    const { mergedFrom: _none, ...moved } = withEther(records[m.from] ?? {}, shared.get(m.from));
    if (Object.keys(moved).length === 0) continue;
    // Ether's state of the StashDB Scene counts once, with its first Merge here.
    const first = !changes.has(m.to);
    const earlier = changes.get(m.to) ?? ((w: Watched) => w);
    changes.set(m.to, (w) => {
      const before = earlier(w);
      if (before.mergedFrom?.includes(m.from)) return before;
      const kept = withEther(before, first ? shared.get(m.to) : undefined);
      const next: Watched = { ...mergeWatched(kept, moved), mergedFrom: [...(before.mergedFrom ?? []), m.from] };
      if (ether && kept.rating === undefined && next.rating !== undefined) rate.set(m.to, next.rating / 10);
      return next;
    });
  }
  await state.amend(changes);
  for (const m of merges) await moveVersion(host.kv, viewer, m.from, m.to);
  if (!ether || !kinds) return true;
  // Ether's own: a rating best-effort, as the fold's is; the plugin's record above stands either way.
  for (const [id, rating] of rate) await ether.rate(id, rating).catch(() => undefined);
  const starred = merges.filter((m) => shared.get(m.from)?.favorite);
  if (starred.length > 0 && kinds.favorite) {
    // The ThePornDB Scene stays a favourite until the StashDB Scene is one.
    if (await tried(() => kinds.favorite!(KIND, [...new Set(starred.map((m) => m.to))], true))) await tried(() => kinds.favorite!(KIND, starred.map((m) => m.from), false));
  }
  if (kinds.playlists && kinds.playlist && kinds.playlistUpdate) {
    // Added to, never taken from (see the top); a failure is tried again on the next request.
    const into = new Map(merges.map((m) => [m.from, m.to]));
    const lists = await asked(() => kinds.playlists!(KIND));
    if (!lists) return false;
    for (const listed of lists) {
      if (listed.smart || !(listed.items ?? []).some((id) => into.has(id))) continue;
      const list = await asked(() => kinds.playlist!(KIND, listed.id));
      if (!list) return false;
      const items = list.items ?? [];
      const add = [...new Set(items.flatMap((id) => (into.has(id) ? [into.get(id)!] : [])))].filter((id) => !items.includes(id));
      if (add.length === 0) continue;
      if (!(await tried(() => kinds.playlistUpdate!(KIND, list.id, { add })))) return false;
    }
  }
  return true;
}

/**
 * Move this Viewer's history of the ThePornDB Scenes Merged since their last request, at most
 * `PER_REQUEST` (the rest on their next ones). Called before answering each of their StashFlow
 * requests: one KV read when nothing was ever Merged. Two requests at once may both move the same
 * Merges: each is moved once (`moveFor`).
 */
export async function mergeThePornDBFor(host: Host, viewer: string, now = Date.now()): Promise<void> {
  const log = await readLog(host.kv);
  if (log.next === 0) return;
  const at = Math.max(await readViewer(host.kv, viewer), log.first);
  if (at >= log.next) return;
  const lease = await takeLease(host.kv, viewer, now);
  if (!lease) return;
  try {
    const to = Math.min(log.next, at + PER_REQUEST);
    if (await moveFor(host, viewer, await mergesBetween(host.kv, at, to), true)) await putMakingRoom(host.kv, viewerKey(viewer), String(to));
  } finally {
    if ((await Promise.resolve(host.kv.get(leaseKey(viewer))).catch(() => null)) === lease) await host.kv.delete(leaseKey(viewer));
  }
}

const leaseKey = (viewer: string) => `theporndb/merge/moving/${viewer}`;
/** How long a request's claim on moving a Viewer's Merges lasts, should it never let go. */
const LEASE_MS = 60_000;

/**
 * Claim the moving of this Viewer's Merges for this request, or null when another request of theirs
 * holds it (it moves them; this one answers without waiting). Written, then read back: of two
 * requests at once, the one whose claim was written last moves (KV has no compare-and-set, so two
 * claims read back each as their own can still both move; each Merge is then still moved once,
 * `mergedFrom`, and a playlist gets the StashDB Scene only when it is not there).
 */
async function takeLease(kv: KvService, viewer: string, now: number): Promise<string | null> {
  const held = await Promise.resolve(kv.get(leaseKey(viewer))).catch(() => null);
  if (held && Number(held.split("@")[1]) > now) return null;
  const mine = `${Math.random().toString(36).slice(2)}@${now + LEASE_MS}`;
  await kv.put(leaseKey(viewer), mine);
  return (await kv.get(leaseKey(viewer))) === mine ? mine : null;
}

/** When the oldest kept log key falls due to go, or null when none is kept. */
function expiryAt(log: Log): number | null {
  if (log.next <= log.first) return null;
  const newest = log.newest[String(Math.floor(log.first / LOG_KEY_HOLDS))];
  return newest === undefined ? 0 : newest + FOLD_MERGE_DAYS * DAY_MS;
}

/**
 * The oldest log key, all its Merges older than `FOLD_MERGE_DAYS`: Viewers who have not moved them
 * have the plugin's record merged alone (a job cannot reach Ether's stores), and the key goes. The
 * hidden items stay, with Ether's state of them. Answers how many Merges it held.
 */
async function expireOldest(host: Host, log: Log): Promise<number> {
  const k = Math.floor(log.first / LOG_KEY_HOLDS);
  const end = Math.min((k + 1) * LOG_KEY_HOLDS, log.next);
  // Read before any Viewer is moved past them: a read that fails leaves the key for the next step.
  const merges = await mergesBetween(host.kv, log.first, end);
  for (const viewer of await viewers(host.kv)) {
    const at = Math.max(await readViewer(host.kv, viewer), log.first);
    if (at >= end) continue;
    await moveFor(host, viewer, at === log.first ? merges : await mergesBetween(host.kv, at, end), false);
    await putMakingRoom(host.kv, viewerKey(viewer), String(end));
  }
  // Its own key only: the log is the Merges' (a log key still being filled stays: the next Merge is added to it).
  await putMakingRoom(host.kv, FIRST_KEY, String(end));
  if (end === (k + 1) * LOG_KEY_HOLDS) await logKeys.drop(host.kv, logKey(k));
  return merges.length;
}

/** The token and StashDB when the task may run: both keys, ThePornDB's card on, and a ThePornDB Scene held. */
async function bothKeysHolding(host: Host): Promise<{ key: string; stashdb: CatalogueSource } | null> {
  const key = await readThePornDBKey(host);
  if (!key || !(await thePornDBOn(host)) || !(await holdsThePornDBScenes(host))) return null;
  const stashdb = await stashDbBeside(host);
  return stashdb ? { key, stashdb } : null;
}

const scenes = (k: number) => `${n(k)} ThePornDB Scene${k === 1 ? "" : "s"}`;
const startedPass = (now: number): Pass => ({ v: 1, phase: "propose", merged: 0, startedAt: now });
const savePass = (host: Host, pass: Pass) => host.kv.put(PASS_KEY, JSON.stringify(pass));

/** Since when a Studio's having no StashDB one stands, in this run: from its start when the Owner asked for it, else a week, as any pairing. */
const noneSince = (pass: Pass): { noneSince?: number } => (pass.asksAgain && pass.startedAt !== undefined ? { noneSince: pass.startedAt } : {});

/** What the next read of held items found: the end, a held ThePornDB Scene not Merged, or only Merged ones so far. */
type Shown = { end: true } | { item: KindItemInput; cursor: string } | { cursor: string | undefined };

/** The next held ThePornDB item after `cursor` that is not Merged, reading `READS_A_STEP` at most; a Merged one still shown is hidden on the way. */
async function nextShown(host: Host, cursor: string | undefined, now: number): Promise<Shown> {
  let at = cursor;
  for (let i = 0; i < READS_A_STEP && !isLong(now); i++) {
    const held = (await kindsOf(host).items(KIND, at ?? THEPORNDB_PREFIX, 1)).items[0];
    if (!held?.id.startsWith(THEPORNDB_PREFIX)) return { end: true };
    if (!(await mergedInto(host.kv, [held.id])).has(held.id)) return { item: held, cursor: held.id };
    await hideMerged(host, held, now);
    at = held.id;
  }
  return { cursor: at };
}

/** How far the proposing is, "3,120 of about 6,485 ThePornDB Scenes checked, 41 found on StashDB."; without the numbers in a run that did not count them from its start. */
async function proposed(host: Host, { read, found }: Pick<Pass, "read" | "found">): Promise<string> {
  if (read === undefined) return "Checking ThePornDB's Scenes against StashDB.";
  const total = await heldThePornDBScenes(host).catch(() => undefined);
  const checked = total !== undefined && total >= read ? `${n(read)} of about ${scenes(total)}` : scenes(read);
  return `${checked} checked, ${n(found ?? 0)} found on StashDB.`;
}

/** A held Scene as ThePornDB has it now, null when it has none; or, when ThePornDB fails on it, "out" or the step that tries it again (`leaveOut`). */
async function fetchedAgain(host: Host, now: number, item: KindItemInput, key: string): Promise<StashScene | null | { step: "out" | TaskStep }> {
  const tpdb = thePornDBFor(host, key);
  const [list, uuid] = [listOfItem(item), thePornDBUuidOf(item.id)];
  try {
    return await thePornDBSceneIn(tpdb, list, uuid);
  } catch (caught) {
    const step = await leaveOut(host, "merge", { id: item.id, what: `the Scene "${item.title}"`, again: { ...titleAndDay(item) } }, caught, now, () => answersAnother(tpdb, list, uuid, now));
    if (step) return { step };
    throw caught;
  }
}

/** StashDB's answer on these Scenes (`stashDbHolds`), or the step that asks again when it fails on one's Studio or day alone: once left out, without it. */
async function holdsOr(host: Host, now: number, items: KindItemInput[], scenes: StashScene[], stashdb: CatalogueSource, how: HowAsked): Promise<{ holds: StashDbHolds } | { step: "out" | TaskStep }> {
  const got = await holdsByDay(host, scenes, now, stashdb, how, (s) => {
    const item = items.find((i) => i.id === s.id)!;
    return { title: item.title, again: { ...titleAndDay(item) } };
  });
  for (const { scene, why } of got.out) host.log?.(`The Merge goes on without the ThePornDB Scene ${scene.id}: StashDB fails on the Scenes of its Studio and day (${why instanceof Error ? why.message : String(why)})`);
  if (got.again) return { step: got.again.step };
  return got.out.length > 0 ? { step: "out" } : { holds: got.holds };
}

/** The step after some were left out: the same again, without them. */
const without = (step: "out" | TaskStep, progress: string): TaskStep => (step === "out" ? { done: false, progress } : step);

/** A held Scene's title (none when the item's is a stand-in) and day, for `mayBeTwin`. */
export function titleAndDay(item: KindItemInput): { title?: string; day?: string } {
  const { date, code } = (item.hints ?? {}) as HeldHints;
  return { ...(item.title && !standInTitle(item.title, code) ? { title: item.title } : {}), ...(date ? { day: date } : {}) };
}

/** How long a Scene ThePornDB fails on holds back others: a Merge may wait for it, not for good. */
const HOLDS_BACK_MS = 30 * DAY_MS;

/**
 * Whether a Scene left out may be this StashDB Scene's twin, as it is held: of its title or its day
 * (ThePornDB may have changed the other since, which could not be read), or with neither known; its
 * day alone not when it is of a Studio paired with others than the StashDB Scene's. Not once it has
 * failed for `HOLDS_BACK_MS`.
 */
function mayBeTwin(unread: Unread, to: StashScene, now: number): boolean {
  if (now - unread.since >= HOLDS_BACK_MS) return false;
  const { title, day } = (unread.again ?? {}) as { title?: string; day?: string };
  return (!title && !day) || (!!day && day === to.release_date && (!unread.studios || unread.studios.includes(to.studio?.id ?? ""))) || (!!title && sameTitle(title, to.title));
}

/** A Scene left out; where StashDB fails on its Studio's day, the StashDB Studios that one was last paired with. */
type Unread = LeftOut & { studios?: string[] };
async function withStudios(host: Host, left: LeftOut[]): Promise<Unread[]> {
  const paired = new Map<string, string[] | null>();
  for (const { group } of left) if (group && !paired.has(group)) paired.set(group, await rememberedStashDbStudios(host, group));
  return left.map((e) => ({ ...e, studios: (e.group && paired.get(e.group)) || undefined }));
}

/** The held Scenes ThePornDB fails on, of the run's and of the sync's, and those StashDB fails on: what they are now is not known. */
async function unreadScenes(host: Host): Promise<Unread[]> {
  const synced = (await leftOut(host.kv, "sync")).filter((e) => e.again?.uuid !== undefined && e.again.stream !== "performers");
  // The sync notes them by stream and UUID.
  return [...(await withStudios(host, await leftOut(host.kv, "merge"))), ...synced.map((e) => ({ ...e, id: thePornDbId(String(e.again!.uuid)) }))];
}

/** The Scenes left out of the run that started then: an older one was left out of an earlier run. */
const leftOutOfRun = async (host: Host, pass: Pass): Promise<LeftOut[]> => (await leftOut(host.kv, "merge")).filter((e) => e.at >= (pass.startedAt ?? 0));

/** Before a daily check: the next Scene left out and not tried since the last one is asked for again, its strict twin noted. Null when none is left. */
async function retryLeftOut(host: Host, now: number, pass: Pass, keys: { key: string; stashdb: CatalogueSource }): Promise<TaskStep | null> {
  const next = (await leftOut(host.kv, "merge")).find((e) => e.at <= (pass.checkedAt ?? 0));
  if (!next) return null;
  const item = (await mergedInto(host.kv, [next.id])).has(next.id) ? null : await keptThePornDBItem(host, next.id);
  const step = item ? await askAgain(host, now, pass, item, keys) : await noLongerLeftOut(host.kv, "merge", next.id);
  // ThePornDB is down, or rejects the token: the check, which asks only StashDB, goes on without its answer.
  if (step === "down") return null;
  return step && step !== "out" ? step : { done: false, progress: ASKING_AGAIN, continueInMs: await untilNextTurn(host.kv) };
}

/**
 * A held Scene asked about again at both sources, which pairs its Studio anew, and its strict twin
 * noted. Answers "out" when one fails on it still, "down" when ThePornDB answers nothing or rejects the
 * token (its pace or a cooldown is thrown on, to be waited for), or the step that asks again.
 */
async function askAgain(host: Host, now: number, pass: Pass, item: KindItemInput, keys: { key: string; stashdb: CatalogueSource }): Promise<TaskStep | "out" | "down" | void> {
  let scene: Awaited<ReturnType<typeof fetchedAgain>>;
  try {
    scene = await fetchedAgain(host, now, item, keys.key);
  } catch (caught) {
    if (caught instanceof ThePornDBError && (thePornDBKeyRejected(caught) || thePornDBRefused(caught, "") === null)) return "down";
    throw caught;
  }
  if (scene && "step" in scene) return scene.step;
  if (scene) {
    const answer = await holdsOr(host, now, [item], [scene], keys.stashdb, {});
    if ("step" in answer) return answer.step;
    const twin = strictTwin(scene, answer.holds.matches.get(scene.id));
    if (twin && scene.release_date) await noteTwin(host.kv, scene.id, { to: twin.id, at: now, day: scene.release_date });
    // Its item may be old: the next run asks about it.
    await askedAboutOutdated(host.kv, runOf(pass), item, scene);
  }
  await noLongerLeftOut(host.kv, "merge", item.id);
}

const ASKING_AGAIN = "Merging ThePornDB Scenes StashDB holds: asking again for those a source failed on.";

/** Whether a StashDB Scene could be the strict twin of a held Scene of this Studio and day, whatever else the item says. */
const ofItsStudioAndDay = (held: StashScene, stash: StashScene, stashStudioId: string): boolean =>
  !stash.deleted && stash.studio?.id === stashStudioId && stash.release_date === held.release_date && stash.performers.length > 0;

/** Which of these held Scenes ThePornDB must be asked about, and which wait for one of those to pair their Studio; the others could have no twin, or are left out of the run. */
async function whomToAsk(host: Host, items: KindItemInput[], now: number, pass: Pass, stashdb: CatalogueSource): Promise<{ ask: string[]; wait: string[] } | { step: "out" | TaskStep }> {
  const out = new Set((await leftOutOfRun(host, pass)).map((e) => e.id));
  const outdated = await outdatedScenes(host.kv);
  const ask: string[] = [];
  const wait: string[] = [];
  const paired: StashScene[] = [];
  const unpaired = new Map<string, boolean>();
  for (const item of items) {
    if (out.has(item.id)) continue;
    const scene = heldSceneOf(item);
    if (!scene || sourceOfId(scene.studio!.id) !== "theporndb" || outdated[item.id] !== undefined) {
      ask.push(item.id);
      continue;
    }
    const studio = scene.studio!.id;
    const first = !unpaired.has(studio);
    if (first) unpaired.set(studio, (await freshStashDbStudios(host, studio, now, noneSince(pass).noneSince)) === null);
    if (!unpaired.get(studio)) paired.push(scene);
    else (first ? ask : wait).push(item.id);
  }
  const answer = await holdsOr(host, now, items, paired, stashdb, { freshPairingsOnly: true, countsAsMatch: ofItsStudioAndDay });
  if ("step" in answer) return answer;
  const maybe = answer.holds.scenes;
  return { ask: [...ask, ...paired.flatMap((s) => (maybe.has(s.id) ? [s.id] : []))], wait };
}

/** Propose: the next held Scenes read back, or one of those that may have a twin asked of ThePornDB. */
async function proposeStep(host: Host, now: number, pass: Pass, keys: { key: string; stashdb: CatalogueSource }): Promise<TaskStep> {
  if (pass.page) return pass.page.ask.length > 0 ? await askStep(host, now, pass, pass.page, keys) : await readAgainStep(host, now, pass, pass.page.wait, keys);
  if (pass.cursor === undefined) await dropOldProposals(host);
  // Counted from the run's first Scene, or not at all.
  const so = pass.cursor === undefined ? { read: 0, found: 0 } : { read: pass.read, found: pass.found };
  const { items } = await kindsOf(host).items(KIND, pass.cursor ?? THEPORNDB_PREFIX, PROPOSE_READS);
  const ours = items.filter((i) => i.id.startsWith(THEPORNDB_PREFIX));
  if (ours.length === 0) {
    await savePass(host, { ...pass, phase: "look", cursor: undefined, read: undefined, found: undefined, look: { asked: (await leftOutOfRun(host, pass)).map((e) => e.id) } });
    return { done: false, progress: LOOKING };
  }
  const merged = await mergedInto(host.kv, ours.map((i) => i.id));
  // Those not reached in time are hidden as the run ends (`nextShown`).
  for (const item of ours) if (merged.has(item.id.toLowerCase()) && !isLong(now)) await hideMerged(host, item, now);
  const shown = ours.filter((i) => !merged.has(i.id.toLowerCase()));
  const page = await whomToAsk(host, shown, now, pass, keys.stashdb);
  if ("step" in page) return without(page.step, await proposed(host, so));
  return await savePage(host, { ...pass, ...so, cursor: ours.at(-1)!.id }, shown.length, page);
}

/** Propose: the Scenes that waited for their Studio's pairing, read back again; each time at least one a Studio is asked about, so they come to an end. */
async function readAgainStep(host: Host, now: number, pass: Pass, wait: string[], keys: { stashdb: CatalogueSource }): Promise<TaskStep> {
  const items: KindItemInput[] = [];
  for (const id of wait) {
    const item = await keptThePornDBItem(host, id);
    if (item) items.push(item);
  }
  const page = await whomToAsk(host, items, now, pass, keys.stashdb);
  if ("step" in page) return without(page.step, await proposed(host, pass));
  return await savePage(host, pass, wait.length, page);
}

/** Held Scenes read back, `of` them: those neither to be asked about nor waiting are checked. */
async function savePage(host: Host, pass: Pass, of: number, page: { ask: string[]; wait: string[] }): Promise<TaskStep> {
  const left = page.ask.length + page.wait.length;
  const { page: _read, ...rest } = pass;
  const next: Pass = { ...rest, ...(pass.read === undefined ? {} : { read: pass.read + of - left }), ...(left > 0 ? { page } : {}) };
  await savePass(host, next);
  return { done: false, progress: await proposed(host, next), continueInMs: await untilNextTurn(host.kv) };
}

/** Propose and look: one held Scene fetched again from ThePornDB, and its strict twin proposed. */
async function askStep(host: Host, now: number, pass: Pass, page: { ask: string[]; wait: string[] }, keys: { key: string; stashdb: CatalogueSource }): Promise<TaskStep> {
  const [id, ...ask] = page.ask;
  const item = await keptThePornDBItem(host, id!);
  const answer = item ? await fetchedAgain(host, now, item, keys.key) : null;
  const asked = answer !== null && !("step" in answer) ? await holdsOr(host, now, [item!], [answer], keys.stashdb, noneSince(pass)) : null;
  const failing = asked && "step" in asked ? asked : answer !== null && "step" in answer ? answer : null;
  if (failing && failing.step !== "out") return failing.step;
  // One left out has no twin as far as the run can tell, and nothing it may be is Merged into (`mergeStep`).
  const scene = failing ? null : (answer as StashScene | null);
  if (!failing) await noLongerLeftOut(host.kv, "merge", id!);
  const twin = scene && asked && "holds" in asked ? strictTwin(scene, asked.holds.matches.get(scene.id)) : null;
  if (item && twin) {
    await noteTitles(host.kv, new Map([[twin.id, titleMark(twin.title)]]));
    await propose(host.kv, item.id, twin.id);
  }
  // After its proposal: a step stopped between the two asks again.
  if (item) await askedAboutOutdated(host.kv, runOf(pass), item, scene);
  else await forgetOutdated(host.kv, [id!]);
  const { page: _asked, ...rest } = pass;
  const next: Pass = {
    ...rest,
    ...(pass.read === undefined ? {} : { read: pass.read + 1, found: (pass.found ?? 0) + (twin ? 1 : 0) }),
    ...(pass.look ? { look: { ...pass.look, asked: [...pass.look.asked, id!], ...(twin ? { found: true as const } : {}) } } : {}),
    ...(ask.length + page.wait.length > 0 ? { page: { ask, wait: page.wait } } : {}),
  };
  await savePass(host, next);
  return { done: false, progress: pass.look ? LOOKING : await proposed(host, next), continueInMs: await untilNextTurn(host.kv) };
}

const LOOKING = "Looking for other ThePornDB Scenes of those found on StashDB, before any is Merged.";
/** The run, as the out-of-date Scenes it asked about are noted (`outdated.ts`); one begun before runs kept their start is 1. */
const runOf = (pass: Pass): number => pass.startedAt ?? 1;

const titlesKept = kvRecords<Record<string, number>>(isKeyed, () => ({}));
/** A title as the strict rule compares it (`plain`), in a few bytes: two titles of one mark cost a request, never a Merge. No title is 0. */
const titleMark = (title: string | null | undefined): number => (plain(title) === "" ? 0 : fnv1a(plain(title)) || 1);
async function noteTitles(kv: KvService, marks: Map<string, number>): Promise<void> {
  const byKey = new Map<string, [string, number][]>();
  for (const [to, mark] of marks) {
    const key = `${TITLES_PREFIX}${twinKeyOf(to)}`;
    byKey.set(key, [...(byKey.get(key) ?? []), [to, mark]]);
  }
  for (const [key, here] of byKey) await titlesKept.change(kv, key, (had) => (here.every(([to, mark]) => had[to] === mark) ? null : { ...had, ...Object.fromEntries(here) }));
}
async function dropTitles(kv: KvService): Promise<void> {
  for (const key of await kv.list(TITLES_PREFIX)) await kv.delete(key);
}

/**
 * Look: before anything is Merged, the held Scenes that may be another of a twin found but whose items
 * did not say so are asked about: those noted out of date (`outdated.ts`), whenever they were noted, and
 * those ThePornDB failed on (before the run: it does not ask again about one it left out itself), then
 * every one with the title of a twin one Scene alone is proposed for, whatever its item's Studio or
 * day. One found to have a twin of its own brings another title, so the held Scenes are read again,
 * until a reading finds none.
 */
async function lookStep(host: Host, now: number, pass: Pass, keys: { key: string; stashdb: CatalogueSource }): Promise<TaskStep> {
  if (pass.page) return await askStep(host, now, pass, pass.page, keys);
  const looking = async (next: Pass): Promise<TaskStep> => {
    await savePass(host, next);
    return { done: false, progress: LOOKING, continueInMs: await untilNextTurn(host.kv) };
  };
  const { kv } = host;
  const noted = Object.entries(await outdatedScenes(kv)).flatMap(([id, run]) => (run === runOf(pass) ? [] : [id]));
  const failedOn = (await unreadScenes(host)).map((e) => e.id).filter((id) => !pass.look?.asked.includes(id));
  const old = [...new Set([...noted, ...failedOn])];
  if (old.length > 0) {
    const merged = await mergedInto(kv, old);
    await forgetOutdated(kv, [...merged.keys()]);
    const ask = old.filter((id) => !merged.has(id)).slice(0, PROPOSE_READS);
    if (ask.length > 0) return await looking({ ...pass, page: { ask, wait: [] } });
  }
  const every = Array.from({ length: TWIN_KEYS }, (_, k) => k);
  const twins = Object.assign({}, ...(await Promise.all(every.map((k) => readTwins(kv, k))))) as Record<string, string[]>;
  const titles = Object.assign({}, ...(await Promise.all(every.map((k) => titlesKept.read(kv, `${TITLES_PREFIX}${k}`))))) as Record<string, number>;
  // A twin Merged already gets no other Scene: `mergeStep` passes it over.
  const mergedAlready = await mergedInto(kv, Object.values(twins).flat());
  const alone = Object.keys(twins).filter((to) => twins[to]!.length === 1 && !mergedAlready.has(twins[to]![0]!));
  // Proposed before this run kept titles.
  const untitled = alone.filter((to) => titles[to] === undefined).slice(0, PROPOSE_READS);
  if (untitled.length > 0) {
    const marks = new Map<string, number>();
    const { failed } = await askTogether(untitled, (to) => keys.stashdb.scene(to), (to, scene) => void marks.set(to, titleMark(scene?.title)));
    if (failed) {
      // One StashDB fails on has its proposer's title, near enough: the strict rule found the two agree.
      const to = untitled.find((id) => !marks.has(id))!;
      if (!(await failsAlone(failed.reason, keys.stashdb, to, Object.keys(twins), now))) {
        await noteTitles(kv, marks);
        throw failed.reason;
      }
      marks.set(to, titleMark((await keptThePornDBItem(host, twins[to]![0]!))?.title));
    }
    await noteTitles(kv, marks);
    return await looking(pass);
  }
  const page = await kindsOf(host).items(KIND, pass.cursor ?? THEPORNDB_PREFIX, LOOK_READS);
  const ours = page.items.filter((i) => i.id.startsWith(THEPORNDB_PREFIX));
  if (ours.length > 0) {
    const marks = new Set(alone.map((to) => titles[to]!).filter((mark) => mark !== 0));
    const known = new Set([...Object.values(twins).flat(), ...(pass.look?.asked ?? [])]);
    const same = ours.flatMap((i) => (!known.has(i.id) && marks.has(titleMark(i.title)) ? [i.id] : []));
    const merged = await mergedInto(kv, same);
    const ask = same.filter((id) => !merged.has(id));
    return await looking({ ...pass, cursor: ours.at(-1)!.id, ...(ask.length > 0 ? { page: { ask, wait: [] } } : {}) });
  }
  if (pass.look?.found) return await looking({ ...pass, cursor: undefined, look: { asked: pass.look.asked } });
  await dropTitles(kv);
  await savePass(host, { ...pass, phase: "merge", cursor: undefined, twins: 0, look: undefined });
  return { done: false, progress: "Every ThePornDB Scene checked. Merging those found on StashDB next." };
}

/** Whether StashDB fails on this Scene alone: it answers for another of these, a different one as time passes, since it may fail on that one too; with one other at most, also for one it does not have. */
async function failsAlone(caught: unknown, stashdb: CatalogueSource, id: string, twins: string[], now: number): Promise<boolean> {
  if (!STASHDB_FAILING.failedOnIt(caught)) return false;
  const others = twins.filter((to) => to !== id);
  if (others.length < 2) others.push(NO_ID);
  return stashdb.scene(others[Math.floor(now / 60_000) % others.length]!).then(() => true, () => false);
}

/**
 * Makes the Merge of `from` into `to` as `merge` does, whether it was made; "noted" when it cannot be
 * made for that one twin (see the top): one more try is noted, for a later daily check, and the last
 * said in the log. `twins`: other StashDB Scenes proposed. Any other failure is thrown on.
 */
async function orNoted(host: Host, now: number, { from, to }: { from: string; to: string }, twins: string[], stashdb: CatalogueSource, merge: () => Promise<boolean | "noted">): Promise<boolean | "noted"> {
  try {
    return await merge();
  } catch (caught) {
    if (!(caught instanceof TwinNotWritten) && !(await failsAlone(caught, stashdb, to, twins, now))) throw caught;
    const had = await noteKept.read(host.kv, `${CANDIDATE_PREFIX}${from}`);
    const tries = (had?.to === to ? (had.tries ?? 0) : 0) + 1;
    const item = await keptThePornDBItem(host, from);
    // Later than the note it follows, which a daily check covered: this one waits for the next.
    await writeNote(host.kv, from, { to, at: Math.max(now, (had?.at ?? 0) + 1), day: (item && titleAndDay(item).day) ?? had?.day ?? "", tries });
    if (tries >= MERGE_TRIES) host.log?.(`Left the ThePornDB Scene ${from} beside StashDB's ${to}, which it could not be Merged into: ${caught instanceof Error ? caught.message : String(caught)}`);
    return "noted";
  }
}

/** Merge: the StashDB Scenes proposed by exactly one held Scene, a few a step. */
async function mergeStep(host: Host, now: number, pass: Pass, keys: { key: string; stashdb: CatalogueSource }): Promise<TaskStep> {
  let k = pass.twins ?? 0;
  let after = pass.cursor;
  let merged = pass.merged;
  const progressOf = (n: number) => `Merging ThePornDB Scenes StashDB holds: ${scenes(n)} Merged so far.`;
  const unread = await withStudios(host, await leftOutOfRun(host, pass));
  for (let made = 0; made < MERGES_A_STEP && k < TWIN_KEYS; ) {
    const twins = await readTwins(host.kv, k);
    const next = Object.keys(twins).sort().find((to) => after === undefined || to > after);
    if (next === undefined) {
      k++;
      after = undefined;
      continue;
    }
    after = next;
    const froms = twins[next]!;
    if (froms.length !== 1 || (await mergedInto(host.kv, froms)).size > 0) continue;
    made++;
    const from = froms[0]!;
    const done = await orNoted(host, now, { from, to: next }, Object.keys(twins), keys.stashdb, async () => {
      const to = await keys.stashdb.scene(next);
      // One the run could not read may be its twin too: noted for the next daily check, not Merged.
      if (to?.release_date && unread.some((e) => mayBeTwin(e, to, now))) {
        await noteTwin(host.kv, from, { to: to.id, at: now, day: to.release_date });
        return false;
      }
      return to !== null && !to.deleted && (await mergeIntoStashDB(host, from, to, now));
    });
    if (done === true) merged++;
    // Kept at once: a failure further on never has this one tried again. One not written or hidden in time took much of the step's time.
    await savePass(host, { ...pass, twins: k, cursor: after, merged });
    if (done === "noted" || isLong(now)) return { done: false, progress: progressOf(merged) };
  }
  if (k >= TWIN_KEYS) await savePass(host, heldPass(pass, merged));
  else await savePass(host, { ...pass, twins: k, cursor: after, merged });
  return { done: false, progress: progressOf(merged) };
}

/** Every noted twin proposed, each twin key written once; answers the twins proposed, by the StashDB Scene's id. */
async function proposeEvery(kv: KvService, notes: { from: string; to: string }[]): Promise<Map<string, string[]>> {
  const byKey = new Map<number, { from: string; to: string }[]>();
  for (const note of notes) byKey.set(twinKeyOf(note.to), [...(byKey.get(twinKeyOf(note.to)) ?? []), note]);
  const out = new Map<string, string[]>();
  for (const [k, here] of byKey) {
    await twinsKept.change(kv, twinKey(k), (twins) => {
      let changed = false;
      for (const { from, to } of here) {
        const froms = twins[to] ?? [];
        if (!froms.includes(from)) {
          twins[to] = [...froms, from];
          changed = true;
        }
      }
      for (const { to } of here) out.set(to, twins[to]!);
      return changed ? twins : null;
    });
  }
  return out;
}

/**
 * The StashDB Scene a held ThePornDB Scene is surely, asked of StashDB now from its item
 * (`dailyCheckTwin`), or null: a note is checked again just before its Merge.
 */
async function twinNow(host: Host, from: string, now: number, stashdb: CatalogueSource): Promise<StashScene | null> {
  const item = await keptThePornDBItem(host, from);
  const scene = item ? heldSceneOf(item) : null;
  if (!scene) return null;
  return dailyCheckTwin(scene, await stashDbHolds(host, [scene], now, stashdb, { freshPairingsOnly: true, countsAsMatch: mayMatch }));
}

/** Whether a held Scene's Studio was not paired within the week, so nothing can be told of its twin from its item. */
async function pairingLapsed(host: Host, item: KindItemInput, now: number): Promise<boolean> {
  const scene = heldSceneOf(item);
  return !!scene && sourceOfId(scene.studio!.id) === "theporndb" && (await freshStashDbStudios(host, scene.studio!.id, now)) === null;
}

/**
 * After the run: the held Scenes noted (by ThePornDB's sync or the daily check) that the last daily
 * check covered (`covered`); later notes wait for the next. Every one is proposed first, then a few
 * are Merged, each only when StashDB still says it is surely its twin (`twinNow`), it is that
 * twin's one proposer, and no Scene ThePornDB fails on may be another (`mayBeTwin`). One whose Studio's
 * pairing is over a week old is paired anew by a request to ThePornDB, and waits for the next daily check.
 */
async function noticedStep(host: Host, now: number, pass: Pass, keys: { key: string; stashdb: CatalogueSource }): Promise<TaskStep> {
  const notes = (await readNotes(host.kv, now)).filter((n) => covered(n.note, pass));
  if (notes.length === 0) return { done: true, progress: "Nothing to Merge into StashDB's Scenes." };
  const done = await mergedInto(host.kv, notes.map((n) => n.from));
  const open = notes.flatMap((n) => (!done.has(n.from) ? [{ from: n.from, to: n.note.to }] : []));
  const proposed = await proposeEvery(host.kv, open);
  const unread = await unreadScenes(host);
  let merged = 0;
  for (const [i, { key, from, note }] of notes.slice(0, MERGES_A_STEP).entries()) {
    if (isLong(now)) break;
    if (!done.has(from) && proposed.get(note.to)?.length === 1) {
      const item = await keptThePornDBItem(host, from);
      if (item && (await pairingLapsed(host, item, now))) {
        // It asks ThePornDB: a step of its own, so that waiting for its turn holds no Merge made.
        if (i > 0) break;
        const step = await askAgain(host, now, pass, item, keys);
        if (step && step !== "out" && step !== "down") return step;
        // No Studio to pair it by any more: no twin can be told for it. Else the last daily check passed its Studio over; the next does not.
        if (!step && (await pairingLapsed(host, item, now))) await host.kv.delete(key);
        else await putOff(host.kv, from, (await noteKept.read(host.kv, key)) ?? note, now);
        return { done: false, progress: ASKING_AGAIN, continueInMs: await untilNextTurn(host.kv) };
      }
      const made = await orNoted(host, now, { from, to: note.to }, [...proposed.keys()], keys.stashdb, async () => {
        const twin = await keys.stashdb.scene(note.to);
        // One ThePornDB fails on may be its twin too: noted anew, for the next daily check.
        if (twin && unread.some((e) => mayBeTwin(e, twin, now))) {
          await putOff(host.kv, from, note, now);
          return "noted";
        }
        return twin !== null && !twin.deleted && (await twinNow(host, from, now, keys.stashdb))?.id === note.to && (await mergeIntoStashDB(host, from, twin, now));
      });
      if (made === "noted") continue;
      if (made) merged++;
    }
    await host.kv.delete(key);
  }
  // A Merge made: whether any ThePornDB Scene is left shown is asked again.
  if (merged > 0) await savePass(host, heldPass(pass, pass.merged + merged));
  return { done: false, progress: `Merging ThePornDB Scenes StashDB holds: ${scenes(merged)} Merged.` };
}

/** The run's last phase, from `pass`: its daily check's time kept, so a Merge does not bring the check forward. */
const heldPass = (pass: Pass, merged: number): Pass => {
  const { startedAt, checkedAt, coveredTo } = pass;
  return JSON.parse(JSON.stringify({ v: 1, phase: "held", merged, startedAt, checkedAt, coveredTo })) as Pass;
};

/** The daily check is under way, or a day has passed since the last one ended. */
const checkDue = (pass: Pass, now: number): boolean => pass.checking !== undefined || now - (pass.checkedAt ?? 0) >= DAY_MS;

/** The hints a Scene's item carries (`sceneToItem`) that the daily check reads. */
interface HeldHints {
  date?: string | null;
  code?: string | null;
  performerNames?: string[];
  stash?: { studio?: { id: string; name: string } | null; performers?: { id: string; name: string }[] };
}

/**
 * A held ThePornDB Scene as its item has it, for `stashDbHolds`: its Studio, date, title and
 * Performers' names (every name the item keeps, under its first Performer: only the set is
 * compared). Null when it has no Studio or date; no title when the item's is a stand-in.
 */
export function heldSceneOf(item: KindItemInput): StashScene | null {
  const hints = (item.hints ?? {}) as HeldHints;
  const studio = hints.stash?.studio;
  if (!studio || !hints.date) return null;
  const people = hints.stash?.performers ?? [];
  const names = [...new Set([...people.map((p) => p.name), ...(hints.performerNames ?? [])])];
  const performers = people.map((p, i) => ({ as: null, performer: { id: p.id, name: p.name, disambiguation: null, gender: null, deleted: false, merged_into_id: null, aliases: i === 0 ? names : [] } }));
  const title = standInTitle(item.title, hints.code) ? null : item.title;
  return {
    id: item.id, title, details: null, release_date: hints.date, production_date: null, duration: null, code: hints.code ?? null, director: null,
    deleted: false, created: "", updated: "", urls: [], studio: { id: studio.id, name: studio.name, parent: null }, performers, tags: [], images: [],
  };
}

/**
 * A StashDB Scene the daily check counts as a Match of a held Scene read from its item: a Match
 * (`stashDbSceneMatches`), or any other of the paired Studio that day naming Performers, which
 * might be one through a name the item does not keep.
 */
const mayMatch = (held: StashScene, stash: StashScene, stashStudioId: string): boolean =>
  stashDbSceneMatches(held, stash, stashStudioId) || (!stash.deleted && stash.studio?.id === stashStudioId && stash.release_date === held.release_date && stash.performers.length > 0);

/** The StashDB Scene a held Scene read from its item is surely (`strictTwin` of its may-Matches, and a Match), or null. */
function dailyCheckTwin(scene: StashScene, holds: StashDbHolds): StashScene | null {
  const twin = strictTwin(scene, holds.matches.get(scene.id));
  return twin && (holds.studios.get(scene.studio!.id) ?? []).some((id) => stashDbSceneMatches(scene, twin, id)) ? twin : null;
}

/**
 * The StashDB Scenes a held Scene read from its item is proposed for: every may-Match with its
 * title and Performers on both sides, so every StashDB Scene `strictTwin` could give it is among
 * them, whatever names the item lacks (more proposers only stop Merges).
 */
const proposedFor = (scene: StashScene, holds: StashDbHolds): StashScene[] =>
  scene.performers.length === 0 ? [] : (holds.matches.get(scene.id) ?? []).filter((t) => t.performers.length > 0 && sameTitle(scene.title, t.title));

/**
 * One step of the daily check: the next held ThePornDB Scenes read back, those released within
 * `DAILY_CHECK_DAYS` days or on a day a note covered by it names, not Merged, asked of StashDB:
 * each proposed for every twin it may have (`proposedFor`), and each with a strict twin noted.
 */
async function dailyCheckStep(host: Host, now: number, pass: Pass, keys: { stashdb: CatalogueSource }): Promise<TaskStep> {
  let checking = pass.checking;
  if (!checking) {
    await mendRedirects(host);
    // Of those left out too: one is tried again between two checks, and the last must have covered it.
    const days = [...new Set((await readNotes(host.kv)).flatMap((n) => (n.note.at < now ? [n.note.day] : [])))];
    checking = { startedAt: now, cursor: THEPORNDB_PREFIX, days };
  }
  const since = new Date(checking.startedAt - DAILY_CHECK_DAYS * DAY_MS).toISOString().slice(0, 10);
  const page = await kindsOf(host).items(KIND, checking.cursor, DAILY_CHECK_READS);
  const ours = page.items.filter((i) => i.id.startsWith(THEPORNDB_PREFIX));
  let end = ours.length < page.items.length || page.items.length < DAILY_CHECK_READS || !page.nextCursor;
  const asked: StashScene[] = [];
  let last = checking.cursor;
  for (const item of ours) {
    const scene = heldSceneOf(item);
    if (scene && (scene.release_date! >= since || checking.days.includes(scene.release_date!))) {
      if (asked.length === DAILY_CHECK_ASKS) {
        end = false;
        break;
      }
      asked.push(scene);
    }
    last = item.id;
  }
  const merged = await mergedInto(host.kv, asked.map((s) => s.id));
  // Left out of this check already: covered by none (`mayBeTwin`), and asked about by the next.
  const out = new Set((await leftOut(host.kv, "merge")).filter((e) => e.at >= checking!.startedAt).map((e) => e.id));
  const asking = asked.filter((s) => !merged.has(s.id) && !out.has(s.id));
  const answer = await holdsOr(host, now, ours, asking, keys.stashdb, { freshPairingsOnly: true, countsAsMatch: mayMatch });
  if ("step" in answer) {
    await savePass(host, { ...pass, checking });
    return without(answer.step, `Checking the held ThePornDB Scenes of the last ${DAILY_CHECK_DAYS} days against StashDB.`);
  }
  const { holds } = answer;
  await proposeEvery(host.kv, asking.flatMap((s) => proposedFor(s, holds).map((t) => ({ from: s.id, to: t.id }))));
  for (const scene of asking) {
    const twin = dailyCheckTwin(scene, holds);
    if (twin) await noteTwin(host.kv, scene.id, { to: twin.id, at: checking.startedAt, day: scene.release_date! });
  }
  if (end) {
    const { checking: _done, ...rest } = pass;
    await savePass(host, { ...rest, checkedAt: now, coveredTo: checking.startedAt });
    return { done: false, progress: `Checked the held ThePornDB Scenes of the last ${DAILY_CHECK_DAYS} days against StashDB.` };
  }
  await savePass(host, { ...pass, checking: { ...checking, cursor: last } });
  return { done: false, progress: `Checking the held ThePornDB Scenes of the last ${DAILY_CHECK_DAYS} days against StashDB.` };
}

/** Held: whether any ThePornDB Scene is left shown; none, and `HELD_KEY` goes, which stops ThePornDB's sync. */
async function heldStep(host: Host, pass: Pass, now: number): Promise<TaskStep> {
  const shown = await nextShown(host, pass.cursor, now);
  if (!("end" in shown) && !("item" in shown)) {
    await savePass(host, { ...pass, cursor: shown.cursor });
    return { done: false, progress: `Merging ThePornDB Scenes StashDB holds: ${scenes(pass.merged)} Merged.` };
  }
  if ("end" in shown && Object.keys(await unhidden.read(host.kv, UNHIDDEN_KEY)).length === 0) await host.kv.delete(HELD_KEY);
  // The run asked about every held Scene whose item, note or title said it could have a twin: it counts
  // as the day's check, and covers the notes before it unless ThePornDB failed on one of them.
  const readAll = (await leftOutOfRun(host, pass)).length === 0;
  await savePass(host, { ...heldPass(pass, pass.merged), done: true, checkedAt: pass.checkedAt ?? now, coveredTo: pass.coveredTo ?? (readAll ? (pass.startedAt ?? now) : -1) });
  return { done: true, progress: `Merged ${scenes(pass.merged)} into StashDB's.` };
}

/** One step of the task, never beside a step of ThePornDB's sync or of the removal of untouched Scenes (`turns.ts`). */
export async function thePornDBMergeStep(host: Host, now: number): Promise<TaskStep> {
  if (!(await takeTurn(host, "merge", now))) return { done: false, progress: "Merging ThePornDB Scenes StashDB holds: waiting for ThePornDB's sync or the removal of untouched Scenes.", continueInMs: TURN_WAIT_MS };
  try {
    return await mergeTaskStep(host, now);
  } finally {
    await endTurn(host, "merge");
  }
}

/** A log key due to go first, else the run, else what the sync noted. */
async function mergeTaskStep(host: Host, now: number): Promise<TaskStep> {
  const log = await readLog(host.kv);
  const due = expiryAt(log);
  if (due !== null && due <= now) {
    const gone = await expireOldest(host, log);
    return { done: false, progress: `Moved the Watch history of ${scenes(gone)} Merged ${FOLD_MERGE_DAYS} days ago for Viewers who did not come back.` };
  }
  await afreshIfKeyCameBack(host);
  const keys = await bothKeysHolding(host);
  if (!keys) return { done: true, progress: "Nothing to Merge into StashDB's Scenes." };
  let pass = await readPass(host);
  if (!pass) {
    // Kept at once: what is left out of the run is told by when it started (`leftOutOfRun`).
    pass = startedPass(now);
    await savePass(host, pass);
  }
  try {
    if (pass.done && checkDue(pass, now)) return (pass.checking ? null : ((await hideAgain(host, now, pass)) ?? (await retryLeftOut(host, now, pass, keys)))) ?? await dailyCheckStep(host, now, pass, keys);
    if (pass.done) return await noticedStep(host, now, pass, keys);
    if (pass.phase === "propose") return await proposeStep(host, now, pass, keys);
    if (pass.phase === "look") return await lookStep(host, now, pass, keys);
    if (pass.phase === "merge") return await mergeStep(host, now, pass, keys);
    return await heldStep(host, pass, now);
  } catch (caught) {
    const later = refused(caught, "Merging ThePornDB Scenes StashDB holds");
    if (later) return later;
    throw caught;
  }
}

/** StashDB's key back after a ThePornDB task saw it gone (`KEY_GONE_KEY`): the run starts again. */
async function afreshIfKeyCameBack(host: Host): Promise<void> {
  if ((await host.kv.get(KEY_GONE_KEY)) === null || !(await readApiKey(host))) return;
  await resetPass(host);
  await host.kv.delete(KEY_GONE_KEY);
}

async function wanted(host: Host, now: number) {
  await afreshIfKeyCameBack(host);
  const due = expiryAt(await readLog(host.kv));
  if (due !== null && due <= now) return UPKEEP;
  // A StashDB key removed: the task runs again when one is saved.
  if (!(await readApiKey(host))) {
    if (await readPass(host)) await resetPass(host);
    return null;
  }
  if (!(await bothKeysHolding(host))) return null;
  const pass = await readPass(host);
  if (!pass && (await daysLeftToImport(host, now))) return null;
  if (!pass?.done || checkDue(pass, now)) return UPKEEP;
  return (await readNotes(host.kv, now)).some((n) => covered(n.note, pass)) ? UPKEEP : null;
}

/** The run and the log's expiry as a task of Background work. */
export const thePornDBMergeTask: Task = {
  id: "theporndb-merge",
  name: "ThePornDB Scenes into StashDB",
  does: "Finds the ThePornDB Scenes StashDB holds too, and shows each once",
  sources: ["stashdb", "theporndb"],
  periodMs: DAY_MS,
  wanted,
  nextDueAt: async (host) => {
    const pass = await readPass(host);
    const times = [expiryAt(await readLog(host.kv)), pass?.done && (await bothKeysHolding(host)) ? (pass.checkedAt ?? 0) + DAY_MS : null].filter((t): t is number => t !== null);
    return times.length > 0 ? Math.min(...times) : null;
  },
  step: (host, now) => thePornDBMergeStep(host, now).catch(stopped("Merging ThePornDB Scenes into StashDB")),
  runNow: async (host, now) => {
    if (await bothKeysHolding(host)) {
      await resetPass(host);
      await savePass(host, { ...startedPass(now), asksAgain: true });
    }
    return (await wanted(host, now)) !== null;
  },
};
