// #90, #126: settings shown only when they apply (`visibleWhen`), read as Ether reads them.
//
// Ether draws each field from the settings it serves (read at v0.4.2-beta.10 `0e9887a2e`): each
// non-secret field's declared `default` overlaid with the stored settings (`NonSecretSettings`,
// `internal/plugins/settings_public.go`), and beside them whether each field an integration card owns
// is saved (`IntegrationSettingPresence`, `internal/plugins/content_integrations.go`), in the drawer
// and in guided set-up alike. A field with `visibleWhen` is drawn only while the named value is
// present and equals the condition (`SchemaField`, `web/src/pages/settings/SchemaForm.tsx`): absent
// hides it, whatever `equals` or `in` says.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { SETUP_PLACE } from "../src/catalogue/scope.ts";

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

/** The values Ether draws the form from, for stored settings and saved keys. */
function servedValues(stored: Record<string, unknown>, savedKeys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (f.kind !== "secret" && Object.hasOwn(f, "default")) out[f.key] = f.default;
  Object.assign(out, stored);
  for (const key of integrationOwned) out[key] = savedKeys.includes(key);
  return out;
}

/** Whether Ether draws the field (its `===` match: these conditions name no lists or objects). */
function drawn(f: Field, values: Record<string, unknown>): boolean {
  const c = f.visibleWhen;
  if (!c) return true;
  if (!Object.hasOwn(values, c.key)) return false;
  return c.in ? c.in.some((v) => v === values[c.key]) : values[c.key] === c.equals;
}

/** The fields hidden, in schema order, without the lines that say a source is not connected (their own test, below). */
const hidden = (stored: Record<string, unknown>, keys: string[]) => {
  const values = servedValues(stored, keys);
  return fields.filter((f) => !drawn(f, values) && f.kind !== "readonly").map((f) => f.key);
};

const STASHDB = "stashdbApiKey";
const THEPORNDB = "theporndbApiKey";
const THEPORNDBS = ["theporndbRecentDays", "creatorSites", "jav", "movies"];
/** The Local editor's Viewer, while its switch is off. */
const OFF_AS_INSTALLED = ["localEditViewer"];
/** What every install needs to read or change, whatever its keys and Scope. */
const ALWAYS = ["keepUntouchedDays", "genderFemale", "showUpcoming", "excludeTags", "excludeStudios", "minMinutes", "minAge", "maxAge", "hintProviders", "packFavourites"];

const KEYS: [string, string[], string[]][] = [
  ["StashDB alone", [STASHDB], THEPORNDBS],
  ["both", [STASHDB, THEPORNDB], []],
];

describe("settings shown only when they apply", () => {
  for (const [what, keys, others] of KEYS)
    it(`${what}: Released from (year) only on From a year on, and StashDB's days to import only on Last N days`, () => {
      assert.deepEqual(hidden({ stashdbScope: "whole" }, keys), ["importFromYear", "recentDays", ...others, ...OFF_AS_INSTALLED]);
      assert.deepEqual(hidden({ stashdbScope: "fromYear", importFromYear: 2020 }, keys), ["recentDays", ...others, ...OFF_AS_INSTALLED]);
      assert.deepEqual(hidden({ stashdbScope: "recent" }, keys), ["importFromYear", ...others, ...OFF_AS_INSTALLED]);
    });

  it("ThePornDB alone: its settings, and none of StashDB's", () => {
    assert.deepEqual(hidden({}, [THEPORNDB]), ["stashdbScope", "importFromYear", "recentDays", ...OFF_AS_INSTALLED]);
  });

  // A field takes one condition, so the Scope's own fields cannot follow the key too.
  it("StashDB's key deleted later: its Scope goes, and the year or days it had chosen stays", () => {
    assert.equal(hidden({ stashdbScope: "fromYear" }, [THEPORNDB]).includes("importFromYear"), false);
    assert.ok(hidden({ stashdbScope: "fromYear" }, [THEPORNDB]).includes("stashdbScope"));
  });

  // Ether draws a tab whatever its fields do, so without this a source's tab is empty (#136).
  it("says a source is not connected while its key is not saved, and only then", () => {
    const said = (keys: string[]) => fields.filter((f) => f.kind === "readonly" && drawn(f, servedValues({}, keys))).map((f) => f.key);
    assert.deepEqual(said([]), ["stashdbNotConnected", "theporndbNotConnected"]);
    assert.deepEqual(said([THEPORNDB]), ["stashdbNotConnected"]);
    assert.deepEqual(said([STASHDB]), ["theporndbNotConnected"]);
    assert.deepEqual(said([STASHDB, THEPORNDB]), []);
  });

  // The import waits for the Owner's press, which no setting can be (#145).
  it("says where StashDB's import is started once its Scope is chosen", () => {
    const start = fields.find((f) => f.key === "stashdbStartImport")!;
    assert.equal(drawn(start, servedValues({}, [STASHDB])), false);
    for (const stashdbScope of ["whole", "fromYear", "recent"]) assert.ok(drawn(start, servedValues({ stashdbScope }, [STASHDB])), stashdbScope);
    assert.ok(start.description!.includes(SETUP_PLACE), "the place Test names");
  });

  it("no key saved: neither source's settings", () => {
    assert.deepEqual(hidden({}, []), ["stashdbScope", "importFromYear", "recentDays", ...THEPORNDBS, ...OFF_AS_INSTALLED]);
  });

  it("with no Scope chosen, hides both the year and StashDB's days", () => {
    // Never saved, then saved once in the drawer: Ether stores the Scope's declared null.
    for (const stored of [{}, { stashdbScope: null }, { importFromYear: 2020, stashdbScope: null }]) assert.deepEqual(hidden(stored, [STASHDB, THEPORNDB]), ["importFromYear", "recentDays", ...OFF_AS_INSTALLED]);
  });

  // An absent value leaves no pointer from a hidden field to the one that shows it (`SchemaField`), so
  // Ether's jump to Released from (year) would go nowhere instead of to the Scope (`SettingFocus.tsx`).
  it("serves the Scope a value while none is chosen, so a jump to a field it hides lands on it", () => {
    assert.equal(servedValues({}, []).stashdbScope, null);
  });

  it("never hides what an install needs, for any keys and Scope", () => {
    for (const keys of [[], [STASHDB], [THEPORNDB], [STASHDB, THEPORNDB]])
      for (const stashdbScope of [undefined, null, "", "whole", "fromYear", "recent"]) {
        const shut = hidden(stashdbScope === undefined ? {} : { stashdbScope }, keys);
        for (const key of ALWAYS) assert.equal(shut.includes(key), false, `${String(stashdbScope)}: ${key}`);
      }
  });

  it("hide the Hint providers' and Packs' children while their switch is off", () => {
    const off = hidden({ hintProviders: false, packFavourites: false }, [STASHDB]);
    for (const key of ["tpbHints", "porntubeHints", "asaHints", "packFavouritesNzbPerDay"]) assert.ok(off.includes(key), key);
  });

  it("use a single condition per field, and test a key only for being saved", () => {
    for (const f of fields) {
      if (!f.visibleWhen) continue;
      if (integrationOwned.includes(f.visibleWhen.key)) assert.equal(f.visibleWhen.equals, f.kind !== "readonly", f.key);
      assert.deepEqual(Object.keys(f.visibleWhen).sort(), [Object.hasOwn(f.visibleWhen, "equals") ? "equals" : "in", "key"], f.key);
    }
  });
});
