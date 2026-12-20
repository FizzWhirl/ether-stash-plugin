// The settings an Owner sees: four tabs in the order they are needed and one folded group.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { nothingYet, setupProgress, type SetupFacts } from "../src/status/setup.ts";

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
const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8")) as {
  ether: { contributes: { setup: { intro: string; closing: string; steps: { key: string; body: string; fieldHelp?: Record<string, string> }[] } } };
};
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
      // StashDB's Scope first, with no default (docs/stashdb-scopes; declared null, #90), its year, and the Recent days both sources use.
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

  it("say that StashDB's Scope comes first, and warn before saving that a smaller one removes untouched Scenes (#68)", () => {
    assert.match(group("What to import").description!, /With StashDB, choose its Scope first: nothing is built until you do\./);
    assert.match(field("stashdbScope").description!, /A smaller Scope later removes untouched Scenes\./);
  });

  // #19, #90: the drawer drops the integration cards' keys from the values `visibleWhen` reads, so
  // nothing can follow ThePornDB's token there, and each says it.
  it("say on each ThePornDB setting that it needs ThePornDB's token, and name no source on the settings both use", () => {
    for (const key of ["creatorSites", "jav", "movies"]) assert.match(field(key).description!, /Only with a ThePornDB API token\.$/, key);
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

// #88, the Owner testing as a new user: "All the set up descriptions are ridiculously long and
// verbose. They should be kept very simple and easy to follow." The user guide keeps the full account.
describe("the settings' and set-up's texts", () => {
  const setup = manifest.ether.contributes.setup;
  /** What the Owner reads: a Markdown link as its words. */
  const read = (text: string) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  const within = (text: string, most: number, what: string) => assert.ok(read(text).length <= most, `${what}: ${read(text).length} characters, at most ${most}: ${text}`);

  it("are short: a field's help at most 160 characters, a group's description and a set-up step's body at most 200", () => {
    for (const f of fields) if (f.description) within(f.description, 160, f.key);
    for (const g of schema.groups) if (g.description) within(g.description, 200, g.id);
    for (const s of setup.steps) {
      within(s.body, 200, s.key);
      for (const [key, help] of Object.entries(s.fieldHelp ?? {})) within(help, 160, `${s.key}: ${key}`);
    }
    within(setup.intro, 200, "intro");
    within(setup.closing, 200, "closing");
  });

  it("are short on the Status page's set-up checklist too: each step's instruction at most 200 characters", () => {
    const sets: SetupFacts[] = [
      { keySaved: false, thePornDBKeySaved: false, record: { v: 1 } },
      { keySaved: true, thePornDBKeySaved: true, record: { v: 1, key: "rejected", thePornDB: "rejected" } },
      { keySaved: true, record: { v: 1 } },
      { keySaved: true, record: { v: 1, buildStarted: 1 }, building: "12,345 of 1,100,000 Scenes" },
      { keySaved: false, thePornDBKeySaved: true, record: { v: 1 } },
      { keySaved: false, thePornDBKeySaved: true, record: { v: 1, newScenesAsked: 1 }, newScenes: "3 of 30 days, 1,234 Scenes kept" },
    ];
    for (const facts of sets) {
      for (const step of setupProgress(facts).steps) within(step.instruction, 200, `step ${step.number}`);
      const empty = nothingYet(facts);
      within(`${empty.fact} ${empty.next}`, 200, "nothing yet");
    }
  });

  it("give every number field a default the add-on uses, and no help says what an empty field means", () => {
    for (const f of fields.filter((f) => f.kind === "number")) {
      assert.equal(typeof f.default, "number", f.key);
      assert.doesNotMatch(f.description ?? "", /empty/i, f.key);
    }
    assert.deepEqual([field("recentDays").default, field("keepUntouchedDays").default], [30, 30]);
  });

  it("keep each warning, in one short sentence", () => {
    assert.match(field("stashdbScope").description!, /smaller Scope later removes untouched Scenes/);
    assert.match(field("stashdbScope").description!, /PostgreSQL/);
    assert.match(field("keepUntouchedDays").description!, /Ether's own apps/);
  });
});
