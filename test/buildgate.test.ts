// The staleness gate is a mechanism, so it gets a test that fails when it stops being one.
//
// Why this file exists. `npm run check` runs `scripts/build.mjs --check`, and every doc in this
// repository says a stale bundle is "a plugin that installs and then runs last week's code".
// The check was nevertheless incapable of failing: `esbuild` writes `outfile` as part of
// building, so `--check` compared the artifact against the copy it had just written. Confirmed
// by changing a string that ships in the bundle — `--check` still reported "current". A second
// symptom hid the first: `npm run check` was silently *rebuilding* `dist/plugin.js`, so a
// working tree that had not been rebuilt looked clean afterwards.
//
// Two things are asserted, and they cover different halves of that:
//
//   1. `bundle()` builds with `write: false`, so checking cannot write.
//   2. `--check` really fails when a shipped string changes, which is the behaviour, not the
//      implementation. This runs the real script, because the defect was in the real script.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile, copyFile, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const SCRIPT = resolve(ROOT, "scripts/build.mjs");
const ARTIFACT = resolve(ROOT, "dist/plugin.js");
const BACKUP = resolve(ROOT, "dist/.plugin.js.buildgate-backup");

/** Run the real build script and report its exit code and output. */
function runBuild(args: readonly string[]): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(process.execPath, [SCRIPT, ...args], { cwd: ROOT }, (error, stdout, stderr) => {
      done({ code: error === null ? 0 : 1, out: `${stdout}${stderr}` });
    });
  });
}

describe("the bundle staleness gate", () => {
  let artifact = "";

  before(async () => {
    artifact = await readFile(ARTIFACT, "utf8");
    await copyFile(ARTIFACT, BACKUP);
  });

  after(async () => {
    // Restore the artifact, so a failing assertion in here cannot leave the tree modified and
    // make the *next* run of the gate fail for an unrelated reason.
    await copyFile(BACKUP, ARTIFACT);
    await rm(BACKUP, { force: true });
  });

  it("does not write the artifact while checking", async () => {
    // The check is asked first, and the artifact must be byte-identical afterwards. Without
    // `write: false` this is the assertion that fails.
    const before = await readFile(ARTIFACT, "utf8");
    await runBuild(["--check"]);
    assert.equal(await readFile(ARTIFACT, "utf8"), before);
  });

  it("passes when the artifact matches the sources", async () => {
    const { code, out } = await runBuild(["--check"]);
    assert.equal(code, 0, out);
    assert.match(out, /is current/);
  });

  it("fails when the artifact does not match the sources", async () => {
    // **The artifact, not a source file.** The first version of this test edited
    // `src/sources/bytes.ts` to prove the gate noticed. That is decidable, but it made the suite
    // flaky: `node --test` runs files in parallel, and several other test files import `bytes.ts`,
    // so a worker could load it mid-write and fail to resolve. Observed as "test/hostenvelope.test.ts"
    // failing only when run with the whole suite.
    //
    // Corrupting the built artifact proves the same thing — `--check` compares the two — with no
    // shared mutable state. A single appended byte is enough: it makes the file differ from what
    // the sources produce without making it unparseable, so the failure is the staleness check and
    // not a syntax error.
    await writeFile(ARTIFACT, `${artifact}\n// touched by test/buildgate.test.ts\n`, "utf8");

    const { code, out } = await runBuild(["--check"]);
    assert.equal(code, 1, `the gate accepted a stale artifact:\n${out}`);
    assert.match(out, /is stale/);

    await copyFile(BACKUP, ARTIFACT);
  });
});
