// Both keys (spec "Both keys", user story 9): a ThePornDB Tag is shown as the StashDB Tag of the
// same name or alias, case and punctuation aside (`sameTagAcrossSources`), so a Tag filter in
// StashFlow covers both sources' Scenes; one StashDB lacks stays ThePornDB's own. The keep
// (`keep.ts`) renames a ThePornDB Scene's Tags before its excluded Tags are read and its item is
// written: the item keeps Tag names (`fields.tags`), and the Tag id map (`stash/tag-ids.ts`) gives
// a StashDB name its StashDB id, so the paired Tag links to StashDB's page.
//
// StashDB's ask by name (`findTagOrAlias`) is case-insensitive but not punctuation-blind
// (`big-tits` would miss `Big Tits`), so StashDB's whole Tag list (about 3,000, 100 a request) is
// read once a week and kept by plain name or alias in `BUCKETS` KV keys. With no list yet and
// StashDB not answering, the keep throws as `stashDbHolds` does (a Scene kept now would carry
// ThePornDB's names for good); with last week's list, that one serves until StashDB answers.

import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import type { Host } from "../host.ts";
import { askTogether } from "../http-many.ts";
import { instanceMemory } from "../instance-memory.ts";
import { fnv1a } from "../local/store.ts";
import type { StashDB, StashScene, StashTag } from "../stashdb/client.ts";
import { isQuotaError, readJSON } from "../storage.ts";
import { plain } from "../matching/fold-name.ts";
import { sourceOfId } from "../catalogue/scene-id.ts";

/** When StashDB's Tag list was last read whole. */
export const TAG_LIST_KEY = "theporndb/pair/tags";
/** StashDB's Tags by plain name or alias, spread over this many keys by FNV-1a. */
const BUCKETS = 16;
const bucketKey = (b: number) => `${TAG_LIST_KEY}/${b.toString(16)}`;
const bucketOf = (key: string) => fnv1a(key) % BUCKETS;
/** StashDB's page size cap (`docs/research/stashdb-api.md`). */
const PER_PAGE = 100;
/** A list longer than this many pages is not StashDB's Tags (about 30 pages): the read stops. */
const MAX_PAGES = 200;
/** StashDB's Tag list is read again after a week: StashDB adds and renames Tags. */
const LIST_AGAIN_MS = 7 * 24 * 60 * 60_000;
/** How long an instance trusts the list it read. */
const HELD_MS = 5 * 60_000;

/** A StashDB Tag: id and name. */
type Pair = [string, string];
type TagList = Map<string, Pair>;

/** Whether a ThePornDB Tag's name is this StashDB Tag: its name or an alias, case and punctuation aside. */
export function sameTagAcrossSources(name: string, stash: Pick<StashTag, "name" | "aliases">): boolean {
  const key = plain(name);
  return key !== "" && [stash.name, ...(stash.aliases ?? [])].some((n) => plain(n) === key);
}

const heldOf = instanceMemory(() => ({ list: null as { at: number; readAt: number; tags: TagList } | null }));

async function readKept(host: Host): Promise<{ at: number; tags: TagList } | null> {
  const meta = await readJSON<{ at: number }>(host.kv, TAG_LIST_KEY, (v) => typeof v?.at === "number");
  if (!meta) return null;
  const tags: TagList = new Map();
  for (let b = 0; b < BUCKETS; b++) {
    const bucket = await readJSON<Record<string, Pair>>(host.kv, bucketKey(b), (v) => typeof v === "object" && !Array.isArray(v));
    for (const [key, pair] of Object.entries(bucket ?? {})) tags.set(key, pair);
  }
  return { at: meta.at, tags };
}

/** StashDB's whole Tag list by plain name, then by plain alias where no name holds it. Throws when StashDB cannot be asked. */
async function readStashDbTags(db: StashDB): Promise<TagList> {
  const all: StashTag[] = [];
  const read = (page: number) => db.tags({ page, per_page: PER_PAGE, sort: "NAME", direction: "ASC" });
  const first = await read(1);
  all.push(...first.tags);
  // The rest together: one after another, 30 pages would take a Viewer's search past its time.
  const rest = Array.from({ length: Math.min(MAX_PAGES, Math.ceil(first.count / PER_PAGE)) - 1 }, (_, i) => i + 2);
  const { failed } = await askTogether(rest, read, (_page, { tags }) => void all.push(...tags));
  if (failed) throw failed.reason;
  const out: TagList = new Map();
  for (const t of all) if (plain(t.name) && !out.has(plain(t.name))) out.set(plain(t.name), [t.id, t.name]);
  for (const t of all) for (const a of t.aliases ?? []) if (plain(a) && !out.has(plain(a))) out.set(plain(a), [t.id, t.name]);
  return out;
}

async function keep(host: Host, tags: TagList, now: number): Promise<void> {
  const buckets: Record<string, Pair>[] = Array.from({ length: BUCKETS }, () => ({}));
  for (const [key, pair] of tags) buckets[bucketOf(key)]![key] = pair;
  try {
    for (let b = 0; b < BUCKETS; b++) await host.kv.put(bucketKey(b), JSON.stringify(buckets[b]));
    await host.kv.put(TAG_LIST_KEY, JSON.stringify({ at: now }));
  } catch (caught) {
    // Storage full: the list is read again next time; this keep still pairs with it.
    if (!isQuotaError(caught)) throw caught;
  }
}

/**
 * StashDB's Tag list, read again once a week; last week's while StashDB cannot be asked, and with
 * `anyAge`, so that a Viewer does not wait for some 30 requests: the next keep of the sync reads it.
 */
async function stashDbTagList(host: Host, db: StashDB, now: number, anyAge = false): Promise<TagList> {
  const fresh = (at: number) => anyAge || now - at < LIST_AGAIN_MS;
  const held = heldOf(host).list;
  if (held && now - held.readAt < HELD_MS && fresh(held.at)) return held.tags;
  const kept = await readKept(host);
  if (kept && fresh(kept.at)) {
    heldOf(host).list = { ...kept, readAt: now };
    return kept.tags;
  }
  let tags: TagList;
  try {
    tags = await readStashDbTags(db);
  } catch (caught) {
    if (kept) return kept.tags;
    throw caught;
  }
  await keep(host, tags, now);
  heldOf(host).list = { at: now, readAt: now, tags };
  return tags;
}

/**
 * These ThePornDB Scenes with each Tag StashDB holds by name or alias shown as StashDB's (its id
 * and name, a Tag twice once), the others as they were. Unchanged without a StashDB key. Throws
 * when StashDB cannot be asked and its Tag list was never read. `anyAge`: as `stashDbTagList` takes it.
 */
export async function withStashDbTags(host: Host, scenes: StashScene[], now: number, anyAge = false): Promise<StashScene[]> {
  if (!scenes.some((s) => s.tags.some((t) => sourceOfId(t.id) === "theporndb"))) return scenes;
  const key = await readApiKey(host);
  if (!key) return scenes;
  return withTagsOf(await stashDbTagList(host, stashdbFor(host, key), now, anyAge), scenes);
}

/** As `withStashDbTags`, by StashDB's Tag list as kept: nothing is asked. */
export async function withKnownStashDbTags(host: Host, scenes: StashScene[]): Promise<StashScene[]> {
  const list = (await readApiKey(host)) ? (heldOf(host).list ?? (await readKept(host))) : null;
  return list ? withTagsOf(list.tags, scenes) : scenes;
}

function withTagsOf(list: TagList, scenes: StashScene[]): StashScene[] {
  return scenes.map((s) => {
    const seen = new Set<string>();
    const tags = s.tags.flatMap((t) => {
      const [id, name] = (sourceOfId(t.id) === "theporndb" ? list.get(plain(t.name)) : undefined) ?? [t.id, t.name];
      if (seen.has(id)) return [];
      seen.add(id);
      return [{ ...t, id, name }];
    });
    return { ...s, tags };
  });
}

/**
 * A StashDB Tag as ThePornDB's Tags pair with it (a Tag's page, `on-demand.ts`): its name, and every
 * plain name or alias StashDB's Tag list gives it, so each ThePornDB Tag shown as it is known by
 * one. Null without a StashDB key, or when the list has no such Tag. Throws when StashDB cannot be
 * asked and its Tag list was never read.
 */
export async function stashDbTagPairs(host: Host, id: string, now: number): Promise<{ name: string; plains: string[] } | null> {
  const key = await readApiKey(host);
  if (!key) return null;
  const list = await stashDbTagList(host, stashdbFor(host, key), now);
  const wanted = id.toLowerCase();
  let name: string | null = null;
  const plains: string[] = [];
  for (const [plainName, [tagId, tagName]] of list) {
    if (tagId.toLowerCase() !== wanted) continue;
    name = tagName;
    plains.push(plainName);
  }
  return name === null ? null : { name, plains };
}
