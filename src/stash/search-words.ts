// How one answer reads its search's words (`understand.ts`): StashDB is asked what they name once,
// beside the first page of its own search (`SearchWords.beside`), so that a new search does not wait
// for two answers one after the other; and which Scenes a source found may answer them is told from
// the Scene as the source gives it, before anything is asked or written for it (`answers`).

import type { Host } from "../host.ts";
import type { SearchWords } from "../lookups/lookups.ts";
import type { StashDB, StashScene } from "../stashdb/client.ts";
import { readLearned } from "../words/learned.ts";
import { textMatches } from "./browse-match.ts";
import { libraryReader, NoCatalogueSource, phrasesAsked, type LibraryReader } from "./directory.ts";
import { leftoverWords, understand, type Phrase, type PhraseAnswer, type PhraseLookup } from "./understand.ts";

type Answers = Map<string, PhraseAnswer>;

/** A Scene's names as Ether searches them (`textMatches`), aliases beside them: StashDB's name for one may be another. */
const asItem = (s: StashScene) => ({
  title: s.title ?? "",
  fields: {
    performers: s.performers.flatMap(({ as, performer }) => [performer.name, ...(performer.aliases ?? []), ...(as ? [as] : [])]),
    tags: s.tags.flatMap((t) => [t.name, ...(t.aliases ?? [])]),
    studio: s.studio?.name ?? "",
    network: [s.studio?.parent?.name, s.studio?.network?.name].filter((n) => n !== undefined),
  },
});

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

  /** The words that name nothing, which Ether searches as text; none when StashDB cannot say which those are. */
  const readText = async (): Promise<string> => {
    const lookup: PhraseLookup = async (phrases) => {
      if (!names) return new Map();
      return library.lookup(phrases).catch((why: unknown) => {
        // With no StashDB key no word is read as a name.
        if (why instanceof NoCatalogueSource) return new Map() as Answers;
        throw why;
      });
    };
    const learned = names ? await readLearned(host.kv).catch(() => undefined) : undefined;
    // Whether the library has a Scene for a name does not count: this Scene may be its first.
    const meant = await understand(q, lookup, async () => true, learned && learned.size > 0 ? { learned } : {});
    return leftoverWords(q, meant).join(" ");
  };
  let text: Promise<string> | undefined;
  const textOf = () => (text ??= readText().catch(() => ""));

  return {
    library,
    words: {
      async beside() {
        if (text) return null;
        const send = new Promise<(db: StashDB) => Promise<unknown>>((resolve) => {
          taken = (phrases, answer) =>
            resolve((db) => {
              const sent = phrasesAsked(host, db)(phrases);
              answer(sent);
              return sent.catch(() => undefined);
            });
        });
        const first = await Promise.race([send, textOf().then(() => null)]);
        taken = null;
        return first;
      },
      async answers(scenes) {
        const words = await textOf();
        return new Set(scenes.filter((s) => textMatches(words, asItem(s))).map((s) => s.id));
      },
    },
  };
}
