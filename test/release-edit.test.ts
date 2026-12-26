// What scripts/release.sh and the release workflow write for a release (scripts/release-edit.ts):
// the manifest's version, the CHANGELOG's section, and the text an Owner reads on the release.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { compareVersions, moveUnreleased, refusal, releaseBody, section, setVersion } from "../scripts/release-edit.ts";

const CHANGELOG = `# Changelog

Intro.

## [Unreleased]

- Saving works again.
- A second line.

## [1.0.0-rc.20] - 2026-12-15

- Needs Ether v0.4.1.

## [1.0.0-rc.2] - 2026-12-10

- Older.
`;
const MANIFEST = `{
  "id": "community.example.thing",
  "version": "1.0.0-rc.20",
  "minEther": "0.4.1",
  "ether": { "runtime": { "version": "1" } }
}
`;

describe("a release's edits", () => {
  it("orders versions as Ether does: a release candidate before its release, rc.9 before rc.10", () => {
    const ordered = ["0.9.9", "1.0.0-rc.2", "1.0.0-rc.9", "1.0.0-rc.10", "1.0.0-rc.20", "1.0.0", "1.0.1-rc.1", "1.0.1", "1.1.0", "2.0.0"];
    for (let i = 0; i < ordered.length; i++) {
      for (let j = 0; j < ordered.length; j++) assert.equal(compareVersions(ordered[i]!, ordered[j]!), Math.sign(i - j), `${ordered[i]} against ${ordered[j]}`);
    }
    assert.equal(compareVersions("1.0.0-alpha", "1.0.0-1"), 1, "a word comes after a number");
    assert.equal(compareVersions("1.0.0-rc", "1.0.0-rc.1"), -1, "fewer parts come first");
    assert.throws(() => compareVersions("1.0", "1.0.0"), /not a version: 1\.0$/);
  });

  it("refuses a version that is not above the manifest's, one already in the CHANGELOG, and an empty Unreleased", () => {
    assert.equal(refusal(MANIFEST, CHANGELOG, "1.0.0-rc.21"), undefined);
    assert.equal(refusal(MANIFEST, CHANGELOG, "1.0.0"), undefined);
    assert.match(refusal(MANIFEST, CHANGELOG, "1.0.0-rc.20")!, /is not above manifest\.json's 1\.0\.0-rc\.20/);
    assert.match(refusal(MANIFEST, CHANGELOG, "1.0.0-rc.3")!, /is not above/);
    assert.match(refusal(MANIFEST, CHANGELOG, "v1.0.0")!, /not a version/);
    assert.match(refusal(MANIFEST.replace("rc.20", "rc.1"), CHANGELOG, "1.0.0-rc.2")!, /already has a section for 1\.0\.0-rc\.2/);
    const empty = CHANGELOG.replace("- Saving works again.\n- A second line.\n\n", "");
    assert.match(refusal(MANIFEST, empty, "1.0.0")!, /nothing under "Unreleased"/);
  });

  it("moves the Unreleased lines under the version and its date, leaving Unreleased empty", () => {
    const moved = moveUnreleased(CHANGELOG, "1.0.0", "2026-12-20");
    assert.ok(moved.includes("## [Unreleased]\n\n## [1.0.0] - 2026-12-20\n\n- Saving works again.\n- A second line.\n\n## [1.0.0-rc.20] - 2026-12-15\n"));
    assert.equal(section(moved, "Unreleased"), "");
    assert.equal(section(moved, "1.0.0"), "- Saving works again.\n- A second line.");
    assert.equal(moved.length, CHANGELOG.length + "## [1.0.0] - 2026-12-20\n\n".length, "nothing else changes");
    assert.throws(() => moveUnreleased(moved, "1.0.1", "2026-12-21"), /nothing under "Unreleased"/);
    assert.throws(() => moveUnreleased(CHANGELOG, "1.0.0", "20 Dec"), /not a date/);
  });

  it("reads one version's section, not a longer version that starts the same", () => {
    assert.equal(section(CHANGELOG, "1.0.0-rc.2"), "- Older.");
    assert.equal(section(CHANGELOG, "1.0.0-rc.20"), "- Needs Ether v0.4.1.");
    assert.equal(section(CHANGELOG, "1.0.0"), "");
  });

  it("sets the manifest's own version and changes nothing else", () => {
    const next = setVersion(MANIFEST, "1.0.0");
    assert.equal(next, MANIFEST.replace('"version": "1.0.0-rc.20"', '"version": "1.0.0"'));
    assert.equal(JSON.parse(next).ether.runtime.version, "1", "a nested version is not the plugin's");
    assert.throws(() => setVersion('{ "name": "x" }', "1.0.0"), /no top-level/);
  });

  it("ends the release's text with the Ether it needs", () => {
    assert.equal(releaseBody("\n- One.\n- Two.\n\n", "v0.4.1"), "- One.\n- Two.\n\nRequires Ether v0.4.1 or later.\n");
  });

  // A release page draws every newline of its text as a line break (v1.0.0's notes broke
  // mid-sentence), so the CHANGELOG's wrapped lines are joined.
  it("joins the CHANGELOG's wrapped lines, keeping paragraphs, list items, headings and code", () => {
    const notes = [
      "The first public release. It turns Ether",
      "into a Stash server.",
      "",
      "- **One:** a wrapped",
      "  item.",
      "- Two.",
      "1. A numbered",
      "   item.",
      "### A heading",
      "```",
      "kept",
      "  as is",
      "```",
      "A hard break  ",
      "stays.",
    ].join("\n");
    assert.equal(
      releaseBody(notes, "v0.4.1"),
      [
        "The first public release. It turns Ether into a Stash server.",
        "",
        "- **One:** a wrapped item.",
        "- Two.",
        "1. A numbered item.",
        "### A heading",
        "```",
        "kept",
        "  as is",
        "```",
        "A hard break  ",
        "stays.",
        "",
        "Requires Ether v0.4.1 or later.",
        "",
      ].join("\n"),
    );
  });

  it("fits this repository's own manifest and CHANGELOG", () => {
    const manifest = readFileSync(new URL("../manifest.json", import.meta.url), "utf8");
    const changelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
    const version = JSON.parse(manifest).version as string;
    assert.equal(setVersion(manifest, version), manifest);
    assert.ok(changelog.includes("\n## [Unreleased]\n"), 'CHANGELOG.md keeps its "Unreleased" heading');
    // The version the manifest carries has its section, unless its lines still wait under Unreleased.
    assert.ok(section(changelog, version) || section(changelog, "Unreleased"), `a section for ${version}`);
  });
});
