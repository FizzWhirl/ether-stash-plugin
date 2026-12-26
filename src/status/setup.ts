// Set-up progress: the six steps from a fresh install to a playing Scene. This module owns their
// order, when each counts as done, what each tells the Owner to do, and the verdict sentence.
// Step 1 takes either Catalogue source, or both; steps 2 and 3 mean what that source does. With a
// StashDB key (alone or beside ThePornDB) they are StashDB's whole-Catalogue build; with a ThePornDB
// token alone the build is ThePornDB's Recent days (`theporndb/widening.ts`, the last 30
// unless the Owner set otherwise, rolling forward a day each day), beside which a Studio is imported
// when a Viewer favourites it (`favourites.ts`); a Studio imported does both steps too (`studioImported`, written by
// `wantHistory`). The
// Status page draws its checklist from it, the health route takes the key's state from it
// (`attention.ts`), and the Test button's verdict is `setupVerdict` (`test-button.ts`); none works a step out itself.
//
// **Remembered, not worked out.** A page has 2 s, no network and a small read budget, so each
// step's "done" is a fact written where the thing happens, all in one small record (`SETUP_KEY`):
//
// | Step | Done when | Written by |
// |---|---|---|
// | 1 Connect a Catalogue source | a key or token is saved, and no saved one was rejected at its source's last answer | the catalogue job, any ThePornDB request, Test |
// | 2 Choose what to import | the first build has started; ThePornDB alone: Build is pressed, or a new Scene or a Studio imported | the build button, the catalogue job; `wantHistory` |
// | 3 Build the Catalogue | a build has finished; ThePornDB alone: the Recent days kept their first, or a Studio imported | the catalogue job; the window's walk, `wantHistory` |
// | 4 Set up sources in Ether | Ether lists an enabled indexer; where it did not answer, a search once had an answer from one (a search that had none is noted too) | asked while the step is open (`indexersListed`), as the wizard asks; every `indexer_search` |
// | 5 Connect an app | an app's request was served, or a Scene played in Vela | the Stash adapter's GraphQL route; Ether's watch events |
// | 6 Play a Scene | StashFlow reported a play; Ether reported one in its own apps, Vela's; or Ether was handed what Kodi asked to play | the play and activity mutations; Ether's watch events (`scope/ether-touches.ts`); `kodiAsked`, then `kodiHanded` from `resolve` |
//
// Each is written once and never cleared, except the keys', each following the last answer its
// source gave.
//
// **Once finished, set-up stays finished.** The write that leaves all six done also records
// `finished`: the three later events, and either a key StashDB's last answer accepted with both
// build events, or a token ThePornDB's last answer accepted with the first new Scene or a
// Studio imported (and neither
// source's last answer a rejection). From then on the checklist
// is one line whatever happens to the key; a key removed or rejected is a Needs attention reason
// (`attention.ts`), as a failed sync is. The record knows the key only by StashDB's answers, so a
// key removed just before the last step is done does not hold `finished` back.
//
// **A step already recorded costs nothing.** StashFlow sends several requests a second, so an
// instance remembers which events it has read as recorded and then neither reads nor writes for
// them. It remembers only what a read showed, never its own write: two instances writing the
// record at once can lose one's event, and the next request there reads, sees it missing and
// writes it again.

import { KEY_PLACE, THEPORNDB_KEY_PLACE } from "../catalogue/integration.ts";
import { buildTime, FIRST_BUILD_STARTS, NEW_SCENES_START, NO_NEW_DAYS, SETUP_PLACE, type StashDbScope } from "../catalogue/scope.ts";
import { listedIndexers } from "../playback/indexers.ts";
import type { Host, KvService } from "../host.ts";
import { kvRecords } from "../kv-records.ts";

export const SETUP_KEY = "setup/progress";

/**
 * The event of any app (StashFlow, Kodi or another Stash client) first served. Stored records name
 * it `stashflowServed`, from when StashFlow was the only app, and keep that name.
 */
export const APP_SERVED = "stashflowServed";

/** The events written once, each with when it first happened (ms). */
export type SetupEvent = "buildStarted" | "buildFinished" | "newScenesAsked" | "newScenesKept" | "studioImported" | "indexerSearched" | "indexerAnswered" | "indexerListed" | typeof APP_SERVED | "scenePlayed";

export interface SetupRecord {
  v: 1;
  /** StashDB's last answer about the saved key; absent until it has been asked. */
  key?: "accepted" | "rejected";
  /** ThePornDB's last answer about the saved token; absent until it has been asked. */
  thePornDB?: "accepted" | "rejected";
  buildStarted?: number;
  buildFinished?: number;
  /** ThePornDB alone: Build pressed for ThePornDB's Recent days (step 2), and their first Scene kept (step 3). */
  newScenesAsked?: number;
  newScenesKept?: number;
  /** The first ThePornDB Studio imported (a Favourite): steps 2 and 3 with ThePornDB alone too. */
  studioImported?: number;
  /** A search ran that no indexer answered: step 4 then says so, where before it is "not checked yet". */
  indexerSearched?: number;
  indexerAnswered?: number;
  /** The wizard's sources step passed: Ether listed an enabled indexer. */
  indexerListed?: number;
  /** `APP_SERVED`: any app, StashFlow or not. */
  stashflowServed?: number;
  scenePlayed?: number;
  /** The Scene Kodi last asked to play, until a Play is recorded (`kodiAsked`). */
  kodiScene?: string;
  /** When all six steps were first done together. */
  finished?: number;
}

const LATER_EVENTS = [APP_SERVED, "scenePlayed"] as const;

/** Step 4 as the record alone has it: an indexer answered a search, or the wizard found one listed. */
const indexerNoted = (record: SetupRecord) => record.indexerAnswered !== undefined || record.indexerListed !== undefined;

/**
 * The record about to be written, with `finished` once it leaves all six steps done. It goes by the
 * record alone, which holds neither Ether's listing of indexers nor that a refused key was removed:
 * `noteFinished` is for those.
 */
function withFinished(record: SetupRecord, now: number): SetupRecord {
  if (record.finished !== undefined || LATER_EVENTS.some((e) => record[e] === undefined) || !indexerNoted(record)) return record;
  if (record.key === "rejected" || record.thePornDB === "rejected") return record;
  const stashdb = record.key === "accepted" && record.buildStarted !== undefined && record.buildFinished !== undefined;
  const thePornDB = record.thePornDB === "accepted" && (record.newScenesKept !== undefined || record.studioImported !== undefined);
  return stashdb || thePornDB ? { ...record, finished: now } : record;
}

const setupKept = kvRecords<SetupRecord>((v) => v.v === 1, () => ({ v: 1 }));
/** The record as a page shows it: one that cannot be read shows nothing done. The notes below read it strictly, so none is written over the others. */
export const readSetup = (kv: KvService): Promise<SetupRecord> => setupKept.read(kv, SETUP_KEY).catch(() => ({ v: 1 }));

/**
 * All six steps seen done together, by the Status page or Test, which ask Ether for its indexers and
 * read which keys are saved: recorded once, so a listing that fails later does not bring the checklist back.
 */
export async function noteFinished(host: Host, seen: SetupRecord, progress: SetupProgress, now: number): Promise<void> {
  if (!progress.finished || seen.finished !== undefined) return;
  try {
    await setupKept.change(host.kv, SETUP_KEY, (record) => (record.finished === undefined ? { ...record, finished: now } : null));
  } catch {
    // Recorded the next time either sees it.
  }
}

/**
 * What an instance has read as recorded, per Ether `secret` service: the same object for every
 * request an instance answers (the host object is made per request, `etherHost`) and for a job's
 * host (`asJobHost`), and one per test host.
 */
const recorded = new WeakMap<object, Set<SetupEvent>>();

function seenBy(host: Host): Set<SetupEvent> {
  const instance: object = host.secret ?? host.kinds ?? host;
  let seen = recorded.get(instance);
  if (!seen) recorded.set(instance, (seen = new Set()));
  return seen;
}

/** The event happened: recorded the first time, free from then on. Never fails its caller. */
export async function noteSetup(host: Host, event: SetupEvent, now = Date.now()): Promise<void> {
  try {
    const seen = seenBy(host);
    if (seen.has(event)) return;
    await setupKept.change(host.kv, SETUP_KEY, (record) => {
      if (record[event] === undefined) return withFinished({ ...record, [event]: now }, now);
      seen.add(event);
      return null;
    });
  } catch {
    // A note only: the step turns done the next time the event happens.
  }
}

/**
 * Kodi's add-on reports no play, and plays a link of Ether's own, which the plugin never sees
 * opened. It asks for a single Scene only to play it (`play()`, plugin.video.stash `plugin.py`; its
 * other use lists a Scene's markers, of which there are none here), and Ether then asks `resolve` for
 * that Scene's sources: the two together are its Play. The first half: the Scene it asked for.
 */
export async function kodiAsked(host: Host, id: string): Promise<void> {
  await untilPlayed(host, (record) => (record.kodiScene !== id ? { ...record, kodiScene: id } : null));
}

/** The second half: Ether was handed sources for this Scene. */
export async function kodiHanded(host: Host, id: string | undefined, now = Date.now()): Promise<void> {
  await untilPlayed(host, (record) => (id !== undefined && record.kodiScene === id ? withFinished({ ...record, scenePlayed: now }, now) : null));
}

/** The record as `to` leaves it (null: as it is), while no Play is recorded; free once one was read as recorded, as `noteSetup` is. */
async function untilPlayed(host: Host, to: (record: SetupRecord) => SetupRecord | null): Promise<void> {
  try {
    const seen = seenBy(host);
    if (seen.has("scenePlayed")) return;
    await setupKept.change(host.kv, SETUP_KEY, (record) => {
      if (record.scenePlayed === undefined) return to(record);
      seen.add("scenePlayed");
      return null;
    });
  } catch {
    // A note only.
  }
}

/**
 * A source answered about its saved key: accepted it, or rejected it (StashDB's key by default,
 * else ThePornDB's token). Written only when the answer differs from the last one, or finishes
 * set-up; read each time, since another instance may have heard otherwise. Called where the source
 * is already being asked over the network, never on a Viewer's request.
 */
export async function noteKeyAnswer(host: Host, accepted: boolean, now = Date.now(), source: "stashdb" | "theporndb" = "stashdb"): Promise<void> {
  try {
    const answer = accepted ? "accepted" : "rejected";
    const field = source === "stashdb" ? "key" : "thePornDB";
    await setupKept.change(host.kv, SETUP_KEY, (record) => {
      const next = withFinished({ ...record, [field]: answer }, now);
      return record[field] !== answer || next.finished !== record.finished ? next : null;
    });
  } catch {
    // A note only.
  }
}

/**
 * An `indexer_search` answer from Ether: step 4 is done once one indexer has answered. Ether lists
 * each enabled indexer's outcome in `indexers` (`status`: answered, pending, timed_out, skipped or
 * error; `IndexerSearchStatus`, `internal/core/kinditem.go`, read at 50d70b575), and none when no
 * indexer is set up. A candidate can only have come from an indexer, so one counts too. A search
 * nobody answered is noted as having run, at the same cost: once, then free.
 */
export async function noteIndexerAnswer(host: Host, answer: unknown): Promise<void> {
  const a = answer as { candidates?: unknown; indexers?: unknown } | null;
  const answered =
    (Array.isArray(a?.indexers) && a.indexers.some((i) => (i as { status?: unknown } | null)?.status === "answered")) || (Array.isArray(a?.candidates) && a.candidates.length > 0);
  await noteSetup(host, answered ? "indexerAnswered" : "indexerSearched");
}

// ---- The steps ----------------------------------------------------------------------------------

export type KeyState = "missing" | "rejected" | "ok";

/** A saved key's state from its source's last answer: step 1's rule, which Needs attention and health read too. */
export const keyState = (keySaved: boolean, answer: SetupRecord["key"]): KeyState => (!keySaved ? "missing" : answer === "rejected" ? "rejected" : "ok");

/** Step 1's state over both sources: each saved key's, and whether any is saved at all. */
export interface SourceKeys {
  stashdb: KeyState;
  thePornDB: KeyState;
}

export const sourceKeys = (facts: Pick<SetupFacts, "keySaved" | "thePornDBKeySaved" | "record">): SourceKeys => ({
  stashdb: keyState(facts.keySaved, facts.record.key),
  thePornDB: keyState(facts.thePornDBKeySaved ?? false, facts.record.thePornDB),
});

/** Step 1 is done: a key is saved, and no saved one was rejected. */
export const sourceConnected = (keys: SourceKeys) => (keys.stashdb === "ok" || keys.thePornDB === "ok") && keys.stashdb !== "rejected" && keys.thePornDB !== "rejected";

/** What step 1 asks for while it is not done: the rejected key's fix, or which key to choose. */
export function sourceInstruction(keys: SourceKeys): string {
  const fixes = [
    ...(keys.stashdb === "rejected" ? [`StashDB rejected the API key: check it on ${KEY_PLACE}.`] : []),
    ...(keys.thePornDB === "rejected" ? [`ThePornDB rejected the API token: check it on ${THEPORNDB_KEY_PLACE}.`] : []),
  ];
  if (fixes.length) return fixes.join(" ");
  return "Save a StashDB API key, a ThePornDB API token, or both, on their cards on Ether's Integrations page. StashDB is invite-only; ThePornDB's token comes with a free account.";
}

export interface SetupFacts {
  /** A StashDB key is saved. */
  keySaved: boolean;
  /** A ThePornDB token is saved. */
  thePornDBKeySaved?: boolean;
  record: SetupRecord;
  /** The build under way, as "12,345 of 1,100,000 Scenes"; null when none is running. */
  building?: string | null;
  /** ThePornDB alone: ThePornDB's Recent days so far, as "3 of 30 days, 1,234 Scenes kept"; null while they are 0; absent when not read. */
  newScenes?: string | null;
  /** Every one of those days is imported. */
  newScenesDone?: boolean;
  /** The build, or with ThePornDB alone the import, was stopped and has not moved since (`stopped-sync.ts`). */
  stopped?: boolean;
  /** With a StashDB key: what its Scope waits for the Owner to choose (`scopeMissing`, `catalogue/scope.ts`); null once one is chosen. */
  scopeMissing?: string | null;
  /** With a StashDB key: the Scope chosen, for how long its build takes. */
  scope?: StashDbScope | null;
  /** Whether Ether lists an enabled indexer (`indexersListed`); absent when it did not say, or was not asked. */
  indexers?: "listed" | "none";
}

/**
 * Whether Ether lists an enabled indexer, the wizard's own question (`sourcesTest`), so its step and
 * the checklist's agree while Ether answers; when it does not, the checklist goes by the record. A listing from Ether's memory, no network (`resolveIndexersList`,
 * `internal/plugins/adapters/kindresolver.go`, v0.4.2-beta.10); not asked once set-up is finished.
 */
export async function indexersListed(host: Host, record: SetupRecord): Promise<{ indexers?: "listed" | "none" }> {
  if (record.finished !== undefined) return {};
  const listed = await listedIndexers(host);
  return listed === null ? {} : { indexers: listed.length > 0 ? "listed" : "none" };
}

/** `stashdb` is step 1, Connect a Catalogue source: the name is the wizard step's (`guided-setup.ts`). */
export type StepKey = "stashdb" | "import" | "build" | "sources" | "stashflow" | "play";

export interface SetupStep {
  key: StepKey;
  /** 1 to 6. */
  number: number;
  title: string;
  done: boolean;
  /** What to do, as sentences. Shown for the first step not done only. */
  instruction: string;
  /** What a step that is neither done nor next reads. */
  waiting: string;
}

export interface SetupProgress {
  steps: SetupStep[];
  /** The first step not done; null when set-up is finished. */
  next: SetupStep | null;
  /** All six were done together at some time (`SetupRecord.finished`), or are now. */
  finished: boolean;
  /**
   * The build can be started or carried on: a StashDB key StashDB has not rejected, no build
   * finished yet; or, with a ThePornDB token alone that ThePornDB has not rejected, Build not pressed
   * and no new Scene kept yet (on an install that never started StashDB's build).
   */
  canBuild: boolean;
}

const carriesOn = (scope: StashDbScope | null | undefined) => `${buildTime(scope ?? null)} and carries on while this page is closed.`;
const NEW_SCENES = "Press Build the Catalogue: it imports the newest ThePornDB Scenes for the days set in ThePornDB's days to import, then each new day.";

/** The six steps as these facts leave them. */
export function setupProgress(facts: SetupFacts): SetupProgress {
  const { record } = facts;
  const keys = sourceKeys(facts);
  // With a StashDB key the Catalogue is StashDB's build, as with no key at all; with a ThePornDB
  // token alone, ThePornDB's Recent days, and Studios one by one.
  const thePornDBOnly = facts.keySaved === false && facts.thePornDBKeySaved === true;
  const step = (number: number, stepKey: StepKey, title: string, done: boolean, instruction: string, waiting = "Not done yet"): SetupStep => ({ key: stepKey, number, title, done, instruction, waiting });
  // Where Ether did not list its indexers, this step is open only while no search has been answered.
  const unanswered = facts.indexers === "none" ? "No indexer is set up in Ether yet" : record.indexerSearched !== undefined ? "No indexer answered the last search" : "Not checked yet";
  const imported = record.studioImported !== undefined;
  const asked = record.newScenesAsked !== undefined;
  const kept = record.newScenesKept !== undefined;
  const noDays = facts.newScenes === null;
  const steps = [
    step(1, "stashdb", "Connect a Catalogue source", sourceConnected(keys), sourceInstruction(keys)),
    thePornDBOnly
      ? step(
          2,
          "import",
          "Choose what to import",
          asked || kept || imported,
          noDays ? `${NO_NEW_DAYS}, then press Build the Catalogue.` : "Optional. Choose which Scenes are kept in the ThePornDB and What to import tabs of settings. Then press Build the Catalogue.",
        )
      : step(
          2,
          "import",
          "Choose what to import",
          record.buildStarted !== undefined,
          `${facts.scopeMissing ?? "Press Build the Catalogue"}. A smaller Scope later removes untouched Scenes.`,
        ),
    thePornDBOnly
      ? step(
          3,
          "build",
          "Build the Catalogue",
          kept || imported,
          noDays ? `${NO_NEW_DAYS}.` : facts.stopped ? `${NEW_SCENES_START}.` : asked ? `Importing new ThePornDB Scenes: ${facts.newScenes ?? "starting"} so far.` : NEW_SCENES,
          asked ? "Done when the first new Scene is kept" : "Not done yet",
        )
      : step(
          3,
          "build",
          "Build the Catalogue",
          record.buildFinished !== undefined,
          facts.building ? `Building: ${facts.building} so far. ${carriesOn(facts.scope)}` : `The build starts within 15 minutes. ${carriesOn(facts.scope)} Press Build the Catalogue if it has stopped.`,
        ),
    step(
      4,
      "sources",
      "Set up sources",
      facts.indexers === undefined ? indexerNoted(record) : facts.indexers === "listed",
      `${unanswered}. In Ether's Sources, add an indexer that covers adult releases, and a debrid or Usenet service.`,
      unanswered,
    ),
    step(
      5,
      "stashflow",
      "Connect an app",
      record[APP_SERVED] !== undefined,
      "Turn Stash on in Ether's Apps, create a sign-in in Connect apps, and add it in StashFlow or Kodi. For Vela, turn it on in the Scenes library's Show in apps.",
    ),
    step(6, "play", "Play a Scene", record.scenePlayed !== undefined, "Open a Scene in your app and press Play. In Vela, this is done once you pause it or it ends."),
  ];
  const next = record.finished !== undefined ? null : (steps.find((s) => !s.done) ?? null);
  const newScenesToPress = thePornDBOnly && keys.thePornDB === "ok" && !asked && !kept && record.buildStarted === undefined;
  return { steps, next, finished: next === null, canBuild: (facts.keySaved && keys.stashdb === "ok" && record.buildFinished === undefined) || newScenesToPress };
}

/** What is true while nothing is counted and no sync has finished, and what to do next. */
export interface NothingYet {
  fact: string;
  next: string;
}

/**
 * A finished set-up whose Catalogue holds nothing yet (set-up stays finished, so a reinstall that
 * kept its record, or a build never started, reaches it): the build under way; with ThePornDB
 * alone, how Studios come in; with a StashDB key, the button that builds it.
 */
export function nothingYet(facts: SetupFacts): NothingYet {
  const refused = facts.keySaved && facts.record.key === "rejected";
  // A build whose key was refused stands still: the key is what is wrong, and Needs attention says it.
  if (facts.building && !refused) return { fact: `Building the Catalogue: ${facts.building} so far, not synced yet.`, next: carriesOn(facts.scope) };
  if (facts.stopped && sourceConnected(sourceKeys(facts))) return { fact: `${facts.keySaved ? FIRST_BUILD_STARTS : NEW_SCENES_START}.`, next: "" };
  if (!facts.keySaved && facts.thePornDBKeySaved) {
    if (facts.record.newScenesKept !== undefined) {
      if (facts.newScenes === null) return { fact: "ThePornDB's days to import is 0, so no new Scenes are imported.", next: "" };
      return { fact: facts.newScenesDone ? "ThePornDB's days to import are all imported, not synced yet." : "New Scenes are being imported from ThePornDB, not synced yet.", next: "" };
    }
    return facts.record.studioImported !== undefined
      ? { fact: "Studios are being imported from ThePornDB, not synced yet.", next: "" }
      : {
          fact: "Nothing is imported from ThePornDB yet.",
          next: facts.newScenes === null ? `${NO_NEW_DAYS}.` : `Press Build the Catalogue ${SETUP_PLACE}: it imports the newest ThePornDB Scenes for ThePornDB's days to import.`,
        };
  }
  if (!facts.keySaved) return { fact: "Nothing is built yet.", next: sourceInstruction(sourceKeys(facts)) };
  const { newScenesKept, studioImported } = facts.record;
  return {
    fact: newScenesKept !== undefined || studioImported !== undefined ? "ThePornDB's Scenes are in the Catalogue; StashDB's are not built yet." : "Nothing is built yet.",
    // Beside a refused key Needs attention says what to do.
    next: refused ? "" : facts.record.buildFinished !== undefined ? `Press Build the Catalogue ${SETUP_PLACE}, to build it again.` : `Press Build the Catalogue ${SETUP_PLACE}. ${buildTime(facts.scope ?? null)} and carries on after you close it.`,
  };
}

/**
 * The checklist once all six are done, as one line: "Working: 4,321 of 12,345 Scenes Available,
 * synced 12 minutes ago." With `attention` (a reason in Needs attention) it gives the facts without the
 * verdict and points there, so the line never says "Working" while Test says what is wrong. With
 * nothing counted and no sync finished, `empty` says so instead (`nothingYet`).
 */
export function workingLine(available: string | null, synced: string | null, attention = false, empty?: NothingYet): string {
  if (available === null && synced === null && empty) return attention ? `${empty.fact} See Needs attention.` : `${empty.fact} ${empty.next}`.trim();
  const facts = `${available === null ? "Scenes are being counted" : `${available} Scenes Available`}, ${synced === null ? "not synced yet" : `synced ${synced}`}.`;
  return attention ? `${facts} See Needs attention.` : `Working: ${facts}`;
}

/**
 * The verdict, in a sentence or two: the one problem and its fix; else the next step; else
 * "Working" with the Available count and the last sync. `problem` is the first thing that needs
 * the Owner (`besideChecklist`, `attention.ts`), when there is one.
 */
export function setupVerdict(progress: SetupProgress, facts: { problem?: string | null; available: string | null; synced: string | null; empty?: NothingYet }): string {
  const { next } = progress;
  // No key, or a rejected one, is step 1's own instruction, which says which and where to fix it.
  if (next?.key === "stashdb") return next.instruction;
  if (facts.problem) return facts.problem;
  if (next) return `Next is ${next.title}, ${SETUP_PLACE}.`;
  return workingLine(facts.available, facts.synced, false, facts.empty);
}
