// The matching rule's verdict on every release name of the studio-naming harvests (2026-11-28,
// docs/research/release-matching.md), held as a snapshot: a change to the rule fails here and
// lists the names it gained and lost, each to be read by hand before the snapshot is renewed
// (`UPDATE_VERDICTS=1 node --test test/rule-verdicts.test.ts`). The Scenes are as the harvest
// stored them: a Studio named after its parent has no sister Studios' names there.

import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, it } from "node:test";
import { releaseMatchesScene, type SceneFacts } from "../src/matching/rule-f.ts";

const FIXTURES = ["studio-naming-harvest-2026-11-28", "studio-naming-harvest-selects-2026-11-28"];
const SNAPSHOT = new URL("./fixtures/studio-naming-verdicts.json", import.meta.url);

interface Harvested {
  i: number;
  scene: SceneFacts;
  results: { t: string }[];
}
/** The release names that Match each Scene, by fixture and the Scene's place in it. */
type Verdicts = Record<string, Record<string, string[]>>;

function verdicts(): Verdicts {
  const out: Verdicts = {};
  for (const name of FIXTURES) {
    const scenes = JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8")) as Harvested[];
    const matched: Record<string, string[]> = {};
    for (const s of scenes) {
      const names = [...new Set(s.results.map((r) => r.t).filter((t) => releaseMatchesScene(s.scene, t)))].sort();
      if (names.length > 0) matched[String(s.i)] = names;
    }
    out[name] = matched;
  }
  return out;
}

describe("the matching rule's verdicts on harvested release names", () => {
  it("are the ones last read by hand", () => {
    const now = verdicts();
    if (process.env.UPDATE_VERDICTS) {
      writeFileSync(SNAPSHOT, `${JSON.stringify(now, null, 1)}\n`);
      return;
    }
    const kept = JSON.parse(readFileSync(SNAPSHOT, "utf8")) as Verdicts;
    const moved: string[] = [];
    for (const fixture of FIXTURES) {
      const scenes = new Set([...Object.keys(kept[fixture] ?? {}), ...Object.keys(now[fixture] ?? {})]);
      for (const i of scenes) {
        const before = new Set(kept[fixture]?.[i] ?? []);
        const after = new Set(now[fixture]?.[i] ?? []);
        for (const t of after) if (!before.has(t)) moved.push(`gained  ${fixture} #${i}  ${t}`);
        for (const t of before) if (!after.has(t)) moved.push(`lost    ${fixture} #${i}  ${t}`);
      }
    }
    assert.equal(moved.length, 0, `the rule's verdict changed on ${moved.length} release names:\n${moved.slice(0, 60).join("\n")}`);
  });
});
