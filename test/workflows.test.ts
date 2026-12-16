// Every action a workflow names is pinned to a full commit SHA. GitHub's own "require actions
// pinned to a full-length commit SHA" setting is off on this repository: it also refuses the
// actions other people's actions call by tag (StashFlow's stash-test-server calls actions/cache@v6),
// which stopped compat. This keeps the rule for what this repository names itself.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

const dir = new URL("../.github/workflows/", import.meta.url);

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
});
