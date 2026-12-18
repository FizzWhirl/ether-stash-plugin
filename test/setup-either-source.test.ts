// Set-up with either Catalogue source (#18): the Status page's checklist, the Test button, Needs
// attention, health and Ether's setup wizard, with a StashDB key, a ThePornDB token, or both.
// Driven through the routes a real Ether calls; only what the Owner sees is asserted.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it, mock } from "node:test";

import type { HostFetchRequest } from "../src/host.ts";
import { handle } from "../src/plugin.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { fakeSources, httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, STASH_GRAPHQL, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbSite } from "../src/theporndb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
const STASHDB_PLACE = "StashDB's card on Ether's Integrations page";
const TPDB_PLACE = "ThePornDB's card on Ether's Integrations page";

/** Past ThePornDB's pace (one request every 3 s), so the next check is asked at once. */
const later = () => mock.timers.setTime(Date.now() + 5_000);

type Row = { key: string; label: string; value: string; tone: string };
const page = async (h: MemoryHost) => (await handle({ method: "GET", path: STATUS_PAGE }, h)).body as unknown as StatusPage;
const rows = async (h: MemoryHost) => (await page(h)).data.setup as Row[];
const done = (setup: Row[]) => setup.map((r) => r.value === "Done");
const health = async (h: MemoryHost) => JSON.parse((await handle({ method: "GET", path: "/ether/health" }, h)).body as string) as { status: string; reason: string };
const testButton = async (h: MemoryHost) => (await handle({ method: "POST", path: "/ether/test" }, h)).body as unknown as { ok: boolean; message: string };
const wizard = async (h: MemoryHost, path: string) => (await handle({ method: "POST", path, body: JSON.stringify({ step: "x", fields: {} }) }, h)).body as unknown as { ok: boolean; detail: string; fields?: Record<string, string> };
const sourceStep = manifest.ether.contributes.setup.steps[0] as { key: string; title: string; body: string; fields: string[]; test: string; required: boolean };

/** An install with either key or both; StashDB and ThePornDB each accept the right one. */
function install(keys: { stashdb?: string; tpdb?: string }) {
  const tpdb = new FakeThePornDB(() => Date.now());
  const h = new MemoryHost();
  if (keys.stashdb) h.secrets.set("stashdbApiKey", keys.stashdb);
  if (keys.tpdb) h.secrets.set(THEPORNDB_KEY_SECRET, keys.tpdb);
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false }) };
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => {
    if (request.url.startsWith("https://api.theporndb.net/")) return tpdb.fetch(request);
    if (request.headers?.ApiKey !== "key") return { status: 401, headers: {}, body: "" };
    return { status: 200, headers: {}, body: JSON.stringify({ data: { version: { version: "v0.10.3" }, me: { name: "x", roles: ["READ"] }, queryScenes: { count: 0, scenes: [] }, queryEdits: { count: 0, edits: [] } } }) };
  });
  return { h, tpdb };
}

describe("1. Connect a Catalogue source", () => {
  it("asks a fresh install for either key, saying which to choose", async () => {
    const h = new MemoryHost();
    const setup = await rows(h);
    assert.equal(setup[0]!.label, "1. Connect a Catalogue source");
    assert.equal(
      setup[0]!.value,
      `Save a StashDB API key, a ThePornDB API token, or both. StashDB is invite-only: with an account at stashdb.org, copy the API key from your account page into ${STASHDB_PLACE}. ThePornDB is open to anyone: make a free account at theporndb.net and copy the API token from its API page into ${TPDB_PLACE}.`,
    );
    assert.deepEqual(await health(h), { status: "attention", reason: `Add a StashDB API key on ${STASHDB_PLACE}, or a ThePornDB API token on ${TPDB_PLACE}.` });
  });

  it("is done with a ThePornDB token alone", async () => {
    const { h } = install({ tpdb: FakeThePornDB.TOKEN });
    assert.equal(done(await rows(h))[0], true);
    assert.equal((await health(h)).status, "ok");
  });

  it("names ThePornDB when it rejects the token, on the checklist, Test, health and the wizard", withClock(T0, async () => {
    const { h } = install({ tpdb: "wrong" });
    const test = await testButton(h);
    assert.equal(test.ok, false);
    assert.equal(test.message, `ThePornDB rejected the API token. Check it on ${TPDB_PLACE}, then press Test connection there.`);
    const setup = await rows(h);
    assert.equal(setup[0]!.value, test.message);
    assert.deepEqual(await health(h), { status: "attention", reason: `ThePornDB rejected the API token; check it on ${TPDB_PLACE}.` });
    later();
    const answer = await wizard(h, sourceStep.test);
    assert.equal(answer.ok, false);
    assert.deepEqual(answer.fields, { theporndbApiKey: "ThePornDB rejected this token." });
  }));

  it("with both keys, shows and counts both: one rejected is not done, and is named", withClock(T0, async () => {
    const { h } = install({ stashdb: "key", tpdb: "wrong" });
    const test = await testButton(h);
    assert.equal(test.ok, false);
    assert.equal(test.message, `ThePornDB rejected the API token. Check it on ${TPDB_PLACE}, then press Test connection there.`);
    assert.equal(done(await rows(h))[0], false);
    later();
    const answer = await wizard(h, sourceStep.test);
    assert.equal(answer.ok, false);
    assert.equal(answer.detail, "StashDB accepted the key. ThePornDB rejected the API token.");
    assert.deepEqual(answer.fields, { theporndbApiKey: "ThePornDB rejected this token." });
  }));

  it("with both keys accepted, is done and the wizard names both", withClock(T0, async () => {
    const { h } = install({ stashdb: "key", tpdb: FakeThePornDB.TOKEN });
    const answer = await wizard(h, sourceStep.test);
    assert.deepEqual(answer, { ok: true, detail: "StashDB accepted the key. ThePornDB accepted the API token. Continue to the next step." });
    assert.equal(done(await rows(h))[0], true);
    later();
    const test = await testButton(h);
    assert.deepEqual(test, { ok: true, message: "Next is Choose what to import. The Status page says how. ThePornDB accepted the API token." });
  }));

  it("with StashDB rejected beside a good ThePornDB token, names StashDB", withClock(T0, async () => {
    const { h } = install({ stashdb: "bad", tpdb: FakeThePornDB.TOKEN });
    const test = await testButton(h);
    assert.equal(test.ok, false);
    assert.equal(test.message, `StashDB rejected the API key. Check it on ${STASHDB_PLACE}, then press Test connection there. ThePornDB accepted the API token.`);
    later();
    const answer = await wizard(h, sourceStep.test);
    assert.deepEqual(answer.fields, { stashdbApiKey: "StashDB rejected this key." });
  }));

  it("the wizard's step collects both keys, stays the one required step, and keeps its key", () => {
    // Ether stores a step's result by its key: renamed, every install's passed step would be pending again.
    assert.equal(sourceStep.key, "stashdb");
    assert.equal(sourceStep.title, "Connect a Catalogue source");
    assert.deepEqual(sourceStep.fields, ["stashdbApiKey", "theporndbApiKey"]);
    assert.equal(sourceStep.required, true);
    assert.match(sourceStep.body, /invite-only/);
  });

  it("the wizard's step fails with no key saved, and says to save either", async () => {
    const answer = await wizard(new MemoryHost(), sourceStep.test);
    assert.deepEqual(answer, { ok: false, detail: "Save a StashDB API key, a ThePornDB API token, or both, then press Check the keys." });
  });
});

describe("a ThePornDB-only install", () => {
  const network: TpdbSite = { uuid: tpdbUuid(10, 1), id: 10, parent_id: null, network_id: null, name: "Blue Network", url: null };
  const harbour: TpdbSite = { uuid: tpdbUuid(11, 1), id: 11, parent_id: 10, network_id: 10, name: "Harbour Studio", url: null, network, parent: network };

  it("says what really happens in Choose what to import and Build the Catalogue, and points on to the steps that fill it", async () => {
    const { h } = install({ tpdb: FakeThePornDB.TOKEN });
    const setup = await rows(h);
    assert.deepEqual(done(setup), [true, false, false, false, false, false]);
    assert.match(setup[1]!.value, /^Done when the first Studio is imported/);
    assert.match(setup[2]!.value, /^Done when the first Studio is imported/);
    // Steps 2 and 3 wait on Releases found and Favourites, so the next instruction is Set up sources.
    assert.match(setup[3]!.value, /In Ether's Sources, add an indexer/);
    assert.deepEqual(await testButton(h), { ok: true, message: "Next is Set up sources. The Status page says how. ThePornDB accepted the API token." });
    const buttons = JSON.stringify((await page(h)).spec);
    assert.doesNotMatch(buttons, /"action":"catalogue"/, "no whole build to start");
    // Step 2's instruction, when it is next, names the ways to widen what ThePornDB brings.
    const record = { v: 1, indexerAnswered: 1, stashflowServed: 2, scenePlayed: 3 };
    await h.kv.put("setup/progress", JSON.stringify(record));
    const later = await rows(h);
    assert.match(later[1]!.value, /To widen it, add ThePornDB Studios to always import, or days of new ThePornDB Scenes/, "Choose what to import is next once the later steps are done");
    assert.match(later[2]!.value, /^Done when the first Studio is imported/);
  });

  it("the wizard's build step passes, saying how Studios come in", async () => {
    const { h } = install({ tpdb: FakeThePornDB.TOKEN });
    const action = (await handle({ method: "POST", path: "/ether/action/setup-build" }, h)).body as unknown as { ok: boolean; detail: string };
    assert.equal(action.ok, true);
    assert.match(action.detail, /^With ThePornDB alone nothing is built in one go/);
    const test = await wizard(h, "/ether/v1/setup/build");
    assert.equal(test.ok, true);
    assert.match(test.detail, /No Studio is imported yet/);
  });

  it("reaches Play a Scene through the checklist, and is then Working", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    tpdb.sites = [network, harbour];
    tpdb.scenes = Array.from({ length: 5 }, (_, i) => ({ ...tpdbScene(i + 1, new Date(T0 - (i + 1) * DAY).toISOString().slice(0, 10), T0 - DAY), site: harbour }));
    const w = thePornDBInstall(tpdb);
    w.h.sources = fakeSources({ search: () => [] });

    let setup = await rows(w.h);
    assert.equal(setup[0]!.value, "Done");

    // A Viewer connects and favourites a Studio: it is imported, and steps 2 and 3 are done.
    await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12" }, body: JSON.stringify({ operationName: "Version", query: "query Version { x }", variables: {} }) }, w.h);
    await stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: `tpdb-${network.uuid}`, favorite: true });
    await runBackgroundWork(w);
    setup = await rows(w.h);
    assert.deepEqual(done(setup), [true, true, true, true, true, false]);
    assert.equal(setup[5]!.value, "Open a Scene in StashFlow and press Play.");

    const played = w.kept()[0]!.id;
    await stashGraphQL(w, "SceneAddPlay", "mutation SceneAddPlay($id: ID!) { sceneAddPlay(id: $id) { count } }", { id: played });
    const body = await page(w.h);
    assert.equal(body.data.setup.length, 6);
    assert.match(String(body.data.summary), /^Working: /);
    assert.doesNotMatch(String(body.data.summary), /not synced yet/);
  }));
});

describe("the Status page's Catalogue panel names each source's sync (#19)", () => {
  const catalogue = async (h: MemoryHost) => (await page(h)).data.catalogue as Row[];

  it("with ThePornDB alone, shows ThePornDB's sync and no StashDB build or key it never had", async () => {
    const { h } = install({ tpdb: FakeThePornDB.TOKEN });
    await h.kv.put("theporndb/held", "1");
    const rows = await catalogue(h);
    assert.deepEqual(rows.map((r) => r.label), ["Scenes in Ether", "ThePornDB"]);
    assert.doesNotMatch(JSON.stringify(rows), /StashDB|first build/);
  });

  it("with both keys, says which sync each row is", async () => {
    const { h } = install({ stashdb: "key", tpdb: FakeThePornDB.TOKEN });
    await h.kv.put("theporndb/held", "1");
    await h.kv.put("setup/progress", JSON.stringify({ v: 1, buildStarted: 1 }));
    const rows = await catalogue(h);
    assert.deepEqual(rows.map((r) => r.label), ["Scenes in Ether", "Last StashDB sync", "Next StashDB sync", "ThePornDB"]);
  });
});

describe("a StashDB-only install sees no change in its steps' meaning", () => {
  it("still has a Build the Catalogue button, and Choose what to import waits for the build", async () => {
    const { h } = install({ stashdb: "key" });
    const setup = await rows(h);
    assert.deepEqual(done(setup), [true, false, false, false, false, false]);
    assert.match(setup[1]!.value, /^Optional\. .* Changing it later checks every Scene again, so choose now, then press Build the Catalogue\.$/);
    assert.match(JSON.stringify((await page(h)).spec), /"action":"catalogue"/);
  });
});
