// Fails on look-alike copies of the repo's own files, such as `src/local/scan 2.ts`, on paths
// into a home folder in the repo's code, on a hand-written `kinds.browse` in a test, and on
// comments in `src` that tell history.
//
// On 2026-11-28, 40 of them appeared untracked beside the real files (iCloud's Desktop & Documents
// sync makes "<name> 2.<ext>" when it sees two versions). Nothing flagged them, and one could be
// typechecked, bundled or committed by mistake. A copy is a name ending in a space and a number
// before the extension, next to a file without it.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIRS = ["src", "test", "docs", "scripts", "compat", "bench", "assets", ".scratch", ".githooks"];
const TOP = ["manifest.json", "settings.schema.json", "package.json", "README.md", "CONTEXT.md", "CODING_STANDARDS.md", "CLAUDE.md", "NOTICE"];
const COPY = /^(.+) \d+(\.[^./]+)?$/;

const found = [];
function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const path = join(dir, e.name);
    if (e.isDirectory()) walk(path);
    const m = COPY.exec(e.name);
    if (m && existsSync(join(dir, m[1] + (m[2] ?? "")))) found.push(relative(ROOT, path));
  }
}
for (const d of DIRS) if (existsSync(join(ROOT, d))) walk(join(ROOT, d));
for (const name of readdirSync(ROOT)) {
  const m = COPY.exec(name);
  if (m && TOP.includes(m[1] + (m[2] ?? ""))) found.push(name);
}

// A path into somebody's home folder in the repo's own code works on one machine, breaks when a
// worktree goes, and publishes the folder's name (2026-11-28: research scripts imported
// `/Users/<name>/…/.claude/worktrees/<branch>/src/…`). Docs may quote such paths; code may not.
const CODE_DIRS = ["src", "test", "scripts", "compat", "bench", ".githooks"];
const CODE = /\.(?:ts|mjs|js|py|sh)$|^pre-commit$/;
const HOME_PATH = /(?:\/Users|\/home)\/[A-Za-z0-9._-]+\//;
const homePaths = [];
function scan(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git" || e.name === "captures") continue;
    const path = join(dir, e.name);
    if (e.isDirectory()) scan(path);
    else if (CODE.test(e.name) && relative(ROOT, path) !== "scripts/check-files.mjs") {
      readFileSync(path, "utf8").split("\n").forEach((line, i) => {
        if (HOME_PATH.test(line)) homePaths.push(`${relative(ROOT, path)}:${i + 1}`);
      });
    }
  }
}
for (const d of CODE_DIRS) if (existsSync(join(ROOT, d))) scan(join(ROOT, d));
if (homePaths.length > 0) {
  console.error(`Paths into a home folder in code; make them relative, or take them as an argument:\n  ${homePaths.join("\n  ")}`);
  process.exit(1);
}

// A test that stands in for Ether's `kinds.browse` by hand answers as its author thought Ether
// does. On 2026-11-29 one such double matched 0 in a number range and another knew neither the
// `index` sort nor Ether's cursors, so sorts passed their tests and took 30 s on live. Ether's
// browse as measured is `src/testing/ether-browse.ts`: a test with a `browse:` of its own uses it,
// or is one of these, written before the rule (move one over when you next change it).
const OWN_BROWSE = new Set(["inline-words.test.ts", "local-auto-fill.test.ts", "local-deleted-scene.test.ts", "local-editor.test.ts", "local-exclusions.test.ts", "local-fold.test.ts", "local-frames.test.ts", "local-ignored.test.ts", "local-library.test.ts", "local-missing.test.ts", "local-moves.test.ts", "local-pictures.test.ts", "local-scene-ids.test.ts", "local-scenes.test.ts", "local-stashflow-edits.test.ts", "local-versions.test.ts", "logos.test.ts", "looks-search.test.ts", "release-choice.test.ts", "title-search.test.ts", "understand.test.ts", "words.test.ts"]);
const ownBrowse = [];
for (const name of existsSync(join(ROOT, "test")) ? readdirSync(join(ROOT, "test")) : []) {
  if (!name.endsWith(".test.ts") || OWN_BROWSE.has(name)) continue;
  const text = readFileSync(join(ROOT, "test", name), "utf8");
  if (/\bbrowse: \(/.test(text) && !text.includes("etherBrowse")) ownBrowse.push(`test/${name}`);
}
if (ownBrowse.length > 0) {
  console.error(`A hand-written kinds.browse in a test; use etherBrowse (src/testing/ether-browse.ts):\n  ${ownBrowse.join("\n  ")}`);
  process.exit(1);
}

// A comment says why the code is as it is now; what it was before belongs in
// `docs/agents/tickets-log.md` or the commit (CODING_STANDARDS.md). On 2026-11-29 review found three
// comments telling history ("what the line used to carry", "which left the Local library page").
// Only phrases that are history whatever surrounds them: "used to" as a past habit (not "is used
// to", "only used to"), "formerly", "previously", "which left", "was renamed", "was moved to",
// "before gender words" (a feature named as a point in time).
const HISTORY = /(?<!\b(?:is|are|be|being|only|never|not|was|were) )\bused to\b|\bformerly\b|\bpreviously\b|\bwhich left\b|\bwas renamed\b|\bwas moved to\b|\bbefore gender words\b/i;
const COMMENT = /^\s*(?:\/\/|\/?\*)/;
const history = [];
function scanComments(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) scanComments(path);
    else if (e.name.endsWith(".ts")) {
      readFileSync(path, "utf8").split("\n").forEach((line, i) => {
        if (COMMENT.test(line) && HISTORY.test(line)) history.push(`${relative(ROOT, path)}:${i + 1}`);
      });
    }
  }
}
if (existsSync(join(ROOT, "src"))) scanComments(join(ROOT, "src"));
if (history.length > 0) {
  console.error(`Comments that tell what the code was; say why it is as it is now, and put history in docs/agents/tickets-log.md:\n  ${history.join("\n  ")}`);
  process.exit(1);
}

if (found.length > 0) {
  console.error(`Copies of repo files (iCloud or a Finder duplicate?); remove them or move them out:\n  ${found.join("\n  ")}`);
  process.exit(1);
}
