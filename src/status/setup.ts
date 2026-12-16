// Set-up progress: the six steps from a fresh install to a playing Scene. This module owns their
// order, when each counts as done, what each tells the Owner to do, and the verdict sentence. The
// Status page draws its checklist from it, the health route takes the key's state from it
// (`attention.ts`), and the Test button's verdict is `setupVerdict` (`test-button.ts`); none works a step out itself.
//
// **Remembered, not worked out.** A page has 2 s, no network and a small read budget, so each
// step's "done" is a fact written where the thing happens, all in one small record (`SETUP_KEY`):
//
// | Step | Done when | Written by |
// |---|---|---|
// | 1 Connect to StashDB | a key is saved and StashDB's last answer did not reject it | the catalogue job, Test |
// | 2 Choose what to import | the first build has started | the build button, the catalogue job |
// | 3 Build the Catalogue | a build has finished | the catalogue job |
// | 4 Set up sources in Ether | a search had an answer from an indexer (it also notes a search that had none) | every `indexer_search` |
// | 5 Connect an app | an app's request was served | the Stash adapter's GraphQL route |
// | 6 Play a Scene | a Viewer's app reported a play | the play and activity mutations |
//
// Each is written once and never cleared, except the key's, which follows the last answer StashDB
// gave.
//
// **Once finished, set-up stays finished.** The write that leaves all six done also records
// `finished`: the five events, and a key StashDB's last answer accepted. From then on the checklist
// is one line whatever happens to the key; a key removed or rejected is a Needs attention reason
// (`attention.ts`), as a failed sync is. The record knows the key only by StashDB's answers, so a
// key removed just before the last step is done does not hold `finished` back.
//
// **A step already recorded costs nothing.** StashFlow sends several requests a second, so an
// instance remembers which events it has read as recorded and then neither reads nor writes for
// them. It remembers only what a read showed, never its own write: two instances writing the
// record at once can lose one's event, and the next request there reads, sees it missing and
// writes it again.

import { KEY_PLACE } from "../catalogue/integration.ts";
import type { Host, KvService } from "../host.ts";

export const SETUP_KEY = "setup/progress";

/**
 * The event of any app (StashFlow, Kodi or another Stash client) first served. Stored records name
 * it `stashflowServed`, from when StashFlow was the only app, and keep that name.
 */
export const APP_SERVED = "stashflowServed";

/** The events written once, each with when it first happened (ms). */
export type SetupEvent = "buildStarted" | "buildFinished" | "indexerSearched" | "indexerAnswered" | typeof APP_SERVED | "scenePlayed";

export interface SetupRecord {
  v: 1;
  /** StashDB's last answer about the saved key; absent until it has been asked. */
  key?: "accepted" | "rejected";
  buildStarted?: number;
  buildFinished?: number;
  /** A search ran that no indexer answered: step 4 then says so, where before it is "not checked yet". */
  indexerSearched?: number;
  indexerAnswered?: number;
  /** `APP_SERVED`: any app, StashFlow or not. */
  stashflowServed?: number;
  scenePlayed?: number;
  /** When all six steps were first done together. */
  finished?: number;
}

const STEP_EVENTS = ["buildStarted", "buildFinished", "indexerAnswered", APP_SERVED, "scenePlayed"] as const;

/** The record about to be written, with `finished` once it leaves all six steps done. */
function withFinished(record: SetupRecord, now: number): SetupRecord {
  if (record.finished !== undefined || record.key !== "accepted" || STEP_EVENTS.some((e) => record[e] === undefined)) return record;
  return { ...record, finished: now };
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
 * StashDB answered about the saved key: accepted it, or rejected it. Written only when the answer
 * differs from the last one, or finishes set-up; read each time, since another instance may have
 * heard otherwise. Called where StashDB is already being asked over the network, never on a
 * Viewer's request.
 */
export async function noteKeyAnswer(host: Host, accepted: boolean, now = Date.now()): Promise<void> {
  try {
    const key = accepted ? "accepted" : "rejected";
    const record = await readSetup(host.kv);
    const next = withFinished({ ...record, key }, now);
    if (record.key !== key || next.finished !== record.finished) await host.kv.put(SETUP_KEY, JSON.stringify(next));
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

/** The saved key's state: step 1's rule, which Needs attention and health read too. */
export const keyState = (keySaved: boolean, record: SetupRecord): KeyState => (!keySaved ? "missing" : record.key === "rejected" ? "rejected" : "ok");

export interface SetupFacts {
  keySaved: boolean;
  record: SetupRecord;
  /** The build under way, as "12,345 of 1,100,000 Scenes"; null when none is running. */
  building?: string | null;
}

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
  /** The build can be started or carried on: a key StashDB has not rejected, no build finished yet. */
  canBuild: boolean;
}

const HOURS = "A full build takes hours and carries on while this page is closed.";

/** The six steps as these facts leave them. */
export function setupProgress(facts: SetupFacts): SetupProgress {
  const { record } = facts;
  const key = keyState(facts.keySaved, record);
  const step = (number: number, stepKey: StepKey, title: string, done: boolean, instruction: string, waiting = "Not done yet"): SetupStep => ({ key: stepKey, number, title, done, instruction, waiting });
  // No search has been answered while this step is not done, so the last one was not either.
  const unanswered = record.indexerSearched !== undefined ? "No indexer answered the last search" : "Not checked yet";
  const steps = [
    step(
      1,
      "stashdb",
      "Connect to StashDB",
      key === "ok",
      key === "rejected"
        ? `StashDB rejected the API key. Check it on ${KEY_PLACE}, then press Test connection there.`
        : `Create a free account at stashdb.org and copy the API key from your account page. Paste it into ${KEY_PLACE}.`,
    ),
    step(
      2,
      "import",
      "Choose what to import",
      record.buildStarted !== undefined,
      "Optional. Leave the What to import tab of settings as it is to import all of StashDB, or narrow it there. Changing it later checks every Scene again, so choose now, then press Build the Catalogue.",
    ),
    step(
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
  return { steps, next, finished: next === null, canBuild: key === "ok" && record.buildFinished === undefined };
}

/**
 * The checklist once all six are done, as one line: "Working: 4,321 Scenes Available, synced 12
 * minutes ago." With `attention` (a reason in Needs attention) it gives the facts without the
 * verdict and points there, so the line never says "Working" while Test says what is wrong.
 */
export function workingLine(available: string | null, synced: string | null, attention = false): string {
  const facts = `${available === null ? "Scenes are being counted" : `${available} Scenes Available`}, ${synced === null ? "not synced yet" : `synced ${synced}`}.`;
  return attention ? `${facts} See Needs attention.` : `Working: ${facts}`;
}

/**
 * The verdict, in a sentence or two: the one problem and its fix; else the next step; else
 * "Working" with the Available count and the last sync. `problem` is the first thing that needs
 * the Owner (`besideChecklist`, `attention.ts`), when there is one.
 */
export function setupVerdict(progress: SetupProgress, facts: { problem?: string | null; available: string | null; synced: string | null }): string {
  const { next } = progress;
  // A key missing or rejected is step 1's own instruction, which says where to fix it.
  if (next?.key === "stashdb") return next.instruction;
  if (facts.problem) return facts.problem;
  if (next) return `Next is ${next.title}. The Status page says how.`;
  return workingLine(facts.available, facts.synced);
}
