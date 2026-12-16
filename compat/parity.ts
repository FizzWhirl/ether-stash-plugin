// Reply shapes, a real Stash against the adapter, for the calls StashFlow made to each.
//
//   node compat/parity.ts <stash.jsonl> <adapter.jsonl> [--baseline <file>] [--update]
//
// Both files are compat/record.ts recordings of the same StashFlow run (compat/stashflow), one
// against each server. A reply's shape is every JSON path under `data` and the types found there,
// array elements merged into `[]`, all replies of one operation together. A difference is reported
// when Stash has a path with a non-null value and the adapter:
//   missing  has no such path,
//   null     answers it only null (a model that declares the field non-null fails on it),
//   type     answers another type;
// and when Stash answers an operation without errors and the adapter with one (`error`).
// The adapter having more than Stash, or a value where Stash has null, is not a difference.
//
// Known differences are listed in the baseline, one per line (`#` lines say why), so the check fails only on a new
// one, and says which listed ones are gone. `--update` rewrites the baseline from this run.

import { existsSync, readFileSync, writeFileSync } from "node:fs";

type Shape = Map<string, Set<string>>;
interface Exchange {
  operationName: string | null;
  reply: { data?: unknown; errors?: { message?: string }[] };
}

const args = process.argv.slice(2);
const [stashFile, adapterFile] = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--baseline");
const at = args.indexOf("--baseline");
const baselineFile = at >= 0 ? args[at + 1]! : new URL("./stash-parity-baseline.txt", import.meta.url).pathname;
if (!stashFile || !adapterFile) {
  console.error("usage: node compat/parity.ts <stash.jsonl> <adapter.jsonl> [--baseline <file>] [--update]");
  process.exit(2);
}

function read(file: string): Exchange[] {
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Exchange);
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function walk(value: unknown, path: string, shape: Shape): void {
  const types = shape.get(path) ?? new Set<string>();
  types.add(typeOf(value));
  shape.set(path, types);
  if (Array.isArray(value)) for (const item of value) walk(item, `${path}[]`, shape);
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, path ? `${path}.${k}` : k, shape);
}

/** Per operation: the merged shape of its replies' data, and whether any reply carried errors. */
function shapes(exchanges: Exchange[]): Map<string, { shape: Shape; errors: string[] }> {
  const out = new Map<string, { shape: Shape; errors: string[] }>();
  for (const { operationName, reply } of exchanges) {
    const name = operationName ?? "(anonymous)";
    const entry = out.get(name) ?? { shape: new Map<string, Set<string>>(), errors: [] as string[] };
    if (reply.data != null) walk(reply.data, "", entry.shape);
    for (const e of reply.errors ?? []) entry.errors.push(e.message ?? "?");
    out.set(name, entry);
  }
  return out;
}

const stash = shapes(read(stashFile));
const adapter = shapes(read(adapterFile));
// Nothing to compare is a failed run, not parity.
for (const [label, recorded] of [["Stash", stash], ["the adapter", adapter]] as const) {
  if (![...recorded.values()].some((r) => r.shape.size > 0)) {
    console.log(`No reply with data was recorded from ${label}: nothing to compare.`);
    process.exit(1);
  }
}
const found: string[] = [];
for (const [name, { shape, errors }] of [...stash].sort(([a], [b]) => a.localeCompare(b))) {
  const ours = adapter.get(name);
  if (!ours) {
    found.push(`${name}: not asked of the adapter`);
    continue;
  }
  if (!errors.length && ours.errors.length) found.push(`${name}: error (${ours.errors[0]})`);
  for (const [path, types] of [...shape].sort(([a], [b]) => a.localeCompare(b))) {
    if (!path) continue;
    const real = [...types].filter((t) => t !== "null");
    if (!real.length) continue;
    const theirs = ours.shape.get(path);
    if (!theirs) found.push(`${name} ${path}: missing`);
    else if ([...theirs].every((t) => t === "null")) found.push(`${name} ${path}: null`);
    else if (!real.some((t) => theirs.has(t))) found.push(`${name} ${path}: type (${real.join("|")} in Stash, ${[...theirs].join("|")} here)`);
  }
}

// A path under one already reported missing or null adds nothing: keep the outermost.
const reported = found.filter((line) => {
  const m = /^(\S+) (\S+): (missing|null)$/.exec(line);
  if (!m) return true;
  return !found.some((other) => {
    const o = /^(\S+) (\S+): (missing|null)$/.exec(other);
    return o !== null && o[1] === m[1] && o[2] !== m[2] && (m[2]!.startsWith(`${o[2]}.`) || m[2]!.startsWith(`${o[2]}[]`));
  });
});

if (args.includes("--update")) {
  writeFileSync(baselineFile, reported.join("\n") + (reported.length ? "\n" : ""));
  console.log(`baseline rewritten: ${reported.length} known differences`);
  process.exit(0);
}

const known = new Set(existsSync(baselineFile) ? readFileSync(baselineFile, "utf8").split("\n").filter((l) => l && !l.startsWith("#")) : []);
const fresh = reported.filter((line) => !known.has(line));
const gone = [...known].filter((line) => !reported.includes(line));

console.log(`### Parity with Stash\n`);
console.log(`${reported.length} differences, ${reported.length - fresh.length} of them known (\`compat/stash-parity-baseline.txt\`).\n`);
if (fresh.length) console.log(`**New:**\n\n${fresh.map((l) => `- \`${l}\``).join("\n")}\n`);
if (gone.length) console.log(`**Gone (take them out of the baseline):**\n\n${gone.map((l) => `- \`${l}\``).join("\n")}\n`);
process.exit(fresh.length ? 1 : 0);
