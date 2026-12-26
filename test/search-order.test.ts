// The search order and the matching rule against 430 Scenes' recorded indexer answers
// (docs/research/release-matching.md, "Many more names" and "Search order, replayed"). The order
// the plugin makes must stay the fastest of those compared; the numbers below are the measured ones,
// with image sets never counted as found (docs/image-sets/).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { codeMatches, releaseMatchesScene, ruleF, type SceneFacts } from "../src/matching/rule-f.ts";
import { chosenOrder, ORDERS } from "../src/testing/search-orders.ts";
import {
  compareRobust,
  CONTENTIONS,
  remembered,
  replayScenes,
  rileyListedPacks,
  robustScore,
  type HarvestFixture,
} from "../src/testing/search-replay.ts";

const json = async (name: string) => JSON.parse(await readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const fixture = (await json("search-harvest-2026-11-21.json")) as HarvestFixture;
const rileyPacks = await json("riley-reid-packs-2026-11-21.json");
const listed = rileyListedPacks(rileyPacks);
const scenes = replayScenes(fixture);
const matches = remembered(releaseMatchesScene);
const before = remembered((f: SceneFacts, name: string) => codeMatches(f, name) || ruleF(f, name));
const pct = (x: number) => Math.round(1000 * x) / 10;

describe("the recorded harvest", () => {
  it("holds 430 Scenes: 250 random, 120 labelled, 60 of Riley Reid's; costs from Scenes searched one at a time", () => {
    assert.equal(scenes.length, 430);
    const sets = Object.fromEntries(["random", "labelled", "riley"].map((s) => [s, scenes.filter((x) => x.set === s).length]));
    assert.deepEqual(sets, { random: 250, labelled: 120, riley: 60 });
    assert.equal(fixture.costs.searchMs, 3812, "median of 34 uncached searches made alone");
    assert.ok(!JSON.stringify(fixture).includes("http"), "no links or keys");
  });
});

describe("matching on the harvest", () => {
  /** Scenes with a matching release among their own searches' answers (the first pass), by set. */
  const found = (m: (f: SceneFacts, name: string) => boolean) => {
    const out: Record<string, number> = { random: 0, labelled: 0, riley: 0 };
    for (const s of scenes) {
      const names = new Set(Object.values(s.searches).flatMap((x) => (x.idea ? [] : x.results.map((r) => r.title))));
      if ([...names].some((n) => m(s.facts, n))) out[s.set]!++;
    }
    return out;
  };

  it("finds 1 more random Scene and 1 more labelled, and stops finding 4 of Riley Reid's that were wrong", () => {
    // With the Studio's parent's aliases and the performers' aliases (as the plugin builds a
    // Scene's facts) rule (f) before already finds one random Scene more than the 81 measured first.
    assert.deepEqual(found(before), { random: 82, labelled: 106, riley: 22 });
    // `Perfect pussy`'s first pass returned only its image set, so it is not among the random found.
    assert.deepEqual(found(matches), { random: 83, labelled: 107, riley: 18 });
  });

  it("gives no recorded name to two Scenes of different titles", () => {
    const names = [...new Set(scenes.flatMap((s) => Object.values(s.searches).flatMap((x) => x.results.map((r) => r.title))))];
    const squash = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
    const collisions = names.filter((n) => new Set(scenes.filter((s) => matches(s.facts, n)).map((s) => squash(s.facts.title))).size > 1);
    assert.deepEqual(collisions, []);
  });

  it("matches far fewer of the names that mention Riley Reid to two of her 798 Scenes", () => {
    const riley = rileyPacks.scenes as SceneFacts[];
    const names = [...new Set(scenes.flatMap((s) => Object.values(s.searches).flatMap((x) => x.results.map((r) => r.title))))].filter((n) => /riley.reid/i.test(n));
    const squash = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
    const twice = (m: (f: SceneFacts, name: string) => boolean) =>
      names.filter((n) => new Set(riley.filter((f) => m(f, n)).map((f) => squash(f.title))).size > 1).length;
    const was = twice(before);
    const now = twice(matches);
    // The fixture keeps only names that matched the Scene whose search returned them, so it holds 9
    // of the 33 such names in the whole harvest (docs/research: 33 before, 4 after, the 4 being
    // one shoot listed twice on a day, three BTS Scenes of one day, and `After Party` at two Studios).
    assert.deepEqual({ was, now }, { was: 9, now: 0 });
  });
});

describe("the naming study's search ideas (second pass)", () => {
  const plays = (r: { usenet: boolean; cached: boolean }) => r.usenet || r.cached;
  /** Scenes where an idea's searches find a release that plays now and no first-pass search does. */
  const onlyBy = (idea: string) =>
    scenes
      .filter((s) => {
        const hit = (x: (typeof s.searches)[string]) => x.results.some((r) => plays(r) && matches(s.facts, r.title));
        return Object.values(s.searches).some((x) => x.idea === idea && hit(x)) && !Object.values(s.searches).some((x) => !x.idea && hit(x));
      })
      .map((s) => s.facts.title);

  it("finds a few Scenes no first-pass search found: the main performer with the date most", () => {
    const counts = Object.fromEntries(
      ["performer-date", "studio-spelling-date", "alias-date", "alias-title", "alias-performer-title"].map((idea) => [idea, onlyBy(idea).length]),
    );
    assert.deepEqual(counts, { "performer-date": 9, "studio-spelling-date": 4, "alias-date": 2, "alias-title": 0, "alias-performer-title": 0 });
    // What the Studio's other spellings and names find, the performer with the date finds too.
    const pd = new Set(onlyBy("performer-date"));
    assert.ok([...onlyBy("studio-spelling-date"), ...onlyBy("alias-date")].every((t) => pd.has(t)));
  });
});

describe("the search order, replayed", () => {
  const score = (order: (typeof ORDERS)[number]) => robustScore(scenes, order.order, matches, fixture.costs, listed, order.legacyStop === true);
  const chosen = robustScore(scenes, chosenOrder, matches, fixture.costs, listed);

  it("is faster than the order before it: more Scenes play within 25 s whatever parallel searches cost", () => {
    const old = score(ORDERS[0]!);
    assert.deepEqual(old.inWindow.map(pct), [42.8, 42.8, 42.8, 42.8]);
    assert.deepEqual(chosen.inWindow.map(pct), [50.5, 46.7, 46.3, 46.3], `at contention ${CONTENTIONS.join(", ")}`);
    assert.equal(chosen.free.medianMs, 3812);
    assert.ok(chosen.free.p90Ms < old.free.p90Ms);
    assert.ok(chosen.free.found > old.free.found);
  });

  it("gains on the order before the naming study's ideas: the main performer with the date, aliases not searched", () => {
    const named = (prefix: string) => score(ORDERS.find((o) => o.name.startsWith(prefix))!);
    const was = named("chosen before the ideas: no performer-date, performers' aliases searched");
    const stashNames = named("chosen before the ideas, StashDB names only");
    assert.deepEqual(was.inWindow.map(pct), [44.2, 44.2, 44, 44]);
    assert.deepEqual(stashNames.inWindow.map(pct), [48.6, 44.7, 44.2, 44.2]);
    assert.ok(chosen.free.found > stashNames.free.found && chosen.free.searches < was.free.searches);
  });

  it("is beaten by none of the orders compared (speed first, found second)", () => {
    const better = ORDERS.filter((o) => compareRobust(score(o), chosen) < 0).map((o) => o.name);
    assert.deepEqual(better, []);
  });
});
