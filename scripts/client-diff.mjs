// What changed between two versions of a client API the adapter answers, as Markdown.
//
// Usage:
//   node scripts/client-diff.mjs schema <old schema.generated.ts> <new schema.generated.ts>
//   node scripts/client-diff.mjs contract <old contract.json> <new contract.json>
//
// `schema`: Stash's output types as `scripts/generate-stash-schema.mjs` tables them: types,
// fields (with their GraphQL type), union and interface members, and enums added or removed.
// `contract`: a client's operations as `scripts/extract-client-contract.mjs` lists them:
// operations added or removed, and for the rest their variables and selected field paths.
// Prints "No changes." when there are none. Run by `scripts/client-check.sh`.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const [mode, oldPath, newPath] = process.argv.slice(2);
if (!["schema", "contract"].includes(mode) || !oldPath || !newPath) {
  console.error("usage: client-diff.mjs schema|contract <old> <new>");
  process.exit(2);
}

/** `before` and `after` as sorted lists of what was added and what was removed. */
function delta(before, after) {
  const was = new Set(before);
  const is = new Set(after);
  return {
    added: [...is].filter((x) => !was.has(x)).sort(),
    removed: [...was].filter((x) => !is.has(x)).sort(),
  };
}

const lines = [];
const code = (xs) => xs.map((x) => `\`${x}\``).join(", ");
/** One bullet per non-empty change. */
function report(label, { added, removed }) {
  if (added.length) lines.push(`- ${label} added: ${code(added)}`);
  if (removed.length) lines.push(`- ${label} removed: ${code(removed)}`);
}

if (mode === "schema") {
  const load = (path) => import(pathToFileURL(resolve(path)).href);
  const [a, b] = await Promise.all([load(oldPath), load(newPath)]);
  report("Types", delta(Object.keys(a.OBJECT_TYPES), Object.keys(b.OBJECT_TYPES)));
  for (const type of Object.keys(b.OBJECT_TYPES).sort()) {
    const was = a.OBJECT_TYPES[type];
    if (!was) continue;
    const is = b.OBJECT_TYPES[type];
    const fields = delta(Object.keys(was), Object.keys(is));
    const added = fields.added.map((f) => `${f}: ${is[f]}`);
    const changed = Object.keys(is)
      .filter((f) => f in was && was[f] !== is[f])
      .map((f) => `${f}: ${was[f]} → ${is[f]}`);
    if (added.length) lines.push(`- \`${type}\` fields added: ${code(added)}`);
    if (fields.removed.length) lines.push(`- \`${type}\` fields removed: ${code(fields.removed)}`);
    if (changed.length) lines.push(`- \`${type}\` fields retyped: ${code(changed)}`);
  }
  for (const name of Object.keys({ ...a.ABSTRACT_TYPES, ...b.ABSTRACT_TYPES }).sort()) {
    report(`\`${name}\` members`, delta(a.ABSTRACT_TYPES[name] ?? [], b.ABSTRACT_TYPES[name] ?? []));
  }
  report("Enums", delta(a.ENUM_TYPES, b.ENUM_TYPES));
} else {
  const load = (path) => JSON.parse(readFileSync(path, "utf8"));
  const [a, b] = [load(oldPath), load(newPath)];
  const byName = (c) => new Map(c.operations.map((op) => [op.name, op]));
  const [was, is] = [byName(a), byName(b)];
  const ops = delta([...was.keys()], [...is.keys()]);
  if (ops.added.length) lines.push(`- Operations added: ${ops.added.map((n) => `\`${n}\` (${is.get(n).kind}, ${is.get(n).rootFields.join(", ")})`).join(", ")}`);
  if (ops.removed.length) lines.push(`- Operations removed: ${code(ops.removed)}`);
  for (const [name, op] of [...is].sort(([x], [y]) => x.localeCompare(y))) {
    const old = was.get(name);
    if (!old) continue;
    report(`\`${name}\` variables`, delta(old.variables, op.variables));
    report(`\`${name}\` field paths`, delta(old.fieldPaths, op.fieldPaths));
  }
  for (const failure of b.summary.parseFailures) lines.push(`- Did not parse: \`${failure.file}\`: ${failure.error}`);
  for (const name of b.summary.withSchemaErrors) lines.push(`- Not valid against Stash's schema: \`${name}\``);
}

console.log(lines.length ? lines.join("\n") : "No changes.");
