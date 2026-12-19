// Set-up progress: the six steps from a fresh install to a playing Scene. This module owns their
// order, when each counts as done, what each tells the Owner to do, and the verdict sentence.
// Step 1 takes either Catalogue source, or both; steps 2 and 3 mean what that source does. With a
// StashDB key (alone or beside ThePornDB) they are StashDB's whole-Catalogue build; with a ThePornDB
// token alone the build is ThePornDB's Recent days (`theporndb/widening.ts`, the last 30
// unless the Owner set otherwise, rolling forward a day each day), beside which a Studio is imported
// when a Viewer favourites it (`favourites.ts`) or the Owner always imports it (`widening.ts`); a Studio imported does both steps too (`studioImported`, written by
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
// | 4 Set up sources in Ether | a search had an answer from an indexer (it also notes a search that had none) | every `indexer_search` |
// | 5 Connect an app | an app's request was served | the Stash adapter's GraphQL route |
// | 6 Play a Scene | a Viewer's app reported a play | the play and activity mutations |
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
import type { Host, KvService } from "../host.ts";

export const SETUP_KEY = "setup/progress";

/**
 * The event of any app (StashFlow, Kodi or another Stash client) first served. Stored records name
 * it `stashflowServed`, from when StashFlow was the only app, and keep that name.
 */
export const APP_SERVED = "stashflowServed";

/** The events written once, each with when it first happened (ms). */
export type SetupEvent = "buildStarted" | "buildFinished" | "newScenesAsked" | "newScenesKept" | "studioImported" | "indexerSearched" | "indexerAnswered" | typeof APP_SERVED | "scenePlayed";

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
  /** The first ThePornDB Studio imported (a Favourite or always imported): steps 2 and 3 with ThePornDB alone too. */
  studioImported?: number;
  /** A search ran that no indexer answered: step 4 then says so, where before it is "not checked yet". */
  indexerSearched?: number;
  indexerAnswered?: number;
  /** `APP_SERVED`: any app, StashFlow or not. */
  stashflowServed?: number;
  scenePlayed?: number;
  /** When all six steps were first done together. */
  finished?: number;
}

const LATER_EVENTS = ["indexerAnswered", APP_SERVED, "scenePlayed"] as const;

/** The record about to be written, with `finished` once it leaves all six steps done. */
function withFinished(record: SetupRecord, now: number): SetupRecord {
  if (record.finished !== undefined || LATER_EVENTS.some((e) => record[e] === undefined)) return record;
  if (record.key === "rejected" || record.thePornDB === "rejected") return record;
  const stashdb = record.key === "accepted" && record.buildStarted !== undefined && record.buildFinished !== undefined;
  const thePornDB = record.thePornDB === "accepted" && (record.newScenesKept !== undefined || record.studioImported !== undefined);
  return stashdb || thePornDB ? { ...record, finished: now } : record;
}

export async function readSetup(kv: KvService): Promise<SetupRecord> {
  try {
    const raw = await kv.get(SETUP_KEY);
    const parsed = raw ? (JSON.parse(raw) as SetupRecord) : null;
    return parsed && parsed.v === 1 ? parsed : { v: 1 };
  } catch {
    return { v: 1 };
  }
}

/**
 * What an instance has read as recorded, per Ether `secret` service: the same object for every
 * request an instance answers (the host object is made per request, `etherHost`) and for a job's
 * host (`asJobHost`), and one per test host.
 */
const recorded = new WeakMap<object, Set<SetupEvent>>();

/** The event happened: recorded the first time, free from then on. Never fails its caller. */
export async function noteSetup(host: Host, event: SetupEvent, now = Date.now()): Promise<void> {
  try {
    const instance: object = host.secret ?? host.kinds ?? host;
    let seen = recorded.get(instance);
    if (!seen) recorded.set(instance, (seen = new Set()));
    if (seen.has(event)) return;
    const record = await readSetup(host.kv);
    if (record[event] !== undefined) {
      seen.add(event);
      return;
    }
    await host.kv.put(SETUP_KEY, JSON.stringify(withFinished({ ...record, [event]: now }, now)));
  } catch {
    // A note only: the step turns done the next time the event happens.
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
    const record = await readSetup(host.kv);
    const next = withFinished({ ...record, [field]: answer }, now);
    if (record[field] !== answer || next.finished !== record.finished) await host.kv.put(SETUP_KEY, JSON.stringify(next));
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
    ...(keys.stashdb === "rejected" ? [`StashDB rejected the API key. Check it on ${KEY_PLACE}, then press Test connection there.`] : []),
    ...(keys.thePornDB === "rejected" ? [`ThePornDB rejected the API token. Check it on ${THEPORNDB_KEY_PLACE}, then press Test connection there.`] : []),
  ];
  if (fixes.length) return fixes.join(" ");
  return `Save a StashDB API key, a ThePornDB API token, or both. StashDB is invite-only: with an account at stashdb.org, copy the API key from your account page into ${KEY_PLACE}. ThePornDB is open to anyone: make a free account at theporndb.net and copy the API token from its API page into ${THEPORNDB_KEY_PLACE}.`;
}

export interface SetupFacts {
  /** A StashDB key is saved. */
  keySaved: boolean;
  /** A ThePornDB token is saved. */
  thePornDBKeySaved?: boolean;
  record: SetupRecord;
  /** The build under way, as "12,345 of 1,100,000 Scenes"; null when none is running. */
  building?: string | null;
  /** ThePornDB alone: ThePornDB's Recent days so far, as "3 of 30 days, 1,234 Scenes kept"; null while off. */
  newScenes?: string | null;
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

const HOURS = "A full build takes hours and carries on while this page is closed.";
const NEW_SCENES =
  "Press Build the Catalogue: it imports every Scene ThePornDB dates on the last days set in Days of recent Scenes (What to import, 30 unless you change it), the newest first, then each new day as it ends. Studios also come in as your sources find their Releases or Viewers make them Favourites.";

/** The six steps as these facts leave them. */
export function setupProgress(facts: SetupFacts): SetupProgress {
  const { record } = facts;
  const keys = sourceKeys(facts);
  // With a StashDB key the Catalogue is StashDB's build, as with no key at all; with a ThePornDB
  // token alone, ThePornDB's Recent days, and Studios one by one.
  const thePornDBOnly = facts.keySaved === false && facts.thePornDBKeySaved === true;
  const step = (number: number, stepKey: StepKey, title: string, done: boolean, instruction: string, waiting = "Not done yet"): SetupStep => ({ key: stepKey, number, title, done, instruction, waiting });
  // No search has been answered while this step is not done, so the last one was not either.
  const unanswered = record.indexerSearched !== undefined ? "No indexer answered the last search" : "Not checked yet";
  const imported = record.studioImported !== undefined;
  const asked = record.newScenesAsked !== undefined;
  const kept = record.newScenesKept !== undefined;
  const steps = [
    step(1, "stashdb", "Connect a Catalogue source", sourceConnected(keys), sourceInstruction(keys)),
    thePornDBOnly
      ? step(
          2,
          "import",
          "Choose what to import",
          asked || kept || imported,
          "Optional. With ThePornDB alone, a Studio's whole history is imported when a Viewer makes it a Favourite. To widen it, add ThePornDB Studios to always import, or Days of recent Scenes, in the What to import tab of settings, which also says which Scenes are kept; creator sites are left out unless you include them there. Then press Build the Catalogue.",
        )
      : step(
          2,
          "import",
          "Choose what to import",
          record.buildStarted !== undefined,
          "Choose StashDB's Scope first in the What to import tab of settings: the whole of StashDB, from a year on, or Recent days only. Narrow the rest there if you like. Widening it later checks every Scene again, and narrowing it removes the Scenes it leaves out unless played, rated, starred, in a playlist, with a Local file or in a Pack (a search or a page finds them again), so choose now, then press Build the Catalogue.",
        ),
    thePornDBOnly
      ? step(
          3,
          "build",
          "Build the Catalogue",
          kept || imported,
          asked ? `Importing new ThePornDB Scenes: ${facts.newScenes ?? "starting"} so far. This step is done when the first Scene is kept.` : NEW_SCENES,
          asked ? "Done when the first new Scene is kept" : "Not done yet",
        )
      : step(
          3,
          "build",
          "Build the Catalogue",
          record.buildFinished !== undefined,
          facts.building ? `Building: ${facts.building} so far. ${HOURS}` : `The build starts within a few minutes. ${HOURS} Press Build the Catalogue if it has stopped.`,
        ),
    step(
      4,
      "sources",
      "Set up sources",
      record.indexerAnswered !== undefined,
      `${unanswered}. In Ether's Sources, add an indexer that covers adult releases, and a debrid or Usenet service. This step is done when a search has had an answer from an indexer.`,
      unanswered,
    ),
    step(
      5,
      "stashflow",
      "Connect an app",
      record[APP_SERVED] !== undefined,
      "In Ether, turn Stash on in Apps, then open Connect apps, choose Stash and create a sign-in. In StashFlow, add a server: the Stash URL is the Server address Ether shows, the authentication method is Bearer Token, and the token is the Access token. For Kodi, the token goes in the server address: see Connecting Kodi in the user guide, github.com/FizzWhirl/ether-stash-plugin/blob/main/docs/user-guide.md#connecting-kodi",
    ),
    step(6, "play", "Play a Scene", record.scenePlayed !== undefined, "Open a Scene in StashFlow and press Play."),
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
  if (facts.building) return { fact: `Building the Catalogue: ${facts.building} so far, not synced yet.`, next: HOURS };
  if (!facts.keySaved && facts.thePornDBKeySaved) {
    if (facts.record.newScenesKept !== undefined) return { fact: "New Scenes are being imported from ThePornDB, not synced yet.", next: "" };
    return facts.record.studioImported !== undefined
      ? { fact: "Studios are being imported from ThePornDB, not synced yet.", next: "" }
      : {
          fact: "Nothing is imported from ThePornDB yet.",
          next: "Press Build the Catalogue on the Status page: it imports the Days of recent Scenes (What to import, 30 unless you change it), the newest first. A Studio's whole history is imported too when a Viewer makes it a Favourite, or when you add it to ThePornDB Studios to always import.",
        };
  }
  if (!facts.keySaved) return { fact: "Nothing is built yet.", next: sourceInstruction(sourceKeys(facts)) };
  return {
    fact: "Nothing is built yet.",
    next: facts.record.buildFinished !== undefined ? "Press Sync now on the Status page to build it again." : "Press Build the Catalogue on the Status page: a full build takes hours and carries on while the page is closed.",
  };
}

/**
 * The checklist once all six are done, as one line: "Working: 4,321 Scenes Available, synced 12
 * minutes ago." With `attention` (a reason in Needs attention) it gives the facts without the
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
  if (next) return `Next is ${next.title}. The Status page says how.`;
  return workingLine(facts.available, facts.synced, false, facts.empty);
}
