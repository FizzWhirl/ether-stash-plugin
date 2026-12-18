// Who claims a file the folder scan reads, in order (#165, `src/local/claim.ts`). The behaviour of
// each step is tested through the scan (test/local-*.test.ts); this pins the order the module
// header documents, so a step moved is a step someone meant to move.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CLAIM_ORDER } from "../src/local/claim.ts";

describe("the folder scan's claim order", () => {
  it("is returned, read, paired, Ignored, a Catalogue source, moved, copied, identified", () => {
    assert.deepEqual(
      CLAIM_ORDER.map((step) => step.name),
      ["returned", "read", "paired", "ignored", "needsCatalogueSource", "moved", "copied", "identified"],
    );
  });
});
