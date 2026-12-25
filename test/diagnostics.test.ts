// The owner's Diagnostics page (`src/status/diagnostics.ts`): every number that is not on Status,
// with Count Releases now and Clear learned words. A valid page Ether will render, cheap to draw
// (no network, its own bound on stored reads).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { handle } from "../src/plugin.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { FakeAI } from "../src/testing/fake-ai.ts";
import { COUNT_ACTION, DIAGNOSTICS_PAGE, diagnosticsPage, PLAYBACK_KEY, type DiagnosticsPage } from "../src/status/diagnostics.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";
import { PackIndex } from "../src/playback/pack-index.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { checkSpecStrings, validatePluginSpec } from "./viewspec.ts";
import { counted, HOUR, MIN, NOW, panelTitles, put, value } from "./status-helpers.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
const en: Record<string, string> = manifest.ether.strings.en;

async function page(h: MemoryHost): Promise<DiagnosticsPage> {
  const res = await handle({ method: "GET", path: DIAGNOSTICS_PAGE }, h);
  assert.equal(res.status, 200);
  // Ether reads a view's body itself: it must leave as an object (SKILL.md, fact 8).
  assert.equal(typeof res.body, "object");
  return res.body as unknown as DiagnosticsPage;
}

describe("the Diagnostics page", () => {
  it("is declared in the manifest and passes Ether's page checks, with no literal text", async () => {
    const pages = manifest.ether.contributes.pages as { key: string; label: string; route: string }[];
    assert.ok(pages.some((p) => p.key === "diagnostics" && p.route === DIAGNOSTICS_PAGE && p.label === "$t:diagnosticsTitle"));
    assert.equal(en.diagnosticsTitle, "Diagnostics");
    assert.equal(en.diagnosticsDescription, "Numbers for tracking down a problem");
    const body = await page(new MemoryHost());
    assert.deepEqual(validatePluginSpec(JSON.parse(JSON.stringify(body.spec))), []);
    assert.deepEqual(checkSpecStrings(body.spec, en), []);
    assert.deepEqual(panelTitles(body.spec), ["$t:statusCataloguePanel", "$t:statusPlaybackPanel", "$t:diagnosticsPreparedPanel", "$t:statusModelPanel", "$t:localScanPanel", "$t:statusStoragePanel"]);
  });

  it("renders a fresh install without the network and within its read bound", async () => {
    const { h, reads } = counted();
    const body = await page(h);
    const d = body.data;
    assert.deepEqual(d.catalogue.filter((r) => /sync error/.test(r.label)), [], "no source is connected");
    assert.equal(value(d.catalogue, "counts"), "Not counted yet");
    assert.equal(value(d.playback, "counted"), "Not counted yet: press Count Releases now");
    assert.equal(value(d.prepared, "retries"), "None");
    assert.equal(value(d.prepared, "feed"), "Not read yet");
    assert.equal(value(d.model, "calls"), "None");
    assert.match(value(d.storage, "bytes"), / of 50\.0 MiB/);
    // Every bound value is a string, and every row has a tone Ether accepts.
    for (const rows of [d.catalogue, d.playback, d.prepared, d.model, d.storage]) {
      for (const r of rows) {
        assert.equal(typeof r.value, "string");
        assert.ok(["default", "negative", "positive", "warning", "muted"].includes(r.tone));
      }
    }
    assert.ok(reads.get <= 12, `${reads.get} reads`);
    assert.equal(reads.list, 1);
    assert.equal(h.requests.length, 0);
    // A fresh install's page writes nothing.
    assert.equal((h.kv.list("") as string[]).length, 0);
  });

  it("has a sync error row for each connected source, and for no other", async () => {
    for (const [keys, labels] of [
      [["stashdbApiKey"], ["Last StashDB sync error"]],
      [["theporndbApiKey"], ["Last ThePornDB sync error"]],
      [["stashdbApiKey", "theporndbApiKey"], ["Last StashDB sync error", "Last ThePornDB sync error"]],
    ] as const) {
      const { h } = counted();
      for (const key of keys) h.secrets.set(key, "k");
      const rows = (await page(h)).data.catalogue.filter((r) => /sync error/.test(r.label));
      assert.deepEqual(rows.map((r) => r.label), labels);
      assert.ok(rows.every((r) => r.value === "None, and no sync has finished yet" && r.tone === "muted"));
      put(h, "catalogue/state", { version: 1, scenesSince: null, editsSince: null, run: null, lastError: null, lastFinished: new Date(NOW - 12 * MIN).toISOString() });
      put(h, "theporndb/sync", { v: 1, lastFinished: NOW - 12 * MIN });
      const synced = (await page(h)).data.catalogue.filter((r) => /sync error/.test(r.label));
      assert.ok(synced.every((r) => r.value === "None since the last finished sync" && r.tone === "positive"));
    }
  });

  it("holds every number that left Status, from small keys only, never the Release buckets", async () => {
    const { h, reads } = counted();
    h.secrets.set("stashdbApiKey", "k");
    (h as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole" }) };
    h.ai = new FakeAI();
    (h as { http: unknown }).http = { ...h.http, fetchMany: () => [] };
    put(h, "catalogue/state", {
      version: 1,
      scenesSince: new Date(NOW - 2 * HOUR).toISOString(),
      editsSince: "2026-11-22T10:00:00Z",
      lastFinished: new Date(NOW - 12 * MIN).toISOString(),
      lastError: { failure: "unreachable", message: "StashDB: timeout", at: new Date(NOW - 5 * MIN).toISOString() },
      run: null,
    });
    put(h, "counts/meta", { version: 1, live: { scenes: 12_345, expected: 12_345, fromStart: true, at: new Date(NOW - 3 * HOUR).toISOString(), coverage: 1 } });
    put(h, "prewarm/queue", { version: 1, ids: ["a", "b", "c"] });
    put(h, "prewarm/state", {
      version: 1,
      done: ["a"],
      prewarmed: 7,
      nothing: 2,
      skipped: 1,
      retries: [{ id: "x", firstAt: NOW - HOUR, retried: 0, dueAt: NOW + 11 * HOUR }],
      today: { day: "2026-11-22", started: 3 },
    });
    put(h, "ai/calls", { calls: [[NOW - 10_000, "search"], [NOW - 20_000, "search"], [NOW - 30_000, "words"]], holdUntil: NOW + 50 * MIN });
    put(h, "words/misses", { v: 2, misses: [{ q: "x y", left: ["y"], n: 1, at: NOW, results: 0 }], unknown: [], last: { at: NOW - 30 * MIN, asked: 4, learned: 2 } });
    put(h, "words/learned", { version: 2, entries: [{ phrase: "redhead", meaning: { kind: "tag", name: "Redhead" }, at: NOW - HOUR, from: "redhead" }] });
    put(h, "words/inline-tried", { "blonde x": NOW - 5 * MIN, old: NOW - 2 * HOUR });
    put(h, "feed/state", { last: { at: NOW - 10 * MIN, fresh: 9, matched: 4, stored: 3, ready: 2 } });
    // Raw: the page lists the prefix and never reads a run.
    put(h, "pack-runs/s1", { at: NOW });
    // The big keys: present, but the page must not read them. One Scene searched with a Release
    // found, one with none.
    const releases = new ReleaseStore(h);
    await releases.searched("s1", { releases: [{ title: "r" }], checkedAt: NOW, searchedAt: NOW });
    await releases.searched("s2", { releases: [], checkedAt: NOW, searchedAt: NOW });
    // TEMPORARY (ticket 08, removed by 09): the old kv Pack cache.
    put(h, "packs/0", { "n#old": { at: NOW, files: [[0, "a.mp4", 1]] } });
    // Two Packs kept, one listed whose blob Ether refused. The count reads the entries, not the blobs.
    const index = new PackIndex(h);
    await index.put("n#abc", { t: "A", at: NOW, n: 1, b: "durable:" + "a".repeat(64), z: 50 });
    await index.put("h:def", { t: "B", at: NOW, n: 1, b: "durable:" + "b".repeat(64), z: 50 });
    await index.put("h:old", { t: "C", at: NOW, n: 1, r: 1 });
    put(h, "pack-ai/3", { q: "2", a: { "s1|xyz": [0, "a.mp4", NOW], "s2|uvw": [-1, "", NOW] } });

    // The route answers an object body; the numbers below are read at a fixed time.
    await page(h);
    const before = reads.get;
    reads.bytes = 0;
    reads.list = 0;
    const d = (await diagnosticsPage(h, NOW)).data;
    const gets = reads.get - before;
    assert.ok(gets <= 12, `${gets} reads`);
    assert.equal(reads.list, 1);
    assert.ok(reads.bytes < 4096, `${reads.bytes} characters read`);

    assert.match(value(d.catalogue, "error"), /^5 minutes ago \(.*\): StashDB: timeout$/);
    assert.match(value(d.catalogue, "since"), /^2 hours ago \(/);
    assert.match(value(d.catalogue, "counts"), /^Counted 3 hours ago \(/);
    assert.match(value(d.playback, "counted"), /^Not counted yet/);
    assert.match(value(d.prepared, "retries"), /^1; next in 11 hours/);
    assert.equal(value(d.prepared, "prepared"), "7 ready to play, 2 with nothing yet, 1 skipped");
    assert.match(value(d.prepared, "feed"), /^10 minutes ago \(.*\): 9 new, 4 matched a Scene, 3 stored, 2 ready now$/);
    assert.equal(value(d.model, "calls"), "3: viewer searches 2, learning words 1");
    assert.match(value(d.model, "hold"), /^Ether said too many calls; jobs ask again in 50 minutes/);
    assert.match(value(d.model, "tried"), /^1 /);
    assert.match(value(d.model, "words"), /^1 word learned, 1 search waits; last run 30 minutes ago \(.*\): asked about 4 searches, learned 2$/);
    assert.ok(d.prefixes.some((p) => p.key === "releases/" && p.size === "Up to 32.0 MiB"));

    // Between them the two pages keep every row Status had before the split.
    const status = ((await handle({ method: "GET", path: STATUS_PAGE }, h)).body as unknown as StatusPage).data;
    const keys = [...status.catalogue, ...status.playing, ...d.catalogue, ...d.playback, ...d.prepared, ...d.model, ...d.storage].map((r) => r.key);
    for (const kept of ["last", "next", "error", "since", "counts", "counted", "waiting", "today", "retries", "prepared", "feed", "calls", "hold", "tried", "words", "bytes", "keys"]) assert.ok(keys.includes(kept), kept);

    // "Count Releases now" reads the big keys once and the page shows what it found.
    assert.ok(JSON.stringify((await page(h)).spec).includes(`"action":"${COUNT_ACTION}"`));
    const res = await handle({ method: "POST", path: `/ether/action/${COUNT_ACTION}`, body: { params: {} } }, h);
    assert.equal(typeof res.body, "object");
    assert.match((res.body as unknown as { toast: { text: string } }).toast.text, /^Counted 2 Scenes searched, 1 Available, 2 packs listed\.$/);
    assert.ok(h.kv.get(PLAYBACK_KEY));
    const after = (await diagnosticsPage(h, Date.now())).data;
    assert.equal(value(after.playback, "searched"), "2");
    assert.equal(value(after.playback, "available"), "1 (50% of those searched)");
    assert.equal(value(after.playback, "packs"), "2: 1 Usenet, 1 torrent");
    assert.equal(value(after.playback, "answers"), "2");
    assert.match(after.prefixes.find((p) => p.key === "releases/")!.size, /^About 1 KiB of 32\.0 MiB$/);
    assert.equal(h.requests.length, 0);
  });

  it("clears learned words with its button, saying how many", async () => {
    const h = new MemoryHost();
    put(h, "words/learned", { version: 2, entries: [
      { phrase: "redhed", meaning: { kind: "look", field: "hair", value: "Red" }, at: Date.now(), from: "redhed" },
      { phrase: "stokings", meaning: { kind: "tag", name: "Stockings" }, at: Date.now(), from: "stokings" },
    ] });
    put(h, "words/misses", { v: 2, misses: [{ q: "x y", left: ["y"], n: 1, at: Date.now(), results: 0 }], unknown: [] });
    const body = await page(h);
    const model = (body.spec.body as readonly { title: string; blocks: readonly unknown[] }[]).find((p) => p.title === "$t:statusModelPanel")!;
    assert.ok(JSON.stringify(model.blocks).includes('"action":"words-clear"'), "the button sits beside the words line");
    assert.equal(value(body.data.model, "words"), "2 words learned, 1 search waits; Learned words has not run yet");
    const res = await handle({ method: "POST", path: "/ether/action/words-clear", body: { params: {} } }, h);
    assert.equal((res.body as unknown as { toast: { text: string } }).toast.text, "Forgot 2 learned words and 1 waiting search.");
    assert.equal(value((await page(h)).data.model, "words"), "No words learned, no searches wait; Learned words has not run yet");
  });

  it("says prepared ahead, never prewarm", async () => {
    const h = new MemoryHost();
    put(h, "prewarm/queue", { version: 1, ids: ["a"] });
    put(h, "prewarm/items/a", { id: "a" });
    const body = await page(h);
    assert.ok(body.data.prefixes.some((p) => p.key === "prewarm/"), "the stored prefix is listed");
    // A key prefix is the stored name; what describes it is the Owner's word.
    const shown = JSON.stringify(body.data).split('"key":"prewarm/"').join("").split("prewarm/ (").join("(");
    assert.doesNotMatch(shown, /prewarm/i);
    for (const key of JSON.stringify(body.spec).match(/\$t:\w+/g) ?? []) assert.doesNotMatch(en[key.slice(3)]!, /prewarm/i, key);
  });
});
