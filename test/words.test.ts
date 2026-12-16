// Search that learns new words (`src/words/`, plan §7): the owner's
// language model is asked from the learning job, and once, briefly, by a
// poor StashFlow search on page 1 (`inline.ts`), never by Kodi's add-on or another operation; every
// answer is checked against the library; an Ether without `ai` behaves exactly as before.

import assert from "node:assert/strict";
import { beforeEach, describe, it, before, after, mock } from "node:test";

import { ITEM_SHAPE, sceneToItem } from "../src/catalogue/item.ts";
import { readState, STATE_KEY } from "../src/catalogue/job.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { handle } from "../src/plugin.ts";
import { countRecords, forgetCounts } from "../src/stash/counts.ts";
import { answer } from "../src/stash/graphql.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeAI, questionOf, type Scripted } from "../src/testing/fake-ai.ts";
import { FakeStashDB, T0 } from "../src/testing/fake-stashdb.ts";
import { facetFilter, MemoryHost } from "../src/testing/memory-host.ts";
import { learnStep, MAX_CALLS_PER_RUN, PACE_MS, RATE_WAIT_MS, wordsWanted, setLearnBatchForTests } from "../src/words/learn.ts";
import { LEARN_VERSION, LEARNED_KEY, MISSES_KEY, readLearned, readLearnedEntries, readMisses, recordMiss, writeMisses } from "../src/words/learned.ts";
import { resolveName, similarity, spellsName } from "../src/words/vocab.ts";

let n = 0;
function scene(title: string, performers: { name: string; hair?: string; born?: string }[], tags: string[], studio: string | null, parent: string | null = null, date: string | null = null): StashScene {
  const s = FakeStashDB.scene(++n, T0 - n * 60_000);
  s.title = title;
  s.release_date = date;
  s.performers = performers.map((p) => ({
    as: null,
    performer: {
      id: `p-${p.name}`, name: p.name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [],
      ...(p.hair ? { hair_color: p.hair } : {}), ...(p.born ? { birth_date: p.born } : {}),
    } as StashScene["performers"][number]["performer"],
  }));
  s.tags = tags.map((name) => ({ id: `t-${name}`, name }));
  s.studio = studio ? { id: `st-${studio}`, name: studio, parent: parent ? { id: `st-${parent}`, name: parent } : null } : null;
  return s;
}

const riley = { name: "Riley Reid", hair: "BRUNETTE", born: "1991-07-09" };
const scenes = [
  scene("Pool day", [riley], ["Lesbian", "Threesome"], "Brazzers Exxtra", "Brazzers", "2019-05-01"),
  scene("Night in", [riley], ["Lesbian"], "Blacked", "Vixen Media Group", "2021-02-03"),
  scene("Red dress", [{ name: "Ruby Fox", hair: "RED", born: "2003-01-01" }], ["Stockings"], "Vixen", null, "2023-05-01"),
  scene("Red room", [{ name: "Amber Glow", hair: "RED", born: "1990-01-01" }], ["Stockings", "Anal Sex"], "Vixen", null, "2023-06-01"),
  // "petit" is a Tag's misspelling and only starts this Studio's name.
  scene("Small wonder", [{ name: "Pia Small" }], ["Petite"], "Petited", null, "2020-01-01"),
  // Ten Scenes a plain text search finds: a search for "beach" goes well without any rule.
  ...Array.from({ length: 10 }, (_, i) => scene(`Beach day ${i + 1}`, [{ name: "Sandy Shore" }], ["Outdoors"], "Private", null, "2022-01-01")),
];
const items = scenes.map((s) => sceneToItem(s, true));

function stashdb() {
  return Object.assign(new FakeStashDB(), { scenes });
}

const values = (item: KindItemInput, field: string): string[] => {
  if (field === "released") return item.released ? [String(item.released)] : [];
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

/** A host whose `kinds.browse` filters like Ether's and searches titles; written with item shape 4. */
async function library(ai?: FakeAI) {
  const host = new MemoryHost();
  for (const [key, value] of countRecords(items)) host.kv.put(key, value);
  host.kv.put(STATE_KEY, JSON.stringify({ ...(await readState(host)), itemShape: ITEM_SHAPE }));
  (host as unknown as Record<string, unknown>).kinds = {
    ...host.kinds,
    browse: (_kind: string, q: KindBrowseQuery) => {
      let list = items.filter(facetFilter(q, values));
      if (q.query) list = list.filter((i) => q.query!.toLowerCase().split(" ").every((w) => i.title.toLowerCase().includes(w)));
      return { items: list.slice(0, q.limit ?? 200), total: list.length };
    },
  };
  if (ai) host.ai = ai;
  return host;
}

type Result = { data?: Record<string, any>; errors?: { message: string }[] };
async function search(host: MemoryHost, q: string, db = stashdb()) {
  const r = (await answer(host, { operationName: "FindScenes", variables: { filter: { q, per_page: 50 } } }, { stashdb: db, viewer: "7" })) as Result;
  assert.equal(r.errors, undefined, JSON.stringify(r.errors));
  return (r.data!.findScenes.scenes as { title: string }[]).map((s) => s.title).sort();
}

beforeEach(() => {
  forgetCounts();
});

describe("recording searches the rules left words in", () => {
  it("records a poor search's leftover words, folded, counted and without the viewer, when the search may not ask", async () => {
    const ai = new FakeAI();
    ai.path = "/ether/v1/frontend/stash/graphql";
    // The owner revoked "Uses your language model while a viewer searches".
    ai.searchGranted = false;
    const host = await library(ai);
    assert.deepEqual(await search(host, "Vixen STOKINGS"), [], "the typo found nothing");
    await search(host, "vixen stokings");
    const { misses } = await readMisses(host.kv);
    assert.deepEqual(misses.map(({ q, left, n }) => ({ q, left, n })), [{ q: "vixen stokings", left: ["stokings"], n: 2 }]);
    assert.deepEqual(Object.keys(misses[0]!).sort(), ["at", "left", "n", "q", "results"], "no viewer is stored");
    assert.equal(ai.calls.length, 1, "refused once, searches stop asking for a while");
  });

  it("never records a search that already came back well", async () => {
    const host = await library(new FakeAI());
    assert.equal((await search(host, "beach")).length, 10);
    assert.equal((await readMisses(host.kv)).misses.length, 0);
  });

  it("on an Ether without `ai`, stores nothing and answers exactly as before", async () => {
    const host = await library();
    assert.deepEqual(await search(host, "vixen stokings"), []);
    assert.deepEqual(await search(host, "vixen"), ["Red dress", "Red room"]);
    assert.deepEqual(host.kv.list("words/"), []);
    assert.equal(await wordsWanted(host), false, "and the learning job never starts");
  });

  it("caps what it keeps, and skips words already tried", async () => {
    const host = await library(new FakeAI());
    for (let i = 0; i < 130; i++) await recordMiss(host, `word${i} thing`, [`word${i}`, "thing"], 0, 1000 + i);
    assert.equal((await readMisses(host.kv)).misses.length, 100);
    const store = await readMisses(host.kv);
    store.unknown.push({ w: "zzz", at: Date.now() });
    host.kv.put(MISSES_KEY, JSON.stringify(store));
    assert.equal(await recordMiss(host, "zzz", ["zzz"], 0), false);
  });
});

/** The model's answer for the two searches below: two good, the rest made up or out of bounds. */
const answers: Scripted = (request) => {
  const q = questionOf(request) as { searches: { search: number; words: string; unclear: string[] }[]; lists: Record<string, string[]> };
  assert.ok(q.lists.tags!.includes("Stockings"), "the library's Tag close to the typo is offered");
  const s = (words: string) => q.searches.find((x) => x.words === words)!.search;
  return {
    answers: [
      { search: s("vixen stokings"), words: "stokings", meaning: { tag: "Stockings" } },
      { search: s("vixen stokings"), words: "stokings", meaning: { tag: "Pantyhose" } },
      { search: s("gingr scenes"), words: "gingr", meaning: { hair: "Red" } },
      { search: s("gingr scenes"), words: "scenes", meaning: { tag: "Lesbian" } },
      { search: s("gingr scenes"), words: "gingr", meaning: { performer: "Nobody Atall" } },
      { search: s("vixen stokings"), words: "vixen", meaning: { tag: "Lesbian" } },
      { search: 9, words: "stokings", meaning: { tag: "Stockings" } },
      { search: s("vixen stokings"), words: "plaid", meaning: { age: { min: 30, max: 20 } } },
    ],
  };
};

describe("the learning job", () => {
  // These tests script one answer covering several searches; live runs ask about one at a time.
  before(() => setLearnBatchForTests(6));
  after(() => setLearnBatchForTests());

  async function withMisses(ai: FakeAI) {
    const host = await library(ai);
    await recordMiss(host, "vixen stokings", ["stokings"], 0);
    await recordMiss(host, "gingr scenes", ["gingr"], 0);
    return host;
  }

  it("stores only answers the library confirms, and later searches use them with no model", async () => {
    const ai = new FakeAI([answers]);
    const host = await withMisses(ai);
    assert.equal(await wordsWanted(host), true);
    const reply = await learnStep(host, {}, stashdb());
    assert.deepEqual(reply, { done: true, progress: "2 new search words learned." });
    assert.deepEqual(host.logs, ["info: Search words: Asked about 2 searches; learned 2 new words. 0 searches wait."]);
    const learned = [...(await readLearned(host.kv))].sort();
    assert.deepEqual(learned, [
      ["gingr", { kind: "look", field: "hair", value: "Red" }],
      ["stokings", { kind: "tag", name: "Stockings" }],
    ]);
    assert.equal((await readMisses(host.kv)).misses.length, 0, "the searches leave the queue");
    // The question held only the search words and candidate names.
    const [call] = ai.calls;
    assert.deepEqual(Object.keys(questionOf(call!.request)).sort(), ["lists", "searches"]);
    assert.ok(call!.request.schema, "a schema restricts the answer");

    ai.path = "/ether/v1/frontend/stash/graphql";
    assert.deepEqual(await search(host, "vixen stokings"), ["Red dress", "Red room"], "the learned Tag now filters");
    assert.deepEqual(await search(host, "gingr"), ["Red dress", "Red room"], "the learned look too");
    assert.deepEqual(await search(host, "riley reid"), ["Night in", "Pool day"], "rules still come first");
    assert.equal(ai.calls.length, 1, "searches never asked the model");
  });

  it("ignores learned words of another version, and expires them", async () => {
    const host = await library();
    host.kv.put(LEARNED_KEY, JSON.stringify({ version: LEARN_VERSION + 1, entries: [{ phrase: "stokings", meaning: { kind: "tag", name: "Stockings" }, at: Date.now(), from: "x" }] }));
    assert.equal((await readLearned(host.kv)).size, 0);
    host.kv.put(LEARNED_KEY, JSON.stringify({ version: LEARN_VERSION, entries: [{ phrase: "stokings", meaning: { kind: "tag", name: "Stockings" }, at: Date.now() - 100 * 86_400_000, from: "x" }] }));
    assert.equal((await readLearned(host.kv)).size, 0);
  });

  it("waits a minute once when rate-limited, then stops quietly", async () => {
    const ai = new FakeAI([{ fail: "rate_limited" }, { fail: "rate_limited" }]);
    const host = await withMisses(ai);
    const first = await learnStep(host, {}, stashdb());
    assert.equal(first.continueInMs, RATE_WAIT_MS);
    const second = await learnStep(host, { continuation: first.continuation }, stashdb());
    assert.equal(second.done, true);
    assert.equal(second.failed, true, "Background work holds Learned words back a while, as the schedule's next call did");
    assert.equal((await readMisses(host.kv)).misses.length, 2, "the searches wait for the next run");
  });

  it("stops on not_configured or forbidden, and then rests", async () => {
    for (const fail of ["not_configured", "forbidden"] as const) {
      const host = await withMisses(new FakeAI([{ fail }]));
      const reply = await learnStep(host, {}, stashdb());
      assert.equal(reply.done, true);
      assert.equal(reply.failed, true, "held back a while");
      assert.equal((await readMisses(host.kv)).last?.failure, fail);
      assert.equal(await wordsWanted(host), false, `no new job right after ${fail}`);
      assert.equal(await wordsWanted(host, Date.now() + 7 * 3600_000), true, "and tries again later");
    }
  });

  it("drops a search after two timeouts without marking its words unknown, so it is asked about when searched again", async () => {
    const ai = new FakeAI([{ fail: "timeout" }, { fail: "timeout" }]);
    const host = await withMisses(ai);
    const first = await learnStep(host, {}, stashdb());
    assert.ok(first.continueInMs && first.continueInMs < RATE_WAIT_MS);
    await learnStep(host, { continuation: first.continuation }, stashdb());
    assert.equal(ai.calls.length, 2, "a timeout is not retried without a schema");
    const store = await readMisses(host.kv);
    assert.equal(store.misses.length, 0);
    assert.deepEqual(store.unknown, []);
    assert.equal(await recordMiss(host, "vixen stokings", ["stokings"], 0), true);
  });

  it("after invalid_output asks once more without a schema, reads the text and learns", async () => {
    const ai = new FakeAI([{ fail: "invalid_output" }]);
    const host = await withMisses(ai);
    // The retry has no schema: the model's text, built from the question it carries, in a code
    // fence after a sentence.
    const real = ai.complete.bind(ai);
    ai.complete = (request) => {
      if (ai.calls.length === 0) return real(request);
      ai.calls.push({ path: ai.path, request });
      return { text: `Here is my answer:\n\`\`\`json\n${JSON.stringify((answers as (r: typeof request) => unknown)(request))}\n\`\`\`` };
    };
    const reply = await learnStep(host, {}, stashdb());
    assert.equal(ai.calls.length, 2);
    const [first, retry] = ai.calls;
    const schema = JSON.stringify(first!.request.schema);
    assert.deepEqual(first!.request.schema!.required, ["answers"], "a loose schema: only the top-level key");
    assert.ok(!/enum|oneOf|maximum|additionalProperties/.test(schema), schema);
    assert.ok(first!.request.maxTokens! >= 1024);
    assert.match(first!.request.messages[0]!.content, /"answers": \[\{"search": 0/, "the prompt shows the exact shape");
    assert.equal(retry!.request.schema, undefined, "the retry has no schema");
    assert.deepEqual(retry!.request.messages, first!.request.messages);
    assert.equal(reply.done, true, JSON.stringify(reply));
    assert.match(host.logs.at(-1)!, /asked twice/);
    assert.deepEqual([...(await readLearned(host.kv))].sort(), [
      ["gingr", { kind: "look", field: "hair", value: "Red" }],
      ["stokings", { kind: "tag", name: "Stockings" }],
    ]);
  });

  it("leaves the words pending, not unknown, when the reply is unreadable twice", async () => {
    const ai = new FakeAI([{ fail: "invalid_output" }, { text: "I think stokings means stockings." }, { fail: "invalid_output" }, { fail: "invalid_output" }]);
    const host = await withMisses(ai);
    const first = await learnStep(host, {}, stashdb());
    assert.equal(ai.calls.length, 2);
    assert.equal(first.continueInMs, 2 * PACE_MS, "the retry counts against the pace");
    assert.deepEqual(first.continuation, { calls: 2, rateWaits: 0, learned: 0 });
    let store = await readMisses(host.kv);
    assert.deepEqual(store.misses.map((m) => m.tries), [1, 1], "the searches wait for another try");
    assert.deepEqual(store.unknown, []);
    assert.equal(store.last?.failure, "invalid_output");
    assert.equal(await wordsWanted(host), true, "invalid_output never rests the schedule");

    await learnStep(host, { continuation: first.continuation }, stashdb());
    assert.equal(ai.calls.length, 4);
    store = await readMisses(host.kv);
    assert.equal(store.misses.length, 0, "tried twice, they leave the queue");
    assert.deepEqual(store.unknown, [], "but no word is marked unknown");
    assert.equal(await recordMiss(host, "vixen stokings", ["stokings"], 0), true, "and the next search asks again");
  });

  it("reads near misses that still resolve to one candidate the library has", async () => {
    const ai = new FakeAI([(request) => {
      const q = questionOf(request) as { searches: { search: number; words: string }[] };
      const s = (words: string) => q.searches.find((x) => x.words === words)!.search;
      return {
        answers: [
          { search: String(s("vixen stokings")), words: "STOKINGS", meaning: { Tag: "stockings" } },
          { search: s("gingr scenes"), words: "Gingr", meaning: { hair_color: ["red"] } },
          { search: s("sexy milff"), words: "milff", meaning: { age: { min: "30", max: "45" } } },
          { search: s("sexy milff"), words: "sexy", meaning: "filler" },
        ],
      };
    }]);
    const host = await withMisses(ai);
    await recordMiss(host, "sexy milff", ["sexy", "milff"], 0);
    await learnStep(host, {}, stashdb());
    assert.deepEqual([...(await readLearned(host.kv))].sort(), [
      ["gingr", { kind: "look", field: "hair", value: "Red" }],
      ["milff", { kind: "age", lo: 30, hi: 45 }],
      ["sexy", { kind: "filler" }],
      ["stokings", { kind: "tag", name: "Stockings" }],
    ]);
    assert.equal((await readMisses(host.kv)).misses.length, 0);
  });

  it("rejects garbage: names not on the lists go to unknown, unreadable meanings leave the words pending", async () => {
    const ai = new FakeAI([(request) => {
      const q = questionOf(request) as { searches: { search: number; words: string }[] };
      const s = (words: string) => q.searches.find((x) => x.words === words)!.search;
      return {
        answers: [
          { search: s("vixen stokings"), words: "stokings", meaning: { tag: "Stockingz" } },
          { search: s("gingr scenes"), words: "gingr", meaning: { colour: "red" } },
          { search: s("gingr scenes"), words: "gingr", meaning: "red hair" },
          { search: 9, words: "gingr", meaning: { hair: "Red" } },
          { search: s("gingr scenes"), words: "ginger", meaning: { hair: "Red" } },
          "nonsense",
        ],
      };
    }]);
    const host = await withMisses(ai);
    await learnStep(host, {}, stashdb());
    assert.equal((await readLearned(host.kv)).size, 0);
    const store = await readMisses(host.kv);
    assert.deepEqual(store.unknown.map((u) => u.w), ["stokings"], "a refused name is an answer");
    assert.deepEqual(store.misses.map((m) => [m.q, m.tries]), [["gingr scenes", 1]], "no readable answer: still pending");
  });

  it("counts every retry against the run's calls, and skips the retry when the run has no room", async () => {
    const ai = new FakeAI(Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? { fail: "invalid_output" as const } : { text: '{"answers": []}' })));
    const host = await library(ai);
    for (let i = 0; i < 80; i++) await recordMiss(host, `q${i} word${i}`, [`word${i}`], 0);
    let reply = await learnStep(host, {}, stashdb());
    while (!reply.done) {
      assert.equal(reply.continueInMs, 2 * PACE_MS, "two calls, twice the pause: 15 a minute at most");
      reply = await learnStep(host, { continuation: reply.continuation }, stashdb());
    }
    assert.equal(ai.calls.length, MAX_CALLS_PER_RUN);

    const last = new FakeAI([{ fail: "invalid_output" }, { text: '{"answers": []}' }]);
    const other = await library(last);
    await recordMiss(other, "q word", ["word"], 0);
    const one = await learnStep(other, { continuation: { calls: MAX_CALLS_PER_RUN - 1 } }, stashdb());
    assert.equal(last.calls.length, 1, "no retry past the run's calls");
    assert.equal(one.done, true);
  });

  it("makes at most one model call per job call and a bounded number per run", async () => {
    const ai = new FakeAI(Array.from({ length: 20 }, () => ({ json: { answers: [] } })));
    const host = await library(ai);
    for (let i = 0; i < 80; i++) await recordMiss(host, `q${i} word${i}`, [`word${i}`], 0);
    let reply = await learnStep(host, {}, stashdb());
    let calls = 1;
    while (!reply.done) {
      assert.equal(ai.calls.length, calls);
      assert.ok(reply.continueInMs! >= 3000, "paced under Ether's 20 calls a minute");
      reply = await learnStep(host, { continuation: reply.continuation }, stashdb());
      calls++;
    }
    assert.equal(ai.calls.length, MAX_CALLS_PER_RUN);
    // A run that learned no word: every count is 0, and the run is one line in the log.
    assert.equal(reply.progress, "Nothing new.");
    assert.equal(host.logs.length, 1, "one log line a job run, however many calls it took");
    assert.match(host.logs[0]!, /^info: Search words: Asked about \d+ searches; learned 0 new words\. \d+ searches wait\.$/);
  });

  it("says 'Nothing new.' when no search waits to be learned from", async () => {
    const host = await library(new FakeAI([]));
    assert.deepEqual(await learnStep(host, {}, stashdb()), { done: true, progress: "Nothing new." });
    assert.deepEqual(host.logs, ["info: Search words: No searches to learn from."]);
  });

  it("does nothing without `ai` (an older Ether)", async () => {
    const host = await library();
    host.kv.put(MISSES_KEY, JSON.stringify({ v: 1, misses: [{ q: "a b", left: ["b"], n: 1, at: 1, results: 0 }], unknown: [] }));
    assert.equal(await wordsWanted(host), false);
    const reply = await learnStep(host, {}, stashdb());
    assert.equal(reply.done, true);
  });
});

describe("routes", () => {
  // A poor StashFlow search may ask (`inline-words.test.ts`); this one, without a StashDB to read
  // names from, is not read by the rules at all, so nothing here asks.
  it("no adapter request, view or health call reaches the model", async () => {
    const ai = new FakeAI([{ json: { answers: [] } }]);
    const host = await library(ai);
    for (const path of ["/ether/v1/frontend/stash/graphql", "/ether/view/status", "/ether/health"]) {
      ai.path = path;
      const body = path.endsWith("graphql") ? { operationName: "FindScenes", variables: { filter: { q: "vixen stokings" } } } : {};
      const r = await handle({ method: path.endsWith("graphql") ? "POST" : "GET", path, body, headers: { "X-Ether-Viewer": "7" } }, host);
      assert.equal(r.status, 200, path);
    }
    assert.equal(ai.calls.length, 0);
  });

  it("serves no Search words page or its forget and learn-now actions; Learned words is wanted once a search waits", async () => {
    const host = await library(new FakeAI());
    for (const path of ["/ether/view/words", "/ether/action/words-forget", "/ether/action/words-learn"]) {
      const r = await handle({ method: path.includes("action") ? "POST" : "GET", path, body: { params: {} } }, host);
      assert.notEqual(r.status, 200, path);
    }
    assert.equal(await wordsWanted(host), false);
    await recordMiss(host, "vixen stokings", ["stokings"], 0);
    assert.equal(await wordsWanted(host), true);
  });

  it("forgets learned words and waiting searches on the owner's button", async () => {
    const host = await library(new FakeAI([answers]));
    await recordMiss(host, "vixen stokings", ["stokings"], 0);
    await recordMiss(host, "gingr scenes", ["gingr"], 0);
    setLearnBatchForTests(6); // one scripted answer for both searches
    try {
      await learnStep(host, {}, stashdb());
    } finally {
      setLearnBatchForTests();
    }
    assert.equal((await readLearnedEntries(host.kv)).length, 2);
    const r = await handle({ method: "POST", path: "/ether/action/words-clear", body: { params: {} } }, host);
    assert.match((r.body as unknown as { toast: { text: string } }).toast.text, /Forgot 2 learned words/);
    assert.equal((await readLearnedEntries(host.kv)).length, 0);
  });
});

describe("learned words look after themselves", () => {
  const DAY = 86_400_000;
  /** Two words learned at `at`, not used yet. */
  const learnTwo = (host: MemoryHost, at: number) =>
    host.kv.put(LEARNED_KEY, JSON.stringify({ version: LEARN_VERSION, entries: [
      { phrase: "stokings", meaning: { kind: "tag", name: "Stockings" }, at, from: "vixen stokings" },
      { phrase: "redhed", meaning: { kind: "look", field: "hair", value: "Red" }, at, from: "redhed" },
    ] }));
  const phrases = async (host: MemoryHost) => (await readLearnedEntries(host.kv)).map((e) => e.phrase);

  it("forgets a word no search used for 30 days; a search using it starts its 30 days again", async () => {
    mock.timers.enable({ apis: ["Date"], now: T0 });
    try {
      const host = await library(new FakeAI());
      learnTwo(host, T0);
      mock.timers.tick(20 * DAY);
      assert.deepEqual(await search(host, "vixen stokings"), ["Red dress", "Red room"], "read with the learned word");
      mock.timers.tick(15 * DAY);
      assert.deepEqual(await phrases(host), ["stokings"], "35 days unused: redhed is forgotten; stokings was used 15 days ago");
      assert.deepEqual(await search(host, "vixen stokings"), ["Red dress", "Red room"]);
      mock.timers.tick(29 * DAY);
      assert.deepEqual(await phrases(host), ["stokings"]);
      mock.timers.tick(2 * DAY);
      assert.deepEqual(await phrases(host), [], "31 days unused");
      assert.equal(await recordMiss(host, "vixen stokings", ["stokings"], 0), true, "its words are asked about again at their next search");
    } finally {
      mock.timers.reset();
    }
  });

  it("writes a word's last use at most once a day", async () => {
    mock.timers.enable({ apis: ["Date"], now: T0 });
    try {
      const host = await library(new FakeAI());
      learnTwo(host, T0);
      let writes = 0;
      const put = host.kv.put.bind(host.kv);
      host.kv.put = ((key: string, value: string) => {
        if (key === LEARNED_KEY) writes++;
        return put(key, value);
      }) as typeof host.kv.put;
      mock.timers.tick(DAY);
      for (let i = 0; i < 3; i++) await search(host, "vixen stokings");
      assert.equal(writes, 1, "the first search of the day");
      mock.timers.tick(DAY / 2);
      await search(host, "vixen stokings");
      assert.equal(writes, 1, "still within the day");
      mock.timers.tick(DAY);
      await search(host, "vixen stokings");
      assert.equal(writes, 2, "a new day");
    } finally {
      mock.timers.reset();
    }
  });
});

describe("a Studio or Performer only for words that spell it", () => {
  type Question = { lists: Record<string, string[]> };
  async function ask(word: string, answer: Record<string, unknown>) {
    const ai = new FakeAI([(request) => ({ answers: [{ search: 0, words: word, ...answer }], lists: (questionOf(request) as Question).lists })]);
    const host = await library(ai);
    await recordMiss(host, word, [word], 0);
    await learnStep(host, {}, stashdb());
    return { ai, host, learned: await readLearnedEntries(host.kv), unknown: (await readMisses(host.kv)).unknown.map((u) => u.w) };
  }
  const lists = (ai: FakeAI) => (questionOf(ai.calls[0]!.request) as Question).lists;

  it("offers the close Tag beside the Studio a word only starts, says to prefer it, and learns the Tag", async () => {
    const { ai, learned } = await ask("petit", { meaning: { tag: "Petite" } });
    assert.ok(lists(ai).tags!.includes("Petite"), "the library's Tag close to the word is offered");
    assert.ok(lists(ai).studios!.includes("Petited"));
    assert.match(ai.calls[0]!.request.messages[0]!.content, /tag or a look .* before a studio or performer/);
    assert.deepEqual(learned.map((e) => [e.phrase, e.meaning]), [["petit", { kind: "tag", name: "Petite" }]]);
  });

  it("refuses the Studio a word only starts while a close Tag is on offer, even when the model is sure", async () => {
    for (const answer of [{ meaning: { studio: "Petited" } }, { meaning: { studio: "Petited" }, sure: true }]) {
      const { learned, unknown } = await ask("petit", answer);
      assert.deepEqual(learned, [], JSON.stringify(answer));
      assert.deepEqual(unknown, ["petit"], "a refused name is an answer");
    }
  });

  it("refuses a loose Studio with no close Tag unless the model is sure, and keeps a sure one on re-read", async () => {
    assert.deepEqual((await ask("brazz", { meaning: { studio: "Brazzers" } })).learned, []);
    const { learned } = await ask("brazz", { meaning: { studio: "Brazzers" }, sure: true });
    assert.deepEqual(learned.map((e) => [e.phrase, e.meaning, e.sure]), [["brazz", { kind: "studio", name: "Brazzers", field: "network" }, true]]);
  });

  it("still takes a Studio misspelt by a letter", async () => {
    const { learned } = await ask("vixn", { meaning: { studio: "Vixen" } });
    assert.deepEqual(learned.map((e) => [e.phrase, e.meaning]), [["vixn", { kind: "studio", name: "Vixen", field: "studio" }]]);
  });

  it("drops a stored entry that fails the rule on read, and keeps the good ones", async () => {
    const host = await library();
    const at = Date.now();
    const entry = (phrase: string, meaning: Record<string, unknown>) => ({ phrase, meaning, at, from: phrase });
    host.kv.put(LEARNED_KEY, JSON.stringify({ version: LEARN_VERSION, entries: [
      entry("stokings", { kind: "tag", name: "Stockings" }),
      entry("petit", { kind: "studio", name: "Petited", field: "studio" }),
      entry("vixn", { kind: "studio", name: "Vixen", field: "studio" }),
      entry("rileyreid", { kind: "performer", name: "Riley Reid" }),
    ] }));
    assert.deepEqual([...(await readLearned(host.kv)).keys()], ["stokings", "vixn", "rileyreid"]);
    assert.deepEqual(await search(host, "petit"), [], "no longer narrowed to the Studio");
  });

  it("spells a name: itself, spaces aside, or one letter off for four letters or more", () => {
    assert.ok(spellsName("vixn", "Vixen"));
    assert.ok(spellsName("riley reid", "Riley Reid"));
    assert.ok(spellsName("brazzersexxtra", "Brazzers Exxtra"));
    assert.equal(spellsName("petit", "Petited"), false);
    assert.equal(spellsName("riley", "Riley Reid"), false);
    assert.equal(spellsName("vxn", "Vixen"), false);
  });
});

describe("candidate names", () => {
  it("are close to a misspelt or inflected word", () => {
    assert.ok(similarity("stokings", "stockings") > 0);
    assert.ok(similarity("milfs", "milf") > 0);
    assert.ok(similarity("redheaded", "redhead") > 0);
    assert.equal(similarity("cat", "anal sex"), 0);
  });

  it("resolve a model's near miss to one candidate, never a guess", () => {
    const pool = ["Anal Sex", "Stockings", "Brunette", "Rosé", "Lily", "LILY"];
    assert.equal(resolveName("Stockings", pool), "Stockings");
    assert.equal(resolveName(" anal sex ", pool), "Anal Sex");
    assert.equal(resolveName("rose", pool), "Rosé");
    assert.equal(resolveName("lily", pool), null, "two candidates fold the same");
    assert.equal(resolveName("Stocking", pool), null, "a different word is not a near miss");
    assert.equal(resolveName(3, pool), null);
    assert.equal(resolveName("", pool), null);
  });
});
