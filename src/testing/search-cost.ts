// A library and a host that count host calls, for measuring what one StashFlow Scene search
// costs (test/search-cost.test.ts). Host calls are synchronous in Ether (a guest's calls run one
// after the other), so a request costs the sum of its calls: the count of browses, StashDB
// requests and KV reads is what a search's time follows. Node-only; never bundled.

import { ITEM_SHAPE, sceneToItem } from "../catalogue/item.ts";
import { STATE_KEY } from "../catalogue/job.ts";
import { emptyState } from "../catalogue/state.ts";
import { countLibrary } from "../stash/counts.ts";
import type { Host, KindBrowseQuery, KindItemInput, KindPage } from "../host.ts";
import type { StashScene } from "../stashdb/client.ts";
import { LEARN_VERSION, LEARNED_KEY } from "../words/learned.ts";
import type { Meaning } from "../stash/understand.ts";
import { etherBrowse } from "./ether-browse.ts";
import { FakeStashDB, T0 } from "./fake-stashdb.ts";
import { MemoryHost } from "./memory-host.ts";

/** Host calls one request made. */
export interface Calls {
  /** `kinds.browse` calls, and the rows Ether had to count for their totals. */
  browses: KindBrowseQuery[];
  counted: number;
  /** Rows the browses handed back (what crosses the guest boundary). */
  rows: number;
  /** StashDB requests (a phrase lookup is one). */
  stashdb: number;
  kvGets: string[];
  kvPuts: string[];
  /** Bytes of the values read from and written to KV (each crosses the guest boundary as a string: #699). */
  kvBytes: number;
}

const empty = (): Calls => ({ browses: [], counted: 0, rows: 0, stashdb: 0, kvGets: [], kvPuts: [], kvBytes: 0 });

/** A deterministic generator (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TITLE_WORDS = ["kitchen", "summer", "office", "pool", "secret", "lesson", "night", "party", "hot", "wild", "sweet", "dream", "morning", "study", "massage"];

/**
 * A library large enough that a common Tag or look is walked (`WALK_FROM`), with Tags, looks and
 * titles in skewed shares like the live one's, and the learned words the live searches used.
 *
 * `"lumpy"` is shaped like the live library midway through a rewrite to item shape 4 (2026-11-22):
 * only the newest quarter of the Scenes has looks (hair), and Tags are twice as common among them,
 * so the Scene counts, which take facets as independent, put a look-and-Tag list well below what
 * it holds, and its matches stop a quarter of the way down: a walk finds the first pages at once
 * and then reads on through Scenes none of which match.
 */
export function costLibrary(size = 80_000, shape: "even" | "lumpy" = "even"): { scenes: StashScene[]; items: KindItemInput[] } {
  const random = rng(7);
  const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)]!;
  const scenes: StashScene[] = [];
  const tagShares: [string, number][] = [
    ["Lesbian", 0.4], ["MILF", 0.12], ["Outdoors", 0.04], ["Petite", 0.08], ["Stockings", 0.06], ["Threesome", 0.05],
    ["Watching", 0.01], ["Vaginal Sex", 0.5], ["Hotel", 0.01],
  ];
  const hairs: [string, number][] = [["BLONDE", 0.35], ["BRUNETTE", 0.35], ["RED", 0.3]];
  for (let n = 0; n < size; n++) {
    const s = FakeStashDB.scene(n, T0 - n * 60_000);
    const day = Math.floor(n / 20);
    s.release_date = new Date(Date.UTC(2025, 11, 31) - day * 86_400_000).toISOString().slice(0, 10);
    s.title = `${pick(TITLE_WORDS)} ${pick(TITLE_WORDS)} ${n}`;
    const rewritten = shape === "even" || n < size / 4;
    const boost = shape === "even" ? 1 : rewritten ? 2 : 2 / 3;
    s.tags = tagShares.filter(([, share]) => random() < Math.min(1, share * boost)).map(([name]) => ({ id: `t-${name}`, name }));
    const r = random();
    let acc = 0;
    const hair = rewritten ? (hairs.find(([, share]) => (acc += share) > r)?.[0] ?? "BLONDE") : null;
    const performer = Math.floor(random() * 4000);
    s.performers = [{
      as: null,
      performer: {
        id: `p-${performer}`, name: `Performer ${performer}`, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [],
        birth_date: "1995-01-01", hair_color: hair, ethnicity: null, country: null, career_start_year: null,
      },
    }];
    scenes.push(s);
  }
  // The live titles searched.
  scenes[3]!.title = "Play Nice or Watch Him Fuck Her (Dixie Sweet's Debut)";
  scenes[3]!.tags = [{ id: "t-Threesome", name: "Threesome" }, { id: "t-Watching", name: "Watching" }];
  scenes[5]!.title = "Play Nice Together";
  // A title whose words also read as a look and a Tag: put first, then the reading's walked list.
  scenes[9]!.title = "The Redhead Lesbian Next Door";
  scenes[9]!.tags = [{ id: "t-Lesbian", name: "Lesbian" }];
  scenes[9]!.performers[0]!.performer.hair_color = "RED";
  const women = { keep: [], drop: [], list: ["FEMALE"] };
  return { scenes, items: scenes.map((s) => sceneToItem(s, true, women)) };
}

/** The meanings the learning job learned for the live searches' misspellings. */
export const LEARNED: [string, Meaning][] = [
  ["milff", { kind: "tag", name: "MILF" }],
  ["petit", { kind: "tag", name: "Petite" }],
  ["brunete", { kind: "look", field: "hair", value: "Brunette" }],
  ["stokings", { kind: "tag", name: "Stockings" }],
  ["redhed", { kind: "look", field: "hair", value: "Red" }],
];

/**
 * A counted library behind a host that counts every call. `request()` gives a fresh host object
 * per request (as Ether's `etherHost` is), over one `kinds` service and one KV store (as one Ether
 * instance has), and `calls` holds what the last request asked.
 */
export async function costHost(lib = costLibrary()) {
  const base = new MemoryHost();
  await base.kv.put(STATE_KEY, JSON.stringify({ ...emptyState(), itemShape: ITEM_SHAPE, lastFinished: "2026-11-22T00:00:00Z" }));
  await countLibrary(base, lib.items);
  await base.kv.put(LEARNED_KEY, JSON.stringify({ version: LEARN_VERSION, entries: LEARNED.map(([phrase, meaning]) => ({ phrase, meaning, at: Date.now(), from: phrase })) }));
  const eb = etherBrowse(lib.items);
  let calls = empty();
  const db = new FakeStashDB();
  db.scenes = lib.scenes;
  db.tagAliases = { Watching: ["watch"], "Vaginal Sex": ["fuck"] };
  const phrases = db.phrases.bind(db);
  db.phrases = async (list) => {
    calls.stashdb++;
    return phrases(list);
  };
  const kinds = {
    ...base.kinds,
    browse: (kind: string, q: KindBrowseQuery): KindPage => {
      calls.browses.push(q);
      const page = eb.browse(kind, q);
      calls.counted += eb.asked.at(-1)!.counted;
      calls.rows += page.items.length;
      return page;
    },
  };
  const kv = {
    ...base.kv,
    get: async (key: string) => {
      calls.kvGets.push(key);
      const value = await base.kv.get(key);
      calls.kvBytes += value?.length ?? 0;
      return value;
    },
    put: (key: string, value: string) => {
      calls.kvPuts.push(key);
      calls.kvBytes += value.length;
      return base.kv.put(key, value);
    },
  } as Host["kv"];
  return {
    db,
    base,
    get calls() {
      return calls;
    },
    /** A new host object for one request, its calls counted from zero. */
    request(): Host {
      calls = empty();
      return { ...base, kv, kinds } as unknown as Host;
    },
  };
}
