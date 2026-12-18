// What needs the Owner: the one list behind the Status page's Needs attention panel and the health
// route (`/ether/health`), so the two cannot disagree. It holds only what the Owner can fix: no
// key for either Catalogue source, a key its source rejected (named), StashDB's key removed from an
// install whose Catalogue holds StashDB's Scenes while ThePornDB's token stays, a StashDB or
// ThePornDB sync that failed (with its key saved and not rejected, ThePornDB's card on), storage nearly full, a scan of their
// folders held back, a Background work task wanted for more than twice its period without a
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

import { KEY_PLACE } from "../catalogue/integration.ts";
import { readState, type CatalogueState } from "../catalogue/job.ts";
import { readApiKey } from "../stashdb/key.ts";
import { n } from "../numbers.ts";
import type { Host, KvUsage } from "../host.ts";
import { readScanState, type HeldLoss, type ScanState } from "../local/scan.ts";
import { describeUsage, fullness, kvUsage, NEAR_FULL } from "../storage.ts";
import { readSetup, sourceKeys, type SetupRecord, type SourceKeys } from "./setup.ts";
import { readThePornDBKey, THEPORNDB_KEY_PLACE } from "../theporndb/key.ts";
import { KEY_REMOVED_TEXT } from "../theporndb/key-removed.ts";
import { THEPORNDB_KEY_REJECTED } from "../theporndb/refusals.ts";
import { thePornDBSyncFailure, type SyncState } from "../theporndb/sync.ts";
import { readWorkFacts, type WorkState } from "../work/job.ts";
import { overdueTasks, type Overdue } from "../work/status.ts";

export interface AttentionFacts {
  /** Each Catalogue source's key: missing, rejected or ok. */
  keys: SourceKeys;
  lastError: CatalogueState["lastError"];
  /** Why ThePornDB's last sync stopped, and when (ms; absent in an older state); null when it did not. */
  thePornDBLastError: { message: string; at?: number } | null;
  usage: KvUsage | null;
  held: HeldLoss | undefined;
  /** Background work's tasks wanted more than twice their period without a step. */
  overdue: Overdue[];
  /** StashDB's key removed while the Catalogue holds StashDB's Scenes and a ThePornDB token is saved (`key-removed.ts`). */
  stashDbKeyRemoved: boolean;
}

/** What a route has read; the catalogue job's state may be left unread (null) when neither key is saved. */
export interface AttentionRead {
  keySaved: boolean;
  thePornDBKeySaved: boolean;
  record: SetupRecord;
  state: Pick<CatalogueState, "lastError" | "scenesSince" | "run"> | null;
  /** ThePornDB's last sync failure while its sync would run (`thePornDBSyncFailure`); null otherwise. */
  thePornDBFailure: Pick<SyncState, "lastError" | "failedAt"> | null;
  usage: KvUsage | null;
  scan: Pick<ScanState, "held">;
  work: WorkState;
  now: number;
}

/** The facts in what was read. */
export const attentionFacts = (read: AttentionRead): AttentionFacts => ({
  keys: sourceKeys(read),
  lastError: read.state?.lastError ?? null,
  thePornDBLastError: read.thePornDBFailure?.lastError ? { message: read.thePornDBFailure.lastError, ...(read.thePornDBFailure.failedAt !== undefined ? { at: read.thePornDBFailure.failedAt } : {}) } : null,
  usage: read.usage,
  held: read.scan.held,
  overdue: overdueTasks(read.work, read.now),
  stashDbKeyRemoved: !read.keySaved && read.thePornDBKeySaved && !!read.state && (read.state.scenesSince !== null || read.state.run !== null),
});

export interface AttentionReason {
  key: "key-missing" | "key-rejected" | "theporndb-key-rejected" | "stashdb-key-removed" | "sync-failed" | "theporndb-sync-failed" | "storage-full" | "scan-held" | `work-overdue-${string}`;
  /** What it is about, in a few words. */
  label: string;
  /** What is wrong and what to do, as sentences. */
  text: string;
  tone: "negative" | "warning";
}

/** The reasons these facts give, in the order the Owner should read them. */
export function attentionReasons(facts: AttentionFacts): AttentionReason[] {
  const reasons: AttentionReason[] = [];
  const { lastError, usage, held } = facts;
  const { keys } = facts;
  if (keys.stashdb === "missing" && keys.thePornDB === "missing") {
    reasons.push({ key: "key-missing", label: "Catalogue source", text: `Add a StashDB API key on ${KEY_PLACE}, or a ThePornDB API token on ${THEPORNDB_KEY_PLACE}.`, tone: "warning" });
  }
  if (keys.stashdb === "rejected") reasons.push({ key: "key-rejected", label: "StashDB API key", text: `StashDB rejected the API key; check it on ${KEY_PLACE}.`, tone: "negative" });
  if (keys.thePornDB === "rejected") reasons.push({ key: "theporndb-key-rejected", label: "ThePornDB API token", text: `ThePornDB rejected the API token; check it on ${THEPORNDB_KEY_PLACE}.`, tone: "negative" });
  if (facts.stashDbKeyRemoved) reasons.push({ key: "stashdb-key-removed", label: "StashDB API key", text: `${KEY_REMOVED_TEXT}. Add it again on ${KEY_PLACE}.`, tone: "warning" });
  if (keys.stashdb === "ok" && lastError) {
    const why = lastError.message.replace(/\.+$/, "");
    reasons.push({ key: "sync-failed", label: "StashDB sync failed", text: `The last StashDB sync failed (${lastError.at}): ${why}. It is tried again within the hour.`, tone: "negative" });
  }
  // A rejected token says so in its own reason; a removed one is no failure (the Catalogue panel's ThePornDB row says it).
  const tpdbError = facts.thePornDBLastError;
  if (keys.thePornDB === "ok" && tpdbError && tpdbError.message !== THEPORNDB_KEY_REJECTED) {
    const when = tpdbError.at !== undefined ? ` (${new Date(tpdbError.at).toISOString()})` : "";
    reasons.push({ key: "theporndb-sync-failed", label: "ThePornDB sync failed", text: `The last ThePornDB sync failed${when}: ${tpdbError.message.replace(/\.+$/, "")}. It is tried again within the hour.`, tone: "negative" });
  }
  if (usage && fullness(usage) >= NEAR_FULL) {
    reasons.push({ key: "storage-full", label: "Storage", text: `Storage is ${Math.round(fullness(usage) * 100)}% full; old Releases are being dropped. ${describeUsage(usage)}`, tone: "warning" });
  }
  if (held) {
    const files = `${n(held.files)} ${held.files === 1 ? "file" : "files"}`;
    reasons.push({ key: "scan-held", label: "Local library scan", text: `A scan of your folders is held back: ${files} would be marked Missing. Confirm the loss on the Local library page.`, tone: "warning" });
  }
  for (const task of facts.overdue) {
    reasons.push({ key: `work-overdue-${task.id}`, label: "Background work", text: `${task.name} has waited ${task.waited} to run, more than twice its usual wait. Press its Run now under Background work.`, tone: "warning" });
  }
  return reasons;
}

/** The reasons the set-up checklist's first step says itself. */
const ownChecklist = (reason: AttentionReason) => reason.key === "key-missing" || reason.key === "key-rejected" || reason.key === "theporndb-key-rejected";

/**
 * The reasons shown beside set-up progress, on the Status page and by Test: all of them once
 * set-up is finished; before, all but the key's, which the checklist's first step says.
 */
export const besideChecklist = (reasons: AttentionReason[], finished: boolean) => (finished ? reasons : reasons.filter((r) => !ownChecklist(r)));

/** The facts, read for the health route. The catalogue job's state is not read without either key. */
export async function readAttentionFacts(host: Host, now = Date.now()): Promise<AttentionFacts> {
  const [keySaved, thePornDBKeySaved] = await Promise.all([readApiKey(host).then((k) => k !== null), readThePornDBKey(host).then((k) => k !== null)]);
  const [state, thePornDBFailure, usage, scan, record, work] = await Promise.all([
    keySaved || thePornDBKeySaved ? readState(host) : null,
    thePornDBKeySaved ? thePornDBSyncFailure(host) : null,
    kvUsage(host.kv),
    readScanState(host),
    readSetup(host.kv),
    readWorkFacts(host),
  ]);
  return attentionFacts({ keySaved, thePornDBKeySaved, record, state, thePornDBFailure, usage, scan, work, now });
}
