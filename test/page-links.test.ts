// Each page of the add-on opens the others, each Needs attention row the place it is put right, and
// each Background task says what it does: what an Owner sees on the pages, through their routes.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { LOCAL_LIBRARY_PAGE } from "../src/local/page.ts";
import { handle } from "../src/plugin.ts";
import { DIAGNOSTICS_PAGE } from "../src/status/diagnostics.ts";
import { STATUS_PAGE } from "../src/status/page.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { TASKS } from "../src/work/tasks.ts";
import { holding, HOUR, put } from "./status-helpers.ts";
import { checkSpecStrings, validatePluginSpec } from "./viewspec.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
const en: Record<string, string> = manifest.ether.strings.en;
const ID = manifest.ether.id ?? manifest.name;

type Row = { key: string; label?: string; value?: string; link: string; href: string; does?: string };
type Page = { spec: { body: { title?: string }[] }; data: Record<string, Row[]> };

async function open(h: MemoryHost, path: string): Promise<Page> {
  const page = (await handle({ method: "GET", path }, h)).body as unknown as Page;
  assert.deepEqual(validatePluginSpec(JSON.parse(JSON.stringify(page.spec))), []);
  assert.deepEqual(checkSpecStrings(page.spec, en), []);
  return page;
}

function setUp(): MemoryHost {
  const h = new MemoryHost({ folders: { "/media": {} } });
  h.secrets.set("stashdbApiKey", "k");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole" }) };
  put(h, "setup/progress", { v: 1, key: "accepted", buildStarted: 1, buildFinished: 2, indexerAnswered: 3, stashflowServed: 4, scenePlayed: 5, finished: 5 });
  return h;
}

/** Where Ether serves a page the manifest contributes. */
const at = (key: string) => `/ether/p/community.fizzwhirl.adult-scenes/${key}`;

describe("the add-on's pages", () => {
  it("each open the other two, at the addresses Ether gives them", async () => {
    const contributed = (manifest.ether.contributes.pages as { key: string }[]).map((p) => p.key).sort();
    for (const [path, key] of [[STATUS_PAGE, "status"], [LOCAL_LIBRARY_PAGE, "local-library"], [DIAGNOSTICS_PAGE, "diagnostics"]] as const) {
      const page = await open(setUp(), path);
      assert.equal(page.spec.body.at(-1)!.title, "$t:pagesPanel", `${key}: at its foot`);
      assert.deepEqual(page.data.pages!.map((r) => r.href).sort(), contributed.filter((k) => k !== key).map(at), key);
      assert.ok(page.data.pages!.every((r) => r.link), key);
    }
  });
});

describe("a Needs attention row", () => {
  const rows = async (h: MemoryHost) => Object.fromEntries((await open(h, STATUS_PAGE)).data.attention!.map((r) => [r.key, r.href]));

  it("opens the place it is put right", async () => {
    const h = setUp();
    put(h, "local/scan", { v: 2, held: { at: Date.now(), files: 12, reasons: ["gone"], sample: ["a.mp4"] } });
    put(h, "catalogue/state", { version: 1, scenesSince: null, editsSince: null, run: null, lastFinished: null, lastError: { failure: "bad_response", message: "StashDB: bad cursor", at: new Date(Date.now() - HOUR).toISOString() } });
    assert.deepEqual(await rows(h), { "sync-failed": at("diagnostics"), "scan-held": at("local-library") });
    h.secrets.delete("stashdbApiKey");
    assert.equal((await rows(h))["key-missing"], "/ether/services");
  });

  it("says a missing year, and opens the add-on's own setup", async () => {
    const h = setUp();
    (h as unknown as { settings: unknown }).settings = { get: () => ({ stashdbScope: "fromYear", importFromYear: 0 }) };
    const found = (await open(h, STATUS_PAGE)).data.attention!.find((r) => /year/.test(r.value!));
    assert.ok(found, "the year is what is missing");
    assert.match(found.href, /^\/ether\/plugins\//);
  });
});

describe("a Background task on the Status page", () => {
  it("has a short line saying what it does", async () => {
    const h = setUp();
    h.secrets.set("theporndbApiKey", "t");
    put(h, "work/state", { v: 1, tasks: {} });
    const shown = (await open(h, STATUS_PAGE)).data.work!;
    assert.ok(shown.length >= 5, `${shown.length} tasks shown`);
    for (const r of shown) assert.match(r.does ?? "", /^[A-Z][^.!]{15,79}$/, r.label);
    for (const t of TASKS) assert.match(t.does ?? "", /^[A-Z][^.!]{15,79}$/, t.name);
  });
});

describe("the one line of a finished set-up", () => {
  it("gives the Scenes Available of the Scenes in Ether", async () => {
    const h = setUp();
    holding(h, 16_167);
    put(h, "catalogue/state", { version: 1, scenesSince: "2026-11-22T10:00:00Z", editsSince: "2026-11-22T10:00:00Z", lastFinished: new Date(Date.now() - 12 * 60_000).toISOString(), lastError: null, run: null, scenesInEther: 16_100 });
    put(h, "counts/meta", { version: 1, live: { scenes: 16_167, expected: 16_167, fromStart: true, at: new Date().toISOString(), coverage: 1 } });
    put(h, "counts/live/availability", { yes: 538, no: 15_629 });
    const { data } = await open(h, STATUS_PAGE);
    assert.equal(data.summary as unknown as string, "Working: 538 of 16,167 Scenes Available, synced 12 minutes ago.");
    assert.equal(data.playing!.find((r) => r.key === "available")!.value, "538");
  });
});
