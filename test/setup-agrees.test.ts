// What a real install showed at odds with itself: the build after a refused key, how long a build
// takes, the pages with neither key or with ThePornDB alone, a key corrected, the sources step in
// the wizard and on Status, and a job's line. Through Ether's own routes, as the Owner sees them.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { catalogueTask } from "../src/catalogue/work-task.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { plainFailure } from "../src/plain-failure.ts";
import { ADAPTER_PREFIX, handle } from "../src/plugin.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { THEPORNDB_KEY_REJECTED } from "../src/theporndb/refusals.ts";
import { progressLine, readWorkState, workStep } from "../src/work/job.ts";
import { runNowKey } from "../src/work/routes.ts";
import { stopped } from "../src/work/task.ts";
import { failSetupRead, put, value } from "./status-helpers.ts";

const stashdb = (accepts: boolean) =>
  httpOf(() =>
    accepts
      ? { status: 200, headers: {}, body: JSON.stringify({ data: { version: { version: "v0.10.3" }, me: { name: "x", roles: ["READ"] }, queryScenes: { count: 0, scenes: [] }, queryEdits: { count: 0, edits: [] } } }) }
      : { status: 401, headers: {}, body: "" },
  );
const answers = (h: MemoryHost, accepts: boolean) => ((h as unknown as { http: unknown }).http = stashdb(accepts));
const choose = (h: MemoryHost, settings: Record<string, unknown>) => ((h as unknown as { settings: unknown }).settings = { get: () => settings });

function withKey(accepts: boolean, options: ConstructorParameters<typeof MemoryHost>[0] = {}): MemoryHost {
  const h = new MemoryHost(options);
  h.secrets.set(API_KEY_SECRET, "key");
  answers(h, accepts);
  choose(h, { stashdbScope: "whole" });
  return h;
}

const status = async (h: MemoryHost) => ((await handle({ method: "GET", path: STATUS_PAGE }, h)).body as unknown as StatusPage).data;
const post = async (h: MemoryHost, path: string, body: unknown = {}) => {
  const answer = (await handle({ method: "POST", path, body }, h)).body;
  return (typeof answer === "string" ? JSON.parse(answer) : answer) as { ok: boolean; detail: string; message: string; toast?: { text: string } };
};
const wizard = (h: MemoryHost, step: string) => post(h, `/ether/v1/setup/${step}`);
const press = (h: MemoryHost) => post(h, "/ether/action/setup-build");
const stepOn = async (h: MemoryHost, key: string) => (await status(h)).setup.find((r) => r.key === key)!.value;
async function runBuild(h: MemoryHost): Promise<void> {
  for (let i = 0; i < 20; i++) if ((await catalogueTask.step(h, Date.now(), undefined)).done) return;
  assert.fail("the build did not end");
}
const running = (upserted: number, sceneTotal: number | null) => ({ version: 1, scenesSince: null, editsSince: null, lastFinished: null, lastError: null, run: { kind: "import", startedAt: "2026-12-25T10:00:00Z", tasks: [{ walk: "scenes" }], cursor: null, newestScene: null, sceneTotal, counts: { upserted, deleted: 0, performerMoves: 0, refetches: 0 }, retries: 0, shape: 1 } });
const FINISHED = { v: 1, key: "accepted", buildStarted: 1, buildFinished: 1, indexerAnswered: 1, stashflowServed: 1, scenePlayed: 1, finished: 1 };

describe("a build whose StashDB key was refused", () => {
  const REFUSED = "StashDB rejected the API key, so its Scenes are not being imported. Correct it in the first step, then press Build the Catalogue.";

  it("says so in the wizard's build step, not how many Scenes so far", async () => {
    const h = withKey(false);
    put(h, "setup/progress", { v: 1, buildStarted: 1 });
    await runBuild(h);
    assert.deepEqual(await wizard(h, "build"), { ok: false, detail: REFUSED });
  });

  it("says so when Build the Catalogue is pressed, and builds once the key is corrected", async () => {
    const h = withKey(false);
    await wizard(h, "catalogue");
    assert.deepEqual(await press(h), { ok: false, detail: REFUSED });
    answers(h, true);
    assert.deepEqual(await press(h), { ok: true, detail: "The StashDB build starts within 15 minutes." });
  });

  it("is not a build under way on the Status page of a finished set-up", async () => {
    const h = withKey(false);
    put(h, "setup/progress", { ...FINISHED, key: "rejected" });
    put(h, "catalogue/state", running(0, null));
    const data = await status(h);
    assert.equal(data.summary, "Nothing is built yet. See Needs attention.");
    assert.equal(value(data.catalogue, "next"), "Waits for an API key StashDB accepts");
  });
});

describe("how long a build takes", () => {
  it("is said by the Scope: minutes for the last days, hours for the whole", async () => {
    for (const [settings, words] of [
      [{ stashdbScope: "whole" }, "A full build takes hours"],
      [{ stashdbScope: "fromYear", importFromYear: 2020 }, "A build from 2020 on can take hours"],
      [{ stashdbScope: "recent", recentDays: 3 }, "A build of the last 3 days takes minutes"],
      [{ stashdbScope: "recent", recentDays: 1 }, "A build of the last day takes minutes"],
    ] as const) {
      const h = withKey(true);
      choose(h, settings);
      put(h, "setup/progress", { v: 1, buildStarted: 1 });
      put(h, "catalogue/state", running(120, 400));
      assert.equal(await stepOn(h, "build"), `Building: 120 of 400 Scenes so far. ${words} and carries on while this page is closed.`);
      assert.equal((await wizard(h, "build")).detail, `Building: 120 of 400 Scenes so far. ${words} and carries on after you close this.`);
    }
  });
});

describe("with neither key", () => {
  it("the app's home counts answer", async () => {
    const h = new MemoryHost();
    const { stats } = await stashGraphQL({ h }, "GetStats", "query GetStats { stats { scene_count performer_count studio_count tag_count } }");
    assert.deepEqual({ ...(stats as object) }, { ...(stats as object), scene_count: 0, performer_count: 0, studio_count: 0, tag_count: 0 });
  });

  it("what is missing names both sources, in an app and on the add-on's pages", async () => {
    const h = new MemoryHost();
    const reply = (await handle({ method: "POST", path: `${ADAPTER_PREFIX}/graphql`, headers: { "X-Ether-Viewer": "7" }, body: { operationName: "FindTags", query: "query FindTags { x }", variables: {} } }, h)).body;
    const said = (typeof reply === "string" ? JSON.parse(reply) : reply) as { errors: { message: string }[] };
    assert.equal(said.errors[0]!.message, "Performers, Studios and Tags cannot be listed: this server has no StashDB key and no ThePornDB token. Ask the person who runs it to add one.");
    assert.match((await post(h, "/ether/action/catalogue")).toast!.text, /StashDB API key .* or a ThePornDB API token/);
    put(h, "setup/progress", FINISHED);
    assert.equal(value((await status(h)).catalogue, "next"), "Waits for a StashDB API key or a ThePornDB API token");
  });
});

describe("the Scenes of a ThePornDB install whose sync has not counted them", () => {
  const holding = async () => {
    const { h } = thePornDBInstall();
    await h.kinds!.upsert(KIND, Array.from({ length: 46 }, (_, i) => ({ id: `tpdb-${i}`, level: "scene", playable: true, title: `Scene ${i}`, fields: {} })) as never);
    put(h, "setup/progress", { v: 1, thePornDB: "accepted", newScenesAsked: 1, newScenesKept: 2, indexerAnswered: 3, stashflowServed: 4, scenePlayed: 5, finished: 5 });
    return h;
  };

  it("are counted on Status, and those Available are not said to be none", async () => {
    const h = await holding();
    for (const counted of [false, true]) {
      // The sync's own count can be from before the first Scene was kept.
      if (counted) put(h, "theporndb/catalogue", { v: 1, favourite: 0, scenes: 0, countedAt: 1, inEther: 0, available: 0 });
      const data = await status(h);
      assert.equal(value(data.catalogue, "scenes"), "46");
      assert.equal(value(data.playing, "available"), "Not counted yet");
    }
  });

  it("with StashDB's key added later, are not nothing", async () => {
    const h = await holding();
    h.secrets.set(API_KEY_SECRET, "key");
    choose(h, { stashdbScope: "whole" });
    const data = await status(h);
    assert.equal(value(data.catalogue, "scenes"), "46");
    assert.match(data.summary, /^ThePornDB's Scenes are in the Catalogue; StashDB's are not built yet\./);
  });
});

describe("a refused key, corrected", () => {
  it("leaves Needs attention and health once Test passes, before the next sync", async () => {
    const h = withKey(false);
    put(h, "setup/progress", FINISHED);
    await runBuild(h);
    assert.deepEqual((await status(h)).attention.map((r) => r.key), ["key-rejected"]);
    answers(h, true);
    assert.equal((await post(h, "/ether/test")).ok, true);
    assert.deepEqual((await status(h)).attention, []);
    assert.equal(((await handle({ method: "GET", path: "/ether/health" }, h)).body as { status: string }).status, "ok");
  });
});

describe("a sync a refused key stopped", () => {
  const T0 = Date.parse("2026-12-25T10:00:00Z");
  const MIN = 60_000;
  const STARTS = "The StashDB build starts within 15 minutes.";
  const CARD = "/ether/v1/setup/stashdb";
  const pressed = async (h: MemoryHost, id: string) => (await h.kv.get(runNowKey(id))) !== null;

  /** Build pressed with a key StashDB accepted, then refused: Background work has tried and waits. */
  async function refusedBuild(): Promise<MemoryHost> {
    const h = withKey(false);
    put(h, "setup/progress", { v: 1, key: "accepted" });
    await press(h);
    for (let i = 0; (await readWorkState(h)).tasks.catalogue?.lastRanAt === undefined; i++) {
      assert.ok(i < 20, "the refused build did not end");
      mock.timers.setTime(Date.now() + ((await workStep(h, {}, Date.now, [catalogueTask])).continueInMs ?? 0));
    }
    assert.equal((await readWorkState(h)).tasks.catalogue!.notBefore! - Date.now() > 14 * MIN, true, "it waits 15 minutes");
    return h;
  }

  for (const [name, path] of [["Test", "/ether/test"], ["Check the keys", "/ether/v1/setup/catalogue"], ["the card's Test connection", CARD]] as const) {
    it(`goes on without its pause when ${name} finds the key accepted, and is not said to be building before it moves`, withClock(T0, async () => {
      const h = await refusedBuild();
      answers(h, true);
      await post(h, path);
      assert.deepEqual(await wizard(h, "build"), { ok: false, detail: STARTS });
      assert.match(await stepOn(h, "build"), /^The build starts within 15 minutes\./);
      assert.doesNotMatch(JSON.stringify(await status(h)), /0 Scenes so far/);
      const later = Date.now() + 3 * MIN;
      mock.timers.setTime(later);
      await workStep(h, {}, Date.now, [catalogueTask]);
      assert.equal((await readWorkState(h)).tasks.catalogue?.steppedAt, later, "stepped without the pause");
      assert.equal((await wizard(h, "build")).ok, true, "it moves");
    }));
  }

  it("is said to start on the Status page of a finished set-up", withClock(T0, async () => {
    const h = await refusedBuild();
    put(h, "setup/progress", { ...FINISHED, key: "rejected" });
    answers(h, true);
    await post(h, "/ether/test");
    assert.equal((await status(h)).summary, STARTS);
  }));

  it("is not pressed when the key was not refused, when another failure stopped it, or when it is not wanted", withClock(T0, async () => {
    const change: Record<string, (h: MemoryHost) => void> = {
      "still refused": (h) => answers(h, false),
      "accepted all along": (h) => put(h, "setup/progress", { v: 1, key: "accepted", buildStarted: 1 }),
      "another failure": (h) => put(h, "catalogue/state", { ...running(3, null), lastError: { failure: "bad_response", message: "StashDB answered badly", at: "2026-12-25T09:00:00Z" } }),
      "no Scope": (h) => choose(h, {}),
    };
    for (const [why, alter] of Object.entries(change)) {
      const h = await refusedBuild();
      answers(h, true);
      alter(h);
      await post(h, "/ether/test");
      assert.equal(await pressed(h, "catalogue"), false, why);
    }
  }));

  it("goes on for ThePornDB too, whose first days have not started", withClock(T0, async () => {
    for (const path of ["/ether/test", "/ether/v1/setup/catalogue", "/ether/v1/setup/theporndb"]) {
      const { h, tpdb } = thePornDBInstall();
      choose(h, { theporndbRecentDays: 3 });
      h.secrets.set(THEPORNDB_KEY_SECRET, "refused");
      put(h, "setup/progress", { v: 1, thePornDB: "accepted", newScenesAsked: 1 });
      await runBackgroundWork({ h });
      const paused = { ok: false, detail: "ThePornDB rejected the API token, so its Scenes are not being imported. Correct it in the first step, then press Build the Catalogue." };
      assert.deepEqual(await wizard(h, "build"), paused);
      h.secrets.set(THEPORNDB_KEY_SECRET, (tpdb.constructor as unknown as { TOKEN: string }).TOKEN);
      await post(h, path);
      assert.equal(await pressed(h, "theporndb-new-releases"), true, path);
      assert.deepEqual(await wizard(h, "build"), { ok: false, detail: "The import from ThePornDB starts within 15 minutes." });
      assert.equal(await stepOn(h, "build"), "The import from ThePornDB starts within 15 minutes.");
    }
  }));

  it("of ThePornDB's is no failure in Catalogue once its token is accepted", async () => {
    const { h } = thePornDBInstall();
    put(h, "theporndb/held", { v: 1 });
    put(h, "theporndb/sync", { v: 1, lastError: THEPORNDB_KEY_REJECTED, failedAt: Date.now() - 10 * MIN, lastFinished: Date.now() - 120 * MIN });
    const line = async () => value((await status(h)).catalogue, "theporndb");
    put(h, "setup/progress", { ...FINISHED, thePornDB: "rejected" });
    assert.match(await line(), /^The last sync failed: ThePornDB rejected the API token/);
    put(h, "setup/progress", { ...FINISHED, thePornDB: "accepted" });
    assert.match(await line(), /^Synced 2 hours ago/);
  });
});

describe("the build step with both sources", () => {
  it("says only that StashDB's Scenes wait, as ThePornDB's still come in", async () => {
    const h = withKey(false);
    h.secrets.set(THEPORNDB_KEY_SECRET, "token");
    put(h, "setup/progress", { v: 1, key: "rejected", thePornDB: "accepted", buildStarted: 1 });
    const { ok, detail } = await wizard(h, "build");
    assert.equal(ok, false);
    assert.match(detail, /^StashDB rejected the API key, so its Scenes are not being imported\./);
  });
});

describe("the build step with ThePornDB alone and its days to import at 0", () => {
  const ZERO = /^ThePornDB's days to import is 0 in the ThePornDB tab: set it to import/;

  it("is open in the wizard and on Status, both saying what to set", async () => {
    const { h } = thePornDBInstall();
    for (const record of [{}, { newScenesAsked: 1 }]) {
      put(h, "setup/progress", { v: 1, thePornDB: "accepted", ...record });
      const { ok, detail } = await wizard(h, "build");
      assert.equal(ok, false);
      assert.match(detail, ZERO);
      const next = (await status(h)).setup.find((r) => r.tone === "default")!;
      assert.match(next.value, ZERO, next.label);
    }
  });

  it("is done in both once a Studio is imported", async () => {
    const { h } = thePornDBInstall();
    put(h, "setup/progress", { v: 1, thePornDB: "accepted", studioImported: 1 });
    assert.equal((await wizard(h, "build")).ok, true);
    assert.equal(await stepOn(h, "build"), "Done");
  });

  it("does not send a finished set-up to Build, which would import nothing", async () => {
    const { h } = thePornDBInstall();
    put(h, "setup/progress", { v: 1, thePornDB: "accepted", finished: 1 });
    assert.doesNotMatch((await status(h)).summary, /Press Build the Catalogue/);
  });
});

describe("all six steps done", () => {
  const indexer = [{ indexerId: "1", indexer: "A", kind: "torznab" }];
  const done = { v: 1, key: "accepted", buildStarted: 1, buildFinished: 1, indexerSearched: 1, stashflowServed: 1, scenePlayed: 1 };
  const finishedPage = async (h: MemoryHost) => !JSON.stringify((await handle({ method: "GET", path: STATUS_PAGE }, h)).body).includes("$t:statusSetupPanel");
  const page = (h: MemoryHost) => handle({ method: "GET", path: STATUS_PAGE }, h);
  const test = (h: MemoryHost) => post(h, "/ether/test");

  for (const [name, see] of [["the Status page", page], ["Test", test]] as const) {
    it(`stays done once ${name} has seen it, though Ether's listing then fails`, async () => {
      const h = withKey(true, { sources: { listed: indexer } });
      put(h, "setup/progress", done);
      await see(h);
      h.sources = undefined;
      assert.equal(await finishedPage(h), true);
    });
  }

  for (const [name, see] of [["the Status page", page], ["Test", test]] as const) {
    it(`keeps what is recorded when one read of it fails as ${name} sees all six done`, async () => {
      for (const others of [0, 1]) {
        const h = withKey(true, { sources: { listed: indexer } });
        put(h, "setup/progress", done);
        failSetupRead(h, others);
        await see(h);
        const { finished: _, ...kept } = JSON.parse((await h.kv.get("setup/progress"))!) as Record<string, unknown>;
        assert.deepEqual(kept, done, `read ${others + 1} failed`);
      }
    });
  }

  it("is not held up by a refused key since removed", async () => {
    const h = withKey(true, { sources: { listed: indexer } });
    put(h, "setup/progress", { ...done, thePornDB: "rejected" });
    await page(h);
    h.sources = undefined;
    assert.equal(await finishedPage(h), true);
  });
});

describe("the sources step", () => {
  const indexer = [{ indexerId: "1", indexer: "A", kind: "torznab" }];
  const built = { v: 1, key: "accepted", buildStarted: 1, buildFinished: 1 };

  it("is done on Status when the wizard says it is, whatever a search heard, and Test goes on to the next", async () => {
    for (const [listed, record, done] of [[indexer, {}, true], [indexer, { indexerSearched: 1 }, true], [[], {}, false], [[], { indexerAnswered: 1 }, false]] as const) {
      const h = withKey(true, { sources: { listed: [...listed] } });
      put(h, "setup/progress", { ...built, ...record });
      assert.equal((await stepOn(h, "sources")) === "Done", done, "Status");
      if (!done) assert.match(await stepOn(h, "sources"), /^No indexer is set up in Ether yet\./);
      assert.match((await post(h, "/ether/test")).message, done ? /^Next is Connect an app/ : /^Next is Set up sources/);
      assert.equal((await wizard(h, "sources")).ok, done, "the wizard");
    }
  });

  it("does not hold up a set-up whose Scenes play from the Owner's own files, which searches nothing", async () => {
    const h = withKey(true, { sources: { listed: indexer } });
    put(h, "setup/progress", { ...built, stashflowServed: 1, scenePlayed: 1 });
    await wizard(h, "sources");
    await post(h, "/ether/test");
    h.sources = undefined;
    assert.match((await status(h)).summary, /^Working|^Scenes|^Nothing/);
    assert.ok(!JSON.stringify((await handle({ method: "GET", path: STATUS_PAGE }, h)).body).includes("$t:statusSetupPanel"), "finished stays finished");
  });
});

describe("a job's line", () => {
  it("never says its task's name twice", () => {
    const task = "Removing untouched Scenes";
    assert.equal(progressLine(task, "Removing untouched Scenes: 12 Scenes removed of 40 read.", "Recheck"), "Removing untouched Scenes: 12 Scenes removed of 40 read. · next: Recheck");
    assert.equal(progressLine(task, stopped(task)(new Error("disk full")).progress), "Removing untouched Scenes: Stopped: disk full");
    assert.equal(progressLine("Recheck", "Rechecking Available Scenes: 3 checked."), "Recheck: Rechecking Available Scenes: 3 checked.");
  });
});

describe("what each step and reason asks for", () => {
  it("step 2 asks only for Build once a Scope is chosen", async () => {
    const h = withKey(true);
    put(h, "setup/progress", { v: 1, key: "accepted" });
    assert.equal(await stepOn(h, "import"), "Press Build the Catalogue. A smaller Scope later removes untouched Scenes.");
    choose(h, {});
    assert.match(await stepOn(h, "import"), /^Choose StashDB's Scope in the StashDB tab of settings, then press Build the Catalogue\./);
  });

  it("the connect step names what the sign-in gives", async () => {
    assert.match((await wizard(new MemoryHost(), "connected")).detail, /In StashFlow, add a server with the sign-in's Server address and Access token \(Bearer Token\)\./);
  });

  it("an HTTP 403 is a refusal, not silence", () => {
    for (const source of ["StashDB", "ThePornDB"]) {
      assert.deepEqual(plainFailure({ message: `${source} answered HTTP 403`, failure: "unreachable" }), { words: `${source} refused the request`, noAnswer: false });
    }
  });
});
