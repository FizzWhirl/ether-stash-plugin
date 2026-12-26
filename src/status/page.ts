// The owner's page, "Status" (`/ether/view/status`, `contributes.pages`): what an Owner acts on.
// Until set-up is finished it leads with the checklist (`setup.ts`): six steps, each done or not,
// the first one not done saying what to do, with the Build the Catalogue button while there is a
// build to start; then Needs attention when something else needs them, and Catalogue once a build
// has started, and Background work once it has run. Once all six are done the checklist is one line for good (`workingLine`; a key
// later removed or rejected is a reason, not a step again) and the page is Needs attention
// (only when something needs them; `attention.ts`, the health route's reasons), Catalogue (Scenes
// in it, the last and next sync, Sync now, StashDB's Scope, ThePornDB's Recent days, and the
// removal task's figures, `scope/status.ts`), Playing
// (Scenes Available, new Scenes waiting, Prepared ahead today, the daily limit) and Background work (each task's last run and its Run
// now, `work/status.ts`). Every other number is on the Diagnostics page
// (`diagnostics.ts`). A ViewSpec document built from what was read (`statusSpec`), so a panel with
// nothing to say is not drawn: labels are `$t:` keys, everything that changes is data.
//
// **Cheap by design.** Ether gives a view 2 s (`DeadlineFor`) and refuses the model on it, and a
// string crossing the host boundary stays in the instance (#699). So rendering makes no network
// call and reads only small keys: at most 12 `kv.get`s and no `kv.list` (test/status.test.ts),
// `kv.usage`, the key's presence and the settings. Scenes Available is the Scene counts' own
// number (`stash/counts.ts`), the one StashFlow's filters show, never a read of the Release buckets.
// Scenes in Ether is Ether's own count, asked as the page opens (`heldInEther`, two short reads
// whatever the Catalogue holds): Scenes looked up between two hourly syncs count at once. The one each
// finished sync keeps in the catalogue's state (`scenesInEther`) stands in when Ether does not answer.
//
// **Only what Ether's console does not show.**
// Left out on purpose: the health word and calls (Ether's header and Activity tab), the stored item
// count (Settings, runtime limits), whether the StashDB key is saved (the Settings form) and
// running jobs with their progress (Background jobs; the first build's is on step 3, where a
// newcomer is looking). Ether shows no schedule times, so those are here. The build and sync
// buttons ask for the catalogue's build or sync, which Background work runs (`catalogue/sync-now.ts`);
// Ether's library sync does not.

import { readSettings, scopeIn, scopeMissing } from "../catalogue/scope.ts";
import { scopeRows } from "../scope/status.ts";
import type { Host } from "../host.ts";
import { SYNC_DUE_MS } from "../catalogue/job.ts";
import { indexProgress } from "../catalogue/index-state.ts";
import { stashDbWalkLeft } from "../catalogue/index-task.ts";
import { readState, type CatalogueState } from "../catalogue/state.ts";
import { filterKey, readFilters } from "../catalogue/filters.ts";
import { isSaved } from "../secret.ts";
import { readApiKey } from "../stashdb/key.ts";
import { n } from "../numbers.ts";
import { catalogueTask } from "../catalogue/work-task.ts";
import { KEY_PLACE, stashdbOn } from "../catalogue/integration.ts";
import { readCounts, type SceneCounts } from "../stash/counts.ts";
import { PREWARM_PER_DAY, preparesAhead, readPrewarmState, readQueue, utcDay, waiting } from "../playback/prewarm-queue.ts";
import { scanStateForPage } from "../local/scan.ts";
import { kvUsage } from "../storage.ts";
import { countsForPage, thePornDBCatalogueRows, type PageCounts } from "../theporndb/catalogue-counts.ts";
import { attentionFacts, attentionReasons, besideChecklist, readUnread } from "./attention.ts";
import { indexersListed, noteFinished, nothingYet, readSetup, setupProgress, workingLine, type SourceKeys } from "./setup.ts";
import { newScenesStopped, stashDbStopped } from "./stopped-sync.ts";
import { button, linked, linkedTable, otherPages, PAGES_PANEL, relative, row, table, when, whenIso, type LinkedRow, type PageRow, type Row } from "./view.ts";
import { readWorkFacts } from "../work/job.ts";
import { readThePornDBSync, thePornDBSyncFailure, thePornDBSyncRow } from "../theporndb/sync.ts";
import { thePornDBIndexProgress } from "../theporndb/index-state.ts";
import { readThePornDBKey, thePornDBOn } from "../theporndb/key.ts";
import { windowProgress } from "../theporndb/widening.ts";
import { UPKEEP } from "../work/chooser.ts";
import { isWanted, RUN_TASK_ACTION, workRows, type WorkRow } from "../work/status.ts";

export const STATUS_PAGE = "/ether/view/status";
/** The catalogue button (`/ether/action/catalogue`, `catalogue/sync-now.ts`): the build, then a sync. */
export const SYNC_ACTION = "catalogue";

/** A two-column table of the set-up steps, bound to `data.setup`. */
const steps = () => ({
  kind: "table",
  variant: "app",
  rows: { $: "setup" },
  rowKey: { $: "key" },
  columns: [
    { header: "$t:statusStep", cell: { kind: "text", field: { $: "label" } } },
    { header: "$t:statusNow", cell: { kind: "text", field: { $: "value" }, tone: { $: "tone" } } },
  ],
});

/** Background work's tasks: what, its last run, what it does, and its Run now button, bound to `data.work`. */
const workTable = () => ({
  kind: "table",
  variant: "app",
  rows: { $: "work" },
  rowKey: { $: "key" },
  columns: [
    { header: "$t:statusWhat", cell: { kind: "text", field: { $: "label" } } },
    { header: "$t:statusNow", cell: { kind: "text", field: { $: "value" }, tone: { $: "tone" } } },
    { header: "$t:statusDoes", cell: { kind: "text", field: { $: "does" }, tone: "muted" } },
    { header: "$t:statusRunNowHeader", srOnlyHeader: true, cell: { kind: "widget", widget: "ether.actionButton", props: { label: "$t:statusRunNow", action: RUN_TASK_ACTION, params: { task: { $: "key" } }, variant: "outline" } } },
  ],
});

export interface StatusShape {
  /** Set-up is finished: the checklist is one line, and Playing is drawn. */
  finished: boolean;
  /** A reason holds that the checklist does not say itself. */
  attention: boolean;
  /** The first build can be started or carried on: the checklist carries its button. */
  canBuild: boolean;
  /** A build has started: the Catalogue panel is drawn. */
  buildStarted: boolean;
  /** A build has finished: the Catalogue panel carries Sync now (else, once set-up is finished, Build the Catalogue while `canBuild`). */
  buildFinished: boolean;
  /** ThePornDB's Recent days are on: the Catalogue panel shows how far they are. */
  newScenes?: boolean;
  /** Background work has run: its panel is drawn before set-up is finished too. */
  workStarted: boolean;
  /** The Catalogue holds ThePornDB Scenes: the Catalogue panel says how their sync stands. */
  thePornDB?: boolean;
}

/**
 * The page's document for what there is to show. Until set-up is finished: the checklist, Needs
 * attention when a reason holds, Catalogue once a build has started. After: the one-line summary,
 * Needs attention when a reason holds, Catalogue, Playing. A block that depends on state is added
 * here, not hidden by a `when`, so an absent one leaves no trace in what Ether draws.
 */
export function statusSpec(show: StatusShape) {
  const checklist = { kind: "panel", title: "$t:statusSetupPanel", blocks: [steps(), ...(show.canBuild ? [button("$t:statusBuild", SYNC_ACTION)] : [])] };
  const attention = { kind: "panel", title: "$t:statusAttentionPanel", blocks: [linkedTable("attention")] };
  // Once set-up is finished the checklist and its build button are gone: a build not yet finished is started here.
  const catalogueButton = show.buildFinished ? [button("$t:statusSyncNow", SYNC_ACTION)] : show.finished && show.canBuild ? [button("$t:statusBuild", SYNC_ACTION)] : [];
  const catalogue = { kind: "panel", title: "$t:statusCataloguePanel", blocks: [table("catalogue"), ...catalogueButton] };
  const playing = { kind: "panel", title: "$t:statusPlayingPanel", blocks: [table("playing")] };
  const work = { kind: "panel", title: "$t:statusWorkPanel", blocks: [workTable()] };
  return {
    specVersion: 1,
    layout: "detail",
    header: [{ kind: "page-header", title: "$t:statusTitle", description: "$t:statusDescription" }],
    body: [
      ...(show.finished ? [{ kind: "text", content: { $: "summary" } }] : [checklist]),
      ...(show.attention ? [attention] : []),
      ...(show.finished || show.buildStarted || show.thePornDB || show.newScenes ? [catalogue] : []),
      ...(show.finished ? [playing] : []),
      ...(show.finished || show.workStarted ? [work] : []),
      PAGES_PANEL,
    ],
  };
}

// ---- Sections -----------------------------------------------------------------------------------

/**
 * When StashDB's last sync finished, and when the next is due: now while Background work has the
 * catalogue wanted (`work/state`), else `SYNC_DUE_MS` after the last finished. `named`: the rows say
 * StashDB, as ThePornDB's sync is on the panel too.
 */
function syncRows(state: CatalogueState, keySaved: boolean, on: boolean, wanted: boolean, scopeUnchosen: boolean, unbuilt: boolean, now: number, { named, keys }: { named: boolean; keys: SourceKeys }): Row[] {
  const finished = whenIso(state.lastFinished, now);
  const last = row("last", named ? "Last StashDB sync" : "Last sync", finished ?? (state.scenesSince ? "Unknown" : "The first build has not finished"), finished ? "default" : "muted");
  const finishedAt = state.lastFinished ? Date.parse(state.lastFinished) : NaN;
  let next: string;
  const refused = keys.stashdb === "rejected";
  if (!keySaved) next = keys.thePornDB === "missing" ? "Waits for a StashDB API key or a ThePornDB API token" : "Waits for a StashDB API key";
  else if (refused) next = "Waits for an API key StashDB accepts";
  else if (!on) next = `Off: StashDB is turned off on ${KEY_PLACE}`;
  else if (scopeUnchosen) next = "Waits for StashDB's Scope";
  else if (unbuilt) next = "Waits for Build the Catalogue";
  else if (wanted || (Number.isFinite(finishedAt) && finishedAt + SYNC_DUE_MS <= now)) next = "Due now; it syncs every hour";
  else if (Number.isFinite(finishedAt)) next = `Due ${when(finishedAt + SYNC_DUE_MS, now)}; it syncs every hour`;
  else next = "Within the hour; it syncs every hour";
  if (state.run !== null && keySaved && !refused && on && !scopeUnchosen) next += ". The run in progress continues first";
  return [last, row("next", named ? "Next StashDB sync" : "Next sync", next, keySaved && !refused && on && !scopeUnchosen && !unbuilt ? "default" : "warning")];
}

// ---- The page -----------------------------------------------------------------------------------

export interface StatusPage {
  spec: ReturnType<typeof statusSpec>;
  data: {
    /** One row per set-up step; drawn until set-up is finished. */
    setup: Row[];
    /** The checklist as one line, drawn once set-up is finished. */
    summary: string;
    /** One row per reason; empty when nothing needs the Owner, and then the panel is not drawn. */
    attention: LinkedRow[];
    catalogue: Row[];
    playing: Row[];
    /** One row per Background work task, with what it does and its Run now button. */
    work: WorkRow[];
    /** The plugin's other pages. */
    pages: PageRow[];
  };
}

/** The first build's progress for step 3, as "12,345 of 1,100,000 Scenes"; null when none is running, or its key's refusal stopped it. */
export function buildingNow(state: CatalogueState): string | null {
  const run = state.run;
  if (!run || stashDbStopped(state)) return null;
  return `${n(run.counts.upserted)}${run.sceneTotal !== null ? ` of ${n(run.sceneTotal)}` : ""} Scenes`;
}

/** A count of Scenes; one taken from part of the Catalogue is an estimate (`coverage`, `stash/counts.ts`). */
const counted = (counts: SceneCounts, value: number) => (counts.coverage < 1 ? `About ${n(value)}` : n(value));

/**
 * Scenes Available and the last sync as `workingLine` takes them, for the page's summary and
 * Test's verdict (`test-button.ts`): null while nothing is counted, and while no sync has finished.
 * `share` is the Scenes Available of the Scenes in Ether, "538 of 16,167", once Ether's own count is known.
 * The sync is StashDB's; with none (a ThePornDB-only install), ThePornDB's (`thePornDBSynced`).
 */
export function availableAndSynced(state: CatalogueState | null, counts: SceneCounts | null, now: number, thePornDBSynced?: number, held: PageCounts = {}): { available: string | null; share: string | null; synced: string | null } {
  const finishedAt = state?.lastFinished ? Date.parse(state.lastFinished) : (thePornDBSynced ?? NaN);
  const many = counts ? counts.of("availability", "yes") : held.available;
  const available = many === undefined ? null : counts ? counted(counts, many) : n(many);
  const inEther = held.inEther ?? state?.scenesInEther;
  const share = many !== undefined && inEther !== undefined && inEther >= many ? `${available} of ${n(inEther)}` : available;
  // Counted while the first Scenes still come in, with no sync finished: the summary says they do (`nothingYet`).
  const early = !Number.isFinite(finishedAt) && !state?.run && !state?.lastError;
  return { available, share: early ? null : share, synced: Number.isFinite(finishedAt) ? relative(finishedAt, now) : null };
}

/** How far each source's part of the Scene index is, in one line; null while neither is walked. */
async function indexLine(host: Host): Promise<{ text: string; stands: boolean } | null> {
  const [stashdb, thePornDB] = await Promise.all([
    Promise.all([isSaved(readApiKey(host)), stashdbOn(host)]).then(([saved, on]) => indexProgress(host, saved && on)),
    Promise.all([isSaved(readThePornDBKey(host)), thePornDBOn(host)]).then(([saved, on]) => (saved && on ? thePornDBIndexProgress(host, () => stashDbWalkLeft(host)) : null)),
  ]);
  const parts = [stashdb, thePornDB].filter((p) => p !== null);
  return parts.length === 0 ? null : { text: parts.map((p) => p.text).join(". "), stands: parts.some((p) => p.stands) };
}

/** The page: under a dozen small reads, no network. */
export async function statusPage(host: Host, now = Date.now()): Promise<StatusPage> {
  const kv = host.kv;
  const [state, keySaved, thePornDBKeySaved, thePornDBSync, thePornDBFailure, on, queue, prewarm, aheadOn, usage, scan, counts, record, work, thePornDB, index] = await Promise.all([
    readState(host).catch(() => null),
    isSaved(readApiKey(host)),
    isSaved(readThePornDBKey(host)),
    readThePornDBSync(host).catch(() => null),
    thePornDBSyncFailure(host).catch(() => null),
    stashdbOn(host).catch(() => true),
    readQueue(kv),
    readPrewarmState(kv),
    preparesAhead(host).catch(() => true),
    kvUsage(kv),
    scanStateForPage(host),
    readCounts(host, ["availability"]).catch(() => null),
    readSetup(kv),
    readWorkFacts(host),
    thePornDBSyncRow(host, now).catch(() => null),
    indexLine(host).catch(() => null),
  ]);
  // ThePornDB's figures, only while its token is saved: two reads (`catalogue-counts.ts`).
  const [thePornDBRows, newDays] = thePornDBKeySaved
    ? await Promise.all([thePornDBCatalogueRows(host, now).catch(() => []), windowProgress(host, now).catch((): Partial<Awaited<ReturnType<typeof windowProgress>>> => ({}))])
    : [[], {}];
  const { newScenes } = newDays;
  // With no sync of StashDB's finished, or its key removed, ThePornDB's sync counted the Scenes Available until the
  // Scene counts are first taken.
  const held = await countsForPage(host, { filled: keySaved || thePornDBKeySaved || state?.scenesInEther !== undefined, alone: state?.scenesInEther === undefined ? thePornDBKeySaved : !keySaved });
  const catalogueState = state ?? { version: 1, scenesSince: null, editsSince: null, run: null, lastError: null, lastFinished: null };
  const settings = await readSettings(host).catch(() => null);
  const scopeUnchosen = keySaved && settings !== null ? scopeMissing(settings) : null;
  const setupFacts = { keySaved, thePornDBKeySaved, record, building: buildingNow(catalogueState), ...newDays, stopped: keySaved ? stashDbStopped(catalogueState) : newScenesStopped(work, record), scopeMissing: scopeUnchosen, scope: scopeIn(settings ?? {}), ...(await indexersListed(host, record)) };
  const progress = setupProgress(setupFacts);
  await noteFinished(host, record, progress, now);
  const setup = progress.steps.map((s) =>
    row(s.key, `${s.number}. ${s.title}`, s.done ? "Done" : s === progress.next ? s.instruction : s.waiting, s.done ? "positive" : s === progress.next ? "default" : "muted"),
  );

  const facts = attentionFacts({ unread: await readUnread(host), keySaved, thePornDBKeySaved, record, state: catalogueState, thePornDBFailure, usage, scan, work, now, scopeMissing: scopeUnchosen, stashDbOn: on });
  const attention = besideChecklist(attentionReasons(facts), progress.finished).map((r) => linked(row(r.key, r.label, r.text, r.tone), r.place));

  // Ether's count now, else as the last finished sync left it (`countInEther`, `catalogue/job.ts`); else the Scene counts' size.
  const inEther = held.inEther ?? catalogueState.scenesInEther;
  // What a finished build wrote stands for the Scenes in the Scope while What to import is still what it built.
  const { fullFinished, fullFilterKey, lastBuild } = catalogueState;
  const built = fullFinished && lastBuild && fullFilterKey === (await readFilters(host).then(filterKey, () => null)) ? { built: { at: Date.parse(fullFinished), scenes: lastBuild.items } } : {};
  // StashDB's Scope, and the removal task's figures: one read (`scope/status.ts`).
  const scope = await scopeRows(host, settings, { stashdb: keySaved, inEther, ...built }, now).catch(() => ({ scope: [], removal: [] }));
  // Wanted at upkeep's level it is only a recount of the Scenes in Ether, not a sync due.
  const syncTask = work.tasks[catalogueTask.id];
  const catalogue = [
    row("scenes", "Scenes in Ether", inEther ? n(inEther) : inEther === undefined && counts ? counted(counts, counts.scenes) : "None yet", inEther || (inEther === undefined && counts) ? "default" : "muted"),
    // StashDB's sync, unless the install never had StashDB (a ThePornDB-only one: no build, no key to wait for).
    ...(keySaved || record.buildStarted !== undefined || catalogueState.lastFinished !== null || !thePornDBKeySaved
      ? syncRows(catalogueState, keySaved, on, isWanted(syncTask) && syncTask?.level !== UPKEEP, scopeUnchosen !== null, facts.stashDbUnbuilt, now, { named: thePornDB !== null, keys: facts.keys })
      : []),
    // How far the Scene index is, and what is left of it.
    ...(index ? [row("index", "Scene index", index.text, index.stands ? "warning" : "default")] : []),
    ...scope.scope,
    // ThePornDB's sync, once the Catalogue holds its Scenes: synced, or why not (`theporndb/sync.ts`).
    ...(thePornDB ? [thePornDB] : []),
    ...thePornDBRows,
    ...(newScenes ? [row("new-scenes", "ThePornDB's days to import", newScenes)] : []),
    ...scope.removal,
  ];

  // The Scene being prepared ahead now is on Ether's Background jobs card.
  const today = prewarm.today?.day === utcDay(now) ? prewarm.today.started : 0;
  const limit = !aheadOn ? "Preparing new Scenes ahead is switched off" : today >= PREWARM_PER_DAY ? `${n(PREWARM_PER_DAY)} a day, reached; the rest wait for tomorrow` : `${n(PREWARM_PER_DAY)} a day`;
  const { available, share, synced } = availableAndSynced(catalogueState, counts, now, thePornDBSync?.lastFinished, held);
  const playing = [
    row("available", "Scenes Available", available ?? (inEther ? "Not counted yet" : "None yet"), available !== null ? "default" : "muted"),
    row("waiting", "Waiting to be prepared ahead", n(aheadOn ? waiting(queue, prewarm).length : 0)),
    row("today", "Prepared ahead today", n(today)),
    // Reaching it is an everyday event, so it is never a warning.
    row("limit", "Daily limit", limit),
  ];

  const summary = workingLine(share, synced, attention.length > 0, nothingYet(setupFacts));
  const spec = statusSpec({
    finished: progress.finished,
    attention: attention.length > 0,
    canBuild: progress.canBuild,
    buildStarted: record.buildStarted !== undefined,
    buildFinished: record.buildFinished !== undefined,
    workStarted: Object.keys(work.tasks).length > 0,
    thePornDB: thePornDB !== null,
    newScenes: typeof newScenes === "string",
  });
  return { spec, data: { setup, summary, attention, catalogue, playing, work: workRows(work, now, { stashdb: keySaved, theporndb: thePornDBKeySaved }), pages: otherPages("status") } };
}
