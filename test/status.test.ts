// The owner's Status page (`src/status/page.ts`) once set-up is finished: the one-line summary,
// Needs attention (only when something needs them, the health route's reasons), Catalogue and
// Playing; a valid page Ether will render, cheap to draw (no network, a dozen small reads). The
// checklist before that is `test/setup.test.ts`; every other number is on Diagnostics
// (`test/diagnostics.test.ts`).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { handle } from "../src/plugin.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { STATUS_PAGE, statusPage, type StatusPage } from "../src/status/page.ts";
import { localIso, relative } from "../src/status/view.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { checkSpecStrings, validatePluginSpec } from "./viewspec.ts";
import { counted, holding, HOUR, MIN, NOW, panelTitles, put, value } from "./status-helpers.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
const en: Record<string, string> = manifest.ether.strings.en;

async function page(h: MemoryHost): Promise<StatusPage> {
  const res = await handle({ method: "GET", path: STATUS_PAGE }, h);
  assert.equal(res.status, 200);
  // Ether reads a view's body itself: it must leave as an object (SKILL.md, fact 8).
  assert.equal(typeof res.body, "object");
  return res.body as unknown as StatusPage;
}

async function health(h: MemoryHost): Promise<{ status: string; reason: string }> {
  return (await handle({ method: "GET", path: "/ether/health" }, h)).body as { status: string; reason: string };
}

/** An install with a key and a Scope, set-up finished and nothing wrong. */
function well(): MemoryHost {
  const h = new MemoryHost();
  h.secrets.set("stashdbApiKey", "k");
  (h as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole" }) };
  put(h, "setup/progress", { v: 1, key: "accepted", buildStarted: 1, buildFinished: 2, indexerAnswered: 3, stashflowServed: 4, scenePlayed: 5, finished: 5 });
  return h;
}

const catalogueState = (over: Record<string, unknown> = {}) => ({ version: 1, scenesSince: "2026-11-22T10:00:00Z", editsSince: "2026-11-22T10:00:00Z", lastFinished: new Date(NOW - 12 * MIN).toISOString(), lastError: null, run: null, ...over });

/** The one reason Needs attention and health give, each from its own route. */
async function oneReason(h: MemoryHost): Promise<{ row: { key: string; label: string; value: string; tone: string }; reason: string }> {
  const body = await page(h);
  assert.deepEqual(panelTitles(body.spec), ["$t:statusAttentionPanel", "$t:statusCataloguePanel", "$t:statusPlayingPanel", "$t:statusWorkPanel"]);
  assert.equal(body.data.attention.length, 1, JSON.stringify(body.data.attention));
  const answer = await health(h);
  assert.equal(answer.status, "attention");
  assert.equal(answer.reason, body.data.attention[0]!.value, "health gives the same reason");
  return { row: body.data.attention[0]!, reason: answer.reason };
}

describe("the Status page", () => {
  it("is one of three pages the manifest contributes, with no commands", () => {
    const pages = manifest.ether.contributes.pages as { key: string; label: string; route: string }[];
    assert.deepEqual(pages, [
      { key: "status", label: "$t:statusTitle", route: "/ether/view/status" },
      { key: "local-library", label: "$t:localTitle", route: "/ether/view/local-library" },
      { key: "diagnostics", label: "$t:diagnosticsTitle", route: "/ether/view/diagnostics" },
    ]);
    for (const p of pages) assert.ok(en[p.label.slice(3)], p.label);
    // A contributed command makes Ether's drawer show a Command search link
    // (`web/src/pages/plugins/types.ts`, case `"command"`, read at 50d70b575).
    assert.equal(manifest.ether.contributes.commands, undefined);
    assert.equal(en.clearWordsCommand, undefined);
  });

  it("shows a set-up Owner Catalogue, Playing and Background work, and nothing else", async () => {
    const { h, reads } = counted(well());
    holding(h, 12_345);
    (h as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole" }) };
    put(h, "catalogue/state", catalogueState());
    put(h, "counts/meta", { version: 1, live: { scenes: 12_345, expected: 12_345, fromStart: true, at: new Date(NOW - 3 * HOUR).toISOString(), coverage: 1 } });
    put(h, "counts/live/availability", { yes: 4321, no: 8024 });
    put(h, "prewarm/queue", { version: 1, ids: ["a", "b", "c"] });
    put(h, "prewarm/state", { version: 1, done: ["a"], prewarmed: 7, nothing: 2, skipped: 1, retries: [{ id: "x", firstAt: NOW - HOUR, retried: 0, dueAt: NOW + 11 * HOUR }], today: { day: "2026-11-22", started: 3 } });
    // The big keys: present, but the page must not read them.
    await new ReleaseStore(h).searched("s1", { releases: [{ title: "r" }], checkedAt: NOW, searchedAt: NOW });

    const body = await page(h);
    assert.deepEqual(validatePluginSpec(JSON.parse(JSON.stringify(body.spec))), []);
    assert.deepEqual(panelTitles(body.spec), ["$t:statusCataloguePanel", "$t:statusPlayingPanel", "$t:statusWorkPanel"]);
    assert.deepEqual(Object.keys(body.data).sort(), ["attention", "catalogue", "pages", "playing", "setup", "summary", "work"]);
    assert.deepEqual(body.data.attention, []);
    assert.deepEqual(body.spec.body[0], { kind: "text", content: { $: "summary" } }, "the checklist is one line");
    assert.ok(JSON.stringify(body.spec).includes('"label":"$t:statusSyncNow","action":"catalogue"'), "the sync button");
    assert.equal(en.statusSyncNow, "Sync now");
    assert.ok(!JSON.stringify(body.spec).includes("status-count") && !JSON.stringify(body.spec).includes("words-clear"), "the repair buttons are on Diagnostics");

    const before = reads.get;
    reads.bytes = 0;
    const d = (await statusPage(h, NOW)).data;
    assert.equal(d.summary, "Working: 4,321 of 12,345 Scenes Available, synced 12 minutes ago.");
    assert.deepEqual(d.catalogue.map((r) => r.label), ["Scenes in Ether", "Last sync", "Next sync", "Scene index", "StashDB's Scope"]);
    assert.equal(value(d.catalogue, "scope"), "The whole of StashDB", "a v1 install that built, with no year");
    assert.equal(value(d.catalogue, "scenes"), "12,345");
    assert.match(value(d.catalogue, "last"), /^12 minutes ago \(\d{4}-\d\d-\d\d \d\d:\d\d (UTC|[+-]\d\d:\d\d)\)$/);
    assert.match(value(d.catalogue, "next"), /^Due in 43 minutes/);
    assert.deepEqual(d.playing.map((r) => r.label), ["Scenes Available", "Waiting to be prepared ahead", "Prepared ahead today", "Daily limit"]);
    assert.equal(value(d.playing, "available"), "4,321");
    assert.equal(value(d.playing, "waiting"), "2");
    assert.equal(value(d.playing, "today"), "3");
    assert.equal(value(d.playing, "limit"), "40 a day");
    for (const r of [...d.catalogue, ...d.playing]) {
      assert.equal(typeof r.value, "string");
      assert.ok(["default", "negative", "positive", "warning", "muted"].includes(r.tone));
    }
    // The bound: small keys only, never a list of every key.
    const gets = reads.get - before;
    assert.ok(gets <= 12, `${gets} reads`);
    assert.ok(reads.bytes < 4096, `${reads.bytes} characters read`);
    assert.equal(reads.list, 0);
    assert.equal(h.requests.length, 0);
    assert.deepEqual(await health(h), { status: "ok", reason: "" });
  });

  it("renders a fresh install without the network, within its read bound, writing nothing", async () => {
    const { h, reads } = counted();
    const body = await page(h);
    assert.deepEqual(validatePluginSpec(JSON.parse(JSON.stringify(body.spec))), []);
    // The checklist alone: no Catalogue before a build has started (`test/setup.test.ts`).
    assert.deepEqual(panelTitles(body.spec), ["$t:statusSetupPanel"]);
    assert.ok(reads.get <= 12, `${reads.get} reads`);
    assert.equal(reads.list, 0);
    assert.equal(h.requests.length, 0);
    assert.equal((h.kv.list("") as string[]).length, 0);
  });

  it("says a set-up Owner's Catalogue waits for a key when the key is gone", async () => {
    const h = well();
    h.secrets.delete("stashdbApiKey");
    const d = (await page(h)).data;
    assert.equal(value(d.catalogue, "scenes"), "None yet");
    assert.equal(value(d.catalogue, "last"), "The first build has not finished");
    assert.equal(value(d.catalogue, "next"), "Waits for a StashDB API key or a ThePornDB API token");
    assert.equal(value(d.playing, "available"), "None yet");
    assert.equal(value(d.playing, "limit"), "40 a day");
  });

  describe("Needs attention", () => {
    it("is absent when nothing needs the Owner", async () => {
      const h = well();
      put(h, "catalogue/state", catalogueState());
      const body = await page(h);
      assert.ok(!panelTitles(body.spec).includes("$t:statusAttentionPanel"));
      assert.equal((await health(h)).status, "ok");
    });

    it("says the last sync failed, with why", async () => {
      const h = well();
      put(h, "catalogue/state", catalogueState({ lastError: { failure: "unreachable", message: "StashDB: timeout", at: "2026-11-20T10:00:00Z" } }));
      const { data } = await page(h);
      assert.equal(data.attention.length, 1);
      assert.equal(data.attention[0]!.label, "StashDB sync failed");
      assert.match(data.attention[0]!.value, /^StashDB did not answer \d+ (hours|days) ago\. Nothing to do: the sync is tried again within the hour/);
      // The same reason without its age, which Ether would store anew at each check.
      assert.match((await health(h)).reason, /^StashDB did not answer at its last sync\. Nothing to do: the sync is tried again within the hour/);
    });

    it("says StashDB rejected the key, once set-up is finished", async () => {
      const h = well();
      put(h, "setup/progress", { v: 1, key: "rejected", buildStarted: 1, buildFinished: 2, indexerAnswered: 3, stashflowServed: 4, scenePlayed: 5, finished: 5 });
      const { row } = await oneReason(h);
      assert.deepEqual(row, { key: "key-rejected", label: "StashDB API key", value: "StashDB rejected the API key; check it on StashDB's card on Ether's Integrations page.", tone: "negative", link: "Integrations", href: "/ether/services" });
    });

    it("says the key is gone, once set-up is finished", async () => {
      const h = well();
      h.secrets.delete("stashdbApiKey");
      const { row } = await oneReason(h);
      assert.deepEqual(row, { key: "key-missing", label: "Catalogue source", value: "Add a StashDB API key on StashDB's card on Ether's Integrations page, or a ThePornDB API token on ThePornDB's card on Ether's Integrations page.", tone: "warning", link: "Integrations", href: "/ether/services" });
    });

    it("leaves a rejected key to the checklist's first step until set-up is finished, which health says too", async () => {
      const h = well();
      put(h, "setup/progress", { v: 1, key: "rejected", buildStarted: 1, buildFinished: 2, indexerAnswered: 3, stashflowServed: 4, scenePlayed: 5 });
      const body = await page(h);
      assert.deepEqual(panelTitles(body.spec), ["$t:statusSetupPanel", "$t:statusCataloguePanel"]);
      assert.deepEqual(body.data.attention, []);
      assert.match(body.data.setup[0]!.value, /^StashDB rejected the API key:/);
      assert.deepEqual(await health(h), { status: "attention", reason: "StashDB rejected the API key; check it on StashDB's card on Ether's Integrations page." });
    });

    it("says storage is nearly full", async () => {
      const h = well();
      h.kvQuotaBytes = 10_000;
      await h.kv.put("x", "x".repeat(9000));
      const { row } = await oneReason(h);
      assert.equal(row.label, "Storage");
      assert.match(row.value, /^This plugin's storage is 9\d% full\. Once it is full, its oldest Releases are dropped, and found again when played\. Storage: /);
    });

    it("says a scan of the Owner's folders is held back, and where to confirm it", async () => {
      const h = well();
      put(h, "local/scan", { v: 2, held: { at: NOW, files: 12, reasons: ["12 of 20 files are gone"], sample: ["a.mp4"] } });
      const { row } = await oneReason(h);
      assert.equal(row.label, "Local library scan");
      assert.equal(row.value, "A folder scan is held back: 12 files are gone from your folders. If a disk is not connected, connect it; if you removed them, press Mark these files Missing on the Local library page.");
    });

    it("gives one row per reason when several hold", async () => {
      const h = well();
      put(h, "catalogue/state", catalogueState({ lastError: { failure: "unreachable", message: "StashDB: timeout", at: "2026-11-20T10:00:00Z" } }));
      put(h, "local/scan", { v: 2, held: { at: NOW, files: 1, reasons: ["gone"], sample: ["a.mp4"] } });
      const body = await page(h);
      assert.deepEqual(body.data.attention.map((r) => r.key), ["sync-failed", "scan-held"]);
      assert.match(body.data.attention[1]!.value, /1 file is gone from your folders/);
      const { reason } = await health(h);
      assert.match(reason, /^StashDB did not answer at its last sync\./);
      assert.ok(reason.endsWith(` ${body.data.attention[1]!.value}`), reason);
      assert.deepEqual(validatePluginSpec(JSON.parse(JSON.stringify(body.spec))), []);
    });
  });

  it("shows the daily limit reached as a plain row in Playing, never in Needs attention", async () => {
    const h = well();
    (h as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole" }) };
    put(h, "prewarm/state", { version: 1, done: [], prewarmed: 3, nothing: 0, skipped: 0, retries: [], today: { day: "2026-11-22", started: 40 } });
    const body = await statusPage(h, NOW);
    assert.equal(value(body.data.playing, "today"), "40");
    const limit = body.data.playing.find((r) => r.key === "limit")!;
    assert.equal(limit.value, "40 a day, reached; the rest wait for tomorrow");
    assert.equal(limit.tone, "default");
    assert.deepEqual(body.data.attention, []);
    assert.ok(!panelTitles(body.spec).includes("$t:statusAttentionPanel"));
    assert.equal((await health(h)).status, "ok");
  });

  it("says preparing ahead is switched off", async () => {
    const h = well();
    (h as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole", prepareAhead: false }) };
    put(h, "prewarm/queue", { version: 1, ids: ["a"] });
    const body = await statusPage(h, NOW);
    assert.equal(value(body.data.playing, "limit"), "Preparing new Scenes ahead is switched off");
    assert.equal(value(body.data.playing, "waiting"), "0");
  });

  it("keeps literal user-visible text out of the page, with or without Needs attention", async () => {
    const h = well();
    assert.deepEqual(checkSpecStrings((await page(h)).spec, en), []);
    put(h, "local/scan", { v: 2, held: { at: NOW, files: 1, reasons: ["gone"], sample: ["a.mp4"] } });
    const body = await page(h);
    assert.ok(panelTitles(body.spec).includes("$t:statusAttentionPanel"));
    assert.deepEqual(checkSpecStrings(body.spec, en), []);
  });

  it("says prepared ahead, never prewarm", async () => {
    const body = await page(well());
    assert.doesNotMatch(JSON.stringify(body.data), /prewarm/i);
    for (const key of JSON.stringify(body.spec).match(/\$t:\w+/g) ?? []) assert.doesNotMatch(en[key.slice(3)]!, /prewarm/i, key);
  });

  describe("Background work lists the tasks that can run on this install", () => {
    const THEPORNDB_TASKS = ["ThePornDB sync", "ThePornDB Scenes into StashDB", "What Viewers look up on ThePornDB", "New Scenes from ThePornDB", "Whole histories from ThePornDB", "Scene index: ThePornDB"];
    const STASHDB_TASKS = ["StashDB sync", "ThePornDB Scenes into StashDB"];
    const tasks = async (h: MemoryHost) => (await statusPage(h, NOW)).data.work.map((r) => r.label);

    it("leaves ThePornDB's tasks out of a StashDB-only install", async () => {
      const listed = await tasks(well());
      for (const name of THEPORNDB_TASKS) assert.ok(!listed.includes(name), name);
      for (const name of ["StashDB sync", "Favourites' Packs", "Prepared ahead", "New releases"]) assert.ok(listed.includes(name), name);
    });

    it("leaves StashDB's tasks out of a ThePornDB-only install", async () => {
      const h = new MemoryHost();
      h.secrets.set("theporndbApiKey", "t");
      const listed = await tasks(h);
      for (const name of STASHDB_TASKS) assert.ok(!listed.includes(name), name);
      for (const name of THEPORNDB_TASKS.filter((t) => !STASHDB_TASKS.includes(t))) assert.ok(listed.includes(name), name);
    });

    it("lists every task with both keys", async () => {
      const h = well();
      h.secrets.set("theporndbApiKey", "t");
      const listed = await tasks(h);
      for (const name of [...STASHDB_TASKS, ...THEPORNDB_TASKS]) assert.ok(listed.includes(name), name);
    });

    it("keeps a task that has run, so its last run stays visible after its key is removed", async () => {
      const h = well();
      put(h, "work/state", { v: 1, tasks: { "theporndb-sync": { lastRanAt: NOW - HOUR } } });
      const work = (await statusPage(h, NOW)).data.work;
      assert.equal(value(work, "theporndb-sync"), "Last run 60 minutes ago");
      assert.ok(!work.some((r) => r.label === "Whole histories from ThePornDB"));
    });
  });

  describe("the summary of a finished set-up with nothing built", () => {
    const finishedWithoutBuild = { indexerAnswered: 3, stashflowServed: 4, scenePlayed: 5, finished: 5 };

    it("says nothing is built yet and offers the build, with a StashDB key", async () => {
      const h = new MemoryHost();
      h.secrets.set("stashdbApiKey", "k");
      (h as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole" }) };
      put(h, "setup/progress", { v: 1, key: "accepted", ...finishedWithoutBuild });
      const body = await statusPage(h, NOW);
      assert.equal(body.data.summary, "Nothing is built yet. Press Build the Catalogue in the plugin's setup, on its Overview tab. A full build takes hours and carries on after you close it.");
      assert.ok(JSON.stringify(body.spec).includes('"label":"$t:statusBuild","action":"catalogue"'), "the build button, in Catalogue");
      assert.doesNotMatch(body.data.summary, /Working|being counted/);
    });

    it("says nothing is imported yet, and how Studios come in, with ThePornDB alone", async () => {
      const h = new MemoryHost();
      h.secrets.set("theporndbApiKey", "t");
      put(h, "setup/progress", { v: 1, thePornDB: "accepted", ...finishedWithoutBuild });
      const { summary } = (await statusPage(h, NOW)).data;
      assert.match(summary, /^Nothing is imported from ThePornDB yet\. /);
      assert.match(summary, /Press Build the Catalogue/);
    });

    it("points to Needs attention when something needs the Owner", async () => {
      const h = new MemoryHost();
      put(h, "setup/progress", { v: 1, key: "accepted", ...finishedWithoutBuild });
      assert.equal((await statusPage(h, NOW)).data.summary, "Nothing is built yet. See Needs attention.");
    });
  });

  it("formats times as relative words plus the server's clock", () => {
    assert.equal(relative(NOW - 12 * MIN, NOW), "12 minutes ago");
    assert.equal(relative(NOW + HOUR, NOW), "in 60 minutes");
    assert.equal(relative(NOW - 3 * HOUR, NOW), "3 hours ago");
    assert.equal(relative(NOW - 3 * 86_400_000, NOW), "3 days ago");
    assert.equal(relative(NOW - 10_000, NOW), "just now");
    assert.match(localIso(NOW), /^2026-11-2\d \d\d:\d\d (UTC|[+-]\d\d:\d\d)$/);
  });
});
