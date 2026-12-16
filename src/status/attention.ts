// What needs the Owner: the one list behind the Status page's Needs attention panel and the health
// route (`/ether/health`), so the two cannot disagree. It holds only what the Owner can fix: no
// StashDB key, a key StashDB rejected, a sync that failed, storage nearly full, a scan of their
// folders held back, a Background work task wanted for more than twice its period without a
// step. A number the Owner cannot act on (estimated Scene counts, a daily limit reached) is a row
// on a page, never a reason.
//
// The key's two reasons are set-up step 1 not being done (`keyState`, `setup.ts`). While the
// checklist is on the Status page its first step says them, so the page and Test leave them out
// until set-up is finished (`besideChecklist`); health gives them always, so a fresh install is
// never reported well.
//
// The health route, the Status page and Test each read what they need in their own way; all three
// turn it into the facts here (`attentionFacts`), so a new fact is added in one place.
//
// Ether calls health often with a 5 s limit (`kit/check.go`), and gives a view 2 s, so the facts
// are small reads and no network: one secret, the set-up record, the catalogue job's state, the
// scan's state, Background work's state and `kv.usage()`. A sync's trouble comes from the catalogue job's last error, which
// a successful step clears.

import { KEY_PLACE } from "../catalogue/integration.ts";
import { readApiKey, readState, type CatalogueState } from "../catalogue/job.ts";
import { n } from "../numbers.ts";
import type { Host, KvUsage } from "../host.ts";
import { readScanState, type HeldLoss, type ScanState } from "../local/scan.ts";
import { describeUsage, fullness, kvUsage, NEAR_FULL } from "../storage.ts";
import { keyState, readSetup, type KeyState, type SetupRecord } from "./setup.ts";
import { readWorkFacts, type WorkState } from "../work/job.ts";
import { overdueTasks, type Overdue } from "../work/status.ts";

export interface AttentionFacts {
  key: KeyState;
  lastError: CatalogueState["lastError"];
  usage: KvUsage | null;
  held: HeldLoss | undefined;
  /** Background work's tasks wanted more than twice their period without a step. */
  overdue: Overdue[];
}

/** What a route has read; the catalogue job's state may be left unread (null) when no key is saved. */
export interface AttentionRead {
  keySaved: boolean;
  record: SetupRecord;
  state: Pick<CatalogueState, "lastError"> | null;
  usage: KvUsage | null;
  scan: Pick<ScanState, "held">;
  work: WorkState;
  now: number;
}

/** The facts in what was read. */
export const attentionFacts = (read: AttentionRead): AttentionFacts => ({
  key: keyState(read.keySaved, read.record),
  lastError: read.state?.lastError ?? null,
  usage: read.usage,
  held: read.scan.held,
  overdue: overdueTasks(read.work, read.now),
});

export interface AttentionReason {
  key: "key-missing" | "key-rejected" | "sync-failed" | "storage-full" | "scan-held" | `work-overdue-${string}`;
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
  if (facts.key === "missing") reasons.push({ key: "key-missing", label: "StashDB API key", text: `Add your StashDB API key on ${KEY_PLACE}.`, tone: "warning" });
  else if (facts.key === "rejected") reasons.push({ key: "key-rejected", label: "StashDB API key", text: `StashDB rejected the API key; check it on ${KEY_PLACE}.`, tone: "negative" });
  else if (lastError) {
    const why = lastError.message.replace(/\.+$/, "");
    reasons.push({ key: "sync-failed", label: "Last sync failed", text: `The last StashDB sync failed (${lastError.at}): ${why}. It is tried again within the hour.`, tone: "negative" });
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
const ownChecklist = (reason: AttentionReason) => reason.key === "key-missing" || reason.key === "key-rejected";

/**
 * The reasons shown beside set-up progress, on the Status page and by Test: all of them once
 * set-up is finished; before, all but the key's, which the checklist's first step says.
 */
export const besideChecklist = (reasons: AttentionReason[], finished: boolean) => (finished ? reasons : reasons.filter((r) => !ownChecklist(r)));

/** The facts, read for the health route. The catalogue job's state is not read without a key. */
export async function readAttentionFacts(host: Host, now = Date.now()): Promise<AttentionFacts> {
  const keySaved = (await readApiKey(host)) !== null;
  const [state, usage, scan, record, work] = await Promise.all([keySaved ? readState(host) : null, kvUsage(host.kv), readScanState(host), readSetup(host.kv), readWorkFacts(host)]);
  return attentionFacts({ keySaved, record, state, usage, scan, work, now });
}
