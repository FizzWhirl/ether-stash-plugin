// Every action a workflow names is pinned to a full commit SHA. GitHub's own "require actions
// pinned to a full-length commit SHA" setting is off on this repository: it also refuses the
// actions other people's actions call by tag (StashFlow's stash-test-server calls actions/cache@v6),
// which stopped compat. This keeps the rule for what this repository names itself.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

const dir = new URL("../.github/workflows/", import.meta.url);

/** Each step of a workflow's jobs, as its lines without comments, with the line it starts at. */
function stepsOf(file: string): { at: string; lines: string[] }[] {
  const steps: { at: string; lines: string[] }[] = [];
  let step: string[] | null = null;
  let indent = -1; // of the "- " that starts each step of the list being read
  readFileSync(new URL(file, dir), "utf8").split("\n").forEach((line, index) => {
    if (/^\s*(#.*)?$/.test(line)) return;
    const depth = line.search(/\S/);
    if (/^\s*steps:\s*$/.test(line)) {
      indent = depth + 2;
      step = null;
    } else if (depth < indent) {
      indent = -1;
      step = null;
    } else if (depth === indent && line[depth] === "-") {
      step = [line];
      steps.push({ at: `${file}:${index + 1}`, lines: step });
    } else step?.push(line);
  });
  return steps;
}
const steps = readdirSync(dir).filter((name) => /\.ya?ml$/.test(name)).flatMap(stepsOf);
const has = (step: { lines: string[] }, what: RegExp) => step.lines.some((line) => what.test(line));

describe("workflows", () => {
  it("name every action by a full commit SHA", () => {
    const loose: string[] = [];
    for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
      readFileSync(new URL(file, dir), "utf8").split("\n").forEach((line, index) => {
        const uses = /^\s*(?:-\s+)?uses:\s*["']?([^\s"'#]+)/.exec(line)?.[1];
        if (!uses || uses.startsWith("./") || uses.startsWith("docker://")) return;
        if (!/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(uses)) loose.push(`${file}:${index + 1} ${uses}`);
      });
    }
    assert.deepEqual(loose, []);
  });

  // actions/checkout otherwise leaves the job's token where every later step can use it: the
  // dependencies' install scripts, Ether's binary, the tests over other projects' releases.
  it("keep no token from a checkout for later steps", () => {
    const checkouts = steps.filter((step) => has(step, /^\s*(?:-\s+)?uses:\s*["']?actions\/checkout@/));
    assert.ok(checkouts.length > 5, "the steps are found");
    assert.deepEqual(checkouts.filter((step) => !has(step, /^\s+persist-credentials:\s*false\b/)).map((step) => step.at), []);
  });

  it("give the token to each step that pushes", () => {
    const pushes = steps.filter((step) => has(step, /^\s*git push\b/));
    assert.ok(pushes.length > 0, "the steps are found");
    const without = pushes.filter((step) => !has(step, /^\s+GH_TOKEN:/) || !has(step, /^\s*gh auth setup-git\b/));
    assert.deepEqual(without.map((step) => step.at), []);
  });
});
