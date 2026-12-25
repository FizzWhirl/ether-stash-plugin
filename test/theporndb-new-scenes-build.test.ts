// Build the Catalogue on a ThePornDB-only install (#45, decided rolling by the Owner 2026-12-19):
// ThePornDB's days to import (`theporndbRecentDays`), left empty, is 30, with
// StashDB's key too (the Owner, 2026-12-19, docs/stashdb-scopes Q3); these tests set 7. The
// press walks those days at once, the newest day first, each page kept as it arrives, and each new day
// is added as it ends. With both keys it is a long queue (StashDB's build is the first build), and
// keeps only what StashDB lacks. Driven through `handle`, ThePornDB's fake answering
// over the host's HTTP, the clock mocked.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it, mock } from "node:test";

import { handle } from "../src/plugin.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { backgroundJob, httpOf } from "../src/testing/memory-host.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { runBackgroundWork, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { thePornDBWideningTask } from "../src/theporndb/widening.ts";
import { untilNextTurn } from "../src/theporndb/client.ts";
import { thePornDBFor } from "../src/theporndb/key.ts";
import { attentionFacts, attentionReasons } from "../src/status/attention.ts";
import { ENABLED_SETTING } from "../src/catalogue/integration.ts";
import { refused } from "../src/theporndb/refusals.ts";
import { QUEUE, SLICE_MS, UPKEEP } from "../src/work/chooser.ts";
import { workStep } from "../src/work/job.ts";
import type { Task } from "../src/work/task.ts";
import { TASKS } from "../src/work/tasks.ts";
import { RUN_NOW_JOB } from "../src/work/routes.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
const BUILD_BODY = (manifest.ether.contributes.setup.steps as { key: string; body: string }[]).find((s) => s.key === "build")!.body;

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const site = (n: number, name: string, network?: TpdbSite): TpdbSite => ({
  uuid: tpdbUuid(n, 1), id: n, parent_id: network?.id ?? null, network_id: network?.id ?? null, name, url: null,
  ...(network ? { network, parent: network } : {}),
});
const network = site(10, "Blue Network");
const harbour = site(11, "Harbour Studio", network);
const meadow = site(12, "Meadow Films");
const clips = site(20, "ClipHub");
const creatorA = site(21, "ClipHub: anna", clips);
const creatorB = site(22, "ClipHub: bella", clips);

let next = 1;
function scene(on: TpdbSite, daysAgo: number): TpdbScene {
  const n = next++;
  return { ...tpdbScene(n, dayOf(T0 - daysAgo * DAY), T0 - 30 * DAY), created: new Date(T0 - 30 * DAY).toISOString(), site: on };
}

/** Meadow's one Scene a day for 12 days, today's included; Harbour's 30 a day on the last two days (two pages each); two creators' one a day. */
function world(settings: Record<string, unknown> = {}) {
  const tpdb = new FakeThePornDB(() => Date.now());
  const meadows = Array.from({ length: 12 }, (_, i) => scene(meadow, i));
  const harbours = [0, 1].flatMap((d) => Array.from({ length: 30 }, () => scene(harbour, d)));
  const creators = Array.from({ length: 12 }, (_, i) => [scene(creatorA, i), scene(creatorB, i)]).flat();
  tpdb.scenes = [...meadows, ...harbours, ...creators];
  tpdb.sites = [network, harbour, meadow, clips, creatorA, creatorB];
  const w = thePornDBInstall(tpdb);
  // A week, so each test walks few days; left empty it is 30 (the test that says so).
  let saved: Record<string, unknown> = { hintProviders: false, theporndbRecentDays: 7, ...settings };
  (w.h as unknown as { settings: unknown }).settings = { get: () => saved };
  const set = (change: Record<string, unknown>) => void (saved = { ...saved, ...change });
  return { w, meadows, harbours, creators, set };
}

type Install = ReturnType<typeof thePornDBInstall>;
const keptIds = (w: Install) => new Set(w.kept().map((i) => i.id));
const idOf = (s: TpdbScene) => `tpdb-${s.id}`;
const post = async (w: Install, path: string, body: unknown = {}) => (await handle({ method: "POST", path, body: JSON.stringify(body) }, w.h)).body as unknown as Record<string, unknown>;
const build = (w: Install) => post(w, "/ether/action/catalogue") as Promise<{ toast: { text: string; kind: string }; job?: string }>;
const wizardBuild = (w: Install) => post(w, "/ether/action/setup-build") as Promise<{ ok: boolean; detail: string; job?: string }>;
const wizardTest = (w: Install) => post(w, "/ether/v1/setup/build", { step: "build", fields: {} }) as Promise<{ ok: boolean; detail: string }>;
const scenesAsked = (w: Install, from = 0) =>
  w.tpdb.received.slice(from).map((r) => new URL(r.url)).filter((u) => u.pathname === "/scenes" && u.searchParams.has("date")).map((u) => u.searchParams.get("date"));
type Row = { key: string; label: string; value: string; tone: string };
const statusPage = async (w: Install) => (await handle({ method: "GET", path: STATUS_PAGE }, w.h)).body as unknown as StatusPage;

/** `world` with 150 more of Meadow's Scenes on each day of the last week: the week takes longer than a slice. */
function busyWeek(settings: Record<string, unknown> = {}) {
  const made = world(settings);
  const more = Array.from({ length: 7 }, (_, d) => Array.from({ length: 150 }, () => scene(meadow, d + 1))).flat();
  made.w.tpdb.scenes.push(...more);
  return made;
}

/** Upkeep that is always wanted and asks ThePornDB at each step, as New releases does with many releases. */
const upkeepAskingThePornDB: Task = {
  id: "upkeep-asking-theporndb",
  name: "Upkeep asking ThePornDB",
  does: "",
  periodMs: 30 * 60_000,
  wanted: async () => UPKEEP,
  runNow: async () => true,
  step: async (host) => {
    try {
      await thePornDBFor(host, FakeThePornDB.TOKEN).get(`/sites/${meadow.id}`);
    } catch (caught) {
      const later = refused(caught, "Asking ThePornDB");
      if (later) return later;
      throw caught;
    }
    return { done: false, progress: "Asked ThePornDB", continueInMs: await untilNextTurn(host.kv) };
  },
};

/** The Run now job's calls until it ends; the clock moves as each asks. */
async function runNowJob(w: Install): Promise<void> {
  let continuation: unknown;
  for (let i = 0; i < 2_000; i++) {
    const reply = await post(w, RUN_NOW_JOB, continuation === undefined ? {} : { continuation });
    if (reply.done === true) return;
    continuation = reply.continuation;
    mock.timers.setTime(Date.now() + Math.max(100, Number(reply.continueInMs ?? 0)));
  }
  throw new Error("Run now never ended");
}

const lastWeek = Array.from({ length: 7 }, (_, i) => dayOf(T0 - (i + 1) * DAY));
const inWeek = (s: TpdbScene) => lastWeek.includes(s.date!);

describe("Build the Catalogue on a ThePornDB-only install", () => {
  it("imports every Scene of the last 7 days, newest day first, but creator sites'", withClock(T0, async () => {
    const { w, meadows, harbours, creators } = world();
    await build(w);
    await runBackgroundWork(w);
    const kept = keptIds(w);
    const want = [...meadows, ...harbours].filter(inWeek).map(idOf).sort();
    assert.equal(want.length, 37);
    assert.deepEqual([...kept].sort(), want);
    assert.ok(!creators.some((s) => kept.has(idOf(s))), "creator sites left out");
    assert.deepEqual([...new Set(scenesAsked(w))], lastWeek, "yesterday first, then each day back");
    assert.equal(w.tpdb.tooMany, 0);
  }));

  it("keeps the first Scenes within a minute of the press", withClock(T0, async () => {
    const { w } = world();
    const pressed = await build(w);
    assert.equal(backgroundJob(pressed as never)?.path, RUN_NOW_JOB, "the press starts Run now's job at once");
    let continuation: unknown;
    while (keptIds(w).size === 0 && Date.now() - T0 < 60_000) {
      const reply = await post(w, RUN_NOW_JOB, continuation === undefined ? {} : { continuation });
      continuation = reply.continuation;
      mock.timers.setTime(Date.now() + Math.max(100, Number(reply.continueInMs ?? 0)));
    }
    assert.ok(keptIds(w).size > 0, "Scenes kept within a minute");
  }));

  it("the press walks the whole week, though it takes longer than a slice", withClock(T0, async () => {
    const { w } = busyWeek();
    await build(w);
    await runNowJob(w);
    assert.deepEqual([...new Set(scenesAsked(w))], lastWeek, "every day of the week walked by the press");
    assert.ok(Date.now() - T0 > SLICE_MS, "the week took longer than a slice");
    assert.equal(keptIds(w).size, 37 + 7 * 150);
  }));

  it("Background work walks the week ahead of upkeep that asks ThePornDB too, whenever both are ready at a turn of its pace", withClock(T0, async () => {
    const { w } = busyWeek();
    const tasks = [...TASKS, upkeepAskingThePornDB];
    let continuation: unknown;
    while (new Set(scenesAsked(w)).size < lastWeek.length || keptIds(w).size < 37 + 7 * 150) {
      assert.ok(Date.now() - T0 < 5 * 60_000, `the week is walked at ThePornDB's pace: ${new Set(scenesAsked(w)).size} days in 5 minutes`);
      const reply = await workStep(w.h, continuation === undefined ? {} : { continuation }, Date.now, tasks);
      continuation = reply.continuation;
      mock.timers.setTime(Date.now() + Math.max(100, Number(reply.continueInMs ?? 0)));
    }
  }));

  it("a new day once the week is walked takes its turn among the long queues", withClock(T0, async () => {
    const { w } = world();
    await build(w);
    await runBackgroundWork(w);
    assert.equal(await thePornDBWideningTask.wanted(w.h, T0 + DAY), QUEUE);
  }));

  it("adds each new day as it ends, then walks again the day now 7 days old", withClock(T0, async () => {
    const { w, meadows } = world();
    await build(w);
    await runBackgroundWork(w);
    const asked = w.tpdb.received.length;
    mock.timers.setTime(T0 + DAY);
    await runBackgroundWork(w);
    assert.deepEqual([...new Set(scenesAsked(w, asked))], [dayOf(T0), dayOf(T0 - 6 * DAY)], "the day that ended, then the day walked again (theporndb-rewalk.test.ts)");
    assert.ok(keptIds(w).has(idOf(meadows[0]!)));
  }));

  it("left empty, walks the last 30 days, the newest first", withClock(T0, async () => {
    const { w } = world({ theporndbRecentDays: undefined });
    await build(w);
    await runNowJob(w);
    const days = Array.from({ length: 30 }, (_, i) => dayOf(T0 - (i + 1) * DAY));
    assert.deepEqual([...new Set(scenesAsked(w))].slice(0, 30), days);
  }));

  it("stops at the Owner's 0, and the press says so", withClock(T0, async () => {
    const { w } = world({ theporndbRecentDays: 0 });
    const pressed = await build(w);
    assert.match(pressed.toast.text, /^ThePornDB's days to import is 0 in the ThePornDB tab:/);
    await runBackgroundWork(w);
    assert.deepEqual(scenesAsked(w), []);
  }));

  it("shows its progress on the Status page, and the checklist's steps 2 and 3 follow it", withClock(T0, async () => {
    const { w } = world();
    let page = await statusPage(w);
    let setup = page.data.setup as Row[];
    assert.match(setup[1]!.value, /Then press Build the Catalogue\.$/, "step 2 is next: it says to press Build");
    assert.match(setup[2]!.value, /^Not done yet/);
    assert.match(JSON.stringify(page.spec), /"action":"catalogue"/, "the checklist carries Build the Catalogue");
    await build(w);
    await runBackgroundWork(w, 2);
    page = await statusPage(w);
    setup = page.data.setup as Row[];
    assert.deepEqual(setup.slice(1, 3).map((r) => r.value), ["Done", "Done"], "done once the first Scene is kept");
    assert.doesNotMatch(JSON.stringify(page.spec), /"action":"catalogue"/, "no second press offered");
    const row = (page.data.catalogue as Row[]).find((r) => r.key === "new-scenes");
    assert.match(row!.value, /^\d of 7 days, [\d,]+ Scenes kept$/);
    await runBackgroundWork(w);
    const after = ((await statusPage(w)).data.catalogue as Row[]).find((r) => r.key === "new-scenes");
    assert.equal(after!.value, "7 of 7 days, 37 Scenes kept");
  }));

  it("says new Scenes are being imported only while days are left to import", withClock(T0, async () => {
    for (const [days, steps, said] of [
      [7, 2, "New Scenes are being imported from ThePornDB, not synced yet."],
      [7, undefined, "ThePornDB's days to import are all imported, not synced yet."],
      [0, 2, "ThePornDB's days to import is 0, so no new Scenes are imported."],
    ] as const) {
      const { w, set } = world();
      await build(w);
      await runBackgroundWork(w, steps);
      set({ theporndbRecentDays: days });
      // Set up, and no sync of ThePornDB's finished: the summary has no count or sync to give.
      const record = JSON.parse(String(await w.h.kv.get("setup/progress"))) as object;
      await w.h.kv.put("setup/progress", JSON.stringify({ ...record, thePornDB: "accepted", newScenesAsked: 1, newScenesKept: 2, indexerAnswered: 3, stashflowServed: 4, scenePlayed: 5, finished: 5 }));
      for (const key of ["theporndb/sync", "theporndb/catalogue"]) await w.h.kv.delete(key);
      const { summary } = (await statusPage(w)).data;
      assert.ok(summary.startsWith(said), `${days} days: ${summary}`);
    }
  }));

  it("has no StashDB Scope to choose, and nothing says to, a year saved or not", withClock(T0, async () => {
    for (const settings of [{}, { stashdbScope: null, importFromYear: 2027 }]) {
      const { w, meadows, harbours } = world(settings);
      await build(w);
      await runBackgroundWork(w);
      assert.deepEqual([...keptIds(w)].sort(), [...meadows, ...harbours].filter(inWeek).map(idOf).sort());
      const page = await statusPage(w);
      assert.equal((page.data.catalogue as Row[]).find((r) => r.key === "scope"), undefined);
      assert.doesNotMatch(JSON.stringify(page.data), /StashDB's Scope/);
      assert.deepEqual(((await handle({ method: "GET", path: "/ether/health" }, w.h)).body as { status: string; reason: string }).status, "ok");
    }
  }));

  it("the wizard's build step passes once pressed, saying each thing once", withClock(T0, async () => {
    const { w } = world();
    assert.equal((await wizardTest(w)).ok, false, "not before the press");
    const action = await wizardBuild(w);
    assert.equal(action.ok, true);
    assert.equal(action.job, RUN_NOW_JOB);
    const test = await wizardTest(w);
    assert.equal(test.ok, true);
    assert.match(test.detail, /^New ThePornDB Scenes: 0 of 7 days, 0 Scenes kept\.$/);
    // Ether shows the step's body, the action's detail, then the test's when it differs: none repeats another.
    const sentences = (s: string) => s.split(/(?<=\.) /);
    const shared = sentences(action.detail).filter((s) => sentences(test.detail).includes(s) || sentences(BUILD_BODY).includes(s));
    assert.deepEqual(shared, [], `${action.detail} | ${test.detail}`);
  }));
});

/** StashDB's key saved too, its fake answering (holding none of ThePornDB's Studios here). */
function addStashDB(w: Install, db = new FakeStashDB()) {
  const stashdb = stashdbFetch(db);
  const tpdb = w.tpdb;
  (w.h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => (request.url.startsWith("https://api.theporndb.net/") ? tpdb.fetch(request) : stashdb(request)));
  w.h.secrets.set(API_KEY_SECRET, "key");
}

describe("Days of recent Scenes with StashDB's key too", () => {
  it("the week's Scenes StashDB lacks are kept", withClock(T0, async () => {
    const { w, meadows, harbours } = world();
    addStashDB(w);
    await runBackgroundWork(w);
    assert.deepEqual([...new Set(scenesAsked(w))], lastWeek, "yesterday first, then each day back");
    assert.deepEqual([...keptIds(w)].sort(), [...meadows, ...harbours].filter(inWeek).map(idOf).sort());
  }));

  it("with no StashDB Scope chosen: the days are walked, nothing of StashDB is built, and the Owner is told to choose", withClock(T0, async () => {
    const { w, meadows, harbours } = world();
    const db = new FakeStashDB();
    db.scenes = [FakeStashDB.scene(1, T0 - DAY), FakeStashDB.scene(2, T0 - 2 * DAY)];
    addStashDB(w, db);
    const pressed = await build(w);
    assert.match(pressed.toast.text, /^Choose StashDB's Scope/);
    await runBackgroundWork(w);
    assert.deepEqual([...keptIds(w)].sort(), [...meadows, ...harbours].filter(inWeek).map(idOf).sort(), "ThePornDB's Scenes alone");
    const { data } = await statusPage(w);
    assert.equal((data.catalogue as Row[]).find((r) => r.key === "scope")?.value, "Not chosen: nothing is built until it is");
    assert.match(JSON.stringify((await handle({ method: "GET", path: "/ether/health" }, w.h)).body), /Choose StashDB's Scope in the StashDB tab of settings, then press Build the Catalogue in the add-on's setup, on its Overview tab\./);

    // Chosen, and the build not asked for: said until it is.
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole" }) };
    const said = async () => JSON.stringify((await handle({ method: "GET", path: "/ether/health" }, w.h)).body);
    assert.equal(((await statusPage(w)).data.catalogue as Row[]).find((r) => r.key === "next")?.value, "Waits for Build the Catalogue");
    assert.match(await said(), /StashDB's Scenes are not imported yet\. Press Build the Catalogue in the add-on's setup, on its Overview tab\./);
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole", [ENABLED_SETTING]: false }) };
    assert.doesNotMatch(await said(), /not imported yet/, "StashDB's card off: a build would not start");
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole" }) };
    const unbuilt = attentionFacts({ unread: {}, keySaved: true, thePornDBKeySaved: true, record: { v: 1 }, state: { lastError: null, scenesSince: null, run: null }, thePornDBFailure: { lastError: "down", failedAt: T0 }, usage: null, scan: {}, work: { v: 1, tasks: {} }, now: T0, scopeMissing: null, stashDbOn: true });
    assert.deepEqual(attentionReasons(unbuilt).map((r) => r.key), ["theporndb-sync-failed", "stashdb-unbuilt"], "a failed sync is never hidden behind it");
    await build(w);
    assert.doesNotMatch(await said(), /not imported yet/);
  }));

  it("takes its turn among the long queues: StashDB's build is the first build", withClock(T0, async () => {
    const { w } = world();
    addStashDB(w);
    assert.equal(await thePornDBWideningTask.wanted(w.h, T0), QUEUE);
  }));

  it("carries on when StashDB's key is added, keeping what it kept", withClock(T0, async () => {
    const { w } = world();
    await build(w);
    await runBackgroundWork(w, 3);
    const before = keptIds(w);
    assert.ok(before.size > 0);
    addStashDB(w);
    await runBackgroundWork(w);
    assert.deepEqual([...new Set(scenesAsked(w))], lastWeek, "every day of the week walked");
    assert.ok([...before].every((id) => keptIds(w).has(id)), "what it kept stays");
  }));

  it("stops at the Owner's 0", withClock(T0, async () => {
    const { w } = world({ theporndbRecentDays: 0 });
    addStashDB(w);
    await runBackgroundWork(w);
    assert.deepEqual(scenesAsked(w), []);
  }));

  it("reads ThePornDB's days alone, whatever StashDB's", withClock(T0, async () => {
    for (const [recentDays, theporndbRecentDays] of [[0, 3], [5, 30]] as const) {
      const { w } = world({ recentDays, theporndbRecentDays });
      await build(w);
      await runNowJob(w);
      assert.deepEqual([...new Set(scenesAsked(w))], Array.from({ length: theporndbRecentDays }, (_, i) => dayOf(T0 - (i + 1) * DAY)), `${recentDays} for StashDB`);
    }
  }));
});
