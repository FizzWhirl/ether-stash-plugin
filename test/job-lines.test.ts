// Job lines an Owner can read (console ticket 06; spec "Words and job lines"): a job's last
// progress line is one short sentence, and what it used to carry is one line in the plugin's log.
// A Play's job is here; every other job's line is tested beside that job's own tests.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { JOB_TEXT_MAX_BYTES } from "../src/job-reply.ts";
import { prepare } from "../src/testing/job-clock.ts";
import type { Candidate } from "../src/playback/search.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const T = 1_800_000_000_000;
const realScene = (JSON.parse(await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8")).data.queryScenes.scenes as StashScene[])[0]!;
const scene: StashScene = {
  ...realScene,
  id: "a3f0c2d4-0000-4000-8000-000000000001",
  title: "Corrupting Abstinence",
  release_date: "2026-11-17",
  code: null,
  studio: { id: "s1", name: "Brazzers Exxtra", parent: null },
  performers: [{ as: null, performer: { id: "p1", name: "Nomi Carter", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
};
const RIGHT = "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 2160p MP4-WRB";
const RIGHT_720 = "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 720p MP4-WRB";
const WRONG = "BrazzersExxtra 26 11 17 Someone Else Another Scene XXX 2160p";
const ready = (title: string, infoHash: string): Candidate => ({ title, infoHash, cached: true });

/** A host whose indexers answer every search with `found`. */
function hostFinding(found: Candidate[] | Error): MemoryHost {
  const host = new MemoryHost();
  (host as unknown as { sources: unknown }).sources = {
    resolve: (q: { kind: string }) => {
      if (found instanceof Error) throw found;
      return { candidates: q.kind === "indexer_search" ? found : [] };
    },
  };
  return host;
}

/** A Play's job run to its end: the last line and the plugin's log. */
async function play(host: MemoryHost, item = sceneToItem(scene, false)) {
  let step = await prepare(host, { item }, T);
  for (let t = T + 31_000; !step.done; t += 31_000) step = await prepare(host, { item }, t);
  return { line: step.progress, logs: host.logs };
}

describe("a Play's job line", () => {
  it("names the Scene and how many Releases were found; the searches are in the log", async () => {
    const { line, logs } = await play(hostFinding([ready(RIGHT, "AA"), ready(RIGHT_720, "BB")]));
    assert.equal(line, "Corrupting Abstinence: 2 Releases found.");
    assert.equal(logs.length, 1, "one log line a job run");
    assert.match(logs[0]!, /^info: Play: Corrupting Abstinence \(a3f0c2d4-0000-4000-8000-000000000001\): Found 2 matching releases in 2 searches\./);
  });

  it("says Release for one", async () => {
    assert.equal((await play(hostFinding([ready(RIGHT, "AA")]))).line, "Corrupting Abstinence: 1 Release found.");
  });

  it("says when nothing was found, and when a Play searches again (nothing looks on its own)", async () => {
    const { line, logs } = await play(hostFinding([ready(WRONG, "CC")]));
    assert.equal(line, "Corrupting Abstinence: nothing to play yet. A Play an hour or more from now searches again.");
    assert.equal(logs.length, 1);
    assert.match(logs[0]!, /No matching release that plays now in \d+ searches/);
  });

  it("says so when the indexers could not be searched, with the reason in the log", async () => {
    const { line, logs } = await play(hostFinding(new Error("indexer timeout")));
    assert.equal(line, "Corrupting Abstinence: the indexers could not be searched. A Play a few minutes from now tries again.");
    assert.match(logs[0]!, /Could not search the indexers: indexer timeout/);
  });

  it("clips a long title, so the line stays short and within Ether's 1,024 bytes", async () => {
    const long = sceneToItem({ ...scene, title: "Corrupting Abstinence ".repeat(200).trim() }, false);
    const { line } = await play(hostFinding([ready(RIGHT, "AA")]), long);
    assert.match(line, /^Corrupting Abstinence Corrupting Abstinence Corrupting .*…: 1 Release found\.$/);
    assert.ok([...line].length <= 80, line);
    assert.ok(Buffer.byteLength(line) <= JOB_TEXT_MAX_BYTES);
  });

  it("never names the Viewer", async () => {
    // Ether sends the job the resolve request, which says who pressed Play.
    const host = hostFinding([ready(RIGHT, "AA")]);
    const request = { item: sceneToItem(scene, false), viewer: { id: "viewer-7", name: "Maria" }, viewerId: "viewer-7" };
    const step = await prepare(host, request, T);
    assert.doesNotMatch(`${step.progress}\n${host.logs.join("\n")}`, /Maria|viewer-7/);
  });
});

// The double keeps the log as Ether does (`addLog`, internal/plugins/store.go, read at 50d70b575),
// so a test that reads `host.logs` reads what the Owner would find there.
describe("the plugin's log in the test double", () => {
  it("cuts a line, its level included, at 2,000 bytes on a whole character", () => {
    const host = new MemoryHost();
    host.log("é".repeat(1500));
    assert.equal(host.logs[0], `info: ${"é".repeat(997)}`);
    assert.equal(Buffer.byteLength(host.logs[0]!), 2000);
    // One byte short of room for the next character: it is left out whole.
    host.log(`x${"é".repeat(1500)}`);
    assert.equal(host.logs[1], `info: x${"é".repeat(996)}`);
  });

  it("keeps the newest 200 lines", () => {
    const host = new MemoryHost();
    for (let i = 1; i <= 205; i++) host.log(`line ${i}`);
    assert.equal(host.logs.length, 200);
    assert.equal(host.logs[0], "info: line 6");
    assert.equal(host.logs.at(-1), "info: line 205");
  });

  it("takes a level and a text, as Ether's log does", () => {
    const host = new MemoryHost();
    host.log("warn", "slow indexer");
    assert.deepEqual(host.logs, ["warn: slow indexer"]);
  });
});
