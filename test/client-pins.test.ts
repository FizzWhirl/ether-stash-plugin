// The Stash and StashFlow releases the adapter is checked against (`.github/stash-release`,
// `.github/stashflow-release`) name the files made from them, so a new release is compared with
// what the tests really use (`scripts/client-check.sh`, `compat/README.md`).

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { STASH_VERSION } from "../src/stash/graphql.ts";

const pin = (name: string) => readFileSync(new URL(`../.github/${name}`, import.meta.url), "utf8").trim();

describe("client pins", () => {
  it("answers GetVersion with the pinned Stash, whose schema the replies are filled from", () => {
    const stash = pin("stash-release");
    assert.equal(STASH_VERSION, stash);
    const generated = readFileSync(new URL("../src/stash/schema.generated.ts", import.meta.url), "utf8");
    assert.match(generated.split("\n")[0]!, new RegExp(`from stash-${stash.replace(/\./g, "\\.")}-schema\\.graphql\\.`));
  });

  it("has the pinned StashFlow's contract as a fixture", () => {
    assert.ok(existsSync(new URL(`./fixtures/stashflow-${pin("stashflow-release")}-contract.json`, import.meta.url)));
  });
});
