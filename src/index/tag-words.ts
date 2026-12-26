// Which Tags have a word in their name. A text search finds a Scene by its Tags' names too, and those
// words' rows would be the Tags' own over again, a sixth of the index; so a part leaves them to the
// Tags' rows, and the words are had from the names of the Tags, of which there are a few thousand.

import type { Host } from "../host.ts";
import { instanceMemory } from "../instance-memory.ts";
import { searchedWords, type SoughtWord } from "../stash/browse-match.ts";
import type { Names } from "./part-write.ts";
import type { Term } from "./terms.ts";

interface Tag {
  term: Term;
  /** Its name in small letters, or its words when some letter is no plain one: it has every word of it somewhere. */
  text: string;
  words?: string[];
}
/** A Tag no row has any more may still be there: its rows are none. */
export class TagWords {
  private readonly tags = new Map<Term, Tag>();
  private byWord: Map<string, Term[]> | null = null;
  /** The parts whose Tags are taken in. */
  readonly parts = new Set<string>();

  add({ terms, names }: Names): void {
    names.forEach((name, i) => {
      const term = terms[i]!;
      if (this.tags.has(term)) return;
      this.byWord = null;
      if (/^[ -~]*$/.test(name)) return void this.tags.set(term, { term, text: name.toLowerCase() });
      const words = searchedWords({ title: name });
      this.tags.set(term, { term, text: words.join(" "), words });
    });
  }
  of(word: string): Term[] {
    return this.table().get(word) ?? [];
  }
  /** The words of more than `few` Tags, in order. */
  ofMany(few: number): string[] {
    return [...this.table()].filter(([, tags]) => tags.length > few).map(([word]) => word).sort();
  }
  /** The words a search for one finds, each with its Tags. Splitting every name takes 0.2 s, so only those that hold the letters are. */
  found({ word, starts }: SoughtWord): [word: string, tags: Term[]][] {
    const out = new Map<string, Term[]>();
    for (const tag of this.tags.values()) if (tag.text.includes(word)) for (const w of wordsOf(tag)) if (w === word || (starts && w.startsWith(word))) put(out, w, tag.term);
    return [...out];
  }
  private table(): Map<string, Term[]> {
    if (!this.byWord) {
      this.byWord = new Map();
      for (const tag of this.tags.values()) for (const w of wordsOf(tag)) put(this.byWord, w, tag.term);
    }
    return this.byWord;
  }
}
const wordsOf = (tag: Tag): string[] => (tag.words ??= searchedWords({ title: tag.text }));
function put(words: Map<string, Term[]>, word: string, tag: Term): void {
  const have = words.get(word);
  if (have) have.push(tag);
  else words.set(word, [tag]);
}

export const tagWords: (host: Host) => TagWords = instanceMemory(() => new TagWords());
