// Ether's setup wizard (Plugin setup, Ether v0.4, ether#1358): the steps the manifest declares in
// `contributes.setup.steps`, and the routes they call. The wizard walks the same six steps as the
// Status page's checklist (`setup.ts`), plus the optional folder grant, and reads the same record.
// Two pass sooner than the checklist calls them done, because the wizard is open only while the
// Owner works through it: the build once it is running (the checklist waits for it to finish), and
// sources once Ether lists an indexer (the checklist waits for one to answer a search).
//
// | Step | The wizard does | Passes when |
// |---|---|---|
// | stashdb | Connect a Catalogue source: StashDB's key and ThePornDB's token, then **Check the keys** (`SETUP_SOURCE_TEST`) | a key is saved and each saved one is accepted |
// | import | the StashDB, ThePornDB and What to import tabs' fields; optional | the Owner continues |
// | build | **Build the Catalogue** (`SETUP_BUILD_ACTION`), then checks every 4 s | the first build is running; ThePornDB alone: Build was pressed, or a new Scene kept |
// | sources | a link to Ether's Sources, then checks every 4 s | Ether lists an enabled indexer |
// | folders | Ether's folder picker; optional | the Owner continues |
// | stashflow | a link to Ether's Apps, where the Owner turns the adapter on, and an app sign-in for a Viewer; then checks every 4 s | an app's request (StashFlow or Kodi) was served |
// | play | checks every 4 s | a Viewer's app reported a play |
//
// A test has 20 s and answers `{ok, detail}` (`TestSetupStep`, `internal/plugins/setup.go`); a step
// that `waitFor`s is checked every 4 s while the drawer is open, so each test reads two small
// records at most and never the network, except the key's own test. Ether records each answer;
// only a change is written again.
//
// `stashdb` is the one required step: Ether keeps the plugin's Scenes hidden and their sync stopped
// until it passes or the Owner skips it (`SetupBlockers`), and without a key there is no Catalogue.
// It keeps the key it had when it took StashDB's key alone: Ether stores a step's result by its key
// (`plugins_setup`, `internal/plugins/setup.go`), so a new one would hide every installed
// plugin's Scenes again until the step passed. Its test asks each saved key's source and names, in
// `fields`, the one that refused (Ether shows it beside that field, `SetupWizard.tsx`).
//
// With a ThePornDB token alone the build is ThePornDB's Recent days (`theporndb/widening.ts`):
// the action runs that walk now and says what comes after it, the test passes once it was pressed
// (or a Scene kept) and gives its progress, and the step's body says what it imports.
//
// **Said once**: Ether shows the step's body, then the action's `detail`, then the test's when it
// differs from the action's (`SetupWizard.tsx`, v0.4.1). So the first build's action and its waiting
// test answer the same sentence (`FIRST_BUILD_STARTS`), and no detail repeats the body.

import type { Host } from "../host.ts";
import { n } from "../numbers.ts";
import { newScenesAction, syncNowAction, thePornDBOnlyInstall } from "../catalogue/sync-now.ts";
import { plainCaught } from "../plain-failure.ts";
import { listedIndexers } from "../playback/indexers.ts";
import { buildingNow } from "./page.ts";
import { APP_SERVED, noteKeyAnswer, noteSetup, readSetup } from "./setup.ts";
import { carryOnOnceAccepted, newScenesStopped } from "./stopped-sync.ts";
import { readWorkFacts } from "../work/job.ts";
import { readState } from "../catalogue/state.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { StashDBError } from "../stashdb/client.ts";
import { checkThePornDBKey, readThePornDBKey, THEPORNDB_KEY_PLACE } from "../theporndb/key.ts";
import { KEY_PLACE } from "../catalogue/integration.ts";
import { windowProgress } from "../theporndb/widening.ts";
import { buildTime, FIRST_BUILD_STARTS, NEW_SCENES_START, NO_NEW_DAYS, readStashDbScope, stashDbScopeMissing } from "../catalogue/scope.ts";

export const SETUP_SOURCE_TEST = "/ether/v1/setup/catalogue";
export const SETUP_BUILD_ACTION = "setup-build";
export const SETUP_BUILD_TEST = "/ether/v1/setup/build";
export const SETUP_SOURCES_TEST = "/ether/v1/setup/sources";
export const SETUP_CONNECTED_TEST = "/ether/v1/setup/connected";
export const SETUP_PLAY_TEST = "/ether/v1/setup/play";

/**
 * A step test's answer as Ether reads it (`SetupTestResult`), and a setup action's
 * (`RunSetupAction`): `detail` is shown in the step; an action's `ok: false` shows it as an error.
 */
export interface SetupReply {
  ok: boolean;
  detail: string;
  /** A settings field's key to what is wrong with it, shown beside the field. */
  fields?: Record<string, string>;
}

/** An action's answer may also name a job for Ether to start, as Run now's does (`runTaskAnswer`). */
export interface SetupActionReply extends SetupReply {
  job?: string;
}

/**
 * Connect a Catalogue source: each saved key asked of its source (and noted for the checklist),
 * passing when at least one is saved and every saved one is accepted.
 */
export async function sourceTest(host: Host): Promise<SetupReply> {
  const [stashdbKey, thePornDBKey] = await Promise.all([readApiKey(host), readThePornDBKey(host)]);
  if (!stashdbKey && !thePornDBKey) return { ok: false, detail: "Save a StashDB API key, a ThePornDB API token, or both, then press Check the keys." };
  const said: string[] = [];
  const fields: Record<string, string> = {};
  let ok = true;
  if (stashdbKey) {
    try {
      await stashdbFor(host, stashdbKey).check();
      await noteKeyAnswer(host, true);
      said.push("StashDB accepted the key.");
    } catch (caught) {
      ok = false;
      if (caught instanceof StashDBError && caught.failure === "key_rejected") {
        await noteKeyAnswer(host, false);
        said.push("StashDB rejected the key.");
        fields.stashdbApiKey = "StashDB rejected this key.";
      } else said.push(`${plainCaught(host, "Check the keys", caught).words}, so its key was not checked. Check the keys again in a few minutes.`);
    }
  }
  const tpdb = thePornDBKey ? await checkThePornDBKey(host) : null;
  if (tpdb?.answer === "accepted") said.push("ThePornDB accepted the API token.");
  else if (tpdb?.answer === "rejected") {
    ok = false;
    said.push("ThePornDB rejected the API token.");
    fields.theporndbApiKey = "ThePornDB rejected this token.";
  } else if (tpdb?.busy) {
    // No fault, and a failed required step would hide the libraries: the next request notes ThePornDB's answer.
    said.push("The ThePornDB API token is saved.");
  } else if (tpdb) {
    ok = false;
    said.push(tpdb.why);
  }
  const detail = ok ? `${said.join(" ")} Continue to the next step.` : said.join(" ");
  return Object.keys(fields).length ? { ok, detail, fields } : { ok, detail };
}

const AFTER_NEW_SCENES = "The first Scenes show within a minute, and each new day is added as it ends. Carry on with the next steps.";

/** Why the build stands still: its source's last answer refused the saved key; null when it did not. With both keys, ThePornDB's Scenes still come in. */
async function buildRefused(host: Host): Promise<string | null> {
  const record = await readSetup(host.kv);
  const alone = await thePornDBOnlyInstall(host);
  if (alone ? record.thePornDB !== "rejected" : record.key !== "rejected" || (await readApiKey(host)) === null) return null;
  return `${alone ? "ThePornDB rejected the API token" : "StashDB rejected the API key"}, so its Scenes are not being imported. Correct it in the first step, then press Build the Catalogue.`;
}

/** **Build the Catalogue**, as the Status page's button, in the words the wizard shows. */
export async function setupBuildAction(host: Host, now = Date.now()): Promise<SetupActionReply> {
  // A refused key may have been corrected since: its source is asked again.
  if ((await buildRefused(host)) !== null) {
    await carryOnOnceAccepted(host, () => sourceTest(host), now);
    const refused = await buildRefused(host);
    if (refused !== null) return { ok: false, detail: refused };
  }
  if (await thePornDBOnlyInstall(host)) {
    const answer = await newScenesAction(host, now);
    if (!("job" in answer) || !answer.job) return { ok: true, detail: `${answer.toast.text}.` };
    return { ok: true, detail: AFTER_NEW_SCENES, job: answer.job };
  }
  if ((await readApiKey(host)) === null) {
    return { ok: false, detail: `Connect a Catalogue source first: a StashDB API key on ${KEY_PLACE}, or a ThePornDB API token on ${THEPORNDB_KEY_PLACE}.` };
  }
  const answer = await syncNowAction(host, now);
  return { ok: answer.toast.kind !== "error", detail: answer.toast.text.replace(/\.?$/, "."), ...("job" in answer && answer.job ? { job: answer.job } : {}) };
}

/**
 * The build step passes once the first build is running, with how far it has got; until then it
 * waits, checking every 4 s (background work takes the build within a minute or two).
 */
export async function buildTest(host: Host): Promise<SetupReply> {
  const refused = await buildRefused(host);
  if (refused !== null) return { ok: false, detail: refused };
  if (await thePornDBOnlyInstall(host)) {
    const [{ newScenes }, record, work] = await Promise.all([windowProgress(host, Date.now()), readSetup(host.kv), readWorkFacts(host)]);
    const imported = record.newScenesKept !== undefined || record.studioImported !== undefined;
    if (newScenes === null) return { ok: imported, detail: `${NO_NEW_DAYS}.` };
    if (!imported && newScenesStopped(work, record)) return { ok: false, detail: `${NEW_SCENES_START}.` };
    if (record.newScenesAsked === undefined && !imported) return { ok: false, detail: "Press Build the Catalogue to start." };
    return { ok: true, detail: `New ThePornDB Scenes: ${newScenes}.` };
  }
  const scopeMissing = (await readApiKey(host)) !== null ? await stashDbScopeMissing(host) : null;
  if (scopeMissing !== null) return { ok: false, detail: `${scopeMissing}.` };
  const [record, state] = await Promise.all([readSetup(host.kv), readState(host).catch(() => null)]);
  if (record.buildFinished !== undefined) return { ok: true, detail: "The Catalogue is built. It syncs every hour from now on." };
  if (record.buildStarted === undefined) return { ok: false, detail: "Press Build the Catalogue to start." };
  const building = state ? buildingNow(state) : null;
  return building ? { ok: true, detail: `Building: ${building} so far. ${buildTime(await readStashDbScope(host))} and carries on after you close this.` } : { ok: false, detail: `${FIRST_BUILD_STARTS}.` };
}

/** The sources step passes once Ether lists an enabled indexer. */
export async function sourcesTest(host: Host): Promise<SetupReply> {
  const indexers = await listedIndexers(host);
  // Null when Ether's listing failed: the step checks again in a few seconds.
  if (indexers === null) return { ok: false, detail: "Ether did not list its indexers. Checking again." };
  if (indexers.length === 0) return { ok: false, detail: "No indexer is set up in Ether yet. Add one in Sources, then come back here." };
  await noteSetup(host, "indexerListed");
  const { indexerSearched, indexerAnswered } = await readSetup(host.kv);
  const unanswered = indexerSearched !== undefined && indexerAnswered === undefined ? " None has answered a search yet." : "";
  const names = indexers.map((i) => i.indexer ?? i.indexerId ?? "unnamed");
  const shown = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${n(names.length - 3)} more` : names.join(", ");
  const listed = `Ether has ${n(indexers.length)} ${indexers.length === 1 ? "indexer" : "indexers"}: ${shown}`;
  if (await debridOn(host)) return { ok: true, detail: `${listed}, and a debrid service.${unanswered}` };
  // Ether tells a plugin whether debrid is on, not whether a Usenet provider is set up.
  const usenet = indexers.some((i) => i.kind === "newznab");
  return {
    ok: true,
    detail: `${listed}. ${usenet ? "Usenet releases play through your Usenet provider; add a debrid service in Sources to play torrents too." : "Add a debrid service in Sources: torrents play through it."}${unanswered}`,
  };
}

/** Whether the owner's debrid service is on (`sources.resolve({kind: "debrid"})`, Ether v0.3.19). */
async function debridOn(host: Host): Promise<boolean> {
  try {
    const answer = (await host.sources?.resolve({ kind: "debrid" })) as { enabled?: boolean } | undefined;
    return answer?.enabled === true;
  } catch {
    return false;
  }
}

/**
 * The connect step passes once StashFlow or Kodi has reached the plugin, or a Scene has played in
 * Vela. The first is also the only proof the Stash app is on in Ether's Apps: Ether starts a plugin's adapter turned off and
 * tells the plugin nothing of the switch, and while it is off the step's sign-in fails with "app
 * unavailable" (ether#1358, reported there on v0.4.0).
 */
export async function connectedTest(host: Host): Promise<SetupReply> {
  const record = await readSetup(host.kv);
  return record[APP_SERVED] !== undefined
    ? { ok: true, detail: "An app has connected." }
    : { ok: false, detail: "Waiting for StashFlow, Kodi or Vela. In StashFlow, add a server with the sign-in's Server address and Access token (Bearer Token). If the sign-in says app unavailable, Stash is still off in Apps. In Vela, play a Scene." };
}

/** The last step passes once a Scene has played. */
export async function playTest(host: Host): Promise<SetupReply> {
  const record = await readSetup(host.kv);
  return record.scenePlayed !== undefined ? { ok: true, detail: "A Scene has played. You are set up." } : { ok: false, detail: "Waiting for a Scene to play." };
}
