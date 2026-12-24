// The ThePornDB token (#6): saved on ThePornDB's card on Ether's Integrations page, beside
// StashDB's, and checked by Test connection and by the Test button. Driven through the routes
// Ether calls, with the ThePornDB fake answering over the host's HTTP.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import type { HostFetchRequest } from "../src/host.ts";
import { handle } from "../src/plugin.ts";
import { THEPORNDB_KEY_SECRET, THEPORNDB_TEST_ROUTE } from "../src/theporndb/key.ts";
import { FakeThePornDB } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";

const root = new URL("../", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("manifest.json", root), "utf8"));
const schema = JSON.parse(await readFile(new URL("settings.schema.json", root), "utf8"));

/** An install with a ThePornDB token saved (and a StashDB key, which StashDB accepts). */
function install(token: string | null = FakeThePornDB.TOKEN, stashdbKey = true) {
  const tpdb = new FakeThePornDB();
  const h = new MemoryHost();
  if (token) h.secrets.set(THEPORNDB_KEY_SECRET, token);
  if (stashdbKey) h.secrets.set("stashdbApiKey", "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false }) };
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => {
    if (request.url.startsWith("https://api.theporndb.net/")) return tpdb.fetch(request);
    return { status: 200, headers: {}, body: JSON.stringify({ data: { version: { version: "v0.10.3" }, me: { name: "x", roles: ["READ"] } } }) };
  });
  return { h, tpdb };
}

const post = async (h: MemoryHost, path: string) => (await handle({ method: "POST", path }, h)).body as unknown as { ok: boolean; message: string };

describe("ThePornDB's card, as declared", () => {
  const card = manifest.ether.contributes.integrations?.find((i: { key: string }) => i.key === "theporndb");

  it("is a catalogue of Scenes whose key is the API token, tested at a setup route", () => {
    assert.ok(card, "declared");
    assert.equal(card.role, "catalog");
    assert.deepEqual(card.mediaKinds, ["scene"]);
    assert.deepEqual(card.requiredFields, [THEPORNDB_KEY_SECRET]);
    assert.equal(card.testRoute, THEPORNDB_TEST_ROUTE);
    assert.match(card.testRoute, /^\/ether\/v1\/setup\/[a-z0-9-]+$/, "one segment after setup/");
    assert.ok(card.label.length <= 40 && card.description.length <= 160);
  });

  it("holds a secret settings field, declared with ThePornDB's hosts", () => {
    const fields = schema.groups.flatMap((g: { fields: { key: string; kind: string }[] }) => g.fields);
    assert.equal(fields.find((f: { key: string }) => f.key === THEPORNDB_KEY_SECRET)?.kind, "secret");
    assert.ok(manifest.ether.permissions.secrets.includes(THEPORNDB_KEY_SECRET));
    for (const host of ["api.theporndb.net", "cdn.theporndb.net", "thumb.theporndb.net"]) assert.ok(manifest.ether.permissions.network.includes(host), host);
  });
});

describe("Test connection on ThePornDB's card", () => {
  it("is ok when ThePornDB accepts the token", async () => {
    const { h, tpdb } = install();
    assert.deepEqual(await post(h, THEPORNDB_TEST_ROUTE), { ok: true, message: "ThePornDB accepted the API token." });
    assert.equal(tpdb.received.length, 1);
  });

  it("is not ok when ThePornDB rejects it", async () => {
    const { h } = install("wrong");
    assert.deepEqual(await post(h, THEPORNDB_TEST_ROUTE), { ok: false, message: "ThePornDB rejected the API token." });
  });

  it("is not ok with no token saved, asking ThePornDB nothing", async () => {
    const { h, tpdb } = install(null);
    assert.deepEqual(await post(h, THEPORNDB_TEST_ROUTE), { ok: false, message: "No ThePornDB API token is saved." });
    assert.equal(tpdb.received.length, 0);
  });

  it("while ThePornDB is cooling down after a 429, says so and sends nothing", async () => {
    const { h, tpdb } = install();
    tpdb.refuseAll = true;
    await post(h, THEPORNDB_TEST_ROUTE);
    const answer = await post(h, THEPORNDB_TEST_ROUTE);
    assert.equal(answer.ok, false);
    assert.match(answer.message, /^ThePornDB refused too many requests\. The token was not checked; press Test again in 1 min\.$/);
    assert.equal(tpdb.received.length, 1);
  });
});

describe("the Test button, with a ThePornDB token saved", () => {
  const nextTurnIn = (h: MemoryHost, ms: number) => h.kv.put("theporndb/pace", JSON.stringify({ v: 1, next: Date.now() + ms, until: 0, cooldownMs: 0 }));

  it("is checked ahead of the add-on's own requests, on the card and in guided set-up too", async () => {
    const { h, tpdb } = install();
    for (const [path, said] of [["/ether/test", "message"], [THEPORNDB_TEST_ROUTE, "message"], ["/ether/v1/setup/catalogue", "detail"]] as const) {
      await nextTurnIn(h, 3_000);
      const answer = (await post(h, path)) as unknown as Record<string, unknown>;
      assert.equal(answer.ok, true, path);
      assert.match(String(answer[said]), /ThePornDB accepted the API token\./, path);
    }
    assert.equal(tpdb.received.length, 3);
  });

  it("is ok and says nothing of the token while the add-on's own requests are a minute ahead", async () => {
    const { h, tpdb } = install();
    await nextTurnIn(h, 60_000);
    assert.deepEqual(await post(h, "/ether/test"), { ok: true, message: "Next is Choose what to import, in the add-on's setup, on its Overview tab." });
    const step = (await post(h, "/ether/v1/setup/catalogue")) as unknown as { ok: boolean; detail: string };
    assert.deepEqual([step.ok, step.detail], [true, "StashDB accepted the key. The ThePornDB API token is saved. Continue to the next step."], "a failed required step would hide the libraries");
    assert.equal(tpdb.received.length, 0);
  });

  it("says ThePornDB accepted it, after the set-up verdict", async () => {
    const { h } = install();
    assert.deepEqual(await post(h, "/ether/test"), { ok: true, message: "Next is Choose what to import, in the add-on's setup, on its Overview tab. ThePornDB accepted the API token." });
  });

  it("is not ok when ThePornDB rejects it, and says where to fix it: set-up step 1 counts both keys", async () => {
    const { h } = install("wrong");
    assert.deepEqual(await post(h, "/ether/test"), {
      ok: false,
      message: "ThePornDB rejected the API token: check it on ThePornDB's card on Ether's Integrations page.",
    });
  });

  it("says nothing of ThePornDB with no token saved", async () => {
    const { h, tpdb } = install(null);
    assert.deepEqual(await post(h, "/ether/test"), { ok: true, message: "Next is Choose what to import, in the add-on's setup, on its Overview tab." });
    assert.equal(tpdb.received.length, 0);
  });
});
