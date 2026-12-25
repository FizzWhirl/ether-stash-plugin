// What needs the Owner: the one list behind the Status page's Needs attention panel and the health
// route (`/ether/health`), so the two cannot disagree. It holds only what the Owner can fix: no
// key for either Catalogue source, a key its source rejected (named), StashDB's key saved with no
// Scope chosen (`catalogue/scope.ts`; set-up step 2 says it while the checklist shows), one
// chosen beside a ThePornDB token and the first build not asked for, StashDB's key removed from an
// install whose Catalogue holds StashDB's Scenes while ThePornDB's token stays, a StashDB or
// ThePornDB sync that failed (with its key saved and not rejected, ThePornDB's card on), storage nearly full, a scan of their
// folders held back, a saved key or the settings Ether cannot read, a Background work task wanted for more than twice its period without a
// step. A number the Owner cannot act on (estimated Scene counts, a daily limit reached) is a row
// on a page, never a reason.
//
// The keys' reasons are set-up step 1 not being done (`sourceKeys`, `setup.ts`). While the
// checklist is on the Status page its first step says them, so the page and Test leave them out
// until set-up is finished (`besideChecklist`); health gives them always, so a fresh install is
// never reported well.
//
// The health route, the Status page and Test each read what they need in their own way; all three
// turn it into the facts here (`attentionFacts`), so a new fact is added in one place.
//
// Ether calls health often with a 5 s limit (`kit/check.go`), and gives a view 2 s, so the facts
// are small reads and no network: two secrets, the set-up record, the catalogue job's state,
// ThePornDB's sync state and its card's switch (with its token saved), the scan's state, Background
// work's state and `kv.usage()`. A sync's trouble comes from its last error, which its next
// finished run clears; ThePornDB's only while its sync would run (`thePornDBSyncFailure`).

import { KEY_PLACE, stashdbOn } from "../catalogue/integration.ts";
import { readState, type CatalogueState } from "../catalogue/state.ts";
import { reasonOf } from "../ether-error.ts";
import { isSaved } from "../secret.ts";
import { readApiKey } from "../stashdb/key.ts";
import { readSettings, SETUP_PLACE, stashDbScopeMissing } from "../catalogue/scope.ts";
import { n } from "../numbers.ts";
import { plainFailure } from "../plain-failure.ts";
import type { Host, KvUsage } from "../host.ts";
import { type HeldLoss, type ScanState, scanStateForPage } from "../local/scan.ts";
import { describeUsage, fullness, kvUsage, NEAR_FULL } from "../storage.ts";
import { readSetup, sourceKeys, type SetupRecord, type SourceKeys } from "./setup.ts";
import { relative, type Place } from "./view.ts";
import { readThePornDBKey, THEPORNDB_KEY_PLACE } from "../theporndb/key.ts";
import { KEY_REMOVED_TEXT } from "../theporndb/key-removed.ts";
import { THEPORNDB_KEY_REJECTED } from "../theporndb/refusals.ts";
import { thePornDBSyncFailure } from "../theporndb/sync.ts";
import { readWorkFacts, type WorkState } from "../work/job.ts";
import { overdueTasks, type Overdue } from "../work/status.ts";

/** Why Ether cannot read a saved key or the add-on's settings, for each it cannot. */
export interface Unread {
  stashdb?: string;
  thePornDB?: string;
  settings?: string;
}

/**
 * Tried afresh, not noted by the tasks: one that cannot read what it needs is not wanted, so with
 * nothing else wanted no job runs that could write down why.
 */
export async function readUnread(host: Host): Promise<Unread> {
  const why = (read: Promise<unknown>) => read.then(() => undefined, (caught) => reasonOf((caught as Error).cause ?? caught));
  const [stashdb, thePornDB, settings] = await Promise.all([why(readApiKey(host)), why(readThePornDBKey(host)), why(readSettings(host))]);
  return { ...(stashdb !== undefined ? { stashdb } : {}), ...(thePornDB !== undefined ? { thePornDB } : {}), ...(settings !== undefined ? { settings } : {}) };
}

export interface AttentionFacts {
  unread: Unread;
  /** Each Catalogue source's key: missing, rejected or ok. */
  keys: SourceKeys;
  lastError: CatalogueState["lastError"];
  /** Why ThePornDB's last sync stopped, and when (ms); null when it did not. */
  thePornDBLastError: { message: string; at: number } | null;
  usage: KvUsage | null;
  held: HeldLoss | undefined;
  /** The time a page is drawn, for how long ago; absent for health, whose reason Ether stores again whenever it changes. */
  now?: number;
  /** Background work's tasks wanted more than twice their period without a step. */
  overdue: Overdue[];
  /** StashDB's key removed while the Catalogue holds StashDB's Scenes and a ThePornDB token is saved (`key-removed.ts`). */
  stashDbKeyRemoved: boolean;
  /** StashDB's key saved and no Scope chosen, so nothing is built: what to choose (`scopeMissing`, `catalogue/scope.ts`); null otherwise. */
  stashDbScopeMissing: string | null;
  /**
   * StashDB's key saved and not rejected, its card on and its Scope chosen, and the first build not asked for: none of its Scenes are imported
   * (as `buildWanted`, `catalogue/job.ts`, from the set-up record). Only with ThePornDB's token saved, or once its Scenes were kept: they make all look well; without, set-up itself says it (`nothingYet`).
   */
  stashDbUnbuilt: boolean;
}

/** What a route has read; the catalogue job's state may be left unread (null) when neither key is saved. */
export interface AttentionRead {
  keySaved: boolean;
  thePornDBKeySaved: boolean;
  record: SetupRecord;
  state: Pick<CatalogueState, "lastError" | "scenesSince" | "run"> | null;
  /** ThePornDB's last sync failure while its sync would run (`thePornDBSyncFailure`); null otherwise. */
  thePornDBFailure: { lastError: string; failedAt: number } | null;
  usage: KvUsage | null;
  scan: Pick<ScanState, "held">;
  work: WorkState;
  now: number;
  unread: Unread;
  /** Whether StashDB's card is on (`stashdbOn`). */
  stashDbOn: boolean;
  /** What StashDB's Scope waits for the Owner to choose (`stashDbScopeMissing`), or null; read only with StashDB's key saved. */
  scopeMissing: string | null;
}

/** The facts in what was read. */
export const attentionFacts = (read: AttentionRead): AttentionFacts => ({
  unread: read.unread,
  keys: sourceKeys(read),
  lastError: read.state?.lastError ?? null,
  thePornDBLastError: read.thePornDBFailure ? { message: read.thePornDBFailure.lastError, at: read.thePornDBFailure.failedAt } : null,
  usage: read.usage,
  held: read.scan.held,
  overdue: overdueTasks(read.work, read.now),
  now: read.now,
  stashDbKeyRemoved: !read.keySaved && read.thePornDBKeySaved && !!read.state && (read.state.scenesSince !== null || read.state.run !== null),
  stashDbScopeMissing: read.keySaved ? read.scopeMissing : null,
  stashDbUnbuilt: sourceKeys(read).stashdb === "ok" && read.stashDbOn && (read.thePornDBKeySaved || read.record.newScenesKept !== undefined || read.record.studioImported !== undefined) && read.scopeMissing === null && read.record.buildStarted === undefined && read.state !== null && read.state.scenesSince === null && read.state.run === null,
});

export interface AttentionReason {
  key: "key-unread" | "theporndb-key-unread" | "settings-unread" | "key-missing" | "key-rejected" | "theporndb-key-rejected" | "stashdb-key-removed" | "stashdb-scope-unchosen" | "stashdb-unbuilt" | "sync-failed" | "theporndb-sync-failed" | "storage-full" | "scan-held" | `work-overdue-${string}`;
  /** What it is about, in a few words. */
  label: string;
  /** What is wrong and what to do, as sentences. */
  text: string;
  tone: "negative" | "warning";
  /** The page it is put right on, or read more of; null when that is the Status page itself. */
  place: Place | null;
}

/** A failed sync in plain words, with how long ago when `now` is given, and what happens next. */
function syncFailed(source: "StashDB" | "ThePornDB", error: { message: string; failure?: string }, at: number, now: number | undefined): string {
  const { words, noAnswer } = plainFailure(error);
  const ago = now !== undefined && Number.isFinite(at) ? relative(at, now) : null;
  if (noAnswer) return `${words} ${ago ?? "at its last sync"}. Nothing to do: the sync is tried again within the hour, and your Scenes still browse and play.`;
  return `The last ${source} sync failed${ago ? ` ${ago}` : ""}: ${words}. It is tried again within the hour; Diagnostics has the whole error.`;
}

/** The reasons these facts give, in the order the Owner should read them: faults before warnings, since Test says the first alone. */
export function attentionReasons(facts: AttentionFacts): AttentionReason[] {
  const reasons: AttentionReason[] = [];
  const { lastError, usage, held } = facts;
  const { keys, unread } = facts;
  if (unread.stashdb !== undefined) reasons.push({ key: "key-unread", label: "StashDB API key", text: `Ether could not read the saved StashDB API key (${unread.stashdb}). Background work that needs it waits until it can. If this stays, save the key again on ${KEY_PLACE}.`, tone: "negative", place: "integrations" });
  if (unread.thePornDB !== undefined) reasons.push({ key: "theporndb-key-unread", label: "ThePornDB API token", text: `Ether could not read the saved ThePornDB API token (${unread.thePornDB}). Background work that needs it waits until it can. If this stays, save the token again on ${THEPORNDB_KEY_PLACE}.`, tone: "negative", place: "integrations" });
  if (unread.settings !== undefined) reasons.push({ key: "settings-unread", label: "Settings", text: `Ether could not read the add-on's settings (${unread.settings}). Background work that needs them waits until it can.`, tone: "negative", place: null });
  if (keys.stashdb === "missing" && keys.thePornDB === "missing") {
    reasons.push({ key: "key-missing", label: "Catalogue source", text: `Add a StashDB API key on ${KEY_PLACE}, or a ThePornDB API token on ${THEPORNDB_KEY_PLACE}.`, tone: "warning", place: "integrations" });
  }
  if (keys.stashdb === "rejected") reasons.push({ key: "key-rejected", label: "StashDB API key", text: `StashDB rejected the API key; check it on ${KEY_PLACE}.`, tone: "negative", place: "integrations" });
  if (keys.thePornDB === "rejected") reasons.push({ key: "theporndb-key-rejected", label: "ThePornDB API token", text: `ThePornDB rejected the API token; check it on ${THEPORNDB_KEY_PLACE}.`, tone: "negative", place: "integrations" });
  if (facts.stashDbKeyRemoved) reasons.push({ key: "stashdb-key-removed", label: "StashDB API key", text: `${KEY_REMOVED_TEXT}. Add it again on ${KEY_PLACE}.`, tone: "warning", place: "integrations" });
  if (facts.stashDbScopeMissing !== null && keys.stashdb !== "rejected") reasons.push({ key: "stashdb-scope-unchosen", label: "StashDB's Scope", text: `${facts.stashDbScopeMissing} ${SETUP_PLACE}.`, tone: "warning", place: "setup" });
  if (facts.stashDbUnbuilt) reasons.push({ key: "stashdb-unbuilt", label: "StashDB", text: `StashDB's Scenes are not imported yet. Press Build the Catalogue ${SETUP_PLACE}.`, tone: "warning", place: "setup" });
  // A refused key accepted since, by Test or in set-up, is put right, though the sync has not run again.
  if (keys.stashdb === "ok" && lastError && lastError.failure !== "key_rejected") reasons.push({ key: "sync-failed", label: "StashDB sync failed", text: syncFailed("StashDB", lastError, Date.parse(lastError.at), facts.now), tone: "negative", place: "diagnostics" });
  // A rejected token says so in its own reason; a removed one is no failure (the Catalogue panel's ThePornDB row says it).
  const tpdbError = facts.thePornDBLastError;
  if (keys.thePornDB === "ok" && tpdbError && tpdbError.message !== THEPORNDB_KEY_REJECTED) {
    reasons.push({ key: "theporndb-sync-failed", label: "ThePornDB sync failed", text: syncFailed("ThePornDB", tpdbError, tpdbError.at, facts.now), tone: "negative", place: "diagnostics" });
  }
  if (usage && fullness(usage) >= NEAR_FULL) {
    reasons.push({ key: "storage-full", label: "Storage", text: `This add-on's storage is ${Math.round(fullness(usage) * 100)}% full. Once it is full, its oldest Releases are dropped, and found again when played. ${describeUsage(usage)}`, tone: "warning", place: "diagnostics" });
  }
  if (held) {
    const files = held.files === 1 ? "1 file is" : `${n(held.files)} files are`;
    reasons.push({ key: "scan-held", label: "Local library scan", text: `A folder scan is held back: ${files} gone from your folders. If a disk is not connected, connect it; if you removed them, press Mark these files Missing on the Local library page.`, tone: "warning", place: "local" });
  }
  for (const task of facts.overdue) {
    reasons.push({ key: `work-overdue-${task.id}`, label: "Background work", text: `${task.name} has been due for ${task.waited}, more than twice its usual wait. Press its Run now under Background work.`, tone: "warning", place: null });
  }
  return [...reasons.filter((r) => r.tone === "negative"), ...reasons.filter((r) => r.tone !== "negative")];
}

/** The reasons the set-up checklist says itself: its first step the keys', its second the Scope and the build. */
const ownChecklist = (reason: AttentionReason) => reason.key === "key-missing" || reason.key === "key-rejected" || reason.key === "theporndb-key-rejected" || reason.key === "stashdb-scope-unchosen" || reason.key === "stashdb-unbuilt";

/**
 * The reasons shown beside set-up progress, on the Status page and by Test: all of them once
 * set-up is finished; before, all but those the checklist's first two steps say (`ownChecklist`).
 */
export const besideChecklist = (reasons: AttentionReason[], finished: boolean) => (finished ? reasons : reasons.filter((r) => !ownChecklist(r)));

/** The facts, read for the health route. The catalogue job's state is not read without either key. */
export async function readAttentionFacts(host: Host, now = Date.now()): Promise<AttentionFacts> {
  const [keySaved, thePornDBKeySaved] = await Promise.all([isSaved(readApiKey(host)), isSaved(readThePornDBKey(host))]);
  const [state, thePornDBFailure, usage, scan, record, work, scopeMissing, stashDbOn, unread] = await Promise.all([
    keySaved || thePornDBKeySaved ? readState(host) : null,
    thePornDBKeySaved ? thePornDBSyncFailure(host).catch(() => null) : null,
    kvUsage(host.kv),
    scanStateForPage(host),
    readSetup(host.kv),
    readWorkFacts(host),
    keySaved ? stashDbScopeMissing(host).catch(() => null) : null,
    stashdbOn(host).catch(() => true),
    readUnread(host),
  ]);
  return attentionFacts({ unread, keySaved, thePornDBKeySaved, record, state, thePornDBFailure, usage, scan, work, now, scopeMissing, stashDbOn });
}
