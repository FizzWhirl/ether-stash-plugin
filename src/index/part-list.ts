// Where the Scene index's list of parts is kept, and how it is changed: one whole state after
// another, whatever stops in between.
//
//   - `scene-index/state` names the state: its revision, the parts that came since the list below was
//     written, and which list that is. Writing it is what makes a change the index's.
//   - `scene-index/parts/<list>` has the other parts, and those that left within `MARK_KEPT_MS`: a
//     new one is written whenever parts leave. Adding a small part writes the first record alone.
//   - `scene-index/writing` is held by the one who changes the state, for as long as that takes.
//   - `scene-index/upkeep` is held by the one who writes a part from others or deletes old ones, with
//     the blobs stored so far: whoever comes after one that stopped deletes them.
//
// Blobs are written before the state that names them, and deleted after no state can be asked that does.

import type { Host, KvService } from "../host.ts";
import { instanceMemory } from "../instance-memory.ts";
import { pause } from "../lookups/wait.ts";
import type { BlobRef } from "./bytes.ts";
import { INDEX_SOURCES, MARK_KEPT_MS } from "./scene-index.ts";
import { forgetParts, IndexState, partsAt, readPart, type LeftEntry, type PartEntry, type PartList } from "./state.ts";

const STATE = "scene-index/state";
const PARTS = "scene-index/parts/";
const WRITING = "scene-index/writing";
const UPKEEP = "scene-index/upkeep";

/** An entry as it is stored; a blob's ref without what every one starts with. */
type Stored = [p: number, source: number, n: number, blob: string, at: number, length: number, bytes: number, says: number, from: number];
interface StateRecord {
  v: 1;
  rev: number;
  next: number;
  /** Which list has the other parts; empty: there is none. */
  base: string;
  parts: Stored[];
}
interface PartsRecord {
  parts: Stored[];
  left: [...Stored, to: number, until: number][];
  floor: number;
}
const DURABLE = "durable:";
const stored = ({ p, source, n, head: [blob, at, length], bytes, says, from }: PartEntry): Stored => [p, INDEX_SOURCES.indexOf(source), n, blob.startsWith(DURABLE) ? blob.slice(DURABLE.length) : blob, at, length, bytes, says, from];
const entryOf = ([p, source, n, blob, at, length, bytes, says, from]: Stored | [...Stored, number, number]): PartEntry => ({ p, source: INDEX_SOURCES[source]!, n, head: [blob.includes(":") ? blob : DURABLE + blob, at, length], bytes, says, from });

export interface Read {
  raw: string;
  base: string;
  /** How many of the parts are in the first record. */
  recent: number;
  list: PartList;
  states: Map<number, IndexState>;
}
const lastRead = instanceMemory<{ read?: Read; parts?: { base: string; record: PartsRecord } }>(() => ({}));

/** The list of parts as it stands. */
export async function readList(host: Host): Promise<Read> {
  const memory = lastRead(host);
  for (let tries = 0; ; tries++) {
    const raw = (await host.kv.get(STATE)) || "";
    if (memory.read?.raw === raw) return memory.read;
    const state: StateRecord = raw ? (JSON.parse(raw) as StateRecord) : { v: 1, rev: 0, next: 1, base: "", parts: [] };
    if (memory.parts?.base !== state.base) {
      const parts = state.base ? await host.kv.get(PARTS + state.base) : '{"parts":[],"left":[],"floor":0}';
      // A new state came in between, and the list of this one is gone.
      if (!parts && tries < 5) continue;
      if (!parts) throw new Error("the Scene index's list of parts is missing");
      memory.parts = { base: state.base, record: JSON.parse(parts) as PartsRecord };
    }
    const { parts, left, floor } = memory.parts!.record;
    const list: PartList = {
      rev: state.rev,
      next: state.next,
      parts: [...parts, ...state.parts].map(entryOf),
      left: left.map((l): LeftEntry => ({ ...entryOf(l), to: l[9], until: l[10] })),
      floor,
    };
    forgetParts(host, list);
    return (memory.read = { raw, base: state.base, recent: state.parts.length, list, states: new Map() });
  }
}

/** The state of a revision; as it stands when that one is no longer kept. */
export function stateAt(host: Host, read: Read, rev = read.list.rev): IndexState {
  const parts = partsAt(read.list, rev);
  if (!parts) return stateAt(host, read);
  let state = read.states.get(rev);
  if (!state) read.states.set(rev, (state = new IndexState(host, rev, parts)));
  return state;
}

/** At most this many parts are in the first record: it is written with every change. */
const RECENT = 64;

/** What a change makes of the parts. New ones get the next numbers, in order. */
export interface PartsChange {
  add: Omit<PartEntry, "p" | "from">[];
  /** Parts that leave. */
  out?: Set<number>;
  /** Parts that left before, and whose blobs are deleted. */
  drop?: Set<number>;
}

/** Make a change the index's: its blobs are stored. Throws, with nothing changed, when another has written meanwhile. */
export async function switchTo(host: Host, turn: Turn, before: Read, change: PartsChange): Promise<void> {
  const { kv } = host;
  const { list } = before;
  const rev = list.rev + 1;
  const add = change.add.map((e, i): PartEntry => ({ ...e, p: list.next + i, from: rev }));
  let state: StateRecord = { v: 1, rev, next: list.next + add.length, base: before.base, parts: [...list.parts.slice(list.parts.length - before.recent), ...add].map(stored) };
  const whole = change.out !== undefined || change.drop !== undefined || state.parts.length > RECENT;
  if (whole) {
    const until = Date.now() + MARK_KEPT_MS;
    const left = [...list.left.filter((l) => !change.drop?.has(l.p)), ...list.parts.filter((p) => change.out?.has(p.p)).map((p) => ({ ...p, to: rev, until }))];
    const record: PartsRecord = {
      parts: [...list.parts.filter((p) => !change.out?.has(p.p)), ...add].map(stored),
      left: left.map((l) => [...stored(l), l.to, l.until]),
      floor: Math.max(list.floor, ...list.left.filter((l) => change.drop?.has(l.p)).map((l) => l.to)),
    };
    state = { ...state, base: `${rev}-${turn.token}`, parts: [] };
    await kv.put(PARTS + state.base, JSON.stringify(record));
  }
  if (!(await turn.isOurs()) || ((await kv.get(STATE)) || "") !== before.raw) {
    if (whole) await kv.delete(PARTS + state.base);
    throw new LostTurn();
  }
  await kv.put(STATE, JSON.stringify(state));
  if (whole && before.base) await kv.delete(PARTS + before.base);
}

/** Delete the lists a stop left behind, in the writer's turn. */
export async function deleteOldLists(host: Host, before: Read): Promise<void> {
  for (const key of await host.kv.list(PARTS)) if (key !== PARTS + before.base) await host.kv.delete(key);
}

/** Delete the blobs of parts that left. Done again after a stop, those deleted already are passed over. */
export async function deleteBlobs(host: Host, left: LeftEntry[]): Promise<void> {
  for (const entry of left) {
    let blobs: BlobRef[] = [];
    try {
      ({ blobs } = readPart(host, entry).head);
    } catch {
      // Its head is deleted last, so the rest is gone.
      continue;
    }
    for (const blob of blobs) await host.cache!.delete(blob);
    await host.cache!.delete(entry.head[0]);
  }
}

// ---- turns ----

export class LostTurn extends Error {
  constructor() {
    super("another request changed the Scene index");
  }
}

interface TurnRecord {
  token: string;
  /** From then on (ms) whoever held it is taken to have stopped. */
  until: number;
  /** Blobs stored, but in no state yet. */
  made?: BlobRef[];
}
/** A turn held: by its token, read back, as storage has no way to write only if nobody has. */
export class Turn {
  readonly token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  private readonly kv: KvService;
  private readonly key: string;
  private readonly ms: number;
  private readonly made: BlobRef[] = [];
  constructor(host: Host, key: string, ms: number) {
    this.kv = host.kv;
    this.key = key;
    this.ms = ms;
  }
  async read(): Promise<TurnRecord | null> {
    const raw = (await this.kv.get(this.key)) || null;
    return raw ? (JSON.parse(raw) as TurnRecord) : null;
  }
  /** Say that it goes on, and what it has stored. */
  async write(made?: BlobRef): Promise<void> {
    if (made) this.made.push(made);
    const record: TurnRecord = { token: this.token, until: Date.now() + this.ms, ...(this.made.length > 0 ? { made: this.made } : {}) };
    await this.kv.put(this.key, JSON.stringify(record));
  }
  async isOurs(): Promise<boolean> {
    return (await this.read())?.token === this.token;
  }
  async end(): Promise<void> {
    if (await this.isOurs()) await this.kv.delete(this.key);
  }
}

/** A change is a second or so; one that stopped keeps the others waiting for no longer than this. */
const WRITING_MS = 30_000;
const WAIT_MS = 50;

/** Do this while nobody else changes the state; again, from the state there is then, when the turn was lost on the way. */
export async function inTurn<T>(host: Host, work: (turn: Turn) => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries++) {
    const turn = new Turn(host, WRITING, WRITING_MS);
    const held = await turn.read();
    if (held && held.until > Date.now()) {
      await pause.idle(WAIT_MS);
      continue;
    }
    await turn.write();
    try {
      if (await turn.isOurs()) return await work(turn);
    } catch (caught) {
      if (!(caught instanceof LostTurn) || tries > 20) throw caught;
    } finally {
      await turn.end();
    }
  }
}

/** Longer than the longest stretch of a merge between two blobs. */
const UPKEEP_MS = 3 * 60_000;

/** Do this while nobody else does upkeep; null, with nothing done, while somebody does. */
export async function whileUpkeep<T>(host: Host, work: (turn: Turn) => Promise<T>): Promise<T | null> {
  const turn = new Turn(host, UPKEEP, UPKEEP_MS);
  const held = await turn.read();
  if (held && held.until > Date.now()) return null;
  if (held?.made) await deleteUnused(host, held.made);
  await turn.write();
  if (!(await turn.isOurs())) return null;
  const done = await work(turn);
  await turn.end();
  return done;
}
/** The blobs of a merge that stopped: deleted, unless its part had become the index's. */
async function deleteUnused(host: Host, made: BlobRef[]): Promise<void> {
  const { list } = await readList(host);
  if ([...list.parts, ...list.left].some((p) => made.includes(p.head[0]))) return;
  for (const blob of made) await host.cache!.delete(blob);
}
