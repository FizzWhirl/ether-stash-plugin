// The glossary's _Avoid_ phrases in the lines a commit adds to `src`, the manifest and the settings
// schema (CODING_STANDARDS.md, "Domain words from CONTEXT.md"). Run by the pre-commit hook on the
// staged change; `node scripts/check-avoid-words.mjs <base>` checks a branch against <base>.
//
// Only phrases of two or more words: a single word ("age", "site", "link") has honest uses that
// only a reader can tell apart, and stays the reviewer's. Only added lines: a name that was there
// before its word became one to avoid stays until that code is reshaped. A phrase that names
// StashFlow's own thing ("Performer age filter", "the app's Performer age") is the app's word.
//
// On 2026-11-30 review found "performer age" in a refusal a Viewer reads, in a function the change
// had rewritten.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const base = process.argv[2];
const phrases = [...readFileSync(resolve(ROOT, "CONTEXT.md"), "utf8").matchAll(/^_Avoid_: (.+)$/gm)]
  .flatMap((m) => m[1].split(",").map((s) => s.trim()))
  .filter((p) => /^[a-z]+(?:[ -][a-z]+)+$/i.test(p));
const AVOID = new RegExp(`(?<!\\b(?:app's|Stash's|StashFlow's) )\\b(${phrases.map((p) => p.replace(/[ -]/g, "[ -]")).join("|")})\\b(?! (?:filter|sort)\\b)`, "i");

const diff = execFileSync("git", ["diff", "-U0", "--no-color", ...(base ? [`${base}...HEAD`] : ["--cached"]), "--", "src", "manifest.json", "settings.schema.json"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const found = [];
let file = "";
let line = 0;
for (const l of diff.split("\n")) {
  if (l.startsWith("+++ ")) file = l.slice(6);
  else if (l.startsWith("@@")) line = Number(/\+(\d+)/.exec(l)?.[1] ?? 0);
  else if (l.startsWith("+")) {
    const m = AVOID.exec(l.slice(1));
    if (m) found.push(`${file}:${line}  "${m[1]}"`);
    line++;
  }
}
if (found.length > 0) {
  console.error(`Words CONTEXT.md says to avoid, in lines this change adds (use the glossary's term):\n  ${found.join("\n  ")}`);
  process.exit(1);
}
