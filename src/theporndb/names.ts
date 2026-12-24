// ThePornDB's Studio, Performer and Tag names by id (`keep.ts`): StashFlow asks for a Scene list by
// a Studio's or Performer's id and the adapter filters Scenes by name (`stash/scenes.ts`); StashDB
// answers its own ids' names, and ThePornDB's are remembered here as their Scenes are kept, so a
// Viewer's list never waits on ThePornDB. A module of its own, so the Local library's writes
// (`local/scenes.ts`) and the directory read them without the keep's imports.
//
// Tags are kept the other way round too (`thePornDBTagIds`): an item holds its Tags' names only, and
// a Scene's Tag links to its page by id (`stash/tag-ids.ts`).

import { THEPORNDB_PREFIX, thePornDBUuidOf } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import type { StashScene } from "../stashdb/client.ts";
import type { ThePornDB } from "./client.ts";
import { instanceMemory } from "../instance-memory.ts";
import { fnv1a } from "../local/store.ts";

export type NameKind = "studio" | "performer" | "tag";

/** ThePornDB names grouped by the UUID's first two hex digits, one key a group (`theporndb/names/studio/3e`). */
const namesKey = (kind: NameKind, id: string) => `theporndb/names/${kind}/${thePornDBUuidOf(id).slice(0, 2)}`;

const namesKept = kvRecords<Record<string, string>>(isKeyed, () => ({}));
/** A key's names for a list, which answers with those it can read. */
const readGroup = (host: Host, key: string): Promise<Record<string, string>> => namesKept.read(host.kv, key).catch(() => ({}));

/** The names of these ThePornDB ids that kept Scenes named, in order; an unknown id is left out. */
export async function thePornDBNames(host: Host, kind: NameKind, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const groups = new Map<string, Record<string, string>>();
  for (const id of ids) {
    const key = namesKey(kind, id);
    if (!groups.has(key)) groups.set(key, await readGroup(host, key));
    const name = groups.get(key)![id.toLowerCase()];
    if (name) out.set(id, name);
  }
  return out;
}

const TAG_NAMES = "theporndb/names/tag/";
/** ThePornDB's Tag ids by name, spread over `TAG_ID_BUCKETS` keys, and the mark that every kept Tag name is in them. */
const TAG_IDS = "theporndb/names/tag-ids";
const TAG_ID_BUCKETS = 16;
const tagIdsKey = (name: string) => `${TAG_IDS}/${(fnv1a(name) % TAG_ID_BUCKETS).toString(16)}`;
/** How long an instance trusts the ids it read. */
const HELD_MS = 5 * 60_000;
const tagIdsHeld = instanceMemory(() => new Map<string, { at: number; ids: Record<string, string> }>());

/** Changes the Tag ids by name: `ids` added, and each name in `gone` dropped while it is still that id's. */
async function changeTagIds(host: Host, ids: Map<string, string>, gone: Map<string, string> = new Map()): Promise<void> {
  for (const key of new Set([...gone.keys(), ...ids.keys()].map(tagIdsKey))) {
    await namesKept.change(host.kv, key, (had) => {
      const next = { ...had };
      for (const [name, id] of gone) if (next[name] === id) delete next[name];
      for (const [name, id] of ids) if (tagIdsKey(name) === key) next[name] = id;
      return next;
    });
    tagIdsHeld(host).delete(key);
  }
}

/** Keeps the ids by name of the Tags among `given` (each names key with the names its ids have now). */
async function rememberTagIds(host: Host, given: Map<string, Record<string, string>>): Promise<void> {
  const ids = new Map<string, string>();
  const renamed = new Map<string, string>();
  for (const [key, names] of given) {
    if (!key.startsWith(TAG_NAMES)) continue;
    const had = await namesKept.read(host.kv, key);
    for (const [id, name] of Object.entries(names)) {
      if (had[id] === name) continue;
      if (had[id] !== undefined) renamed.set(had[id]!, id);
      ids.set(name, id);
    }
  }
  if (ids.size > 0) await changeTagIds(host, ids, renamed);
}

/**
 * Keeps one Tag's id by its name, asked of ThePornDB because it was in neither. The names kept by id
 * may have it already: KV has no compare-and-set, so of two writes at once one can lose the other's
 * ids by name, and a name that did not change writes none.
 */
export async function rememberThePornDBTagId(host: Host, name: string, id: string): Promise<void> {
  await changeTagIds(host, new Map([[name, id.toLowerCase()]])).catch(() => undefined);
}

/** Fills the Tag ids by name from the names kept by id, once an install: names kept before there were any. */
async function fillTagIds(host: Host): Promise<void> {
  if (tagIdsHeld(host).has(TAG_IDS) || (await host.kv.get(TAG_IDS))) return;
  const ids = new Map<string, string>();
  for (const key of await host.kv.list(TAG_NAMES)) for (const [id, name] of Object.entries(await namesKept.read(host.kv, key))) ids.set(name, id);
  if (ids.size > 0) {
    await changeTagIds(host, ids);
    await host.kv.put(TAG_IDS, "1");
  }
  tagIdsHeld(host).set(TAG_IDS, { at: 0, ids: {} });
}

/** The ThePornDB ids of the Tags with exactly these names, as far as kept names say; others are left out. Never throws. */
export async function thePornDBTagIds(host: Host, names: string[], now = Date.now()): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (names.length === 0) return out;
  // Storage full or busy: filled next time, and what is there is read.
  await fillTagIds(host).catch(() => undefined);
  const held = tagIdsHeld(host);
  for (const name of names) {
    const key = tagIdsKey(name);
    let known = held.get(key);
    if (!known || now - known.at >= HELD_MS) {
      const ids = await namesKept.read(host.kv, key).catch(() => null);
      if (!ids) continue;
      known = { at: now, ids };
      held.set(key, known);
    }
    if (Object.hasOwn(known.ids, name)) out.set(name, known.ids[name]!);
  }
  return out;
}

/**
 * A ThePornDB Studio's or Performer's name from ThePornDB's own record of it (a request, at its
 * pace, which throws as the client does): for one no kept Scene has named yet. Undefined when
 * ThePornDB does not know the id or gives no name.
 */
export async function askThePornDBName(tpdb: ThePornDB, kind: "studio" | "performer", id: string): Promise<string | undefined> {
  const found = await tpdb.get<{ data?: { name?: unknown } }>(`/${kind === "studio" ? "sites" : "performers"}/${thePornDBUuidOf(id)}`);
  const name = found?.data?.name;
  return typeof name === "string" && name.trim() ? name.trim() : undefined;
}

/**
 * The ThePornDB names kept so far that hold `text` (any case), at most `max`: What to import's
 * pickers offer them when ThePornDB cannot be asked (`catalogue/scope-options.ts`). Reads every
 * group of the kind, at most 256 small keys.
 */
export async function keptThePornDBNamesHolding(host: Host, kind: NameKind, text: string, max: number): Promise<string[]> {
  const q = text.trim().toLowerCase();
  const out = new Set<string>();
  if (!q) return [];
  let keys: string[];
  try {
    keys = await host.kv.list(`theporndb/names/${kind}/`);
  } catch {
    return [];
  }
  for (const key of keys.sort()) {
    for (const name of Object.values(await readGroup(host, key))) if (name.toLowerCase().includes(q)) out.add(name);
    if (out.size >= max) break;
  }
  return [...out].slice(0, max);
}

/** Remember the ThePornDB Studio, Performer and Tag names these Scenes give (StashDB ids are skipped). */
export async function rememberNames(host: Host, scenes: StashScene[]): Promise<void> {
  const named: [NameKind, string, string][] = [];
  for (const s of scenes) {
    if (s.studio) named.push(["studio", s.studio.id, s.studio.name]);
    if (s.studio?.parent) named.push(["studio", s.studio.parent.id, s.studio.parent.name]);
    for (const { performer } of s.performers) named.push(["performer", performer.id, performer.name]);
    for (const t of s.tags) named.push(["tag", t.id, t.name]);
  }
  await rememberThePornDBNames(host, named);
}

/**
 * Remember ThePornDB names by id (StashDB ids are skipped): a Studio, Performer or Tag a Viewer
 * opened, read from ThePornDB (`stash/theporndb-directory.ts`), so its Scene list finds its Scenes
 * by name before any kept Scene named it.
 */
export async function rememberThePornDBNames(host: Host, named: [NameKind, string, string][]): Promise<void> {
  const given = new Map<string, Record<string, string>>();
  for (const [kind, id, name] of named) {
    if (!id.toLowerCase().startsWith(THEPORNDB_PREFIX)) continue;
    const key = namesKey(kind, id);
    given.set(key, { ...given.get(key), [id.toLowerCase()]: name });
  }
  try {
    // Before the names, so a failure leaves both to the next keep.
    await rememberTagIds(host, given);
  } catch {
    return;
  }
  for (const [key, names] of given) {
    try {
      await namesKept.change(host.kv, key, (had) => (Object.entries(names).every(([id, name]) => had[id] === name) ? null : { ...had, ...names }));
    } catch {
      // Storage full or busy: nothing written, and the names come again with the next keep.
    }
  }
}
