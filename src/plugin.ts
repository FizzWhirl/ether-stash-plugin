// The add-on's request router. Scaffold only: the routes Ether's install check and console call,
// with the response shapes Ether requires, and placeholders where Phases 1–3 add real behaviour.
//
// Shapes that matter, each learned on a real Ether install by ether-romm-plugin
// (see docs/provenance.md):
//
// - **Error envelopes depend on who is asking.** `/ether/*` is Ether's API and requires
//   `{"error":{"code","message"}}` on any status ≥ 400 (`internal/plugins/kit/check.go`).
//   Everything else is the Stash adapter, which answers in GraphQL or plain HTTP terms.
// - **Some `/ether/*` bodies must be objects, not JSON strings.** Ether parses the body of
//   `/ether/view/`, `/ether/action/`, `/ether/job/`, `/ether/test`, `/ether/configure` and
//   `/ether/v1/kinds/` (resolve) directly and does not unwrap a string; other routes accept the
//   string form. Configure since Ether v0.4.1, which saves settings only after reading the reply
//   (`configureResponse`): a string made every save a 500 (#196). Resolve was found
//   on Ether v0.3.16 (2026-11-20): "invalid resolver payload: json: cannot unmarshal string into
//   Go value of type core.KindResolveResponse".
// - **A response that serves a blob carries no `body` key at all.**

import { TEST_ROUTE } from "./catalogue/integration.ts";
import { fitJobReply, prepareJobLabel } from "./job-reply.ts";
import { syncNowAction } from "./catalogue/sync-now.ts";
import { etherHost, type Host } from "./host.ts";
import { json, pluginError, type Response } from "./http.ts";
import { OPTIONS_PATH, scopeOptions } from "./catalogue/scope-options.ts";
import { editorOptions } from "./local/pickers.ts";
import { indexerOptions, SKIP_INDEXERS_SETTING } from "./playback/indexers.ts";
import { prepare, PREPARE_JOB, resolve, type ResolveRequest } from "./playback/resolve.ts";
import { stashRoute } from "./stash/routes.ts";
import { CLEAR_WORDS_ACTION, clearWordsAction } from "./words/learned.ts";
import { STATUS_PAGE, statusPage, SYNC_ACTION } from "./status/page.ts";
import { COUNT_ACTION, countAction, DIAGNOSTICS_PAGE, diagnosticsPage } from "./status/diagnostics.ts";
import { attentionReasons, readAttentionFacts } from "./status/attention.ts";
import { carryOnOnceAccepted } from "./status/stopped-sync.ts";
import { keyTest, testVerdict } from "./status/test-button.ts";
import { THEPORNDB_TEST_ROUTE, thePornDBCardTest } from "./theporndb/key.ts";
import { buildTest, playTest, SETUP_BUILD_ACTION, SETUP_BUILD_TEST, SETUP_PLAY_TEST, SETUP_SOURCE_TEST, SETUP_SOURCES_TEST, SETUP_CONNECTED_TEST, setupBuildAction, sourceTest, sourcesTest, connectedTest } from "./status/guided-setup.ts";
import { AI_EVAL_PATH, aiEvalStep } from "./eval/ai-tiebreak.ts";
import { foldersChangedEvent } from "./local/roots.ts";
import { plainCaught, viewerWords } from "./plain-failure.ts";
import { yearRefused } from "./catalogue/scope.ts";
import { isPictureSourceId } from "./local/pictures.ts";
import { kodiHanded } from "./status/setup.ts";
import { playEventsDelivered } from "./scope/ether-touches.ts";
import { noteScopeBeforeSave } from "./scope/removal.ts";
import { LOCAL_SCAN_ACTION } from "./local/scan.ts";
import { scanNowAction } from "./local/scan-now.ts";
import { LOCAL_LIBRARY_PAGE, localLibraryPage } from "./local/page.ts";
import { LOCAL_CONFIRM_ACTION, LOCAL_EDIT_ACTION, LOCAL_EDIT_CLOSE_ACTION, LOCAL_EDIT_PICK_ACTION, localConfirmAction, localEditAction, localEditCloseAction, localEditPickAction } from "./local/edit.ts";
import { LOCAL_FILE_ACTION, localFileAction } from "./local/ignored.ts";
import { confirmLossAction, LOCAL_CONFIRM_LOSS_ACTION, LOCAL_REMOVE_MISSING_ACTION, removeMissingAction } from "./local/missing.ts";
import { WORK_JOB, WORK_SCHEDULE, workSchedule, workStep, type WorkStep } from "./work/job.ts";
import { runNowStep } from "./work/run-now.ts";
import { RUN_NOW_JOB } from "./work/routes.ts";
import { RUN_TASK_ACTION, runTaskAction } from "./work/status.ts";

/** The query string, from Ether's parsed `query` or else the raw path. */
function queryOf(request: RawRequest): Record<string, string | string[]> {
  if (request.query && Object.keys(request.query).length > 0) return request.query;
  const raw = request.path ?? "";
  const at = raw.indexOf("?");
  if (at < 0) return {};
  const out: Record<string, string> = {};
  for (const part of raw.slice(at + 1).split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const k = decodeURIComponent(eq < 0 ? part : part.slice(0, eq));
    out[k] = eq < 0 ? "" : decodeURIComponent(part.slice(eq + 1).replace(/\+/g, " "));
  }
  return out;
}

/** The request Ether hands a hosted plugin's `handle`. */
export interface RawRequest {
  method?: string;
  path?: string;
  query?: Record<string, string | string[]>;
  headers?: Record<string, string | string[]>;
  body?: unknown;
}

/** The kind this add-on publishes, and the frontend adapter's key. */
export const KIND_KEY = "scene";
export const ADAPTER_KEY = "stash";

/** Routes whose body Ether parses itself, so they must leave as objects. */
/**
 * `/ether/schedule/` and `/ether/event` too: Ether reads a scheduled call's answer for `{job}`
 * (`runScheduledCall`, `internal/plugins/events.go`) and an event delivery's for `{ack}`
 * (`DeliverOutbox`) with a plain `json.Unmarshal`, which a stringified body fails silently. Until 2026-11-22 the hourly sync and the words job never
 * started from their schedules; only an owner's action started them.
 */
const PARSED_BY_ETHER = ["/ether/view/", "/ether/action/", "/ether/job/", "/ether/schedule/", "/ether/event", "/ether/test", "/ether/configure", "/ether/v1/kinds/", "/ether/options/", "/ether/v1/setup/"] as const;

/**
 * The prefix Ether puts in front of every request to the Stash adapter
 * (`internal/plugins/frontendadapter/adapter.go`: `"/ether/v1/frontend/" + adapterKey + path`).
 * Measured on a real v0.3.15 install: StashFlow's `/graphql` arrives as
 * `/ether/v1/frontend/stash/graphql`.
 */
export const ADAPTER_PREFIX = `/ether/v1/frontend/${ADAPTER_KEY}`;

/** Whether a request came through the add-on's frontend adapter. */
export type AdapterKind = "stash" | false;

/** The route a request names, without its query string or the adapter prefix. */
export function routeOf(rawPath: string): { path: string; adapter: AdapterKind } {
  const at = rawPath.indexOf("?");
  let path = at >= 0 ? rawPath.slice(0, at) : rawPath;
  if (!path.startsWith("/")) path = `/${path}`;
  if (path === ADAPTER_PREFIX || path.startsWith(`${ADAPTER_PREFIX}/`)) return { path: path.slice(ADAPTER_PREFIX.length) || "/", adapter: "stash" };
  return { path, adapter: false };
}

/** The Status page's catalogue button: Build the Catalogue, then Sync now (`catalogue/sync-now.ts`). */
export const START_PATH = `/ether/action/${SYNC_ACTION}`;

/** The request body as an object, however Ether hands it over. */
function bodyOf(body: unknown): Record<string, unknown> {
  if (typeof body === "string") {
    try {
      const parsed = JSON.parse(body) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

async function route(
  method: string,
  path: string,
  adapter: AdapterKind,
  host: () => Host,
  body: unknown = {},
  query: Record<string, string | string[]> = {},
  headers: Record<string, string | string[]> = {},
): Promise<Response> {
  if (adapter) return stashRoute(host(), { method, path, query, headers, body });

  // Ether's own routes.
  if (path === "/ether/health") return json(200, await health(host()));
  if (path === "/ether/configure" && (method === "POST" || method === "GET")) {
    // Ether stores the values only after this answer, so the settings still read the old ones.
    if (method !== "POST") return json(200, { errors: {} });
    const errors = await yearRefused(host(), bodyOf(body));
    if (Object.keys(errors).length === 0) await noteScopeBeforeSave(host(), bodyOf(body));
    return json(200, { errors });
  }
  if (path === "/ether/test") return json(200, await carryOnOnceAccepted(host(), () => testVerdict(host())).catch(testFailed(host())));
  // StashDB's card on Ether's Integrations page: Test connection (`catalogue/integration.ts`).
  if (path === TEST_ROUTE && method === "POST") return json(200, await carryOnOnceAccepted(host(), () => keyTest(host())));
  // ThePornDB's card on the same page (`theporndb/key.ts`).
  if (path === THEPORNDB_TEST_ROUTE && method === "POST") return json(200, await carryOnOnceAccepted(host(), () => thePornDBCardTest(host())).catch(testFailed(host())));
  // Ether's setup wizard (`status/guided-setup.ts`).
  if (path === SETUP_SOURCE_TEST && method === "POST") return json(200, await carryOnOnceAccepted(host(), () => sourceTest(host())).catch(testFailed(host())));
  if (path === SETUP_BUILD_TEST && method === "POST") return json(200, await buildTest(host()).catch(testFailed(host())));
  if (path === SETUP_SOURCES_TEST && method === "POST") return json(200, await sourcesTest(host()));
  if (path === SETUP_CONNECTED_TEST && method === "POST") return json(200, await connectedTest(host()));
  if (path === SETUP_PLAY_TEST && method === "POST") return json(200, await playTest(host()));
  if (path === `/ether/action/${SETUP_BUILD_ACTION}` && method === "POST") {
    return json(200, await setupBuildAction(host()).catch((caught: unknown) => setupFailed(host(), path, caught)));
  }
  // Ether's events: the folders picked for it changing (`local/roots.ts`), and Scenes played in
  // Ether's own apps (`scope/ether-touches.ts`). An event is acknowledged when both took it.
  if (path === "/ether/event" && method === "POST") {
    const delivered = bodyOf(body);
    const folders = await foldersChangedEvent(host(), delivered);
    const plays = await playEventsDelivered(host(), delivered);
    return json(200, { ack: folders.ack.filter((id) => plays.ack.includes(id)) });
  }
  // Choices for the Tag and Studio pickers in settings, as the owner types (ether#771), the
  // indexers to leave out, listed whole when the settings open (`playback/indexers.ts`), and the
  // Local library editor's pickers (`local/pickers.ts`).
  if (path === OPTIONS_PATH + SKIP_INDEXERS_SETTING && method === "GET") return json(200, await indexerOptions(host()));
  if (path.startsWith(OPTIONS_PATH) && method === "GET") {
    const q = query.q;
    const key = decodeURIComponent(path.slice(OPTIONS_PATH.length));
    const words = (Array.isArray(q) ? q[0] : q) ?? "";
    const options = (await editorOptions(host(), key, words)) ?? (await scopeOptions(host(), key, words));
    return options === null ? json(404, { error: "no options for this setting" }) : json(200, options);
  }
  // The catalogue button: it asks for the first build, then a sync, and answers the Run now job.
  if (path === START_PATH && method === "POST") return acted(host(), path, (h) => syncNowAction(h));
  // The owner's Status and Diagnostics pages (`src/status/`): small reads only; counting Releases
  // and clearing learned words are Diagnostics' buttons.
  if (path === STATUS_PAGE) return json(200, await statusPage(host()));
  if (path === DIAGNOSTICS_PAGE) return json(200, await diagnosticsPage(host()));
  if (path === `/ether/action/${COUNT_ACTION}` && method === "POST") return acted(host(), path, (h) => countAction(h));
  if (path === `/ether/action/${CLEAR_WORDS_ACTION}` && method === "POST") return acted(host(), path, (h) => clearWordsAction(h.kv));
  if (path === `/ether/v1/kinds/${KIND_KEY}/resolve` && method === "POST") {
    const request = bodyOf(body) as ResolveRequest;
    const answer = await resolve(host(), request);
    // Handed sources for the Scene Kodi asked to play: its Play, which it never reports (`status/setup.ts`).
    if ((answer as { sources?: unknown[] } | null)?.sources?.length && !isPictureSourceId(request.source)) await kodiHanded(host(), request.item?.id);
    return json(200, answer);
  }
  // The Local library page, and its Scan now: Run now for the folder scan (`local/scan-now.ts`).
  if (path === LOCAL_LIBRARY_PAGE) return json(200, await localLibraryPage(host(), query));
  if (path === `/ether/action/${LOCAL_SCAN_ACTION}` && method === "POST") return acted(host(), path, (h) => scanNowAction(h));
  // The Local Scene editor's forms on that page (`local/edit.ts`).
  if (path === `/ether/action/${LOCAL_EDIT_CLOSE_ACTION}` && method === "POST") return acted(host(), path, (h) => localEditCloseAction(h));
  if (path === `/ether/action/${LOCAL_EDIT_PICK_ACTION}` && method === "POST") return acted(host(), path, (h) => localEditPickAction(h, bodyOf(body)));
  if (path === `/ether/action/${LOCAL_EDIT_ACTION}` && method === "POST") return acted(host(), path, (h) => localEditAction(h, bodyOf(body)));
  if (path === `/ether/action/${LOCAL_CONFIRM_ACTION}` && method === "POST") return acted(host(), path, (h) => localConfirmAction(h, bodyOf(body)));
  // The safety rules' buttons (`local/missing.ts`): confirm a held-back loss, remove Missing files now.
  if (path === `/ether/action/${LOCAL_CONFIRM_LOSS_ACTION}` && method === "POST") return acted(host(), path, (h) => confirmLossAction(h));
  if (path === `/ether/action/${LOCAL_REMOVE_MISSING_ACTION}` && method === "POST") return acted(host(), path, (h) => removeMissingAction(h));
  // The page's form that removes a Local file from the library or restores one (`local/ignored.ts`).
  if (path === `/ether/action/${LOCAL_FILE_ACTION}` && method === "POST") return acted(host(), path, (h) => localFileAction(h, bodyOf(body)));
  // Background work (`work/job.ts`): one job stepping the tasks in `work/tasks.ts` (the catalogue,
  // New releases, recheck, the folder scan, Prepared ahead, Favourites'
  // Packs and Learned words), started by one schedule while any task is wanted. A failure starts nothing, quietly (a failed job counts against the plugin).
  if (path === WORK_SCHEDULE) return json(200, await workSchedule(host()).catch(() => ({})));
  if (path === WORK_JOB && method === "POST") return json(200, await jobCall("Background work", workStep(host(), bodyOf(body))));
  // The Run now job (`work/run-now.ts`): the tasks the Owner pressed, through playback (every
  // button that starts work answers it, never Background work's job, which yields).
  if (path === RUN_NOW_JOB && method === "POST") return json(200, await jobCall("Run now", runNowStep(host(), bodyOf(body))));
  // The Status page's Run now for one task (`work/status.ts`): it starts the Run now job, or the running one takes the task next.
  if (path === `/ether/action/${RUN_TASK_ACTION}` && method === "POST") return acted(host(), path, (h) => runTaskAction(h, bodyOf(body)));
  // The job a pending resolve names. Ether sends it the original resolve request.
  if (path === PREPARE_JOB && method === "POST") return json(200, fitJobReply(await prepare(host(), bodyOf(body) as ResolveRequest)));
  // The owner's evaluation of a language-model tie-breaker for packs; never on Play's path.
  if (path === AI_EVAL_PATH && method === "POST") {
    const { status, body: answer } = await aiEvalStep(host(), bodyOf(body));
    return json(status, answer);
  }
  if (path.startsWith("/ether/")) {
    return pluginError(404, "no_route", `no route for ${method} ${path}`);
  }
  // Called directly, without the adapter prefix (tests, or a future host that strips it).
  return stashRoute(host(), { method, path, query, headers, body });
}

/**
 * Each job's name in Ether's Background jobs (v0.3.28, #974), a plugin string; a Play's job is
 * named by its Scene (`prepareJobLabel`). Without one Background jobs shows the route.
 */
const JOB_LABELS: Readonly<Record<string, string>> = {
  [WORK_JOB]: "$t:jobWork",
  [RUN_NOW_JOB]: "$t:jobRunNow",
};

/**
 * The label of the job `job`, started by a request with this body. None for a job with no name
 * (a fault the job-label tests catch): Background jobs then shows the route.
 */
export function jobLabel(job: string, request: Record<string, unknown>): string | undefined {
  if (job === PREPARE_JOB) return prepareJobLabel((request.item as { title?: unknown } | undefined)?.title);
  return JOB_LABELS[job];
}

/**
 * Every reply that starts a job (`{job}`, from a schedule, an action, an event or a pending
 * resolve) gains its label here, the one place, so no job starts without a name. Those routes are
 * all ones Ether parses, so the reply is an object by now (`forEther`).
 */
export function withJobLabel(reply: unknown, requestBody: unknown): unknown {
  if (!reply || typeof reply !== "object" || Array.isArray(reply)) return reply;
  const job = (reply as { job?: unknown }).job;
  if (typeof job !== "string") return reply;
  const label = jobLabel(job, bodyOf(requestBody));
  return label === undefined ? reply : { ...reply, label };
}

/** A call of one of the two work jobs, fitted to Ether's limits; one that threw ends the run, saying why. */
const jobCall = async (job: string, call: Promise<WorkStep>) =>
  fitJobReply(await call.catch((caught: unknown) => ({ done: true, progress: `${job} stopped: ${caught instanceof Error ? caught.message : String(caught)}` })));

/** Why a button could not do its work, for the middle of a sentence; the whole error goes to the add-on's log. */
const whyNot = (host: Host, path: string, caught: unknown) => plainCaught(host, path, caught).words.replace(/^The /, "the ").replace(/^Something/, "something");

/** A test that threw, as when Ether could not read a key: failed, with why, in the words of a test (`message`) and of a set-up step (`detail`). */
const testFailed = (host: Host) => (caught: unknown) => {
  const why = `${plainCaught(host, "Test", caught).words}.`;
  return { ok: false, message: why, detail: why };
};
/** The set-up wizard's Build the Catalogue threw: the step stays unpassed, saying why. */
const setupFailed = (host: Host, path: string, caught: unknown) => ({ ok: false, detail: `Could not start: ${whyNot(host, path, caught)}.` });

/** What each button that saves nothing says it could not do; every other one is a form's, or changes what is kept. */
const COULD_NOT: Readonly<Record<string, string>> = { [SYNC_ACTION]: "start", [RUN_TASK_ACTION]: "start", [LOCAL_SCAN_ACTION]: "start", [COUNT_ACTION]: "count" };

/** An action, answered in the console's toast whether it worked or threw. */
async function acted(host: Host, path: string, action: (host: Host) => Promise<unknown>): Promise<Response> {
  try {
    return json(200, await action(host));
  } catch (caught) {
    const verb = COULD_NOT[path.slice("/ether/action/".length)];
    return json(200, { toast: { text: `${verb ? `Could not ${verb}` : "Nothing was saved"}: ${whyNot(host, path, caught)}.`, kind: "error" } });
  }
}

/**
 * `/ether/health`: `ok`, or `attention` with a reason (Ether accepts `ok`, `attention` and
 * `error`, `kit/check.go`; it records `attention` without counting a failure, while `error` marks
 * the plugin failing, `plugins/manager.go`, v0.3.16). The reasons are the Status page's Needs
 * attention rows (`status/attention.ts`), which says what it reads.
 */
export async function health(host: Host): Promise<{ status: "ok" | "attention"; reason: string }> {
  const { now: _now, ...facts } = await readAttentionFacts(host);
  const reasons = attentionReasons(facts);
  return reasons.length ? { status: "attention", reason: reasons.map((r) => r.text).join(" ") } : { status: "ok", reason: "" };
}

/**
 * Hand over JSON as an object where Ether would otherwise mangle a string.
 *
 * Two cases: the `/ether/*` routes Ether parses itself, and **every adapter response**, because
 * the adapter proxy writes the body verbatim. A JSON string body reached the client wrapped in
 * quotes (`"{\"error\":…}"`), measured on v0.3.15; ether-romm-plugin found the same for `/api/`.
 */
/**
 * A response as Ether receives it: on the routes Ether parses (`PARSED_BY_ETHER`) and the adapter's,
 * a JSON body goes as the parsed value, not as text.
 */
export type EtherAnswer = Omit<Response, "body"> & { body?: unknown };

function forEther(path: string, adapter: AdapterKind, response: Response): EtherAnswer {
  if (!adapter && !PARSED_BY_ETHER.some((prefix) => path.startsWith(prefix))) return response;
  // A blob response has no body by now (withoutBodyWhenBlob ran first).
  if (response.blob !== undefined || response.media !== undefined || response.art !== undefined || typeof response.body !== "string") return response;
  const first = response.body.trimStart()[0];
  if (first !== "{" && first !== "[") return response;
  try {
    return { ...response, body: JSON.parse(response.body) as unknown };
  } catch {
    return response;
  }
}

/** A blob response must not carry a body: Ether refuses `body: ""` with 502. */
export function withoutBodyWhenBlob(response: Response): Response {
  if (response.blob === undefined && response.media === undefined && response.art === undefined) return response;
  const { body: _body, ...rest } = response;
  return rest as Response;
}

/** Ether's entry point. `host` is for tests; inside Ether it is the runtime's global. */
export async function handle(request: RawRequest, host?: Host): Promise<EtherAnswer> {
  const method = (request.method ?? "GET").toUpperCase();
  const { path, adapter } = routeOf(request.path ?? "/");
  try {
    // Awaited inside the try, so a rejected route becomes an error response instead of
    // escaping the handler.
    const response = await route(method, path, adapter, () => host ?? etherHost(), request.body, queryOf(request), request.headers ?? {});
    const answer = forEther(path, adapter, withoutBodyWhenBlob(response));
    if (adapter || typeof answer.body !== "object") return answer;
    return { ...answer, body: withJobLabel(answer.body, request.body) };
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    if (!adapter && path.startsWith("/ether/")) return forEther(path, adapter, pluginError(500, "internal_error", message));
    // Not `message`: an app may show it to a Viewer.
    return forEther(path, adapter, json(500, { detail: viewerWords(host ?? etherHost(), `${method} ${path}`, caught) }));
  }
}
