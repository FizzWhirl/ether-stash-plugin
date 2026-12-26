// Rule (f) against the labelled release names it was measured on, and the cases behind each part
// of the rule (docs/research/release-matching.md).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { performerNames, sceneFacts, studioAliases } from "../src/matching/facts.ts";
import {
  beforeTechTail,
  codeMatches,
  dateNear,
  endsInTitleStart,
  hasDate,
  numbersAgree,
  ownOtherTitle,
  releaseMatchesScene,
  releaseVerdict,
  ruleF,
  studioMatches,
  titleMatches,
  titleStrongly,
  withoutOtherScenes,
  type SceneFacts,
} from "../src/matching/rule-f.ts";
import type { StashScene } from "../src/stashdb/client.ts";

interface Row {
  name: string;
  studio: string | null;
  date: string | null;
  torrent: string;
  performers?: string[] | null;
}

const rows = (JSON.parse(
  await readFile(new URL("./fixtures/release-names-2026-11-18.json", import.meta.url), "utf8"),
) as Row[]).filter((r) => r.studio && r.date);

const facts = (r: Row): SceneFacts => ({ title: r.name, studio: r.studio, date: r.date, performers: r.performers ?? [] });
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

describe("rule (f) on the 358 labelled release names", () => {
  it("scores exactly as measured: 317 found (88.5%), none matched to the wrong Scene", () => {
    assert.equal(rows.length, 358);
    const found = rows.filter((r) => ruleF(facts(r), r.torrent)).length;
    // Scored as `score-release-matching.py` does: a release matching another Scene of the
    // sample, with a different title, is a wrong match.
    const wrong: string[] = [];
    for (const r of rows) {
      for (const o of rows) {
        if (o === r || o.torrent === r.torrent || squash(o.name) === squash(r.name)) continue;
        if (ruleF(facts(o), r.torrent)) wrong.push(`${r.torrent} -> ${o.name}`);
      }
    }
    assert.equal(found, 317);
    assert.equal(Math.round((1000 * found) / rows.length) / 10, 88.5);
    assert.deepEqual(wrong, []);
  });
});

describe("rule (f) with the Studio's other names (StashDB, recorded 2026-11-19)", () => {
  // Aliases and parent Studio for each Studio in the sample, looked up by exact name; 18 of
  // the 145 names were not found that way and get none.
  type StudioNames = { aliases: string[]; parent: { name: string; aliases: string[] } | null } | null;
  const names = async () =>
    JSON.parse(await readFile(new URL("./fixtures/stashdb-2026-11-19/studio-aliases.json", import.meta.url), "utf8")) as Record<string, StudioNames>;

  it("finds 2 more releases (319) through the parent Studio, and still none wrongly", async () => {
    const studios = await names();
    const withNames = (r: Row): SceneFacts => {
      const s = studios[r.studio!];
      return { ...facts(r), studioAliases: s ? [...s.aliases, ...(s.parent ? [s.parent.name, ...s.parent.aliases] : [])] : [] };
    };
    const found = rows.filter((r) => ruleF(withNames(r), r.torrent));
    let wrong = 0;
    for (const r of rows) {
      for (const o of rows) {
        if (o === r || o.torrent === r.torrent || squash(o.name) === squash(r.name)) continue;
        if (ruleF(withNames(o), r.torrent)) wrong++;
      }
    }
    assert.equal(found.length, 319);
    assert.equal(wrong, 0);
    const gained = found.filter((r) => !ruleF(facts(r), r.torrent)).map((r) => r.studio);
    assert.deepEqual(gained.sort(), ["Private Stars", "Transsexual Angel"]);
  });
});

describe("the complete rule: other Studio and performer names, and scene codes (StashDB, recorded 2026-11-19/20)", () => {
  /** Each row's facts with StashDB's other Studio and performer names and its code (recorded 2026-11-19/20). */
  async function completeFacts() {
    type StudioNames = { aliases: string[]; parent: { name: string; aliases: string[] } | null } | null;
    const fixture = async (name: string) => JSON.parse(await readFile(new URL(`./fixtures/stashdb-2026-11-19/${name}`, import.meta.url), "utf8"));
    const studios = (await fixture("studio-aliases.json")) as Record<string, StudioNames>;
    // Each Scene's StashDB code, found by title (or by the code in its title); null when not found.
    const codes = (await fixture("scene-codes.json")) as Record<string, { code: string | null } | null>;
    // Each found Scene's performers on StashDB: name, performing-as name and aliases.
    type Credit = { name: string; as: string | null; aliases: string[] };
    const credits = (await fixture("performer-names.json")) as Record<string, Credit[] | null>;
    const key = (r: Row) => `${r.name}|${r.studio}|${r.date!.slice(0, 10)}`;
    const otherNames = (r: Row) =>
      (credits[key(r)] ?? []).flatMap((c) => [...(c.as ? [c.as] : []), ...c.aliases.filter((a) => a.trim().split(/\s+/).length >= 2)]);
    const full = (r: Row, withPerformerNames = true): SceneFacts => {
      const s = studios[r.studio!];
      return {
        ...facts(r),
        performers: [...(r.performers ?? []), ...(withPerformerNames ? otherNames(r) : [])],
        studioAliases: s ? [...s.aliases, ...(s.parent ? [s.parent.name, ...s.parent.aliases] : [])] : [],
        code: codes[key(r)]?.code ?? null,
      };
    };
    return full;
  }
  /** The rows a rule finds, and the names it gives another Scene of the sample. */
  const scoreOn = (full: (r: Row, withPerformerNames?: boolean) => SceneFacts, matches: (f: SceneFacts, name: string) => boolean) => {
    const found = rows.filter((r) => matches(full(r), r.torrent));
    const wrong: string[] = [];
    for (const r of rows) {
      for (const o of rows) {
        if (o === r || o.torrent === r.torrent || squash(o.name) === squash(r.name)) continue;
        if (matches(full(o), r.torrent)) wrong.push(`${r.torrent} -> ${o.name}`);
      }
    }
    return { found, wrong };
  };
  /** The complete rule as measured 2026-11-20: the scene code, then rule (f)'s three steps. */
  const measured = (f: SceneFacts, name: string) => codeMatches(f, name) || ruleF(f, name);

  it("finds 327 (91.3%): 3 more through scene codes, 5 through performers' other names, and still none wrongly", async () => {
    const full = await completeFacts();
    const { found, wrong } = scoreOn(full, measured);
    const releaseMatchesScene = measured;
    assert.equal(found.length, 327);
    assert.equal(Math.round((1000 * found.length) / rows.length) / 10, 91.3);
    assert.deepEqual(wrong, []);
    const byCode = found.filter((r) => !ruleF(full(r), r.torrent)).map((r) => /\b[A-Z]{2,6}-\d{3,5}\b/.exec(r.torrent)?.[0]);
    assert.deepEqual(byCode.sort(), ["EBOD-723", "FSDSS-003", "MIDE-709"]);
    const byName = found.filter((r) => !releaseMatchesScene(full(r, false), r.torrent)).map((r) => r.studio);
    assert.deepEqual(byName.sort(), ["Deeper", "Hegre", "Jacquie et Michel", "Net Girl", "Premium Bukkake"]);
    assert.equal(found.filter((r) => releaseMatchesScene(full(r, false), r.torrent)).length, 322, "without them, as before");
  });

  it("refined 2026-11-21: finds 328, still none wrongly; two compilations gained, one label lost that names another Scene", async () => {
    // docs/research/release-matching.md, "Many more names". The Studio, date and a strong title now
    // stand without a performer (both gains have none on StashDB). The one lost is a release the
    // addon labelled `Denim Rebel 2` whose name carries another title, `Power Cycle 2`, two days off
    // at MetArt X: a different Scene, now refused (`ownOtherTitle`).
    const full = await completeFacts();
    const { found, wrong } = scoreOn(full, releaseMatchesScene);
    assert.equal(found.length, 328);
    assert.deepEqual(wrong, []);
    const before = new Set(scoreOn(full, measured).found);
    assert.deepEqual(found.filter((r) => !before.has(r)).map((r) => r.name).sort(), ["Best Big Tits Adventures Vol.1", "Hegre Female Orgasm Cumpilation"]);
    assert.deepEqual([...before].filter((r) => !found.includes(r)).map((r) => r.torrent), ["MetArt 26 11 17 Lucy Dumas Power Cycle 2 XXX 2160p MP4-WRB [XC]"]);
  });
});

describe("the scene-code shortcut", () => {
  const jav: SceneFacts = { title: "Hot Springs Vacation", studio: "Faleno", date: "2020-03-12", performers: ["Suzume Mino"], code: "FSDSS-017" };

  it("matches a release that carries the code, however it is written, with nothing else in common", () => {
    assert.ok(releaseMatchesScene(jav, "+++ [FHD] FSDSS-017 goddess of cuckold hot spring trip, Haruno Sparrow"));
    assert.ok(codeMatches(jav, "fsdss 017 1080p"));
    assert.ok(codeMatches(jav, "[FSDSS017] 1080p"));
  });

  it("does not match a neighbouring code", () => {
    assert.ok(!codeMatches(jav, "[FHD] FSDSS-0170 x"));
    assert.ok(!codeMatches(jav, "[FHD] FSDSS-018 x"));
    assert.ok(!codeMatches(jav, "[FHD] XFSDSS-017 x"));
  });

  it("reads a code from the start of the title when StashDB's code field is empty", () => {
    const scene: SceneFacts = { ...jav, title: "MIDE-709: (It's 1 in the Morning) She Missed Her Last Train", code: null };
    assert.ok(codeMatches(scene, "+++ [FHD] MIDE-709 【midnight 25 times】last train missed"));
  });

  const titled = (title: string, code: string | null = null): SceneFacts => ({ ...jav, title, code });

  it("finds a code padded with other zeros than the release's, and no other number", () => {
    for (const code of ["QXZV-751", "QXZV-00751"]) {
      for (const name of ["QXZV-0751 x", "[FHD] QXZV-00751 x", "qxzv00751.mp4", "QXZV 751 x"]) assert.ok(codeMatches(titled("Harbour Lights", code), name), `${code}: ${name}`);
      for (const name of ["QXZV-7510 x", "QXZV-1751 x", "QXZV-0075 x", "AQXZV-0751 x", "QXZV-0751p x"]) assert.ok(!codeMatches(titled("Harbour Lights", code), name), `${code}: ${name}`);
    }
    assert.ok(!codeMatches(titled("Harbour Lights", "QXZV-012"), "QXZV 12 x"), "two digits are no product number");
  });

  it("holds a part and the whole apart, both ways", () => {
    const whole = titled("QXZV-751: Harbour Lights");
    const part = titled("QXZV751-06: Harbour Lights");
    for (const name of ["QXZV-751-06 x", "[FHD] QXZV751-06 1080p", "QXZV-00751-06.mp4"]) {
      assert.ok(codeMatches(part, name), name);
      assert.ok(!codeMatches(whole, name), name);
    }
    for (const name of ["QXZV-751 x", "QXZV-751-C x", "QXZV-751-2.mp4", "QXZV-751 06 05 10 x", "QXZV-751-26-05-10 x", "QXZV-751-26.05.2010 x"]) {
      assert.ok(codeMatches(whole, name), name);
      assert.ok(!codeMatches(part, name), name);
    }
    assert.ok(!codeMatches(part, "QXZV-751-05 x"), "another part");
  });

  it("holds a lettered code and the one without the letters apart", () => {
    const remaster = titled("Qxzv-633Ai: Harbour Lights");
    assert.ok(codeMatches(remaster, "[FHD] QXZV-633AI x"));
    assert.ok(!codeMatches(remaster, "QXZV-633 x"));
    assert.ok(!codeMatches(remaster, "QXZV-633 Ai Kawa x"), "a name is not the letters");
    assert.ok(!codeMatches(titled("QXZV-633: Harbour Lights"), "QXZV-633AI x"));
    assert.ok(codeMatches(titled("QXZV-104A: Harbour Lights"), "QXZV-104A x"));
    assert.ok(!codeMatches(titled("QXZV-104A: Harbour Lights"), "QXZV-104B x"));
  });

  it("joins a number split with a dash only as ThePornDB's code, never StashDB's", () => {
    const split = titled("QXZV-012-02: Harbour Lights", "QXZV-1202"); // the code as `productCode` reads it
    assert.ok(codeMatches(split, "QXZV-1202 x"));
    assert.ok(!codeMatches(split, "QXZV-012 x"));
    assert.ok(!codeMatches(split, "QXZV-012-02 x"), "in a release name, a part of 012");
    for (const scene of [titled("Red Harbour", "QX-01-005"), titled("Red Harbour", "QXZV-012-02"), titled("QXZV-012-02: Red Harbour")]) {
      const code = scene.code ?? "QXZV-012-02";
      assert.ok(codeMatches(scene, `${code} x`), code);
      assert.ok(codeMatches(scene, `${code.replaceAll("-", ".")}.x`), code);
      for (const joined of ["QX-1005 x", "QX-01005 x", "QXZV-1202 x", "QXZV-01202 x"]) assert.ok(!codeMatches(scene, joined), `${code}: ${joined}`);
    }
  });

  it("gives a release name with AI set apart to the plain title and to the AI one, and a joined AI to the AI one alone", () => {
    const whole = titled("QXZV-633: Harbour Lights");
    const remaster = titled("Qxzv-633Ai: Harbour Lights");
    for (const name of ["QXZV-633 AI Upscaled 4K", "QXZV-633 AI Enhanced", "QXZV-633 AI KAWA x", "[FHD] QXZV-633-AI", "QXZV-00633_AI.mp4"]) {
      assert.ok(codeMatches(whole, name), name);
      assert.ok(codeMatches(remaster, name), name);
    }
    for (const name of ["QXZV-633AI x", "[FHD] qxzv-00633ai.mp4"]) {
      assert.ok(!codeMatches(whole, name), name);
      assert.ok(codeMatches(remaster, name), name);
    }
    for (const name of ["QXZV-633 Ai Kawa x", "QXZV-633 AIM x", "QXZV-633-A x"]) {
      assert.ok(codeMatches(whole, name), name);
      assert.ok(!codeMatches(remaster, name), name);
    }
  });

  it("trusts only codes with letters and digits, at least 5 characters", () => {
    const studioId = (code: string) => ({ ...jav, code });
    assert.ok(!codeMatches(studioId("1012"), "CathysCraving 26 05 10 Scene 1012 Leila"), "a bare number");
    assert.ok(!codeMatches(studioId("11528706"), "BrazzersExxtra 11528706"), "a studio's numeric id");
    assert.ok(!codeMatches(studioId("A-12"), "A-12 x"), "too short");
    assert.ok(!codeMatches(studioId("anna-l-the-making-of"), "Hegre Anna L The Making Of"), "a slug has no digits");
  });
});

describe("rule (f)'s input from a StashDB Scene", () => {
  const scene = (studio: StashScene["studio"]): StashScene => ({
    id: "x", title: "A Title", details: null, release_date: "2026-11-17", production_date: null, duration: null, code: null,
    director: null, deleted: false, created: "", updated: "", urls: [], tags: [], images: [], studio,
    performers: [{ as: null, performer: { id: "p", name: "Nomi Carter", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
  });

  it("names a Studio named after its parent by its sister Studios too", () => {
    const s = scene({ id: "i", name: "Vixen Media Group - Intimates", aliases: [], parent: { id: "g", name: "Vixen Media Group", aliases: [], sisters: ["Blacked", "Vixen"] } });
    assert.deepEqual(studioAliases(s), ["Vixen Media Group", "Blacked", "Vixen"]);
    assert.ok(releaseMatchesScene({ ...sceneFacts(s), title: "Get Steamy with Nomi", date: "2026-11-17" }, "Vixen.26.11.17.Nomi.Carter.Intimates.Series.XXX.1080p"));
  });

  it("names the Studio by its aliases, its parent and the parent's aliases, without repeats", () => {
    const s = scene({ id: "s", name: "Transsexual Angel", aliases: ["TS Angel"], parent: { id: "p", name: "Evil Angel", aliases: ["EvilAngel", "TS Angel"] } });
    assert.deepEqual(studioAliases(s), ["TS Angel", "Evil Angel", "EvilAngel"]);
    const f = sceneFacts(s);
    assert.equal(f.studio, "Transsexual Angel");
    assert.deepEqual(f.performers, ["Nomi Carter"]);
    assert.equal(f.date, "2026-11-17");
    assert.equal(f.code, null);
  });

  it("names performers by their StashDB name, performing-as name and aliases of two or more words", () => {
    const s = scene(null);
    s.performers = [
      { as: "Anna L", performer: { id: "1", name: "Anna Ralphs", disambiguation: null, gender: null, deleted: false, merged_into_id: null, aliases: ["Anna", "Anna Rose", "anna ralphs"] } },
      { as: null, performer: { id: "2", name: "Danny", disambiguation: null, gender: null, deleted: false, merged_into_id: null } },
    ];
    // Single-word aliases ("Anna") are left out, and repeats ignore case.
    assert.deepEqual(performerNames(s), ["Anna Ralphs", "Anna L", "Anna Rose", "Danny"]);
    assert.deepEqual(sceneFacts(s).performers, performerNames(s));
  });

  it("copes with no Studio, and with responses recorded before aliases were asked for", () => {
    assert.deepEqual(studioAliases(scene(null)), []);
    assert.deepEqual(studioAliases(scene({ id: "s", name: "Vixen", parent: null })), []);
  });
});

const nomi: SceneFacts = {
  title: "Corrupting Abstinence",
  studio: "Brazzers Exxtra",
  date: "2026-11-17",
  performers: ["Nomi Carter"],
};

describe("each part of rule (f)", () => {
  it("matches a dated release with Studio, date and Performer", () => {
    assert.ok(releaseMatchesScene(nomi, "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 1080p HEVC x265"));
  });

  it("needs a Performer's full name", () => {
    assert.ok(!ruleF(nomi, "BrazzersExxtra 26 11 17 Corrupting Abstinence XXX 1080p"));
    assert.ok(!ruleF(nomi, "BrazzersExxtra 26 11 17 Nomi Corrupting Abstinence XXX 1080p"));
    assert.ok(!releaseMatchesScene(nomi, "BrazzersExxtra 26 11 17 Nomi XXX 1080p"));
    assert.ok(!releaseMatchesScene(nomi, "Corrupting Abstinence XXX 1080p"));
  });

  it("allows a date that drifts by up to two days, not three", () => {
    assert.ok(dateNear("2026-11-18", "Hegre 26 11 17 Something"));
    assert.ok(dateNear("2026-11-19", "Hegre 26 11 17 Something"));
    assert.ok(!dateNear("2026-11-20", "Hegre 26 11 17 Something"));
    assert.ok(dateNear("2026-01-01", "Site 25 12 31 x"), "across a year boundary");
    assert.ok(dateNear("2026-11-17", "Site 17.11.2026 x"), "day-first, four-digit year");
  });

  it("does not take Studio and date alone as an identity (same Studio, same day is common)", () => {
    const other: SceneFacts = { ...nomi, title: "Something Else Entirely", performers: ["Someone Else"] };
    assert.ok(!releaseMatchesScene(other, "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 1080p"));
  });

  it("matches a release with no date by its title", () => {
    assert.ok(releaseMatchesScene(nomi, "Nomi Carter - Corrupting Abstinence [MP4-2160p]"));
    assert.ok(!releaseMatchesScene(nomi, "Nomi Carter - Another Night [MP4-2160p]"));
  });

  it("does not count performer names as title words", () => {
    // Every Scene of this Performer would otherwise match on the name alone.
    const scene: SceneFacts = { title: "Chloe Amour DP Threesome", studio: "X", date: "2026-01-01", performers: ["Chloe Amour"] };
    assert.ok(!titleMatches(scene, "Chloe Amour - Solo Evening [1080p]"));
    assert.ok(titleMatches(scene, "Chloe Amour - Threesome [1080p]"));
  });

  it("refuses a dated release when the Scene's date is unknown", () => {
    assert.ok(!releaseMatchesScene({ ...nomi, date: null }, "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence"));
  });

  it("reads Studio variants: a domain suffix, and a ManyVids creator", () => {
    assert.ok(studioMatches({ ...nomi, studio: "Nubiles.net" }, "Nubiles 26 11 17 x"));
    assert.ok(studioMatches({ ...nomi, studio: "MetArt X" }, "MetArt 26 11 17 x"));
    assert.ok(studioMatches({ ...nomi, studio: "ManyVids: Somebody" }, "ManyVids 26 11 17 x"));
    // Any `Platform: Creator`, not ManyVids alone; a name too short before the colon stays whole.
    assert.ok(studioMatches({ ...nomi, studio: "FansDB: Somebody (onlyfans)" }, "FansDB 26 11 17 x"));
    assert.ok(studioMatches({ ...nomi, studio: "Family Strokes: The Series" }, "FamilyStrokes 26 11 17 x"));
    assert.ok(!studioMatches({ ...nomi, studio: "V:one VR" }, "Vixen 26 11 17 x"));
    assert.ok(!studioMatches({ ...nomi, studio: "Up: Close" }, "Upskirt 26 11 17 x"));
    assert.ok(studioMatches({ ...nomi, studio: "ManyVids:Somebody" }, "ManyVids 26 11 17 x"));
    // Each cut only while four letters are left: the bracket goes, the short name before the colon stays.
    assert.ok(studioMatches({ ...nomi, studio: "Up: Close (Network)" }, "UpClose 26 11 17 x"));
    assert.ok(!studioMatches({ ...nomi, studio: "Vixen" }, "Tushy 26 11 17 x"));
  });

  it("reads a Studio name without StashDB's bracketed tail", () => {
    // `Adult Time (Network)` cut to ten letters was `adulttimen`, which no release name holds.
    const scene: SceneFacts = { ...nomi, studio: "Lady Lazarus", studioAliases: ["Adult Time (Network)"] };
    assert.ok(studioMatches(scene, "AdultTime.23.05.05.Vivian.Taylor.XXX.1080p"));
    assert.ok(studioMatches({ ...nomi, studio: "Insex (1997-2005)" }, "Insex.03.05.05.Somebody.XXX"));
    assert.ok(studioMatches({ ...nomi, studio: "Girlsway (Network)" }, "Girlsway.23.05.05.x"));
    // Too short to stand alone once the tail is gone: `Wow (Network)` stays as it was.
    assert.ok(!studioMatches({ ...nomi, studio: "Wow (Network)" }, "Somebody.Wows.Them.23.05.05"));
  });

  // Measured 2026-11-28 on 168 Scenes with unusual Studio names (test/fixtures/studio-naming-harvest-2026-11-28.json).
  describe("Studio names release names do not follow", () => {
    // Its sister Studios come with the Scene from StashDB (`studioAliases`, facts.ts).
    const intimates: SceneFacts = { title: "Get Steamy with Freya", studio: "Vixen Media Group - Intimates", date: "2021-02-18", performers: ["Freya Mayer"], studioAliases: ["Vixen Media Group", "Blacked", "Deeper", "Tushy", "Vixen"] };

    it("takes the Scene of a Studio named after its parent under its sister Studios' names", () => {
      assert.ok(releaseMatchesScene(intimates, "Vixen.21.02.18.Freya.Mayer.Intimates.Series.XXX.1080p.MP4-NBQ"));
      assert.ok(releaseMatchesScene({ ...intimates, title: "Cosplay with Maitland", date: "2020-05-09", performers: ["Maitland Ward"] }, "Deeper.20.05.09.Maitland.Ward.Intimates.Series.XXX.XviD-iPT.Team"));
      // Another network's release of her the same day is still refused.
      assert.ok(!releaseMatchesScene(intimates, "EvilAngel.21.02.18.Freya.Mayer.XXX.1080p"));
    });

    it("reads a compilation Studio without the word", () => {
      const scene: SceneFacts = { title: "Redheads And Cuckolds Compilation", studio: "DFXtra Compilations", date: "2025-10-28", performers: ["Reese Robbins", "Lauren Phillips"], studioAliases: ["Dogfart Network"] };
      assert.ok(releaseMatchesScene(scene, "DFXtraOriginals.25.10.28.Redheads.And.Cuckolds.Compilation.XXX.480p.MP4-XXX"));
      assert.ok(studioMatches({ ...scene, studio: "Kink Compilations", studioAliases: [] }, "Kink.10.07.06.x"));
    });

    it("takes a compilation named by Studio and day alone", () => {
      const dp: SceneFacts = { title: "DP's And Creampies", studio: "DFXtra Compilations", date: "2025-07-24", performers: ["Bree Haze"], studioAliases: ["Dogfart Network"] };
      assert.ok(releaseMatchesScene(dp, "DFXtraOriginals.25.07.24.Compilation.XXX.1080p.MP4-WRB"));
      const selects: SceneFacts = { title: "Best Of Flexible Girls", studio: "TeamSkeet Selects", date: "2024-02-28", performers: ["Somebody Else"], studioAliases: ["TeamSkeet"] };
      assert.ok(releaseMatchesScene(selects, "TeamSkeetSelects.24.02.28.Compilation.XXX.1080p.HEVC.x265.PRT[XvX]"));
      // Not another day, not a Scene that is no compilation, not through the parent alone.
      assert.ok(!releaseMatchesScene(selects, "TeamSkeetSelects.24.02.27.Compilation.XXX.1080p"));
      assert.ok(!releaseMatchesScene({ ...selects, studio: "TeamSkeet Labs", title: "Creepy Encounter" }, "TeamSkeetLabs.24.02.28.Compilation.XXX.1080p"));
      assert.ok(!releaseMatchesScene({ ...selects, studio: "Sis Loves Me", title: "Best Of Sisters Compilation" }, "TeamSkeetSelects.24.02.28.Compilation.XXX.1080p"));
      // A Studio of nothing but compilations, led by its whole name: whatever the title.
      assert.ok(releaseMatchesScene({ ...selects, title: "Sapphic Mylfs", date: "2021-07-25" }, "TeamSkeetSelects.21.07.25.Sapphic.MILFs.XXX.1080p.MP4-WRB"));
      assert.ok(releaseMatchesScene({ ...selects, title: "Ebony Teens Compilation", date: "2021-11-03" }, "TeamSkeetSelects.21.11.03.Ebony.Teens.Compilation.XXX.XviD-iPT.Team"));
      // Not when the name is led by a longer or other Studio word, or on another day.
      assert.ok(!releaseMatchesScene({ ...selects, studio: "DFXtra Compilations", title: "DP's And Creampies", date: "2025-07-24" }, "DFXtraOriginals.25.07.24.Some.Regular.Scene.XXX.1080p"));
      assert.ok(!releaseMatchesScene({ ...selects, title: "Sapphic Mylfs", date: "2021-07-25" }, "TeamSkeetSelects.21.07.26.Sapphic.MILFs.XXX.1080p"));
      // A compilation at a Studio with other Scenes: the title must match, tag words and all.
      const vr: SceneFacts = { title: "The Best Anal Compilation", studio: "VR Bangers", date: "2021-08-04", performers: ["Leda Lotharia"], studioAliases: [] };
      assert.ok(releaseMatchesScene(vr, "VRBangers.21.08.04.The.Best.Anal.Compilation.XXX.VR180.3072p.MP4-VACCiNE"));
      assert.ok(releaseMatchesScene({ ...vr, title: "2021 Facial Compilation", studio: "Aussie Fellatio Queens", date: "2022-01-02" }, "AussieFellatioQueens.22.01.02.Facial.Compilation.2021.XXX.XviD-iPT.Team"));
      assert.ok(!releaseMatchesScene(vr, "VRBangers.21.08.04.Somebody.Else.Entirely.XXX.VR180"));
      // Review 2026-11-28: the Studio's whole word leads, at a word's edge; never a longer or other Studio's.
      assert.ok(!releaseMatchesScene(selects, "TeamSkeetStepSiblings.24.02.28.Compilation.XXX.1080p"));
      assert.ok(!releaseMatchesScene({ ...dp, studio: "Kink Compilations" }, "KinkyBites.25.07.24.Compilation.XXX"));
      assert.ok(!releaseMatchesScene({ ...dp, studio: "Kink Compilations" }, "TheUpperFloorKinkLive.25.07.24.Compilation.XXX"));
      // A bracketed tail does not hide a compilation Studio; a plural title counts.
      assert.ok(releaseMatchesScene({ ...selects, studio: "MYLF Selects (Network)", title: "Anything" }, "MylfSelects.24.02.28.Something.Else.XXX.1080p"));
      assert.ok(releaseMatchesScene({ ...vr, title: "Facial Compilations", date: "2024-02-28" }, "VRBangers.24.02.28.Compilation.XXX"));
      // By title: the release must say it is a compilation too, and its tech tail is no title.
      assert.ok(!releaseMatchesScene({ ...vr, title: "Best Of Leda Lotharia", date: "2024-02-28" }, "VRBangers.24.02.28.Best.Friends.Share.XXX"));
      assert.ok(!releaseMatchesScene({ ...vr, title: "Best Of Team Play", date: "2024-02-28" }, "VRBangers.24.02.28.Kelly.Smith.Play.XXX.XviD-iPT.Team"));
      // A day before 2000.
      assert.ok(releaseMatchesScene({ ...selects, date: "1999-05-05" }, "TeamSkeetSelects.99.05.05.Compilation.XXX"));
      // The year comes first in these names: 21 June 2022 is not 22 June 2021.
      assert.ok(!releaseMatchesScene({ ...selects, studio: "MYLF Selects", title: "Best December Babes", date: "2021-06-22" }, "MylfSelects.22.06.21.Compilation.XXX.XviD-iPT.Team"));
    });
  });

  it("tries the Studio's aliases too, when given", () => {
    const scene: SceneFacts = { ...nomi, studio: "Brazzers Exxtra", studioAliases: ["BZX"] };
    assert.ok(studioMatches(scene, "BZX 26 11 17 x"));
    assert.ok(!studioMatches({ ...scene, studioAliases: [] }, "BZX 26 11 17 x"));
  });

  it("ignores a Performer name with no letters or digits it can compare", () => {
    // The reference script would treat such a name as present in every release.
    assert.ok(!releaseMatchesScene({ ...nomi, performers: ["日本"] }, "Nomi - Corrupting Abstinence [1080p]"));
  });
});

describe("rule (f) refined (2026-11-21, measured on 13,410 names that 430 Scenes' searches returned)", () => {
  const scene = (title: string, studio: string, date: string, performers: string[]): SceneFacts => ({ title, studio, date, performers });

  it("reads a day-first date with a four-digit year as a date, and a WEBDL group's upload date as none", () => {
    const quest = scene("Amanda Clark's first and best ass fucking lesson", "First Anal Quest", "2018-02-27", ["Vincent", "Amanda Clarke"]);
    assert.ok(!ruleF(quest, "[FirstAnalQuest] Cute Amanda Clarke (27.02.2018)"), "rule (f) took it as undated and wanted the title");
    assert.ok(releaseMatchesScene(quest, "[FirstAnalQuest] Cute Amanda Clarke (27.02.2018)"));
    assert.ok(hasDate("x (15.06.2018)") && !hasDate("x 1080p"));
    const closing = scene("Always Be Closing", "Asians Exploited", "2022-11-26", ["Danny Mountain", "Vina Sky"]);
    assert.ok(releaseMatchesScene(closing, "27.02.2025 WEBDL Yurievij PornPlus Vina.Sky.Always.Be.Closing 2160p"));
  });

  it("never takes a pack for one Scene", () => {
    const eva = scene("Eva Part 2", "Tushy", "2017-06-15", ["Riley Reid"]);
    assert.ok(ruleF(eva, "Riley Reid PART 1 MegaPACK"), "rule (f) did: `part` was its one title word");
    assert.ok(!releaseMatchesScene(eva, "Riley Reid PART 1 MegaPACK"));
    assert.ok(!releaseMatchesScene(scene("Squirt For Me", "HardX", "2015-01-09", ["Riley Reid"]), "HardX.Squirt.for.Me.Riley.Reid.HD.720p-4 videos pack"));
  });

  it("never takes an extra (BTS, interview) for the Scene, nor the Scene for its extra", () => {
    const main = scene("Mommy Posing", "Mommy's Girl", "2015-10-12", ["Kendra Lust", "Riley Reid"]);
    const bts = scene("Mommy Posing: BTS Featurette", "Mommy's Girl", "2015-10-13", ["Kendra Lust", "Riley Reid"]);
    const release = "MommysGirl.15.10.12.Kendra.Lust.And.Riley.Reid.Mommy.Posing.XXX.1080p.MP4-KTR";
    assert.ok(releaseMatchesScene(main, release));
    assert.ok(ruleF(bts, release) && !releaseMatchesScene(bts, release));
  });

  it("guards an undated title match: no format word alone, nothing from the tech tail, most of the name the title's, numbers agreeing", () => {
    const solo = scene("Riley Reid Solo", "Cherry Spot", "2014-03-11", ["Riley Reid"]);
    assert.ok(ruleF(solo, "[OnlyFans] Riley Reid Office Solo (2026)[720p][x264][xFans].mp4"));
    assert.ok(!releaseMatchesScene(solo, "[OnlyFans] Riley Reid Office Solo (2026)[720p][x264][xFans].mp4"));
    const team = scene("Team Riley Reid", "Manojob", "2012-05-03", ["Riley Reid"]);
    assert.ok(ruleF(team, "The.Gangbang.Of.Riley.Reid.XXX.iNTERNAL.XviD-iPT.Team-Pornfuscated"), "`Team` of `iPT.Team`");
    assert.ok(!releaseMatchesScene(team, "The.Gangbang.Of.Riley.Reid.XXX.iNTERNAL.XviD-iPT.Team-Pornfuscated"));
    const mix = scene("Perfect Mix!", "Facial Fest", "2011-03-22", ["Riley Reid"]);
    assert.ok(!releaseMatchesScene(mix, "IntimatePOV.2023.Riley.Reid.A.Perfect.Morning.With.Riley.XXX.1080p.MP4-XXX[XC]"));
    const diary = scene("Mona_M's Video Diary 2.3", "I Feel Myself", "2022-11-26", ["Mona M"]);
    assert.ok(!releaseMatchesScene(diary, "05.11.2020-Ifeelmyself-mona s video diary 5 by Mona M"));
    const chloe = scene("Chloe Amour DP Threesome", "X", "2026-01-01", ["Chloe Amour"]);
    assert.ok(releaseMatchesScene(chloe, "Chloe Amour - Chloe Amour DP Threesome [MP4-2160p]"), "one title word, but the whole name is the title");
  });

  it("matches the Studio, a date within a day and a strong title without a performer", () => {
    const grinders = scene("Back Seat Grinders", "Money Talks", "2013-05-07", ["JMac", "Adriana Chechik", "Esmi Lee", "Elizabeth"]);
    assert.ok(releaseMatchesScene(grinders, "MoneyTalks.13.05.07.Andreana.Back.Seat.Grinders.XXX.1080p.x264-SEXORS"));
    assert.ok(!releaseMatchesScene(grinders, "MoneyTalks.13.05.09.Andreana.Back.Seat.Grinders.XXX.1080p.x264-SEXORS"), "two days off needs a performer");
    assert.ok(!releaseMatchesScene(grinders, "MoneyTalks.13.05.07.Andreana.Back.Seat.XXX.1080p"), "two of three title words is not strong");
    assert.ok(titleStrongly(grinders, "Back Seat Grinders") && !titleStrongly(grinders, "Back Seat"));
  });

  it("matches a performer, the Studio and a strong title at any date (a Scene StashDB dates otherwise)", () => {
    const oral = scene("Intense Oralists", "Sapphic Erotica", "2013-05-07", ["Iwia", "Yenny"]);
    assert.ok(releaseMatchesScene(oral, "SapphicErotica.13.10.22.Yenny.And.Iwia.Intense.Oralists.XXX.720p.MP4-KTR"));
    const face = scene("Riley Reid - Angel Face #2", "New Sensations", "2012-11-05", ["Riley Reid"]);
    assert.ok(!releaseMatchesScene(face, "NewSensations.11.11.10.Riley.Reid.Angel.Face.3.XXX"), "numbers disagree");
  });

  it("refuses a release two days off whose own title is another (a daily Studio's next Scene)", () => {
    const day = scene("Meet A New Day", "MetArt", "2020-02-23", ["Elin Flame"]);
    assert.ok(ruleF(day, "MetArtX.20.02.25.Elin.Flame.Study.Break.2.XXX.XviD-iPT.Team"));
    assert.ok(ownOtherTitle(day, "MetArtX.20.02.25.Elin.Flame.Study.Break.2.XXX.XviD-iPT.Team"));
    assert.ok(!releaseMatchesScene(day, "MetArtX.20.02.25.Elin.Flame.Study.Break.2.XXX.XviD-iPT.Team"));
    assert.ok(releaseMatchesScene(day, "MetArt.20.02.23.Elin.Flame.Study.Break.2.XXX"), "the exact day still stands");
    const gfe = scene("G.F.E.P.O.V.", "Mr. POV", "2012-08-27", ["Billy Watson", "Riley Reid"]);
    assert.ok(releaseMatchesScene(gfe, "MrPov.12.08.29.Riley.Reid.Gfe.Pov.XXX.1080p.MP4-KTR"), "the title without its dots");
  });

  it("matches a name cut off inside the title, with a performer and the Studio", () => {
    const candle = scene("Blow Out My Candle Baby!", "Real Slut Party", "2013-05-07", ["Jennifer Lynn", "Sasha Hall", "Erin Stone"]);
    assert.ok(endsInTitleStart(candle, "[RealSlutParty] Jennifer Lynn, Sasha Hall, Erin Stone (Blow Out"));
    assert.ok(releaseMatchesScene(candle, "[RealSlutParty] Jennifer Lynn, Sasha Hall, Erin Stone (Blow Out"));
    const nila = scene("Nila Mason & The Two Studs", "XL Girls", "2018-06-15", ["Steve Q", "Max Born", "Nila Mason"]);
    assert.ok(!endsInTitleStart(nila, "XLGirls Nila Mason - Take It Slow Easy With Nila Mason - Nila Ma"), "only the performer's name");
  });

  it("keeps a numbered title's number", () => {
    const facts = scene("Lesbian Love Stories #04 - Scene 2", "Lesbian Love Stories", "2014-11-07", ["Riley Reid"]);
    assert.ok(numbersAgree(facts, "Lesbian.Love.Stories.4.XXX.1080p") && !numbersAgree(facts, "Lesbian.Love.Stories.7.XXX.1080p"));
    assert.ok(numbersAgree(facts, "Lesbian.Love.Stories.XXX.1080p"), "a release without numbers says nothing");
    assert.equal(beforeTechTail("A.B.C.XXX.1080p.MP4-KTR"), "A.B.C");
    assert.equal(beforeTechTail("[720p] Big naturals -> Annita Dark"), "[720p] Big naturals -> Annita Dark");
  });
});

describe("DVD release names with no date and no performer (measured 2026-11-21, not adopted)", () => {
  // `RealityJunkies.Corrupt.Schoolgirls.16`: the distributor, the film and its volume. A rule taking
  // such a name on the Studio (or parent), a strong title and agreeing volume numbers found no
  // Scene among the harvest's 17,414 names; without the volume it took volumes 13–16 for StashDB's
  // `Corrupt Schoolgirls Scene 2` (2012, volume 1) and a Naughty America name for another
  // performer's Scene (docs/research/release-matching.md, "Search ideas from the naming study").
  const corrupt: SceneFacts = {
    title: "Corrupt Schoolgirls Scene 2",
    studio: "Reality Junkies",
    date: "2012-06-01",
    performers: ["Riley Reid", "Kris Slater"],
    studioAliases: ["Mile High Media"],
  };

  it("are not taken for a Scene whose title names no volume", () => {
    for (const n of ["RealityJunkies.Corrupt.Schoolgirls.16.XXX.720p.MP4-KTR", "RealityJunkies.Corrupt.Schoolgirls.14.XXX.1080p.MP4-KTR"]) {
      assert.equal(releaseMatchesScene(corrupt, n), false, n);
    }
  });
});

describe("month-first dates (random sample, 2026-11-22)", () => {
  const taxi: SceneFacts = {
    title: "Sexually Neglected Blonde Fucks Cabbie Instead Of Boyfriend",
    studio: "Fake Taxi",
    date: "2014-01-23",
    performers: ["Tanya Lixx", "John Bishop"],
  };
  it("reads `01-23-2014` as the Scene's day, with its Studio and performer", () => {
    assert.equal(releaseMatchesScene(taxi, "FakeTaxi 01-23-2014 - E093 Tanya Lixx"), true);
  });
  it("still refuses the same performer's Scene of another day", () => {
    assert.equal(releaseMatchesScene(taxi, "FakeTaxi 04-26-2015 - E224 Tanya Lixx"), false);
  });
});

describe("episode numbers (random sample, 2026-11-22)", () => {
  const bukkake: SceneFacts = { title: "Grace Harper - Bukkake 2", studio: "Bukkake Fest", date: "2024-06-30", performers: ["Grace Harper"] };
  it("reads `E02` as the title's 2", () => {
    assert.equal(releaseMatchesScene(bukkake, "BukkakeFest.E02.Grace.Harper.Bukkake.XXX.1080p.MP4-LEWD"), true);
  });
  it("refuses another episode", () => {
    assert.equal(releaseMatchesScene(bukkake, "BukkakeFest E19 Grace Harper Tyla Moore And Lola Marie Bukkake XXX 1080p"), false);
  });
});

// Seen on live 2026-11-29: FTV Girls put out three Scenes with one performer in a day, and each
// Scene matched all three's releases.
describe("another Scene of the same day, beside this Scene's own release", () => {
  const ftv: SceneFacts = { title: "Beautifully Flexible - Unique Spreads", studio: "FTV Girls", date: "2025-09-20", performers: ["Mia Malkova", "Jessica"], studioAliases: ["First Time Video"] };
  const name = (title: string, res = "2160p") => `FTVGirls.25.09.20.Jessica.aka.Mia.Malkova.${title}.REMASTERED.XXX.${res}.MP4-NBQ`;
  const kept = (scene: SceneFacts, names: string[]) => withoutOtherScenes(scene, names.map((title) => ({ title }))).map((r) => r.title);

  it("leaves out the day's other Scenes when one release carries the Scene's title", () => {
    const names = [name("Unique.Spreads"), name("More.Please"), name("Unique.Spreads", "1080p"), name("White.Princess")];
    assert.ok(names.every((n) => releaseMatchesScene(ftv, n)), "each Matches on its own: Studio, performer and day");
    assert.deepEqual(kept(ftv, names), [name("Unique.Spreads"), name("Unique.Spreads", "1080p")]);
  });

  it("leaves nothing out when no release carries a word of the title: titles often differ from StashDB's", () => {
    const names = [name("More.Please"), name("White.Princess")];
    assert.deepEqual(kept(ftv, names), names);
  });

  it("keeps the same release named without its title, a pack, and one the Scene's code names", () => {
    const vixen: SceneFacts = { title: "Tempted Part 2", studio: "Vixen", date: "2025-10-19", performers: [] };
    const both = ["Vixen.25.10.19.Ashley.Aixi.And.Joanna.Wei.Tempted.Part.2.XXX.1080p.MP4-P2P", "Vixen.25.10.19.Ashley.Aixi.And.Joanna.Wei.XXX.480p.MP4-XXX"];
    assert.deepEqual(kept(vixen, both), both, "words the titled release has too are not another title");
    const pack = [name("Unique.Spreads"), "Mia Malkova PART 2 MegaPACK"];
    assert.deepEqual(kept(ftv, pack), pack, "an undated name did not match by its day");
    const coded = [name("Unique.Spreads"), "FTVGirls.25.09.20.jessica-2424.More.Please.XXX.2160p.MP4-NBQ"];
    assert.deepEqual(kept({ ...ftv, code: "jessica-2424" }, coded), coded);
  });

  it("leaves out another Scene's release that carries the series name the titles share", () => {
    const names = [name("Beautifully.Flexible.Unique.Spreads"), name("Beautifully.Flexible.More.Please"), name("More.Please")];
    assert.deepEqual(kept(ftv, names), [name("Beautifully.Flexible.Unique.Spreads")]);
  });

  it("gives the same answer whatever order the releases came in", () => {
    const sweet: SceneFacts = { title: "Something Sweet", studio: "Vixen", date: "2025-10-19", performers: ["Ashley Aixi"] };
    const titled = "Vixen.25.10.19.Ashley.Aixi.And.Joanna.Wei.Something.Sweet.XXX.1080p.MP4-P2P";
    const untitled = "Vixen.25.10.19.Ashley.Aixi.And.Joanna.Wei.XXX.480p.MP4-XXX";
    const short = "Vixen.25.10.19.Ashley.Aixi.Something.Sweet.XXX.1080p.MP4-NBQ";
    for (const order of [[short, untitled, titled], [titled, untitled, short], [untitled, short, titled]]) {
      assert.deepEqual(kept(sweet, order).sort(), [short, titled, untitled].sort());
    }
  });

  it("keeps a release with one word of its own", () => {
    const names = [name("Unique.Spreads"), "FTVGirls.25.09.20.Jessica.aka.Mia.Malkova.Bonus.XXX.2160p.MP4-NBQ"];
    assert.deepEqual(kept(ftv, names), names);
  });
});

describe("four digits that are no year (live 2026-12-01: a Pack's days from 1160)", () => {
  const facts: SceneFacts = { title: "Garden Party", studio: "Studio", date: "2009-05-01", performers: ["Ashley B"] };

  it("make no date written year first: the release is read by its title", () => {
    assert.ok(!hasDate("Ashley.B.8426.12.05.Garden.Party.mp4"));
    assert.ok(ruleF(facts, "Ashley.B.8426.12.05.Garden.Party.mp4"));
    assert.ok(hasDate("Ashley.B.2009.05.01.Garden.Party.mp4"));
  });
});

describe("a release named as an image set (search harvest 2026-11-21: 3 of 4 Matched their Scene)", () => {
  const harvest: [SceneFacts, string][] = [
    [
      { title: "Perfect pussy", studio: "Watch4Beauty", date: "2013-05-07", performers: ["Clover", "Princess Clover"] },
      "Watch4Beauty.com_13.05.07.Clover.Perfect.Pussy.XXX.IMAGESET-PAYiSO",
    ],
    [
      { title: "Slim Beauty", studio: "Nubiles.net", date: "2013-05-07", performers: ["Kamilla"], code: "19219" },
      "Nubiles.net_13.05.06.Kamilla.Slim.Beauty.XXX.IMAGESET-FuGLi",
    ],
    [
      { title: "Older Friend Visit", studio: "18 Years Old", date: "2012-05-04", performers: ["Eric John", "Riley Reid"] },
      "18YearsOld.com 12.05.04.Riley.Reid.Older.Friend.Visit.XXX.iMAGESET-P4L",
    ],
  ];

  it("never Matches its Scene, though it names the Studio, the date, the Performer and the title", () => {
    for (const [scene, name] of harvest) assert.ok(!releaseMatchesScene(scene, name), name);
  });

  const scene: SceneFacts = { title: "Garden Party", studio: "Brazzers", date: "2020-03-04", performers: ["Ashley B"] };

  it("is refused however the set-word is split or joined", () => {
    assert.ok(releaseMatchesScene(scene, "Brazzers.20.03.04.Ashley.B.Garden.Party.XXX.1080p.MP4-GRP"), "the same name without it Matches");
    for (const word of ["IMG_SET", "Photo.Sets", "picset", "Image Set", "photosets", "Image__Set", "Photo - Set"]) {
      const name = `Brazzers.20.03.04.Ashley.B.Garden.Party.XXX.${word}-GRP`;
      assert.ok(!releaseMatchesScene(scene, name), name);
    }
  });

  it("leaves a title that says photos or image without set: it still Matches", () => {
    const photos: SceneFacts = { title: "Taking Photos With A Dildo", studio: "Brazzers", date: "2020-03-04", performers: ["Ashley B"] };
    const mirror: SceneFacts = { title: "Mirror Image", studio: "Brazzers", date: "2020-03-04", performers: ["Ashley B"] };
    assert.ok(releaseMatchesScene(photos, "Brazzers.20.03.04.Ashley.B.Taking.Photos.With.A.Dildo.XXX.1080p.MP4-GRP"));
    assert.ok(releaseMatchesScene(mirror, "Brazzers.20.03.04.Ashley.B.Mirror.Image.XXX.1080p.MP4-GRP"));
    for (const title of ["Sunset", "Upset", "Photosynthesis", "Image Setter"]) {
      const titled: SceneFacts = { ...photos, title };
      const name = `Brazzers.20.03.04.Ashley.B.${title.replace(/ /g, ".")}.XXX.1080p.MP4-GRP`;
      assert.ok(releaseMatchesScene(titled, name), name);
    }
  });
});

describe("the Match rule's verdict and why (docs/refusal-reasons/)", () => {
  const scene: SceneFacts = { title: "Garden Party", studio: "Brazzers", date: "2020-03-04", performers: ["Ashley B"] };

  it("is a match for a Release that Matches, and names the step that refused one that does not", () => {
    assert.deepEqual(releaseVerdict(scene, "Brazzers.20.03.04.Ashley.B.Garden.Party.XXX.1080p.MP4-GRP"), { match: true });
    assert.deepEqual(releaseVerdict(scene, "Brazzers.20.03.04.Ashley.B.Garden.Party.XXX.IMAGESET-GRP"), { match: false, why: "image set" });
  });

  it("names each step of rule (f) that refuses", () => {
    const why = (name: string) => releaseVerdict(scene, name);
    assert.deepEqual(why("Brazzers.Ashley.B.Mega.Pack.XXX.1080p"), { match: false, why: "pack" });
    assert.deepEqual(why("Brazzers.20.03.04.Ashley.B.Garden.Party.BTS.XXX.1080p.MP4-GRP"), { match: false, why: "extra" });
    assert.deepEqual(why("Brazzers.20.03.04.Kate.Kennedy.Pool.Day.XXX.1080p.MP4-GRP"), { match: false, why: "no performer" });
    assert.deepEqual(why("Vixen.21.07.09.Ashley.B.Garden.Party.XXX.1080p.MP4-GRP"), { match: false, why: "date off" });
    assert.deepEqual(why("Vixen.20.03.04.Ashley.B.Pool.Day.XXX.1080p.MP4-GRP"), { match: false, why: "no studio or title" });
    assert.deepEqual(why("Ashley.B.Pool.Day.XXX.1080p.MP4-GRP"), { match: false, why: "title" });
    // The Studio named, the date a day off, the name's own other title: refused for its title.
    assert.deepEqual(why("Brazzers.20.03.05.Ashley.B.Pool.Day.XXX.1080p.MP4-GRP"), { match: false, why: "title" });
  });

  it("is a match for a pack word when the Scene's code is in the name, as before", () => {
    const coded: SceneFacts = { ...scene, code: "BZ12345" };
    assert.deepEqual(releaseVerdict(coded, "Brazzers.BZ12345.Pack.XXX"), { match: true });
  });
});

describe("a Scene StashDB dates by year or month alone (#184)", () => {
  const cathy = (date: string): SceneFacts => ({ title: "Scene 002: Fucking A Member", studio: "Cathy's Craving", date, performers: ["Xtc", "Cathy Craving"] });
  const NAME = "CathysCraving 01 05 20 Scene 002 Xtc Fucking A Member XXX 480p";
  it("is near any day the name gives inside its year or month", () => {
    assert.ok(dateNear("2001", NAME), "20 May 2001, inside 2001");
    assert.ok(dateNear("2001-05", NAME), "inside May 2001");
  });
  it("is not near a day outside it", () => {
    assert.equal(dateNear("2000", NAME), false, "no reading of 01 05 20 falls in 2000");
    assert.equal(dateNear("2001-06", NAME), false);
    assert.equal(dateNear("2001", "CathysCraving Scene 002 Xtc Fucking A Member"), false, "a name with no date");
  });
  it("matches a release with the Performer and the Studio, as a full date does", () => {
    assert.deepEqual(releaseVerdict(cathy("2001"), NAME), { match: true });
    assert.deepEqual(releaseVerdict(cathy("2000"), NAME), { match: false, why: "date off" });
  });
});

describe("a Scene StashDB dates by year or month alone has no exact day (#200)", () => {
  const coffee = (date: string): SceneFacts => ({ title: "Morning Coffee", studio: "Example Studio", date, performers: ["Jane Roe"] });
  const OTHER = "ExampleStudio.00.11.20.Jane.Roe.Evening.Tea.XXX.1080p";
  it("a day inside it is near, never the exact day", () => {
    for (const date of ["2000", "2000-11"]) {
      assert.equal(dateNear(date, OTHER, 0), false, date);
      assert.ok(dateNear(date, OTHER, 1), `${date}: near, as #184 has it`);
      assert.ok(dateNear(date, OTHER), date);
    }
    assert.ok(dateNear("2000-11-20", OTHER, 0), "a full date has its day");
  });
  it("refuses the Studio's release of that year with the Performer and another title", () => {
    assert.deepEqual(releaseVerdict(coffee("2000"), OTHER), { match: false, why: "title" });
    assert.deepEqual(releaseVerdict(coffee("2000-11"), OTHER), { match: false, why: "title" });
  });
  it("still matches by the title, and a full date still matches by its exact day", () => {
    assert.deepEqual(releaseVerdict(coffee("2000"), "ExampleStudio.00.11.20.Jane.Roe.Morning.Coffee.XXX.1080p"), { match: true });
    assert.deepEqual(releaseVerdict(coffee("2000-11-20"), OTHER), { match: true });
  });
});
