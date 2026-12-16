// Packs in brief (`src/playback/pack-index.ts`) and the order they are listed in (2026-11-23): a
// pack whose days cover the Scene's date first, a pack named with the Scene's year before others,
// and a Studio's SiteRip in 53 parts opened in the middle, then at the part its days point to.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import { coverOf, PackIndex, spanOf } from "../src/playback/pack-index.ts";
import { orderLeads, packQueries, seriesTarget, type PackLead } from "../src/playback/pack-leads.ts";
import { type PrepareStep } from "../src/playback/resolve.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { factsFromItem, keptKeyOf, releaseKey } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const realScene = (JSON.parse(await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8")).data.queryScenes.scenes as StashScene[])[0]!;
const T = 1_800_000_000_000;
const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const nzb = (title: string) => `https://indexer.example/getnzb/${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
const lead = (title: string): PackLead => ({ candidate: { title, nzbRef: nzb(title), indexer: "x", size: 50e9 } });
const titles = (leads: PackLead[]) => leads.map((l) => l.candidate.title);

/** Part p of a WowGirls SiteRip holds month p from January 2019: 2 videos a week, dated in their names. */
const PARTS = 53;
function partFiles(p: number): ReleaseFile[] {
  const out: ReleaseFile[] = [];
  const start = new Date(Date.UTC(2019, p - 1, 1));
  for (let d = 1, i = 0; d <= 28; d += 3, i++) {
    const at = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), d));
    const yy = String(at.getUTCFullYear() % 100).padStart(2, "0");
    const mm = String(at.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(at.getUTCDate()).padStart(2, "0");
    out.push({ index: i, path: `WowGirls.SiteRip.PART.${p}/WowGirls.${yy}.${mm}.${dd}.Model.${p}.${i}.Scene.${p}.${i}.1080p.mp4`, size: 1e9 });
  }
  return out;
}

describe("a pack in brief", () => {
  it("keeps a listing's video count and the first and last day its files name", () => {
    const span = spanOf("WowGirls.SiteRip.PART.5.MegaPACK", partFiles(5), T);
    assert.equal(span.n, 10);
    assert.equal(span.lo, day("2019-05-01"));
    assert.equal(span.hi, day("2019-05-28"));
    assert.equal(coverOf(span, day("2019-05-14")), "in");
    assert.equal(coverOf(span, day("2019-05-30")), "in", "a few days' slack: release dates drift");
    assert.equal(coverOf(span, day("2020-01-01")), "out");
  });

  it("gives no days to a pack whose files mostly name none (a performer's MegaPACK)", () => {
    const files = [
      { index: 0, path: "Riley Reid - Office Romance.mp4", size: 1 },
      { index: 1, path: "Riley Reid - Pool Day.mp4", size: 1 },
      { index: 2, path: "Tushy 2015.09.21 Being Riley.mp4", size: 1 },
    ];
    const span = spanOf("Riley Reid PART 4 MegaPACK", files, T);
    assert.equal(span.lo, undefined);
    assert.equal(coverOf(span, day("2015-09-21")), "unknown");
  });

  it("reads no year 1160 from a performer named 1160 after a short date (live, 2026-12-01)", () => {
    // GloryholeSwallow.SiteRip.PART.14.2025.MegaPACK on live: its days ran from 1160-04-04.
    const files = [
      { index: 0, path: "ghs.25.01.03.Xia.Secrets.2nd.visit.1080p.mp4", size: 1 },
      { index: 1, path: "ghs.25.04.04.1160.2nd.visit.1080p.mp4", size: 1 },
      { index: 2, path: "ghs.25.11.21.Orchid.Rowe.1st.visit.1080p.mp4", size: 1 },
    ];
    const span = spanOf("GloryholeSwallow.SiteRip.PART.14.2025.MegaPACK", files, T);
    assert.equal(new Date(span.lo!).toISOString().slice(0, 10), "2025-01-03");
    assert.equal(new Date(span.hi!).toISOString().slice(0, 10), "2025-11-21");
  });

  it("reads no year 8426 from four digits written year first", () => {
    // Ashley.B.aka.Irina.Bruni.MegaPACK on live: its days ran to 8426-12-05.
    const files = [
      { index: 0, path: "Ashley.B.2009.05.01.Garden.mp4", size: 1 },
      { index: 1, path: "Ashley.B.8426.12.05.Solo.mp4", size: 1 },
    ];
    const span = spanOf("Ashley.B.aka.Irina.Bruni.MegaPACK", files, T);
    assert.equal(span.lo, day("2009-05-01"));
    assert.equal(span.hi, day("2009-05-01"));
  });

  it("keeps a vintage file's day: four digits from 1900 are a year", () => {
    const files = [
      { index: 0, path: "Caballero.1985.06.12.Taboo.Scene.2.mp4", size: 1 },
      { index: 1, path: "Caballero.Taboo.Scene.3.12.08.1985.mp4", size: 1 },
    ];
    const span = spanOf("Caballero.Classics.MegaPACK", files, T);
    assert.equal(span.lo, day("1985-06-12"));
    assert.equal(span.hi, day("1985-08-12"));
  });

  it("reads a two-digit year past next year as last century's, as a date in one word is", () => {
    const files = [{ index: 0, path: "Private.98.05.12.Barbara.mp4", size: 1 }];
    assert.equal(spanOf("Private.Classics.MegaPACK", files, T).lo, day("1998-05-12"));
  });

  it("is kept and read back by the pack's key, without an NZB link's API key", async () => {
    const host = new MemoryHost();
    const index = new PackIndex(host);
    const key = releaseKey({ title: "x", nzbRef: "https://indexer.example/getnzb/abc?apikey=SECRET" });
    await index.put(key, spanOf("x", partFiles(1), T));
    assert.equal((await new PackIndex(host).get(key))?.n, 10);
    assert.ok(!JSON.stringify(await host.kv.get((await host.kv.list("pack-index/"))[0]!)).includes("SECRET"));
  });
});

describe("the order packs are listed in", () => {
  const parts = Array.from({ length: PARTS }, (_, i) => lead(`WowGirls.SiteRip.PART.${i + 1}.MegaPACK`));
  const clips2023 = lead("WowGirls.2023.54Clips.XXX.HEVC.x265.MegaPACK");
  const clips2019 = lead("WowGirls.2019.40Clips.XXX.HEVC.x265.MegaPACK");
  const ctx = (date: string, spans: [PackLead, ReleaseFile[]][] = []) => ({
    day: day(date),
    year: +date.slice(0, 4),
    spans: new Map(spans.map(([l, f]) => [keptKeyOf(l.candidate), spanOf(l.candidate.title!, f, T)])),
  });

  it("searches a Studio's mega packs as well as its site rips", () => {
    const facts = { performers: ["Jane Doe"], studio: "WowGirls", date: "2023-02-14", title: "Sunny Morning" };
    assert.deepEqual(packQueries(facts), ["Jane Doe megapack", "Jane Doe pack", "WowGirls siterip", "WowGirls megapack"]);
  });

  it("lists the pack named with the Scene's year first, one named with another year after the rest", () => {
    const order = titles(orderLeads([clips2019, ...parts, clips2023], ctx("2023-02-14")));
    assert.equal(order[0], clips2023.candidate.title);
    assert.equal(order.at(-1), clips2019.candidate.title);
  });

  it("opens a long series in the middle while none of its parts is placed", () => {
    assert.equal(titles(orderLeads(parts, ctx("2023-02-14")))[0], "WowGirls.SiteRip.PART.27.MegaPACK");
  });

  it("goes to the part a listed part's days point to, and puts a pack whose days cover the date first", () => {
    const placed = ctx("2023-02-14", [[parts[26]!, partFiles(27)]]);
    const target = seriesTarget("wowgirlssiteripmegapack", placed.day, placed.spans.values())!;
    assert.ok(Math.abs(target - 50) < 1.5, `part 50 holds February 2023: ${target}`);
    const rest = parts.filter((_, i) => i !== 26);
    assert.equal(titles(orderLeads(rest, placed))[0], "WowGirls.SiteRip.PART.50.MegaPACK");
    const covered = ctx("2023-02-14", [[parts[49]!, partFiles(50)]]);
    assert.equal(titles(orderLeads([clips2023, ...parts], covered))[0], "WowGirls.SiteRip.PART.50.MegaPACK", "its days hold the date");
  });

  it("places a part between two listed ones by their days", () => {
    const placed = ctx("2020-06-10", [[parts[9]!, partFiles(10)], [parts[39]!, partFiles(40)]]);
    const target = seriesTarget("wowgirlssiteripmegapack", placed.day, placed.spans.values())!;
    assert.ok(Math.abs(target - 18) < 1.5, `part 18 holds June 2020: ${target}`);
  });
});

describe("finding a Scene in a 53-part SiteRip", () => {
  const scene: StashScene = {
    ...realScene,
    id: "d1000000-0000-4000-8000-000000000001",
    title: "Scene 50 3",
    release_date: "2023-02-10",
    code: null,
    studio: { id: "s9", name: "WowGirls", parent: null },
    performers: [{ as: null, performer: { id: "p9", name: "Model 50 3", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
  };
  const item = sceneToItem(scene, false);

  it("lists two parts, not fifty: the middle, then the one its days point to", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const results = Array.from({ length: PARTS }, (_, i) => ({ title: `WowGirls.SiteRip.PART.${i + 1}.MegaPACK`, nzbRef: nzb(`WowGirls.SiteRip.PART.${i + 1}.MegaPACK`), seeders: 0, indexer: "x", size: 50e9 }));
    const host = new MemoryHost({
      sources: {
        calls,
        search: (query: string) => (query === "WowGirls siterip" ? results : []),
        nzbFiles: Object.fromEntries(results.map((r, i) => [r.nzbRef, partFiles(i + 1)])),
      },
    });
    assert.equal(factsFromItem(item).studio, "WowGirls");
    const steps: PrepareStep[] = [];
    let now = T;
    for (let i = 0; i < 40; i++) {
      const step = await prepare(host, { item }, now);
      steps.push(step);
      if (step.done) break;
      now += step.continueInMs ?? 1000;
    }
    const listed = calls.filter((c) => c.kind === "release_files").map((c) => (c.candidate as { title: string }).title);
    assert.deepEqual(listed, ["WowGirls.SiteRip.PART.27.MegaPACK", "WowGirls.SiteRip.PART.50.MegaPACK"]);
    const record = await new ReleaseStore(host).get(item.id);
    assert.match(record!.releases[0]!.file ?? "", /WowGirls\.23\.02\.10\.Model\.50\.3/);
  });
});
