// Measures how Scenes are found inside packs (plan §5.4): every Scene of a performer against every
// video file in her packs, by the rule in use (`matchFile`) and by the rule it replaced.
//
// Run: `node scripts/measure-pack-matching.ts [fixture.json] [--sample N] [--list]`. The default
// fixture is Riley Reid's packs as listed live on 2026-11-21 (`test/fixtures/riley-reid-packs-*`).
//
// For each rule it reports, over the performer's packs (one file counted once when two packs hold
// it, as a torrent and an NZB often do):
// - Scenes matched to exactly one file, and to several (ambiguous; "tied" when the best two score
//   the same and only the file size decides);
// - likely wrong: the chosen file carries a date more than a day from the Scene's and its title
//   does not Match by rule (f);
// - control: Scenes matched in other performers' packs, as if one had been chosen (all wrong
//   unless she is in the file).
// Each file is read as the rule in use reads it, with the pack it was listed in (`PackSeen`: its
// name and videos).
// `--sample N` prints N chosen matches picked at random (fixed seed) for checking by hand.

import { readFileSync } from "node:fs";

import type { ReleaseFile } from "../src/host.ts";
import { dayGap, packMatcher, type PackSeen } from "../src/matching/in-pack.ts";
import { codeMatches, dateNear, ruleF, titleMatches, type SceneFacts } from "../src/matching/rule-f.ts";

// Rule (f) as it was when the in-pack rule was measured (the pack-name guard of 2026-11-21 would refuse `Riley Reid MegaPACK/…`).
const releaseMatchesScene = (facts: SceneFacts, name: string) => codeMatches(facts, name) || ruleF(facts, name);
import { isVideoFile } from "../src/playback/pack-rule.ts";

interface Fixture {
  packs: { name: string; files: [number, string, number][] }[];
  controls: { name: string; files: [number, string, number][] }[];
  scenes: SceneFacts[];
}

const args = process.argv.slice(2);
const fixturePath = args.find((a) => !a.startsWith("--") && !/^\d+$/.test(a)) ?? new URL("../test/fixtures/riley-reid-packs-2026-11-21.json", import.meta.url).pathname;
const sampleAt = args.indexOf("--sample");
const sampleSize = sampleAt >= 0 ? Number(args[sampleAt + 1] ?? 40) : 0;
const list = args.includes("--list");
const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as Fixture;

const basename = (path: string) => path.split(/[\\/]/).pop() ?? path;
/** The pack each file was counted from, as the rule in use reads it (its name and videos). */
const packOfFile = new WeakMap<ReleaseFile, PackSeen>();
const filesOf = (packs: Fixture["packs"]): ReleaseFile[] => {
  const seen = new Map<string, ReleaseFile>();
  for (const pack of packs) {
    const files = pack.files.map(([index, path, size]) => ({ index, path, size })).filter(isVideoFile);
    const seenAs: PackSeen = { name: pack.name, videos: files.map((f) => f.path) };
    for (const f of files) {
      if (seen.has(basename(f.path).toLowerCase())) continue;
      seen.set(basename(f.path).toLowerCase(), f);
      packOfFile.set(f, seenAs);
    }
  }
  return [...seen.values()];
};

/** A rule: the file's score for the Scene, or null when it is not the Scene's. */
type Rule = (facts: SceneFacts, f: ReleaseFile) => number | null;

/** The rule before 2026-11-21's measurement: rule (f) with the pack's name as the folder, and the exact date or the title. */
const PACK_NAME = "Riley Reid MegaPACK";
const before: Rule = (facts, f) => {
  if (!releaseMatchesScene(facts, f.path) && !releaseMatchesScene(facts, `${PACK_NAME}/${f.path}`)) return null;
  if (!dateNear(facts.date, f.path, 0) && !titleMatches(facts, f.path)) return null;
  const own = basename(f.path);
  return (releaseMatchesScene(facts, own) ? 8 : 0) + (dateNear(facts.date, own, 0) ? 4 : 0) + (titleMatches(facts, f.path) ? 2 : 0);
};
const matchers = new WeakMap<SceneFacts, Map<PackSeen | undefined, (path: string) => number | null>>();
const after: Rule = (facts, f) => {
  const pack = packOfFile.get(f);
  if (!matchers.has(facts)) matchers.set(facts, new Map());
  const byPack = matchers.get(facts)!;
  if (!byPack.has(pack)) byPack.set(pack, packMatcher(facts, pack));
  return byPack.get(pack)!(f.path);
};

interface Outcome {
  facts: SceneFacts;
  hits: { f: ReleaseFile; score: number }[];
}

function run(rule: Rule, files: ReleaseFile[]): Outcome[] {
  return fixture.scenes.flatMap((facts) => {
    const hits = files.flatMap((f) => {
      const score = rule(facts, f);
      return score === null ? [] : [{ f, score }];
    });
    hits.sort((a, b) => b.score - a.score || b.f.size - a.f.size);
    return hits.length > 0 ? [{ facts, hits }] : [];
  });
}

const likelyWrong = (facts: SceneFacts, f: ReleaseFile) => {
  const gap = dayGap(facts, f.path);
  return gap !== null && gap > 1 && !titleMatches(facts, f.path);
};

const line = (o: Outcome) =>
  `${o.facts.date} | ${o.facts.studio} | ${o.facts.title}  =>  ${o.hits.map((h) => `${h.score}:${basename(h.f.path)}`).join("  ||  ")}`;

const mine = filesOf(fixture.packs);
const others = filesOf(fixture.controls);
console.log(`${fixture.scenes.length} Scenes; ${mine.length} video files in ${fixture.packs.length} of her packs; ${others.length} in ${fixture.controls.length} other packs.`);
for (const [name, rule] of [["before", before], ["after", after]] as const) {
  const outcomes = run(rule, mine);
  const unique = outcomes.filter((o) => o.hits.length === 1).length;
  const several = outcomes.filter((o) => o.hits.length > 1);
  const tied = several.filter((o) => o.hits[0]!.score === o.hits[1]!.score).length;
  const wrong = outcomes.filter((o) => likelyWrong(o.facts, o.hits[0]!.f));
  const control = run(rule, others);
  console.log(
    `${name.padEnd(6)} matched ${outcomes.length}: unique ${unique}, ambiguous ${several.length} (${tied} tied); likely wrong ${wrong.length}; control ${control.length}`,
  );
  for (const o of wrong) console.log(`  likely wrong: ${line(o)}`);
  if (list) for (const o of outcomes) console.log(`  ${line(o)}`);
  if (name === "after" && sampleSize > 0) {
    // A small LCG: the same sample every run.
    let seed = 20261121;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const pool = [...outcomes];
    console.log(`  sample of ${sampleSize}:`);
    for (let i = 0; i < sampleSize && pool.length > 0; i++) console.log(`  ${line(pool.splice(Math.floor(random() * pool.length), 1)[0]!)}`);
  }
}
