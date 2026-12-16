// Ether's setup wizard (Plugin setup, Ether v0.4, ether#1358): the steps the manifest declares in
// `contributes.setup.steps`, and the routes they call. The wizard walks the same six steps as the
// Status page's checklist (`setup.ts`), plus the optional folder grant, and reads the same record.
// Two pass sooner than the checklist calls them done, because the wizard is open only while the
// Owner works through it: the build once it is running (the checklist waits for it to finish), and
// sources once Ether lists an indexer (the checklist waits for one to answer a search).
//
// | Step | The wizard does | Passes when |
// |---|---|---|
// | stashdb | the key field, then **Check the key** (`TEST_ROUTE`, shared with StashDB's card) | StashDB accepts the key |
// | import | the What to import fields; optional | the Owner continues |
// | build | **Build the Catalogue** (`SETUP_BUILD_ACTION`), then checks every 4 s | the first build is running |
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
// `stashdb` is the one required step: Ether keeps the add-on's Scenes hidden and their sync stopped
// until it passes or the Owner skips it (`SetupBlockers`), and without a key nothing can be built.

import type { Host } from "../host.ts";
import { readState } from "../catalogue/job.ts";
import { n } from "../numbers.ts";
import { syncNowAction } from "../catalogue/sync-now.ts";
import { listedIndexers } from "../playback/indexers.ts";
import { buildingNow } from "./page.ts";
import { APP_SERVED, readSetup } from "./setup.ts";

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
}

/** An action's answer may also name a job for Ether to start, as Run now's does (`runTaskAnswer`). */
export interface SetupActionReply extends SetupReply {
  job?: string;
}

const CARRIES_ON = "A full build takes hours and carries on after you close this.";

/** **Build the Catalogue**, as the Status page's button, in the words the wizard shows. */
export async function setupBuildAction(host: Host, now = Date.now()): Promise<SetupActionReply> {
  const answer = await syncNowAction(host, now);
  return { ok: answer.toast.kind !== "error", detail: answer.toast.text.replace(/\.?$/, "."), ...("job" in answer && answer.job ? { job: answer.job } : {}) };
}

/**
 * The build step passes once the first build is running, with how far it has got; until then it
 * waits, checking every 4 s (background work takes the build within a minute or two).
 */
export async function buildTest(host: Host): Promise<SetupReply> {
  const [record, state] = await Promise.all([readSetup(host.kv), readState(host).catch(() => null)]);
  if (record.buildFinished !== undefined) return { ok: true, detail: "The Catalogue is built. It syncs every hour from now on." };
  if (record.buildStarted === undefined) return { ok: false, detail: "Press Build the Catalogue to start." };
  const building = state ? buildingNow(state) : null;
  return building ? { ok: true, detail: `Building: ${building} so far. ${CARRIES_ON}` } : { ok: false, detail: "The build starts within a few minutes. This step finishes when it is running." };
}

/** The sources step passes once Ether lists an enabled indexer. */
export async function sourcesTest(host: Host): Promise<SetupReply> {
  const indexers = await listedIndexers(host);
  // Null when Ether's listing failed: the step checks again in a few seconds.
  if (indexers === null) return { ok: false, detail: "Ether did not list its indexers. Checking again." };
  if (indexers.length === 0) return { ok: false, detail: "No indexer is set up in Ether yet. Add one in Sources, then come back here." };
  const names = indexers.map((i) => i.indexer ?? i.indexerId ?? "unnamed");
  const shown = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${n(names.length - 3)} more` : names.join(", ");
  const listed = `Ether has ${n(indexers.length)} ${indexers.length === 1 ? "indexer" : "indexers"}: ${shown}`;
  if (await debridOn(host)) return { ok: true, detail: `${listed}, and a debrid service.` };
  // Ether tells a plugin whether debrid is on, not whether a Usenet provider is set up.
  const usenet = indexers.some((i) => i.kind === "newznab");
  return {
    ok: true,
    detail: usenet ? `${listed}. Usenet releases play through your Usenet provider; add a debrid service in Sources to play torrents too.` : `${listed}. Add a debrid service in Sources: torrents play through it.`,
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
 * The connect step passes once an app (StashFlow or Kodi) has reached the add-on. That is also the
 * only proof the Stash app is on in Ether's Apps: Ether starts a plugin's adapter turned off and
 * tells the plugin nothing of the switch, and while it is off the step's sign-in fails with "app
 * unavailable" (ether#1358, reported there on v0.4.0).
 */
export async function connectedTest(host: Host): Promise<SetupReply> {
  const record = await readSetup(host.kv);
  return record[APP_SERVED] !== undefined
    ? { ok: true, detail: "An app has connected." }
    : { ok: false, detail: "Waiting for an app. This step finishes when StashFlow or Kodi first connects. If the sign-in says app unavailable, Stash is still off in Apps." };
}

/** The last step passes once a Scene has played. */
export async function playTest(host: Host): Promise<SetupReply> {
  const record = await readSetup(host.kv);
  return record.scenePlayed !== undefined ? { ok: true, detail: "A Scene has played. You are set up." } : { ok: false, detail: "Waiting for a Scene to play." };
}
