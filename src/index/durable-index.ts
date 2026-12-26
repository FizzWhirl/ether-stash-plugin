// The Scene index in durable blobs (docs/scene-index/spec.md, "The index"). Scenes are in parts of up
// to 65,536 rows of one source (`part-write.ts`), none ever changed: what is put becomes a small part
// of its own, which also says which rows of older parts are gone or marked anew. `upkeep` makes one
// larger part of several small ones, and writes a part again once much of it is gone.
//
// A list is asked of every part and put together (`match.ts`, `order.ts`), so parts may overlap in
// date, and a Scene is put without a look at where it belongs. The list of parts is `part-list.ts`'s.

import type { Host } from "../host.ts";
import { countsOf, matchesOf, valuesOf } from "./match.ts";
import { pageOf } from "./order.ts";
import { contentOf, draftOf, markTerms, twinSide, type Draft } from "./part-build.ts";
import { deleteBlobs, deleteOldLists, inTurn, readList, stateAt, switchTo, whileUpkeep, type PartsChange, type Turn } from "./part-list.ts";
import { changesOf, mergedContent, withoutKnown, type MergeInput } from "./part-merge.ts";
import { countChanges, noChanges, PART_ROWS, writePart, type Changes } from "./part-write.ts";
import { INDEX_SOURCES, type IndexSource, type IndexStatus, type IndexView, type KnownScene, type SceneIndex } from "./scene-index.ts";
import { readPart, type IndexState, type PartEntry } from "./state.ts";
import { LISTED_ALL_THE_SAME, Terms, TWIN, type Term } from "./terms.ts";

export function durableIndex(host: Host): SceneIndex {
  return {
    put: async (source, scenes) => {
      const drafts = new Map<string, Draft>();
      const terms = new Terms();
      for (const scene of scenes) {
        const draft = draftOf(scene, terms);
        drafts.set(draft.id, draft);
      }
      if ((await change(host, (state) => putting(state, source, [...drafts.values()]))) > CROWDED) await upkeep(host);
    },
    mark: async (marks) => void (await change(host, (state) => marking(state, marks))),
    remove: async (ids, only) =>
      void (await change(host, (state) => {
        const plan = noPlan();
        state.find(ids, (_, i, row) => (!only || state.entries[i]!.source === only) && addRow(plan.gone, i, row));
        return plan;
      })),
    at: async (mark) => viewOf(host, stateAt(host, await readList(host), mark === undefined ? undefined : Number(mark))),
    upkeep: () => upkeep(host),
    status: async () => {
      const read = await readList(host);
      const state = stateAt(host, read);
      const rows: IndexStatus["rows"] = { stashdb: 0, theporndb: 0, held: 0 };
      state.entries.forEach((e, i) => (rows[e.source] += e.n - state.goneCount(i)));
      return { rows, bytes: [...read.list.parts, ...read.list.left].reduce((n, p) => n + p.bytes, 0) };
    },
  };
}

function viewOf(host: Host, state: IndexState): IndexView {
  return {
    mark: String(state.rev),
    page: async (ask) => {
      const matches = matchesOf(host, state, ask);
      return { ids: pageOf(state, matches, ask), count: matches.count };
    },
    counts: async (groups, ask) => countsOf(state, matchesOf(host, state, ask), groups, ask.listed),
    values: async (field, ask, from = 0) => valuesOf(state, matchesOf(host, state, ask), field, from),
    known: async (ids) => {
      const asked = [...new Set(ids)];
      const rows = new Map<number, [id: string, row: number][]>();
      state.find(asked, (at, i, row) => rows.set(i, [...(rows.get(i) ?? []), [asked[at]!, row]]));
      const out = new Map<string, KnownScene>();
      for (const [i, own] of rows) {
        const part = state.parts[i]!;
        const length = part.numbers("index");
        for (const [id, row] of own) out.set(id, { source: state.entries[i]!.source, released: part.releasedAt(row), duration: length(row) });
      }
      return out;
    },
  };
}

// ---- a change ----

/** What a change is to the parts there are: rows by the part's place in the state. */
interface Plan {
  fresh: { source: IndexSource; draft: Draft }[];
  gone: Map<number, number[]>;
  marks: Map<number, Map<number, Term[]>>;
}
const noPlan = (): Plan => ({ fresh: [], gone: new Map(), marks: new Map() });
const isNothing = (p: Plan): boolean => p.fresh.length === 0 && p.gone.size === 0 && p.marks.size === 0;
function addRow(rows: Map<number, number[]>, i: number, row: number): void {
  const have = rows.get(i);
  if (have) have.push(row);
  else rows.set(i, [row]);
}
function setMarks(plan: Plan, i: number, row: number, marks: Term[]): void {
  const have = plan.marks.get(i);
  if (have) have.set(row, marks);
  else plan.marks.set(i, new Map([[row, marks]]));
}
const without = (marks: Term[], term: Term): Term[] => marks.filter((t) => t !== term);
const sameMarks = (a: Term[], b: Term[]): boolean => a.length === b.length && a.every((t, i) => t === b[i]);

function putting(state: IndexState, source: IndexSource, drafts: Draft[]): Plan {
  const plan = noPlan();
  const have = drafts.map((): [i: number, row: number][] => []);
  state.find(drafts.map((d) => d.id), (at, i, row) => have[at]!.push([i, row]));
  drafts.forEach((draft, at) => {
    const rows = have[at]!;
    // A walk's row stays the walk's when a held Scene is written again.
    const walk = rows.map(([i]) => state.entries[i]!.source).find((s) => s !== "held");
    const own = source === "held" ? (walk ?? source) : source;
    const [i, row] = rows[0] ?? [-1, -1];
    if (rows.length === 1 && state.entries[i]!.source === own && state.parts[i]!.sign(row) === draft.sign && sameMarks(without(state.marksOf(i, row), TWIN), without(draft.marks, TWIN))) return;
    plan.fresh.push({ source: own, draft });
    for (const [part, r] of rows) addRow(plan.gone, part, r);
  });
  return plan;
}

function marking(state: IndexState, marks: Map<string, Record<string, unknown>>): Plan {
  const plan = noPlan();
  const ids = [...marks.keys()];
  state.find(ids, (at, i, row) => {
    const now = markTerms(marks.get(ids[at]!)!);
    if (!sameMarks(without(state.marksOf(i, row), TWIN), now)) setMarks(plan, i, row, now);
  });
  return plan;
}

/**
 * Settle which ThePornDB rows are not listed for a StashDB twin (`twins.ts`): of the rows a change
 * brings, takes or marks, and of those that share a key with them.
 */
function settleTwins(state: IndexState, plan: Plan): void {
  const leaving = new Map([...plan.gone].map(([i, rows]) => [i, new Set(rows)]));
  const isGone = (i: number, row: number) => state.isGone(i, row) || (leaving.get(i)?.has(row) ?? false);
  /** By key, StashDB's rows that have it: a name for each. */
  const stash = new Map<number, Set<string>>();
  const addStash = (key: number, name: string) => {
    const have = stash.get(key);
    if (have) have.add(name);
    else stash.set(key, new Set([name]));
  };
  const theirs: { keys: number[]; draft?: Draft; at?: [i: number, row: number] }[] = [];
  const touched = new Set<number>();
  for (const { draft } of plan.fresh) {
    if (twinSide(draft.id) === "theporndb") theirs.push({ keys: draft.twins, draft });
    else {
      for (const key of draft.twins) {
        touched.add(key);
        addStash(key, draft.id);
      }
    }
  }
  for (const [i, rows] of plan.gone) for (const keys of state.parts[i]!.twinKeysOf("stashdb", rows).values()) keys.forEach((k) => touched.add(k));
  // ThePornDB's rows to look at again: those marked, and those a StashDB row came or went beside.
  const sorted = [...touched].sort((a, b) => a - b);
  state.parts.forEach((part, i) => {
    const rows = new Set<number>(plan.marks.get(i)?.keys() ?? []);
    if (sorted.length > 0) part.findTwins("theporndb", sorted, (_, row) => isGone(i, row) || rows.add(row));
    for (const [row, keys] of part.twinKeysOf("theporndb", [...rows])) theirs.push({ keys, at: [i, row] });
  });
  const asked = [...new Set(theirs.flatMap((t) => t.keys))].sort((a, b) => a - b);
  if (asked.length > 0) state.parts.forEach((part, i) => part.findTwins("stashdb", asked, (at, row) => isGone(i, row) || addStash(asked[at]!, `${i}/${row}`)));
  for (const { keys, draft, at } of theirs) {
    const one = new Set(keys.flatMap((k) => [...(stash.get(k) ?? [])])).size === 1;
    const settled = (marks: Term[]) => (one && !marks.some((t) => LISTED_ALL_THE_SAME.includes(t)) ? [...without(marks, TWIN), TWIN].sort((a, b) => a - b) : without(marks, TWIN));
    if (draft) draft.marks = settled(draft.marks);
    else {
      const [i, row] = at!;
      const had = state.marksOf(i, row);
      const marks = settled(plan.marks.get(i)?.get(row) ?? had);
      if (!sameMarks(marks, had)) setMarks(plan, i, row, marks);
    }
  }
}

/** Change the index as `plan` says of a state of it, and say how many of the smallest parts it has then. One that changes nothing writes nothing. */
async function change(host: Host, plan: (state: IndexState) => Plan): Promise<number> {
  const before = await readList(host);
  const first = plan(stateAt(host, before));
  if (isNothing(first)) return 0;
  return inTurn(host, async (turn) => {
    const read = await readList(host);
    const state = stateAt(host, read);
    const made = read === before ? first : plan(state);
    if (isNothing(made)) return 0;
    settleTwins(state, made);
    const rev = read.list.rev + 1;
    const numbers = state.entries.map((e) => e.p);
    let changes: Changes = {
      gone: new Map([...made.gone].map(([i, rows]) => [numbers[i]!, Uint16Array.from(new Set(rows)).sort()])),
      marked: new Map([...made.marks].map(([i, rows]) => [numbers[i]!, [...rows].map(([row, marks]) => ({ row, at: rev, marks })).sort((a, b) => a.row - b.row)])),
    };
    const add: PartsChange["add"] = [];
    const sources = INDEX_SOURCES.filter((s) => made.fresh.some((f) => f.source === s));
    for (const source of sources.length > 0 ? sources : (["held"] as const)) {
      const drafts = made.fresh.filter((f) => f.source === source).map((f) => f.draft);
      for (let from = 0; from === 0 || from < drafts.length; from += PART_ROWS) {
        const own = drafts.slice(from, from + PART_ROWS);
        add.push({ source, n: own.length, says: countChanges(changes), ...(await writePart(host, contentOf(source, own, changes))) });
        changes = noChanges();
      }
    }
    await switchTo(host, turn, read, { add });
    return read.list.parts.filter(isTiny).length + add.length;
  });
}

// ---- upkeep ----

/** How many parts of about one size are made into one: many of the smallest, as each is only the few Scenes a walk brought. */
const TIERS = [{ from: 0, under: 512, parts: 32 }, { from: 512, under: 4096, parts: 8 }, { from: 4096, under: 32_768, parts: 8 }] as const;
const isTiny = (e: PartEntry): boolean => e.n < TIERS[0].under;
/** With this many of the smallest, lists get slow: whoever puts then does a step itself, as nobody else seems to. */
const CROWDED = 80;
/** A large part is written again once this share of its rows is gone; or the one with most, once this many rows in all are gone or marked. */
const GONE_SHARE = 0.25;
const MOST_CHANGES = 100_000;
/** Parts that left are deleted this many at a time, or once one has waited this long: each time writes the list. */
const DELETE_AT_ONCE = 64;
const DELETE_AFTER_MS = 5 * 60_000;

async function upkeep(host: Host): Promise<boolean> {
  const more = await whileUpkeep(host, async (turn) => {
    const { list } = await readList(host);
    const now = Date.now();
    const due = list.left.filter((l) => l.until <= now);
    if (due.length >= DELETE_AT_ONCE || due.some((l) => l.until + DELETE_AFTER_MS <= now)) {
      await deleteBlobs(host, due);
      await inTurn(host, async (writing) => {
        const read = await readList(host);
        await deleteOldLists(host, read);
        await switchTo(host, writing, read, { add: [], drop: new Set(due.map((l) => l.p)) });
      });
    } else await merge(host, turn);
    return toMerge(stateAt(host, await readList(host))) !== null;
  });
  return more ?? false;
}

/** The parts to write as one next; null when none are. */
function toMerge(state: IndexState): PartEntry[] | null {
  const { entries } = state;
  // Parts that only say something of others go with the smallest of any source.
  const only = entries.filter((e) => e.n === 0);
  for (const { from, under, parts } of TIERS) {
    for (const source of INDEX_SOURCES) {
      const own = entries.filter((e) => e.source === source && e.n > 0 && e.n >= from && e.n < under);
      const more = from === 0 ? only : [];
      if (own.length + more.length < parts && own.reduce((n, e) => n + e.n, 0) < PART_ROWS) continue;
      let left = PART_ROWS;
      return [...more, ...own.filter((e) => e.n <= left && (left -= e.n) >= 0)];
    }
  }
  const changed = entries.map((e, i) => ({ e, gone: state.goneCount(i), all: state.goneCount(i) + (state.marked(i)?.rows.length ?? 0) }));
  const old = changed.find(({ e, gone }) => e.n > 0 && (gone === e.n || (e.n >= TIERS[2].from && gone > e.n * GONE_SHARE)));
  if (old) return [old.e];
  if (entries.reduce((n, e) => n + e.says, 0) <= MOST_CHANGES) return null;
  const most = changed.reduce((a, b) => (b.all > a.all ? b : a));
  return most.all > 0 ? [most.e] : null;
}

/** Write some parts as one, without the rows gone and with the marks they have now. */
async function merge(host: Host, turn: Turn): Promise<void> {
  const built = stateAt(host, await readList(host));
  const inputs = toMerge(built);
  if (!inputs) return;
  const out = new Set(inputs.map((e) => e.p));
  const others = new Set(built.entries.filter((e) => !out.has(e.p)).map((e) => e.p));
  const withRows = inputs.filter((e) => e.n > 0);
  const merged = withRows.map((e): MergeInput => {
    const i = built.entries.indexOf(e);
    return { part: built.parts[i]!, gone: built.gone(i)?.bits ?? null, marked: built.marked(i)?.byRow ?? null };
  });
  const says = changesOf(inputs.filter((e) => e.says > 0).map((e) => readPart(host, e).changes), (p) => others.has(p));
  const source = withRows[0]?.source ?? "held";
  const { content, maps } = mergedContent(source, merged, says, built.tags());
  const large = (n: number): boolean => n >= TIERS[2].from;
  if (large(content.n)) content.names = withoutKnown(content.names, built.entries.flatMap((e, i) => (others.has(e.p) && large(e.n) ? [built.parts[i]!] : [])));
  const add: PartsChange["add"] = [];
  // One with no row left may have names that others count on it for.
  if (content.n > 0 || countChanges(says) > 0 || [...content.names.values()].some((l) => l.names.length > 0)) add.push({ source, n: content.n, says: countChanges(says), ...(await writePart(host, content, (blob) => turn.write(blob))) });
  await inTurn(host, async (writing) => {
    const read = await readList(host);
    // What was said of the inputs while they were merged is said of the new part.
    const since = read.list.parts.filter((e) => e.from > built.rev && e.says > 0).map((e) => readPart(host, e).changes);
    const now = translated(since, withRows.map((e) => e.p), maps, read.list.next);
    const beside: PartsChange["add"] = countChanges(now) > 0 ? [{ source: "held", n: 0, says: countChanges(now), ...(await writePart(host, contentOf("held", [], now))) }] : [];
    await switchTo(host, writing, read, { add: [...add, ...beside], out });
  });
}

/** What some parts say of the rows of others, said of the part those became. */
function translated(since: Changes[], inputs: number[], maps: Int32Array[], part: number): Changes {
  const own = since.map(({ gone, marked }): Changes => {
    const rows = inputs.flatMap((p, i) => [...(gone.get(p) ?? [])].map((r) => maps[i]![r]!).filter((r) => r >= 0));
    const marks = inputs.flatMap((p, i) => (marked.get(p) ?? []).map((m) => ({ ...m, row: maps[i]![m.row]! })).filter((m) => m.row >= 0));
    return { gone: new Map(rows.length > 0 ? [[part, Uint16Array.from(rows).sort()]] : []), marked: new Map(marks.length > 0 ? [[part, marks.sort((a, b) => a.row - b.row)]] : []) };
  });
  return changesOf(own, () => true);
}
