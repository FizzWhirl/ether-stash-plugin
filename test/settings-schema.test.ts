// The settings an Owner sees: four tabs in the order they are needed and one folded group.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

interface Field {
  key: string;
  kind: string;
  label: string;
  description?: string;
  placeholder?: string;
  default?: unknown;
  options?: { value: string; label: string }[];
}
interface Group {
  id: string;
  title: string;
  description?: string;
  advanced?: boolean;
  fields: Field[];
}

const schema = JSON.parse(await readFile(new URL("../settings.schema.json", import.meta.url), "utf8")) as { groups: Group[] };
const group = (title: string) => schema.groups.find((g) => g.title === title)!;
const fields = schema.groups.flatMap((g) => g.fields);
const field = (key: string) => fields.find((f) => f.key === key)!;
const labels = (title: string) => group(title).fields.map((f) => f.label);
/** Every piece of text Ether draws: titles, labels, descriptions, placeholders and option labels. */
const shown = [
  ...schema.groups.flatMap((g) => [g.title, g.description ?? ""]),
  ...fields.flatMap((f) => [f.label, f.description ?? "", f.placeholder ?? "", ...(f.options ?? []).map((o) => o.label)]),
];

describe("the settings an Owner sees", () => {
  it("are two tabs in the order they are needed, and Fine tuning folded at the foot", () => {
    assert.deepEqual(
      schema.groups.map((g) => [g.title, g.advanced === true]),
      [
        ["What to import", false],
        ["Playing Scenes", false],
        ["Fine tuning", true],
      ],
    );
  });

  it("hold each tab's fields in order", () => {
    assert.deepEqual(labels("What to import"), [
      // StashDB's Scope first, with no default (docs/stashdb-scopes), its year, and the Recent days both sources use.
      "StashDB's Scope",
      "Released from (year)",
      "Days of recent Scenes",
      // The Rolling window (#67), beside the Recent days it defaults to.
      "Keep untouched Scenes for (days)",
      "Women",
      "Men",
      "Trans women",
      "Trans men",
      "Intersex people",
      "Non-binary people",
      "List Scenes before their release date",
      "Leave out these Tags",
      "Leave out these Studios",
      "Shortest length (minutes)",
      "Youngest age",
      "Oldest age",
      // ThePornDB's own, together at the foot: they do nothing without its token (#19).
      "ThePornDB's creator sites",
      "ThePornDB's JAV titles",
      "ThePornDB's movies",
      "ThePornDB Studios to always import",
      // Shown only on StashDB's and ThePornDB's cards on Ether's Integrations page: Ether prunes them from the drawer.
      "StashDB API key",
      "ThePornDB API token",
    ]);
    assert.deepEqual(labels("Playing Scenes"), [
      "Ask Hint providers",
      "Leave out these indexers",
      "Away from home, play first",
      "New Scenes prepared a day",
      "Read Favourites' Packs ahead of Play",
      "Usenet Packs read a day",
    ]);
    assert.deepEqual(labels("Fine tuning"), [
      "Performers screens list",
      "TPB 4K Porn hints",
      "Porn Tube hints",
      "Adult Stremio addon hints",
      "Packs per Favourite",
      "Look again every (days)",
      "Scan every (minutes)",
      "Largest loss without asking (%)",
      "Keep Missing files (days)",
      "Edit a Local Scene in StashFlow",
      "Viewer who may edit",
    ]);
  });

  // #208: off as installed, and Ether's own Viewer picker (saved as the Viewer's number) under it.
  it("offer editing Local Scenes from StashFlow as a switch, off, with Ether's Viewer picker shown under it", () => {
    const on = field("localEditInApp");
    assert.deepEqual([on.kind, on.default], ["bool", false]);
    assert.match(on.description!, /Local library page/);
    const who = field("localEditViewer") as Field & { visibleWhen?: unknown };
    assert.deepEqual([who.kind, who.default, who.visibleWhen], ["viewer", undefined, { key: "localEditInApp", equals: true }]);
    assert.match(who.description!, /rate/);
  });

  it("offer one Performers screens list, automatic when left empty, in place of six switches", () => {
    const list = field("listGenders");
    assert.deepEqual([list.kind, list.default, list.placeholder], ["multiSelect", [], "Automatic: the Required genders, or everyone"]);
    assert.deepEqual(list.options, [
      { value: "FEMALE", label: "Women" },
      { value: "MALE", label: "Men" },
      { value: "TRANSGENDER_FEMALE", label: "Trans women" },
      { value: "TRANSGENDER_MALE", label: "Trans men" },
      { value: "INTERSEX", label: "Intersex people" },
      { value: "NON_BINARY", label: "Non-binary people" },
    ]);
    assert.deepEqual(fields.filter((f) => /^list(?!Genders$)/.test(f.key)), []);
  });

  it("offer one switch over the three Hint providers, on unless turned off, naming them", () => {
    const all = field("hintProviders");
    assert.deepEqual([all.kind, all.default], ["bool", true]);
    for (const name of ["TPB 4K Porn", "Porn Tube", "Adult Stremio"]) assert.match(all.description!, new RegExp(name));
    for (const key of ["tpbHints", "porntubeHints", "asaHints"]) assert.deepEqual([field(key).kind, field(key).default], ["bool", true]);
  });

  it("say that StashDB's Scope comes first, then what changing it later does to each source", () => {
    const text = group("What to import").description!;
    assert.match(text, /With StashDB, choose its Scope first: nothing is built until you do\. Changing these after the first build checks every StashDB Scene again, but for a smaller Scope, which removes the Scenes it leaves out that nobody touched\./);
    assert.match(field("stashdbScope").description!, /A smaller Scope later .* removes the Scenes it leaves out unless played, rated, starred, in a playlist, or with a Local file or a Pack file Matched to it, .*a removed Scene is found again by a search or a page\./, "warned before saving (#68)");
    assert.match(text, /A ThePornDB Scene is checked when it is kept, so one kept before a change stays\./);
  });

  // #19: Ether cannot hide a field by whether a secret is saved, so each says it.
  it("say on each ThePornDB setting that it needs ThePornDB's token, and name no source on the settings both use", () => {
    for (const key of ["creatorSites", "jav", "movies", "alwaysImportStudios"]) assert.match(field(key).description!, /Only with a ThePornDB API token\.$/, key);
    for (const key of ["showUpcoming", "excludeTags", "excludeStudios", "minMinutes"]) assert.doesNotMatch(field(key).description!, /StashDB/, key);
    for (const key of ["prewarmPerDay", "packFavourites", "tpbHints"]) assert.match(field(key).description!, /StashDB/, `${key} works on StashDB's Scenes or Favourites alone`);
  });

  // #83: a third choice, the default; a switch saved before it (true, false) shows and reads as On or Off.
  it("offer ThePornDB's creator sites as Only when looked up, Off or On, Only when looked up as installed, saying why", () => {
    const creator = field("creatorSites");
    assert.deepEqual([creator.kind, creator.default], ["select", "lookups"]);
    assert.deepEqual(creator.options, [
      { value: "lookups", label: "Only when looked up" },
      { value: "false", label: "Off" },
      { value: "true", label: "On" },
    ]);
    assert.match(creator.description!, /indexers find few of them/);
  });

  it("keep each age description to one short sentence", () => {
    for (const key of ["minAge", "maxAge"]) {
      const text = field(key).description!;
      assert.equal(text.match(/[.!?](\s|$)/g)?.length, 1, text);
      assert.ok(text.length <= 90, `${key}: ${text.length} characters`);
    }
  });

  it("explain what a pack is where the Owner first meets the word, and use one word for each thing", () => {
    const first = fields.find((f) => /\bpacks?\b/i.test(`${f.label} ${f.description ?? ""}`))!;
    assert.match(first.description!, /A Pack is a Release that holds many Scenes/);
    assert.equal(group("Fine tuning").fields.includes(first), false, "in plain view, not folded");
    for (const text of shown) assert.doesNotMatch(text, /prewarm|site rip|megapack|the owner\b/i);
    assert.match(field("prewarmPerDay").description!, /Prepared ahead/);
  });
});
