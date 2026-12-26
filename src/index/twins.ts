// A ThePornDB Scene that is surely a StashDB one is not listed beside it (docs/scene-index/spec.md,
// "Filling it"). The index settles it from its own rows, whichever came first, and keeps no record of
// it: worked out anew from the rows there are, so a StashDB Scene deleted later gives its twin back.
//
// **Surely the same** is `strictTwin`'s rule (`theporndb/gap-fill.ts`), by what a row has: the same
// day, title, Studio and a Performer in common, and exactly one StashDB Scene that is so. A key says all
// four at once (`twinKeys`, one a Performer), so two rows are the same when they share one. Names are
// folded as the pairing folds them, but with no alias of a Studio or Performer: a Scene credited
// otherwise on the two sources is listed twice.
//
// **One Available or with a Local file is listed all the same:** it can be played, and the task that
// Merges held Scenes into StashDB's settles it (`theporndb/merge.ts`).

import { UNTITLED_SCENE } from "../catalogue/item.ts";
import { sourceOfId } from "../catalogue/scene-id.ts";
import { plain, withoutWebEnding } from "../matching/fold-name.ts";
import type { IndexRow } from "./row.ts";

/** Two FNV-1a hashes of a text, 32 bits each, as 16 hex digits. */
function hash64(text: string): string {
  let [a, b] = [0x811c9dc5, 0x9e3779b9];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193) + 0x5bd1e995;
  }
  return [a, b].map((h) => (h >>> 0).toString(16).padStart(8, "0")).join("");
}

/**
 * A row's keys: each of its Performers' names with its day, title and Studio, as 16 hex digits (8
 * bytes); none for a row that lacks one of the four, or a Local Scene's.
 */
export function twinKeys({ id, title, released, fields }: Pick<IndexRow, "id" | "title" | "released" | "fields">): string[] {
  const [name, studio] = [title === UNTITLED_SCENE ? "" : plain(title), plain(withoutWebEnding(String(fields.studio ?? "")))];
  if (released === 0 || name === "" || studio === "" || sourceOfId(id) === "local") return [];
  const performers = ((fields.performers as (string | { name: string })[] | undefined) ?? []).map((p) => plain(typeof p === "string" ? p : p.name)).filter((p) => p !== "");
  return [...new Set(performers)].map((p) => hash64(`${Math.floor(released / 86_400)}|${name}|${studio}|${p}`));
}

/** Whether a row is listed whatever StashDB holds, by its marks. */
export const listedAllTheSame = (fields: Record<string, unknown>): boolean => fields.availability === "yes" || fields.localFile === "yes";

/** Which of these rows are ThePornDB Scenes not listed: exactly one StashDB row shares a key with it. */
export function twinsNotListed(rows: Iterable<Pick<IndexRow, "id" | "title" | "released" | "fields">>): Set<string> {
  const stashdb = new Map<string, string[]>();
  const theirs: { id: string; keys: string[] }[] = [];
  for (const row of rows) {
    const source = sourceOfId(row.id);
    if (source === "theporndb" && !listedAllTheSame(row.fields)) theirs.push({ id: row.id, keys: twinKeys(row) });
    if (source === "stashdb") for (const key of twinKeys(row)) stashdb.set(key, [...(stashdb.get(key) ?? []), row.id]);
  }
  return new Set(theirs.filter(({ keys }) => new Set(keys.flatMap((k) => stashdb.get(k) ?? [])).size === 1).map(({ id }) => id));
}
