// A Pack carries a Studio only by its whole name (2026-12-01): a Pack of `BlackedRaw` gives a
// Blacked Scene no file by its day alone, while every Pack a Studio search found on live still
// carries its Studio. The names are live's (the add-on's pack searches and pack index,
// `~/.ether-test/pack-name-corpus/`), with the Studios and other names StashDB gives them.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ReleaseFile } from "../src/host.ts";
import { packFileScore } from "../src/matching/in-pack.ts";
import type { SceneFacts } from "../src/matching/rule-f.ts";
import { ruleView, shortlist, tiebreakRequest } from "../src/matching/tiebreak.ts";
import { matchFile } from "../src/playback/pack-rule.ts";

/** A Pack named by its files' days: `GH-250124_4k.mp4` is the only file of 24 January 2025. */
const FILES: ReleaseFile[] = ["GH-250110_4k.mp4", "GH-250124_4k.mp4", "GH-250131_4k.mp4"].map((path, index) => ({ index, path, size: 1e9 }));
const scene = (studio: string, studioAliases: string[] = []): SceneFacts => ({
  title: "A Title Of Its Own",
  date: "2025-01-24",
  studio,
  studioAliases,
  performers: ["Jane Doe"],
});
const dayAlone = (facts: SceneFacts, pack: string) => matchFile(facts, FILES, undefined, pack)?.path ?? null;

describe("a Pack named for the Scene's Studio gives it the only file of its day", () => {
  // [Studio, its other names, the Pack's name as live has it]
  const cases: [string, string[], string][] = [
    ["Gloryhole Swallow", ["GloryholeSwallow", "Titan Media Inc."], "GloryholeSwallow.SiteRip.PART.15.2025.4k.2160p.MegaPACK"],
    ["Gloryhole Swallow", ["GloryholeSwallow", "Titan Media Inc."], "GloryholeSwallow Complete SiteRip 2025 MegaPACK"],
    ["Blacked", ["Vixen Media Group"], "Blacked.com SiteRip Collection"],
    ["SexArt", ["MetArt Network"], "SexArt.SiteRip.FHD.PART.01.2012.MegaPACK"],
    ["Abby Winters", [], "Abbywinters.Complete.SiteRip.PART.28.2025.4K.MegaPACK"],
    ["Woodman Casting X", ["Woodman"], "WoodmanCastingX.Full.SiteRip.PART.05.MegaPACK"],
    ["XL Girls", ["The Score Group"], "XLGirls.Complete.Videos.SiteRip.as.of.August.15.2026.PART.07.MegaPACK"],
    ["Young Porn", ["Wow (Network)"], "YoungPorn.Net - 39 Pack (SiteRip)"],
    // A parent Studio written by its leading words: `David Nudes World` as `David-Nudes`.
    ["Naked Gym Girls", ["David Nudes World"], "David-Nudes.com 12.04.28.Sarah.Blue.Waters.Pack.1.XXX.IMAGESET-FuGLi"],
    // A `+` written out (`PORN+` as `PornPlus`), and a name's last words by their first letters
    // (`Karups Hometown Amateurs` as `KarupsHA`): as live's Releases of them are named.
    ["Facials Galore", ["PORN+"], "PornPlus.SiteRip.2025.MegaPACK"],
    ["Karups Hometown Amateurs", ["Karups"], "KarupsHA.SiteRip.2025.MegaPACK"],
    // A short name standing alone, and an `x` that is a word of the name.
    ["S1", ["S1 NO.1 STYLE"], "S1.SiteRip.2025.MegaPACK"],
    ["Woodman Casting X", ["Woodman"], "WoodmanCasting.SiteRip.2025.MegaPACK"],
  ];
  for (const [studio, aliases, pack] of cases) {
    it(`${pack} for ${studio}`, () => assert.equal(dayAlone(scene(studio, aliases), pack), "GH-250124_4k.mp4"));
  }
});

describe("a Pack of a longer name gives the shorter Studio's Scene no file by its day alone", () => {
  const cases: [string, string[], string][] = [
    // The ticket's case (live, 2026-12-01): Blacked Raw is not Blacked.
    ["Blacked", ["Vixen Media Group"], "BlackedRaw.SiteRip.2025.MegaPACK"],
    ["Tushy", ["Vixen Media Group"], "TushyRaw.SiteRip.2025.MegaPACK"],
    ["GloryHole", ["Dogfart Network"], "GloryholeSwallow.SiteRip.PART.15.2025.4k.2160p.MegaPACK"],
    ["Casting", ["BangBros"], "WoodmanCastingX.Full.SiteRip.PART.05.MegaPACK"],
    ["X-Art", ["Malibu Media"], "SexArt.SiteRip.FHD.PART.01.2012.MegaPACK"],
    ["Give Me Pink", ["Sapphix"], "sapphicerotica.com.Bianka.and.Kissy.HD.XXX.[SiteRip][GoldenPirates]"],
    ["Creepy PA", ["PORN+"], "YoungPorn.Net - 39 Pack (SiteRip)"],
    ["Goddess Alexa", [], "Goddess Alexandra MegaPACK"],
    // The written forms' near fits: a dropped `x` only when it is a word of its own, a short
    // name only standing alone, initials only of the Studio's own last words, a lead or `plus`
    // form only whole.
    ["HardX", ["Gamma Entertainment"], "Hard.Anal.Collection.2025.MegaPACK"],
    ["S Kyuu Shirouto", ["S級素人"], "Woodman's.Casting.S01.Pack"],
    ["Karups Hometown Amateurs", ["Karups"], "KarupsOW.SiteRip.2025.MegaPACK"],
    ["Naked Gym Girls", ["David Nudes World"], "David-NudesGallery.2025.Pack"],
    ["Facials Galore", ["PORN+"], "PornPlusVR.SiteRip.2025.MegaPACK"],
  ];
  for (const [studio, aliases, pack] of cases) {
    it(`${pack} for ${studio}`, () => assert.equal(dayAlone(scene(studio, aliases), pack), null));
  }
});

describe("a Scene StashDB dates by year or month alone has no file of its day (#200)", () => {
  const coffee = (date: string): SceneFacts => ({ title: "Morning Coffee", date, studio: "Example Studio", performers: ["Jane Roe"] });
  const list = (...paths: string[]): ReleaseFile[] => paths.map((path, index) => ({ index, path, size: 1e9 }));
  // Another Performer's Scene of the Studio, that year.
  const OTHER = list("ExampleStudio.00.11.20.Mary.Major.Evening.Tea.mp4");
  // A Studio's Pack named by its files' days, one of them in 2000.
  const DAYS = list("ES-991110.mp4", "ES-001120.mp4", "ES-010105.mp4");
  const PACK = "ExampleStudio.SiteRip.MegaPACK";

  for (const date of ["2000", "2000-11"]) {
    it(`${date}: a file of that year with the Studio and another title is not the Scene's`, () => {
      assert.equal(packFileScore(coffee(date), OTHER[0]!.path), null);
      // As a Pack's file, for a Scene whose code has every file looked at.
      assert.equal(matchFile({ ...coffee(date), code: "ES-0042" }, OTHER), null);
    });
    it(`${date}: a Studio's Pack's only file of that year is not its only file of the day`, () => assert.equal(matchFile(coffee(date), DAYS, undefined, PACK), null));
  }
  it("a full date keeps both: the exact day with the Studio, and the Pack's only file of the day", () => {
    assert.equal(packFileScore(coffee("2000-11-20"), OTHER[0]!.path), 10);
    assert.equal(matchFile(coffee("2000-11-20"), OTHER)?.path, "ExampleStudio.00.11.20.Mary.Major.Evening.Tea.mp4");
    assert.equal(matchFile(coffee("2000-11-20"), DAYS, undefined, PACK)?.path, "ES-001120.mp4");
  });
  it("a file of that year with the Scene's title is still found", () => {
    assert.equal(matchFile(coffee("2000"), list("ExampleStudio.00.11.20.Jane.Roe.Morning.Coffee.mp4", ...OTHER.map((f) => f.path)))?.path, "ExampleStudio.00.11.20.Jane.Roe.Morning.Coffee.mp4");
  });
});

describe("a product code in a Pack's files (#204)", () => {
  const scene = (code: string): SceneFacts => ({ title: "Harbour Lights", studio: "Quayside", date: "2026-12-01", performers: ["Demo Person"], code });
  const files = (...names: string[]) => names.map((n) => `Collection/${n}.mp4`);

  it("gives the whole title its numbered files, as its lettered and disc ones", () => {
    for (const path of files("QXZV-123-01", "QXZV-123-02", "QXZV-123-A", "QXZV-123-CD1")) assert.equal(packFileScore(scene("QXZV-123"), path), 16, path);
    assert.equal(packFileScore(scene("QXZV-123"), files("QXZV-124-01")[0]!), null);
  });

  it("gives a title that is a part only that part's file", () => {
    assert.equal(packFileScore(scene("QXZV123-02"), files("QXZV-123-02")[0]!), 16);
    for (const path of files("QXZV-123-01", "QXZV-123", "QXZV-123-A")) assert.equal(packFileScore(scene("QXZV123-02"), path), null, path);
  });
});

describe("the language model's pack question", () => {
  const PACK = "GloryholeSwallow.SiteRip.PART.15.2025.4k.2160p.MegaPACK";
  const facts = scene("Gloryhole Swallow", ["GloryholeSwallow"]);
  // A long Pack: the model is shown a shortlist, the rule's candidates first.
  const long: ReleaseFile[] = [
    ...Array.from({ length: 300 }, (_, i) => `GH-24${String(1 + (i % 12)).padStart(2, "0")}${String(1 + (i % 28)).padStart(2, "0")}_${i}_4k.mp4`),
    "GH-250124_4k.mp4",
  ].map((path, index) => ({ index, path, size: 1e9 }));

  it("names the Pack", () => {
    const content = tiebreakRequest(facts, FILES, 1000, true, PACK).messages[1]!.content;
    assert.match(content, new RegExp(`\\nPack: ${PACK.replace(/\./g, "\\.")}\\n`));
    assert.doesNotMatch(tiebreakRequest(facts, FILES).messages[1]!.content, /Pack:/, "no line for a Pack of no known name");
  });

  it("reads the Pack as the rule does: a Studio's Pack's only file of the day is a candidate", () => {
    assert.equal(shortlist(facts, long, PACK)[0]!.path, "GH-250124_4k.mp4");
    assert.deepEqual(ruleView(facts, long, PACK).candidates.map((f) => f.path), ["GH-250124_4k.mp4"]);
    assert.deepEqual(ruleView(facts, long).candidates, [], "without the Pack's name, the day alone is nothing");
  });
});
