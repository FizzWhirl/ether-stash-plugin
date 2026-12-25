// Which of a source's Scenes may answer a search (`stash/search-words.ts`), held against Ether's own
// text search, written here as its source has it (`pluginitems/search.go`, `search_sqlite.go`,
// `browse_filters.go`, v0.4.2-beta.10): a Scene Ether would list is never put off.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { textMatches } from "../src/stash/browse-match.ts";
import { readingOf } from "../src/stash/search-words.ts";
import { tagFamily, understand } from "../src/stash/understand.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { withClock } from "../src/testing/theporndb-install.ts";
import { addLearned, readLearned, type Learned } from "../src/words/learned.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");

/** `unicode.ToLower`, letter by letter. */
const toLower = (s: string) => [...s].map((c) => String.fromCodePoint(c.toLowerCase().codePointAt(0)!)).join("");
/** `tokenizeSearchQuery`: runs of letters and digits of the lower-cased NFC text, 16 at most. */
function tokenizeSearchQuery(raw: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  for (const r of toLower(raw.normalize("NFC"))) {
    if (/[\p{L}\p{Nd}]/u.test(r)) cur += r;
    else if (cur) (tokens.push(cur), (cur = ""));
  }
  if (cur) tokens.push(cur);
  return tokens.slice(0, 16);
}
/** `searchTokenPrefix`. */
const searchTokenPrefix = (tok: string, i: number, n: number) => [...tok].length >= (i === n - 1 ? 3 : 4);
/** `plugin_search_text`. */
function etherFinds(query: string, text: string): boolean {
  const foldSearchText = (s: string) => toLower(s.normalize("NFD").replace(/\p{Mn}/gu, ""));
  const words = foldSearchText(text).split(/[^\p{L}\p{Nd}]+/u).filter(Boolean);
  const tokens = tokenizeSearchQuery(query);
  return tokens.length > 0 && tokens.every((t, i) => words.some((w) => w === foldSearchText(t) || (searchTokenPrefix(t, i, tokens.length) && w.startsWith(foldSearchText(t)))));
}
/** What Ether indexes of a Scene's item: its title, `searchFields` and people. */
function indexed(s: StashScene): string {
  const { title, fields = {} } = sceneToItem(s);
  const list = (v: unknown) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => (typeof x === "string" ? x : (x as { name: string }).name));
  return [title, ...list(fields.tags), ...list(fields.studio), ...list(fields.performers)].join(" ");
}

let made = 0;
interface Given { performers?: string[]; tags?: string[]; studio?: string; code?: string }
const scene = (title: string | null, { performers = [], tags = [], studio, code }: Given = {}): StashScene => ({
  ...FakeStashDB.scene(++made, T0), title, code: code ?? null,
  studio: studio ? { id: `st-${studio}`, name: studio, parent: null } : null,
  performers: performers.map((name) => ({ as: null, performer: { id: `p-${name}`, name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } })),
  tags: tags.map((name) => ({ id: `t-${name}`, name })),
});

const SCENES = () => [
  scene("Satin Vol.3"), scene("St.Patrick's Day"), scene("O'Brien Gloves"), scene("Red Room", { performers: ["A.J. Applegate"] }), scene("Satin Gloves"),
  scene("Satin.Gloves"), scene("Mom’s Kitchen-Table"), scene("Café Nuit", { tags: ["Très Chic"] }), scene("Cafe\u0301 Nuit"), scene("İstanbul Nights"), scene("ΟΔΟΣ ΣΑΣ"),
  scene("黑发（女）"), scene("1080p_Remaster 4K"), scene("S01E02: Part-2 (69)"), scene(null, { code: "ABC-123" }), scene(null), scene("Rock & Roll", { studio: "Big.City Films" }),
  scene("The Long Walk", { tags: ["Girl/Girl", "Rooftop"] }), scene("Vol", { performers: ["Ana-Maria D'Angelo"] }), scene("Kitchen Vol 3 with Jane Doe", { performers: ["Jane Doe"] }), scene("Reading"),
];
const SEARCHES = [
  "vol 3", "patrick", "st patrick", "st patrick's day", "o brien", "o'brien", "obrien", "a j applegate red", "a.j. applegate red", "aj applegate red", "Satin.Gloves", "satin gloves", "satin-gloves",
  "mom's kitchen", "moms kitchen", "mom s table", "kitchen-table", "cafe nuit", "café nuit", "tres chic", "istanbul", "İstanbul", "οδος σας", "ΟΔΟΣ", "黑发", "1080p", "remaster 4k", "s01e02 part 2", "69",
  "abc-123", "abc 123", "abc123", "untitled", "rock & roll", "rock and roll", "big city", "big.city roll", "girl/girl walk", "girl girl long", "the long walk", "d'angelo vol", "d angelo", "ana maria", "kit vol", "vol kit",
  "jane doe vol", "jane vol. 3", "bookish", "bookish room", "red bookish", "comfy satin", "satin comfy gloves", "trending satin", "...", "women over 30 satin", "satin 2019", "vol.", "new satin",
  "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen satin",
];
const LEARNED: Learned[] = [
  { phrase: "bookish", meaning: { kind: "tag", name: "Rooftop" }, at: T0, from: "bookish" },
  { phrase: "comfy", meaning: { kind: "filler" }, at: T0, from: "comfy satin" },
  { phrase: "a j", meaning: { kind: "performer", name: "A.J. Applegate" }, at: T0, from: "a j red", sure: true },
];

describe("whether a Scene a source found may answer the search", () => {
  it("puts off none that Ether would list, read or as typed, learned words included", withClock(T0, async () => {
    let listed = 0;
    let off = 0;
    for (const learned of [[], LEARNED]) {
      for (const names of [true, false]) {
        const scenes = SCENES();
        const db = new FakeStashDB();
        db.scenes = scenes;
        const h = new MemoryHost();
        await addLearned(h.kv, learned, T0);
        for (const q of SEARCHES) {
          const { library, words } = readingOf(h, q, db, names);
          const may = await words.answers(scenes);
          // As the finder reads it, whatever of the names the library has already.
          const read = names ? (await Promise.all([true, false].map(async (has) => understand(q, library.lookup, async () => has, { learned: await readLearned(h.kv, T0) })))).filter((u) => u !== null) : [];
          for (const s of scenes) {
            const on = sceneToItem(s).fields!.tags as string[];
            // The reading's Tags are criteria of the list; its other names are left out here.
            const finds = etherFinds(q, indexed(s)) || read.some((u) => (u.text === "" || etherFinds(u.text, indexed(s))) && u.tags.every((t) => tagFamily(t, on).some((x) => on.includes(x))));
            if (finds) (listed++, assert.ok(may.has(s.id), `"${q}" lists "${indexed(s)}"${learned.length > 0 ? ", learned" : ""}`));
            if (!may.has(s.id)) off++;
          }
        }
      }
    }
    assert.ok(listed > 200 && off > 1_000, `${listed} listed, ${off} put off`);
  }));

  it("tells a list's text as Ether does", () => {
    for (const s of SCENES()) for (const q of SEARCHES) {
      if (tokenizeSearchQuery(q).length > 0) assert.equal(textMatches(q, sceneToItem(s)), etherFinds(q, indexed(s)), `"${q}" of "${indexed(s)}"`);
    }
  });

  it("puts off none while StashDB cannot say what the words name", withClock(T0, async () => {
    const scenes = SCENES();
    const db = new FakeStashDB();
    db.phrasesFail = true;
    // "blonde" is read without StashDB.
    for (const q of ["jane doe vol", "blonde jane"]) assert.equal((await readingOf(new MemoryHost(), q, db, true).words.answers(scenes)).size, scenes.length, q);
  }));
});
