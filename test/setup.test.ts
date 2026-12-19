// The set-up checklist on the Status page (`src/status/setup.ts`, `src/status/page.ts`): six steps
// to a playing Scene, each turned done by the event the spec names, driven through the route a
// real Ether calls. Only what the Owner sees is asserted: the page's panels, rows and buttons, and
// the health route's answer.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { ADAPTER_PREFIX, handle } from "../src/plugin.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";
import { forgetCounts } from "../src/stash/counts.ts";
import { catalogueTask } from "../src/catalogue/work-task.ts";
import { feedStep } from "../src/playback/feed.ts";
import { checkSpecStrings, validatePluginSpec } from "./viewspec.ts";
import { counted, MIN, NOW, panelTitles, put } from "./status-helpers.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
const en: Record<string, string> = manifest.ether.strings.en;

type Row = { key: string; label: string; value: string; tone: string };

async function page(h: MemoryHost): Promise<StatusPage> {
  const res = await handle({ method: "GET", path: STATUS_PAGE }, h);
  assert.equal(res.status, 200);
  const body = res.body as unknown as StatusPage;
  assert.deepEqual(validatePluginSpec(JSON.parse(JSON.stringify(body.spec))), []);
  assert.deepEqual(checkSpecStrings(body.spec, en), []);
  return body;
}

async function health(h: MemoryHost): Promise<{ status: string; reason: string }> {
  return JSON.parse((await handle({ method: "GET", path: "/ether/health" }, h)).body as string) as { status: string; reason: string };
}

const step = (body: StatusPage, number: number): Row => body.data.setup[number - 1]!;
const done = (body: StatusPage) => body.data.setup.map((r) => r.value === "Done");
/** The labels of the page's buttons, as English, with their actions. */
const buttons = (body: StatusPage) => [...JSON.stringify(body.spec).matchAll(/"label":"\$t:(\w+)","action":"([\w-]+)"/g)].map((m) => `${en[m[1]!]} -> ${m[2]}`);

/** StashDB over the host's HTTP: an account with no Scenes, or one that refuses the key. */
const stashdb = (accepts = true) =>
  httpOf(() =>
    accepts
      ? { status: 200, headers: {}, body: JSON.stringify({ data: { version: { version: "v0.10.3" }, me: { name: "x", roles: ["READ"] }, queryScenes: { count: 0, scenes: [] }, queryEdits: { count: 0, edits: [] } } }) }
      : { status: 401, headers: {}, body: "" },
  );

function fresh(options: ConstructorParameters<typeof MemoryHost>[0] = {}): MemoryHost {
  return new MemoryHost(options);
}

function withKey(options: ConstructorParameters<typeof MemoryHost>[0] = {}, accepts = true): MemoryHost {
  const h = fresh(options);
  h.secrets.set("stashdbApiKey", "key");
  (h as unknown as { http: unknown }).http = stashdb(accepts);
  (h as unknown as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole" }) };
  return h;
}

const test = (h: MemoryHost) => handle({ method: "POST", path: "/ether/test" }, h);
const build = (h: MemoryHost) => handle({ method: "POST", path: "/ether/action/catalogue" }, h);
async function runBuild(h: MemoryHost): Promise<void> {
  for (let i = 0; i < 20; i++) {
    if ((await catalogueTask.step(h, Date.now(), undefined)).done) return;
  }
  assert.fail("the build did not finish");
}
const stashflow = (h: MemoryHost, operationName: string, variables: Record<string, unknown> = {}) =>
  handle({ method: "POST", path: `${ADAPTER_PREFIX}/graphql`, headers: { "X-Ether-Viewer": "7" }, body: { operationName, query: `query ${operationName} { x }`, variables } }, h);

/** New releases read once, as Background work steps it (here with or without the StashDB key). */
const readFeed = (h: MemoryHost) => feedStep(h);

describe("the set-up checklist", () => {
  it("lists six steps to a playing Scene on a fresh install, the first saying what to do", async () => {
    const h = fresh();
    const body = await page(h);
    assert.deepEqual(panelTitles(body.spec), ["$t:statusSetupPanel"]);
    assert.equal(en.statusSetupPanel, "Set up");
    assert.deepEqual(body.data.setup.map((r) => r.label), [
      "1. Connect a Catalogue source",
      "2. Choose what to import",
      "3. Build the Catalogue",
      "4. Set up sources",
      "5. Connect an app",
      "6. Play a Scene",
    ]);
    assert.equal(step(body, 1).value, "Save a StashDB API key, a ThePornDB API token, or both. StashDB is invite-only: with an account at stashdb.org, copy the API key from your account page into StashDB's card on Ether's Integrations page. ThePornDB is open to anyone: make a free account at theporndb.net and copy the API token from its API page into ThePornDB's card on Ether's Integrations page.");
    // Only the first step not done shows its instruction.
    assert.deepEqual(body.data.setup.slice(1).map((r) => r.value), ["Not done yet", "Not done yet", "Not checked yet", "Not done yet", "Not done yet"]);
    assert.deepEqual(body.data.setup.slice(1).map((r) => r.tone), ["muted", "muted", "muted", "muted", "muted"]);
    assert.deepEqual(buttons(body), [], "nothing to build before a key is saved");
    // The checklist says a key is needed; Needs attention does not say it again, and health still does.
    assert.deepEqual(body.data.attention, []);
    assert.deepEqual(await health(h), { status: "attention", reason: "Add a StashDB API key on StashDB's card on Ether's Integrations page, or a ThePornDB API token on ThePornDB's card on Ether's Integrations page." });
  });

  describe("1. Connect a Catalogue source, with a StashDB key", () => {
    it("is done once a key is saved, and moves the Owner on to what to import", async () => {
      const h = withKey();
      const body = await page(h);
      assert.deepEqual(done(body), [true, false, false, false, false, false]);
      assert.equal(step(body, 1).tone, "positive");
      assert.match(step(body, 2).value, /^Choose StashDB's Scope first .* Widening it later checks every Scene again, and narrowing it removes the Scenes it leaves out unless played, rated, starred, in a playlist, with a Local file or in a Pack \(a search or a page finds them again\), so choose now, then press Build the Catalogue\.$/);
      assert.equal(step(body, 3).value, "Not done yet");
      assert.deepEqual(buttons(body), ["Build the Catalogue -> catalogue"]);
      assert.deepEqual(panelTitles(body.spec), ["$t:statusSetupPanel"]);
    });

    it("stays done when StashDB accepts the key (Test)", async () => {
      const h = withKey();
      assert.equal(((await test(h)).body as unknown as { ok: boolean }).ok, true);
      assert.deepEqual(done(await page(h)), [true, false, false, false, false, false]);
      assert.equal((await health(h)).status, "ok");
    });

    it("is not done when StashDB rejects the key (Test), and says so", async () => {
      const h = withKey({}, false);
      await test(h);
      const body = await page(h);
      assert.deepEqual(done(body), [false, false, false, false, false, false]);
      assert.equal(step(body, 1).value, "StashDB rejected the API key. Check it on StashDB's card on Ether's Integrations page, then press Test connection there.");
      assert.deepEqual(buttons(body), [], "no build with a rejected key");
      assert.deepEqual(body.data.attention, [], "the checklist says it; Needs attention does not repeat it");
      assert.deepEqual(await health(h), { status: "attention", reason: "StashDB rejected the API key; check it on StashDB's card on Ether's Integrations page." });
      // A corrected key, tested: done again.
      (h as unknown as { http: unknown }).http = stashdb(true);
      await test(h);
      assert.deepEqual(done(await page(h)), [true, false, false, false, false, false]);
      assert.equal((await health(h)).status, "ok");
    });

    it("is not done when the build's own StashDB request has the key rejected", async () => {
      const h = withKey({}, false);
      await build(h);
      await runBuild(h);
      const body = await page(h);
      assert.equal(step(body, 1).value, "StashDB rejected the API key. Check it on StashDB's card on Ether's Integrations page, then press Test connection there.");
      assert.equal(step(body, 2).value, "Done");
      assert.equal((await health(h)).reason, "StashDB rejected the API key; check it on StashDB's card on Ether's Integrations page.");
    });
  });

  describe("2. Choose what to import, 3. Build the Catalogue", () => {
    it("step 2 is done when the build is asked for; step 3 then says it takes hours", async () => {
      const h = withKey();
      assert.deepEqual((await build(h)).body, { toast: { text: "The StashDB build starts within a few minutes", kind: "info" }, refresh: true });
      const body = await page(h);
      assert.deepEqual(done(body), [true, true, false, false, false, false]);
      assert.equal(step(body, 3).value, "The build starts within a few minutes. A full build takes hours and carries on while this page is closed. Press Build the Catalogue if it has stopped.");
      assert.deepEqual(buttons(body), ["Build the Catalogue -> catalogue"]);
      // The Catalogue panel is drawn once a build has started, without Sync now.
      assert.deepEqual(panelTitles(body.spec), ["$t:statusSetupPanel", "$t:statusCataloguePanel"]);
    });

    it("step 3 shows the build's progress while it runs", async () => {
      const h = withKey();
      await build(h);
      put(h, "catalogue/state", { version: 1, scenesSince: null, editsSince: null, lastFinished: null, lastError: null, run: { kind: "import", startedAt: "2026-11-22T10:00:00Z", tasks: [{ walk: "scenes" }], cursor: null, newestScene: null, sceneTotal: 1_100_000, counts: { upserted: 12_345, deleted: 0, performerMoves: 0, refetches: 0 }, retries: 0, shape: 1 } });
      const body = await page(h);
      assert.equal(step(body, 3).value, "Building: 12,345 of 1,100,000 Scenes so far. A full build takes hours and carries on while this page is closed.");
    });

    it("step 3 is done when the build has finished, and the button reads Sync now", async () => {
      const h = withKey();
      await build(h);
      await runBuild(h);
      const body = await page(h);
      assert.deepEqual(done(body), [true, true, true, false, false, false]);
      assert.match(step(body, 4).value, /^Not checked yet\. In Ether's Sources, add an indexer that covers adult releases, and a debrid or Usenet service\./);
      assert.deepEqual(buttons(body), ["Sync now -> catalogue"]);
      assert.deepEqual(panelTitles(body.spec), ["$t:statusSetupPanel", "$t:statusCataloguePanel"]);
    });
  });

  describe("4. Set up sources", () => {
    const feed = (h: MemoryHost) => readFeed(h);

    it("reads not checked yet, with what to add, before any search has run", async () => {
      const h = withKey({ sources: { indexers: [] } });
      await build(h);
      await runBuild(h);
      const body = await page(h);
      assert.deepEqual(done(body), [true, true, true, false, false, false]);
      assert.equal(
        step(body, 4).value,
        "Not checked yet. In Ether's Sources, add an indexer that covers adult releases, and a debrid or Usenet service. This step is done when a search has had an answer from an indexer.",
      );
    });

    it("says no indexer answered, with what to add, once a search has run unanswered", async () => {
      // An Ether with no indexer set up: a search answers nothing, from nobody.
      const h = withKey({ sources: { indexers: [] } });
      await build(h);
      await runBuild(h);
      await feed(h);
      const body = await page(h);
      assert.deepEqual(done(body), [true, true, true, false, false, false]);
      assert.equal(
        step(body, 4).value,
        "No indexer answered the last search. In Ether's Sources, add an indexer that covers adult releases, and a debrid or Usenet service. This step is done when a search has had an answer from an indexer.",
      );
    });

    it("is not done by an indexer that only timed out, and says none answered", async () => {
      const h = fresh({ sources: { indexers: [{ indexerId: "1", indexer: "Slow", status: "timed_out", ms: 3000 }] } });
      assert.equal(step(await page(h), 4).value, "Not checked yet");
      await feed(h);
      assert.equal(step(await page(h), 4).value, "No indexer answered the last search");
    });

    it("costs a search nothing more once it is recorded that one ran unanswered", async () => {
      const h = fresh({ sources: { indexers: [] } });
      const ops: string[] = [];
      const get = h.kv.get.bind(h.kv);
      const putRaw = h.kv.put.bind(h.kv);
      h.kv.get = (key: string) => (ops.push(`get ${key}`), get(key));
      h.kv.put = (key: string, v: string) => (ops.push(`put ${key}`), putRaw(key, v));
      await feed(h);
      await feed(h);
      ops.length = 0;
      await feed(h);
      assert.deepEqual(ops.filter((o) => o.endsWith("setup/progress")), []);
    });

    it("is done once an indexer has answered a search, even one that found nothing", async () => {
      const h = fresh({ sources: { search: () => [] } });
      await feed(h);
      const body = await page(h);
      assert.deepEqual(done(body), [false, false, false, true, false, false]);
    });
  });

  describe("5. Connect an app", () => {
    it("says what to type into StashFlow, and where the token is made", async () => {
      const h = withKey({ sources: { search: () => [] } });
      await build(h);
      await runBuild(h);
      await readFeed(h);
      const body = await page(h);
      assert.deepEqual(done(body), [true, true, true, true, false, false]);
      assert.equal(
        step(body, 5).value,
        "In Ether, turn Stash on in Apps, then open Connect apps, choose Stash and create a sign-in. In StashFlow, add a server: the Stash URL is the Server address Ether shows, the authentication method is Bearer Token, and the token is the Access token. For Kodi, the token goes in the server address: see Connecting Kodi in the user guide, github.com/FizzWhirl/ether-stash-plugin/blob/main/docs/user-guide.md#connecting-kodi",
      );
      assert.equal(step(body, 6).value, "Not done yet");
    });

    it("is done once a StashFlow request has been served", async () => {
      const h = fresh();
      assert.equal((await stashflow(h, "Version")).status, 200);
      assert.deepEqual(done(await page(h)), [false, false, false, false, true, false]);
    });

    it("costs a request nothing once recorded: no stored read or write more", async () => {
      const { h } = counted(fresh());
      const kv = h.kv;
      const ops: string[] = [];
      const get = kv.get.bind(kv);
      const putRaw = kv.put.bind(kv);
      kv.get = (key: string) => (ops.push(`get ${key}`), get(key));
      kv.put = (key: string, v: string) => (ops.push(`put ${key}`), putRaw(key, v));
      // The first request records the step; the second, on the same instance, sees it recorded.
      await stashflow(h, "Version");
      await stashflow(h, "Version");
      assert.deepEqual(ops.filter((o) => o.endsWith("setup/progress")), ["get setup/progress", "put setup/progress", "get setup/progress"]);
      ops.length = 0;
      await stashflow(h, "Version");
      await stashflow(h, "Version");
      assert.deepEqual(ops.filter((o) => o.endsWith("setup/progress")), []);
      assert.deepEqual(ops.filter((o) => o.startsWith("put")), [], "a served request writes nothing");
    });
  });

  describe("6. Play a Scene", () => {
    const SCENE = "11111111-1111-4111-8111-111111111111";

    it("is done once a Viewer's app reports a Scene played", async () => {
      const h = fresh();
      await stashflow(h, "FindScenes");
      let body = await page(h);
      assert.deepEqual(done(body), [false, false, false, false, true, false]);
      await stashflow(h, "SceneAddPlay", { id: SCENE });
      body = await page(h);
      assert.deepEqual(done(body), [false, false, false, false, true, true]);
    });

    it("is done by a Scene's saved activity too, once some of it was watched", async () => {
      const h = fresh();
      await stashflow(h, "SceneSaveActivity", { id: SCENE, resume_time: 0, play_duration: 0 });
      assert.equal(step(await page(h), 6).value, "Not done yet");
      await stashflow(h, "SceneSaveActivity", { id: SCENE, resume_time: 12, play_duration: 10 });
      assert.equal(step(await page(h), 6).value, "Done");
    });

    it("says to open a Scene and press Play when it is the step to do", async () => {
      const h = withKey({ sources: { search: () => [] } });
      await build(h);
      await runBuild(h);
      await readFeed(h);
      await stashflow(h, "Version");
      const body = await page(h);
      assert.deepEqual(done(body), [true, true, true, true, true, false]);
      assert.equal(step(body, 6).value, "Open a Scene in StashFlow and press Play.");
    });
  });

  it("is one line once all six are done, above the panels an Owner acts on", async () => {
    const h = withKey({ sources: { search: () => [] } });
    await build(h);
    await runBuild(h);
    await readFeed(h);
    await stashflow(h, "Version");
    await stashflow(h, "SceneAddPlay", { id: "11111111-1111-4111-8111-111111111111" });
    put(h, "counts/meta", { version: 1, live: { scenes: 12_345, expected: 12_345, fromStart: true, at: new Date(NOW).toISOString(), coverage: 1 } });
    put(h, "counts/live/availability", { yes: 4321, no: 8024 });
    forgetCounts(h);
    const state = JSON.parse(h.kv.get("catalogue/state") as string);
    put(h, "catalogue/state", { ...state, lastFinished: new Date(NOW - 12 * MIN).toISOString() });

    const body = await page(h);
    assert.deepEqual(body.spec.body[0], { kind: "text", content: { $: "summary" } });
    assert.deepEqual(panelTitles(body.spec), ["$t:statusCataloguePanel", "$t:statusPlayingPanel", "$t:statusWorkPanel"]);
    assert.deepEqual(buttons(body), ["Sync now -> catalogue", "Run now -> run-task"]);
    assert.deepEqual(done(body), [true, true, true, true, true, true]);
    const { statusPage } = await import("../src/status/page.ts");
    assert.equal((await statusPage(h, NOW)).data.summary, "Working: 4,321 Scenes Available, synced 12 minutes ago.");
    assert.deepEqual(await health(h), { status: "ok", reason: "" });

  });

  describe("once finished, set-up stays finished", () => {
    /** Every step done through its own route, the last being a Scene played. */
    async function finished(): Promise<MemoryHost> {
      const h = withKey({ sources: { search: () => [] } });
      await build(h);
      await runBuild(h);
      await readFeed(h);
      await stashflow(h, "Version");
      await stashflow(h, "SceneAddPlay", { id: "11111111-1111-4111-8111-111111111111" });
      return h;
    }
    const AFTER = ["$t:statusAttentionPanel", "$t:statusCataloguePanel", "$t:statusPlayingPanel", "$t:statusWorkPanel"];

    it("a key StashDB then rejects is a Needs attention row with its fix, and the checklist does not come back", async () => {
      const h = await finished();
      (h as unknown as { http: unknown }).http = stashdb(false);
      await test(h);
      const body = await page(h);
      assert.deepEqual(body.spec.body[0], { kind: "text", content: { $: "summary" } });
      assert.deepEqual(panelTitles(body.spec), AFTER);
      assert.deepEqual(
        body.data.attention.map((r) => [r.key, r.label, r.value, r.tone]),
        [["key-rejected", "StashDB API key", "StashDB rejected the API key; check it on StashDB's card on Ether's Integrations page.", "negative"]],
      );
      assert.deepEqual(await health(h), { status: "attention", reason: "StashDB rejected the API key; check it on StashDB's card on Ether's Integrations page." });
    });

    it("a key then removed is a Needs attention row too", async () => {
      const h = await finished();
      h.secrets.delete("stashdbApiKey");
      const body = await page(h);
      assert.deepEqual(panelTitles(body.spec), AFTER);
      assert.deepEqual(body.data.attention.map((r) => [r.key, r.value]), [["key-missing", "Add a StashDB API key on StashDB's card on Ether's Integrations page, or a ThePornDB API token on ThePornDB's card on Ether's Integrations page."]]);
    });

    it("is finished whichever step came last, the key's included", async () => {
      // Every other step done while StashDB rejects the key: step 1 is still the checklist's.
      const h = withKey({ sources: { search: () => [] } });
      await build(h);
      await runBuild(h);
      await readFeed(h);
      await stashflow(h, "Version");
      (h as unknown as { http: unknown }).http = stashdb(false);
      await test(h);
      await stashflow(h, "SceneAddPlay", { id: "11111111-1111-4111-8111-111111111111" });
      let body = await page(h);
      assert.deepEqual(done(body), [false, true, true, true, true, true]);
      assert.deepEqual(body.data.attention, [], "before set-up is finished the key is step 1's business");
      // The key corrected and tested: finished, and it stays so when the key is rejected again.
      (h as unknown as { http: unknown }).http = stashdb(true);
      await test(h);
      assert.deepEqual(panelTitles((await page(h)).spec), ["$t:statusCataloguePanel", "$t:statusPlayingPanel", "$t:statusWorkPanel"]);
      (h as unknown as { http: unknown }).http = stashdb(false);
      await test(h);
      body = await page(h);
      assert.deepEqual(panelTitles(body.spec), AFTER);
      assert.deepEqual(body.data.attention.map((r) => r.key), ["key-rejected"]);
    });
  });

  it("shows what else needs the Owner under the checklist, during set-up too", async () => {
    const h = withKey();
    await build(h);
    put(h, "local/scan", { v: 2, held: { at: NOW, files: 12, reasons: ["12 of 20 files are gone"], sample: ["a.mp4"] } });
    const body = await page(h);
    assert.deepEqual(panelTitles(body.spec), ["$t:statusSetupPanel", "$t:statusAttentionPanel", "$t:statusCataloguePanel"]);
    assert.deepEqual(body.data.attention.map((r) => r.key), ["scan-held"]);
    assert.equal((await health(h)).reason, body.data.attention[0]!.value);
  });

  it("draws within the Status page's read bound, with no network and no list of keys", async () => {
    const { h, reads } = counted(withKey());
    put(h, "setup/progress", { v: 1, key: "accepted", buildStarted: 1 });
    put(h, "catalogue/state", { version: 1, scenesSince: null, editsSince: null, lastFinished: null, lastError: null, run: null });
    const before = reads.get;
    await page(h);
    assert.ok(reads.get - before <= 12, `${reads.get - before} reads`);
    assert.equal(reads.list, 0);
  });
});
