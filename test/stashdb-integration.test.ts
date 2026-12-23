// StashDB's card on Ether's Integrations page (#14, `catalogue/integration.ts`): the
// manifest entry as Ether v0.3.33 validates it, Test connection, the status the card shows, and
// the sync held while the card is off.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { ENABLED_SETTING, OFF_TEXT, STATUS_KEY, TEST_ROUTE } from "../src/catalogue/integration.ts";
import { BUILD_KEY, STATE_KEY, catalogueStep, catalogueWanted, type JobStep } from "../src/catalogue/job.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { syncNowAction } from "../src/catalogue/sync-now.ts";
import { catalogueTask } from "../src/catalogue/work-task.ts";
import type { Host, HostFetchRequest } from "../src/host.ts";
import { handle } from "../src/plugin.ts";
import { readSetup } from "../src/status/setup.ts";
import { statusPage } from "../src/status/page.ts";
import { StashDBError, type StashDB } from "../src/stashdb/client.ts";
import { FakeStashDB, iso, T0 } from "../src/testing/fake-stashdb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";

const root = new URL("../", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("manifest.json", root), "utf8"));
const schema = JSON.parse(await readFile(new URL("settings.schema.json", root), "utf8"));

function hostWith(settings: Record<string, unknown> = {}, key: string | null = "key"): MemoryHost {
  const host = new MemoryHost();
  if (key) host.secrets.set(API_KEY_SECRET, key);
  (host as unknown as { settings: { get(): unknown } }).settings = { get: () => ({ stashdbScope: "whole", ...settings }) };
  return host;
}

/** StashDB's `me` check answered: the key known (`accepted`) or not. */
function stashdbAnswering(host: MemoryHost, accepted: boolean): HostFetchRequest[] {
  const sent: HostFetchRequest[] = [];
  (host as unknown as { http: unknown }).http = httpOf((request) => {
    sent.push(request);
    const data = { version: { version: "0.6" }, me: accepted ? { roles: ["READ"] } : null };
    return { status: 200, headers: {}, body: JSON.stringify({ data }) };
  });
  return sent;
}

async function runJob(host: Host, db: StashDB, clock = { t: T0 }): Promise<JobStep[]> {
  const steps: JobStep[] = [];
  for (let i = 0; i < 1000; i++) {
    const step = await catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });
    steps.push(step);
    if (step.done || step.continueInMs === undefined) return steps;
  }
  throw new Error("job did not finish");
}

const status = async (host: MemoryHost) => JSON.parse((await host.kv.get(STATUS_KEY)) ?? "null") as { count?: number; lastSync?: string; health: string } | null;

describe("StashDB's card, as declared", () => {
  const card = manifest.ether.contributes.integrations?.find((i: { key: string }) => i.key === "stashdb");

  it("is a catalogue of Scenes whose key is the API key setting, tested at a setup route", () => {
    assert.ok(card, "declared");
    assert.equal(card.role, "catalog");
    assert.deepEqual(card.mediaKinds, ["scene"]);
    assert.deepEqual(card.requiredFields, [API_KEY_SECRET]);
    assert.equal(card.testRoute, TEST_ROUTE);
    assert.match(card.testRoute, /^\/ether\/v1\/setup\/[a-z0-9-]+$/, "one segment after setup/");
    assert.ok(card.label.length <= 40 && card.description.length <= 160);
    assert.ok(existsSync(new URL(card.logo, root)), "the logo is a file of the package");
    assert.ok(!card.defaultEnabled, "a card with required fields is not on by default");
  });

  it("names a settings field that exists, a secret, and no settings tab is left holding only it", () => {
    const fields = schema.groups.flatMap((g: { fields: { key: string; kind: string }[] }) => g.fields);
    assert.equal(fields.find((f: { key: string }) => f.key === API_KEY_SECRET)?.kind, "secret");
    assert.ok(manifest.ether.permissions.secrets.includes(API_KEY_SECRET));
    assert.ok(!schema.groups.some((g: { fields: { key: string }[] }) => g.fields.every((f) => f.key === API_KEY_SECRET)), "Ether prunes the field, not its tab");
  });
});

describe("Test connection", () => {
  it("answers ok as an object when StashDB knows the key, and notes it for set-up step 1", async () => {
    const host = hostWith();
    const sent = stashdbAnswering(host, true);
    const reply = await handle({ method: "POST", path: TEST_ROUTE }, host);
    assert.equal(reply.status, 200);
    assert.equal((reply.body as unknown as { ok: boolean }).ok, true, "an object Ether unmarshals, not a string");
    assert.equal(sent.length, 1);
    assert.equal((await readSetup(host.kv)).key, "accepted");
  });

  it("answers not ok when StashDB rejects the key, and step 1 says so", async () => {
    const host = hostWith();
    stashdbAnswering(host, false);
    const reply = await handle({ method: "POST", path: TEST_ROUTE }, host);
    assert.equal((reply.body as unknown as { ok: boolean }).ok, false);
    assert.equal((await readSetup(host.kv)).key, "rejected");
  });

  it("answers not ok with no key saved, asking StashDB nothing", async () => {
    const host = hostWith({}, null);
    const sent = stashdbAnswering(host, true);
    const reply = await handle({ method: "POST", path: TEST_ROUTE }, host);
    assert.equal((reply.body as unknown as { ok: boolean }).ok, false);
    assert.equal(sent.length, 0);
  });
});

describe("the card's status", () => {
  it("is loading while a build runs, then ok with the Scenes and the last sync", async () => {
    const host = hostWith();
    const db = new FakeStashDB();
    db.scenes = [1, 2, 3].map((n) => FakeStashDB.scene(n, T0 - n * 60_000));
    db.cap = 1; // a page a Scene, so the build takes several steps
    const seen: string[] = [];
    const clock = { t: T0 };
    for (let i = 0; i < 100; i++) {
      const step = await catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });
      seen.push((await status(host))?.health ?? "none");
      if (step.done) break;
    }
    assert.ok(seen.includes("loading"), seen.join());
    assert.equal(seen.at(-1), "ok");
    const done = await status(host);
    assert.equal(done?.health, "ok");
    assert.equal(done?.count, 3);
    assert.ok(done?.lastSync && Date.parse(done.lastSync) <= Date.now());
    assert.ok(JSON.stringify(done).length <= 1024);
  });

  it("is error when the run stops on StashDB trouble, keeping the last sync", async () => {
    const host = hostWith();
    const db = new FakeStashDB();
    db.scenes = [FakeStashDB.scene(1, T0)];
    await runJob(host, db);
    const synced = (await status(host))?.lastSync;
    const failing = Object.assign(new FakeStashDB(), { scenesByUpdated: async () => Promise.reject(new StashDBError("key_rejected", "no")) }) as unknown as StashDB;
    const steps = await runJob(host, failing, { t: T0 + 3_600_000 * 2 });
    assert.ok(steps.at(-1)!.done);
    const failed = await status(host);
    assert.equal(failed?.health, "error");
    assert.equal(failed?.lastSync, synced);
  });
});

describe("the card's status when a run ends early", () => {
  it("reads ok again, not loading, once the card is turned off under a run", async () => {
    const settings: Record<string, unknown> = {};
    const host = hostWith(settings);
    const db = new FakeStashDB();
    db.scenes = [1, 2, 3].map((n) => FakeStashDB.scene(n, T0 - n * 60_000));
    db.cap = 1;
    const step = await catalogueStep(host, { stashdb: db, now: () => iso(T0) });
    assert.ok(!step.done);
    assert.equal((await status(host))?.health, "loading");
    settings[ENABLED_SETTING] = false;
    assert.equal(await catalogueWanted(host, T0 + 60_000), null);
    assert.equal((await status(host))?.health, "ok");
  });

  it("is error when a step throws", async () => {
    const host = hostWith();
    await host.kv.put(BUILD_KEY, "yes");
    stashdbAnswering(host, true);
    // Ether refuses to keep the run's state: the step throws, past the job's own failure paths.
    const put = host.kv.put.bind(host.kv);
    host.kv.put = async (key: string, value: string) => {
      if (key === STATE_KEY) throw new Error("kv refused");
      return put(key, value);
    };
    let step = await catalogueTask.step(host, T0, undefined);
    // The day's trending fetch comes first, in a step of its own.
    for (let i = 0; i < 5 && !step.done; i++) step = await catalogueTask.step(host, T0, undefined);
    if (step.failed) assert.equal((await status(host))?.health, "error");
    else assert.fail(`the step did not fail: ${JSON.stringify(step)}`);
  });
});

describe("the card turned off", () => {
  it("holds the sync, and the job, the catalogue button and the Status page say why", async () => {
    const host = hostWith({ [ENABLED_SETTING]: false });
    assert.equal(await catalogueWanted(host, T0), null);
    assert.equal(await catalogueTask.runNow(host, T0), false);
    const step = await catalogueStep(host, { stashdb: new FakeStashDB(), now: () => iso(T0) });
    assert.deepEqual(step, { progress: OFF_TEXT, done: true });
    const answer = await syncNowAction(host, T0);
    assert.equal(answer.toast?.text, OFF_TEXT);
    const page = await statusPage(host, T0);
    const next = page.data.catalogue.find((r) => r.key === "next");
    assert.match(next?.value ?? "", /turned off on StashDB's card/);
  });

  it("syncs again once it is on", async () => {
    const host = hostWith({ [ENABLED_SETTING]: true });
    await host.kv.put(BUILD_KEY, "yes");
    assert.notEqual(await catalogueWanted(host, T0), null);
  });
});
