// What a release changes in the tree, and what it says on GitHub: the manifest's version, the
// CHANGELOG's "Unreleased" lines moved under the version, and the release's text. One place, so
// scripts/release.sh (the Owner's machine) and .github/workflows/release.yml write the same.
//
//   node scripts/release-edit.ts check <version>            may this version be released from this tree?
//   node scripts/release-edit.ts apply <version> <date>     write manifest.json and CHANGELOG.md
//   node scripts/release-edit.ts body <version>             the release's text, from the version's section
//   node scripts/release-edit.ts body <version> --unreleased   the same from "Unreleased", before `apply`

import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*))?$/;

/** Semantic Versioning's order: 1.0.0-rc.9 < 1.0.0-rc.10 < 1.0.0 < 1.0.1. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [VERSION.exec(a), VERSION.exec(b)];
  if (!x || !y) throw new Error(`not a version: ${x ? b : a}`);
  for (const i of [1, 2, 3]) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return Math.sign(d);
  }
  // A version with a pre-release part comes before the same version without one.
  if (!x[4] || !y[4]) return x[4] ? -1 : y[4] ? 1 : 0;
  const [p, q] = [x[4].split("."), y[4].split(".")];
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    const [s, t] = [p[i], q[i]];
    if (s === undefined || t === undefined) return s === undefined ? -1 : 1;
    const [m, n] = [/^\d+$/.test(s), /^\d+$/.test(t)];
    if (m && n && Number(s) !== Number(t)) return Math.sign(Number(s) - Number(t));
    if (m !== n) return m ? -1 : 1; // a number comes before a word
    if (!m && s !== t) return s < t ? -1 : 1;
  }
  return 0;
}

/** The lines under a `## [<name>]` heading, up to the next one, without the blank lines around them. */
export function section(changelog: string, name: string): string {
  const lines = changelog.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`## [${name}]`));
  if (start < 0) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("## ["));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
}

/** The CHANGELOG with "Unreleased" emptied and its lines under `## [<version>] - <date>`. */
export function moveUnreleased(changelog: string, version: string, date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`not a date: ${date}`);
  if (changelog.includes(`\n## [${version}]`)) throw new Error(`CHANGELOG.md already has a section for ${version}`);
  if (!section(changelog, "Unreleased")) throw new Error('CHANGELOG.md has nothing under "Unreleased": a release with no line says nothing to an Owner');
  const heading = "## [Unreleased]\n";
  const at = changelog.indexOf(heading);
  const after = changelog.slice(at + heading.length).replace(/^\n*/, "");
  return `${changelog.slice(0, at)}${heading}\n## [${version}] - ${date}\n\n${after}`;
}

/** manifest.json with its own `version` set, and not one other byte changed. */
export function setVersion(manifest: string, version: string): string {
  const line = /^ {2}"version": "[^"\n]*",$/m;
  if (!line.test(manifest)) throw new Error('manifest.json has no top-level `"version": "…",` line');
  const next = manifest.replace(line, `  "version": "${version}",`);
  if (JSON.parse(next).version !== version) throw new Error("manifest.json's version did not take the new value");
  return next;
}

/** A release's text on GitHub: what changed, then the oldest Ether it installs on. */
export function releaseBody(notes: string, etherPin: string): string {
  return `${unwrap(notes.trim())}\n\nRequires Ether ${etherPin} or later.\n`;
}

const BLOCK_START = /^\s*([-*+] |\d+[.)] |#|>|\||```)/;

/**
 * The CHANGELOG wraps its lines; a release page draws each newline as a line break. A line that
 * continues the one before (neither blank nor the start of a block, the one before not ending in a
 * hard break) is joined to it; code fences are left as they are.
 */
function unwrap(text: string): string {
  const out: string[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    const fence = line.trimStart().startsWith("```");
    const previous = out.at(-1);
    const continues =
      !fenced && !fence && previous !== undefined && previous.trim() !== "" && line.trim() !== "" &&
      !BLOCK_START.test(line) && !previous.trimStart().startsWith("```") && !/( {2}|\\)$/.test(previous);
    if (continues) out[out.length - 1] = `${previous} ${line.trim()}`;
    else out.push(line);
    if (fence) fenced = !fenced;
  }
  return out.join("\n");
}

/** Why this version cannot be released from this manifest and CHANGELOG, or nothing. */
export function refusal(manifest: string, changelog: string, version: string): string | undefined {
  if (!VERSION.test(version)) return `not a version: ${version} (as 1.2.3 or 1.2.3-rc.1)`;
  const current = JSON.parse(manifest).version as string;
  if (compareVersions(version, current) <= 0) return `${version} is not above manifest.json's ${current}: Ether replaces an installed plugin only with a higher version`;
  if (changelog.includes(`\n## [${version}]`)) return `CHANGELOG.md already has a section for ${version}`;
  if (!section(changelog, "Unreleased")) return 'CHANGELOG.md has nothing under "Unreleased": a release with no line says nothing to an Owner';
  return undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = new URL("..", import.meta.url);
  const read = (path: string) => readFileSync(new URL(path, root), "utf8");
  const [command, version = "", extra = ""] = process.argv.slice(2);
  const fail = (message: string): never => {
    console.error(message);
    process.exit(1);
  };
  try {
    if (command === "check" && version) {
      const why = refusal(read("manifest.json"), read("CHANGELOG.md"), version);
      if (why) fail(why);
    } else if (command === "apply" && version && extra) {
      const why = refusal(read("manifest.json"), read("CHANGELOG.md"), version);
      if (why) fail(why);
      writeFileSync(new URL("CHANGELOG.md", root), moveUnreleased(read("CHANGELOG.md"), version, extra));
      writeFileSync(new URL("manifest.json", root), setVersion(read("manifest.json"), version));
    } else if (command === "body" && version && (extra === "" || extra === "--unreleased")) {
      const notes = section(read("CHANGELOG.md"), extra ? "Unreleased" : version);
      if (!notes) fail(`CHANGELOG.md has no lines under ${extra ? '"Unreleased"' : `a section for ${version}`}`);
      process.stdout.write(releaseBody(notes, read(".github/ether-release").trim()));
    } else {
      fail("usage: node scripts/release-edit.ts check <version> | apply <version> <YYYY-MM-DD> | body <version> [--unreleased]");
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
