// #90: settings shown only when they apply (`visibleWhen`, Ether v0.4.1), read as Ether reads them.
//
// Ether draws each field from the settings it serves (read at v0.4.1 `ddf83ae46`): each non-secret
// field's declared `default` overlaid with the stored settings (`NonSecretSettings`,
// `internal/plugins/settings_public.go`), a saved secret as "Saved" (`GetSettings`,
// `internal/plugins/install.go`). The drawer's copy then drops every field an integration card owns,
// the two keys among them (`publicPluginSettings`, `internal/plugins/content_integrations.go`); guided
// set-up's keeps them (`internal/app/libraries_console.go`). A field with `visibleWhen` is drawn only
// while the named value is present and equals the condition (`SchemaField`,
// `web/src/pages/settings/SchemaForm.tsx`): absent hides it, whatever `equals` or `in` says.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

interface Field {
  key: string;
  kind: string;
  description?: string;
  default?: unknown;
  visibleWhen?: { key: string; equals?: unknown; in?: unknown[] };
}
const schema = JSON.parse(await readFile(new URL("../settings.schema.json", import.meta.url), "utf8")) as { groups: { fields: Field[] }[] };
const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8")) as {
  ether: { contributes: { integrations: { key: string; requiredFields: string[] }[] } };
};
const fields = schema.groups.flatMap((g) => g.fields);
const integrationOwned = manifest.ether.contributes.integrations.flatMap((i) => [`integration.${i.key}.enabled`, ...i.requiredFields]);

type Surface = "drawer" | "set-up";
const SURFACES: Surface[] = ["drawer", "set-up"];

/** The values Ether holds for stored settings and saved secrets on one surface. */
function servedValues(surface: Surface, stored: Record<string, unknown>, savedSecrets: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (f.kind !== "secret" && Object.hasOwn(f, "default")) out[f.key] = f.default;
  Object.assign(out, stored);
  for (const key of savedSecrets) out[key] = "Saved";
  if (surface === "drawer") for (const key of integrationOwned) delete out[key];
  return out;
}

/** Whether Ether draws the field (its `===` match: these conditions name no lists or objects). */
function drawn(f: Field, values: Record<string, unknown>): boolean {
  const c = f.visibleWhen;
  if (!c) return true;
  if (!Object.hasOwn(values, c.key)) return false;
  return c.in ? c.in.some((v) => v === values[c.key]) : values[c.key] === c.equals;
}

/** The fields hidden on a surface, in schema order. */
const hidden = (surface: Surface, stored: Record<string, unknown>, secrets: string[]) => {
  const values = servedValues(surface, stored, secrets);
  return fields.filter((f) => !drawn(f, values)).map((f) => f.key);
};

const STASHDB = "stashdbApiKey";
const THEPORNDB = "theporndbApiKey";
/** Hidden as installed before #90 too: the Local editor's Viewer while its switch is off. */
const OFF_AS_INSTALLED = ["localEditViewer"];
/** What every install needs to read or change, whatever its keys and Scope. */
const ALWAYS = ["stashdbScope", "theporndbRecentDays", "keepUntouchedDays", "genderFemale", "showUpcoming", "excludeTags", "excludeStudios", "minMinutes", "minAge", "maxAge", "creatorSites", "jav", "movies", "hintProviders", "packFavourites"];

const KEYS: [string, string[]][] = [
  ["StashDB alone", [STASHDB]],
  ["ThePornDB alone", [THEPORNDB]],
  ["both", [STASHDB, THEPORNDB]],
];

describe("settings shown only when they apply", () => {
  for (const surface of SURFACES)
    for (const [what, secrets] of KEYS) {
      it(`${surface}, ${what}: Released from (year) only on From a year on, StashDB's days to import only on Last N days, and StashDB's Performers only on The whole of StashDB`, () => {
        assert.deepEqual(hidden(surface, { stashdbScope: "whole" }, secrets), ["importFromYear", "recentDays", ...OFF_AS_INSTALLED]);
        assert.deepEqual(hidden(surface, { stashdbScope: "fromYear", importFromYear: 2020 }, secrets), ["recentDays", "importPerformers", ...OFF_AS_INSTALLED]);
        assert.deepEqual(hidden(surface, { stashdbScope: "recent" }, secrets), ["importFromYear", "importPerformers", ...OFF_AS_INSTALLED]);
      });
    }

  for (const surface of SURFACES) {
    it(`${surface}: a v1 install, with no Scope stored, still sees its Released from (year), as the add-on still reads it`, () => {
      assert.deepEqual(hidden(surface, { importFromYear: 2020 }, [STASHDB]), ["recentDays", "importPerformers", ...OFF_AS_INSTALLED]);
      // Saved once in the drawer, Ether stores the Scope's declared null: still unchosen, still shown.
      assert.deepEqual(hidden(surface, { importFromYear: 2020, stashdbScope: null }, [STASHDB]), ["recentDays", "importPerformers", ...OFF_AS_INSTALLED]);
    });

    it(`${surface}: a fresh install with no Scope chosen shows the year beside the choice and hides StashDB's days and Performers`, () => {
      assert.deepEqual(hidden(surface, {}, []), ["recentDays", "importPerformers", ...OFF_AS_INSTALLED]);
    });

    it(`${surface}: never hides what an install needs, for any keys and Scope`, () => {
      for (const [, secrets] of [["none", []] as [string, string[]], ...KEYS])
        for (const stashdbScope of [undefined, null, "", "whole", "fromYear", "recent"]) {
          const shut = hidden(surface, stashdbScope === undefined ? {} : { stashdbScope }, secrets);
          for (const key of ALWAYS) assert.equal(shut.includes(key), false, `${String(stashdbScope)}: ${key}`);
        }
    });
  }

  it("hide the Hint providers' and Packs' children while their switch is off, as before", () => {
    const off = hidden("drawer", { hintProviders: false, packFavourites: false }, [STASHDB]);
    for (const key of ["tpbHints", "porntubeHints", "asaHints", "packFavouritesNzbPerDay", "packFavouritesPerFavourite", "packFavouritesEveryDays"]) assert.ok(off.includes(key), key);
  });

  // The drawer drops the integration cards' keys from its values, so no field there can follow a
  // key: ThePornDB's own stay in view, on a tab that says what they need (#19, #92).
  it("name no integration card's field as a condition, and use a single condition per field", () => {
    for (const f of fields) {
      if (!f.visibleWhen) continue;
      assert.equal(integrationOwned.includes(f.visibleWhen.key), false, f.key);
      assert.equal(Object.hasOwn(f.visibleWhen, "equals") !== Object.hasOwn(f.visibleWhen, "in"), true, f.key);
      assert.deepEqual(Object.keys(f.visibleWhen).sort(), [Object.hasOwn(f.visibleWhen, "equals") ? "equals" : "in", "key"], f.key);
    }
  });
});
