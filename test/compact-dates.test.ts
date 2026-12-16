// A date written as one word (`GH-250124_4k.mp4`, `20250124`) is read wherever a date is read, and
// a Studio's Pack that names its files by date gives the Scene its only file of the day
// (docs/compact-dates/spec.md; found on live 2026-12-01).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ReleaseFile } from "../src/host.ts";
import { datesIn } from "../src/matching/rule-f.ts";
import { dateNear, hasDate, type SceneFacts } from "../src/matching/rule-f.ts";
import { spanOf } from "../src/playback/pack-index.ts";
import { matchFile } from "../src/playback/pack-rule.ts";
import { orderLeads, type PackLead } from "../src/playback/pack-leads.ts";
import { keptKeyOf } from "../src/playback/search.ts";

const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

describe("a date written as one word", () => {
  it("is read as YYMMDD or YYYYMMDD when it is a calendar day", () => {
    for (const name of ["GH-250124_4k.mp4", "GH-20250124_4k.mp4", "Studio 250124 Title", "20250124"]) {
      assert.ok(hasDate(name), name);
      assert.ok(dateNear("2025-01-24", name, 0), name);
      assert.deepEqual(datesIn(name), [day("2025-01-24")], name);
    }
    assert.ok(dateNear("2025-01-23", "GH-250124_4k.mp4", 1), "a day off, within one");
    assert.ok(!dateNear("2025-01-22", "GH-250124_4k.mp4", 1));
  });

  it("is not read when the number is not a calendar day of a plausible year", () => {
    const next = new Date().getUTCFullYear() + 1;
    for (const name of [
      "Studio.Title.1080p.x264.mp4",
      "Studio 202513 Title", // month 25
      "Studio 991332 Title", // month 13
      "Studio 000000 Title",
      "Studio 250230 Title", // 30 February
      "Studio 18991231 Title", // before 1900
      "Studio 891231 Title", // two digits: 1989, before 1990
      `Studio ${next + 1}0101 Title`, // after next year
      "Studio 1250124 Title", // seven digits
      "Studio GH250124 Title", // not a word of its own
    ]) {
      assert.ok(!hasDate(name), name);
      assert.deepEqual(datesIn(name), [], name);
    }
    assert.ok(!dateNear("2025-02-30", "Studio 250230 Title", 0));
    assert.ok(!dateNear("2025-01-24", "GH-240125_4k.mp4", 1), "day first is not read");
    assert.ok(!dateNear("2025-01-24", "GH-012425_4k.mp4", 1), "month first is not read");
  });

  it("reads eight digits in 1900 to next year: a vintage day", () => {
    assert.deepEqual(datesIn("Studio 19851231 Title"), [day("1985-12-31")]);
    assert.ok(dateNear("1985-12-31", "Studio 19851231 Title", 0));
  });

  it("reads a two-digit year in 1990 to next year", () => {
    assert.deepEqual(datesIn("Studio 991231 Title"), [day("1999-12-31")]);
    assert.ok(hasDate("Studio 991231 Title"));
    assert.deepEqual(datesIn("Studio 891231 Title"), [], "1989 is too early, 2089 too late");
  });
});

/** A Studio's yearly Pack, one file per date, named by a code and the day (live 2026-12-01). */
const PACK = "GloryholeSwallow.SiteRip.PART.15.2025.4k.2160p.MegaPACK";
const packOf = (names: string[], folder = ""): ReleaseFile[] => names.map((name, index) => ({ index, path: folder + name, size: 10e9 + index }));
const GH = ["GH-250103_4k.mp4", "GH-250110_4k.mp4", "GH-250124_4k.mp4", "GH-250125_4k.mp4", "GH-250131_4k.mp4"];
const scene = (date: string, title = "Jan. 22, 2025"): SceneFacts => ({ title, date, studio: "Gloryhole Swallow", performers: ["Jane Doe"] });
const base = (f: ReleaseFile | null) => f?.path.split("/").pop() ?? null;

describe("a Studio's Pack that names its files by date", () => {
  for (const folder of ["", `${PACK}/`]) {
    const where = folder ? " (in the Pack's folder)" : "";
    it(`gives the Scene the Pack's only file of its day${where}`, () => {
      assert.equal(base(matchFile(scene("2025-01-24"), packOf(GH, folder), undefined, PACK)), "GH-250124_4k.mp4");
      assert.equal(base(matchFile(scene("2025-01-03"), packOf(GH, folder), undefined, PACK)), "GH-250103_4k.mp4");
    });

    it(`gives a Scene of a day the Pack lacks nothing, not a file a day off${where}`, () => {
      assert.equal(matchFile(scene("2025-01-17"), packOf(GH, folder), undefined, PACK), null);
      assert.equal(matchFile(scene("2025-01-26"), packOf(GH, folder), undefined, PACK), null);
    });

    it(`gives neither of two files of the Scene's day on the date alone${where}`, () => {
      const two = packOf([...GH, "GH-250124_1080p.mp4"], folder);
      assert.equal(matchFile(scene("2025-01-24"), two, undefined, PACK), null);
    });
  }

  it("reads the folder of a Pack of one video as the file's", () => {
    const one = [{ index: 0, path: "GloryholeSwallow.25.01.24.Jane.Doe/abc123.mp4", size: 1 }];
    assert.equal(matchFile(scene("2025-01-24"), one)?.index, 0);
  });

  it("reads YYYYMMDD too", () => {
    assert.equal(base(matchFile(scene("2025-01-24"), packOf(["GH-20250110.mp4", "GH-20250124.mp4"]), undefined, PACK)), "GH-20250124.mp4");
  });

  it("does not use the date alone in a Pack named for a Performer, or with no name", () => {
    assert.equal(matchFile(scene("2025-01-24"), packOf(GH), undefined, "Jane Doe MegaPACK"), null);
    assert.equal(matchFile(scene("2025-01-24"), packOf(GH)), null);
  });

  it("still gives a file that carries the title its day, and not the bare file beside it", () => {
    const files = packOf([...GH, "GH-250124 Jan 22 2025 Interview.mp4"]);
    assert.equal(base(matchFile(scene("2025-01-24", "Jan. 22, 2025 (Interview Only)"), files, undefined, PACK)), "GH-250124 Jan 22 2025 Interview.mp4");
  });

  it("never gives an extra's file to a Scene that is not one", () => {
    const files = packOf(["GH-250110_4k.mp4", "GH-250124_interview.mp4"]);
    assert.equal(matchFile(scene("2025-01-24", "Full Scene"), files, undefined, PACK), null);
  });

  it("gives an extra's Scene the day's only file, for its running time to judge", () => {
    assert.equal(base(matchFile(scene("2025-01-24", "Jan. 22, 2025 (Interview Only)"), packOf(GH), undefined, PACK)), "GH-250124_4k.mp4");
  });
});

describe("the days of a Pack that names its files by date", () => {
  const part = (n: number, month: number): [PackLead, ReleaseFile[]] => [
    { candidate: { title: `GloryholeSwallow.SiteRip.PART.${n}.2025.4k.2160p.MegaPACK`, infoHash: String(n).repeat(40).slice(0, 40), size: 1e11 } },
    packOf([`GH-25${String(month).padStart(2, "0")}03_4k.mp4`, `GH-25${String(month).padStart(2, "0")}24_4k.mp4`]),
  ];

  it("are read, so the part holding the Scene's day is listed first", () => {
    const parts = [part(15, 1), part(16, 2), part(17, 3)];
    const span = spanOf(parts[0]![0].candidate.title!, parts[0]![1], 0);
    assert.deepEqual([span.lo, span.hi, span.dated], [day("2025-01-03"), day("2025-01-24"), 2]);
    const spans = new Map(parts.map(([l, f]) => [keptKeyOf(l.candidate), spanOf(l.candidate.title!, f, 0)]));
    const order = orderLeads(parts.map(([l]) => l), { day: day("2025-02-10"), year: 2025, spans });
    assert.equal(order[0]!.candidate.title, "GloryholeSwallow.SiteRip.PART.16.2025.4k.2160p.MegaPACK");
  });
});
