// Items built from real StashDB Scenes: byte-identical to what ITEM_SHAPE 3 wrote (the speed-up
// changed how, not what), apart from the fields later shapes add on purpose.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import type { CatalogueFilters } from "../src/catalogue/filters.ts";
import { ageAt, fitSummary, MAX_SUMMARY_CHARS, performerLooks, sceneToItem, utf8Length } from "../src/catalogue/item.ts";
import type { KindItemInput } from "../src/host.ts";
import type { StashScene } from "../src/stashdb/client.ts";

const fixture = async (name: string) => JSON.parse(await readFile(new URL(`./fixtures/catalogue-items/${name}`, import.meta.url), "utf8"));
const { scenes } = (await fixture("stashdb-scenes-2026-11-21.json")) as { scenes: StashScene[] };
const before = (await fixture("scene-items-shape3.json")) as { filters: CatalogueFilters[]; items: KindItemInput[][] };

/**
 * Fields added after shape 3, on purpose (shape 4: the featured Performers' ages and looks; shape
 * 5: the yes/no pick lists, production date, tag categories and aliases).
 */
const ADDED_AFTER_SHAPE_3 = ["ages", "hair", "eyes", "ethnicity", "country", "breasts", "debuts", "production", "performerIds", "performerCount", "tagCount", "youngestFemale", "oldestFemale", "youngestMale", "oldestMale", "youngestTransFemale", "oldestTransFemale", "youngestTransMale", "oldestTransMale", "youngestIntersex", "oldestIntersex", "youngestNonBinary", "oldestNonBinary", "unknownAgeGenders", "lengthMinutes"];

function withoutAdded(item: KindItemInput): KindItemInput {
  const fields = { ...(item.fields ?? {}) };
  for (const key of ADDED_AFTER_SHAPE_3) delete fields[key];
  // Shape 11: the length again, in the item's `index`.
  delete (item as { index?: number }).index;
  // Shape 5 renamed `available` (a pick list needs a new key); same place, old name.
  const renamed = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k === "availability" ? "available" : k, v]));
  // Credited names that differ from the StashDB name, searched since 2026-11-23 (no rewrite: new syncs carry them).
  const hints = { ...(item.hints as Record<string, unknown>) };
  delete hints.creditedAs;
  // The Studio's parent's id, for the Rolling window's Favourite parent Studio (#67; no rewrite: new writes carry it).
  const stash = hints.stash as { studio?: Record<string, unknown> | null } | undefined;
  if (stash?.studio) hints.stash = { ...stash, studio: Object.fromEntries(Object.entries(stash.studio).filter(([k]) => k !== "parent")) };
  // Shape 5's backdrop: another of StashDB's images.
  const art = item.art?.filter((a) => a.role !== "backdrop");
  return { ...item, fields: renamed, hints, ...(art ? { art } : {}) };
}

/** Shape 3's item without what shape 9 no longer writes: `sites`, and the Tags in the hints (`tag-ids.ts`). */
function withoutRemoved(item: KindItemInput): KindItemInput {
  const fields = { ...(item.fields ?? {}) };
  delete fields.sites;
  const hints = { ...(item.hints as Record<string, unknown>) };
  const stash = { ...(hints.stash as Record<string, unknown>) };
  delete stash.tags;
  return { ...item, fields, hints: { ...hints, stash } };
}

describe("items from real Scenes", () => {
  it("are byte-identical to shape 3's, apart from the fields added and removed since", () => {
    assert.equal(scenes.length, 63);
    before.filters.forEach((filters, f) => {
      scenes.forEach((scene, i) => {
        const item = withoutAdded(sceneToItem(scene, scene.id.startsWith("a"), filters));
        assert.equal(JSON.stringify(item), JSON.stringify(withoutRemoved(before.items[f]![i]!)), `${scene.id} with ${JSON.stringify(filters)}`);
      });
    });
  });
});

describe("utf8Length", () => {
  /** The original: one code point at a time. */
  const slow = (s: string) => {
    let n = 0;
    for (const ch of s) {
      const c = ch.codePointAt(0)!;
      n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    }
    return n;
  };

  it("counts UTF-8 bytes as the original did, lone surrogates included", () => {
    for (const s of ["", "plain ascii %25 %", "Ané Øster", "七海ティナ", "emoji 😀 and 𝄞", "lone \ud800 high", "lone \udc00 low", "\ud800a\udc00", '{"a":"\u0000\u007f\u0080߿ࠀ￿"}']) {
      assert.equal(utf8Length(s), slow(s), JSON.stringify(s));
    }
    for (const scene of scenes) {
      const text = JSON.stringify(scene);
      assert.equal(utf8Length(text), slow(text));
    }
  });
});

describe("fitSummary", () => {
  it("counts characters, not UTF-16 units, at the limit", () => {
    const astral = "😀".repeat(MAX_SUMMARY_CHARS);
    assert.equal(fitSummary(astral), astral, "20,000 characters in 40,000 units fit");
    assert.ok([...fitSummary(astral + "😀")].length <= MAX_SUMMARY_CHARS);
  });
});

describe("the featured Performers' ages and looks (shape 4)", () => {
  const women: CatalogueFilters = { keep: [], drop: [], list: ["FEMALE"] };
  let next = 0;
  const performer = (fields: Record<string, unknown>) => ({
    as: null,
    performer: { id: `p${next++}`, name: "P", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, ...fields },
  });
  const scene = (date: string | null, ...performers: ReturnType<typeof performer>[]) =>
    ({ ...scenes[0]!, release_date: date, production_date: null, performers }) as StashScene;

  it("counts whole years to the Scene's date, a missing month or day being the first", () => {
    assert.equal(ageAt("2000-06-15", "2020-06-14"), 19);
    assert.equal(ageAt("2000-06-15", "2020-06-15"), 20);
    assert.equal(ageAt("2000", "2020-01-01"), 20);
    assert.equal(ageAt("2000-06", "2020-05"), 19);
    assert.equal(ageAt("2000-06-15", "2020"), 19);
    assert.equal(ageAt("unknown", "2020"), null);
  });

  it("indexes ages, looks and a debut for the genders the lists show, each value once", () => {
    const s = scene(
      "2023-05-01",
      performer({ birth_date: "2001-07-01", hair_color: "RED", eye_color: "GREEN", ethnicity: "CAUCASIAN", country: "CZ", breast_type: "NATURAL", career_start_year: 2023 }),
      performer({ birth_date: "1998-01-01", hair_color: "RED", ethnicity: "MIDDLE_EASTERN", country: "XQ", breast_type: "NA" }),
      performer({ gender: "MALE", birth_date: "1970-01-01", hair_color: "BALD", country: "US" }),
    );
    assert.deepEqual(performerLooks(s, "2023-05-01", women), {
      ages: ["21", "25"],
      hair: ["Red"],
      eyes: ["Green"],
      ethnicity: ["Caucasian", "Middle eastern"],
      country: ["Czechia", "XQ"],
      breasts: ["Natural"],
      debuts: "yes",
    });
    const everyone = performerLooks(s, "2023-05-01", { keep: [], drop: [], list: [] });
    assert.deepEqual(everyone.ages, ["21", "25", "53"]);
    assert.deepEqual(everyone.country, ["Czechia", "XQ", "United States"]);
    assert.deepEqual(sceneToItem(s, false, women).fields!.ages, ["21", "25"], "on the item");
  });

  it("leaves out what StashDB lacks, and ages no Performer can have", () => {
    const none = { debuts: "no" };
    assert.deepEqual(performerLooks(scene(null, performer({ birth_date: "2001-07-01" })), null, women), none, "no Scene date: no age");
    // From shape 10 an age under 18 is kept (the owner's choice, 2026-11-25): a wrong date rules
    // the Scene out of every age search instead of counting as unknown.
    const wrong = scene("2010-01-01", performer({ birth_date: "2001-07-01", career_start_year: 2005 }));
    assert.deepEqual(performerLooks(wrong, "2010-01-01", women), { ages: ["8"], debuts: "no" }, "8 years old (a wrong date) kept; 2010 is after a 2005 start");
  });

  it("adds about five or six indexed values to a typical Scene", () => {
    const real = scenes.filter((s) => !s.title?.includes("Synthetic"));
    const rows = (filters: CatalogueFilters) =>
      real.reduce((n, s) => n + Object.values(performerLooks(s, s.release_date ?? s.production_date, filters)).reduce((k, v) => k + (Array.isArray(v) ? v.length : 1), 0), 0) / real.length;
    const featured = rows(women);
    assert.ok(featured > 5 && featured < 11, `women only: ${featured.toFixed(2)} a Scene (two of them the yes/no pick lists)`);
  });
});

describe("shape 5 fields", () => {
  it("carry the production date and another image as the backdrop, no tag categories or aliases", () => {
    const s: StashScene = {
      ...scenes[0]!,
      production_date: "2021-03-04",
      images: [
        { url: "https://stashdb.org/images/aaaa", width: 1280, height: 720 },
        { url: "https://stashdb.org/images/bbbb", width: 1280, height: 720 },
      ],
      tags: [
        { id: "t1", name: "Blowjob", aliases: ["bj", "blow job"], category: { name: "Action" } },
        { id: "t2", name: "Red Hair", aliases: ["redhead"], category: { name: "Hair" } },
        { id: "t3", name: "Outdoors", aliases: [], category: null },
      ],
    };
    const item = sceneToItem(s, true);
    const f = item.fields as Record<string, unknown>;
    assert.equal(f.production, Date.UTC(2021, 2, 4) / 1000);
    assert.equal(f.categories, undefined, "no tag categories (item shape 9)");
    assert.equal(f.aliasText, undefined, "no aliases: about 7 KB a Scene in Ether, and StashFlow's search reads them itself");
    assert.equal(f.tagAliases, undefined);
    assert.equal(f.availability, "yes");
    const backdrop = item.art!.find((a) => a.role === "backdrop")!;
    assert.ok(backdrop.url?.startsWith("https://stashdb.org/images/"), "StashDB's link");
    assert.notEqual(backdrop.url, item.art!.find((a) => a.role === "poster")!.url);
  });

  // Vela draws the backdrop across the page: a portrait one showed as a strip of its middle.
  it("take a wide image as the backdrop, and none when the others are portraits", () => {
    const wide = { url: "https://stashdb.org/images/aaaa", width: 1280, height: 720 };
    const portrait = { url: "https://stashdb.org/images/bbbb", width: 800, height: 1200 };
    const second = { url: "https://stashdb.org/images/cccc", width: 1920, height: 1080 };
    const backdrop = (images: StashScene["images"]) => sceneToItem({ ...scenes[0]!, images }, true).art!.find((a) => a.role === "backdrop")?.url;
    assert.equal(backdrop([second, portrait, wide]), wide.url, "past the portrait");
    assert.equal(backdrop([wide, portrait]), undefined);
  });
});

describe("recorded data, kept as recorded", () => {
  it("keeps every age, under 18 too from shape 10 (the owner's choice, 2026-11-25)", () => {
    const base = scenes.find((x) => x.performers.length > 0)!;
    const p = base.performers[0]!;
    const s: StashScene = {
      ...base,
      performers: [
        { ...p, performer: { ...p.performer, id: "old", gender: "FEMALE", birth_date: "1900-01-01" } },
        { ...p, performer: { ...p.performer, id: "wrong", gender: "FEMALE", birth_date: "2010-01-01" } },
      ],
    };
    assert.deepEqual(performerLooks(s, "2023-05-01", { keep: [], drop: [], list: [] }).ages, ["123", "13"]);
  });
});

describe("Ether's list limit", () => {
  it("keeps the first 256 values of a list field, so no Scene is refused", () => {
    const many = Array.from({ length: 400 }, (_, i) => ({ id: `t${i}`, name: `Tag ${i}`, aliases: [], category: null }));
    const s: StashScene = { ...scenes[0]!, tags: many };
    const f = sceneToItem(s, false).fields as Record<string, string[]>;
    assert.equal(f.tags!.length, 256);
    assert.equal(f.tags![0], "Tag 0");
  });

});
