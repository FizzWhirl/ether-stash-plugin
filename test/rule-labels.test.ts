// What an Owner reads in Ether's Rules editor on the Scenes and Performers libraries: a label for
// each condition. Ether offers a kind's indexed fields and its `people` fields as conditions
// (`CompilePolicy`, `internal/pluginitems/visibility.go`). A field the add-on keeps for itself says
// "Internal". Ether refuses an update that removes a field, changes its type, drops its index or
// removes an enum value (`validateKindUpdate`, `internal/plugins/manifest_kinds.go`), so after an
// install a label is all that may change; the fields dropped at v1 go with its fresh install.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { performerToItem } from "../src/catalogue/performers.ts";
import { localSceneItem } from "../src/local/scenes.ts";
import type { LocalFileRecord } from "../src/local/store.ts";
import type { StashPerformer } from "../src/stashdb/client.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";

interface Field {
  key: string;
  type: string;
  label: string;
  indexed?: boolean;
  enum?: string[];
}
interface Kind {
  key: string;
  fields: Field[];
}

const kindsOf = (text: string) => JSON.parse(text).ether.contributes.mediaKinds as Kind[];
const kinds = kindsOf(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const kind = (key: string) => kinds.find((k) => k.key === key)!;
const conditions = (k: Kind) => k.fields.filter((f) => f.indexed || f.type === "people");
const labels = (key: string) => Object.fromEntries(conditions(kind(key)).map((f) => [f.key, f.label]));
const marked = (key: string, mark: string) => conditions(kind(key)).filter((f) => f.label.startsWith(mark)).map((f) => f.key).sort();

/** A Performer with every detail StashDB can give, so every field the add-on writes is written. */
const full: StashPerformer = {
  id: "00000001-0000-4000-8000-000000000000", name: "Ada", disambiguation: "the first", aliases: ["A"], gender: "FEMALE",
  urls: [], birth_date: "1990-05-01", death_date: "2024-01-01", ethnicity: "CAUCASIAN", country: "JP", eye_color: "BLUE",
  hair_color: "RED", height: 170, cup_size: "c", band_size: 34, waist_size: 26, hip_size: 36, breast_type: "NATURAL",
  career_start_year: 2015, career_end_year: 2020, tattoos: [{ location: "Arm", description: null }],
  piercings: [{ location: "Ear", description: null }], images: [], scene_count: 0,
};

/** Every field key the add-on writes on an item of each kind, from Scenes and Performers that have everything. */
function written(): Record<string, Set<string>> {
  const scene = FakeStashDB.scene(1, 0);
  scene.release_date = "2015-06-01";
  scene.production_date = "2015-05-01";
  scene.duration = 1834;
  scene.studio = { id: "st1", name: "Site", parent: { id: "st0", name: "Network" } } as typeof scene.studio;
  scene.performers = [{ as: null, performer: { ...full, deleted: false, merged_into_id: null } }, { as: null, performer: { ...full, id: "p2", birth_date: null, deleted: false, merged_into_id: null } }] as typeof scene.performers;
  scene.tags = [{ id: "t1", name: "One", aliases: ["Uno"], category: { name: "Numbers" } }];
  scene.urls = [{ url: "https://example.com/1", site: { name: "Studio" } }];
  const file: LocalFileRecord = { root: "/v", path: "a.mp4", size: 1, state: "unmatched", md5: "0".repeat(32), probe: { durationSec: 60 } as LocalFileRecord["probe"], seenAt: 0 };
  const local = localSceneItem(file, { title: "A", date: "2020-01-01", studio: { id: "st1", name: "Site" }, performers: [{ id: full.id, name: full.name }], tags: [{ id: "t1", name: "One" }], guessed: ["title", "date"] });
  const keys = (...items: { fields?: Record<string, unknown> }[]) => new Set(items.flatMap((i) => Object.keys(i.fields ?? {})));
  return {
    scene: keys(sceneToItem(scene, true), sceneToItem(scene, false), local),
    performer: keys(performerToItem(full, new Set([full.id])), performerToItem({ ...full, scene_count: 3 })),
  };
}

describe("the Rule conditions' labels", () => {
  it("names the useful Scene conditions for what they are", () => {
    const l = labels("scene");
    assert.equal(l.ages, "Ages in the Scene");
    // Ether refuses "Is a Local Scene" as Title Case: three of its four words are capitalised (`LintCopy`).
    assert.equal(l.localScene, "It is a Local Scene");
    assert.equal(l.guessed, "Has Guessed details");
  });

  it("marks the add-on's own Scene fields Internal", () => {
    const l = labels("scene");
    assert.equal(l.duration, "Internal: Length in seconds");
    assert.equal(l.stashId, "Internal: StashDB id");
    assert.equal(l.performerIds, "Internal: Performer ids");
    assert.deepEqual(marked("scene", "Internal: "), ["duration", "performerIds", "stashId"]);
  });

  // Dropped at v1's fresh install (docs/v1/spec.md, items 2 and 3; #12): nothing wrote them, or
  // (Age known) nothing reads them now that the age filter and sort read `ages`. They stay
  // undeclared; the list excuses nothing in the comparison with `main` below.
  const DROPPED: Record<string, string[]> = {
    scene: ["sites", "categories", "aliasText", "tagAliases", "available", "hinted", "debut", "agesAll", "ageKnown"],
    performer: ["stashId", "country", "ethnicity", "hair", "eyes", "breasts"],
  };

  it("declares none of the fields dropped at v1, and no condition labelled Not used or old", () => {
    for (const k of kinds) {
      const keys = new Set(k.fields.map((f) => f.key));
      for (const gone of DROPPED[k.key] ?? []) assert.ok(!keys.has(gone), `${k.key}.${gone} is declared`);
      for (const f of conditions(k)) assert.ok(!/^Not used: |\(old\)/.test(f.label), f.label);
    }
  });

  it("offers a Performer's birth year as Born (year)", () => {
    assert.equal(labels("performer").birthYear, "Born (year)");
  });

  it("labels the Performer looks plainly, and marks the add-on's own Internal", () => {
    const l = labels("performer");
    assert.deepEqual([l.pCountry, l.pEthnicity, l.pHair, l.pEyes, l.pBreasts], ["Country", "Ethnicity", "Hair colour", "Eye colour", "Breasts"]);
    assert.deepEqual([l.pStashId, l.inLibrary], ["Internal: StashDB id", "Internal: In the library"]);
    assert.deepEqual(marked("performer", "Internal: "), ["inLibrary", "pStashId"]);
  });

  it("gives no two conditions of one library the same label", () => {
    for (const k of kinds) {
      const seen = new Map<string, string>();
      for (const f of conditions(k)) {
        assert.equal(seen.get(f.label), undefined, `${k.key}: "${f.label}" is both ${seen.get(f.label)} and ${f.key}`);
        seen.set(f.label, f.key);
      }
    }
  });

  it("says Internal only of a field the add-on writes", () => {
    const keys = written();
    for (const k of kinds) for (const key of marked(k.key, "Internal: ")) assert.ok(keys[k.key]!.has(key), `${k.key}.${key} is written`);
  });

  it("changes nothing Ether refuses to change in a field `main` declares", (t) => {
    // Every field `main` declares counts, with no exception: an Owner's install is updated from
    // it. Where `main` is this very commit (a push to main, a repository's first commit) the
    // comparison is with itself and passes.
    // The sources without their git folder (a release's source archive) have no `main` to read.
    if (!existsSync(new URL("../.git", import.meta.url))) return t.skip("not a git checkout: there is no `main` to compare with");
    const show = (ref: string) => {
      try {
        return execFileSync("git", ["show", `${ref}:manifest.json`], { cwd: new URL("..", import.meta.url), encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
      } catch {
        return undefined;
      }
    };
    // `main` here; a pull request's CI checkout has no local `main`, only `origin/main`.
    const main = show("main") ?? show("origin/main");
    assert.ok(main, "neither `main` nor `origin/main` is in this checkout: fetch main (in a workflow, `fetch-depth: 0` on the checkout)");
    const before = kindsOf(main);
    for (const old of before) {
      const now = new Map(kind(old.key).fields.map((f) => [f.key, f]));
      for (const was of old.fields) {
        const is = now.get(was.key);
        assert.ok(is, `${old.key}.${was.key} was removed`);
        assert.equal(is.type, was.type, `${old.key}.${was.key} changed type`);
        if (was.indexed) assert.equal(is.indexed, true, `${old.key}.${was.key} lost its index`);
        for (const v of was.enum ?? []) assert.ok(is.enum?.includes(v), `${old.key}.${was.key} lost the value ${v}`);
      }
    }
  });
});
