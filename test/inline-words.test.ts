// A poor StashFlow search asks the owner's model at once (`src/words/inline.ts`; Ether v0.3.18,
// `permissions.ai: "complete+search"`, #702): this search uses what it said; a failure answers as
// before and leaves the search to the learning job; nothing else ever asks.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ITEM_SHAPE, sceneToItem } from "../src/catalogue/item.ts";
import { STATE_KEY } from "../src/catalogue/job.ts";
import { readState } from "../src/catalogue/state.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { MODEL_CALLS_KEPT_PER_MINUTE, ModelLedger, SEARCH_CALLER, SEARCH_CALLS_KEPT_PER_MINUTE } from "../src/model-ledger.ts";
import { countRecords } from "../src/stash/counts.ts";
import { answer } from "../src/stash/graphql.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeAI, questionOf, type Scripted } from "../src/testing/fake-ai.ts";
import { FakeStashDB, T0 } from "../src/testing/fake-stashdb.ts";
import { facetFilter, MemoryHost } from "../src/testing/memory-host.ts";
import { INLINE_BUDGET_MS, learnInline, REFUSAL_HOLD_MS, RETRY_MIN_MS } from "../src/words/inline.ts";
import { readLearned, readMisses } from "../src/words/learned.ts";

let n = 0;
function scene(title: string, performers: string[], tags: string[], studio: string | null): StashScene {
  const s = FakeStashDB.scene(++n, T0 - n * 60_000);
  s.title = title;
  s.release_date = "2023-01-01";
  s.performers = performers.map((name) => ({
    as: null,
    performer: { id: `p-${name}`, name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } as StashScene["performers"][number]["performer"],
  }));
  s.tags = tags.map((name) => ({ id: `t-${name}`, name }));
  s.studio = studio ? { id: `st-${studio}`, name: studio, parent: null } : null;
  return s;
}

const scenes = [
  scene("Pool day", ["Riley Reid"], ["Lesbian"], "Brazzers"),
  scene("Night in", ["Riley Reid"], ["Lesbian"], "Blacked"),
  scene("Red dress", ["Ruby Fox"], ["Stockings"], "Vixen"),
  scene("Red room", ["Amber Glow"], ["Stockings"], "Vixen"),
  scene("Blue room", ["Amber Glow"], ["Lesbian"], "Vixen"),
  ...Array.from({ length: 10 }, (_, i) => scene(`Beach day ${i + 1}`, ["Sandy Shore"], ["Outdoors"], "Private")),
];
const items = scenes.map((s) => sceneToItem(s, true));
const stashdb = () => Object.assign(new FakeStashDB(), { scenes });

const values = (item: KindItemInput, field: string): string[] => {
  if (field === "released") return item.released ? [String(item.released)] : [];
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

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
async function findScenes(host: MemoryHost, filter: Record<string, unknown>, operationName = "FindScenes") {
  const r = (await answer(host, { operationName, variables: { filter: { per_page: 50, ...filter } } }, { stashdb: stashdb(), viewer: "7" })) as Result;
  assert.equal(r.errors, undefined, JSON.stringify(r.errors));
  return (r.data!.findScenes.scenes as { title: string }[]).map((s) => s.title).sort();
}
const search = (host: MemoryHost, q: string) => findScenes(host, { q });

const GRAPHQL = "/ether/v1/frontend/stash/graphql";
/** "stokings" is the Tag Stockings. */
const stockings: Scripted = (request) => {
  const q = questionOf(request) as { searches: { search: number; words: string }[] };
  assert.equal(q.searches.length, 1, "one search per question");
  return { answers: [{ search: 0, words: "stokings", meaning: { tag: "Stockings" } }] };
};
async function asking(script: Scripted[] = [stockings]) {
  const ai = new FakeAI(script);
  ai.path = GRAPHQL;
  return { ai, host: await library(ai) };
}


describe("a poor search asks the model at once", () => {
  it("answers this search with what the model said, stores it, and asks nothing the next time", async () => {
    const { ai, host } = await asking();
    assert.deepEqual(await search(host, "vixen stokings"), ["Red dress", "Red room"], "the learned Tag filters this very search");
    assert.equal(ai.calls.length, 1);
    const { request } = ai.calls[0]!;
    assert.equal(request.searchQuery, "vixen stokings", "Ether needs the search to allow and cache the call");
    assert.equal(request.maxTokens, 4096);
    assert.ok(request.timeoutMs! <= INLINE_BUDGET_MS && request.timeoutMs! > 0, String(request.timeoutMs));
    assert.deepEqual([...(await readLearned(host.kv))], [["stokings", { kind: "tag", name: "Stockings" }]]);
    assert.deepEqual((await readMisses(host.kv)).misses, [], "nothing is left for the learning job");
    assert.deepEqual(await search(host, "vixen stokings"), ["Red dress", "Red room"]);
    assert.equal(ai.calls.length, 1, "learned words are read, not asked again");
  });

  for (const fail of ["timeout", "rate_limited", "unavailable", "invalid_input"] as const) {
    it(`on ${fail}, answers as before and records the miss for the learning job`, async () => {
      const { ai, host } = await asking([{ fail } as Scripted]);
      assert.deepEqual(await search(host, "vixen stokings"), []);
      assert.equal(ai.calls.length, 1);
      assert.equal((await readLearned(host.kv)).size, 0);
      assert.deepEqual((await readMisses(host.kv)).misses.map((m) => m.q), ["vixen stokings"]);
    });
  }

  it("does not make the viewer wait again for a search it just could not answer", async () => {
    const { ai, host } = await asking([{ fail: "timeout" } as Scripted, { fail: "timeout" } as Scripted]);
    assert.deepEqual(await search(host, "vixen stokings"), []);
    assert.deepEqual(await search(host, "vixen stokings"), []);
    assert.equal(ai.calls.length, 1, "asked once; the second search answers at once and the job keeps it");
  });

  it("when the owner revoked it (forbidden), answers as before, records the miss and stops asking for an hour", async () => {
    const { ai, host } = await asking();
    ai.searchGranted = false;
    assert.deepEqual(await search(host, "vixen stokings"), []);
    assert.deepEqual(await search(host, "gingr"), []);
    assert.equal(ai.calls.length, 1);
    assert.deepEqual((await readMisses(host.kv)).misses.map((m) => m.q).sort(), ["gingr", "vixen stokings"]);
    const ledger = new ModelLedger(host.kv);
    assert.equal(await ledger.room(Date.now(), "words"), MODEL_CALLS_KEPT_PER_MINUTE - 0, "the learning job is not held");
    assert.equal(await ledger.room(Date.now() + REFUSAL_HOLD_MS - 60_000, SEARCH_CALLER), 0);
  });

  it("an adapter call without searchQuery, or on another path, is refused (the fake keeps Ether's rule)", () => {
    const ai = new FakeAI([{ json: {} }, { json: {} }]);
    ai.path = GRAPHQL;
    assert.throws(() => ai.complete({ messages: [{ role: "user", content: "x" }] }), /searchQuery/);
    ai.path = "/ether/v1/frontend/stash/scene/1/stream";
    assert.throws(() => ai.complete({ messages: [{ role: "user", content: "x" }], searchQuery: "x" }), /client request path/);
  });

  it("does not ask when the search went well, left no words, is past page 1, is Kodi's, or Ether has no model", async () => {
    const { ai, host } = await asking();
    assert.equal((await search(host, "beach")).length, 10, "ten Scenes: a good search");
    assert.deepEqual(await search(host, "riley reid"), ["Night in", "Pool day"], "every word read");
    assert.deepEqual(await findScenes(host, { q: "vixen stokings", page: 2 }), []);
    assert.deepEqual(await findScenes(host, { q: "vixen stokings" }, "findScenes"), [], "Kodi's add-on");
    assert.equal(ai.calls.length, 0);
    assert.deepEqual((await readMisses(host.kv)).misses, [], "page 2 and Kodi record nothing either");
    const bare = await library();
    assert.deepEqual(await search(bare, "vixen stokings"), []);
    assert.deepEqual(bare.kv.list("words/"), []);
  });

  it("never asks on other operations", async () => {
    const { ai, host } = await asking();
    for (const operationName of ["FindPerformers", "FindStudios", "FindTags"]) {
      await answer(host, { operationName, variables: { filter: { q: "stokings" } } }, { stashdb: stashdb(), viewer: "7" });
    }
    assert.equal(ai.calls.length, 0);
  });

  it("counts its calls apart from the learning job's, and waits when its own share is used", async () => {
    const { ai, host } = await asking();
    await new ModelLedger(host.kv).record(Date.now(), "words", MODEL_CALLS_KEPT_PER_MINUTE);
    assert.deepEqual(await search(host, "vixen stokings"), ["Red dress", "Red room"], "the job's full minute does not stop a search");
    assert.equal(ai.calls.length, 1);
    const ledger = new ModelLedger(host.kv);
    assert.equal(await ledger.room(Date.now(), "words"), 0);
    assert.equal(await ledger.room(Date.now(), SEARCH_CALLER), SEARCH_CALLS_KEPT_PER_MINUTE - 1);

    const other = await asking();
    await new ModelLedger(other.host.kv).record(Date.now(), SEARCH_CALLER, SEARCH_CALLS_KEPT_PER_MINUTE);
    assert.deepEqual(await search(other.host, "vixen stokings"), []);
    assert.equal(other.ai.calls.length, 0, "searches' share used: not asked");
    assert.deepEqual((await readMisses(other.host.kv)).misses.map((m) => m.q), ["vixen stokings"]);
    assert.equal(await new ModelLedger(other.host.kv).room(Date.now(), "words"), MODEL_CALLS_KEPT_PER_MINUTE, "and the job's room is untouched");
  });

  it("rate_limited on a search holds only searches, for the minute", async () => {
    const { host } = await asking([{ fail: "rate_limited" }]);
    await search(host, "vixen stokings");
    const ledger = new ModelLedger(host.kv);
    assert.equal(await ledger.room(Date.now(), SEARCH_CALLER), 0);
    assert.ok((await ledger.room(Date.now(), "words")) > 0);
    assert.ok((await ledger.room(Date.now() + 61_000, SEARCH_CALLER)) > 0);
  });

  it("retries without a schema only while the budget lasts", async () => {
    // Time enough: the retry is asked, with the search.
    const answerText = JSON.stringify({ answers: [{ search: 0, words: "stokings", meaning: { tag: "Stockings" } }] });
    const { ai, host } = await asking([{ fail: "invalid_output" }, { text: answerText }]);
    assert.deepEqual(await search(host, "vixen stokings"), ["Red dress", "Red room"]);
    assert.equal(ai.calls.length, 2);
    assert.equal(ai.calls[1]!.request.schema, undefined);
    assert.equal(ai.calls[1]!.request.searchQuery, "vixen stokings");

    // The first call took most of the budget: no retry.
    const slow = await asking([{ fail: "invalid_output" }, { text: answerText }]);
    let t = 1_000_000;
    const real = slow.ai.complete.bind(slow.ai);
    slow.ai.complete = (request) => {
      t += INLINE_BUDGET_MS - RETRY_MIN_MS + 1;
      return real(request);
    };
    const out = await learnInline(slow.host, "vixen stokings", ["stokings"], 0, { db: stashdb(), now: () => t });
    assert.deepEqual(out, { asked: true, learned: 0, failure: "invalid_output" });
    assert.equal(slow.ai.calls.length, 1);
  });

  it("asks nothing when the answer is due too soon, and waits no longer than that", async () => {
    const t = 1_000_000;
    const late = await asking([{ text: "{}" }]);
    assert.deepEqual(await learnInline(late.host, "vixen stokings", ["stokings"], 0, { db: stashdb(), now: () => t, answerBy: t + RETRY_MIN_MS - 1 }), { asked: false, learned: 0 });
    assert.equal(late.ai.calls.length, 0);
    const soon = await asking([{ text: "{}" }]);
    await learnInline(soon.host, "vixen stokings", ["stokings"], 0, { db: stashdb(), now: () => t, answerBy: t + 5_000 });
    assert.equal(soon.ai.calls[0]!.request.timeoutMs, 5_000);
  });
});

describe("spelling and repeated searches (2026-11-22)", () => {
  it("counts two swapped letters as one edit", async () => {
    const { distance, similarity } = await import("../src/words/vocab.ts");
    assert.equal(distance("lesbain", "lesbian", 1), 1);
    assert.ok(similarity("lesbain", "lesbian") > 0, "Lesbian is offered for lesbain");
    assert.equal(distance("abc", "abc", 1), 0);
    assert.equal(distance("kitten", "sitting", 3), 3);
  });
});
