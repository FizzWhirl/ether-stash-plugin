// The language-model tie-breaker on Play's path (plan §5.4, `src/playback/pack-ai.ts`): the prepare
// job asks the owner's model which file of a pack is the Scene only when the in-pack rule ties or
// finds nothing, as a job call of its own, within the pack window and the plugin's model calls a
// minute; it plays a pick only at high confidence and after `checkPick`, and remembers the answer
// per Scene and pack. On the memory host's fake sources and the fake model (`testing/fake-ai.ts`).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import { AI_EVAL_CALLER } from "../src/eval/ai-tiebreak.ts";
import { checkPick } from "../src/matching/tiebreak.ts";
import { MODEL_CALLS_KEPT_PER_MINUTE, ModelLedger, modelFailureCode } from "../src/model-ledger.ts";
import { AnswerMemory, ASK_WINDOW_MS, MAX_ASKS_PER_RUN, TIEBREAK_CALLER } from "../src/playback/pack-ai.ts";
import { PACK_WINDOW_MS } from "../src/playback/pack-leads.ts";
import { PackStore } from "../src/playback/pack-store.ts";
import { ruleChoice } from "../src/playback/pack-rule.ts";
import { PackIndex, spanOf } from "../src/playback/pack-index.ts";
import { releaseKey } from "../src/playback/search.ts";
import { resolve, type PrepareStep } from "../src/playback/resolve.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { factsFromItem, keptKeyOf } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeAI, type AIRequest, type Scripted } from "../src/testing/fake-ai.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const json = async (path: string) => JSON.parse(await readFile(new URL(`./fixtures/${path}`, import.meta.url), "utf8"));
const realScene = ((await json("stashdb-2026-11-19/query-scenes-page.json")).data.queryScenes.scenes as StashScene[])[0]!;
const item = sceneToItem(
  {
    ...realScene,
    id: "c1000000-0000-4000-8000-000000000001",
    title: "Come Over And Open My Ass",
    release_date: "2020-04-02",
    code: null,
    studio: { id: "s1", name: "Analized", parent: null },
    performers: [{ as: null, performer: { id: "p1", name: "Kate Kennedy", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
  },
  false,
);
const facts = factsFromItem(item);

const T = 1_800_000_000_000;
const hashOf = (n: number) => n.toString(16).padStart(40, "a");
const PACK = hashOf(1);
const file = (index: number, name: string, size = 1e9 - index): ReleaseFile => ({ index, path: `Kate Kennedy Mega Pack/${name}`, size });

/** The rule is sure: one file has the date, Studio and title. */
const SURE = [file(0, "Analized.21.04.12.Kate.Kennedy.All.Natural.Anal.Loving.Whore.1080p.mp4"), file(1, "Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4")];
/** The rule ties: two names, the same Scene's facts; only the size sets them apart (the 1080p is larger). */
const TIED = [file(0, "Analized.21.04.12.Kate.Kennedy.All.Natural.Anal.Loving.Whore.1080p.mp4"), file(1, "Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4", 2e9), file(2, "Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.720p.mp4", 1e9)];
/** The rule finds nothing: a site rip's name without `and`, which still carries the title. */
const MISSED = [file(0, "Analized.21.04.12.Kate.Kennedy.All.Natural.Anal.Loving.Whore.1080p.mp4"), file(1, "katekennedy_comeoveropenmyass.mp4")];

/** A host whose indexers find `packs` (each with its files) for "Kate Kennedy pack", all cached, and a model answering `script`. */
function setup(packs: ReleaseFile[][], script: Scripted[] = []) {
  const calls: Array<Record<string, unknown>> = [];
  const results = packs.map((_, i) => ({ title: `Kate Kennedy Mega Pack ${i + 1}`, seeders: 5, indexer: "x", infoHash: hashOf(i + 1), size: 9e10 - i }));
  const host = new MemoryHost({
    sources: {
      search: (query) => (query === "Kate Kennedy pack" ? results : []),
      cached: results.map((r) => r.infoHash),
      torrentFiles: Object.fromEntries(packs.map((files, i) => [hashOf(i + 1), files])),
      calls,
    },
  });
  const ai = new FakeAI(script);
  ai.path = "/ether/job/prepare";
  host.ai = ai;
  return { host, ai, listings: () => calls.filter((c) => c.kind === "release_files").length };
}

/** The number the question shows for the file whose name contains `part`. */
function numberOf(request: AIRequest, part: string): number {
  const user = request.messages.find((m) => m.role === "user")!.content;
  const line = user.split("\n").find((l) => /^\d+: /.test(l) && l.includes(part));
  assert.ok(line, `the question lists ${part}`);
  return Number(line.split(":")[0]);
}
const picks = (part: string, confidence = "high"): Scripted => (request) => ({ file: numberOf(request, part), confidence, reason: "the date and the title" });
const none: Scripted = { json: { file: -1, confidence: "high", reason: "no file is this Scene" } };

/** Call the prepare job as Ether does until it is done; `step` is the time between calls. */
async function runJob(host: MemoryHost, start: number, step?: (i: number) => number): Promise<PrepareStep[]> {
  const steps: PrepareStep[] = [];
  let now = start;
  for (let i = 0; i < 60; i++) {
    const answer = await prepare(host, { item }, now);
    steps.push(answer);
    if (answer.done) return steps;
    now += step ? step(i) : (answer.continueInMs ?? 1000);
  }
  throw new Error("the job never finished");
}

const kept = async (host: MemoryHost) => (await new ReleaseStore(host).get(item.id))?.releases[0];
const remembered = (host: MemoryHost, pack = PACK) => new AnswerMemory(host).get(item.id, keptKeyOf({ infoHash: pack }));

describe("the language model inside packs, on Play's path", () => {
  it("the scenarios are what they say: sure, tied, missed, and a pick the checks refuse", () => {
    assert.equal(ruleChoice(facts, SURE).tied.length, 0);
    assert.equal(ruleChoice(facts, SURE).best?.index, 1);
    assert.deepEqual(ruleChoice(facts, TIED).tied.map((f) => f.index), [1, 2]);
    assert.equal(ruleChoice(facts, TIED).best?.index, 1, "the rule alone takes the larger file");
    assert.equal(ruleChoice(facts, MISSED).best, null);
    assert.deepEqual(checkPick(facts, MISSED[1]!, MISSED), { ok: true });
    assert.equal(checkPick(facts, MISSED[0]!, MISSED).ok, false);
  });

  it("never asks when the rule is sure", async () => {
    const { host, ai } = setup([SURE]);
    const steps = await runJob(host, T);
    assert.equal(ai.calls.length, 0);
    assert.equal((await kept(host))?.fileIndex, 1);
    assert.doesNotMatch(steps.at(-1)!.progress, /language model/);
  });

  it("asks among the tied files, in a job call of its own, and Play gets the model's pick", async () => {
    const { host, ai } = setup([TIED], [picks("720p")]);
    const steps = await runJob(host, T);
    assert.equal(ai.calls.length, 1);
    const question = ai.calls[0]!.request.messages[1]!.content;
    assert.match(question, /720p/);
    assert.doesNotMatch(question, /All\.Natural/, "only the tied files are shown");
    assert.ok(ai.calls[0]!.request.timeoutMs! <= PACK_WINDOW_MS);
    assert.equal(ai.calls[0]!.request.maxTokens, 4096);
    // The call that found the tie ended without asking; the next asked and found it.
    const asking = steps.findIndex((s) => /asking the language model/i.test(s.progress));
    assert.ok(asking >= 0 && !steps[asking]!.done);
    assert.match(host.logs.at(-1)!, /The language model chose "Analized\.20\.04\.02\.Kate\.Kennedy\.Come\.Over\.And\.Open\.My\.Ass\.720p\.mp4" among 2 files in a pack\./);
    assert.ok(Buffer.byteLength(steps.at(-1)!.progress) <= 1024);
    const answer = (await resolve(host, { item }, T + 60_000)) as { sources: { release: Record<string, unknown> }[] };
    assert.equal(answer.sources[0]!.release.infoHash, PACK);
    assert.equal(answer.sources[0]!.release.fileIndex, 2);
  });

  it("asks with the pack's shortlist when the rule finds nothing, and plays a pick that passes the checks", async () => {
    const { host, ai } = setup([MISSED], [picks("comeoveropenmyass")]);
    const steps = await runJob(host, T);
    assert.equal(ai.calls.length, 1);
    assert.match(ai.calls[0]!.request.messages[1]!.content, /All\.Natural/, "every video of a short pack is shown");
    assert.equal((await kept(host))?.fileIndex, 1);
    assert.match(host.logs.at(-1)!, /inside a pack.*The language model chose "katekennedy_comeoveropenmyass\.mp4" among 2 files/);
  });

  it("shows the model the Pack's name with the Scene", async () => {
    const { host, ai } = setup([MISSED], [picks("comeoveropenmyass")]);
    await runJob(host, T);
    assert.match(ai.calls[0]!.request.messages[1]!.content, /\nPack: Kate Kennedy Mega Pack 1\n/);
  });

  it("does not play a pick the checks refuse, and remembers the pack as none", async () => {
    const { host, ai } = setup([MISSED], [picks("All.Natural")]);
    const steps = await runJob(host, T);
    assert.equal(ai.calls.length, 1);
    assert.equal(await kept(host), undefined);
    assert.match(host.logs.at(-1)!, /No matching release.*Asked the language model about 1 pack: 1 said none or not sure\./);
    assert.equal(await remembered(host), "none");
  });

  it("does not play a pick the model is not sure of", async () => {
    const { host } = setup([MISSED], [picks("comeoveropenmyass", "medium")]);
    await runJob(host, T);
    assert.equal(await kept(host), undefined);
  });

  it("behaves as without a model when the model fails or says none: the rule's pick on a tie, nothing on a miss", async () => {
    for (const fail of ["timeout", "unavailable", "invalid_output"] as const) {
      const tie = setup([TIED], [{ fail }, { fail }]);
      await runJob(tie.host, T);
      assert.equal((await kept(tie.host))?.fileIndex, 1, `${fail}: the larger file, as the rule has it`);
      assert.equal(await remembered(tie.host), undefined, `${fail}: a failure is not an answer`);
      const miss = setup([MISSED], [{ fail }, { fail }]);
      const steps = await runJob(miss.host, T);
      assert.equal(await kept(miss.host), undefined);
      assert.match(miss.host.logs.at(-1)!, new RegExp(`No matching release.*1 without an answer \\(${fail}\\)`), "the job says why");
    }
    const said = setup([TIED], [none]);
    await runJob(said.host, T);
    assert.equal((await kept(said.host))?.fileIndex, 1);
    assert.equal(await remembered(said.host), "none");
  });

  it("names a provider out of credit as such (live 2026-11-30: `402 Payment Required: Insufficient Balance`)", () => {
    assert.equal(modelFailureCode(new Error("llm chat: 402 Payment Required: Insufficient Balance (request_id: x)")), "payment_required");
  });

  it("reads a schema-less retry after invalid_output", async () => {
    const { host, ai } = setup([TIED], [{ fail: "invalid_output" }, { text: '```json\n{"file": 1, "confidence": "High", "reason": "720p"}\n```' }]);
    await runJob(host, T);
    assert.equal(ai.calls.length, 2);
    assert.equal(ai.calls[1]!.request.schema, undefined);
    assert.equal((await kept(host))?.fileIndex, 2);
  });

  it("behaves exactly as before on an Ether without a model", async () => {
    const { host } = setup([TIED]);
    host.ai = undefined;
    const steps = await runJob(host, T);
    assert.equal(steps.length, 1, "one call, as before");
    assert.equal((await kept(host))?.fileIndex, 1);
  });

  it("reuses a remembered answer at a later Play, without asking again", async () => {
    const { host, ai } = setup([TIED], [picks("720p")]);
    await runJob(host, T);
    assert.equal(ai.calls.length, 1);
    await new ReleaseStore(host).update(item.id, () => ({ releases: [], checkedAt: 0 }));
    const steps = await runJob(host, T + 2 * 60 * 60 * 1000);
    assert.equal(ai.calls.length, 1, "asked once per Scene and pack");
    assert.equal(steps.length, 1, "no call waits for the model");
    assert.equal((await kept(host))?.fileIndex, 2);

    const miss = setup([MISSED], [none]);
    await runJob(miss.host, T);
    await new ReleaseStore(miss.host).update(item.id, () => ({ releases: [], checkedAt: 0 }));
    await runJob(miss.host, T + 2 * 60 * 60 * 1000);
    assert.equal(miss.ai.calls.length, 1, "a remembered none is not asked again");
  });

  it(`asks at most ${MAX_ASKS_PER_RUN} questions a run`, async () => {
    const packs = Array.from({ length: 6 }, () => MISSED);
    const { host, ai, listings } = setup(packs, Array.from({ length: 10 }, () => none));
    const steps = await runJob(host, T);
    assert.equal(ai.calls.length, MAX_ASKS_PER_RUN);
    assert.equal(listings(), 6, "the other packs are still looked inside");
    assert.match(host.logs.at(-1)!, /Asked the language model about 3 packs: 3 said none or not sure\./);
  });

  it("still asks just after Play's pack window (2026-11-22), so a second press finds the answer", async () => {
    const { host, ai } = setup([TIED], [picks("720p")]);
    // The call after the one that found the tie comes after the pack window, inside the ask window.
    await runJob(host, T, () => PACK_WINDOW_MS + 1000);
    assert.equal(ai.calls.length, 1);
    assert.equal((await kept(host))?.fileIndex, 2, "the model's pick");
  });

  it("starts no question once its own longer window is over", async () => {
    const { host, ai } = setup([TIED], [picks("720p")]);
    await runJob(host, T, () => ASK_WINDOW_MS + 1000);
    assert.equal(ai.calls.length, 0);
    assert.equal((await kept(host))?.fileIndex, 1, "the rule's pick, as before");
  });

  it("keeps within the plugin's model calls a minute, and stays off the model after rate_limited", async () => {
    const busy = setup([TIED], [picks("720p")]);
    await new ModelLedger(busy.host.kv).record(T, AI_EVAL_CALLER, MODEL_CALLS_KEPT_PER_MINUTE);
    await runJob(busy.host, T);
    assert.equal(busy.ai.calls.length, 0);
    assert.equal((await kept(busy.host))?.fileIndex, 1);

    const limited = setup([TIED], [{ fail: "rate_limited" }]);
    await runJob(limited.host, T);
    assert.equal(limited.ai.calls.length, 1);
    assert.equal((await kept(limited.host))?.fileIndex, 1);
    assert.equal(await new ModelLedger(limited.host.kv).room(T + 2000, TIEBREAK_CALLER), 0, "held for the rest of the minute");
    assert.ok((await new ModelLedger(limited.host.kv).room(T + 70_000, TIEBREAK_CALLER)) > 0);
  });
});

describe("packs read before are looked in first (2026-11-30)", () => {
  // Live: `Die Sperma-Madonna` was in a Pack an earlier Play had read, under its English name;
  // the model found it, but only after twelve searches that found nothing, 64 s in all, and
  // StashFlow had stopped waiting.
  const sceneOf = (id: string, title: string, date: string) =>
    sceneToItem({ ...realScene, id, title, release_date: date, code: null, studio: { id: "s1", name: "Analized", parent: null }, performers: [{ as: null, performer: { id: "p1", name: "Kate Kennedy", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }] }, false);
  /** The Pack: dated files; `Come Over And Open My Ass` by its own name, the rest by names the rule cannot read. */
  const RIP = [
    file(0, "Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4"),
    file(1, "Analized.20.09.15.Kate.Kennedy.Sloppy.Seconds.1080p.mp4"),
    file(2, "2021.03.01-Gartenfest.mp4"),
    file(3, "2021.04.12-Abschied.mp4"),
  ];

  function setupRip(script: Scripted[] = []) {
    const calls: Array<Record<string, unknown>> = [];
    const result = { title: "Kate Kennedy Mega Pack 1", seeders: 5, indexer: "x", infoHash: PACK, size: 9e10 };
    const host = new MemoryHost({ sources: { search: (q) => (q === "Kate Kennedy pack" ? [result] : []), cached: [PACK], torrentFiles: { [PACK]: RIP }, calls } });
    const ai = new FakeAI(script);
    ai.path = "/ether/job/prepare";
    host.ai = ai;
    const searches = () => calls.filter((c) => c.kind === "indexer_search").length;
    return { host, ai, searches };
  }

  async function play(host: MemoryHost, scene: typeof item, start: number) {
    let now = start;
    for (let i = 0; i < 60; i++) {
      const answer = await prepare(host, { item: scene }, now);
      if (answer.done) return (await new ReleaseStore(host).get(scene.id))?.releases[0];
      now += answer.continueInMs ?? 1000;
    }
    throw new Error("the job never finished");
  }

  it("finds a Scene by the rule in a pack another Play read, with no search at all", async () => {
    const { host, searches } = setupRip();
    assert.equal((await play(host, item, T))?.fileIndex, 0, "the first Play reads the pack");
    const before = searches();
    const seconds = sceneOf("c1000000-0000-4000-8000-000000000002", "Sloppy Seconds", "2020-09-15");
    const found = await play(host, seconds, T + 600_000);
    assert.equal(found?.fileIndex, 1);
    assert.equal(found?.infoHash, PACK);
    assert.equal(searches(), before, "no indexer search");
  });

  it("asks the model before any search when the pack's days cover the Scene's date", async () => {
    let searchesAtAsk = -1;
    const { host, ai, searches } = setupRip();
    assert.equal((await play(host, item, T))?.fileIndex, 0);
    const before = searches();
    ai.script.push((request) => {
      searchesAtAsk = searches();
      return (picks("Gartenfest") as (r: AIRequest) => unknown)(request);
    });
    const garden = sceneOf("c1000000-0000-4000-8000-000000000003", "Garden Party", "2021-03-01");
    const found = await play(host, garden, T + 600_000);
    assert.equal(found?.fileIndex, 2);
    assert.equal(searchesAtAsk, before, "asked before the Scene's own searches");
    assert.equal(searches(), before);
  });

  it("opens packs read before in the pack search's own order: one whose days cover the Scene first", async () => {
    // Two read packs both hold the Scene by the rule; the dated one covering its date goes first,
    // as in the pack search (`orderLeads`), whichever the storage lists first.
    for (const undatedFirst of [true, false]) {
      const host = new MemoryHost({ sources: { search: () => [], cached: [hashOf(7), hashOf(8)], torrentFiles: {} } });
      const dated = { title: "Kate Kennedy Mega Pack 1", indexer: "x", infoHash: hashOf(7), size: 9e10 };
      const undated = { title: "Kate Kennedy Mega Pack 2", indexer: "x", infoHash: hashOf(8), size: 9e10 };
      const datedFiles = [file(0, "Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4"), file(1, "Analized.20.09.15.Kate.Kennedy.Sloppy.Seconds.1080p.mp4"), file(2, "Analized.21.04.12.Kate.Kennedy.All.Natural.Anal.Loving.Whore.1080p.mp4")];
      const undatedFiles = [file(0, "Kate Kennedy - Sloppy Seconds.mp4"), file(1, "Kate Kennedy - Something Else.mp4")];
      const seed = async (c: typeof dated, files: ReleaseFile[]) => {
        await new PackStore(host).put(releaseKey(c), files, T - 1000, c);
        await new PackIndex(host).put(releaseKey(c), spanOf(c.title, files, T - 1000));
      };
      if (undatedFirst) {
        await seed(undated, undatedFiles);
        await seed(dated, datedFiles);
      } else {
        await seed(dated, datedFiles);
        await seed(undated, undatedFiles);
      }
      const seconds = sceneOf("c1000000-0000-4000-8000-000000000007", "Sloppy Seconds", "2020-09-15");
      const found = await play(host, seconds, T);
      assert.equal(found?.infoHash, hashOf(7), `the dated pack (${undatedFirst ? "undated" : "dated"} seeded first)`);
    }
  });

  it("asks among only the tied files when they sit inside one archive set", async () => {
    // The files of one set share its first volume's index: a tie names them by path too.
    const NZB = "r1:" + "d".repeat(64);
    const inside = [...TIED, file(3, "Analized.22.01.01.Kate.Kennedy.Another.Day.1080p.mp4"), file(4, "Analized.22.02.01.Kate.Kennedy.Yet.Another.1080p.mp4")];
    const listing = [{ index: 0, path: "kk.part01.rar", size: 5e7, members: inside.map((f, i) => ({ index: i, path: f.path, size: f.size, stored: true })) }];
    const host = new MemoryHost({ sources: { search: (q) => (q === "Kate Kennedy pack" ? [{ title: "Kate Kennedy Mega Pack 1", indexer: "x", indexerId: "7", nzbRef: NZB, size: 9e10 }] : []), nzbFiles: { [NZB]: listing } } });
    let listed = -1;
    const ai = new FakeAI([(request) => {
      listed = request.messages.find((m) => m.role === "user")!.content.split("\n").filter((l) => /^\d+: /.test(l)).length;
      return { file: numberOf(request, "1080p"), confidence: "high", reason: "the date and the title" };
    }]);
    ai.path = "/ether/job/prepare";
    host.ai = ai;
    await play(host, item, T);
    assert.equal(listed, 2, "the two tied files, not the whole set");
  });

  /** A pack where the rule ties for `Sloppy Seconds`: two names of it, of different sizes. */
  const TIED_RIP = [
    file(0, "Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4"),
    file(1, "Analized.20.09.15.Kate.Kennedy.Sloppy.Seconds.1080p.mp4", 2e9),
    file(2, "Analized.20.09.15.Kate.Kennedy.Sloppy.Seconds.720p.mp4", 1e9),
  ];
  function setupTiedRip(withModel: boolean) {
    const calls: Array<Record<string, unknown>> = [];
    const result = { title: "Kate Kennedy Mega Pack 1", seeders: 5, indexer: "x", infoHash: PACK, size: 9e10 };
    const host = new MemoryHost({ sources: { search: (q) => (q === "Kate Kennedy pack" ? [result] : []), cached: [PACK], torrentFiles: { [PACK]: TIED_RIP }, calls } });
    const ai = new FakeAI([{ fail: "unavailable" }]);
    ai.path = "/ether/job/prepare";
    if (withModel) host.ai = ai;
    return { host, ai, searches: () => calls.filter((c) => c.kind === "indexer_search").length };
  }

  it("plays nothing from a tied pack read before unless the model confirms a file: a failure leaves it to the searches", async () => {
    const { host, searches } = setupTiedRip(true);
    host.ai = undefined;
    assert.equal((await play(host, item, T))?.fileIndex, 0, "the first Play reads the pack");
    const ai = new FakeAI([{ fail: "unavailable" }]);
    ai.path = "/ether/job/prepare";
    host.ai = ai;
    const before = searches();
    await play(host, sceneOf("c1000000-0000-4000-8000-000000000008", "Sloppy Seconds", "2020-09-15"), T + 600_000);
    assert.equal(ai.calls.length, 1, "the model was asked");
    assert.ok(searches() > before, "the Scene's own searches ran: the rule's tie pick is not played on a failure");
  });

  it("plays the rule's pick from a tied pack read before when Ether has no model, as the pack search does", async () => {
    const { host, searches } = setupTiedRip(false);
    assert.equal((await play(host, item, T))?.fileIndex, 0);
    const before = searches();
    const found = await play(host, sceneOf("c1000000-0000-4000-8000-000000000009", "Sloppy Seconds", "2020-09-15"), T + 600_000);
    assert.equal(found?.fileIndex, 1, "the larger of the tied files");
    assert.equal(searches(), before, "no search");
  });

  it("does not look in a pack named after a performer whose name only nearly fits", async () => {
    const { host, searches } = setupRip();
    assert.equal((await play(host, item, T))?.fileIndex, 0);
    const before = searches();
    const near = sceneToItem({ ...realScene, id: "c1000000-0000-4000-8000-000000000005", title: "Sloppy Seconds", release_date: "2020-09-15", code: null, studio: { id: "s2", name: "Analyzed Girls", parent: null }, performers: [{ as: null, performer: { id: "p2", name: "Kate Kenney", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }] }, false);
    await play(host, near, T + 600_000);
    assert.ok(searches() > before, "the Scene's own searches ran: the pack is not hers");
  });

  it("searches after all when the pack read before fails its Usenet check, without that pack", async () => {
    const NZB = "r1:" + "c".repeat(64);
    const calls: Array<Record<string, unknown>> = [];
    const usenet = { bad: [] as string[] };
    const result = { title: "Kate Kennedy Mega Pack 1", indexer: "x", indexerId: "7", nzbRef: NZB, size: 9e10 };
    const host = new MemoryHost({ sources: { search: (q) => (q === "Kate Kennedy pack" ? [result] : []), nzbFiles: { [NZB]: RIP }, usenet, calls } });
    const searches = () => calls.filter((c) => c.kind === "indexer_search").length;
    assert.equal((await play(host, item, T))?.fileIndex, 0, "the first Play reads the pack");
    usenet.bad.push(NZB);
    const before = searches();
    const seconds = sceneOf("c1000000-0000-4000-8000-000000000006", "Sloppy Seconds", "2020-09-15");
    const found = await play(host, seconds, T + 600_000);
    assert.ok(searches() > before, "the Scene's own searches ran");
    assert.equal(found, undefined, "the failed pack is not offered");
  });

  it("does not ask early when the pack's days are elsewhere: the Scene's own searches go first", async () => {
    let searchesAtAsk = -1;
    const { host, ai, searches } = setupRip();
    assert.equal((await play(host, item, T))?.fileIndex, 0);
    const before = searches();
    ai.script.push((request) => {
      searchesAtAsk = searches();
      return { file: -1, confidence: "high", reason: "no file is this Scene" };
    });
    const later = sceneOf("c1000000-0000-4000-8000-000000000004", "Garden Party", "2023-06-01");
    await play(host, later, T + 600_000);
    assert.ok(searches() > before, "the Scene's own searches ran");
    assert.ok(searchesAtAsk === -1 || searchesAtAsk > before, "no question before them");
  });
});
