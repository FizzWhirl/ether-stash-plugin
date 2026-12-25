// How one answer reads its search's words (`understand.ts`): StashDB is asked what they name once,
// beside the first page of its own search (`SearchWords.beside`), so that a new search does not wait
// for two answers one after the other; and which Scenes a source found may answer them is told from
// the Scene as the source gives it, before anything is asked or written for it (`answers`).

import type { Host } from "../host.ts";
import type { SearchWords } from "../lookups/lookups.ts";
import { itemTitle } from "../catalogue/item.ts";
import { isThePornDbId } from "../catalogue/scene-id.ts";
import type { StashDB, StashScene } from "../stashdb/client.ts";
import { asStashDbNames } from "../theporndb/shown-names.ts";
import { trendingWord } from "./scenes.ts";
import { readLearned } from "../words/learned.ts";
import { mayMatch, searchedWords, searchTokens, textMatches } from "./browse-match.ts";
import { libraryReader, NoCatalogueSource, phrasesAsked, type LibraryReader } from "./directory.ts";
import { isModifier, isQuietWord, MAX_RUN, tagFamily, understand, wordsOf, type Phrase, type PhraseAnswer, type PhraseLookup, type Understood } from "./understand.ts";

type Answers = Map<string, PhraseAnswer>;

/** A Scene's text as Ether indexes it: its own names alone. */
const asIndexed = (s: StashScene) => ({
  title: itemTitle(s),
  fields: { performers: s.performers.map(({ performer }) => performer.name), tags: s.tags.map((t) => t.name), studio: s.studio?.name ?? "" },
});

/** A Scene's names as its item may have them, aliases and credits beside them: a source's name for one may be another's alias. */
const asItem = (s: StashScene) => ({
  title: [itemTitle(s), s.title ?? "", s.code ?? ""].join("\n"),
  fields: {
    performers: s.performers.flatMap(({ as, performer }) => [performer.name, ...(performer.aliases ?? []), ...(as ? [as] : [])]),
    tags: s.tags.flatMap((t) => [t.name, ...(t.aliases ?? [])]),
    studio: s.studio?.name ?? "",
  },
});

/** A word of a search: as Ether searches it, and the Tags it names instead, each reading's a list of Tags that go together, each with those that do for it. */
interface WordAsked {
  tokens: string[];
  tags: string[][][];
}

/** The Tags a reading names, each with those that do for it (`Understood.tagAlso`); null when it names anything else. */
function tagsAlone(meant: Understood): string[][] | null {
  const { performers, studios, years, looks, ages, genderAges = [], tags, tagAlso } = meant;
  if (tags.length === 0 || ages || [performers, studios, years, looks, genderAges].some((l) => l.length > 0)) return null;
  return tags.map((t) => [t, ...(tagAlso?.[t] ?? [])]);
}

/** Whether a Scene of these Tags and words (`searchedWords`) has each word asked, or a Tag it names. */
function mayAnswer(asked: WordAsked[], tags: string[], words: string[]): boolean {
  const on = new Set(tags);
  const has = (tag: string) => tagFamily(tag, on).some((t) => on.has(t));
  return asked.every((w) => mayMatch(w.tokens, words) || w.tags.some((together) => together.every((any) => any.some(has))));
}

/**
 * One answer's reading of the search `q`: `library` for the finder (`searchReader`), `words` for the
 * lookups. `names` false: no word is read as a name (Kodi). StashDB failing on the words once is not
 * asked again in the same answer.
 */
export function readingOf(host: Host, q: string, given: StashDB | undefined, names: boolean): { library: LibraryReader; words: SearchWords } {
  let failed: { why: unknown } | null = null;
  /** Set while `beside` is to send the request: takes what is asked instead of sending it. */
  let taken: ((phrases: Phrase[], answer: (from: Promise<Answers>) => void) => void) | null = null;
  const ask: PhraseLookup = async (phrases) => {
    if (failed) throw failed.why;
    const take = taken;
    try {
      return await (take ? new Promise<Answers>((resolve) => take(phrases, resolve)) : phrasesAsked(host, given)(phrases));
    } catch (why) {
      failed = { why };
      throw why;
    }
  };
  const library = libraryReader(host, given, ask);

  /**
   * What every Scene found must have for each word of the search: the word as Ether searches it, or a
   * Tag it names, alone or with the words beside it. A word that names anything else asks nothing of a
   * Scene. Which names the library has does not count: a Scene may be the first with one. Null when
   * StashDB cannot say what they name.
   */
  const readWords = async (): Promise<WordAsked[] | null> => {
    // The list's name, when the search is asked within that list.
    const typed = trendingWord(q).rest;
    const known: Answers = new Map();
    let unread = false;
    const lookup: PhraseLookup = async (phrases) => {
      if (!names) return new Map();
      const got = await library.lookup(phrases).catch((why: unknown) => {
        // With no StashDB key no word is read as a name.
        if (!(why instanceof NoCatalogueSource)) unread = true;
        return new Map() as Answers;
      });
      for (const [key, answer] of got) known.set(key, answer);
      return got;
    };
    const learned = names ? await readLearned(host.kv).catch(() => undefined) : undefined;
    const read = (text: string, ask: PhraseLookup) => understand(text, ask, async () => true, learned && learned.size > 0 ? { learned } : {});
    await read(typed, lookup);
    if (unread) return null;
    const words = wordsOf(typed);
    const named = new Set<number>();
    const tags = words.map((): string[][][] => []);
    for (let from = 0; from < words.length; from++) {
      for (let n = 1; n <= MAX_RUN && from + n <= words.length; n++) {
        const run = words.slice(from, from + n);
        const meant = await read(run.map((w) => w.raw).join(" "), async () => known);
        if (meant?.text !== "") continue;
        const asked = tagsAlone(meant);
        for (let i = from; i < from + n; i++) asked ? tags[i]!.push(asked) : named.add(i);
      }
    }
    const sent = new Set(searchTokens(typed));
    return words.flatMap((w, i) => {
      if (named.has(i) || isQuietWord(w.key) || isModifier(w)) return [];
      const tokens = searchTokens(w.raw).filter((t) => sent.has(t));
      return tokens.length > 0 ? [{ tokens, tags: tags[i]! }] : [];
    });
  };
  let read: Promise<WordAsked[] | null> | undefined;
  const wordsAsked = () => (read ??= readWords().catch(() => null));

  return {
    library,
    words: {
      async beside() {
        if (read) return null;
        const send = new Promise<(db: StashDB) => Promise<unknown>>((resolve) => {
          taken = (phrases, answer) =>
            resolve((db) => {
              const sent = phrasesAsked(host, db)(phrases);
              answer(sent);
              return sent.catch(() => undefined);
            });
        });
        const first = await Promise.race([send, wordsAsked().then(() => null)]);
        taken = null;
        return first;
      },
      async answers(scenes) {
        const asked = await wordsAsked();
        const { rest } = trendingWord(q);
        const typed = searchTokens(rest);
        const out = new Map<string, boolean>();
        const read = (list: StashScene[]) => {
          for (const s of list) {
            const item = asItem(s);
            const has = searchedWords(item);
            if (asked === null || mayMatch(typed, has) || mayAnswer(asked, item.fields.tags, has)) out.set(s.id, asked !== null && textMatches(rest, asIndexed(s)));
          }
        };
        read(scenes);
        const others = scenes.filter((s) => !out.has(s.id) && isThePornDbId(s.id));
        // ThePornDB's are kept with StashDB's names for their Tags and Performers.
        if (others.length > 0) read(await asStashDbNames(host, others));
        return out;
      },
    },
  };
}
