// The settings an Owner sees: five tabs in the order an Owner decides (#92), and the keys v1.0.0 saved.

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
  ether: { strings: { en: Record<string, string> }; contributes: { setup: { intro: string; closing: string; steps: { key: string; body: string; fieldHelp?: Record<string, string> }[] } } };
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

/**
 * Every setting as v1.0.0 declared it (`git show v1.0.0:settings.schema.json`), then those added
 * since: key, kind, default (absent: none declared), option values, bounds. An install keeps each
 * saved value only while these hold (#92: the layout moves fields, never these).
 */
const ALLOWED = ["required", "allowed", "excluded"];
const V1_SETTINGS: Record<string, Record<string, unknown>> = {
  genderFemale: { kind: "select", default: "allowed", options: ALLOWED },
  genderMale: { kind: "select", default: "allowed", options: ALLOWED },
  genderTransFemale: { kind: "select", default: "allowed", options: ALLOWED },
  genderTransMale: { kind: "select", default: "allowed", options: ALLOWED },
  genderIntersex: { kind: "select", default: "allowed", options: ALLOWED },
  genderNonBinary: { kind: "select", default: "allowed", options: ALLOWED },
  // Its 0 read as no year chosen, so its default moved (#163). No lowest year here: Ether checks it on
  // every save, hidden or not, and would refuse each one of an install that stored the 0.
  importFromYear: { kind: "number", default: 2020, max: 2100 },
  showUpcoming: { kind: "bool", default: false },
  excludeTags: { kind: "multiSelect", default: [] },
  excludeStudios: { kind: "multiSelect", default: [] },
  minMinutes: { kind: "number", default: 0 },
  minAge: { kind: "number", default: 0 },
  maxAge: { kind: "number", default: 0 },
  stashdbApiKey: { kind: "secret" },
  hintProviders: { kind: "bool", default: true },
  skipIndexers: { kind: "multiSelect", default: [] },
  awayMaxResolution: { kind: "select", default: "1080", options: ["1080", "720", "0"] },
  prepareAhead: { kind: "bool", default: true },
  packFavourites: { kind: "bool", default: true },
  packFavouritesNzbPerDay: { kind: "number", default: 40 },
  listGenders: { kind: "multiSelect", default: [], options: ["FEMALE", "MALE", "TRANSGENDER_FEMALE", "TRANSGENDER_MALE", "INTERSEX", "NON_BINARY"] },
  tpbHints: { kind: "bool", default: true },
  porntubeHints: { kind: "bool", default: true },
  asaHints: { kind: "bool", default: true },
  localScanMinutes: { kind: "number", default: 60 },
  localLossPercent: { kind: "number", default: 10 },
  localMissingDays: { kind: "number", default: 7 },
  localEditInApp: { kind: "bool", default: false },
  localEditViewer: { kind: "viewer" },
};
const ADDED_SINCE_V1: Record<string, Record<string, unknown>> = {
  stashdbScope: { kind: "select", default: null, options: ["whole", "fromYear", "recent"] },
  recentDays: { kind: "number", default: 30, min: 0, max: 365 },
  theporndbRecentDays: { kind: "number", default: 30, min: 0, max: 365 },
  keepUntouchedDays: { kind: "number", default: 30, min: 1, max: 365 },
  creatorSites: { kind: "select", default: "lookups", options: ["lookups", "false", "true"] },
  jav: { kind: "bool", default: false },
  movies: { kind: "bool", default: false },
  theporndbApiKey: { kind: "secret" },
  stashdbNotConnected: { kind: "readonly", default: "No API key" },
  stashdbStartImport: { kind: "readonly", default: "In setup" },
  theporndbNotConnected: { kind: "readonly", default: "No API token" },
};

describe("the settings' keys", () => {
  it("keep every key, kind, default, option value and bound of v1.0.0 and of those added since", () => {
    const declared = Object.fromEntries(
      fields.map((f) => {
        const { kind, options, min, max } = f as Field & { min?: number; max?: number };
        return [
          f.key,
          {
            kind,
            ...(Object.hasOwn(f, "default") ? { default: f.default } : {}),
            ...(options ? { options: options.map((o) => o.value) } : {}),
            ...(min !== undefined ? { min } : {}),
            ...(max !== undefined ? { max } : {}),
          },
        ];
      }),
    );
    assert.equal(fields.length, Object.keys(declared).length, "each key once");
    assert.deepEqual(declared, { ...V1_SETTINGS, ...ADDED_SINCE_V1 });
  });
});

describe("the settings an Owner sees", () => {
  // Each Catalogue source has its own tab; nothing folded under every tab (Ether draws an
  // `advanced` group at the foot of each one).
  it("are five tabs in the order an Owner decides, none folded", () => {
    assert.deepEqual(
      schema.groups.map((g) => [g.id, g.title, g.advanced === true]),
      [
        ["stashdb", "StashDB", false],
        ["theporndb", "ThePornDB", false],
        ["import", "What to import", false],
        ["playing", "Playing Scenes", false],
        ["local", "Local files", false],
      ],
    );
  });

  it("hold each tab's fields in order", () => {
    assert.deepEqual(labels("StashDB"), [
      // Shown only while no key is saved (#136): a tab cannot be hidden.
      "StashDB is not connected",
      // StashDB's Scope first, with no default (docs/stashdb-scopes; declared null, #90), its year, and its Recent days.
      "StashDB's Scope",
      "Released from (year)",
      "StashDB's days to import",
      // Where the import is started (#145): settings have no button of their own.
      "Start StashDB's import",
      // Shown only on StashDB's card on Ether's Integrations page: Ether prunes it from the drawer.
      "StashDB API key",
    ]);
    assert.deepEqual(
      field("stashdbScope").options!.find((o) => o.value === "recent"),
      { value: "recent", label: "Last N days" },
    );
    assert.deepEqual(labels("What to import"), [
      "Women",
      "Men",
      "Trans women",
      "Trans men",
      "Intersex people",
      "Non-binary people",
      // The ages read "Required genders, if any": beside the genders.
      "Youngest age",
      "Oldest age",
      "Leave out these Tags",
      "Leave out these Studios",
      "Shortest length (minutes)",
      "List Scenes before their release date",
      // Who is listed, beside the genders it follows when left empty.
      "Performers screens list",
      // The Rolling window (#67), shared by both sources.
      "Keep untouched Scenes for (days)",
    ]);
    assert.deepEqual(labels("ThePornDB"), [
      "ThePornDB is not connected",
      "ThePornDB's days to import",
      "ThePornDB's creator sites",
      "ThePornDB's JAV titles",
      "ThePornDB's movies",
      // Shown only on ThePornDB's card on Ether's Integrations page.
      "ThePornDB API token",
    ]);
    assert.deepEqual(labels("Playing Scenes"), [
      "Ask Hint providers",
      "TPB 4K Porn hints",
      "Porn Tube hints",
      "Adult Stremio addon hints",
      "Leave out these indexers",
      "Away from home, play first",
      "Prepare new Scenes ahead",
      "Read Favourites' Packs ahead of Play",
      "Usenet Packs read a day",
    ]);
    assert.deepEqual(labels("Local files"), [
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

  // A phone's control has room for about 34 characters, and cuts the rest off.
  it("say in a control only what a phone shows whole", () => {
    for (const f of fields) assert.ok((f.placeholder ?? "").length <= 34, `${f.key}: ${f.placeholder}`);
  });

  // Ether cuts a page's title and its description together where they do not fit beside its buttons, about 1,200 px wide.
  it("have pages whose descriptions leave room for the title", () => {
    const { en } = manifest.ether.strings;
    for (const key of ["statusDescription", "diagnosticsDescription", "localDescription"]) assert.ok(en[key]!.length <= 36, `${key}: ${en[key]}`);
  });

  // Its select has room for about 142 px at 1,200 px wide; "Last N days (set below)" took 152 and was cut (#196).
  it("name StashDB's Scopes in what the picker shows whole", () => {
    for (const o of field("stashdbScope").options!) assert.ok(o.label.length <= 20, o.label);
  });

  // They show before the first build and after it alike.
  it("say how StashDB's import starts in words true before and after the first build", () => {
    assert.equal(group("StashDB").description, "Which StashDB Scenes are imported ahead: those in the Scope you choose, none while it is not chosen.");
    assert.equal(field("stashdbStartImport").description, "The first import starts when you press Build the Catalogue in the plugin's setup, on its Overview tab.");
  });

  it("offer one Performers screens list, automatic when left empty, in place of six switches", () => {
    const list = field("listGenders");
    assert.deepEqual([list.kind, list.default, list.placeholder], ["multiSelect", [], "Automatic"]);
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

  it("say what each Scope imports, and warn before saving that a smaller one removes untouched Scenes (#68)", () => {
    assert.match(field("stashdbScope").description!, /A smaller Scope later removes untouched Scenes\./);
    assert.equal(field("importFromYear").description, "StashDB Scenes from this year on are imported ahead; older ones are looked up when a Viewer reaches them.");
    assert.match(field("importFromYear").description!, /StashDB/);
    assert.doesNotMatch(field("importFromYear").description!, /ThePornDB/);
    assert.equal(field("recentDays").description, "StashDB imports Scenes from that many recent days, then each new day. 0: none.");
    assert.match(field("recentDays").description!, /StashDB/);
    assert.doesNotMatch(field("recentDays").description!, /ThePornDB/);
    assert.equal(field("theporndbRecentDays").description, "ThePornDB imports Scenes from that many recent days, then each new day. 0: none.");
    assert.match(field("theporndbRecentDays").description!, /ThePornDB/);
    assert.doesNotMatch(field("theporndbRecentDays").description!, /StashDB/);
    assert.match(field("keepUntouchedDays").description!, /either source/);
  });

  it("say on each source's tab, while its key is not saved, where the key goes, and name no source on the settings both use", () => {
    for (const key of ["stashdbNotConnected", "theporndbNotConnected"]) assert.match(field(key).description!, /on its card on Ether's Integrations page\. Its settings then show here\.$/, key);
    for (const key of ["theporndbRecentDays", "creatorSites", "jav", "movies"]) assert.doesNotMatch(field(key).description!, /API token/, key);
    for (const key of ["showUpcoming", "excludeTags", "excludeStudios", "minMinutes"]) assert.doesNotMatch(field(key).description!, /StashDB/, key);
    for (const key of ["prepareAhead", "packFavourites", "tpbHints"]) assert.match(field(key).description!, /StashDB/, `${key} works on StashDB's Scenes or Favourites alone`);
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
      const text = field(key).description!.replace(/ 0: no limit\.$/, "");
      assert.equal(text.match(/[.!?](\s|$)/g)?.length, 1, text);
      assert.ok(text.length <= 90, `${key}: ${text.length} characters`);
    }
  });

  it("explain what a pack is where the Owner first meets the word, and use one word for each thing", () => {
    const first = fields.find((f) => /\bpacks?\b/i.test(`${f.label} ${f.description ?? ""}`))!;
    assert.match(first.description!, /A Pack is a Release that holds many Scenes/);
    for (const text of shown) assert.doesNotMatch(text, /prewarm|site rip|megapack|the owner\b/i);
    assert.match(field("prepareAhead").description!, /Prepared ahead/);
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

  // Ether v0.4.2-beta.10 refuses the package past it, links' addresses counted: a longer plugin id was enough (#213).
  it("keep a set-up step's body within the 300 characters Ether takes", () => {
    for (const s of setup.steps) assert.ok(s.body.length <= 300, `${s.key}: ${s.body.length} characters`);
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

  it("give every number field a default the plugin uses, and no help says what an empty field means", () => {
    for (const f of fields.filter((f) => f.kind === "number")) {
      assert.equal(typeof f.default, "number", f.key);
      assert.doesNotMatch(f.description ?? "", /empty/i, f.key);
    }
    // 0 turns a limit off, which its number does not say.
    for (const key of ["minAge", "maxAge", "minMinutes"]) assert.match(field(key).description!, / 0: no limit\.$/, key);
    assert.match(field("packFavouritesNzbPerDay").description!, / 0: /);
    assert.deepEqual([field("recentDays").default, field("theporndbRecentDays").default, field("keepUntouchedDays").default], [30, 30, 30]);
  });

  it("keep each warning, in one short sentence", () => {
    assert.match(field("stashdbScope").description!, /smaller Scope later removes untouched Scenes/);
    assert.match(field("stashdbScope").description!, /PostgreSQL/);
    assert.match(field("keepUntouchedDays").description!, /Ether's own apps/);
  });
});
