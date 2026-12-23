// Every job the add-on starts has a name in Ether's Background jobs (ether-0328 spec, "Job labels";
// Ether #974, v0.3.28): the fixed jobs by their name, a Play's by its Scene. Without a label
// Background jobs shows the route ("/ether/job/prepare"). The jobs started by the Local library,
// the words, the feed, prewarming and favourites' packs are checked beside their own tests.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { filterKey, readFilters } from "../src/catalogue/filters.ts";
import { ITEM_SHAPE, sceneToItem } from "../src/catalogue/item.ts";
import { STATE_KEY } from "../src/catalogue/job.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { handle, jobLabel, KIND_KEY, withJobLabel } from "../src/plugin.ts";
import { FakeStashDB, T0 } from "../src/testing/fake-stashdb.ts";
import { backgroundJob, JOB_LABEL_MAX_BYTES, MemoryHost } from "../src/testing/memory-host.ts";

const MIN = 60_000;

/** A host with StashDB's key and a Catalogue built at today's shape, last synced an hour and more ago. */
async function builtHost(): Promise<MemoryHost> {
  const host = new MemoryHost();
  host.secrets.set(API_KEY_SECRET, "key");
  (host as unknown as { settings: { get(): unknown } }).settings = { get: () => ({ stashdbScope: "whole" }) };
  await host.kv.put(
    STATE_KEY,
    JSON.stringify({ version: 1, scenesSince: "2026-11-20T00:00:00Z", editsSince: "2026-11-20T00:00:00Z", run: null, lastError: null, lastFinished: new Date(Date.now() - 70 * MIN).toISOString(), itemShape: ITEM_SHAPE, filterKey: filterKey(await readFilters(host)) }),
  );
  return host;
}

/** The job a call starts, as Background jobs shows it. */
const started = async (host: MemoryHost, path: string, body: unknown = {}) => backgroundJob((await handle({ method: "POST", path, body }, host)).body);

/** The job a Play starts, as Background jobs shows it, when Ether's item carries this title (none: no title). */
async function playStarts(title?: string) {
  const { title: _title, ...item } = sceneToItem(FakeStashDB.scene(1, T0), false);
  return started(new MemoryHost(), `/ether/v1/kinds/${KIND_KEY}/resolve`, { item: title === undefined ? item : { ...item, title } });
}

describe("the jobs' names in Background jobs", () => {
  it("names Background work, from its schedule, and Run now, from the catalogue button", async () => {
    assert.deepEqual(await started(await builtHost(), "/ether/schedule/work"), { path: "/ether/job/work", title: "Background work" });
    assert.deepEqual(await started(await builtHost(), "/ether/action/run-task", { params: { task: "recheck" } }), { path: "/ether/job/run-now", title: "Run now" });
  });

  it("names a Play's job by its Scene", async () => {
    assert.deepEqual(await playStarts("Corrupting Abstinence"), { path: "/ether/job/prepare", title: "Finding Releases: Corrupting Abstinence" });
  });

  it("names a Scene without a title as a job line does", async () => {
    assert.equal((await playStarts())?.title, "Finding Releases: A Scene");
    assert.equal((await playStarts("  "))?.title, "Finding Releases: A Scene");
  });

  it("keeps a long or many-line title to one short line, well within Ether's limit", async () => {
    const title = (await playStarts(`Line one\nline two ${"長".repeat(2000)}`))!.title;
    assert.match(title, /^Finding Releases: Line one line two 長+…$/);
    assert.ok(new TextEncoder().encode(title).length <= JOB_LABEL_MAX_BYTES);
  });

  it("has a name for every job route the add-on can start", async () => {
    // The job routes are the `/ether/job/<name>` paths the add-on's source names (its test doubles aside).
    const src = new URL("../src/", import.meta.url);
    const files = (await readdir(src, { recursive: true })).filter((f) => f.endsWith(".ts") && !f.startsWith("testing"));
    const routes = new Set<string>();
    for (const f of files) for (const m of (await readFile(new URL(f, src), "utf8")).matchAll(/"(\/ether\/job\/[a-z-]+)"/g)) routes.add(m[1]!);
    assert.ok(routes.size >= 2, `found ${[...routes].join(", ")}`);
    for (const route of routes) assert.ok(jobLabel(route, {}), `${route} has no name for Background jobs`);
  });

  it("starts a job with no name without a label (Ether shows the route) rather than failing the reply", () => {
    assert.deepEqual(withJobLabel({ job: "/ether/job/unnamed", pending: true }, {}), { job: "/ether/job/unnamed", pending: true });
  });
});
