// The Test button in Ether's drawer (`/ether/test`): the set-up checklist's verdict in a sentence
// or two (`setupVerdict`, `setup.ts`), from the facts the Status page reads, so the two cannot
// disagree. Either the one problem and its fix, or the next set-up step, or "Working" with the
// number of Scenes Available and the last sync.
//
// Unlike a page, Test has time for the network, so it makes four live checks first:
//
// - **The keys.** StashDB is asked, and its answer is recorded for step 1 (`noteKeyAnswer`); so is
//   ThePornDB's, when a token is saved. No key for either source, a rejected one (named) or no
//   answer from StashDB is the whole message: nothing else can be checked.
// - **Left-out Tag and Studio names** the install's sources do not know (StashDB's, ThePornDB's,
//   or with both keys those neither knows; `scopeNamesNote`) are named and fail Test, since an
//   unknown name leaves nothing out.
// - **The ThePornDB token**, when one is saved: accepted or not is said either way, and a token
//   ThePornDB rejects or could not check fails Test. Nothing is said when only its pace is taken.
// - **The Hint providers** that are on. One that is down is counted in a few words and does not
//   fail Test: Play and the jobs carry on without it.
//
// Test is not ok when the key does not work, a left-out name is unknown, or the problem is one
// the Status page shows as an error (StashDB's or ThePornDB's last sync failed). A warning there (storage nearly full,
// a scan held back) is said and leaves Test ok; storage nearly full is added to any other verdict
// too. All being well, storage, waiting Scenes, retries and learned words are not mentioned: they
// are rows on the Status and Diagnostics pages.

import { readState } from "../catalogue/state.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { scopeNamesNote } from "../catalogue/filters.ts";
import { parseAddonJson, PROVIDERS, providerOn, type HintProvider } from "../hints/providers.ts";
import { HINT_TIMEOUT_MS } from "../hints/tpb.ts";
import type { Host } from "../host.ts";
import { fetchAll } from "../http-many.ts";
import { scanStateForPage } from "../local/scan.ts";
import { readCounts } from "../stash/counts.ts";
import { StashDBError } from "../stashdb/client.ts";
import { kvUsage } from "../storage.ts";
import { attentionFacts, attentionReasons, besideChecklist, readUnread } from "./attention.ts";
import { readWorkFacts } from "../work/job.ts";
import { availableAndSynced, buildingNow } from "./page.ts";
import { thePornDBOnlyCounts, type ThePornDBOnlyCounts } from "../theporndb/catalogue-counts.ts";
import { indexersListed, noteFinished, noteKeyAnswer, nothingYet, readSetup, setupProgress, setupVerdict, sourceConnected } from "./setup.ts";
import { readThePornDBSync, thePornDBSyncFailure } from "../theporndb/sync.ts";
import { thePornDBTestNote } from "../theporndb/key.ts";
import { windowProgress } from "../theporndb/widening.ts";
import { newScenesStopped, stashDbStopped } from "./stopped-sync.ts";
import { stashdbOn } from "../catalogue/integration.ts";
import { plainCaught } from "../plain-failure.ts";
import { readStashDbScope, stashDbScopeMissing } from "../catalogue/scope.ts";

/**
 * The Integrations card's Test connection (`TEST_ROUTE`, POSTed with no body): StashDB asked with
 * the saved key, its answer noted for set-up step 1 as Test notes it. Ether shows only `ok`; the
 * message is the add-on's own (a provider's could carry credentials, so Ether drops it).
 */
export async function integrationTest(host: Host): Promise<TestAnswer> {
  try {
    const key = await readApiKey(host);
    if (!key) return { ok: false, message: "No StashDB API key is saved." };
    await stashdbFor(host, key).check();
    await noteKeyAnswer(host, true);
    return { ok: true, message: "StashDB accepted the key." };
  } catch (caught) {
    if (caught instanceof StashDBError && caught.failure === "key_rejected") {
      await noteKeyAnswer(host, false);
      return { ok: false, message: "StashDB rejected the API key." };
    }
    return { ok: false, message: `${plainCaught(host, "StashDB's Test connection", caught).words}, so the key was not checked. Try again in a few minutes.` };
  }
}

export interface TestAnswer {
  ok: boolean;
  message: string;
}

/**
 * The key's test, for StashDB's card and the setup wizard's first step alike: the card shows only
 * `ok` (it drops a provider's words, which may carry credentials); the wizard shows `detail`, after
 * Ether masks the add-on's known secrets in it (`TestSetupStep`).
 */
export async function keyTest(host: Host): Promise<TestAnswer & { detail: string }> {
  const answer = await integrationTest(host);
  return { ...answer, detail: answer.ok ? "StashDB accepted the key. Continue to the next step." : answer.message };
}

/** What Ether shows the Owner who pressed Test (`{ok, message}`, `kit/check.go`). */
export async function testVerdict(host: Host, now = Date.now()): Promise<TestAnswer> {
  const key = await readApiKey(host);
  if (key) {
    try {
      await stashdbFor(host, key).check();
      await noteKeyAnswer(host, true);
    } catch (caught) {
      // A StashDB problem is a failed test, never a plugin error (plan §4.1).
      if (!(caught instanceof StashDBError) || caught.failure !== "key_rejected") {
        return { ok: false, message: `${plainCaught(host, "Test", caught).words}, so the key was not checked. Press Test again in a few minutes.` };
      }
      await noteKeyAnswer(host, false);
    }
  }
  // ThePornDB's token is asked before the record is read: its answer is noted there (`thePornDBFor`).
  const tpdb = await thePornDBTestNote(host);

  const [state, record, usage, scan, counts, work, thePornDBSync, thePornDBFailure, scopeMissing, stashDbOn] = await Promise.all([
    key || tpdb ? readState(host) : null,
    readSetup(host.kv),
    kvUsage(host.kv),
    scanStateForPage(host),
    readCounts(host, ["availability"]).catch(() => null),
    readWorkFacts(host),
    readThePornDBSync(host).catch(() => null),
    thePornDBSyncFailure(host).catch(() => null),
    key ? stashDbScopeMissing(host).catch(() => null) : null,
    stashdbOn(host).catch(() => true),
  ]);
  const saved = { keySaved: key !== null, thePornDBKeySaved: tpdb !== null };
  // Only with ThePornDB alone does a step or the verdict go by its days.
  const newDays = !key && tpdb ? await windowProgress(host, now).catch(() => ({})) : {};
  const setupFacts = { ...saved, record, building: state ? buildingNow(state) : null, scopeMissing, scope: await readStashDbScope(host), ...newDays, stopped: key ? stashDbStopped(state) : newScenesStopped(work, record), ...(await indexersListed(host, record)) };
  const progress = setupProgress(setupFacts);
  await noteFinished(host, record, progress, now);
  const facts = attentionFacts({ unread: await readUnread(host), ...saved, record, state, thePornDBFailure, usage, scan, work, now, scopeMissing, stashDbOn });
  const reasons = besideChecklist(attentionReasons(facts), progress.finished);
  const problem = reasons[0];
  // ThePornDB's sentence, unless step 1 or a reason says its rejection already.
  const tpdbNote = tpdb?.text && facts.keys.thePornDB !== "rejected" ? { ok: tpdb.ok, text: tpdb.text } : null;
  // No key, or a rejected one, is the whole message, since nothing else can be checked: step 1's
  // instruction while the checklist is drawn, the key's reason once set-up is finished.
  if (!sourceConnected(facts.keys)) {
    const message = setupVerdict(progress, { problem: problem?.text, available: null, synced: null });
    return { ok: false, message: tpdbNote ? `${message} ${tpdbNote.text}` : message };
  }

  // As the Status page: Ether's own count, and ThePornDB's sync's of those Available, where StashDB's sync gives none.
  const alone = tpdb !== null && (key === null || state?.scenesInEther === undefined) ? await thePornDBOnlyCounts(host).catch(() => ({}) as ThePornDBOnlyCounts) : {};
  const { share, synced } = availableAndSynced(state, counts, now, thePornDBSync?.lastFinished, alone);
  const parts = [setupVerdict(progress, { problem: problem?.text, available: share, synced, empty: nothingYet(setupFacts) })];
  let ok = problem?.tone !== "negative";
  // Storage nearly full is said whatever else is: it explains Releases going missing.
  const storage = reasons.find((r) => r.key === "storage-full");
  if (storage && storage !== problem) parts.push(storage.text);
  const names = await scopeNamesNote(host).catch(() => null);
  if (names) {
    parts.push(names);
    ok = false;
  }
  const hints = await hintProvidersNote(host).catch(() => null);
  if (hints) parts.push(hints);
  if (tpdbNote) {
    parts.push(tpdbNote.text);
    ok &&= tpdbNote.ok;
  }
  return { ok, message: parts.join(" ") };
}

/**
 * "1 of 3 Hint providers did not answer.", of the providers that are on, each asked for its
 * manifest in one parallel round. Null when all answered, or none is on.
 */
async function hintProvidersNote(host: Host): Promise<string | null> {
  const on: HintProvider[] = [];
  for (const p of Object.values(PROVIDERS)) if (await providerOn(host, p.id)) on.push(p);
  if (on.length === 0) return null;
  const answers = await fetchAll(host.http, on.map((p) => ({ url: `${p.base}/manifest.json`, timeoutMs: HINT_TIMEOUT_MS * 2 })));
  const down = answers.filter((a) => {
    try {
      return a.response?.status !== 200 || typeof (parseAddonJson(a.response.body) as { id?: unknown }).id !== "string";
    } catch {
      return true;
    }
  }).length;
  return down > 0 ? `${down} of ${on.length} Hint ${on.length === 1 ? "provider" : "providers"} did not answer.` : null;
}
