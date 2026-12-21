// Ether's setup wizard (`src/status/guided-setup.ts`): the steps the manifest declares, each
// test route answered as Ether reads it (`{ok, detail}`), driven through the routes a real Ether
// calls. A step passes exactly when the Status page's checklist calls it done.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { ADAPTER_PREFIX, handle } from "../src/plugin.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { SETUP_KEY } from "../src/status/setup.ts";
import { TEST_ROUTE } from "../src/catalogue/integration.ts";
import { lintCopy } from "./viewspec.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
const schema = JSON.parse(await readFile(new URL("../settings.schema.json", import.meta.url), "utf8"));

type Step = { key: string; title: string; body: string; fields?: string[]; fieldHelp?: Record<string, string>; test?: string; testLabel?: string; skipLabel?: string; action?: string; waitFor?: boolean; link?: string; linkLabel?: string; grant?: string; appToken?: string; required: boolean; optional?: boolean };
const steps: Step[] = manifest.ether.contributes.setup.steps;

const call = async (h: MemoryHost, path: string, body: unknown = { step: "x", fields: {} }) => {
  const res = await handle({ method: "POST", path, body: JSON.stringify(body) }, h);
  assert.equal(res.status, 200, path);
  // Ether unmarshals a setup answer itself: an object, never a JSON string.
  assert.equal(typeof res.body, "object", path);
  return res.body as unknown as { ok: boolean; detail: string };
};

const stashdb = (accepts: boolean) =>
  httpOf(() =>
    accepts
      ? { status: 200, headers: {}, body: JSON.stringify({ data: { version: { version: "v0.10.3" }, me: { name: "x", roles: ["READ"] }, queryScenes: { count: 0, scenes: [] }, queryEdits: { count: 0, edits: [] } } }) }
      : { status: 401, headers: {}, body: "" },
  );

const withRecord = (record: Record<string, unknown>, options: ConstructorParameters<typeof MemoryHost>[0] = {}) => {
  const h = new MemoryHost(options);
  void h.kv.put(SETUP_KEY, JSON.stringify({ v: 1, ...record }));
  return h;
};

describe("the steps the manifest declares", () => {
  it("walks the checklist's six steps in order, with the folder grant before StashFlow", () => {
    assert.deepEqual(
      steps.map((s) => s.key),
      ["stashdb", "import", "build", "sources", "folders", "stashflow", "play"],
    );
  });

  it("requires only the key: Ether hides the library until a required step passes or is skipped", () => {
    assert.deepEqual(steps.filter((s) => s.required && !s.optional).map((s) => s.key), ["stashdb"]);
    assert.deepEqual(steps.filter((s) => s.optional).map((s) => s.key), ["import", "folders"]);
  });

  it("collects only settings the schema has, and the StashDB, ThePornDB and What to import tabs entire, in order", () => {
    const keys = new Set<string>();
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") {
        const o = v as Record<string, unknown>;
        if (typeof o.key === "string") keys.add(o.key);
        Object.values(o).forEach(walk);
      }
    };
    walk(schema);
    for (const s of steps) for (const f of s.fields ?? []) assert.ok(keys.has(f), `${s.key}: ${f}`);
    const tabs = (schema.groups as Array<{ id: string; fields: Array<{ key: string }> }>).filter((g) => ["stashdb", "import", "theporndb"].includes(g.id));
    assert.equal(tabs.length, 3);
    assert.deepEqual(
      steps.find((s) => s.key === "import")!.fields,
      tabs.flatMap((g) => g.fields.map((f) => f.key)).filter((k) => k !== "stashdbApiKey" && k !== "theporndbApiKey"),
    );
  });

  it("names a route this add-on answers for every test and action", async () => {
    const h = new MemoryHost();
    for (const s of steps) {
      for (const path of [s.test, s.action]) {
        if (!path) continue;
        const res = await handle({ method: "POST", path, body: "{}" }, h);
        assert.equal(res.status, 200, `${s.key}: ${path}`);
      }
    }
  });

  it("keeps Ether's copy rules: one paragraph of 300 characters at most, labels of 40, no dashes or exclamations", () => {
    for (const s of steps) {
      assert.ok(s.title.length <= 60 && s.body.length <= 300 && !/[\r\n]/.test(s.body), s.key);
      for (const text of [s.title, s.body, ...Object.values(s.fieldHelp ?? {})]) {
        assert.doesNotMatch(text, /[—–!]|\b(simply|just|easily)\b/i, `${s.key}: ${text}`);
      }
      for (const help of Object.values(s.fieldHelp ?? {})) assert.ok(help.length <= 120, s.key);
      if (s.waitFor || s.link) assert.ok(s.test, `${s.key}: a waiting or linked step needs a test`);
    }
  });

  // Issue #95: Ether v0.4.1-beta.2 shows these above the steps and after the last one, under
  // the same copy rules (`LintCopy`, 300 characters).
  it("opens with what to have ready and closes with what keeps running, in Ether's copy rules", () => {
    const { intro, closing } = manifest.ether.contributes.setup as { intro: string; closing: string };
    for (const text of [intro, closing]) assert.equal(lintCopy(text, 300), "", text);
    assert.match(intro, /StashDB API key/);
    assert.match(closing, /Status page/);
  });

  it("makes the app sign-in for the Stash adapter, which uses Ether's tokens", () => {
    const adapter = manifest.ether.contributes.frontendAdapters.find((a: { key: string }) => a.key === steps.find((s) => s.key === "stashflow")!.appToken);
    assert.equal(adapter?.auth, "ether_token");
    assert.equal(manifest.ether.permissions.folders, "read");
  });
});

describe("1. Connect a Catalogue source: StashDB's card test", () => {
  it("says StashDB accepted the key", async () => {
    const h = new MemoryHost();
    h.secrets.set("stashdbApiKey", "key");
    (h as unknown as { http: unknown }).http = stashdb(true);
    assert.deepEqual(await call(h, TEST_ROUTE), { ok: true, message: "StashDB accepted the key.", detail: "StashDB accepted the key. Continue to the next step." });
  });

  it("fails without a key, and says why", async () => {
    const answer = await call(new MemoryHost(), TEST_ROUTE);
    assert.equal(answer.ok, false);
    assert.equal(answer.detail, "No StashDB API key is saved.");
  });
});

describe("3. Build the Catalogue", () => {
  it("asks for Build the Catalogue until the build has been asked for", async () => {
    assert.deepEqual(await call(new MemoryHost(), "/ether/v1/setup/build"), { ok: false, detail: "Press Build the Catalogue to start." });
  });

  it("waits once the build is asked for, until it is running", async () => {
    assert.deepEqual(await call(withRecord({ buildStarted: 1 }), "/ether/v1/setup/build"), { ok: false, detail: "The StashDB build starts within a few minutes." });
  });

  it("passes once the build is running, with how far it has got", async () => {
    const h = withRecord({ buildStarted: 1 });
    await h.kv.put("catalogue/state", JSON.stringify({ version: 1, scenesSince: null, editsSince: null, lastFinished: null, lastError: null, run: { kind: "import", startedAt: "2026-11-22T10:00:00Z", tasks: [{ walk: "scenes" }], cursor: null, newestScene: null, sceneTotal: 1_100_000, counts: { upserted: 12_345, deleted: 0, performerMoves: 0, refetches: 0 }, retries: 0, shape: 1 } }));
    assert.deepEqual(await call(h, "/ether/v1/setup/build"), { ok: true, detail: "Building: 12,345 of 1,100,000 Scenes so far. A full build takes hours and carries on after you close this." });
  });

  it("passes once the build has finished", async () => {
    assert.deepEqual(await call(withRecord({ buildStarted: 1, buildFinished: 2 }), "/ether/v1/setup/build"), { ok: true, detail: "The Catalogue is built. It syncs every hour from now on." });
  });

  it("says once that the first build starts: the action and the waiting test answer the same sentence, which Ether shows once", async () => {
    const h = new MemoryHost();
    h.secrets.set("stashdbApiKey", "key");
    (h as unknown as { http: unknown }).http = stashdb(true);
    (h as unknown as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole" }) };
    const action = await call(h, "/ether/action/setup-build", {});
    assert.deepEqual(action, { ok: true, detail: "The StashDB build starts within a few minutes." });
    assert.deepEqual(await call(h, "/ether/v1/setup/build"), { ok: false, detail: action.detail }, "waiting for it to run");
    assert.ok(!steps.find((s) => s.key === "build")!.body.includes(action.detail), "the step's body does not say it too");
  });

  it("the button needs a key first, naming both sources, in a sentence the wizard shows as an error", async () => {
    const res = await handle({ method: "POST", path: "/ether/action/setup-build", body: "{}" }, new MemoryHost());
    const answer = res.body as unknown as { ok: boolean; detail: string };
    assert.equal(answer.ok, false);
    assert.equal(answer.detail, "Connect a Catalogue source first: a StashDB API key on StashDB's card on Ether's Integrations page, or a ThePornDB API token on ThePornDB's card on Ether's Integrations page.");
  });
});

describe("4. Set up sources", () => {
  it("waits while Ether lists no indexer", async () => {
    const answer = await call(new MemoryHost({ sources: { listed: [] } }), "/ether/v1/setup/sources");
    assert.equal(answer.ok, false);
    assert.match(answer.detail, /^No indexer is set up in Ether yet\./);
  });

  it("passes once Ether lists one, naming them", async () => {
    const listed = [1, 2, 3, 4, 5].map((i) => ({ indexerId: String(i), indexer: `Indexer ${i}` }));
    const answer = await call(new MemoryHost({ sources: { listed } }), "/ether/v1/setup/sources");
    assert.equal(answer.ok, true);
    assert.match(answer.detail, /^Ether has 5 indexers: Indexer 1, Indexer 2, Indexer 3 and 2 more/);
  });

  it("says nothing more is needed when debrid is on", async () => {
    const listed = [{ indexerId: "1", indexer: "A", kind: "torznab" }];
    assert.equal((await call(new MemoryHost({ sources: { listed, debridEnabled: true } }), "/ether/v1/setup/sources")).detail, "Ether has 1 indexer: A, and a debrid service.");
  });

  it("without debrid, points torrents at a debrid service, and Usenet at the provider it cannot see", async () => {
    const torrents = [{ indexerId: "1", indexer: "A", kind: "torznab" }];
    assert.equal((await call(new MemoryHost({ sources: { listed: torrents } }), "/ether/v1/setup/sources")).detail, "Ether has 1 indexer: A. Add a debrid service in Sources: torrents play through it.");
    const usenet = [...torrents, { indexerId: "2", indexer: "B", kind: "newznab" }];
    assert.match((await call(new MemoryHost({ sources: { listed: usenet } }), "/ether/v1/setup/sources")).detail, /Usenet releases play through your Usenet provider/);
  });
});

describe("6. Connect an app and 7. Play a Scene", () => {
  // Ether starts the Stash app turned off and tells the add-on nothing of it; the only proof it is
  // on is an app's request, which is what Connect an app waits for. So turning it on is part of
  // that step, as its link, not a step whose only way on is the Owner's word.
  it("sends the Owner to Stash in Apps to turn it on, in the step that makes the sign-in", () => {
    const connect = steps.find((s) => s.key === "stashflow")!;
    assert.equal(connect.link, "/apps/plugin:community.fizzwhirl.stash-apps:stash");
    assert.equal(connect.linkLabel, "Turn on Stash in Apps");
    assert.equal(connect.appToken, "stash");
    assert.match(connect.body, /^\[Turn Stash on in Apps\]\(\/ether\/apps\/plugin:community\.fizzwhirl\.stash-apps:stash\)/);
    assert.equal(steps.find((s) => s.key === "app"), undefined);
  });

  it("says while it waits that a sign-in refused as app unavailable means Stash is still off", async () => {
    assert.match((await call(new MemoryHost(), "/ether/v1/setup/connected")).detail, /app unavailable, Stash is still off in Apps/);
  });

  it("wait for StashFlow's first request, which the adapter's own address answers too", async () => {
    const h = new MemoryHost();
    assert.equal((await call(h, "/ether/v1/setup/connected")).ok, false);
    // The Server address Ether gives is the adapter's root; StashFlow posts there as typed.
    const res = await handle({ method: "POST", path: ADAPTER_PREFIX, headers: { "X-Ether-Viewer": "12" }, body: JSON.stringify({ operationName: "GetVersion", query: "query GetVersion { version { version } }" }) }, h);
    assert.equal(res.status, 200);
    assert.match(typeof res.body === "string" ? res.body : JSON.stringify(res.body), /"version"/);
    assert.deepEqual(await call(h, "/ether/v1/setup/connected"), { ok: true, detail: "An app has connected." });
  });

  it("wait for a Scene to play", async () => {
    assert.equal((await call(new MemoryHost(), "/ether/v1/setup/play")).ok, false);
    assert.deepEqual(await call(withRecord({ scenePlayed: 1 }), "/ether/v1/setup/play"), { ok: true, detail: "A Scene has played. You are set up." });
  });
});
