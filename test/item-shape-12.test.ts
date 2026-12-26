// Item shape 12 (2026-11-30): what an Owner's Rules ask of a Scene by number. The youngest and the
// oldest Age in the Scene for each of StashDB's six genders, the genders with a Performer of
// unknown age, and the length in whole minutes (docs/rules-ages/spec.md, "Fields").

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { ITEM_SHAPE, sceneToItem } from "../src/catalogue/item.ts";
import { catalogueStep, STATE_KEY } from "../src/catalogue/job.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { KIND } from "../src/catalogue/kind.ts";
import type { CatalogueFilters } from "../src/catalogue/filters.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB, fakeWith, iso, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const declared = manifest.ether.contributes.mediaKinds[0].fields as { key: string; type: string; label: string; indexed?: boolean }[];

let next = 0;
const performer = (gender: string | null, birth: string | null) => ({
  as: null,
  performer: { id: `p${next++}`, name: `Performer ${next}`, disambiguation: null, gender, birth_date: birth, deleted: false, merged_into_id: null, aliases: [] },
});
function scene(date: string | null, ...performers: ReturnType<typeof performer>[]): StashScene {
  return { ...FakeStashDB.scene(1, 0), release_date: date, performers } as StashScene;
}
const fieldsOf = (s: StashScene, filters?: CatalogueFilters) => sceneToItem(s, false, filters).fields as Record<string, unknown>;

/** StashDB's six genders: the two keys, the word the `genders` field writes, the Rules editor's labels. */
const SIX = [
  { gender: "FEMALE", youngest: "youngestFemale", oldest: "oldestFemale", word: "Female", labels: ["Youngest woman's age", "Oldest woman's age"] },
  { gender: "MALE", youngest: "youngestMale", oldest: "oldestMale", word: "Male", labels: ["Youngest man's age", "Oldest man's age"] },
  { gender: "TRANSGENDER_FEMALE", youngest: "youngestTransFemale", oldest: "oldestTransFemale", word: "Trans woman", labels: ["Youngest trans woman's age", "Oldest trans woman's age"] },
  { gender: "TRANSGENDER_MALE", youngest: "youngestTransMale", oldest: "oldestTransMale", word: "Trans man", labels: ["Youngest trans man's age", "Oldest trans man's age"] },
  { gender: "INTERSEX", youngest: "youngestIntersex", oldest: "oldestIntersex", word: "Intersex", labels: ["Youngest intersex Performer's age", "Oldest intersex Performer's age"] },
  { gender: "NON_BINARY", youngest: "youngestNonBinary", oldest: "oldestNonBinary", word: "Non-binary", labels: ["Youngest non-binary Performer's age", "Oldest non-binary Performer's age"] },
];
const NUMBER_KEYS = SIX.flatMap((g) => [g.youngest, g.oldest]);
const numbers = (fields: Record<string, unknown>) => Object.fromEntries(NUMBER_KEYS.filter((k) => k in fields).map((k) => [k, fields[k]]));

describe("item shape 12", () => {
  it("is in the shape written (13, v1's)", () => {
    assert.ok(ITEM_SHAPE >= 12);
  });
});

describe("a Scene's ages per gender", () => {
  it("are the youngest and the oldest Age in the Scene of each gender's Performers", () => {
    // On 2023-05-01: born 2001-03-01 is 22, born 1992-04-30 is 31, born 1978-05-01 is 45.
    const f = fieldsOf(scene("2023-05-01", performer("FEMALE", "2001-03-01"), performer("FEMALE", "1992-04-30"), performer("MALE", "1978-05-01")));
    assert.deepEqual(numbers(f), { youngestFemale: 22, oldestFemale: 31, youngestMale: 45, oldestMale: 45 });
    assert.equal(f.unknownAgeGenders, undefined, "every age is known");
  });

  it("do not depend on the genders the Performers screens list", () => {
    const s = scene("2023-05-01", performer("FEMALE", "2001-03-01"), performer("MALE", "1978-05-01"));
    const women = fieldsOf(s, { keep: [], drop: [], list: ["FEMALE"] });
    assert.deepEqual(women.ages, ["22"], "the text ages are the Featured Performers'");
    assert.deepEqual(numbers(women), { youngestFemale: 22, oldestFemale: 22, youngestMale: 45, oldestMale: 45 });
  });

  for (const g of SIX) {
    it(`cover ${g.word}: numbers when the age is known, the unknown-age list when it is not`, () => {
      const known = fieldsOf(scene("2020-06-15", performer(g.gender, "1990-06-15"), performer(g.gender, "1995-06-16")));
      assert.deepEqual(numbers(known), { [g.youngest]: 24, [g.oldest]: 30 });
      assert.equal(known.unknownAgeGenders, undefined);
      const unknown = fieldsOf(scene("2020-06-15", performer(g.gender, null)));
      assert.deepEqual(numbers(unknown), {});
      assert.deepEqual(unknown.unknownAgeGenders, [g.word]);
      assert.deepEqual(unknown.genders, [g.word], "spelled as the Performer gender field spells it");
    });
  }

  it("leave a Performer with no birth date out of the numbers and name their gender as unknown", () => {
    const f = fieldsOf(scene("2023-05-01", performer("FEMALE", "2001-03-01"), performer("FEMALE", null), performer("MALE", null)));
    assert.deepEqual(numbers(f), { youngestFemale: 22, oldestFemale: 22 });
    assert.deepEqual(f.unknownAgeGenders, ["Female", "Male"]);
  });

  it("name every credited gender as unknown when the Scene has no date", () => {
    const f = fieldsOf(scene(null, performer("FEMALE", "2001-03-01"), performer("MALE", "1978-05-01"), performer("FEMALE", "1990-01-01")));
    assert.deepEqual(numbers(f), {});
    assert.deepEqual(f.unknownAgeGenders, ["Female", "Male"]);
  });

  it("write an age under 18 as the text ages write it", () => {
    // Born 2001-07-01, a Scene dated 2010-01-01: 8 (a wrong date on StashDB).
    const f = fieldsOf(scene("2010-01-01", performer("FEMALE", "2001-07-01"), performer("FEMALE", "1985-01-01")));
    assert.deepEqual(f.ages, ["8", "25"]);
    assert.deepEqual(numbers(f), { youngestFemale: 8, oldestFemale: 25 });
    // Born after the Scene's date: no age in the text ages, so none here.
    const before = fieldsOf(scene("2010-01-01", performer("MALE", "2012-01-01")));
    assert.equal(before.ages, undefined);
    assert.deepEqual(numbers(before), {});
    assert.deepEqual(before.unknownAgeGenders, ["Male"]);
  });

  it("write nothing for a Scene without Performers, or for a Performer without a gender", () => {
    for (const s of [scene("2023-05-01"), scene("2023-05-01", performer(null, "2001-03-01")), scene("2023-05-01", performer(null, null))]) {
      const f = fieldsOf(s);
      assert.deepEqual(numbers(f), {});
      assert.equal(f.unknownAgeGenders, undefined);
    }
  });
});

describe("a Scene's length in minutes", () => {
  const withLength = (duration: number | null) => fieldsOf({ ...scene("2023-05-01"), duration, fingerprints: [] } as StashScene);

  it("is the seconds divided by 60, rounded down", () => {
    assert.equal(withLength(1834).lengthMinutes, 30);
    assert.equal(withLength(299).lengthMinutes, 4, "under 5 minutes");
    assert.equal(withLength(300).lengthMinutes, 5);
    assert.equal(withLength(59).lengthMinutes, 0);
    assert.equal(withLength(1834).duration, 1834, "beside the seconds");
  });

  it("is absent when the length is unknown", () => {
    assert.equal("lengthMinutes" in withLength(null), false);
  });
});

describe("the manifest's Scene kind", () => {
  const field = (key: string) => declared.find((f) => f.key === key);

  it("declares the twelve ages as indexed numbers, labelled for the Rules editor", () => {
    for (const g of SIX) {
      assert.deepEqual([field(g.youngest)?.type, field(g.youngest)?.indexed, field(g.youngest)?.label], ["int", true, g.labels[0]], g.youngest);
      assert.deepEqual([field(g.oldest)?.type, field(g.oldest)?.indexed, field(g.oldest)?.label], ["int", true, g.labels[1]], g.oldest);
    }
  });

  it("declares the unknown-age genders as an indexed list and the minutes as an indexed number", () => {
    const unknown = field("unknownAgeGenders");
    assert.deepEqual([unknown?.type, unknown?.indexed, unknown?.label], ["strings", true, "Genders with an unknown age"]);
    const minutes = field("lengthMinutes");
    assert.deepEqual([minutes?.type, minutes?.indexed, minutes?.label], ["int", true, "Length (minutes)"]);
  });
});

describe("the sync after the plugin is updated", () => {
  it("rewrites every Scene with the new fields", async () => {
    const host = new MemoryHost();
    host.secrets.set(API_KEY_SECRET, "key");
    const db = fakeWith(40);
    for (const s of db.scenes) {
      s.release_date = "2023-05-01";
      s.duration = 1834;
      s.performers = [performer("FEMALE", "2001-03-01"), performer("MALE", null)] as StashScene["performers"];
    }
    const clock = { t: T0 };
    const run = async () => {
      for (let i = 0; i < 1000; i++) {
        const step = await catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });
        if (step.done || step.continueInMs === undefined) return step;
      }
      throw new Error("the job did not finish");
    };
    await run();
    // A catalogue as the previous build left it: written with shape 11, its Scenes without the new fields.
    const state = JSON.parse((await host.kv.get(STATE_KEY))!);
    state.itemShape = 11;
    await host.kv.put(STATE_KEY, JSON.stringify(state));
    const added = new Set([...NUMBER_KEYS, "unknownAgeGenders", "lengthMinutes"]);
    await host.kinds!.upsert(
      KIND,
      db.scenes.map((s) => {
        const item = sceneToItem(s, false);
        return { ...item, fields: Object.fromEntries(Object.entries(item.fields ?? {}).filter(([k]) => !added.has(k))) };
      }),
    );
    assert.equal(host.storedItems(KIND).some((i) => "youngestFemale" in (i.fields ?? {})), false);

    const last = await run();
    assert.match(last.progress ?? "", /40 Scenes updated/);
    for (const item of host.storedItems(KIND)) {
      const f = item.fields as Record<string, unknown>;
      assert.deepEqual([f.youngestFemale, f.oldestFemale, f.unknownAgeGenders, f.lengthMinutes], [22, 22, ["Male"], 30], item.id);
    }
    assert.equal(JSON.parse((await host.kv.get(STATE_KEY))!).itemShape, ITEM_SHAPE);
  });
});
