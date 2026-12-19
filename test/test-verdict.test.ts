// The Test button in Ether's drawer (`/ether/test`): the set-up checklist's verdict in a sentence
// or two, agreeing with the Status page. Driven through the route Ether calls; only `{ok, message}`
// and the Status page's own words are asserted.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { HostFetchRequest } from "../src/host.ts";
import { handle } from "../src/plugin.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { MIN, put } from "./status-helpers.ts";

interface World {
  /** StashDB accepts the key (default), rejects it, or does not answer. */
  stashdb?: "accepts" | "rejects" | "down";
  /** The Tag and Studio names StashDB knows. */
  known?: string[];
  /** Hint providers (by a part of their address) that do not answer. */
  hintsDown?: string[];
  settings?: Record<string, unknown>;
}

/** An install with a key saved, StashDB and the Hint providers answering over the host's HTTP. */
function install({ stashdb = "accepts", known = [], hintsDown = [], settings = {} }: World = {}): MemoryHost {
  const h = new MemoryHost();
  h.secrets.set("stashdbApiKey", "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole", ...settings }) };
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => {
    if (request.url.endsWith("/manifest.json")) {
      if (hintsDown.some((part) => request.url.includes(part))) throw new Error("did not answer in time");
      return { status: 200, headers: {}, body: '{"id":"an.addon"}' };
    }
    if (stashdb === "down") throw new Error("timeout");
    if (stashdb === "rejects") return { status: 401, headers: {}, body: "" };
    const { query, variables } = JSON.parse(request.body ?? "{}") as { query: string; variables: Record<string, string> };
    if (query.startsWith("query Named")) {
      const data = Object.fromEntries(Object.entries(variables).map(([k, name]) => [k, known.includes(name) ? { id: name, name } : null]));
      return { status: 200, headers: {}, body: JSON.stringify({ data }) };
    }
    return { status: 200, headers: {}, body: JSON.stringify({ data: { version: { version: "v0.10.3" }, me: { name: "x", roles: ["READ"] } } }) };
  });
  return h;
}

/** Set-up finished: all six steps recorded, 4,321 Scenes Available, synced 12 minutes ago. */
function setUp(world: World = {}): MemoryHost {
  const h = install(world);
  put(h, "setup/progress", { v: 1, key: "accepted", buildStarted: 1, buildFinished: 2, indexerAnswered: 3, stashflowServed: 4, scenePlayed: 5, finished: 5 });
  put(h, "catalogue/state", { version: 1, scenesSince: "2026-11-22T10:00:00Z", editsSince: "2026-11-22T10:00:00Z", lastFinished: new Date(Date.now() - 12 * MIN).toISOString(), lastError: null, run: null });
  put(h, "counts/meta", { version: 1, live: { scenes: 12_345, expected: 12_345, fromStart: true, at: new Date().toISOString(), coverage: 1 } });
  put(h, "counts/live/availability", { yes: 4321, no: 8024 });
  return h;
}

const WORKING = "Working: 4,321 Scenes Available, synced 12 minutes ago.";

const test = async (h: MemoryHost) => (await handle({ method: "POST", path: "/ether/test" }, h)).body as unknown as { ok: boolean; message: string };
const page = async (h: MemoryHost) => (await handle({ method: "GET", path: STATUS_PAGE }, h)).body as unknown as StatusPage;

describe("the Test button", () => {
  it("with no key, is not ok and says step 1's instruction", async () => {
    const h = new MemoryHost();
    const answer = await test(h);
    assert.deepEqual(answer, {
      ok: false,
      message: "Save a StashDB API key, a ThePornDB API token, or both. StashDB is invite-only: with an account at stashdb.org, copy the API key from your account page into StashDB's card on Ether's Integrations page. ThePornDB is open to anyone: make a free account at theporndb.net and copy the API token from its API page into ThePornDB's card on Ether's Integrations page.",
    });
    assert.equal(answer.message, (await page(h)).data.setup[0]!.value, "as the Status page's first step says");
  });

  it("with a key StashDB rejects, is not ok and says the problem and its fix, nothing else", async () => {
    const h = install({ stashdb: "rejects", settings: { excludeTags: ["Virtul Realty"] }, hintsDown: ["/"] });
    const answer = await test(h);
    assert.deepEqual(answer, { ok: false, message: "StashDB rejected the API key. Check it on StashDB's card on Ether's Integrations page, then press Test connection there." });
    assert.equal(answer.message, (await page(h)).data.setup[0]!.value, "as the Status page's first step says");
  });

  it("set up, with a key StashDB now rejects or none, is not ok and says the Status page's Needs attention row, nothing else", async () => {
    const rejected = setUp({ stashdb: "rejects", settings: { excludeTags: ["Virtul Realty"] }, hintsDown: ["/"] });
    const answer = await test(rejected);
    assert.deepEqual(answer, { ok: false, message: "StashDB rejected the API key; check it on StashDB's card on Ether's Integrations page." });
    assert.equal(answer.message, (await page(rejected)).data.attention[0]!.value);

    const removed = setUp();
    removed.secrets.delete("stashdbApiKey");
    const none = await test(removed);
    assert.deepEqual(none, { ok: false, message: "Add a StashDB API key on StashDB's card on Ether's Integrations page, or a ThePornDB API token on ThePornDB's card on Ether's Integrations page." });
    assert.equal(none.message, (await page(removed)).data.attention[0]!.value);
  });

  it("when StashDB does not answer, is not ok, says so, and leaves the key's step as it was", async () => {
    const h = setUp({ stashdb: "down" });
    assert.deepEqual(await test(h), { ok: false, message: "StashDB unreachable: timeout. The key was not checked; press Test again in a few minutes." });
    assert.equal((await page(h)).data.summary, WORKING, "set-up is still finished");
  });

  it("mid set-up with a working key, is ok and names the step the Status page says is next", async () => {
    const h = install();
    assert.deepEqual(await test(h), { ok: true, message: "Next is Choose what to import. The Status page says how." });
    const next = async () => (await page(h)).data.setup.find((r) => r.value !== "Done")!.label;
    assert.equal(await next(), "2. Choose what to import");

    put(h, "setup/progress", { v: 1, key: "accepted", buildStarted: 1, buildFinished: 2, indexerAnswered: 3 });
    assert.deepEqual(await test(h), { ok: true, message: "Next is Connect an app. The Status page says how." });
    assert.equal(await next(), "5. Connect an app");
  });

  it("set up, is ok and says Working with the Available count and the last sync, as the Status page does", async () => {
    const h = setUp();
    // What the old message listed, all being well: none of it is said now.
    put(h, "prewarm/queue", { version: 1, ids: ["a", "b", "c"] });
    put(h, "prewarm/state", { version: 1, done: [], prewarmed: 0, nothing: 0, skipped: 0, retries: [{ id: "x", firstAt: 1, retried: 0, dueAt: Date.now() + MIN }] });
    const answer = await test(h);
    assert.deepEqual(answer, { ok: true, message: WORKING });
    assert.equal(answer.message, (await page(h)).data.summary);
    assert.doesNotMatch(answer.message, /wait|searched again|learned|Storage|Hint|key works/i);
  });

  it("set up with nothing built, says so and how to build it, as the Status page does", async () => {
    const h = install();
    put(h, "setup/progress", { v: 1, key: "accepted", indexerAnswered: 3, stashflowServed: 4, scenePlayed: 5, finished: 5 });
    const answer = await test(h);
    assert.match(answer.message, /^Nothing is built yet\. Press Build the Catalogue on the Status page/);
    assert.equal(answer.message, (await page(h)).data.summary);
  });

  it("counts the Hint providers that did not answer, in a few words, and stays ok", async () => {
    const one = await test(setUp({ hintsDown: ["ptube"] }));
    assert.deepEqual(one, { ok: true, message: `${WORKING} 1 of 3 Hint providers did not answer.` });
    const all = await test(setUp({ hintsDown: ["/"] }));
    assert.equal(all.message, `${WORKING} 3 of 3 Hint providers did not answer.`);
    // Only the providers that are on are asked.
    const two = await test(setUp({ hintsDown: ["/"], settings: { porntubeHints: false } }));
    assert.equal(two.message, `${WORKING} 2 of 2 Hint providers did not answer.`);
    const off = await test(setUp({ hintsDown: ["/"], settings: { hintProviders: false } }));
    assert.equal(off.message, WORKING, "Ask Hint providers off: Test asks none");
  });

  it("mentions storage only when it is nearly full, in the Status page's words", async () => {
    const h = setUp();
    h.kvQuotaBytes = 100_000;
    assert.doesNotMatch((await test(h)).message, /storage/i);
    await h.kv.put("x", "x".repeat(92_000));
    const answer = await test(h);
    assert.equal(answer.ok, true, "a warning, not a failure");
    assert.match(answer.message, /^Storage is 9\d% full; old Releases are being dropped\. Storage: /);
    const status = await page(h);
    assert.equal(answer.message, status.data.attention[0]!.value);
    assert.equal(status.data.summary, "4,321 Scenes Available, synced 12 minutes ago. See Needs attention.");
  });

  it("is not ok when the last sync failed, and says why as the Status page does", async () => {
    const h = setUp();
    put(h, "catalogue/state", { version: 1, scenesSince: null, editsSince: null, run: null, lastFinished: null, lastError: { failure: "unreachable", message: "StashDB: timeout", at: "2026-11-20T10:00:00Z" } });
    const answer = await test(h);
    assert.deepEqual(answer, { ok: false, message: "The last StashDB sync failed (2026-11-20T10:00:00Z): StashDB: timeout. It is tried again within the hour." });
    const status = await page(h);
    assert.equal(answer.message, status.data.attention[0]!.value);
    // The page's one line gives the same facts without a verdict, so the two never give two answers.
    assert.equal(status.data.summary, "4,321 Scenes Available, not synced yet. See Needs attention.");
    assert.doesNotMatch(`${status.data.summary} ${answer.message}`, /Working/);
  });

  it("appends storage when nearly full to another problem's verdict", async () => {
    const h = setUp();
    h.kvQuotaBytes = 100_000;
    await h.kv.put("x", "x".repeat(92_000));
    put(h, "catalogue/state", { version: 1, scenesSince: null, editsSince: null, run: null, lastFinished: null, lastError: { failure: "unreachable", message: "StashDB: timeout", at: "2026-11-20T10:00:00Z" } });
    const answer = await test(h);
    assert.equal(answer.ok, false);
    assert.match(answer.message, /^The last StashDB sync failed \(2026-11-20T10:00:00Z\): StashDB: timeout\. It is tried again within the hour\. Storage is 9\d% full; old Releases are being dropped\. Storage: .+ keys\.$/);
    const rows = (await page(h)).data.attention.map((r) => r.value);
    assert.equal(answer.message, rows.join(" "), "the Status page's two rows");
    // A scan held back is the page's row and health's reason, not Test's: only storage is appended.
    put(h, "local/scan", { v: 2, held: { at: Date.now(), files: 12, reasons: ["12 of 20 files are gone"], sample: ["a.mp4"] } });
    assert.doesNotMatch((await test(h)).message, /scan/i);
  });

  it("names a left-out Tag or Studio StashDB does not know, and is not ok", async () => {
    const world = { known: ["Virtual Reality", "Vixen"] };
    const fine = await test(setUp({ ...world, settings: { excludeTags: ["Virtual Reality"], excludeStudios: ["Vixen"] } }));
    assert.deepEqual(fine, { ok: true, message: WORKING });
    const tag = await test(setUp({ ...world, settings: { excludeTags: ["Virtual Reality", "Virtul Realty"] } }));
    assert.deepEqual(tag, { ok: false, message: `${WORKING} What to import: Tags StashDB does not know: Virtul Realty. Check the spelling.` });
    const studio = await test(install({ ...world, settings: { excludeStudios: ["Vixn"] } }));
    assert.deepEqual(studio, { ok: false, message: "Next is Choose what to import. The Status page says how. What to import: Studios StashDB does not know: Vixn. Check the spelling." });
  });

  it("names no button or page that has moved", async () => {
    for (const h of [new MemoryHost(), install(), setUp(), setUp({ stashdb: "rejects" })]) {
      assert.doesNotMatch((await test(h)).message, /Build or sync now|see the Status page/);
    }
  });
});
