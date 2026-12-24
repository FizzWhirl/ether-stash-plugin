// The language-model tie-breaker's evaluation (`src/eval/ai-tiebreak.ts`) and the checks a pick
// must pass (`src/matching/tiebreak.ts`), with a scripted model in place of Ether's.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import type { AIService, Host, ReleaseFile } from "../src/host.ts";
import { handle } from "../src/plugin.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { AI_CALLS_PER_STEP, AI_EVAL_PATH, AI_EVAL_REPORT_KEY, aiErrorCode, aiEvalStep, evalVersion, grade, packFiles, type EvalReport } from "../src/eval/ai-tiebreak.ts";
import { EVAL_SET, type EvalCase, type EvalSet } from "../src/eval/ai-tiebreak-cases.ts";
import { askTiebreak, checkPick, firstJsonObject, performerInName, readAnswer, ruleView, shortlist, tiebreakRequest, TIEBREAK_MAX_FILES, TIEBREAK_MAX_LIST_BYTES } from "../src/matching/tiebreak.ts";
import { squashedNameMatches, squashedNumberAgrees } from "../src/matching/in-pack.ts";
import type { SceneFacts } from "../src/matching/rule-f.ts";

const files = (...paths: string[]): ReleaseFile[] => paths.map((path, index) => ({ index, path, size: 1 }));
const pick = (facts: SceneFacts, pack: ReleaseFile[], path: string) => checkPick(facts, pack.find((f) => f.path === path)!, pack);

const alyssaR: SceneFacts = {
  title: "Video Masturbation Tan lines Alyssa R",
  date: "2013-12-13",
  studio: "Abby Winters",
  performers: ["Alyssa Reece", "Alyssa More", "Mandy Moore"],
  code: "video-masturbationtan-linesalyssa-r-4",
};
const crystal: SceneFacts = { title: "Crystal Lopez POV Slave Orders 2", date: "2015-08-28", studio: "MeanWorld Slave Orders", performers: ["Crystal Lopez"] };
const partFour: SceneFacts = { title: "Pretty Little Bitches Part Four", date: "2015-09-26", studio: "Hot And Mean", performers: ["Jenna Sativa", "Aubrey Gold", "Nina North"] };

describe("the safety checks on a model's pick", () => {
  it("refuse what the in-pack rule refuses: a number that disagrees, an extra, a date too far", () => {
    const pack = files("Brazzers - Jenna Sativa - Pretty Little Bitches 2 (2015).mp4", "Pretty Little Bitches 4 BTS.mp4", "2019.01.01.HotAndMean.Pretty Little Bitches.mp4");
    assert.deepEqual(pick(partFour, pack, pack[0]!.path), { ok: false, why: "a scene or part number disagrees" });
    assert.equal(pick(partFour, pack, pack[1]!.path).ok, false);
    assert.match((pick(partFour, pack, pack[2]!.path) as { why: string }).why, /days away/);
  });

  it("refuse another performer with the Scene's performer's first name", () => {
    const pack = files("crystalrush_slaveorders2.mp4", "1080p_im_alyssavid1_HD1080.mp4", "1080p_im_alyssa_r4vid1_HD1080.mp4");
    assert.equal(performerInName(crystal, pack[0]!.path), "other");
    assert.deepEqual(pick(crystal, pack, pack[0]!.path), { ok: false, why: "names another performer" });
    assert.equal(performerInName(alyssaR, pack[1]!.path), "other", "Abby Winters' Alyssa is not Alyssa R");
    assert.equal(performerInName(alyssaR, pack[2]!.path), "named");
    assert.deepEqual(pick(alyssaR, pack, pack[2]!.path), { ok: true });
  });

  it("refuse a name cut to one word, a name the pack holds twice, and a name with only the performer", () => {
    const sartre: SceneFacts = { title: "Charlotte Sartre Rough Double Anal Gangbang", date: "2021-10-08", studio: "Charlotte Sartre", performers: ["Charlotte Sartre"], code: "CS001" };
    const pack = files("Gangbang].mp4", "Rough Gangbang.mp4", "Rough Gangbang.mp4", "Charlotte Sartre Hardcore.mp4", "Charlotte Sartre Rough Gangbang.mp4");
    // Ether cut `[GothCharlotte] - 2021 - CS001 - … Gangbang].mp4` to its last word: it may be the
    // Scene, and so may any other cut name, so none of them may be chosen.
    assert.deepEqual(pick(sartre, pack, "Gangbang].mp4"), { ok: false, why: "a one-word name (cut by Ether)" });
    assert.deepEqual(pick(sartre, pack, "Rough Gangbang.mp4"), { ok: false, why: "another file in the pack has the same name" });
    assert.deepEqual(pick(sartre, pack, "Charlotte Sartre Hardcore.mp4"), { ok: false, why: "nothing of this Scene beyond its performer" });
    assert.deepEqual(pick(sartre, pack, "Charlotte Sartre Rough Gangbang.mp4"), { ok: true });
    assert.deepEqual(checkPick(sartre, { index: 9, path: "Charlotte Sartre Rough Gangbang.nfo", size: 1 }, pack), { ok: false, why: "not a video file" });
  });

  it("refuse a squashed name whose number the rule would not take", () => {
    const jessica: SceneFacts = { title: "Jessica Ryan POV Slave Orders", date: "2015-08-14", studio: "MeanWorld Slave Orders", performers: ["Jessica Ryan"] };
    const pack = files("jessicaryan_slaveorders2.mp4", "jessicaryan_slaveorders.mp4", "jessicaryan_slaveorders1.mp4", "jessicaryan_slaveorders2_1080p.mp4");
    assert.deepEqual(pick(jessica, pack, "jessicaryan_slaveorders2.mp4"), { ok: false, why: "the number in a squashed name disagrees" });
    assert.deepEqual(pick(jessica, pack, "jessicaryan_slaveorders2_1080p.mp4"), { ok: false, why: "the number in a squashed name disagrees" });
    assert.deepEqual(pick(jessica, pack, "jessicaryan_slaveorders.mp4"), { ok: true });
    assert.deepEqual(pick(jessica, pack, "jessicaryan_slaveorders1.mp4"), { ok: true });
    // Exactly the rule's reading: where the rule takes the whole name, the number agrees, and where
    // a name is the squashed title and a number, the rule refuses what the check refuses.
    for (const f of pack.slice(0, 3)) assert.equal(squashedNumberAgrees(jessica, f.path) > 0, squashedNameMatches(jessica, f.path), f.path);
    const nadia: SceneFacts = { title: "Nadia White Slave Orders 3", date: null, studio: "MeanWorld Slave Orders", performers: ["Nadia White"] };
    for (const [name, want] of [["nadiawhite_slaveorders3.mp4", 1], ["nadiawhite_slaveorders.mp4", -1], ["nadiawhite_slaveorders2.mp4", -1], ["nadiawhite_slaveorders31.mp4", -1], ["Nadia White - Something Else 3.mp4", 0]] as const) {
      assert.equal(squashedNumberAgrees(nadia, name), want, name);
      if (want !== 0) assert.equal(squashedNameMatches(nadia, name), want > 0, name);
    }
  });

  it("take a Studio and a second performer for a DVD scene titled otherwise, and a Scene code over its numbers", () => {
    const tara: SceneFacts = { title: "Hot Lesbians Jenna Sativa and Tara Morgan Steam It UP", date: "2016-03-22", studio: "Elegant Angel", performers: ["Jenna Sativa", "Jenna S", "Tara Morgan"] };
    const pack = files("Elegant Angel - Jenna Sativa, Tara Morgan - Lesbian Performers Of The Year 2016 (2016).mp4", "Elegant Angel - Jenna Sativa - Lesbian Performers Of The Year 2016 (2016).mp4");
    assert.deepEqual(pick(tara, pack, pack[0]!.path), { ok: true });
    assert.deepEqual(pick(tara, pack, pack[1]!.path), { ok: false, why: "nothing of this Scene beyond its performer" }, "`Jenna S` is Jenna Sativa again");
    const cs: SceneFacts = { title: "Charlotte Sartre Rims and gets Anal Creampie 0% Pussy CS002", date: "2021-10-14", studio: "Charlotte Sartre", performers: ["Charlotte Sartre"], code: "CS002" };
    const coded = files("[GothCharlotte] - 2021 - CS002 - Charlotte Sartre Rims and gets Anal Creampie 0% Pussy.mp4");
    assert.deepEqual(pick(cs, coded, coded[0]!.path), { ok: true });
  });
});

describe("the question", () => {
  it("shows a short pack whole, and a long one cut to the files that carry the Scene, within Ether's input", () => {
    const short = files("a.mp4", "b.mp4", "sample.mp4");
    assert.deepEqual(shortlist(crystal, short).map((f) => f.path), ["a.mp4", "b.mp4"]);
    const long = files(...Array.from({ length: 400 }, (_, i) => `unrelated_file_number_${i}_with_a_long_name_for_bytes.mp4`), "crystallopez_slaveorders2.mp4");
    const list = shortlist(crystal, long);
    assert.ok(list.length <= TIEBREAK_MAX_FILES);
    assert.equal(list[0]!.path, "crystallopez_slaveorders2.mp4");
    const request = tiebreakRequest(crystal, list);
    assert.ok(JSON.stringify(request.messages).length < 32 * 1024);
    // A loose schema: Ether's `invalid_output` says nothing of why, so the bounds are checked here.
    assert.deepEqual(request.schema, { type: "object", required: ["file"], properties: request.schema!.properties });
    assert.doesNotMatch(JSON.stringify(request.schema), /additionalProperties|enum|maxLength|minimum|maximum/);
    assert.match(request.messages[0]!.content, /\{"file": 3, "confidence": "high", "reason": "[^"]+"\}/, "the exact shape, by example");
    assert.equal("schema" in tiebreakRequest(crystal, list, 1000, false), false);
    assert.ok(TIEBREAK_MAX_LIST_BYTES < 32 * 1024);
  });

  it("reads only a well-formed answer", () => {
    assert.deepEqual(readAnswer({ text: "", json: { file: 2, confidence: "high", reason: "date" } }, 3), { file: 2, confidence: "high", reason: "date" });
    assert.deepEqual(readAnswer({ text: '{"file":-1,"confidence":"low","reason":"none"}' }, 3), { file: -1, confidence: "low", reason: "none" });
    assert.equal(readAnswer({ text: "", json: { file: 3, confidence: "high", reason: "" } }, 3), null, "out of range");
    assert.equal(readAnswer({ text: "", json: { file: 1.5, confidence: "high", reason: "" } }, 3), null);
    assert.equal(readAnswer({ text: "", json: { file: 1, confidence: "sure", reason: "" } }, 3), null);
    assert.equal(readAnswer({ text: "the second one" }, 3), null);
    assert.equal(readAnswer(null, 3), null);
  });

  it("reads near misses a loose schema lets through, and the text of a reply without one", () => {
    const list = files("a_one.mp4", "b_two.mp4", "dup.mp4", "dup.mp4");
    assert.deepEqual(readAnswer({ text: "", json: { file: "1", confidence: "High", reason: "x".repeat(500), extra: true } }, list), {
      file: 1,
      confidence: "high",
      reason: "x".repeat(200),
    });
    assert.equal(readAnswer({ text: "", json: { file: "b_two.mp4", confidence: "low" } }, list)!.file, 1, "a name on the list once");
    assert.equal(readAnswer({ text: "", json: { file: "dup.mp4", confidence: "low" } }, list), null, "a name on the list twice");
    assert.equal(readAnswer({ text: "", json: { file: "c.mp4", confidence: "low" } }, list), null);
    assert.equal(readAnswer({ text: "", json: { file: 4, confidence: "low" } }, list), null);
    assert.equal(readAnswer({ text: "", json: { file: 0 } }, list), null, "no confidence, no answer");
    const fenced = 'Here it is:\n```json\n{"file": 0, "confidence": "medium", "reason": "title {words}"}\n```';
    assert.deepEqual(readAnswer({ text: fenced }, list), { file: 0, confidence: "medium", reason: "title {words}" });
    assert.deepEqual(firstJsonObject('{broken} then {"file": -1}'), { file: -1 });
    assert.equal(firstJsonObject("no object"), null);
  });

  it("asks once more without a schema after invalid_output, only if a call may be spent", async () => {
    const list = files("crystallopez_slaveorders2.mp4");
    const sent: boolean[] = [];
    const ai: AIService = {
      complete(request) {
        sent.push("schema" in request);
        if (request.schema) throw Object.assign(new Error("ai: invalid_output"), { code: "invalid_output" });
        return { text: '```json\n{"file": 0, "confidence": "high", "reason": "name and number"}\n```' };
      },
    };
    assert.deepEqual(await askTiebreak(ai, crystal, list), { answer: { file: 0, confidence: "high", reason: "name and number" }, calls: 2, retried: true });
    assert.deepEqual(sent, [true, false]);
    await assert.rejects(askTiebreak(ai, crystal, list, { mayRetry: () => false }), /invalid_output/);
    const timeout: AIService = { complete: () => { throw Object.assign(new Error("ai: timeout"), { code: "timeout" }); } };
    let asked = 0;
    await assert.rejects(askTiebreak(timeout, crystal, list, { mayRetry: () => ++asked > 0 }), /timeout/);
    assert.equal(asked, 0, "no retry for any other failure");
  });

  it("reads Ether's error codes from a code or a message", () => {
    assert.equal(aiErrorCode(Object.assign(new Error("x"), { code: "timeout" })), "timeout");
    assert.equal(aiErrorCode(new Error("ai: rate_limited: 20 calls a minute")), "rate_limited");
    assert.equal(aiErrorCode("boom"), "error");
  });
});

// ---- The harness, with a scripted model ------------------------------------------------------------

const scene = (title: string): SceneFacts => ({ title, date: "2020-01-01", studio: "Test Studio", performers: ["Kate Kennedy"] });
const SET: EvalSet = {
  version: "test-1",
  packs: {
    p: [
      [10, "kate_kennedy_right_file.mp4"],
      [11, "kate_kennedy_other_file.mp4"],
      [12, "Facial].mp4"],
      [13, "Facial].mp4"],
      [14, "kate_kennedy_missing_scene_two.mp4"],
    ],
  },
  cases: [
    { id: "s1@p", category: "a-confident", scene: scene("Right File"), pack: "p", truth: [10], basis: "test" },
    { id: "s2@p", category: "d-absent", scene: scene("Missing Scene"), pack: "p", truth: "none", basis: "test" },
    { id: "s3@p", category: "d-absent", scene: scene("Missing Scene Two"), pack: "p", truth: "none", basis: "test" },
    { id: "s4@p", category: "c-missed", scene: scene("Other File"), pack: "p", truth: [11], basis: "test" },
    { id: "s5@p", category: "c-missed", scene: scene("Cut Name"), pack: "p", truth: "unknown", basis: "test" },
    { id: "s6@p", category: "b-tied", scene: scene("Timed Out"), pack: "p", truth: [10], basis: "test" },
    { id: "s7@p", category: "b-tied", scene: scene("Garbled"), pack: "p", truth: [10], basis: "test" },
  ],
};

type Script = Record<string, { file: number; confidence: "high" | "medium" | "low" } | "timeout" | "garbled" | "not_configured">;

/** A model that answers each Scene by its title, with files numbered as the question lists them. */
function scriptedHost(script: Script, calls: string[] = []): Host {
  const ai: AIService = {
    complete(request) {
      const user = request.messages[1]!.content;
      const title = (JSON.parse(user.split("\n")[1]!) as { title: string }).title;
      calls.push(title);
      const answer = script[title];
      if (answer === "timeout") throw Object.assign(new Error("ai: timeout"), { code: "timeout" });
      if (answer === "not_configured") throw Object.assign(new Error("ai: not_configured"), { code: "not_configured" });
      if (answer === "garbled" || !answer) return { text: "I think it is the first one" };
      return { text: "", json: { ...answer, reason: "scripted" } };
    },
  };
  return Object.assign(new MemoryHost(), { ai }) as Host;
}

describe("the evaluation action", () => {
  it("refuses cleanly without a model", async () => {
    const answer = await aiEvalStep(new MemoryHost());
    assert.equal(answer.status, 503);
    assert.equal((answer.body as { error: { code: string } }).error.code, "ai_unavailable");
  });

  it("is not in the add-on: no route, and none of its cases in the bundle", async () => {
    const response = await handle({ method: "POST", path: AI_EVAL_PATH, body: {} }, new MemoryHost());
    assert.equal(response.status, 404);
    const bundle = await readFile(new URL("../dist/plugin.js", import.meta.url), "utf8");
    assert.ok(!bundle.includes(EVAL_SET.cases[0]!.id));
  });

  it("refuses cleanly when the owner has not configured one, and keeps nothing", async () => {
    const host = scriptedHost({ "Right File": "not_configured" });
    const answer = await aiEvalStep(host, {}, { set: SET });
    assert.equal(answer.status, 409);
    assert.deepEqual(answer.body, { error: { code: "not_configured", message: "The owner has not configured a language model in Ether." } });
    assert.equal(await host.kv.get(AI_EVAL_REPORT_KEY), null);
  });

  it("counts right, wrong, none and abstained per category, before and after the safety checks", async () => {
    // Shortlist order is the pack's: 0 right, 1 other, 2 and 3 the two `Facial].mp4`s, 4 `…missing_scene_two`.
    const host = scriptedHost({
      "Right File": { file: 0, confidence: "high" }, // right
      "Missing Scene": { file: 4, confidence: "high" }, // wrong, and it passes the checks (a title word)
      "Missing Scene Two": { file: 2, confidence: "high" }, // wrong, refused: a cut name
      "Other File": { file: 1, confidence: "medium" }, // right, but refused for its confidence
      "Cut Name": { file: 3, confidence: "high" }, // unscored, refused
      "Timed Out": "timeout",
      Garbled: "garbled",
    });
    const answer = await aiEvalStep(host, {}, { set: SET });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.finished, true);
    const report = JSON.parse((await host.kv.get(AI_EVAL_REPORT_KEY))!) as EvalReport;
    assert.deepEqual(report.byCategory["a-confident"], { cases: 1, raw: tally({ right: 1 }), final: tally({ right: 1 }) });
    assert.deepEqual(report.byCategory["d-absent"], { cases: 2, raw: tally({ wrong: 2 }), final: tally({ wrong: 1, right: 1 }) });
    assert.deepEqual(report.byCategory["c-missed"], { cases: 2, raw: tally({ right: 1, unscored: 1 }), final: tally({ none: 1, unscored: 1 }) });
    assert.deepEqual(report.byCategory["b-tied"], { cases: 2, raw: tally({ abstained: 2 }), final: tally({ abstained: 2 }) });
    assert.deepEqual(report.failures, { timeout: 1, unreadable: 1 });
    assert.equal(report.refusedBySafety, 3);
    assert.deepEqual(
      report.wrongPicks.map((w) => [w.scene, w.file, w.accepted]),
      [["s2@p", "kate_kennedy_missing_scene_two.mp4", true], ["s3@p", "Facial].mp4", false]],
    );
    assert.deepEqual(report.unknownPicks.map((w) => [w.scene, w.accepted]), [["s5@p", false]]);
    assert.match(String(answer.body.message), /^7 cases\. After the safety checks — a-confident: 1 right/);
  });

  it("stays within the minute's calls and resumes where it stopped", async () => {
    const many: EvalSet = { ...SET, version: "test-many", cases: Array.from({ length: 30 }, (_, i) => ({ ...SET.cases[0]!, id: `s${i}@p` })) };
    const calls: string[] = [];
    const host = scriptedHost({ "Right File": { file: 0, confidence: "high" } }, calls);
    let now = 1_000_000;
    const clock = () => (now += 100);
    const first = await aiEvalStep(host, {}, { set: many, clock });
    assert.equal(calls.length, AI_CALLS_PER_STEP);
    assert.equal(first.body.finished, false);
    assert.equal(first.body.done, AI_CALLS_PER_STEP);
    // Called again at once: the minute's calls are used, so nothing is asked.
    const second = await aiEvalStep(host, {}, { set: many, clock });
    assert.equal(calls.length, AI_CALLS_PER_STEP);
    assert.match(String(second.body.message), /call again in \d+ s/);
    now += 61_000;
    const third = await aiEvalStep(host, {}, { set: many, clock });
    assert.equal(third.body.finished, true);
    assert.equal(calls.length, 30, "every case asked exactly once");
    // `reset` starts over.
    now += 61_000;
    const again = await aiEvalStep(host, { reset: true }, { set: many, clock });
    assert.equal(again.body.done, AI_CALLS_PER_STEP);
  });

  it("retries invalid_output without a schema, counts the retry against the minute, and leaves a case it cannot retry for later", async () => {
    const many: EvalSet = { ...SET, version: "test-retry", cases: Array.from({ length: 12 }, (_, i) => ({ ...SET.cases[0]!, id: `r${i}@p` })) };
    let calls = 0;
    const ai: AIService = {
      complete(request) {
        calls++;
        if (request.schema) throw Object.assign(new Error("ai: invalid_output"), { code: "invalid_output" });
        return { text: '{"file": 0, "confidence": "high", "reason": "title words"}' };
      },
    };
    const host = Object.assign(new MemoryHost(), { ai }) as Host;
    let now = 1_000_000;
    const clock = () => (now += 100);
    const first = await aiEvalStep(host, {}, { set: many, clock });
    // 19 calls a minute: nine cases with their retries, and a tenth whose retry would be the 20th.
    assert.equal(calls, 19);
    assert.equal(first.body.done, 9);
    assert.match(String(first.body.message), /needs its retry/);
    now += 61_000;
    const second = await aiEvalStep(host, {}, { set: many, clock });
    assert.equal(second.body.finished, true);
    const report = JSON.parse((await host.kv.get(AI_EVAL_REPORT_KEY))!) as EvalReport;
    assert.equal(report.retried, 12);
    assert.deepEqual(report.byCategory["a-confident"]!.final, tally({ right: 12 }));
    assert.equal(report.version, evalVersion(many));
    assert.notEqual(evalVersion(EVAL_SET), EVAL_SET.version, "a changed question starts a fresh run");
  });

  it("stops at Ether's rate limit without counting the case", async () => {
    let n = 0;
    const ai: AIService = {
      complete() {
        if (++n > 2) throw Object.assign(new Error("ai: rate_limited"), { code: "rate_limited" });
        return { text: "", json: { file: 0, confidence: "high", reason: "x" } };
      },
    };
    const host = Object.assign(new MemoryHost(), { ai }) as Host;
    const answer = await aiEvalStep(host, {}, { set: SET });
    assert.equal(answer.body.done, 2);
    assert.match(String(answer.body.message), /minute's model calls are used/);
  });
});

function tally(part: Partial<Record<"right" | "wrong" | "none" | "abstained" | "unscored", number>>) {
  return { right: 0, wrong: 0, none: 0, abstained: 0, unscored: 0, ...part };
}

// ---- The bundled evaluation set --------------------------------------------------------------------

describe("the bundled evaluation set", () => {
  const packOf = (c: EvalCase): ReleaseFile[] => packFiles(c);

  it("holds file names and Scene facts only: no links, no keys", () => {
    const text = JSON.stringify(EVAL_SET);
    assert.doesNotMatch(text, /https?:|apikey|api_key|getnzb|magnet:/i);
    assert.ok(text.length < 130_000, `${text.length} bytes`);
  });

  it("names a pack and files that exist for every case", () => {
    const ids = new Set<string>();
    for (const c of EVAL_SET.cases) {
      assert.ok(!ids.has(c.id), c.id);
      ids.add(c.id);
      const pack = packOf(c);
      assert.ok(pack.length > 0, c.id);
      if (Array.isArray(c.truth)) for (const i of c.truth) assert.ok(pack.some((f) => f.index === i), `${c.id} ${i}`);
      // The model is always shown the right file.
      if (Array.isArray(c.truth)) assert.ok(shortlist(c.scene, pack).some((f) => (c.truth as number[]).includes(f.index)), `${c.id} shortlist`);
    }
  });

  it("is categorised by what the rule does today", () => {
    for (const c of EVAL_SET.cases) {
      const { candidates, tied } = ruleView(c.scene, packOf(c));
      if (c.category === "a-confident") {
        assert.ok(candidates.length > 0 && !tied, c.id);
        assert.equal((c.truth as number[]).includes(candidates[0]!.index), !c.ruleWrong, c.id);
      }
      if (c.category === "b-tied") assert.ok(tied, c.id);
      if (c.category === "c-missed" || c.category === "d-absent" || c.category === "e-trap") assert.equal(candidates.length, 0, c.id);
    }
  });

  it("grades a pick against the truth", () => {
    const c = EVAL_SET.cases.find((x) => Array.isArray(x.truth))!;
    assert.equal(grade(c, (c.truth as number[])[0]!), "right");
    assert.equal(grade(c, -1), "none");
    assert.equal(grade(c, null), "abstained");
  });
});
