// A search that says whose age (docs/rules-ages/spec.md, "Search"; grilling note 11): a gender
// word directly beside an age phrase asks that gender's Performers, "no", "without" or "not"
// before it turns it round, and where it is not plain whose age is meant, or whether it is turned
// round, the search reads as it did before gender words.

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { ITEM_SHAPE, sceneToItem } from "../src/catalogue/item.ts";
import { STATE_KEY } from "../src/catalogue/job.ts";
import { emptyState } from "../src/catalogue/state.ts";
import type { EtherBrowseQuery } from "../src/host.ts";
import { countLibrary } from "../src/stash/counts.ts";
import { answer } from "../src/stash/graphql.ts";
import { walkFromForTest } from "../src/stash/paging.ts";
import { seeded } from "../src/stash/random-scenes.ts";
import { planLists } from "../src/stash/scene-finder.ts";
import { sceneQuery } from "../src/stash/scenes.ts";
import { fold, understand, type GenderAges, type LibraryHas, type Meaning, type PhraseAnswer, type PhraseLookup } from "../src/stash/understand.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

/** A StashDB that knows these names, and nothing else. */
function knowing(names: { studios?: string[]; tags?: string[]; performers?: string[] }): PhraseLookup {
  const named = (list: string[] | undefined, key: string) => (list ?? []).filter((name) => fold(name) === key).map((name) => ({ name }));
  return async (phrases) =>
    new Map(
      phrases.flatMap((p): [string, PhraseAnswer][] => {
        const a = { tag: named(names.tags, p.key)[0] ?? null, performers: named(names.performers, p.key), studios: named(names.studios, p.key) };
        return a.tag || a.performers.length > 0 || a.studios.length > 0 ? [[p.key, a]] : [];
      }),
    );
}
const noNames = knowing({});
const inLibrary = async () => true;

/** What a search asks of the catalogue; "as typed" when nothing in it was read. */
interface Asked {
  /** Each gender's age (`no`: its opposite). */
  whose: GenderAges[];
  /** The Featured Performers' ages. */
  ages: [number, number] | null;
  /** The words left for the text search. */
  text: string;
  /** The Studios, Tags and Performers named. */
  names: string[];
}
async function meaning(q: string, lookup: PhraseLookup = noNames, has: LibraryHas = inLibrary): Promise<Asked | "as typed"> {
  const m = await understand(q, lookup, has);
  if (!m) return "as typed";
  return { whose: m.genderAges ?? [], ages: m.ages && [m.ages.lo, m.ages.hi], text: m.text, names: [...m.studios.map((s) => s.name), ...m.tags, ...m.performers] };
}
const F = "FEMALE";
const M = "MALE";
const TF = "TRANSGENDER_FEMALE";
const TM = "TRANSGENDER_MALE";
const of = (gender: string, lo: number, hi: number): GenderAges => ({ gender, lo, hi });
const no = (gender: string, lo: number, hi: number): GenderAges => ({ gender, lo, hi, not: true });
/** No Performer of the gender at all. */
const none = (gender: string): GenderAges => ({ gender, lo: 18, hi: 120, not: true, atAll: true });
/** The search asks these genders' ages, and nothing else but the text given. */
const whose = async (q: string, ages: GenderAges[], text = "") => assert.deepEqual(await meaning(q), { whose: ages, ages: null, text, names: [] }, q);
/** The search binds no gender: it asks the Featured Performers' ages (none: null), with the text given. */
const unbound = async (q: string, ages: [number, number] | null, text = "") => assert.deepEqual(await meaning(q), { whose: [], ages, text, names: [] }, q);
const asTyped = async (q: string) => assert.equal(await meaning(q), "as typed", q);

describe("a gender word beside an age phrase", () => {
  it("binds the phrase to its gender, each approved word, and is no longer a word of the search", async () => {
    const words: Record<string, string[]> = {
      FEMALE: ["woman", "women", "girl", "girls", "female", "females", "lady", "ladies"],
      MALE: ["man", "men", "guy", "guys", "male", "males"],
      TRANSGENDER_FEMALE: ["trans woman", "trans women", "transwoman", "transwomen", "trans-woman", "trans-women"],
      TRANSGENDER_MALE: ["trans man", "trans men", "transman", "transmen", "trans-man", "trans-men"],
      INTERSEX: ["intersex"],
      NON_BINARY: ["non-binary", "nonbinary", "non binary"],
    };
    for (const [gender, list] of Object.entries(words)) {
      for (const w of list) {
        await whose(`${w} under 30`, [of(gender, 18, 29)]);
        await whose(`over 40 ${w}`, [of(gender, 41, 120)]);
      }
    }
    await whose("Women, Under 30", [of(F, 18, 29)]);
  });

  it("binds before or after every kind of age phrase", async () => {
    await whose("18 year old girls", [of(F, 18, 18)]);
    await whose("men 25 to 30 years old", [of(M, 25, 30)]);
    await whose("women aged 20 to 25", [of(F, 20, 25)]);
    await whose("guys 40+", [of(M, 40, 120)]);
    await whose("women <30", [of(F, 18, 29)]);
    await whose("men at least 50", [of(M, 50, 120)]);
    await whose("men 25 or older", [of(M, 25, 120)]);
    await whose("women between 20 and 25", [of(F, 20, 25)]);
    await whose("women 20-25", [of(F, 20, 25)]);
    await whose("women 18 to 25", [of(F, 18, 25)]);
    await whose("men younger than 30", [of(M, 18, 29)]);
    await whose("ladies at most 30", [of(F, 18, 30)]);
    await whose("men aged 40", [of(M, 40, 40)]);
    await whose("girls 18 yo", [of(F, 18, 18)]);
    await whose("women aged 40", [of(F, 40, 40)]);
    await whose("girls 18 years old", [of(F, 18, 18)]);
    await whose("men 18 and 21 years old", [of(M, 18, 21)]);
    await whose("all men over 50", [of(M, 51, 120)]);
    await whose("woman 40 year old", [of(F, 40, 40)]);
  });

  it("binds only an age that says it is one: beside a bare number, \"teen\" or a decade the gender word stays a word", async () => {
    await unbound("girls 18", [18, 18]);
    await unbound("women 40", [40, 40]);
    await unbound("40 women", [40, 40]);
    await unbound("men 30 minutes", [30, 30], "men minutes");
    await unbound("female 30 minutes", [30, 30], "female minutes");
    await unbound("girls 25 minutes", [25, 25], "minutes");
    await unbound("girl 21 sextury", [21, 21], "sextury");
    await unbound("three men 30", [30, 30], "three men");
    await unbound("mom and girl 40", [40, 40], "mom");
    await unbound("team skeet girls 18", [18, 18], "team skeet");
    await asTyped("women 40 men 50");
    await unbound("teen girls", [18, 19]);
    await unbound("girls teen", [18, 19]);
    await unbound("women 20s", [20, 29]);
    await unbound("40s men", [40, 49], "men");
    await unbound("all girls 18", [18, 18]);
    await unbound("girls only 18", [18, 18]);
    await unbound("young girl 18 old man 60", [18, 18], "young man 60");
    await unbound("women in their 20s", [20, 29]);
    // Two numbers joined by "and" are a range, as they were, and say no more than a bare number does.
    await unbound("women 18 and 21", [18, 21]);
    await unbound("18 and 21 men", [18, 21], "men");
    await whose("women between 18 and 21", [of(F, 18, 21)]);
  });

  it("binds no age whose number a unit follows: so many minutes, inches or scenes are no age", async () => {
    await unbound("women under 30 minutes", [18, 29], "minutes");
    await unbound("no men over 50 minutes", [51, 120], "no men minutes");
    await unbound("girl over 18 inches", [19, 120], "inches");
    await unbound("men under 30 lbs", [18, 29], "men lbs");
    await unbound("men over 40 scenes", [41, 120], "men");
    await unbound("not women over 20 times", [21, 120], "times");
    await unbound("guys at least 30 min", [30, 120], "guys min");
    await unbound("under 30 minutes women", [18, 29], "minutes");
    await unbound("men 20 years later", [20, 20], "men later");
    await unbound("woman 30 years experience", [30, 30], "experience");
    await unbound("no men 20 years ago", [20, 20], "no men ago");
    // Nearly a unit: the age binds.
    await named("women under 30 anal", ["Anal"], null, [of(F, 18, 29)]);
    await whose("women under 30 years old", [of(F, 18, 29)]);
    await whose("men over 50 years", [of(M, 51, 120)]);
    await whose("women min 25", [of(F, 25, 120)]);
    await whose("men 20 years old and later", [of(M, 20, 20)], "later");
    await unbound("women under 30 minute men over 50", [51, 29], "minute men");
    await whose("pool 30 minutes with men over 50", [of(M, 51, 120)], "pool 30 minutes");
    await whose("minutes of women under 30", [of(F, 18, 29)], "minutes");
  });

  it("binds a gender word only as typed", async () => {
    await unbound("girl's under 30", [18, 29]);
    await unbound("guy's over 40", [41, 120], "guy's");
    await unbound("men's under 30", [18, 29], "men's");
    await unbound("wo.men under 30", [18, 29]);
    await unbound("m.e.n under 30", [18, 29], "m.e.n");
    await unbound("under 30 girl's", [18, 29]);
    await unbound("no man's over 50", [51, 120], "no man's");
    await unbound("womens under 30", [18, 29], "womens");
    await unbound("gentlemen over 50", [51, 120], "gentlemen");
    await unbound("x-men under 30", [18, 29], "x-men");
  });

  it("binds a two-word gender as one gender, never as its second word", async () => {
    await whose("trans women 18 to 25", [of(TF, 18, 25)]);
    await whose("over 30 trans men", [of(TM, 31, 120)]);
    await whose("trans man under 30", [of(TM, 18, 29)]);
    await whose("no trans-men over 50", [no(TM, 51, 120)]);
    await whose("under 30 non binary", [of("NON_BINARY", 18, 29)]);
    // Nearly a two-word gender, or one of the approved spellings.
    // A one-word gender directly after the first word of a pair is the pair or nothing.
    await unbound("trans girls under 30", [18, 29], "trans");
    await unbound("trans ladies over 40", [41, 120], "trans");
    await unbound("trans female under 30", [18, 29], "trans female");
    await unbound("trans guy over 30", [31, 120], "trans guy");
    await unbound("trans male over 30", [31, 120], "trans male");
    await unbound("non men under 30", [18, 29], "non men");
    await unbound("under 30 trans girls", [18, 29], "trans");
    await whose("trans scenes women under 30", [of(F, 18, 29)], "trans");
    await unbound("women trans under 30", [18, 29], "trans");
    await unbound("trans-girls under 30", [18, 29], "trans-girls");
    await unbound("non-women under 30", [18, 29], "non-women");
    await unbound("binary under 30", [18, 29], "binary");
    await unbound("non stop binary under 30", [18, 29], "non stop binary");
    await unbound("inter-sex under 30", [18, 29], "inter-sex");
  });

  it("gives two genders each their own age, whichever side the words are on", async () => {
    await whose("women under 30 men over 50", [of(F, 18, 29), of(M, 51, 120)]);
    await whose("18 year old girls 50 year old men", [of(F, 18, 18), of(M, 50, 50)]);
    await whose("under 30 women over 50 men", [of(F, 18, 29), of(M, 51, 120)]);
    await whose("over 50 men under 30 women", [of(M, 51, 120), of(F, 18, 29)]);
    await whose("20-25 women 30-40 men", [of(F, 20, 25), of(M, 30, 40)]);
    await whose("women under 30 in pool with men over 50", [of(F, 18, 29), of(M, 51, 120)], "pool");
    await whose("under 30 women and over 50 men", [of(F, 18, 29), of(M, 51, 120)]);
    await whose("women over 20 women under 25", [of(F, 21, 24)]);
  });

  it("shares one gender word between phrases directly side by side", async () => {
    await whose("women over 20 under 25", [of(F, 21, 24)]);
    await whose("over 20 under 25 women", [of(F, 21, 24)]);
  });

  it("binds nothing when one gender's ages leave no age that is all of them", async () => {
    await unbound("woman under 25 woman over 50", [51, 24]);
    await unbound("women under 30 over 50", [51, 29]);
    await unbound("women under 30 over 40", [41, 29]);
    await unbound("over 50 under 30 men", [51, 29], "men");
    await unbound("women and men under 30 men over 50", [51, 29], "men men");
    await unbound("men under 18", [18, 17], "men");
    await unbound("no men under 18", [18, 17], "no men");
    // Every age asked of a gender is one the same search leaves out for it.
    await unbound("men over 50 no men over 30", [51, 120], "men no men");
    // Nearly: one age is left, or the two are different genders'.
    await whose("women under 31 over 29", [of(F, 30, 30)]);
    await whose("women under 25 men over 50", [of(F, 18, 24), of(M, 51, 120)]);
    await whose("men over 30 no men over 50", [of(M, 31, 120), no(M, 51, 120)]);
    await whose("men over 50 no women over 30", [of(M, 51, 120), no(F, 31, 120)]);
  });

  it("shares the phrase between gender words joined by \"and\" or \"or\"", async () => {
    await whose("men and women under 30", [of(M, 18, 29), of(F, 18, 29)]);
    await whose("under 30 men or women", [of(M, 18, 29), of(F, 18, 29)]);
    await whose("trans women and men over 40", [of(TF, 41, 120), of(M, 41, 120)]);
    await whose("men and women and trans men under 30", [of(M, 18, 29), of(F, 18, 29), of(TM, 18, 29)]);
    await whose("women & men under 30", [of(F, 18, 29), of(M, 18, 29)]);
    await whose("women / men under 30", [of(F, 18, 29), of(M, 18, 29)]);
    await whose("over 40 women + men", [of(F, 41, 120), of(M, 41, 120)]);
    await whose("women/men under 30", [of(F, 18, 29), of(M, 18, 29)]);
    await whose("men+women under 30", [of(M, 18, 29), of(F, 18, 29)]);
    await whose("no guys&girls over 50", [no(M, 51, 120), no(F, 51, 120)]);
    await whose("women/men/trans-women under 30", [of(F, 18, 29), of(M, 18, 29), of(TF, 18, 29)]);
    // A word that joins a gender word to something else: the whole search binds nothing.
    await unbound("men/women/trans women over 30", [31, 120], "men/women/trans");
    await unbound("men/trans and women over 30", [31, 120], "men/trans");
    await unbound("women over 30 and men/trans", [31, 120], "men/trans");
    await unbound("women/boys with men over 50", [51, 120], "women/boys men");
    await unbound("trans/non and women under 30", [18, 29], "trans/non");
    await unbound("trans women/men under 30", [18, 29], "trans women/men");
    // Nearly: a joined word with no gender word in it.
    await whose("anal/oral with women under 30", [of(F, 18, 29)], "anal/oral");
    await unbound("boy/girl with women under 30", [18, 29], "boy/girl");
    // Nearly joined.
    await unbound("women/boys under 30", [18, 29], "women/boys");
    await unbound("women-men under 30", [18, 29], "women-men");
    await unbound("women x men under 30", [18, 29], "men");
    await unbound("men with women under 30", [18, 29], "men");
    await unbound("men and boys under 30", [18, 29], "men boys");
    await unbound("men women under 30", [18, 29], "men");
  });

  it("binds nothing in the whole search where one part of it is not plain", async () => {
    // A gender word that takes no age.
    await unbound("women and not men under 30", [18, 29], "men");
    await unbound("women but not men under 30", [18, 29], "men");
    await unbound("girls kissing men over 50", [51, 120], "kissing men");
    await unbound("women under 30 pool guys", [18, 29], "pool guys");
    // An age that says it is one, and is no gender's.
    await unbound("women under 30 pool over 40", [41, 29], "pool");
    await unbound("under 30 pool men over 50", [51, 29], "pool men");
    // "Trans" or "non" before a gender that is not their approved pair.
    await unbound("non trans women under 30", [18, 29], "non trans");
    await unbound("trans girls under 30 men over 50", [51, 29], "trans men");
    // Beside an age that does not say it is one, the rest still binds.
    await assert.doesNotReject(async () => assert.deepEqual(await meaning("teen women under 30"), { whose: [of(F, 18, 29)], ages: [18, 19], text: "", names: [] }));
  });

  it("binds nothing where it is not plain whose age is meant", async () => {
    await unbound("women under 30 men", [18, 29], "men");
    await unbound("under 30 men over 50", [51, 29], "men");
    await unbound("18 year old girls men over 50", [51, 18], "men");
    await unbound("under 30 women and men over 50", [51, 29], "men");
    await unbound("men under 30 women over 50 guys", [51, 29], "men guys");
  });

  it("leaves a gender word that is not directly beside an age phrase as a word", async () => {
    await unbound("girls kissing 25 minutes", [25, 25], "kissing minutes");
    await asTyped("girls kissing");
    await asTyped("male massage");
    await unbound("men at work 2019", null, "men work");
    await asTyped("69 women");
    await unbound("women kissing under 30", [18, 29], "kissing");
  });

  it("does not bind the words left out on purpose", async () => {
    for (const w of ["boy", "boys", "milf", "babes", "chicks", "dudes", "shemale", "femboy", "her", "his", "performers"]) {
      assert.deepEqual([(await understand(`${w} under 30`, noNames, inLibrary))?.genderAges, (await understand(`over 40 ${w}`, noNames, inLibrary))?.genderAges], [undefined, undefined], w);
    }
    await unbound("boys under 30", [18, 29], "boys");
    await unbound("teen boys", [18, 19], "boys");
  });
});

describe("\"no\", \"without\" and \"not\" before a gender's age", () => {
  it("turn it round", async () => {
    await whose("no men over 50", [no(M, 51, 120)]);
    await whose("without men over 50", [no(M, 51, 120)]);
    await whose("not men over 50", [no(M, 51, 120)]);
    await whose("no trans women under 25", [no(TF, 18, 24)]);
    await whose("no over 50 men", [no(M, 51, 120)]);
    await whose("women under 30 no men over 50", [of(F, 18, 29), no(M, 51, 120)]);
    await whose("women under 30 not all men over 50", [of(F, 18, 29), no(M, 51, 120)]);
    await whose("no men over 50 no men under 20", [no(M, 51, 120), no(M, 18, 19)]);
    await whose("men over 30 no men over 50", [of(M, 31, 120), no(M, 51, 120)]);
  });

  it("turn round each gender joined to it", async () => {
    await whose("no men or women over 50", [no(M, 51, 120), no(F, 51, 120)]);
    await whose("without men and women under 20", [no(M, 18, 19), no(F, 18, 19)]);
  });

  it("bind nothing before two ages side by side: none between them, or none in either?", async () => {
    await unbound("no men over 20 under 30", [21, 29], "no men");
    await unbound("no women or men over 50 under 60", [51, 59], "no men");
    await unbound("no men under 30 over 50", [51, 29], "no men");
    await unbound("without men and women under 20 over 50", [51, 19], "without men");
    await unbound("no over 20 under 30 men", [21, 29], "no men");
    await unbound("no women under 30 or men over 20 under 25", [21, 24], "no men");
    await unbound("women under 30 no men over 20 under 25", [21, 24], "no men");
    // Nearly: each age has its own negation word, or no negation at all.
    await whose("no men under 20 no men over 50", [no(M, 18, 19), no(M, 51, 120)]);
    await whose("men over 20 under 30", [of(M, 21, 29)]);
  });

  it("carry across \"or\" to the next gender's age, and leave the one after \"and\" unbound", async () => {
    await whose("no women under 30 or men over 50", [no(F, 18, 29), no(M, 51, 120)]);
    await whose("no women under 30 or men over 50 or trans women over 40", [no(F, 18, 29), no(M, 51, 120), no(TF, 41, 120)]);
    await whose("without under 30 women or over 50 men", [no(F, 18, 29), no(M, 51, 120)]);
    await whose("no woman under 30 or a man over 50", [no(F, 18, 29), no(M, 51, 120)]);
    await whose("no women under 30 or any men over 50", [no(F, 18, 29), no(M, 51, 120)]);
    await whose("no men over 50 no men under 20", [no(M, 51, 120), no(M, 18, 19)]);
    await whose("no women under 30 not men over 50", [no(F, 18, 29), no(M, 51, 120)]);
    // After "and", "nor" or nothing, is the next one turned round too? The whole search binds nothing.
    await unbound("no women under 30 and men over 50", [51, 29], "no men");
    await unbound("no women under 30 & men over 50", [51, 29], "no men");
    await unbound("no women under 30 nor men over 50", [51, 29], "no men");
    await unbound("no men over 50 women under 30", [51, 29], "no men");
    await unbound("no women under 30 or over 50", [51, 29], "no");
    await unbound("no women under 30 or men over 50 and guys under 60", [51, 29], "no men guys");
    // Nothing to carry: neither is turned round.
    await whose("women under 30 or men over 50", [of(F, 18, 29), of(M, 51, 120)]);
    await whose("women under 30 and men over 50", [of(F, 18, 29), of(M, 51, 120)]);
    // Nearly: another word after "or".
    await unbound("no women under 30 or older men over 50", [51, 29], "no older men");
  });

  it("are no negation directly after \"or\": the phrase binds nothing", async () => {
    await unbound("hot or not girls under 25", [18, 24], "hot");
    await unbound("believe it or not women over 60", [61, 120], "believe");
    await unbound("men or no men over 50", [51, 120], "men no men");
  });

  it("bind nothing with a gender word left over directly before them", async () => {
    await unbound("women not men under 30", [18, 29], "men");
    await unbound("girls no guys over 40", [41, 120], "no guys");
    await unbound("women without all men under 30", [18, 29], "without all men");
    // Nearly: the word before belongs to an age of its own.
    await whose("under 30 women no men over 50", [of(F, 18, 29), no(M, 51, 120)]);
  });

  it("are found before the whole phrase, \"all\", \"every\", \"both\" and \"each\" included", async () => {
    await whose("no all girls under 30", [no(F, 18, 29)]);
    await whose("without every man over 50", [no(M, 51, 120)]);
    await whose("no both women under 25", [no(F, 18, 24)]);
    await whose("without each one over 50 men", [no(M, 51, 120)]);
    await whose("no all trans women 18 to 25", [no(TF, 18, 25)]);
  });

  it("are found past the quiet words and the punctuation between", async () => {
    await whose("not a girl under 30", [no(F, 18, 29)]);
    await whose("no - men over 50", [no(M, 51, 120)]);
    await whose("no, men over 50", [no(M, 51, 120)]);
    await whose("without the men over 50", [no(M, 51, 120)]);
    await whose("no scenes with men over 50", [no(M, 51, 120)]);
    await whose("not with all men over 50", [no(M, 51, 120)]);
    // "any" and "more" too (the Owner's, for a negation's reach only): the negation takes them.
    await whose("without any men over 50", [no(M, 51, 120)]);
    await whose("no more men over 50", [no(M, 51, 120)]);
    await whose("not any more girls under 25", [no(F, 18, 24)]);
  });

  it("bind nothing when another word stands between: the search reads as it did", async () => {
    await unbound("no old men over 50", [51, 120], "no old men");
    await unbound("no condom men over 50", [51, 120], "no condom men");
    await unbound("no condom all girls under 30", [18, 29], "no condom");
    await unbound("no all natural girls under 30", [18, 29], "no all natural");
    await unbound("not safe for work men over 50", [51, 120], "safe work men");
    await unbound("no many men over 50", [51, 120], "no many men");
    await unbound("no anymore men over 50", [51, 120], "no anymore men");
    await unbound("women under 30 no condom men over 50", [51, 29], "no condom men");
  });

  it("are words as before anywhere else", async () => {
    await asTyped("no condom");
    await asTyped("without condom");
    await asTyped("why not women");
    await unbound("no under 30", [18, 29], "no");
    await unbound("not under 30", [18, 29]);
    await unbound("not safe for work 30", [30, 30], "safe work");
    await unbound("not men's club over 50", [51, 120], "men's club");
    await unbound("not men 30", [30, 30], "men");
    await unbound("no all girls 18", [18, 18], "no");
    await unbound("no girls 25 minutes", [25, 25], "no minutes");
    await unbound("no every performer under 30", [18, 29], "no");
    await unbound("no boys under 30", [18, 29], "no boys");
    await unbound("men over 50 no condom", [51, 120], "men no condom");
  });
});

const stashdb = knowing({
  studios: ["Women Seeking Women", "Team Skeet", "Female Agent", "Girls Gone Wild", "Men Over 30", "Not Men's Club", "Over 40 Club"],
  tags: ["Mature Women", "Intersex", "Trans Women", "No Men", "Anal"],
  performers: ["Lady Dee"],
});
/** What a search asks where StashDB knows those names: the names, then the Featured Performers' ages, each gender's, and the text. */
const named = async (q: string, names: string[], ages: [number, number] | null, whose: GenderAges[] = [], text = "", lookup: PhraseLookup = stashdb, has: LibraryHas = inLibrary) =>
  assert.deepEqual(await meaning(q, lookup, has), { whose, ages, text, names }, q);

describe("a gender word that belongs to a name StashDB knows", () => {
  it("stays with the name, and the age beside it is read with no gender", async () => {
    await named("women seeking women over 40", ["Women Seeking Women"], [41, 120]);
    await named("mature women under 30", ["Mature Women"], [18, 29]);
    await named("over 30 lady dee", ["Lady Dee"], [31, 120]);
    await named("no women seeking women over 40", ["Women Seeking Women"], [41, 120], [], "no");
    await named("no men over 50", ["No Men"], [51, 120]);
    await named("not men's club over 50", ["Not Men's Club"], [51, 120]);
    await named("mature women under 30 men", ["Mature Women"], [18, 29], [], "men");
  });

  it("stays with a name that holds the age's words too, which is then no age", async () => {
    await named("men over 30 anal", ["Men Over 30", "Anal"], null);
    await named("men over 30", ["Men Over 30"], null);
    // Not with a negation word directly before it: is it the Studio, or no man over 30? Neither is bound.
    await named("no men over 30", [], [31, 120], [], "no men", knowing({ studios: ["Men Over 30"] }));
    await named("not men over 30 anal", ["Anal"], [31, 120], [], "men");
    await named("without men over 30", [], [31, 120], [], "without men");
    const studio = knowing({ studios: ["Men Over 30"] });
    await named("without any men over 30", [], [31, 120], [], "without any men", studio);
    await named("no women under 25 or men over 30", [], [31, 24], [], "no men", studio);
    await named("no men over 30 or women under 25", [], [31, 24], [], "no men", studio);
    await named("anal men over 30", ["Men Over 30", "Anal"], null);
    // Nearly: no such name here, another gender's name, a name of the age's words alone.
    await named("men over 30 anal", ["Anal"], null, [of(M, 31, 120)], "", knowing({ tags: ["Anal"] }));
    await named("men over 30 anal", ["Anal"], null, [of(M, 31, 120)], "", stashdb, async (field) => field === "tags");
    await named("women over 30 anal", ["Anal"], null, [of(F, 31, 120)]);
    await named("men over 40 anal", ["Anal"], null, [of(M, 41, 120)]);
    await named("over 40 club", [], [41, 120], [], "club");
  });

  it("leaves the search with no gender's age when another gender word could take one beside the name", async () => {
    // The name is kept, and the rest is read as it was before gender words.
    await named("men over 30 women under 25", ["Men Over 30"], [18, 24]);
    await named("women under 25 men over 30", ["Men Over 30"], [18, 24]);
    await named("men over 30 no women under 25", ["Men Over 30"], [18, 24], [], "no");
    await named("women seeking women men over 50", ["Women Seeking Women"], [51, 120], [], "men");
    await named("women seeking women over 40 men over 50", ["Women Seeking Women"], [51, 120], [], "men");
    await named("mature women under 30 and men over 50", ["Mature Women"], [51, 29], [], "men");
    await named("lady dee with men over 50", ["Lady Dee"], [51, 120], [], "men");
    // Nearly: a name with no gender word and no age's words in it.
    await named("team skeet women under 25", ["Team Skeet"], null, [of(F, 18, 24)]);
  });

  it("is no name's when StashDB and the library do not know the name: the word before it is one the search does not understand", async () => {
    await named("seeking women over 40", [], [41, 120], [], "seeking");
    await named("mature women under 30", [], [18, 29], [], "mature", noNames);
    await named("mature women under 30", [], [18, 29], [], "mature", stashdb, async () => false);
    await named("women seeking men over 40", [], [41, 120], [], "seeking men");
    // Nearly: a known name before it, with no gender word of its own.
    await named("team skeet women over 40", ["Team Skeet"], null, [of(F, 41, 120)]);
  });

  it("is the age's when the name is the gender word alone", async () => {
    await named("intersex under 30", [], null, [of("INTERSEX", 18, 29)]);
    await named("trans women 18 to 25", [], null, [of(TF, 18, 25)]);
  });

  it("reads the names that nearly fit as before", async () => {
    await named("Mature Women 40", ["Mature Women"], [40, 40]);
    await named("women seeking women 40", ["Women Seeking Women"], [40, 40]);
    await named("team skeet girls 18", ["Team Skeet"], [18, 18]);
    await named("female agent 25", ["Female Agent"], [25, 25]);
    await named("Girls Gone Wild 18", ["Girls Gone Wild"], [18, 18]);
    await named("girls gone wild under 30", ["Girls Gone Wild"], [18, 29]);
    await named("no man's land 25", [], [25, 25], [], "no man's land");
    await named("without a condom 30", [], [30, 30], [], "without condom");
    for (const q of ["women 40 men 50", "2 girls 1 cup", "girls 4k", "women 1080p", "men 2024"]) {
      const m = await understand(q, stashdb, inLibrary);
      assert.deepEqual([m?.ages ?? null, m?.genderAges], [null, undefined], `${q}: no age`);
    }
  });
});

describe("\"no\", \"without\" and \"not\" before a gender word with no age", () => {
  const tags = knowing({ tags: ["Lesbian", "Orgy", "Threesome"], studios: ["No Man's Land", "No Men Allowed"] });
  /** The search reads as it did before gender words. */
  const asBefore = async (q: string, lookup: PhraseLookup = tags) => {
    assert.deepEqual(await understand(q, lookup, inLibrary), await understand(q, lookup, inLibrary, { genderAges: false }), q);
    assert.equal((await understand(q, lookup, inLibrary))?.genderAges, undefined, q);
  };

  it("leave out every Scene with a Performer of that gender", async () => {
    await whose("no men", [none(M)]);
    await whose("without men", [none(M)]);
    await whose("not men", [none(M)]);
    await whose("no man", [none(M)]);
    await whose("no guys", [none(M)]);
    await whose("no trans women", [none(TF)]);
    await whose("no women", [none(F)]);
    // "any" and "more" are the negation's, as they are before a gender's age.
    await whose("without any men", [none(M)]);
    await whose("no more men", [none(M)]);
  });

  it("leave out each gender joined to it", async () => {
    await whose("no men or trans men", [none(M), none(TM)]);
    await whose("no men and trans men", [none(M), none(TM)]);
    await whose("no men no trans men", [none(M), none(TM)]);
    await whose("no men no guys", [none(M)]);
  });

  it("read beside a name StashDB and the library know, and beside a gender's age", async () => {
    await named("lesbian no men", ["Lesbian"], null, [none(M)], "", tags);
    await named("lesbian without men", ["Lesbian"], null, [none(M)], "", tags);
    await named("threesome no men", ["Threesome"], null, [none(M)], "", tags);
    await named("orgy no trans women", ["Orgy"], null, [none(TF)], "", tags);
    await named("no men lesbian", ["Lesbian"], null, [none(M)], "", tags);
    await whose("women under 30 no men", [of(F, 18, 29), none(M)]);
    await whose("no men over 50 no trans women", [no(M, 51, 120), none(TF)]);
  });

  it("are the age reading when an age stands beside the gender word", async () => {
    await named("orgy no man over 40", ["Orgy"], null, [no(M, 41, 120)], "", tags);
    await whose("no men over 40", [no(M, 41, 120)]);
    await whose("no over 40 men", [no(M, 41, 120)]);
  });

  it("read as before gender words when the search is not plain", async () => {
    // A word beside it that the search does not understand: here no Tag is known.
    await asBefore("lesbian no men", noNames);
    await asBefore("no men allowed", noNames);
    await asBefore("why not women");
    await asBefore("except no men");
    // A gender word left over, or one the negation does not stand directly before.
    await asBefore("men no women");
    await asBefore("no men women");
    await asBefore("no old men");
    await asBefore("no men women under 30");
    await asBefore("no men over 50 or women");
    await asBefore("hot or not men");
    // A sign before the gender word, "trans" before a gender that is not its pair, "nor".
    await asBefore("no -men");
    await asBefore("no trans girls");
    await asBefore("no men nor women");
    // A number that does not say it is an age directly after: "no girls 25 minutes".
    await asBefore("no girls 25 minutes");
    await asBefore("no men 30");
    // The gender asked for and left out at once.
    await asBefore("men over 50 no men");
    // An age with no gender word beside it.
    await asBefore("under 30 no men");
  });

  it("stay with a name StashDB knows", async () => {
    await named("no men", ["No Men"], null);
    await named("lesbian no men", ["No Men"], null, [], "lesbian");
    await named("no men allowed", ["No Men Allowed"], null, [], "", tags);
    await named("no man's land", ["No Man's Land"], null, [], "", tags);
    await named("lesbian no man's land", ["No Man's Land", "Lesbian"], null, [], "", tags);
  });

  it("change nothing for a gender word with no negation and no age", async () => {
    for (const q of ["lesbian men", "girls kissing", "men", "women", "lesbian girls", "trans women", "threesome men and women", "men or women"]) await asBefore(q);
  });
});

describe("a gender's age beside a word the search does not understand", () => {
  const tags = knowing({ tags: ["Anal", "Pool"], studios: ["Team Skeet"], performers: ["Riley Reid"] });

  it("binds between known names, quiet words, other ages and the ends of the search", async () => {
    await named("anal women under 30", ["Anal"], null, [of(F, 18, 29)], "", tags);
    await named("women under 30 anal", ["Anal"], null, [of(F, 18, 29)], "", tags);
    await named("team skeet no men over 50 riley reid", ["Team Skeet", "Riley Reid"], null, [no(M, 51, 120)], "", tags);
    await named("pool women under 30 anal men over 50", ["Pool", "Anal"], null, [of(F, 18, 29), of(M, 51, 120)], "", tags);
    await whose("scenes with women under 30 and men over 50 in the pool", [of(F, 18, 29), of(M, 51, 120)], "pool");
    await whose("pool with women under 30", [of(F, 18, 29)], "pool");
    await whose("unknown and no men over 50", [no(M, 51, 120)], "unknown");
  });

  it("binds nothing with a word no list or name holds directly before it", async () => {
    await unbound("except men over 50", [51, 120], "except men");
    await unbound("never men over 50", [51, 120], "never men");
    await unbound("hide men over 50", [51, 120], "hide men");
    await unbound("pool women under 30", [18, 29], "pool");
    await unbound("except no men over 50", [51, 120], "except no men");
    await unbound("hide all men over 50", [51, 120], "hide all men");
    await unbound("except without any men over 50", [51, 120], "except without any men");
    await unbound("women under 30 except men over 50", [51, 29], "except men");
    // "any" and "more" are understood only where a negation reaches across them.
    await unbound("any men over 50", [51, 120], "any men");
    await unbound("more women under 30", [18, 29], "more");
    // A negation word does not make the word before it understood.
    await unbound("why not both women over 40", [41, 120], "why");
    await unbound("oh no women over 40", [41, 120], "oh no");
  });

  it("binds nothing with such a word directly after it", async () => {
    await unbound("women under 30 pool", [18, 29], "pool");
    await unbound("women over 30 tattoos", [31, 120], "tattoos");
    await unbound("women 20 years older", [20, 20], "older");
    await unbound("under 30 women pool", [18, 29], "pool");
    await unbound("no men over 50 ever", [51, 120], "no men ever");
    await unbound("women under 30 pool men over 50", [51, 29], "pool men");
  });

  it("binds nothing beside a name the library has no Scene for, or one StashDB does not know", async () => {
    await named("women under 30 anal", [], [18, 29], [], "anal", tags, async () => false);
    await named("women under 30 massage", [], [18, 29], [], "massage", tags);
  });

  it("takes a learned name for a known one, and a learned filler word for no name at all", async () => {
    const learned = new Map<string, Meaning>([["except", { kind: "filler" }], ["poolside", { kind: "tag", name: "Pool" }]]);
    const read = async (q: string) => {
      const m = await understand(q, noNames, inLibrary, { learned });
      return [m?.genderAges ?? [], m?.ages && [m.ages.lo, m.ages.hi], m?.tags];
    };
    assert.deepEqual(await read("except men over 50"), [[], [51, 120], []], "a filler word may be a negation the model did not see as one");
    assert.deepEqual(await read("poolside men over 50"), [[of(M, 51, 120)], null, ["Pool"]]);
  });
});

describe("a gender word typed with a sign before it", () => {
  it("binds nothing: the sign may turn the age round", async () => {
    await unbound("-men over 50", [51, 120], "men");
    await unbound("!men over 50", [51, 120], "men");
    await unbound("women under 30 -men over 50", [51, 29], "men");
    await unbound("+women under 30", [18, 29]);
    await unbound("~girls under 30", [18, 29]);
    await unbound("over 50 -men", [51, 120], "men");
    await unbound("-trans women under 30", [18, 29], "trans");
    await unbound("trans -women under 30", [18, 29], "trans");
    await unbound("women and -men under 30", [18, 29], "men");
    await unbound("-women/men under 30", [18, 29], "women/men");
  });

  it("binds behind a quote or a bracket, and with a sign after the word", async () => {
    await whose("\"women under 30\"", [of(F, 18, 29)]);
    await whose("'men' over 50", [of(M, 51, 120)]);
    await whose("(women under 30) [men over 50]", [of(F, 18, 29), of(M, 51, 120)]);
    await whose("“women” under 30", [of(F, 18, 29)]);
    await whose("women: under 30", [of(F, 18, 29)]);
  });
});

describe("\"nor\" and \"neither\" in a search with a gender's age", () => {
  it("bind nothing: they may turn an age round, and are not on the Owner's list", async () => {
    await unbound("neither women under 30 nor men over 50", [51, 29], "neither men");
    await unbound("nor men over 50", [51, 120], "men");
    await unbound("women under 30 nor men over 50", [51, 29], "men");
    await unbound("neither of the women under 30", [18, 29], "neither");
    await unbound("women under 30 and neither", [18, 29], "neither");
    await unbound("no women under 30 or men over 50 nor", [51, 29], "no men");
  });

  it("are words as before in a search with none", async () => {
    await asTyped("neither nor");
    await unbound("neither under 30", [18, 29], "neither");
  });
});

// ---------------------------------------------------------------------------------------------
describe("a search made of any of these words", () => {
  // Built from the three word lists, connectors, quiet words, ages, names and words on no list, by a fixed seed.
  const GENDERS: Record<string, string[]> = {
    women: [F], men: [M], girls: [F], guys: [M], females: [F], "trans women": [TF], "non binary": ["NON_BINARY"], "women/men": [F, M],
  };
  const NEGATIONS = ["no", "without", "not"];
  const SAID_AGES = ["under 30", "over 50", "18 to 25", "25 years old", "at least 40", "20-25"];
  /** Ages that do not say they are ages, and units that make the number before them no age. */
  const UNSAID = ["30", "teen", "20s", "minutes", "scenes", "years later"];
  const NAMES = ["women seeking women", "mature women", "team skeet", "lady dee", "men over 30"];
  const OTHERS = ["any", "more", "and", "or", "nor", "neither", "with", "the", "a", "but", "&", "old", "trans", "non", "all", "both"];
  /** Words on no list and in no known name, and a gender word with a sign before it. */
  const NOT_UNDERSTOOD = ["except", "never", "hide", "pool", "tattoos", "older", "kissing", "condom", "-men", "-women"];
  const known = knowing({ studios: ["Women Seeking Women", "Team Skeet", "Men Over 30"], tags: ["Mature Women"], performers: ["Lady Dee"] });
  const SEARCHES = 400;

  function searches(): string[][] {
    const random = seeded(20261130);
    const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)]!;
    const kinds = [Object.keys(GENDERS), Object.keys(GENDERS), SAID_AGES, SAID_AGES, NEGATIONS, OTHERS, OTHERS, NOT_UNDERSTOOD, UNSAID, NAMES];
    const anyWords = () => Array.from({ length: 2 + Math.floor(random() * 5) }, () => pick(pick(kinds)));
    // Half of them shaped like a search that says whose age: one to three genders with an age each,
    // some turned round, some joined, and often one word of any kind dropped in anywhere.
    const shaped = () => {
      const parts: string[] = [];
      const clauses = 1 + Math.floor(random() * 3);
      const genderFirst = random() < 0.7;
      for (let c = 0; c < clauses; c++) {
        if (c > 0 && random() < 0.5) parts.push(pick(["or", "and", "with", "pool", "nor", "except"]));
        if (random() < 0.35) parts.push(pick(NEGATIONS));
        if (random() < 0.2) parts.push(pick(["a", "any", "all", "the"]));
        const [gender, age] = [pick(Object.keys(GENDERS)), pick(SAID_AGES)];
        parts.push(...(genderFirst ? [gender, age] : [age, gender]));
      }
      if (random() < 0.5) parts.splice(Math.floor(random() * (parts.length + 1)), 0, pick(pick(kinds)));
      return parts;
    };
    return Array.from({ length: SEARCHES }, (_, i) => (i % 2 === 0 ? anyWords() : shaped()));
  }

  it("reads exactly as before gender words whenever it binds no gender's age, and binds all of itself, between words it understands, when it binds", async () => {
    let bound = 0;
    for (const parts of searches()) {
      const q = parts.join(" ");
      const on = await understand(q, known, inLibrary);
      const off = await understand(q, known, inLibrary, { genderAges: false });
      if (!on?.genderAges) {
        // The one reading that binds nothing and is not the old one: a name that holds an age's words.
        if (!on?.studios.some((s) => s.name === "Men Over 30")) assert.deepEqual(on, off, q);
        continue;
      }
      bound++;
      const asked = on.genderAges;
      const heldByName = [...on.studios.map((s) => s.name), ...on.tags, ...on.performers].map((name) => name.toLowerCase());
      const own = parts.filter((part) => !heldByName.includes(part));
      // Every gender word takes an age.
      assert.deepEqual([...new Set(asked.map((a) => a.gender))].sort(), [...new Set(own.flatMap((part) => GENDERS[part] ?? []))].sort(), `${q}: the genders asked are the genders named`);
      const left = on.text.toLowerCase().split(/\s+/);
      assert.deepEqual(left.filter((w) => ["women", "men", "girls", "guys", "females", "women/men", "binary"].includes(w)), [], `${q}: no gender word is left as text`);
      // Every age that says it is one is some gender's.
      if (!own.some((part) => UNSAID.includes(part) || part === "old")) assert.equal(on.ages, null, `${q}: no age is left to the Featured Performers`);
      // Every negation word turned an age round.
      const negations = own.filter((part) => NEGATIONS.includes(part)).length;
      assert.equal(asked.some((a) => a.not), negations > 0, `${q}: turned round exactly when a negation word is there`);
      assert.deepEqual(left.filter((w) => NEGATIONS.includes(w)), [], `${q}: no negation word is left as text`);
      if (negations > 0) {
        const first = asked.findIndex((a) => a.not);
        assert.ok(asked.slice(first).every((a) => a.not), `${q}: nothing after a negation is left positive`);
      }
      // No word it does not understand stands directly beside a gender's age, or before its negation word.
      const ofPair = (part: string | undefined) => part !== undefined && (part in GENDERS || SAID_AGES.includes(part));
      for (const [i, part] of parts.entries()) {
        if (!NOT_UNDERSTOOD.includes(part) && part !== "minutes" && part !== "years later") continue;
        assert.ok(!ofPair(parts[i - 1]) && !ofPair(parts[i + 1]) && !NEGATIONS.includes(parts[i + 1] ?? ""), `${q}: "${part}" is beside a gender's age`);
      }
      assert.ok(!parts.some((part) => part.startsWith("-")), `${q}: a gender word with a sign before it`);
    }
    assert.ok(bound >= 60, `${bound} of ${SEARCHES} searches bind: enough to say something of those that do`);
  });
});

// ---------------------------------------------------------------------------------------------
// What a Viewer is listed

let n = 0;
/** A Scene of 2024-06-01 whose cast is given as gender and birth date (none: an unknown age); each five minutes longer than the last, from fifteen. */
function scene(title: string, tags: string[], ...cast: [gender: string, birth?: string][]): StashScene {
  const s = FakeStashDB.scene(++n, T0 - n * 60_000);
  s.title = title;
  s.release_date = "2024-06-01";
  s.production_date = "2024-05-01";
  s.duration = 600 + n * 300;
  s.tags = tags.map((name) => ({ id: `t-${name}`, name }));
  s.performers = cast.map(([gender, birth], i) => ({
    as: null,
    performer: { id: `p-${n}-${i}`, name: `Performer ${n}-${i}`, disambiguation: null, gender, deleted: false, merged_into_id: null, aliases: [], birth_date: birth ?? null },
  })) as StashScene["performers"];
  return s;
}

const B = { 17: "2007-01-01", 20: "2004-01-01", 22: "2002-01-01", 24: "2000-01-01", 25: "1999-03-01", 30: "1994-01-01", 44: "1980-01-01", 60: "1964-01-01" };
const SCENES = [
  scene("Women 24 and 25", ["Massage"], ["FEMALE", B[24]], ["FEMALE", B[25]]),
  scene("Woman 24, man 60", ["Massage"], ["FEMALE", B[24]], ["MALE", B[60]]),
  scene("Woman 24, man 25", ["Pool"], ["FEMALE", B[24]], ["MALE", B[25]]),
  scene("Woman 44, man 20", [], ["FEMALE", B[44]], ["MALE", B[20]]),
  scene("Men 30 and 60", [], ["MALE", B[30]], ["MALE", B[60]]),
  scene("Trans woman 22, woman 44", [], ["TRANSGENDER_FEMALE", B[22]], ["FEMALE", B[44]]),
  scene("Woman 24, man unknown", [], ["FEMALE", B[24]], ["MALE"]),
  scene("Woman unknown", ["Massage"], ["FEMALE"]),
  scene("Men 20, 30 and 60", [], ["MALE", B[20]], ["MALE", B[30]], ["MALE", B[60]]),
];

type Result = { data?: Record<string, any>; errors?: { message: string }[] };

/** A library whose Performers screens list women (or `list`), written and counted so. */
async function library(list = ["FEMALE"], scenes: StashScene[] = SCENES) {
  const items = scenes.map((s) => sceneToItem(s, true, { keep: [], drop: [], list }));
  const host = new MemoryHost();
  (host as unknown as { settings: unknown }).settings = { get: () => ({ listGenders: list }) };
  await host.kv.put(STATE_KEY, JSON.stringify({ ...emptyState(), itemShape: ITEM_SHAPE }));
  await countLibrary(host, items);
  const ether = etherBrowse(items);
  (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: ether.browse };
  const db = new FakeStashDB();
  db.scenes = scenes;
  const find = async (q: string, filter: Record<string, unknown> = {}, sceneFilter: Record<string, unknown> = {}) => {
    const r = (await answer(host, { operationName: "FindScenes", variables: { filter: { q, per_page: 50, ...filter }, scene_filter: sceneFilter } }, { stashdb: db })) as Result;
    assert.equal(r.errors, undefined, r.errors?.[0]?.message);
    return { count: r.data!.findScenes.count as number, titles: (r.data!.findScenes.scenes as { title: string }[]).map((s) => s.title) };
  };
  const listed = async (q: string) => (await find(q)).titles.sort();
  return { host, find, listed, items, asked: () => ether.asked.map((a) => a.query as EtherBrowseQuery) };
}

const NUMBERS = /^(youngest|oldest)(Female|Male|TransFemale|TransMale|Intersex|NonBinary)$/;
/** Whether a browse reads any gender's youngest or oldest age. */
const readsNumbers = (q: EtherBrowseQuery) =>
  [q.facets, q.allFacets, q.excludeFacets, q.empty].some((m) => Object.keys(m ?? {}).some((f) => NUMBERS.test(f))) || JSON.stringify(q.anyGroups ?? []).match(/youngest|oldest/) !== null;

beforeEach(() => {
  walkFromForTest(undefined);
});

describe("searching by a gender's age", () => {
  it("lists the Scenes whose Performers of that gender are all in range, and that have one", async () => {
    const { listed } = await library();
    assert.deepEqual(await listed("women under 30"), ["Woman 24, man 25", "Woman 24, man 60", "Woman 24, man unknown", "Women 24 and 25"], "the men's ages do not count; a woman of unknown age is not one in range");
    assert.deepEqual(await listed("men over 50"), ["Woman 24, man 60"], "men are asked though the Performers screens list women; a man of 30 beside one of 60 keeps a Scene out");
    assert.deepEqual(await listed("guys aged 20"), ["Woman 44, man 20"]);
    assert.deepEqual(await listed("18 to 25 year old women"), ["Woman 24, man 25", "Woman 24, man 60", "Woman 24, man unknown", "Women 24 and 25"]);
  });

  it("asks a two-word gender's own Performers", async () => {
    const { listed } = await library();
    assert.deepEqual(await listed("trans women 18 to 25"), ["Trans woman 22, woman 44"], "not the women: hers is 44");
    assert.deepEqual(await listed("trans men under 30"), [], "no Scene has one");
  });

  it("leaves out, for \"no\" and \"without\", only the Scenes with one of that gender known to be in range", async () => {
    const { listed } = await library();
    const rest = ["Trans woman 22, woman 44", "Woman 24, man 25", "Woman 24, man unknown", "Woman 44, man 20", "Woman unknown", "Women 24 and 25"];
    assert.deepEqual(await listed("no men over 50"), rest, "Scenes without a man, and with a man of unknown age, pass");
    assert.deepEqual(await listed("without men over 50"), rest);
    assert.deepEqual(await listed("no women under 30"), ["Men 20, 30 and 60", "Men 30 and 60", "Trans woman 22, woman 44", "Woman 44, man 20", "Woman unknown"]);
    assert.deepEqual(await listed("no men 18 to 25"), ["Men 30 and 60", "Trans woman 22, woman 44", "Woman 24, man 60", "Woman 24, man unknown", "Woman unknown", "Women 24 and 25"]);
  });

  it("applies every phrase of a search", async () => {
    const { listed } = await library();
    assert.deepEqual(await listed("women under 30 no men over 50"), ["Woman 24, man 25", "Woman 24, man unknown", "Women 24 and 25"]);
    assert.deepEqual(await listed("women under 30 men under 30"), ["Woman 24, man 25"]);
    assert.deepEqual(await listed("women over 40 men 18 to 25"), ["Woman 44, man 20"]);
    assert.deepEqual(await listed("massage women under 30 no men over 50"), ["Women 24 and 25"], "beside a Tag");
    assert.deepEqual(await listed("under 30 no men over 50"), [], "an age with no gender word beside a gender's is not plain: both ages are the Featured Performers', as they were, and no age is in both");
    assert.deepEqual(await listed("women over 30 under 25"), [], "no age is in both");
    assert.deepEqual(await listed("under 30 women over 50 men"), ["Woman 24, man 60"], "the words after their ages");
    assert.deepEqual(await listed("no men or women over 50"), ["Trans woman 22, woman 44", "Woman 24, man 25", "Woman 24, man unknown", "Woman 44, man 20", "Woman unknown", "Women 24 and 25"]);
    assert.deepEqual(await listed("no men under 30 no men over 50"), ["Trans woman 22, woman 44", "Woman 24, man unknown", "Woman unknown", "Women 24 and 25"], "each phrase leaves its own Scenes out");
    assert.deepEqual(await listed("not a girl under 30"), ["Men 20, 30 and 60", "Men 30 and 60", "Trans woman 22, woman 44", "Woman 44, man 20", "Woman unknown"]);
  });

  it("lists as before when the gender word is not beside an age", async () => {
    const { listed, asked } = await library();
    assert.deepEqual(await listed("girls massage"), ["Woman 24, man 60", "Woman unknown", "Women 24 and 25"], "the Tag; \"girls\" says nothing");
    await listed("girls kissing");
    await listed("male massage");
    await listed("no condom");
    assert.deepEqual(asked().filter(readsNumbers), [], "no gender's numbers are read");
    await listed("girls kissing 25 minutes");
    await listed("boys under 30");
    await listed("girls 18");
    const numbers = new Set(asked().filter(readsNumbers).flatMap((b) => [...Object.keys(b.empty ?? {}), ...Object.keys(b.excludeFacets ?? {})]));
    assert.deepEqual([...numbers].sort(), ["oldestFemale", "unknownAgeGenders", "youngestFemale"], "an age with no gender word bound to it is the Featured Performers': here the women's");
  });
});

describe("searching with a gender left out", () => {
  /** Whether a browse leaves a gender's Scenes out. */
  const leavesGenderOut = (q: EtherBrowseQuery) => (q.excludeFacets?.genders ?? []).length > 0;
  const NO_MEN = ["Trans woman 22, woman 44", "Woman unknown", "Women 24 and 25"];

  it("lists the Scenes that credit no Performer of that gender, whatever the age and whether or not it is known", async () => {
    const { listed } = await library();
    assert.deepEqual(await listed("no men"), NO_MEN, "a man of unknown age is a man");
    assert.deepEqual(await listed("without men"), NO_MEN);
    assert.deepEqual(await listed("no men or trans women"), ["Woman unknown", "Women 24 and 25"]);
    assert.deepEqual(await listed("no trans men"), SCENES.map((s) => s.title!).sort(), "no Scene has one");
    assert.deepEqual(await listed("women under 30 no men"), ["Women 24 and 25"], "beside a gender's age");
    assert.deepEqual(await listed("no men over 50 no trans women"), ["Woman 24, man 25", "Woman 24, man unknown", "Woman 44, man 20", "Woman unknown", "Women 24 and 25"]);
  });

  it("asks Ether for it alone as one exclusion of the gender, with no exact total", async () => {
    const { listed, asked } = await library();
    await listed("no men or trans women");
    const [list] = asked().filter(leavesGenderOut);
    assert.deepEqual([list!.facets, list!.allFacets, list!.excludeFacets, list!.empty, list!.total], [undefined, undefined, { genders: ["Male", "Trans woman"] }, undefined, "none"]);
    assert.ok(asked().every((b) => !(b.total === "exact" && leavesGenderOut(b))));
  });

  it("walks a large Tag's list and leaves the gender out itself", async () => {
    // The Tag has three Scenes: large, as the tally of what is beside it says.
    walkFromForTest(2);
    const { listed, asked } = await library();
    assert.deepEqual(await listed("massage no men"), ["Woman unknown", "Women 24 and 25"]);
    assert.deepEqual(asked().filter(leavesGenderOut), [], "Ether is not asked the exclusion beside the Tag");
  });

  it("asks Ether for a small Tag's list with the gender left out, and for a text search with it", async () => {
    walkFromForTest(2);
    const small = await library();
    assert.deepEqual(await small.listed("pool no men"), []);
    assert.deepEqual(await small.listed("pool no trans women"), ["Woman 24, man 25"]);
    const lists = small.asked().filter(leavesGenderOut);
    assert.ok(lists.length > 0);
    for (const b of lists) assert.deepEqual([b.allFacets?.tags, b.total], [["Pool"], "none"]);
    const text = await library();
    assert.deepEqual(await text.listed("unknown and no men"), ["Woman unknown"]);
    const [search] = text.asked().filter(leavesGenderOut);
    assert.deepEqual([search!.query, search!.excludeFacets, search!.total], ["unknown", { genders: ["Male"] }, "none"]);
  });

  it("lists the same Scenes asked of Ether, on a walked list and by the saved-filter check", async () => {
    const reader = (q: string) => understand(q, knowing({ tags: ["Massage"] }), inLibrary);
    for (const [q, want] of [["massage no men", ["Woman unknown", "Women 24 and 25"]], ["no men", NO_MEN], ["massage women under 30 no men", ["Women 24 and 25"]]] as const) {
      const ether = await library();
      assert.deepEqual(await ether.listed(q), want, `${q}: Ether`);
      walkFromForTest(2);
      const walked = await library();
      assert.deepEqual(await walked.listed(q), want, `${q}: walked`);
      walkFromForTest(undefined);
      const plan = await sceneQuery({ q }, {}, { names: async () => [], featured: ["FEMALE"], understand: reader });
      assert.deepEqual(walked.items.filter((item) => planLists(plan, item)).map((item) => item.title).sort(), want, `${q}: the saved-filter check`);
    }
  });

  it("shows what was listed and one more while more follow, and ends at what was listed", async () => {
    walkFromForTest(2);
    const { find } = await library();
    const first = await find("no men", { page: 1, per_page: 2 });
    assert.deepEqual([first.titles.length, first.count], [2, 3]);
    const second = await find("no men", { page: 2, per_page: 2 });
    assert.deepEqual([second.titles.length, second.count], [1, 3]);
    assert.deepEqual([...first.titles, ...second.titles].sort(), NO_MEN);
  });
});

describe("how an age is asked of Ether", () => {
  const ranges = (m?: Record<string, string[]>) => Object.values(m ?? {}).flat().filter((v) => v.includes(".."));
  const leavesOut = (b: EtherBrowseQuery) => Object.values(b.excludeFacets ?? {}).some((v) => v.length > 0);
  const AGES = ["women under 30", "men over 50", "no men over 50", "no men 18 to 25", "under 30", "women under 30 no men over 50", "women under 30 men over 50", "women over 20 no women 30 to 40", "no men", "women under 30 no men"];

  // Alone, beside a Tag too large for Ether to list (as on a large library), beside a small one, and with text left over.
  for (const beside of ["", "massage ", "pool ", "unknown with "]) {
    for (const age of AGES) {
      const q = beside + age;
      it(`asks "${q}" with no exact total beside exclusions, and no range in facets`, async () => {
        walkFromForTest(2);
        const { find, asked } = await library();
        await find(q);
        await find(q, { page: 2, per_page: 1 });
        for (const b of asked()) {
          assert.ok(!(b.total === "exact" && leavesOut(b)), `an exact total with exclusions: ${JSON.stringify(b)}`);
          if (!readsNumbers(b)) continue;
          assert.deepEqual([ranges(b.facets), ranges(b.allFacets), b.anyGroups ?? []], [[], [], []], "no range in facets");
          assert.equal(b.total, "none");
        }
      });
    }
  }

  it("asks an age with no gender word of the listed genders' numbers, never of the text ages", async () => {
    const women = await library();
    assert.deepEqual(await women.listed("under 30"), ["Woman 24, man 25", "Woman 24, man 60", "Woman 24, man unknown", "Women 24 and 25"]);
    const [list] = women.asked().filter(readsNumbers);
    assert.deepEqual([list!.empty, list!.excludeFacets, list!.total], [{ youngestFemale: false }, { youngestFemale: ["..17"], oldestFemale: ["30.."], unknownAgeGenders: ["Female"] }, "none"]);
    const both = await library(["FEMALE", "MALE"]);
    assert.deepEqual(await both.listed("under 30"), ["Woman 24, man 25", "Women 24 and 25"], "the men count where the screens list them, and one of unknown age keeps a Scene out");
    assert.deepEqual(both.asked().filter(readsNumbers)[0]!.anyGroups, [{ any: [{ field: "youngestFemale", values: ["0.."] }, { field: "youngestMale", values: ["0.."] }] }], "one of the listed genders is there");
    for (const b of [...women.asked(), ...both.asked()]) assert.deepEqual([b.facets?.ages, b.allFacets?.agesAll, b.excludeFacets?.ages], [undefined, undefined, undefined]);
  });

  for (const [q, want] of [
    ["massage women under 30", ["Woman 24, man 60", "Women 24 and 25"]],
    ["massage men over 50", ["Woman 24, man 60"]],
    ["massage no men over 50", ["Woman unknown", "Women 24 and 25"]],
    ["massage under 30", ["Woman 24, man 60", "Women 24 and 25"]],
    ["massage women under 30 no men over 50", ["Women 24 and 25"]],
  ] as const) {
    it(`walks a large Tag's list for "${q}" and applies the age itself`, async () => {
      // The Tag has three Scenes: large, as the tally of what is beside the age says.
      walkFromForTest(2);
      const { listed, asked } = await library();
      assert.deepEqual(await listed(q), want);
      assert.deepEqual(asked().filter(readsNumbers), [], "Ether is not asked the age beside the Tag");
    });
  }

  for (const q of ["pool women under 30", "pool men under 30", "pool no men over 50", "pool under 30"]) {
    it(`asks Ether for a small Tag's list with the age, "${q}"`, async () => {
      walkFromForTest(2);
      const { listed, asked } = await library();
      assert.deepEqual(await listed(q), ["Woman 24, man 25"]);
      const lists = asked().filter(readsNumbers);
      assert.ok(lists.length > 0);
      for (const b of lists) assert.deepEqual([b.allFacets?.tags, b.total], [["Pool"], "none"]);
    });
  }

  it("asks Ether for a text search with the age, and says more follow while they do", async () => {
    walkFromForTest(2);
    const { find, asked } = await library();
    assert.deepEqual((await find("unknown with women under 30")).titles, ["Woman 24, man unknown"]);
    const [text] = asked().filter(readsNumbers);
    assert.deepEqual([text!.query, text!.empty, text!.total], ["unknown", { youngestFemale: false }, "none"]);
    const first = await find("unknown and no men over 50", { page: 1, per_page: 1 });
    assert.deepEqual([first.titles.length, first.count], [1, 2], "one shown, and one more");
    const second = await find("unknown and no men over 50", { page: 2, per_page: 1 });
    assert.deepEqual([second.titles.length, second.count], [1, 2]);
    assert.deepEqual([first.titles[0], second.titles[0]].sort(), ["Woman 24, man unknown", "Woman unknown"]);
  });

  // A count sort is one browse by Ether's field sort (ether#948): a search read as a Tag keeps it.
  it("sorts a search read as a Tag by the number of Performers, most first and fewest first", async () => {
    for (const [direction, want] of [["DESC", ["Woman unknown"]], ["ASC", ["Woman unknown"]]] as const) {
      const { find, asked } = await library();
      const { titles } = await find("massage", { sort: "performer_count", direction });
      assert.deepEqual(titles.slice(...(direction === "DESC" ? [-1] : [0, 1])), want, `${direction}: the solo Scene ${direction === "DESC" ? "last" : "first"}`);
      assert.deepEqual([...titles].sort(), ["Woman 24, man 60", "Woman unknown", "Women 24 and 25"]);
      assert.ok(asked().some((q) => q.sort === `field:performerCount:${direction.toLowerCase()}`));
    }
  });

  // With the Featured Performers one gender, the Performer age sort is one browse by that gender's
  // youngest or oldest age as the catalogue writes it (ether#948): the men here, so women's ages
  // never sort them.
  it("sorts by the men's ages when the screens list men, youngest first and oldest first", async () => {
    // Each Scene's men's youngest and oldest age; the rest have no man of known age.
    const men: Record<string, [number, number]> = { "Woman 24, man 60": [60, 60], "Woman 24, man 25": [25, 25], "Woman 44, man 20": [20, 20], "Men 30 and 60": [30, 60], "Men 20, 30 and 60": [20, 60] };
    for (const [direction, want, sort] of [
      ["ASC", [20, 20, 25, 30, 60], "field:youngestMale:asc"],
      ["DESC", [60, 60, 60, 25, 20], "field:oldestMale:desc"],
    ] as const) {
      const { find, asked } = await library(["MALE"]);
      const { titles } = await find("", { sort: "performer_age", direction });
      assert.equal(titles.length, SCENES.length);
      assert.deepEqual(titles.slice(0, 5).map((t) => men[t]?.[direction === "ASC" ? 0 : 1]), [...want], `${direction}: ${titles.join(" | ")}`);
      assert.ok(asked().every((q) => q.sort === sort), JSON.stringify(asked().map((q) => q.sort)));
    }
  });

  // With several Featured genders the Performer age sort is read in buckets of the sort's field,
  // each counted to skip past it; beside an age it keeps to the limits by staying newest first, with
  // one Featured gender too, as a count's field sort does until it is timed on live beside an age
  // (`count-sort.ts`).
  for (const [sort, direction] of [["performer_age", "ASC"], ["performer_age", "DESC"], ["performer_count", "DESC"], ["tag_count", "DESC"]] as const) {
    for (const q of ["women under 30", "no men over 50", "massage no men over 50", "pool women under 30", "no men", "massage no men"]) {
      it(`lists "${q}" sorted by ${sort} (${direction}) newest first, with no exact total beside exclusions and no range in facets`, async () => {
        walkFromForTest(2);
        const unsorted = await library();
        const newestFirst = (await unsorted.find(q)).titles;
        const { find, asked } = await library();
        const first = await find(q, { sort, direction, page: 1, per_page: 2 });
        const second = await find(q, { sort, direction, page: 2, per_page: 2 });
        assert.deepEqual([...first.titles, ...second.titles], newestFirst.slice(0, 4));
        for (const b of asked()) {
          assert.ok(!(b.total === "exact" && leavesOut(b)), `an exact total with exclusions: ${JSON.stringify(b)}`);
          assert.deepEqual([ranges(b.facets), ranges(b.allFacets), JSON.stringify(b.anyGroups ?? []).includes("..")], [[], [], false], `a range in facets: ${JSON.stringify(b)}`);
        }
      });
    }
  }

  it("keeps the same limits for the app's Performer age filter under those sorts", async () => {
    const { host, asked } = await library();
    for (const sort of ["performer_age", "performer_count", "tag_count"]) {
      for (const page of [1, 2]) {
        const r = (await answer(host, { operationName: "FindScenes", variables: { filter: { sort, direction: "DESC", page, per_page: 2 }, scene_filter: { performer_age: { value: 30, modifier: "LESS_THAN" } } } }, { stashdb: new FakeStashDB() })) as Result;
        assert.equal(r.errors, undefined, r.errors?.[0]?.message);
        assert.equal(r.data!.findScenes.scenes.length, 2);
      }
    }
    for (const b of asked()) {
      assert.ok(!(b.total === "exact" && leavesOut(b)), `an exact total with exclusions: ${JSON.stringify(b)}`);
      assert.deepEqual([ranges(b.facets), ranges(b.allFacets)], [[], []]);
    }
  });

  // A number range in `facets` beside an age's exclusions: Ether answered a length so asked in no
  // 30 s (live, 2026-11-30), and the same length asked as the age is, "has a value" and what lies
  // outside left out, in 0.2 s. The release date is a column of the item and stays as it is.
  const LONGER = { duration: { value: 1200, modifier: "GREATER_THAN" } };
  const fieldRanges = (b: EtherBrowseQuery) => Object.entries(b.facets ?? {}).filter(([f, v]) => f !== "released" && v.some((x) => x.includes(".."))).map(([f]) => f);

  it("asks a length beside an age as \"has a value\" and what lies outside it left out", async () => {
    const { find, asked } = await library();
    assert.deepEqual((await find("women under 30", {}, LONGER)).titles.sort(), ["Woman 24, man 25", "Woman 24, man unknown"]);
    const [list] = asked().filter(readsNumbers);
    assert.deepEqual([list!.facets, list!.empty, list!.excludeFacets?.duration, list!.total], [undefined, { youngestFemale: false, duration: false }, ["..1200"], "none"]);
  });

  it("asks a length between two, and one not between them, the same way", async () => {
    const between = await library();
    assert.deepEqual((await between.find("no men over 50", {}, { duration: { value: 1000, value2: 2000, modifier: "BETWEEN" } })).titles.sort(), ["Woman 24, man 25", "Woman 44, man 20"]);
    const [list] = between.asked().filter(readsNumbers);
    assert.deepEqual([list!.facets, list!.empty, list!.excludeFacets?.duration], [undefined, { duration: false }, ["..999", "2001.."]]);
    const outside = await library();
    assert.deepEqual((await outside.find("women under 30", {}, { duration: { value: 1000, value2: 2000, modifier: "NOT_BETWEEN" } })).titles.sort(), ["Woman 24, man unknown", "Women 24 and 25"]);
    assert.deepEqual(outside.asked().filter(readsNumbers)[0]!.excludeFacets?.duration, ["..-1", "1000..2000"], "below the least a length is asked from, and between the two");
  });

  it("asks the app's own filters so too: an age with a length, and with a production date", async () => {
    const { find, asked } = await library();
    assert.deepEqual((await find("", {}, { performer_age: { value: 30, modifier: "LESS_THAN" }, ...LONGER })).titles.sort(), ["Woman 24, man 25", "Woman 24, man unknown"]);
    assert.deepEqual((await find("women under 30", {}, { production_date: { value: "2024-01-01", modifier: "GREATER_THAN" } })).titles.length, 4);
    const lists = asked().filter(readsNumbers);
    assert.deepEqual(lists.map((b) => [fieldRanges(b), Object.keys(b.empty ?? {}).sort()]), [[[], ["duration", "youngestFemale"]], [[], ["production", "youngestFemale"]]]);
  });

  it("leaves the release date where it is beside an age: a year in the search, the app's date filter", async () => {
    const { find, asked } = await library();
    assert.equal((await find("2024 women under 30")).titles.length, 4);
    assert.equal((await find("2023 women under 30")).titles.length, 0);
    assert.equal((await find("women under 30", {}, { date: { value: "2024-01-01", modifier: "GREATER_THAN" } })).titles.length, 4);
    for (const b of asked().filter(readsNumbers)) assert.deepEqual([Object.keys(b.facets ?? {}), Object.keys(b.empty ?? {}), b.total], [["released"], ["youngestFemale"], "none"]);
  });

  it("leaves a length where it is with no age beside it", async () => {
    const { find, asked } = await library();
    assert.equal((await find("", {}, LONGER)).titles.length, 7);
    assert.ok(asked().some((b) => b.facets?.duration?.[0]?.startsWith("1201..")));
  });

  for (const q of ["massage women under 30", "pool no men over 50", "unknown with women under 30", "massage under 30"]) {
    it(`puts no field's range in facets beside the exclusions of "${q}" with a length`, async () => {
      walkFromForTest(2);
      const { find, asked } = await library();
      await find(q, { page: 1, per_page: 1 }, LONGER);
      await find(q, { page: 2, per_page: 1 }, LONGER);
      for (const b of asked()) {
        if (leavesOut(b)) assert.deepEqual(fieldRanges(b), [], JSON.stringify(b));
        assert.ok(!(b.total === "exact" && leavesOut(b)), `an exact total with exclusions: ${JSON.stringify(b)}`);
      }
    });
  }

  it("shows the Scene counts' size for the Featured Performers' age, and for any other what was listed and one more", async () => {
    walkFromForTest(2);
    const { find } = await library();
    assert.deepEqual((await find("under 30", { page: 1, per_page: 2 })).count, 4, "the women's, whom the screens list: counted");
    assert.deepEqual((await find("women under 30", { page: 1, per_page: 2 })).count, 4, "asked by name: the same list");
    assert.deepEqual((await find("men under 61", { page: 1, per_page: 2 })).count, 3, "the men's are in no count: two shown, and more follow");
    assert.deepEqual((await find("no men over 50", { page: 1, per_page: 2 })).count, 3, "nor is an opposite question");
    assert.deepEqual((await find("women under 30 no men over 50", { page: 1, per_page: 2 })).count, 3, "nor both together");
  });

  for (const [q, want] of [["no men over 50", 6], ["men under 61", 5], ["women under 30 no men over 50", 3]] as const) {
    it(`pages "${q}" with a count that ends at what was listed`, async () => {
      walkFromForTest(2);
      const { find } = await library();
      const titles: string[] = [];
      let count = 0;
      for (let page = 1; page <= 5; page++) {
        const got = await find(q, { page, per_page: 2 });
        titles.push(...got.titles);
        count = got.count;
        if (titles.length < want) assert.ok(got.count > titles.length, `page ${page} says more follow`);
      }
      assert.equal(new Set(titles).size, want);
      assert.equal(count, want);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// The Owner's ruling (2026-11-30): the reader has to read the likely searches right, not every
// permutation. These are the likely ones; `docs/rules-ages/spec.md` lists the wrong readings known
// and accepted.

describe("the likely searches, as the Owner ruled they must read", () => {
  const tags = knowing({ tags: ["Lesbian", "Orgy", "Threesome", "Anal", "MILF"] });
  /** What a likely search asks: each gender's age, the Featured Performers' age, the Tags, the looks, the years, and the text left. */
  const reads = async (q: string, want: { whose?: GenderAges[]; ages?: [number, number]; tags?: string[]; looks?: string[]; years?: number[]; text?: string }) => {
    const m = await understand(q, tags, inLibrary);
    assert.ok(m, `"${q}" is read`);
    const got = { whose: m.genderAges ?? [], ages: m.ages ? [m.ages.lo, m.ages.hi] : null, tags: m.tags, looks: (m.looks ?? []).map((l) => l.value), years: m.years, text: m.text };
    assert.deepEqual(got, { whose: want.whose ?? [], ages: want.ages ?? null, tags: want.tags ?? [], looks: want.looks ?? [], years: want.years ?? [], text: want.text ?? "" }, q);
  };

  it("reads a Tag or a look with an age as the Featured Performers' Age in the Scene, nothing gender-bound", async () => {
    await reads("red heads under 30", { ages: [18, 29], looks: ["Red"] });
    await reads("redhead under 30", { ages: [18, 29], looks: ["Red"] });
    await reads("lesbian under 25", { ages: [18, 24], tags: ["Lesbian"] });
    await reads("blonde over 40", { ages: [41, 120], looks: ["Blonde"] });
    await reads("milf over 40", { ages: [41, 120], tags: ["MILF"] });
    await reads("teen", { ages: [18, 19] });
    await reads("teen anal", { ages: [18, 19], tags: ["Anal"] });
    await reads("teens under 20", { ages: [18, 19] });
  });

  it("reads a gender word beside an age as that gender's, and \"no\" before it as its opposite", async () => {
    await reads("women under 30", { whose: [of(F, 18, 29)] });
    await reads("men over 50", { whose: [of(M, 51, 120)] });
    await reads("no men over 50", { whose: [no(M, 51, 120)] });
    await reads("women 18 to 25", { whose: [of(F, 18, 25)] });
    await reads("trans women under 30", { whose: [of(TF, 18, 29)] });
    await reads("women under 30 men over 40", { whose: [of(F, 18, 29), of(M, 41, 120)] });
    await reads("orgy no man over 40", { whose: [no(M, 41, 120)], tags: ["Orgy"] });
    await reads("orgy no men over 40", { whose: [no(M, 41, 120)], tags: ["Orgy"] });
    await reads("threesome women under 30", { whose: [of(F, 18, 29)], tags: ["Threesome"] });
    await reads("anal women under 30 no men over 50", { whose: [of(F, 18, 29), no(M, 51, 120)], tags: ["Anal"] });
  });

  it("binds beside a year or a word for the newest, which the reader knows", async () => {
    await reads("women under 30 2019", { whose: [of(F, 18, 29)], years: [2019] });
    await reads("2019 women under 30", { whose: [of(F, 18, 29)], years: [2019] });
    await reads("new women under 30", { whose: [of(F, 18, 29)] });
    await reads("newest women under 30", { whose: [of(F, 18, 29)] });
    await reads("latest no men over 50", { whose: [no(M, 51, 120)] });
    await reads("women under 30 recent", { whose: [of(F, 18, 29)] });
    await reads("orgy no men over 40 2019", { whose: [no(M, 41, 120)], tags: ["Orgy"], years: [2019] });
    // A year or such a word is understood, and still no word a pair may bind across.
    await reads("women 2019 under 30", { ages: [18, 29], years: [2019] });
    await reads("women under 30 2019 pool", { whose: [of(F, 18, 29)], years: [2019], text: "pool" });
  });

  it("reads \"no\" before a gender word with no age as no Performer of that gender at all", async () => {
    await reads("lesbian no men", { whose: [none(M)], tags: ["Lesbian"] });
    await reads("lesbian without men", { whose: [none(M)], tags: ["Lesbian"] });
    await reads("no men", { whose: [none(M)] });
    await reads("threesome no men", { whose: [none(M)], tags: ["Threesome"] });
    await reads("orgy no trans women", { whose: [none(TF)], tags: ["Orgy"] });
    await reads("no men or trans men", { whose: [none(M), none(TM)] });
    await reads("women under 30 no men", { whose: [of(F, 18, 29), none(M)] });
  });

  let m = 1000;
  /** A Scene (of 2024-06-01 unless dated) whose cast is given as gender, birth date and hair. */
  function likely(title: string, tagNames: string[], cast: [gender: string, birth: string, hair?: string][], date = "2024-06-01"): StashScene {
    const s = FakeStashDB.scene(++m, T0 - m * 60_000);
    s.title = title;
    s.release_date = date;
    s.tags = tagNames.map((name) => ({ id: `t-${name}`, name }));
    s.performers = cast.map(([gender, birth, hair], i) => ({
      as: null,
      performer: { id: `p-${m}-${i}`, name: `Performer ${m}-${i}`, disambiguation: null, gender, deleted: false, merged_into_id: null, aliases: [], birth_date: birth, hair_color: hair ?? null },
    })) as StashScene["performers"];
    return s;
  }
  const born = { 19: "2005-01-01", 22: "2002-01-01", 24: "2000-01-01", 25: "1999-03-01", 30: "1994-01-01", 44: "1980-01-01", 60: "1964-01-01" };
  const cast = [
    likely("Redhead 24", [], [[F, born[24], "RED"]]),
    likely("Redhead 44", [], [[F, born[44], "RED"]]),
    likely("Blonde 44", [], [[F, born[44], "BLONDE"]]),
    likely("Lesbians 22 and 24", ["Lesbian"], [[F, born[22]], [F, born[24]]]),
    likely("Lesbians 24 and 44", ["Lesbian"], [[F, born[24]], [F, born[44]]]),
    likely("Orgy, men 30 and 44", ["Orgy"], [[F, born[24]], [M, born[30]], [M, born[44]]]),
    likely("Orgy, men 25 and 30", ["Orgy"], [[F, born[24]], [M, born[25]], [M, born[30]]]),
    likely("Threesome, women 24 and 25, man 60", ["Threesome"], [[F, born[24]], [F, born[25]], [M, born[60]]]),
    likely("Threesome, women 24 and 44, man 30", ["Threesome"], [[F, born[24]], [F, born[44]], [M, born[30]]]),
    likely("MILF 44, man 25", ["MILF"], [[F, born[44]], [M, born[25]]]),
    likely("MILF 30", ["MILF"], [[F, born[30]]]),
    likely("Anal, woman 24, man 30", ["Anal"], [[F, born[24]], [M, born[30]]]),
    likely("Anal, woman 24, man 60", ["Anal"], [[F, born[24]], [M, born[60]]]),
    likely("Anal, woman 19", ["Anal"], [[F, born[19]]]),
    likely("Trans woman 22", [], [[TF, born[22]]]),
    likely("Trans woman 44", [], [[TF, born[44]]]),
    likely("Woman 24 in 2019", [], [[F, "1995-01-01"]], "2019-06-01"),
    // Only a search that says the age is the women's lists a Scene with a woman of unknown age.
    likely("Women 24 and unknown in 2019", [], [[F, "1995-01-01"], [F, ""]], "2019-06-01"),
    // For a gender left out: a man of unknown age is a man.
    likely("Lesbians 44 and 44, a man of unknown age", ["Lesbian"], [[F, born[44]], [F, born[44]], [M, ""]]),
    likely("Threesome, women 44, 44 and 44", ["Threesome"], [[F, born[44]], [F, born[44]], [F, born[44]]]),
    likely("Orgy, woman 44, trans woman 44, man 44", ["Orgy"], [[F, born[44]], [TF, born[44]], [M, born[44]]]),
    likely("Trans man 44", [], [[TM, born[44]]]),
  ];
  const NO_MAN = ["Anal, woman 19", "Blonde 44", "Lesbians 22 and 24", "Lesbians 24 and 44", "MILF 30", "Redhead 24", "Redhead 44", "Threesome, women 44, 44 and 44", "Trans man 44", "Trans woman 22", "Trans woman 44", "Woman 24 in 2019", "Women 24 and unknown in 2019"];
  const all = cast.map((s) => s.title!).sort();
  const but = (...out: string[]) => all.filter((t) => !out.includes(t));

  for (const [q, want] of [
    ["red heads under 30", ["Redhead 24"]],
    ["redhead under 30", ["Redhead 24"]],
    ["lesbian under 25", ["Lesbians 22 and 24"]],
    ["blonde over 40", ["Blonde 44"]],
    ["milf over 40", ["MILF 44, man 25"]],
    ["teen anal", ["Anal, woman 19"]],
    ["orgy no man over 40", ["Orgy, men 25 and 30"]],
    ["orgy no men over 40", ["Orgy, men 25 and 30"]],
    ["threesome women under 30", ["Threesome, women 24 and 25, man 60"]],
    ["anal women under 30 no men over 50", ["Anal, woman 19", "Anal, woman 24, man 30"]],
    ["women under 30", ["Anal, woman 19", "Anal, woman 24, man 30", "Anal, woman 24, man 60", "Lesbians 22 and 24", "Orgy, men 25 and 30", "Orgy, men 30 and 44", "Redhead 24", "Threesome, women 24 and 25, man 60", "Woman 24 in 2019", "Women 24 and unknown in 2019"]],
    ["men over 50", ["Anal, woman 24, man 60", "Threesome, women 24 and 25, man 60"]],
    ["no men over 50", but("Anal, woman 24, man 60", "Threesome, women 24 and 25, man 60")],
    ["women 18 to 25", ["Anal, woman 19", "Anal, woman 24, man 30", "Anal, woman 24, man 60", "Lesbians 22 and 24", "Orgy, men 25 and 30", "Orgy, men 30 and 44", "Redhead 24", "Threesome, women 24 and 25, man 60", "Woman 24 in 2019", "Women 24 and unknown in 2019"]],
    ["trans women under 30", ["Trans woman 22"]],
    ["women under 30 men over 40", ["Anal, woman 24, man 60", "Threesome, women 24 and 25, man 60"]],
    ["women under 30 2019", ["Woman 24 in 2019", "Women 24 and unknown in 2019"]],
    ["under 30 2019", ["Woman 24 in 2019"]],
    ["lesbian no men", ["Lesbians 22 and 24", "Lesbians 24 and 44"]],
    ["lesbian without men", ["Lesbians 22 and 24", "Lesbians 24 and 44"]],
    ["no men", NO_MAN],
    ["threesome no men", ["Threesome, women 44, 44 and 44"]],
    ["orgy no trans women", ["Orgy, men 25 and 30", "Orgy, men 30 and 44"]],
    ["no men or trans men", NO_MAN.filter((t) => t !== "Trans man 44")],
    ["women under 30 no men", ["Anal, woman 19", "Lesbians 22 and 24", "Redhead 24", "Woman 24 in 2019", "Women 24 and unknown in 2019"]],
    ["new women under 30", ["Anal, woman 19", "Anal, woman 24, man 30", "Anal, woman 24, man 60", "Lesbians 22 and 24", "Orgy, men 25 and 30", "Orgy, men 30 and 44", "Redhead 24", "Threesome, women 24 and 25, man 60", "Woman 24 in 2019", "Women 24 and unknown in 2019"]],
  ] as const) {
    it(`lists the Scenes a person would mean by "${q}"`, async () => {
      const { listed } = await library(["FEMALE"], cast);
      assert.deepEqual(await listed(q), [...want].sort());
    });
  }
});
