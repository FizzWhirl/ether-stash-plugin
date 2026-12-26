// What StashFlow's Scene search box means (plan §7, "Search understands names"; built 2026-11-21).
//
// `Riley Reid lesbian threesome` should find Riley Reid's Scenes tagged Lesbian and Threesome,
// not Scenes whose title holds all four words. Ether's own natural-language catalogue search
// cannot be used: its interpreter is an owner API over Ether's movie catalogue, and a plugin has
// no host call to Ether's LLM (`internal/plugins/hosted.go`, v0.3.17). So the plugin reads the
// phrase itself, with no LLM:
//
// - **Known names by longest match.** Runs of up to four words are looked up in StashDB, all in
//   one request: Tags by name or alias (`findTagOrAlias`, StashDB's own synonyms: "lesbo",
//   "3some", "bj", "4k", "2160p"…), Performers by name or alias, Studios by name. A run of
//   several words is a Performer before a Studio before a Tag ("Cherry Kiss" is a Performer even
//   if "cherry" is a Tag); a single word is a Tag before a Studio before a Performer, and is a
//   Performer only by her own name, never an alias ("Riley" is an alias of Riley Reid and of
//   others).
// - **A Tag found only through an alias whose every word is a Tag itself is split** into those
//   Tags: StashDB lists "Lesbian Threesome" as an alias of "Threesome (Lesbian)", and the owner
//   asked for Lesbian AND Threesome (on StashDB that is 23 of Riley Reid's Scenes, against 7).
// - **Only names this library has a Scene for count** (the Scene counts for Tags, Studios and
//   looks, `counts.ts`; a `kinds.browse` of one item for Performers: `searchReader` in
//   `directory.ts`): a name with none stays a word, so an obscure Performer named like a common
//   word does not empty the search. A Studio counts as its own name or, for a network such as
//   Brazzers, as the `network` its sub-studios' Scenes carry; `scenes.ts` then asks for the
//   network's own Scenes too.
// - **Modifiers:** a year (1950–2049) is that year's release dates; "recent", "new", "newest",
//   "latest" ask for nothing more (newest first is the default order). Connecting words ("and",
//   "with", "featuring"…) and filler ("scenes", "porn", "girls"…) are dropped once something was
//   recognised.
// - **Ages:** "under 30", "over 40", "25 to 30 years old", "20-25", "25 year old", "in her 20s",
//   "teen" (18–19), "at least 25", "30 or younger", "25+", "<30", "between 20 and 25" ask for
//   Scenes where every Featured Performer with a known age is in that range on the Scene's date,
//   as the app's Performer age filter does. Several narrow each other ("over 20 under 25").
// - **Whose age** (docs/rules-ages/grilling-notes.md, 11): a gender word directly beside an age
//   phrase ("women under 30", "18 year old girls", "trans women 18 to 25") asks that gender's
//   Performers, whatever the Performers screens list: every one with a known age is in range, and
//   the Scene has one. "no", "without" or "not" directly before it asks the opposite: none of them
//   is known to be in range, and a Scene without the gender passes. Several each apply. The words
//   are the Owner's (`GENDER_WORDS`). Only beside a phrase that says it is an age, and only in a
//   search that is plain from end to end about whose age is meant and whether it is turned round
//   (`whoseAges` has the rules); in any other search no gender word is read so.
//   A negation word directly before a gender word with no age beside it ("lesbian no men", "no
//   men or trans men") leaves out every Scene that credits a Performer of that gender, whatever
//   the age: by the same rules, and only in a search that is plain.
//   Everywhere else a gender word is a word of the search like any other: looked up as part of a
//   name, dropped when it is filler ("girls"), else left as text for the title search. So it is
//   beside a bare number, "teen" or a decade ("girls 18", "men 30 minutes"), and inside a name
//   StashDB and the library know ("Women Seeking Women over 40": the Studio, and the Featured
//   Performers' age; "Men Over 30": the Studio, and no age), which `understand` reads first. And
//   so it is beside a word the search does not understand ("except men over 50", "women over 30
//   tattoos"): only between known names, quiet words, years, words for the newest and other
//   ages is a gender's age plain.
// - **Looks:** one word for a hair colour ("redhead", "blonde"), an ethnicity ("asian", "ebony",
//   "latina"), a nationality ("japanese", "czech") or "debut" asks for a featured Performer with
//   it, before a Tag of that name: StashDB's Performer data is more complete than its Scene Tags.
//   Only when this library has a Scene with it (else the word is read as before, a Tag, say), and
//   only once the catalogue is fully written with item shape 4: during the rewrite only rewritten
//   Scenes have the field, so before that the word is StashDB's Tag ("blonde" → Blonde Hair
//   (Female)). Ages have no Tag and are read either way, finding only rewritten Scenes until then.
// - **Stop words and title verbs** (2026-11-22): "or", "him", "she"… are never a name on their own,
//   and a verb StashDB has as a Tag ("watch", "fuck") beside one is a title's grammar ("Watch Him
//   Fuck Her"), so it stays a word. A whole title typed in is then found by `title-search.ts`.
// - **What is left stays as text** for Ether's full-text search (title and Performers). When
//   nothing is recognised, or StashDB cannot be asked, the search is exactly as typed: today's
//   behaviour.
//
// - **Learned words** (2026-11-22, `src/words/`): a run the rules above leave is looked up in what
//   the learning job learned from earlier searches with the owner's language model (`learned`), as
//   a Tag, Performer, Studio, look, age range or filler. Rules come first, so a learned word never
//   changes a search the rules already read; the name is checked against the library again here.
//   Nothing here calls the model: Ether refuses it on adapter requests, and a search must not wait.
//
// StashFlow cannot show how a search was understood (its search result has no such field), so
// nothing is reported back.

/** A Performer, Studio or Tag StashDB returned for a phrase, before exact matching. */
export interface NamedCandidate {
  /** StashDB's id: read by a Local Scene's auto-fill (`local/auto-fill.ts`), which keeps the Studio or Performer it names. */
  id?: string;
  name: string;
  aliases?: string[] | null;
  /** A Studio's web addresses (`matching/studio-word.ts`). */
  urls?: { url: string }[] | null;
  deleted?: boolean | null;
}

/** What StashDB returned for one phrase: the Tag it names (if any), and name-search candidates. */
export interface PhraseAnswer {
  tag: NamedCandidate | null;
  performers: NamedCandidate[];
  studios: NamedCandidate[];
}

/** One phrase to look up: `key` is its folded form, `text` the words as typed. */
export interface Phrase {
  key: string;
  text: string;
}

/** StashDB's answers for phrases, by key; a missing key found nothing. */
export type PhraseLookup = (phrases: Phrase[]) => Promise<Map<string, PhraseAnswer>>;

/** Whether this library holds a Scene with this value in this field. */
export type LibraryHas = (field: string, value: string) => Promise<boolean>;

/** How many Scenes here have a value, when counted (null: not known). */
export type LibrarySize = (field: string, value: string) => Promise<number | null>;

/**
 * A Tag's alias that is also a Studio's name reads as the Tag only when the Tag has this many
 * times the Studio's Scenes: "cream pie" is Creampie (69,881), not the Studio Cream pie (3); a
 * Studio named in full ("Female Agent", 409, against Casting's 6,362) is still the Studio.
 */
export const TAG_OVER_STUDIO = 100;

/** A search as Ether facets plus left-over words. */
export interface Understood {
  /** Every one must be in the Scene. */
  performers: string[];
  tags: string[];
  /**
   * Tags that also satisfy one of `tags`: the Tag a run of words named before it was split into its
   * words ("creampie anal": Anal Creampie, for both Creampie and Anal Sex). Accepted beside each of
   * those words' Tags, so the search finds the named Tag or every word's Tag together (2026-11-25).
   */
  tagAlso?: Record<string, string[]>;
  /** The Studio named, as its own name (`studio`) or as a network (`network`). */
  studios: { field: "studio" | "network"; name: string }[];
  years: number[];
  /** Featured Performers' looks the Scene must have, each as its field and value (`hair`: "Red"). */
  looks: { field: string; value: string }[];
  /** Ages every featured Performer with a known age is within, inclusive; lo > hi matches nothing. */
  ages: { lo: number; hi: number; every?: boolean } | null;
  /** Ages asked of one gender's Performers each (a gender word beside the age); absent when none is. */
  genderAges?: GenderAges[];
  /** Words left for Ether's text search ("" for none). */
  text: string;
}

/**
 * An age asked of one gender's Performers: every one of them with a known age is `lo` to `hi`, and
 * the Scene has one. With `not`, none of them is known to be `lo` to `hi`, and a Scene without the
 * gender passes. lo > hi: no age (the first matches nothing, the second leaves nothing out).
 */
export interface GenderAges {
  /** StashDB's gender (`AGE_FIELDS`' keys). */
  gender: string;
  lo: number;
  hi: number;
  not?: true;
  /**
   * With `not`, for a negation before a gender word with no age ("no men"): the Scene credits no
   * Performer of the gender at all, whatever the age and whether or not it is known. `lo` and `hi`
   * are then every age a search can name, and are not what is asked.
   */
  atAll?: true;
}

/** Words looked at for names, at most; the rest stay text. */
export const MAX_WORDS = 10;
/** The longest run of words looked up as one name. */
export const MAX_RUN = 4;

/** Connecting words: never a name on their own, dropped once something is recognised. */
const CONNECTORS = new Set(["and", "with", "in", "on", "of", "the", "a", "an", "by", "featuring", "feat", "ft", "starring", "plus", "vs", "x"]);
/** Words that say "Scenes": never a name on their own, dropped once something is recognised. */
const FILLER = new Set([
  "scene", "scenes", "video", "videos", "porn", "movie", "movies", "clip", "clips", "sex", "xxx",
  "girl", "girls", "woman", "women", "babe", "babes", "chick", "chicks", "lady", "ladies", "pornstar", "pornstars",
  "her", "their",
]);

/**
 * Stop words (2026-11-22): pronouns, conjunctions and the like, never a name on their own and
 * dropped from the text once something is recognised. A Scene title is a sentence ("Play Nice or
 * Watch Him Fuck Her"); read word by word, "or" and "him" were left as text, which no title
 * reading ANDed with Tags could match.
 */
const STOP_WORDS = new Set([
  "or", "but", "nor", "so", "if", "then", "than", "as", "at", "to", "for", "from", "into", "onto", "up", "out", "about",
  "he", "him", "his", "she", "hers", "it", "its", "i", "me", "my", "we", "us", "our", "you", "your", "yours", "they", "them",
  "is", "are", "was", "were", "be", "been", "this", "that", "these", "those", "not", "too",
]);

/**
 * Title verbs: words StashDB has as Tags or Tag aliases ("watch" is Watching, "fuck" a sex act)
 * that, beside a stop word, are a title's grammar ("Watch Him", "Fuck Her"), not a Tag asked for.
 * Beside a stop word they stay words; on their own, or among other names, they are read as before.
 */
const TITLE_VERBS = new Set([
  "watch", "watches", "watching", "fuck", "fucks", "fucking", "fucked", "play", "plays", "playing", "suck", "sucks", "sucking",
  "ride", "rides", "riding", "kiss", "kisses", "kissing", "lick", "licks", "licking", "love", "loves", "share", "shares", "sharing",
  "cheat", "cheats", "cheating", "tease", "teases", "teasing", "spank", "spanks", "spanking", "touch", "touches", "touching",
  "eat", "eats", "eating", "please", "pleases", "pleasing", "seduce", "seduces", "seduced", "seducing", "worship", "worships",
  "swallow", "swallows", "swallowing", "dominate", "dominates", "strip", "strips", "stripping", "spy", "spies", "spying",
  "bang", "bangs", "banging", "pound", "pounds", "pounding", "take", "takes", "taking", "get", "gets", "getting",
]);

/** Looks by word (several words read as the word they make): the field (item shape 4, `performerLooks`) and the value it holds. */
export const LOOK_WORDS: Record<string, { field: string; value: string }> = (() => {
  const out: Record<string, { field: string; value: string }> = {};
  const put = (field: string, value: string, ...words: string[]) => words.forEach((w) => (out[w] = { field, value }));
  put("hair", "Red", "redhead", "redheads", "ginger", "gingers", "redhaired");
  put("hair", "Blonde", "blonde", "blondes", "blond", "blonds");
  put("hair", "Brunette", "brunette", "brunettes");
  put("hair", "Auburn", "auburn");
  put("ethnicity", "Asian", "asian", "asians");
  put("ethnicity", "Black", "ebony", "ebonies");
  put("ethnicity", "Latin", "latina", "latinas", "latin", "latino", "latinos");
  put("ethnicity", "Indian", "indian", "indians");
  put("ethnicity", "Middle eastern", "arab", "arabs", "arabic");
  put("ethnicity", "Mixed", "mixedrace", "biracial");
  put("debuts", "yes", "debut", "debuts", "newcomer", "newcomers");
  const nations: [string, ...string[]][] = [
    ["Japan", "japanese"], ["Czechia", "czech"], ["Russia", "russian"], ["Ukraine", "ukrainian"], ["Germany", "german"],
    ["France", "french"], ["United Kingdom", "british"], ["United States", "american"], ["Canada", "canadian"],
    ["Australia", "australian", "aussie"], ["Brazil", "brazilian"], ["Colombia", "colombian"], ["Hungary", "hungarian"],
    ["Italy", "italian"], ["Spain", "spanish"], ["Netherlands", "dutch"], ["Poland", "polish"], ["China", "chinese"],
    ["South Korea", "korean"], ["Thailand", "thai"], ["Philippines", "filipina", "filipino"], ["Mexico", "mexican"],
    ["Venezuela", "venezuelan"], ["Romania", "romanian"], ["Sweden", "swedish"], ["Argentina", "argentinian"],
  ];
  for (const [country, ...words] of nations) put("country", country, ...words);
  return out;
})();

/** Ages a search can name (`MIN_AGE`, `MAX_AGE` in item.ts); from `PERFORMER_IDS_SHAPE` ages under 18 are kept too, never asked for. */
const YOUNGEST = 18;
const OLDEST = 120;
const UNDER = new Set(["under", "below", "younger", "less"]);
const OVER = new Set(["over", "above", "older", "more"]);
const COMPARATIVES = new Set(["younger", "less", "older", "more"]);
const TEEN = new Set(["teen", "teens", "teenage", "teenager", "teenagers"]);
const AT_LEAST = new Set(["min", "minimum"]);
/** Before an age: every featured Performer must be in it ("all 18", "both under 25"). */
const EVERY = new Set(["all", "every", "both", "each"]);
/** Words that may stand between `EVERY` and the age ("every performer over 30", "all girls 18"). */
const EVERY_NOUNS = new Set(["performer", "performers", "girl", "girls", "woman", "women", "one", "of", "them", "aged", "age"]);
const AT_MOST = new Set(["max", "maximum"]);
/**
 * The words that say whose age an age phrase is, when directly beside it: StashDB's gender for each.
 * **The Owner's list (docs/rules-ages/grilling-notes.md, 11): a word is added only with the Owner's
 * yes.** Left out on purpose: boy, boys, teen, and slang StashDB has as Tags. Each entry is one
 * word as typed (a hyphen kept: "non-binary", which folds to two words) or two words. The Owner
 * approved "non binary" and the hyphenated trans spellings on 2026-11-30.
 */
const GENDER_WORDS: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  const put = (gender: string, ...words: string[]) => words.forEach((w) => (out[w] = gender));
  put("FEMALE", "woman", "women", "girl", "girls", "female", "females", "lady", "ladies");
  put("MALE", "man", "men", "guy", "guys", "male", "males");
  put("TRANSGENDER_FEMALE", "trans woman", "trans women", "transwoman", "transwomen", "trans-woman", "trans-women");
  put("TRANSGENDER_MALE", "trans man", "trans men", "transman", "transmen", "trans-man", "trans-men");
  put("INTERSEX", "intersex");
  put("NON_BINARY", "non-binary", "nonbinary", "non binary");
  return out;
})();
/** The first word of each two-word gender ("trans", "non"): a one-word gender directly after one is that pair or no gender. */
const PAIR_FIRSTS = new Set(Object.keys(GENDER_WORDS).filter((w) => w.includes(" ")).map((w) => w.split(" ")[0]!));
/** Symbols that join gender words as "and" does ("women & men", "women/men"). */
const AND_SYMBOLS = /[&/+]/;
/**
 * Words a negation reaches across, as it does the quiet words ("without any men over 50", "no
 * more men over 50"), and takes with it: left in the text, Ether would search for the word. For
 * that reach only: everywhere else they are words like any other. **The Owner's list (approved
 * 2026-11-30, docs/rules-ages/grilling-notes.md, 11): a word is added only with the Owner's yes.**
 */
const NEGATION_REACHES_ACROSS = new Set(["any", "more"]);
/**
 * Units that say the number before them is no age ("under 30 minutes", "over 18 inches", "over 40
 * scenes"): directly after a phrase's number, the phrase is no gender's and is read with no
 * gender words. **The Owner's list (approved 2026-11-30, docs/rules-ages/grilling-notes.md, 11): a
 * word is added only with the Owner's yes.** "min" before a number is still "at least".
 */
const NOT_AGE_UNITS = new Set([
  "second", "seconds", "sec", "secs", "minute", "minutes", "min", "mins", "hour", "hours", "hr", "hrs", "day", "days", "week", "weeks", "month", "months",
  "inch", "inches", "cm", "foot", "feet", "ft", "lb", "lbs", "pound", "pounds", "kg",
  "scene", "scenes", "video", "videos", "clip", "clips", "episode", "episodes", "time", "times",
]);
/** After "year" or "years", words that make them a span of time, not an age ("20 years later"). The Owner's list, as `NOT_AGE_UNITS`. */
const YEARS_NOT_AGE = new Set(["later", "ago", "experience", "anniversary"]);
/**
 * Before a gender's age: no Performer of that gender is known to be in it. Before a gender word
 * with no age: no Performer of that gender at all. The Owner's three words ("not" approved 2026-11-30).
 */
const NEGATORS = new Set(["no", "without", "not"]);
/**
 * Words that say "not either" and are no word of `NEGATORS`: anywhere in a search they leave open
 * which ages are turned round, so beside a gender's age the search is not plain. The two the
 * spec names (docs/rules-ages/spec.md, "Search"); "nor" is a stop word and would else pass as a
 * quiet one.
 */
const UNLISTED_NEGATIONS = new Set(["nor", "neither"]);
/** "Years", in the words after a number that say it is an age ("25 years old", "25 yo"). */
const YEARS = new Set(["years", "year", "yo", "yrs", "yr"]);
const OLD = new Set([...YEARS, "old", "olds", "aged", "age"]);
/** "Newest first", the default order: recognised, no filter. ("new" is also a StashDB alias of Amateur.) */
const RECENT = new Set(["recent", "new", "newest", "latest"]);
/** A bare number up to this is an age (`agesOf`); "69" and the like stay words StashDB may know. */
const BARE_MAX = 59;

/**
 * A name or phrase in a form that compares across case, accents and punctuation:
 * "A.J. Applegate" and "aj applegate", "Mom's" and "moms", "Girl/Girl" and "girl girl".
 */
export function fold(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’.]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

interface Word {
  raw: string;
  key: string;
  /** As typed, punctuation included ("25+", "<30"). */
  typed?: string;
}

/** A word a known name holds, as the age rules see it: no word of theirs. */
const NAMED: Word = { raw: "\u0000", key: "\u0000", typed: "\u0000" };

const ageOf = (key: string) => (/^\d{2}$/.test(key) ? Number(key) : null);

/** What `agesOf` read in a search. */
export interface AgesRead {
  /** The ages asked with no gender word (when `plain`), every such phrase narrowing the last. */
  lo: number;
  hi: number;
  every?: boolean;
  /** Whether an age with no gender word was read. */
  plain: boolean;
  /** The ages asked of one gender each. */
  whose: GenderAges[];
  /** Every word read: the ages', and those in `taken`. */
  used: Set<number>;
  /** The words taken because a gender's age follows, or a gender is left out: gender words, "no", "all" and the like. */
  taken: Set<number>;
  /** Each gender word taken, as its first and last word. */
  genderWords: [number, number][];
  /** The gender words (their first place) whose age is turned round. */
  negated: Set<number>;
  /** The words directly beside a gender's age that only a known name makes plain (`whoseAges`). */
  beside: number[];
}

/**
 * The ages a search names, and the words that named them. "under 30" is 18–29, "over 40" 41–120,
 * "at least 25" and "25 or older" and "25+" and ">=25" 25–120, "at most 30" and "30 or younger" and
 * "<=30" 18–30, "<30" 18–29, ">40" 41–120, "25 to 30 years old" or "between 25 and 30" or "aged 25
 * to 30" or "25-30" 25–30, "25 year old" or "only 25" or "just 25" 25, "20s" 20–29, "teen" 18–19. A
 * bare number is not an age (it may be a title's), unless "years old", "under" or the like goes
 * with it, or it is the search's only one from 18 to `BARE_MAX`. `kept`: words a known name holds
 * (`understand`), which are read as no age. `genders` false: no gender
 * word is read, and every age is the Featured Performers'; so it is too
 * when the search is not plain (`whoseAges`). A search that names no age is read too when it
 * leaves a gender out ("no men": `whose` alone); null when it does neither.
 */
export function agesOf(search: Word[], kept: ReadonlySet<number> = new Set(), genders = true): AgesRead | null {
  // A known name's word is no part of an age, and stands between the words around it.
  const words = search.map((w, i) => (kept.has(i) ? NAMED : w));
  const used = new Set<number>();
  const key = (i: number) => words[i]?.key ?? "";
  /** Each age phrase read, in the order typed: its first and last word, and its ages. */
  const phrases: AgePhrase[] = [];
  /**
   * `says`: whether the words say the number is an age ("under", "aged", a range, a sign), which a
   * bare number, "teen" and a decade do not. `at`: where the phrase itself starts, when words before
   * it were taken with it ("all girls" before "18").
   */
  const take = (from: number, to: number, a: number, b: number, says: boolean, at = from) => {
    for (let k = from; k <= to; k++) used.add(k);
    // "years old" after it is part of the age, and says it is one ("old" alone may be the next word's: "18 old man").
    let end = to;
    let years = false;
    for (let k = to + 1; OLD.has(key(k)); k++) {
      used.add((end = k));
      years ||= YEARS.has(key(k));
    }
    // "30 minutes", "20 years later": a number of something else, which says it is no age.
    const unit = end === to ? NOT_AGE_UNITS.has(key(end + 1)) : (key(end) === "year" || key(end) === "years") && YEARS_NOT_AGE.has(key(end + 1));
    phrases.push({ from: at, to: end, lo: a, hi: b, says: (says || years) && !unit });
  };
  const typed = (i: number) => (words[i]?.typed ?? words[i]?.raw ?? "").trim();
  // "only 18", "all 18": that age for every Featured Performer, which every age is (below).
  let everyDirect = false;
  // A bare age ("18 lesbians") is that age, not StashDB's Tag Teen (18–22) by alias (2026-11-25,
  // the owner's rule): when it is the search's only bare two-digit number, so a date or a release
  // name ("26 11 17") is not read as ages.
  const bare = (i: number) => /^\d{2}$/.test(typed(i)) && (ageOf(key(i)) ?? 0) >= YOUNGEST && (ageOf(key(i)) ?? 99) <= BARE_MAX;
  const bareCount = words.filter((_, i) => /^\d{2}$/.test(typed(i))).length;
  for (let i = 0; i < words.length; i++) {
    if (used.has(i)) continue;
    const w = key(i);
    const t = typed(i);
    // Symbols, joined or apart: "<30", "> 40", "<=30", ">= 25", "≤30", "25+".
    const sym = /^(<=|>=|≤|≥|<|>)(\d{2})?$/.exec(t);
    if (sym) {
      const n = sym[2] !== undefined ? Number(sym[2]) : ageOf(key(i + 1));
      const last = sym[2] !== undefined ? i : i + 1;
      if (n !== null) {
        const op = sym[1];
        if (op === "<") take(i, last, YOUNGEST, n - 1, true);
        else if (op === ">") take(i, last, n + 1, OLDEST, true);
        else if (op === "<=" || op === "≤") take(i, last, YOUNGEST, n, true);
        else take(i, last, n, OLDEST, true);
        continue;
      }
    }
    if (/^\d{2}\+$/.test(t)) {
      const n = Number(t.slice(0, 2));
      take(i, i, n, OLDEST, true);
      continue;
    }
    // "at least 25", "at most 30", "min 25", "max 30".
    if ((w === "at" && (key(i + 1) === "least" || key(i + 1) === "most")) || AT_LEAST.has(w) || AT_MOST.has(w)) {
      const two = w === "at";
      const n = ageOf(key(i + (two ? 2 : 1)));
      if (n !== null) {
        const least = two ? key(i + 1) === "least" : AT_LEAST.has(w);
        take(i, i + (two ? 2 : 1), least ? n : YOUNGEST, least ? OLDEST : n, true);
        continue;
      }
    }
    // "between 25 and 30".
    if (w === "between" && ageOf(key(i + 1)) !== null && key(i + 2) === "and" && ageOf(key(i + 3)) !== null) {
      const a = ageOf(key(i + 1))!;
      const b = ageOf(key(i + 3))!;
      if (a <= b) {
        take(i, i + 3, a, b, true);
        continue;
      }
    }
    // "aged 25 to 30", "age 25-30".
    if ((w === "aged" || w === "age" || w === "ages") && ageOf(key(i + 1)) !== null && key(i + 2) === "to" && ageOf(key(i + 3)) !== null && ageOf(key(i + 1))! <= ageOf(key(i + 3))!) {
      take(i, i + 3, ageOf(key(i + 1))!, ageOf(key(i + 3))!, true);
      continue;
    }
    // "25 or older", "30 or younger".
    if (ageOf(w) !== null && key(i + 1) === "or" && (OVER.has(key(i + 2)) || UNDER.has(key(i + 2)))) {
      const n = ageOf(w)!;
      take(i, i + 2, OVER.has(key(i + 2)) ? n : YOUNGEST, OVER.has(key(i + 2)) ? OLDEST : n, true);
      continue;
    }
    // "under 30", "younger than 30" ("younger" and "less" need their "than"; "over 40" likewise).
    const than = key(i + 1) === "than" ? 1 : 0;
    const n = ageOf(key(i + 1 + than));
    const needsThan = COMPARATIVES.has(w);
    const decade = /^([2-9])0s$/.exec(w);
    const dash = /^(\d{2})[-–](\d{2})$/.exec(words[i]!.raw);
    const a = ageOf(w);
    if (n !== null && UNDER.has(w) && (!needsThan || than)) take(i, i + 1 + than, YOUNGEST, n - 1, true);
    else if (n !== null && OVER.has(w) && (!needsThan || than)) take(i, i + 1 + than, n + 1, OLDEST, true);
    else if (TEEN.has(w)) take(i, i, 18, 19, false);
    else if (decade) take(i, i, Number(decade[1]) * 10, Number(decade[1]) * 10 + 9, false);
    else if (dash && Number(dash[1]) <= Number(dash[2])) take(i, i, Number(dash[1]), Number(dash[2]), true);
    // "25 to 30 years old": without the "years old", two numbers may be anything.
    else if (a !== null && (key(i + 1) === "to" || key(i + 1) === "and") && ageOf(key(i + 2)) !== null && OLD.has(key(i + 3))) take(i, i + 2, a, ageOf(key(i + 2))!, true);
    else if (a !== null && OLD.has(key(i + 1)) && key(i + 1) !== "age" && key(i + 1) !== "aged") take(i, i, a, a, false);
    else if ((w === "aged" || w === "age") && ageOf(key(i + 1)) !== null) take(i, i + 1, ageOf(key(i + 1))!, ageOf(key(i + 1))!, true);
    // "only 18", "just 19", and "18 only": that age for every featured Performer, no one else
    // (2026-11-23; 2026-11-25 the number first and "every": "18 only lesbians" was StashDB's Tag
    // Teen (18–22), which "18" alone is by alias, and the word "only" left as text).
    else if ((w === "only" || w === "just") && ageOf(key(i + 1)) !== null) {
      take(i, i + 1, ageOf(key(i + 1))!, ageOf(key(i + 1))!, false);
      everyDirect = true;
    } else if (a !== null && /^\d{2}$/.test(t) && (key(i + 1) === "only" || key(i + 1) === "just")) {
      take(i, i + 1, a, a, false);
      everyDirect = true;
    }
    // "18 to 25": a range, which says it is one of ages; "18 and 21" a range too, which may as well
    // be two numbers of a title; "18" alone: that age (`bare`).
    else if (bare(i) && (key(i + 1) === "to" || key(i + 1) === "and") && bare(i + 2) && a! <= ageOf(key(i + 2))!) take(i, i + 2, a!, ageOf(key(i + 2))!, key(i + 1) === "to");
    else if (bare(i) && bareCount === 1) take(i, i, a!, a!, false);
    // "all 18", "both 19", "every girl 20": that age, for every featured Performer.
    else if (EVERY.has(w)) {
      let j = i + 1;
      while (EVERY_NOUNS.has(key(j)) && key(j) !== "aged" && key(j) !== "age") j++;
      const n = ageOf(key(j));
      if (n !== null && /^\d{2}$/.test(typed(j)) && !UNDER.has(key(j + 1)) && !OVER.has(key(j + 1)) && key(j + 1) !== "to" && key(j + 1) !== "or" && !OLD.has(key(j + 1))) {
        take(i, j, n, n, false, j);
        everyDirect = true;
      }
    }
  }
  // Not plain whose age is meant, or gender words not read at all: every phrase is the Featured Performers'.
  const bound: Bound = (genders ? whoseAges(words, phrases, used) : null) ?? { whose: [], unbound: phrases, taken: new Set(), genderWords: [], negated: new Set(), beside: [] };
  for (const k of bound.taken) used.add(k);
  // No age, and no gender left out ("no men" names no age and is read here all the same).
  if (used.size === 0) return null;
  let lo = YOUNGEST;
  let hi = OLDEST;
  for (const p of bound.unbound) {
    lo = Math.max(lo, p.lo);
    hi = Math.min(hi, p.hi);
  }
  // "all 18", "both under 25", "every performer over 30", "each aged 20 to 25": every featured
  // Performer with a known age is in range, not just one (2026-11-23).
  const first = Math.min(...used);
  for (const k of everyBefore(words, first)) used.add(k);
  // Every age a search reads is strict (2026-11-25, the owner's rule): every featured Performer in
  // range, not one of them; "all", "both" and the like are still read, and change nothing.
  void everyDirect;
  return { lo, hi, every: true, plain: bound.unbound.length > 0, whose: bound.whose, used, taken: bound.taken, genderWords: bound.genderWords, negated: bound.negated, beside: bound.beside };
}

/**
 * "All", "every", "both" or "each" before the word at `first`, with the words that may follow it
 * ("every performer", "all of them"): their places, none when there is no such word within two.
 */
function everyBefore(words: Word[], first: number, free: (i: number) => boolean = () => true): number[] {
  const key = (i: number) => words[i]?.key ?? "";
  for (let k = first - 1; k >= 0 && k >= first - 2 && free(k); k--) {
    if (EVERY.has(key(k))) return Array.from({ length: first - k }, (_, n) => k + n);
    if (!EVERY_NOUNS.has(key(k))) break;
  }
  return [];
}

/** One age phrase of a search: its first and last word, its ages, and whether its words say it is an age. */
interface AgePhrase {
  from: number;
  to: number;
  lo: number;
  hi: number;
  /** Its words say it is an age (`take` in `agesOf`): only such a phrase is a gender's. */
  says: boolean;
}

/** Gender words joined by "and" or "or" ("men or women"): their genders, and each word's first and last place. */
interface GenderUnit {
  kind: "genders";
  from: number;
  to: number;
  genders: string[];
  words: [number, number][];
  /** "Trans" or "non" stands directly before it, and it is not their approved pair ("trans girls", "non trans women"). */
  odd: boolean;
}

/** Age phrases that say they are ages, directly side by side ("over 20 under 25"). */
interface PhraseRun {
  kind: "phrases";
  from: number;
  to: number;
  phrases: AgePhrase[];
}

/** Whose ages a search's phrases are: the genders' ages, and the words taken to say so. */
interface Bound {
  whose: GenderAges[];
  /** The phrases no gender takes (none that says it is an age). */
  unbound: AgePhrase[];
  taken: Set<number>;
  genderWords: [number, number][];
  /** The gender words (their first place) whose age is turned round. */
  negated: Set<number>;
  /** The words directly before or after a pair that are plain only as part of a known name. */
  beside: number[];
}

/**
 * Whose ages a search's age phrases are (grilling note 11), and the words taken to say so; null
 * when the search is not plain. **A search binds whose age only when it reads plainly from end to
 * end** (ticket 09): where any part leaves it open whose age is meant, or whether it is turned
 * round, nothing in the whole search binds and it is read with no gender words at all. A wrong
 * binding lists the opposite of what was asked, and a search half bound reads one part each way.
 *
 * Plain means all of this:
 * - Every gender word of the search takes an age, and every phrase that says it is an age
 *   (`AgePhrase.says`) is some gender's. A gender word is one as typed, less the punctuation
 *   around it (not "girl's"), and not after "trans" or "non" unless that is the approved pair.
 *   Gender words joined by "and", "or", "&", "/" or "+" are one unit, asked the same; phrases
 *   directly side by side are one run ("women over 20 under 25").
 * - Units and runs stand directly beside each other, a unit before every run ("women under 30 men
 *   over 50") or after every run ("under 30 women over 50 men") of a stretch.
 * - "All", "every", "both" or "each" before a pair is part of it. Every negation word ("no",
 *   "without", "not") of the search turns a pair round: it stands before the pair with nothing
 *   between but quiet words (`isQuiet`), punctuation, "any" or "more", and not directly after "or"
 *   ("hot or not"). It turns round every pair after it too, which must follow across an "or" (with
 *   only such words beside the "or": "no woman under 30 or a man over 50"). A pair after a
 *   turned-round one that the negation does not so reach ("no women under 30 and men over 50")
 *   leaves the search not plain. A turned-round gender takes one age: "no men over 20 under 30"
 *   may leave out the men between the two or the men in either.
 * - Nothing else in the search may turn an age round unseen: no "nor" or "neither" anywhere
 *   (`UNLISTED_NEGATIONS`), no gender word typed with a sign before it ("-men", "!men").
 * - The word directly before each pair (its negation word and "all" included) and the word
 *   directly after it are words the reader understands: another pair's or an age's, a quiet word,
 *   a year or a word for the newest (`isModifier`: "women under 30 2019", "new women under 30"),
 *   a word a negation reached across, or a word of a known name. Any other word there may be a
 *   negation no list holds ("except men over 50") or a unit ("women over 30 tattoos"), and such
 *   lists never end. Which words are a name's only `understand` knows: they are handed back in
 *   `beside`, and the search is plain only if every one is.
 * - A typed word that joins gender words ("women/men") holds gender words only: not
 *   "men/women/trans" before "women".
 * - Some age is all that is asked of each gender: not "women under 30 over 50" (no age is both),
 *   nor "men over 50 no men over 30" (every age asked is left out).
 *
 * **A gender word with no age beside it is a gender left out** (`GenderAges.atAll`: no Performer of
 * it at all) when a negation word of its own turns it round ("no men", "lesbian without men", "no
 * men or trans men", "women under 30 no men"), under every rule above that can apply to it: the
 * same reach of the negation word, the same understood words before and after, the same joins. A
 * gender word with no age and no negation word of its own makes the search not plain where
 * something else binds ("women under 30 men", "no men women"), and is a word like any other where
 * nothing does ("lesbian men", "girls kissing"). So does a number directly after it that does not
 * say it is an age ("no girls 25 minutes"), and the same gender asked for and left out ("men over
 * 50 no men").
 */
function whoseAges(words: Word[], phrases: AgePhrase[], used: ReadonlySet<number>): Bound | null {
  const key = (i: number) => words[i]?.key ?? "";
  const asTyped = (i: number) => words[i]?.raw.toLowerCase() ?? "";
  const taken = new Set<number>();
  const free = (i: number) => i >= 0 && i < words.length && !used.has(i) && !taken.has(i);
  /** A word that joins as "and" does: "and" or one of its symbols. */
  const isAnd = (i: number) => free(i) && (key(i) === "and" || (asTyped(i).length === 1 && AND_SYMBOLS.test(asTyped(i))));
  const isOr = (i: number) => free(i) && key(i) === "or";
  /** A word a negation reaches across. */
  const passedOver = (i: number) => free(i) && !NEGATORS.has(key(i)) && (isQuiet(words[i]!) || NEGATION_REACHES_ACROSS.has(key(i)));
  /** The gender word that starts at `i`, two words before one, or one-word genders joined by a symbol: the genders and its last place. */
  const genderAt = (i: number): { genders: string[]; to: number; odd: boolean } | null => {
    if (!free(i)) return null;
    const odd = PAIR_FIRSTS.has(asTyped(i - 1));
    const two = free(i + 1) ? GENDER_WORDS[`${asTyped(i)} ${asTyped(i + 1)}`] : undefined;
    if (two) return { genders: [two], to: i + 1, odd };
    const genders = asTyped(i).split(AND_SYMBOLS).map((w) => GENDER_WORDS[w]);
    return genders.every((g): g is string => g !== undefined) ? { genders, to: i, odd } : null;
  };
  /** A word typed with a sign before it ("-men", "!men"), which may turn it round; a quote or a bracket is no sign. */
  const signed = (i: number) => /^[^\p{L}\p{N}"'“”‘’«»([{]/u.test(words[i]?.typed ?? "");
  /** A typed word that joins a gender word, or the first word of a two-word one, to something that is no gender word ("men/women/trans"). */
  const halfJoined = (i: number) => {
    const parts = asTyped(i).split(AND_SYMBOLS);
    return parts.length > 1 && parts.some((w) => GENDER_WORDS[w] !== undefined || PAIR_FIRSTS.has(w)) && parts.some((w) => GENDER_WORDS[w] === undefined);
  };
  const tokens: (GenderUnit | PhraseRun)[] = [];
  for (const p of phrases.filter((x) => x.says)) {
    const last = tokens.at(-1);
    if (last?.kind === "phrases" && p.from === last.to + 1) {
      last.phrases.push(p);
      last.to = p.to;
    } else tokens.push({ kind: "phrases", from: p.from, to: p.to, phrases: [p] });
  }
  for (let i = 0; i < words.length; i++) {
    const first = genderAt(i);
    if (!first) continue;
    const unit: GenderUnit = { kind: "genders", from: i, to: first.to, genders: [...first.genders], words: [[i, first.to]], odd: first.odd };
    for (let next = genderAt(unit.to + 2); next && (isAnd(unit.to + 1) || isOr(unit.to + 1)); next = genderAt(unit.to + 2)) {
      unit.genders.push(...next.genders);
      unit.words.push([unit.to + 2, next.to]);
      unit.odd ||= next.odd;
      unit.to = next.to;
    }
    if (unit.words.some(([from, to]) => signed(from) || signed(to))) return null;
    tokens.push(unit);
    i = unit.to;
  }
  const nothing: Bound = { whose: [], unbound: phrases, taken, genderWords: [], negated: new Set(), beside: [] };
  // No gender word: nothing to bind, and nothing unclear.
  if (!tokens.some((t) => t.kind === "genders")) return nothing;
  tokens.sort((a, b) => a.from - b.from);
  // Each stretch of tokens directly beside each other, as its pairs of a gender unit and a phrase
  // run, or a gender unit on its own (`run` null), which is plain only with a negation word of its
  // own (below). Any other token no pair takes (an age with no gender word) is not plain.
  const pairs: { genders: GenderUnit; run: PhraseRun | null }[] = [];
  for (let at = 0; at < tokens.length; ) {
    let end = at + 1;
    while (end < tokens.length && tokens[end]!.from === tokens[end - 1]!.to + 1) end++;
    const stretch = tokens.slice(at, end);
    at = end;
    const order = stretch.map((t) => (t.kind === "genders" ? "g" : "p")).join("");
    if (order === "g") {
      pairs.push({ genders: stretch[0] as GenderUnit, run: null });
      continue;
    }
    if (!/^(gp)+$|^(pg)+$/.test(order)) return null;
    for (let k = 0; k < stretch.length; k += 2) {
      const [a, b] = [stretch[k]!, stretch[k + 1]!];
      pairs.push(a.kind === "genders" ? { genders: a, run: b as PhraseRun } : { genders: b as GenderUnit, run: a });
    }
  }
  if (pairs.some((p) => p.genders.odd)) return null;
  // A joined list of gender words binds whole or not at all: which of its parts the age is asked of is not plain.
  if (words.some((_, i) => free(i) && halfJoined(i))) return null;
  const whose: GenderAges[] = [];
  const genderWords: [number, number][] = [];
  const negated = new Set<number>();
  /** The last place of the pair before, once a pair has been turned round. */
  let negatedUpTo: number | null = null;
  let last = -1;
  /** The word directly before and directly after each pair, its negation word and "all" included. */
  const neighbours: number[] = [];
  /** The words a negation carried across to reach its next pair. */
  const reached = new Set<number>();
  for (const { genders, run } of pairs) {
    const head = Math.min(genders.from, run?.from ?? genders.from);
    const tail = Math.max(genders.to, run?.to ?? genders.to);
    const every = run ? everyBefore(words, head, free) : [];
    const start = every[0] ?? head;
    // The negation word before it, past the words a negation reaches across.
    let at = start - 1;
    while (passedOver(at)) at--;
    let not = free(at) && NEGATORS.has(key(at));
    // "Hot or not girls under 25": a phrase of its own.
    if (not && key(at - 1) === "or") return null;
    // A gender word with no age is a gender left out only by a negation word of its own, and not
    // with a number directly after it that does not say it is an age ("no girls 25 minutes").
    if (!run && (!not || used.has(tail + 1))) return null;
    neighbours.push((not ? at : start) - 1, tail + 1);
    if (not) {
      taken.add(at);
      // "Without any men": the word reached across is the negation's, not a word to search for.
      for (let i = at + 1; i < start; i++) if (NEGATION_REACHES_ACROSS.has(key(i))) taken.add(i);
    } else if (negatedUpTo !== null) {
      // After a pair turned round, this one is too, and only across an "or": "no women under 30 or
      // men over 50". After "and", "nor", or nothing at all, it may be or not.
      const between = Array.from({ length: start - last - 1 }, (_, k) => last + 1 + k);
      if (!between.some(isOr) || between.some((i) => !passedOver(i) || isAnd(i))) return null;
      for (const i of between) {
        reached.add(i);
        if (NEGATION_REACHES_ACROSS.has(key(i))) taken.add(i);
      }
      not = true;
    }
    // "No men over 20 under 30": none between the two, or none in either? One negated gender, one age.
    if (not && run && run.phrases.length > 1) return null;
    last = tail;
    if (not) negatedUpTo = last;
    for (let k = genders.from; k <= genders.to; k++) taken.add(k);
    for (const k of every) taken.add(k);
    genderWords.push(...genders.words);
    for (const [index, gender] of genders.genders.entries()) {
      if (not) negated.add(genders.words[index]?.[0] ?? genders.from);
      if (!run) {
        if (!whose.some((x) => x.gender === gender && x.atAll)) whose.push({ gender, lo: YOUNGEST, hi: OLDEST, not: true, atAll: true });
      }
      // Each "no" is its own thing left out; one gender asked twice narrows.
      else if (not) whose.push({ gender, lo: run.phrases[0]!.lo, hi: run.phrases[0]!.hi, not: true });
      else {
        const lo = Math.max(YOUNGEST, ...run.phrases.map((p) => p.lo));
        const hi = Math.min(OLDEST, ...run.phrases.map((p) => p.hi));
        const asked = whose.find((x) => x.gender === gender && !x.not);
        if (asked) {
          asked.lo = Math.max(asked.lo, lo);
          asked.hi = Math.min(asked.hi, hi);
        } else whose.push({ gender, lo, hi });
      }
    }
  }
  // "Women under 30 over 50", "men over 50 no men over 30": no age is all that is asked of the
  // gender, so one of the phrases is likely not what it reads as.
  const within = (a: GenderAges, b: GenderAges) => a.gender === b.gender && a.lo >= b.lo && a.hi <= b.hi;
  if (whose.some((a) => a.lo > a.hi || (!a.not && whose.some((b) => b.not && within(a, b))))) return null;
  // A negation word that turned nothing round ("no condom men over 50", "men over 50 not women"):
  // what it is said of is not plain.
  if (words.some((_, i) => free(i) && (NEGATORS.has(key(i)) || UNLISTED_NEGATIONS.has(key(i))))) return null;
  // A word beside a pair that is no age's, no pair's, not quiet, no year or word for the newest
  // (`isModifier`: "women under 30 2019", "new women under 30") and not in a negation's reach: the
  // search is plain only if it is a known name's, which `understand` finds out.
  const beside = neighbours.filter((i) => free(i) && !isQuiet(words[i]!) && !isModifier(words[i]!) && !reached.has(i));
  return { whose, unbound: phrases.filter((p) => !p.says), taken, genderWords, negated, beside };
}

const yearOf = (w: Word) => (/^(19[5-9]\d|20[0-4]\d)$/.test(w.key) ? Number(w.key) : null);
const isQuiet = (w: Word) => w.key === "" || CONNECTORS.has(w.key) || FILLER.has(w.key) || STOP_WORDS.has(w.key);
const isStop = (w: Word | undefined) => w !== undefined && (STOP_WORDS.has(w.key) || FILLER.has(w.key));
export const isModifier = (w: Word) => RECENT.has(w.key) || yearOf(w) !== null;

/** Whether every word of a run is a whole word of the Tag's name ("lesbian threesome": Threesome (Lesbian)). */
function namedBy(tag: string, run: Word[]): boolean {
  const own = new Set(fold(tag).split(" "));
  return run.every((w) => own.has(w.key) || own.has(singular(w.key) ?? ""));
}

/** `tagFamily` in the library's names, read once for each list of them: 5,700 names take 0.15 s, and a search's answer reads its list up to nine times. */
export function tagFamilyIn(tag: string, names: string[]): string[] {
  const known = familiesOf.get(names) ?? new Map<string, string[]>();
  familiesOf.set(names, known);
  const family = known.get(tag) ?? tagFamily(tag, names);
  known.set(tag, family);
  return family;
}

/** By the list of names it was read from. */
const familiesOf = new WeakMap<string[], Map<string, string[]>>();

/**
 * A Tag and the library's Tags named after it (2026-11-24): every Tag whose name holds the Tag's
 * whole name as whole words, so "lesbian" also finds Twosome (Lesbian), Lesbian Action and
 * Threesome (Lesbian) (14 Tags, 85,851 Scenes against Lesbian's 60,844, live). The Tag first,
 * then the rest by name; at most `max`.
 */
export function tagFamily(tag: string, names: Iterable<string>, max = 64): string[] {
  const own = fold(tag);
  if (!own) return [tag];
  const escaped = own.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const within = new RegExp(`(^| )${escaped}( |$)`);
  // Non-Lesbian is not a kind of Lesbian.
  const negated = new RegExp(`(^| )(non|not|no|anti) ${escaped}( |$)`);
  const rest = [...new Set(names)].filter((n) => n !== tag && within.test(fold(n)) && !negated.test(fold(n))).sort();
  return [tag, ...rest].slice(0, max);
}

/** A one-word phrase also tried without a plural "s" for Tags: "threesomes", "blondes". */
const singular = (key: string) => (key.length > 3 && key.endsWith("s") && !key.endsWith("ss") ? key.slice(0, -1) : null);

/** The phrases a search looks up: runs of up to `MAX_RUN` words, not starting or ending in a connector. */
export function phrasesOf(words: Word[]): Phrase[] {
  const out = new Map<string, string>();
  const head = words.slice(0, MAX_WORDS);
  for (let i = 0; i < head.length; i++) {
    for (let n = 1; n <= MAX_RUN && i + n <= head.length; n++) {
      const run = head.slice(i, i + n);
      const first = run[0]!;
      const last = run[n - 1]!;
      if (first.key === "" || last.key === "" || CONNECTORS.has(first.key) || CONNECTORS.has(last.key)) continue;
      if (n === 1 && (isQuiet(first) || isModifier(first))) continue;
      const key = run.map((w) => w.key).join(" ");
      if (!out.has(key)) out.set(key, run.map((w) => w.raw).join(" "));
      const one = n === 1 ? singular(key) : null;
      if (one && !out.has(one)) out.set(one, one);
    }
  }
  return [...out].map(([key, text]) => ({ key, text }));
}

/** The words of a search, each with its folded key ("" for punctuation such as "&", a connector). */
export function wordsOf(q: string): Word[] {
  return q
    .split(/\s+/)
    .filter((raw) => raw !== "")
    .map((raw) => ({ raw: raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") || raw, key: fold(raw), typed: raw }));
}

const live = (c: NamedCandidate) => !c.deleted;

/** The candidate whose own name is the phrase, else (when allowed) one with it as an alias. */
function exact(list: NamedCandidate[], key: string, aliases: boolean): string | null {
  const own = list.find((c) => live(c) && fold(c.name) === key);
  if (own) return own.name;
  if (!aliases) return null;
  return list.find((c) => live(c) && (c.aliases ?? []).some((a) => fold(a) === key))?.name ?? null;
}

/** What a run of words means. `age` and `filler` come only from learned words (`src/words/`). */
export type Meaning =
  | { kind: "performer"; name: string }
  | { kind: "tag"; name: string }
  | { kind: "studio"; name: string; field: "studio" | "network" }
  | { kind: "look"; field: string; value: string }
  | { kind: "age"; lo: number; hi: number }
  | { kind: "filler" };

/** Learned meanings by folded phrase (`src/words/learned.ts`). */
export type LearnedWords = ReadonlyMap<string, Meaning>;

/**
 * What a search means, or null when nothing in it is recognised (then it is searched as typed).
 * Never throws for a lookup failure: the caller treats one as "nothing recognised".
 *
 * `looks: false` (the catalogue not yet fully written with item shape 4): look words are not read
 * as looks, so "blonde" is StashDB's Tag (Blonde Hair (Female), 46,787 Scenes) rather than the
 * `hair` field only rewritten Scenes have (11,241 mid-rewrite, 2026-11-21), and "brazzers blonde
 * 2019" is not empty. Ages have no Tag to fall back to and are read either way: until the rewrite
 * finishes they find only rewritten Scenes.
 *
 * `genderAges: false` reads no gender word as whose age is meant: every age is the Featured
 * Performers', which is also what a search that is not plain gets (`whoseAges`).
 */
export async function understand(q: string, lookup: PhraseLookup, has: LibraryHas, options: { looks?: boolean; learned?: LearnedWords; size?: LibrarySize; onLearned?: (phrase: string) => void; genderAges?: boolean } = {}): Promise<Understood | null> {
  const looks = options.looks ?? true;
  const learned = options.learned;
  const typed = wordsOf(q);
  if (typed.length === 0) return null;
  // Ages first: their words are never names. A gender word beside an age is the age's, unless a
  // known name holds it ("Women Seeking Women over 40", "Men Over 30": `held` below). So when the
  // ages would take such a word, the names are looked up among every word of the search too.
  const beside = agesOf(typed, new Set(), options.genderAges ?? true);
  const without = (taken: ReadonlySet<number>) => typed.flatMap((w, at) => (taken.has(at) ? [] : [{ ...w, at }]));
  const everyWord = without(new Set());
  const phrases = phrasesOf(without(beside?.used ?? new Set()));
  for (const p of beside?.taken.size ? phrasesOf(everyWord) : []) if (!phrases.some((x) => x.key === p.key)) phrases.push(p);
  // The search as typed, when its punctuation is part of a Tag's alias the words lose ("Breasts
  // (Large)", "Sixty-Nine(69)", "黑发（女）"): StashDB matches that alias only whole.
  const whole = q.trim().replace(/\s+/g, " ");
  const wholeKey = `=${whole}`;
  if (!beside && whole !== typed.map((w) => w.raw).join(" ") && /[\p{L}\p{N}]/u.test(whole)) phrases.push({ key: wholeKey, text: whole });
  // Ages and looks need no StashDB: when it cannot be asked they are still read, names are not.
  const ownWords = beside !== null || (looks && typed.some((w) => LOOK_WORDS[w.key])) || (learned !== undefined && phrases.some((p) => learned.has(p.key)));
  const ask = async (asked: Phrase[]) =>
    asked.length > 0
      ? lookup(asked).catch((caught: unknown) => {
        if (ownWords) return new Map<string, PhraseAnswer>();
        throw caught;
      })
      : new Map<string, PhraseAnswer>();
  const answers = await ask(phrases);

  const tagOf = (key: string): string | null => {
    const a = answers.get(key);
    if (a?.tag && live(a.tag)) return a.tag.name;
    const one = key.includes(" ") ? null : singular(key);
    const b = one ? answers.get(one) : undefined;
    return b?.tag && live(b.tag) ? b.tag.name : null;
  };

  const studioMeaning = async (name: string): Promise<Meaning | null> => {
    const [own, network] = await Promise.all([has("studio", name), has("network", name)]);
    // A network (Brazzers) has most of its Scenes under its sub-studios.
    if (network) return { kind: "studio", name, field: "network" };
    return own ? { kind: "studio", name, field: "studio" } : null;
  };

  /** Set by `meaningOf` when it splits a run that named a Tag the library has. */
  let splitTag: string | null = null;
  /** The learned phrases `meaningOf` read, for `onLearned` once the reading is the search's. */
  let heard: string[] = [];
  const meaningOf = async (run: Word[]): Promise<Meaning | null> => {
    const key = run.map((w) => w.key).join(" ");
    const a = answers.get(key);
    const several = run.length > 1;
    let tag = tagOf(key);
    // "lesbian threesome" is StashDB's alias of Threesome (Lesbian); the owner means both Tags. Only
    // when the Tag is named by those words: "red head" is Red Hair, though "red" alone is
    // Professional Production and "head" Blowjob, and "blow job" Blowjob, not it and Work
    // Fantasies (live, 2026-11-24: 10,176 and 5,361 Scenes instead of 59,830 and 327,165).
    if (tag && several && fold(tag) !== key && run.every((w) => tagOf(w.key) !== null) && namedBy(tag, run)) {
      // Its words are read one by one; the Tag they named still counts for each.
      if (await has("tags", tag)) splitTag = tag;
      tag = null;
    }
    const performer = a ? exact(a.performers, key, several) : null;
    const studio = a ? exact(a.studios, key, true) : null;
    const order: (() => Promise<Meaning | null>)[] = [];
    const asPerformer = async () => (performer && (await has("performers", performer)) ? ({ kind: "performer", name: performer } as Meaning) : null);
    const asStudio = async () => (studio ? studioMeaning(studio) : null);
    const asTag = async () => (tag && (await has("tags", tag)) ? ({ kind: "tag", name: tag } as Meaning) : null);
    // A look in several words reads as the word they make: "red head" is "redhead" (2026-11-24:
    // 3,713 Scenes for "lesbian red head", the Red Hair Tags, against 7,964 for "lesbian redhead").
    const look = !looks ? undefined : several ? LOOK_WORDS[key.replace(/ /g, "")] : LOOK_WORDS[key];
    const asLook = async () => (look && (await has(look.field, look.value)) ? ({ kind: "look", ...look } as Meaning) : null);
    // Learned last: the rules' own reading always wins. The name is checked again, as the
    // library may have changed since it was learned.
    const checked = async (m: Meaning): Promise<Meaning | null> => {
      switch (m.kind) {
        case "performer":
          return (await has("performers", m.name)) ? m : null;
        case "tag":
          return (await has("tags", m.name)) ? m : null;
        case "studio":
          return studioMeaning(m.name);
        case "look":
          return looks && (await has(m.field, m.value)) ? m : null;
        default:
          return m;
      }
    };
    // Learned last, so a learned meaning that answers is the one read: `onLearned` hears it.
    const asLearned = async (): Promise<Meaning | null> => {
      const m = learned?.get(key);
      const read = m ? await checked(m) : null;
      if (read) heard.push(key);
      return read;
    };
    // The Tag first when it dwarfs the Studio the same words name.
    const tagDwarfs = async () => {
      if (!tag || !studio || !options.size) return false;
      const [t, own, network] = await Promise.all([options.size("tags", tag), options.size("studio", studio), options.size("network", studio)]);
      return t !== null && t >= TAG_OVER_STUDIO * Math.max(1, own ?? 0, network ?? 0);
    };
    if (several && (await tagDwarfs())) order.push(asPerformer, asTag, asStudio, asLook, asLearned);
    else if (several) order.push(asPerformer, asStudio, asLook, asTag, asLearned);
    else order.push(asLook, asTag, asStudio, asPerformer, asLearned);
    for (const attempt of order) {
      const m = await attempt();
      if (m) return m;
    }
    return null;
  };

  /** The names, years and left-over words among `words` (each with its place in the search), with these ages. */
  const read = async (words: (Word & { at: number })[], ages: AgesRead | null) => {
    const out: Understood = { performers: [], tags: [], studios: [], years: [], looks: [], ages: ages?.plain ? { lo: ages.lo, hi: ages.hi, ...(ages.every ? { every: true } : {}) } : null, text: "" };
    if (ages && ages.whose.length > 0) out.genderAges = ages.whose;
    const left: Word[] = [];
    let recognised = ages !== null;
    /** Runs split into their words, by word index: the Tag each named. */
    const splits: { from: number; to: number; tag: string }[] = [];
    const also = new Map<string, Set<string>>();
    /** Each run of several words read as a name, as its words' places in the search. */
    const names: number[][] = [];
    /** The place of every word read as part of a Performer, Studio, Tag or look. */
    const claimed = new Set<number>();
    heard = [];
    for (let i = 0; i < words.length; ) {
      let matched = 0;
      let filler = false;
      if (i < MAX_WORDS) {
        for (let n = Math.min(MAX_RUN, MAX_WORDS - i, words.length - i); n >= 1 && matched === 0; n--) {
          const run = words.slice(i, i + n);
          if (!phrases.some((p) => p.key === run.map((w) => w.key).join(" "))) continue;
          // "Watch Him", "Fuck Her": a title's verb beside a stop word stays a word.
          if (n === 1 && TITLE_VERBS.has(run[0]!.key) && (isStop(words[i - 1]) || isStop(words[i + 1]))) continue;
          splitTag = null;
          const m = await meaningOf(run);
          if (splitTag) splits.push({ from: i, to: i + n, tag: splitTag });
          if (!m) continue;
          matched = n;
          if (m.kind !== "filler" && m.kind !== "age") for (const w of run) claimed.add(w.at);
          if (n > 1 && m.kind !== "filler" && m.kind !== "age") names.push(run.map((w) => w.at));
          if (m.kind === "performer") out.performers.push(m.name);
          else if (m.kind === "tag") {
            out.tags.push(m.name);
            for (const s of splits) {
              if (i >= s.from && i + n <= s.to && s.tag !== m.name) also.set(m.name, (also.get(m.name) ?? new Set()).add(s.tag));
            }
          }
          else if (m.kind === "look") out.looks.push({ field: m.field, value: m.value });
          else if (m.kind === "studio") out.studios.push({ field: m.field, name: m.name });
          else if (m.kind === "age") out.ages = { lo: Math.max(out.ages?.lo ?? YOUNGEST, m.lo), hi: Math.min(out.ages?.hi ?? OLDEST, m.hi), ...(out.ages?.every ? { every: true } : {}) };
          // A learned filler asks for nothing and is no reading on its own: "random clip", all filler,
          // read as nothing listed the whole library (live trial 2026-11-27); it stays as typed.
          else if (m.kind === "filler") filler = true;
        }
      }
      if (matched > 0) {
        if (!filler) recognised = true;
        i += matched;
        continue;
      }
      const w = words[i]!;
      const year = yearOf(w);
      if (year !== null) {
        out.years.push(year);
        recognised = true;
      } else if (RECENT.has(w.key)) recognised = true;
      else left.push(w);
      i++;
    }
    return { out, left, recognised, also, names, claimed, heard };
  };
  // A name holds a word the ages would take when, among every word of the search, it is read with
  // that word in it as a name of several words that is not the gender's own two ("trans women").
  // The search is then not plain, whatever else in it could bind ("Men Over 30 women under 25"):
  // it is read with no gender words at all. One thing differs from that
  // reading: a name that took an age's own words keeps them, and they are no age ("Men Over 30" is
  // the Studio), unless a negation turns that age round ("no men over 30": the Studio left out, or
  // no man over 30?).
  let ages = beside;
  if (beside && beside.taken.size > 0) {
    const held = (await read(everyWord, null)).names;
    const ownWord = (name: number[]) => beside.genderWords.some(([from, to]) => name.length === to - from + 1 && name[0] === from);
    const holding = held.filter((name) => !ownWord(name) && name.some((at) => beside.taken.has(at)));
    const holdsAge = (name: number[]) => name.some((at) => beside.used.has(at) && !beside.taken.has(at));
    if (holding.length > 0) {
      const negatedName = holding.some((name) => holdsAge(name) && name.some((at) => beside.negated.has(at)));
      ages = agesOf(typed, new Set(negatedName ? [] : holding.filter(holdsAge).flat()), false);
    }
  }
  /** The search read with these ages, the names looked up among the words they leave. */
  const readWith = async (given: AgesRead | null) => {
    const more = phrasesOf(without(given?.used ?? new Set())).filter((p) => !phrases.some((x) => x.key === p.key));
    for (const [key, a] of await ask(more)) answers.set(key, a);
    phrases.push(...more);
    return read(without(given?.used ?? new Set()), given);
  };
  let meant = await readWith(ages);
  // A word beside a gender's age that is no known name's ("except men over 50", "women over 30
  // tattoos") may turn the age round or make its number no age: the search is not plain.
  if (ages?.beside.some((at) => !meant.claimed.has(at))) {
    ages = agesOf(typed, new Set(), false);
    meant = await readWith(ages);
  }
  for (const phrase of meant.heard) options.onLearned?.(phrase);
  const { out, left, recognised, also } = meant;
  // The search as typed is a Tag's alias: that Tag, unless the words named a Performer or a Studio.
  const wholeAnswer = answers.get(wholeKey);
  const wholeTag = wholeAnswer?.tag && live(wholeAnswer.tag) ? wholeAnswer.tag.name : null;
  if (wholeTag && out.performers.length === 0 && out.studios.length === 0 && (await has("tags", wholeTag))) {
    return { performers: [], tags: [wholeTag], studios: [], years: [], looks: [], ages: null, text: "" };
  }
  if (!recognised) return null;
  if (also.size > 0) out.tagAlso = Object.fromEntries([...also].map(([t, s]) => [t, [...s]]));
  const unique = <T>(list: T[], key: (x: T) => string) => list.filter((x, i) => list.findIndex((y) => key(y) === key(x)) === i);
  out.performers = unique(out.performers, (x) => x);
  out.tags = unique(out.tags, (x) => x);
  out.studios = unique(out.studios, (x) => `${x.field}:${x.name}`);
  out.years = unique(out.years, String);
  out.looks = unique(out.looks, (x) => `${x.field}:${x.value}`);
  out.text = left.filter((w) => !isQuiet(w)).map((w) => w.raw).join(" ");
  return out;
}

/**
 * The words of a search no rule understood: all of them (bar connectors and filler) when nothing
 * was recognised, else what `understand` left as text. The learning job's input (`src/words/`).
 */
export function leftoverWords(q: string, meant: Understood | null): string[] {
  const words = meant ? wordsOf(meant.text) : wordsOf(q).filter((w) => !isQuiet(w) && !isModifier(w));
  return [...new Set(words.map((w) => w.key).filter((k) => k !== "" && !isQuiet({ raw: k, key: k })))];
}

/** Whether a folded word is a connector, filler or stop word, which no rule needs to learn. */
export const isQuietWord = (key: string) => key === "" || CONNECTORS.has(key) || FILLER.has(key) || STOP_WORDS.has(key);

/** The Ether range of one year's release dates (`released` is in seconds). */
export const yearRange = (year: number) => `${Date.UTC(year, 0, 1) / 1000}..${Date.UTC(year + 1, 0, 1) / 1000 - 1}`;

// ---------------------------------------------------------------------------------------------
// Caches, so that a search typed again (or by someone else on this instance) asks StashDB and
// Ether nothing.

interface Remembered<T> {
  value: T;
  at: number;
}

/** StashDB's answers, per phrase, for a day: names change rarely, and a miss costs one request. */
const PHRASE_TTL_MS = 24 * 3600_000;
const MAX_PHRASES = 5000;
/** What `cachedLookup` holds: phrase answers by key. */
export type PhraseMemory = Map<string, Remembered<PhraseAnswer | null>>;

/** Whether the library has a Scene for a name, for ten minutes (a sync can add the first one). */
const HAS_TTL_MS = 10 * 60_000;
const MAX_HAS = 5000;
/** What `cachedHas` holds: whether the library has a value. */
export type HasMemory = Map<string, Remembered<boolean>>;

function keep<T>(cache: Map<string, Remembered<T>>, max: number, key: string, value: T, now: number) {
  if (cache.size >= max && !cache.has(key)) cache.delete(cache.keys().next().value!);
  cache.set(key, { value, at: now });
}

/**
 * Answers kept where every instance reads them (`directory.ts`, in KV): a search's phrases, as one
 * entry. `read` gives every phrase's answer (null: StashDB found nothing) or null when the entry
 * is missing or stale; `write` keeps them.
 */
export interface SharedPhrases {
  read(phrases: Phrase[]): Promise<Map<string, PhraseAnswer | null> | null>;
  write(phrases: Phrase[], answers: Map<string, PhraseAnswer | null>): Promise<void>;
}

/**
 * A `PhraseLookup` that asks only for phrases not answered in the last day. With `shared`, a
 * phrase this instance does not hold is first looked for in what another instance asked (Ether
 * hands each request to the instance idle longest, so a search's next page lands on a cold one),
 * and what StashDB answered is shared for them (2026-11-22).
 */
export function cachedLookup(ask: PhraseLookup, clock: () => number = Date.now, shared?: SharedPhrases, phraseCache: PhraseMemory = new Map()): PhraseLookup {
  return async (phrases) => {
    const now = clock();
    const out = new Map<string, PhraseAnswer>();
    const all = new Map<string, PhraseAnswer | null>();
    let missing: Phrase[] = [];
    for (const p of phrases) {
      const hit = phraseCache.get(p.key);
      if (hit && now - hit.at < PHRASE_TTL_MS) {
        all.set(p.key, hit.value);
        if (hit.value) out.set(p.key, hit.value);
      } else missing.push(p);
    }
    if (missing.length > 0 && shared) {
      const held = await shared.read(phrases).catch(() => null);
      if (held && missing.every((p) => held.has(p.key))) {
        for (const p of missing) {
          const a = held.get(p.key) ?? null;
          keep(phraseCache, MAX_PHRASES, p.key, a, now);
          if (a) out.set(p.key, a);
        }
        missing = [];
      }
    }
    if (missing.length > 0) {
      const found = await ask(missing);
      for (const p of missing) {
        const a = found.get(p.key) ?? null;
        keep(phraseCache, MAX_PHRASES, p.key, a, now);
        all.set(p.key, a);
        if (a) out.set(p.key, a);
      }
      if (shared) await shared.write(phrases, all).catch(() => undefined);
    }
    return out;
  };
}

/** Candidates the callers of a lookup read, at most, besides the phrase's own name (`vocab.ts` reads 4). */
export const SHARED_CANDIDATES = 4;

/**
 * An answer cut to what any caller reads, for sharing: every candidate whose name or alias is the
 * phrase (with only those aliases), and the first `SHARED_CANDIDATES` of each list, in StashDB's
 * order. `understand` reads only exact names and aliases, the learning job's vocabulary the first
 * few names: each reads the same from the cut answer.
 */
export function trimAnswer(key: string, a: PhraseAnswer): PhraseAnswer {
  const cut = (list: NamedCandidate[]) =>
    list.flatMap((c, i) => {
      const aliases = (c.aliases ?? []).filter((x) => fold(x) === key);
      if (i >= SHARED_CANDIDATES && fold(c.name) !== key && aliases.length === 0) return [];
      return [{ ...(c.id ? { id: c.id } : {}), name: c.name, ...(aliases.length > 0 ? { aliases } : {}), ...(c.deleted ? { deleted: true } : {}) }];
    });
  return { tag: a.tag ? { ...(a.tag.id ? { id: a.tag.id } : {}), name: a.tag.name, ...(a.tag.deleted ? { deleted: true } : {}) } : null, performers: cut(a.performers), studios: cut(a.studios) };
}

/** A `LibraryHas` remembered for ten minutes. */
export function cachedHas(ask: LibraryHas, clock: () => number = Date.now, hasCache: HasMemory = new Map()): LibraryHas {
  return async (field, value) => {
    const key = `${field}\u0000${value}`;
    const now = clock();
    const hit = hasCache.get(key);
    if (hit && now - hit.at < HAS_TTL_MS) return hit.value;
    const yes = await ask(field, value);
    keep(hasCache, MAX_HAS, key, yes, now);
    return yes;
  };
}

/** Empties both caches (tests). */
