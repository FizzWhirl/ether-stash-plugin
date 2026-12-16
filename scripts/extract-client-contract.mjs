// Extract the GraphQL contract a Stash client sends, from a checkout of its source.
//
// Usage:
//   node scripts/extract-client-contract.mjs <client-checkout> <schema.graphql> <out.json>
//
// Reads every `*.graphql` file and every Dart raw string (r'''…''') that parses as a GraphQL
// document, under `<client-checkout>/lib`. Each operation is validated against the schema
// and reduced to what the adapter must answer:
//   - its name, kind and variables (with types);
//   - its root fields;
//   - every field path it selects, with fragments expanded and `__typename` kept.
//
// The output is derived data (names and field paths), not the client's source text, so a
// GPL client's queries are not copied into this repository. Re-run it against a pinned tag
// to refresh the fixture.
//
// Needs the `graphql` package (`npm install graphql@16.15.0`, as client-check.sh installs it), resolved from the current directory
// or from NODE_PATH.

import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(join(process.cwd(), "noop.js"));
const { parse, buildSchema, validate, Kind, print } = require("graphql");

const [root, schemaPath, outPath] = process.argv.slice(2);
if (!root || !schemaPath || !outPath) {
  console.error("usage: extract-client-contract.mjs <client-checkout> <schema.graphql> <out.json>");
  process.exit(2);
}

/** Every file under `dir`, recursively. */
function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

const schemaText = readFileSync(schemaPath, "utf8");
const schema = buildSchema(schemaText, { assumeValidSDL: true });

/** Sources: whole `.graphql` files, and raw strings in Dart that parse as GraphQL. */
const sources = [];
for (const path of walk(join(root, "lib"))) {
  const rel = relative(root, path);
  if (path.endsWith(".graphql") && path !== schemaPath && !rel.endsWith("schema.graphql")) {
    sources.push({ file: rel, text: readFileSync(path, "utf8") });
  } else if (path.endsWith(".dart") && !path.endsWith(".g.dart") && !path.endsWith(".graphql.dart")) {
    const dart = readFileSync(path, "utf8");
    for (const match of dart.matchAll(/r'''([\s\S]*?)'''/g)) {
      const text = match[1];
      if (!/^\s*(query|mutation|subscription|fragment)\b/m.test(text)) continue;
      const line = dart.slice(0, match.index).split("\n").length;
      sources.push({ file: `${rel}:${line}`, text });
    }
  }
}

/** All fragment definitions, across every source, by name. */
const fragments = new Map();
const operations = [];
const failures = [];
for (const source of sources) {
  let doc;
  try {
    doc = parse(source.text);
  } catch (error) {
    failures.push({ file: source.file, error: String(error.message) });
    continue;
  }
  for (const def of doc.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) fragments.set(def.name.value, def);
    else if (def.kind === Kind.OPERATION_DEFINITION) operations.push({ def, file: source.file });
  }
}

/** Collect every fragment an operation needs, transitively. */
function neededFragments(node, seen = new Set()) {
  const visit = (n) => {
    if (!n || typeof n !== "object") return;
    if (n.kind === Kind.FRAGMENT_SPREAD && !seen.has(n.name.value)) {
      seen.add(n.name.value);
      visit(fragments.get(n.name.value));
    }
    for (const value of Object.values(n)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object" && value.kind) visit(value);
    }
  };
  visit(node);
  return seen;
}

/** Every selected field path, fragments expanded, e.g. `findScenes.scenes.studio.name`. */
function fieldPaths(selectionSet, prefix, out) {
  if (!selectionSet) return out;
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      const path = prefix ? `${prefix}.${sel.name.value}` : sel.name.value;
      out.add(path);
      fieldPaths(sel.selectionSet, path, out);
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      fieldPaths(sel.selectionSet, prefix, out);
    } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const frag = fragments.get(sel.name.value);
      if (frag) fieldPaths(frag.selectionSet, prefix, out);
    }
  }
  return out;
}

const result = [];
for (const { def, file } of operations) {
  const name = def.name?.value ?? "(anonymous)";
  const used = [...neededFragments(def)];
  const full = parse([print(def), ...used.map((f) => print(fragments.get(f)))].join("\n"));
  const errors = validate(schema, full).map((e) => e.message);
  result.push({
    name,
    kind: def.operation,
    file,
    variables: def.variableDefinitions.map((v) => `$${v.variable.name.value}: ${print(v.type)}`),
    rootFields: def.selectionSet.selections
      .filter((s) => s.kind === Kind.FIELD)
      .map((s) => s.name.value),
    fragments: used.sort(),
    fieldPaths: [...fieldPaths(def.selectionSet, "", new Set())].sort(),
    schemaErrors: errors,
  });
}
result.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));

const summary = {
  operations: result.length,
  queries: result.filter((r) => r.kind === "query").length,
  mutations: result.filter((r) => r.kind === "mutation").length,
  subscriptions: result.filter((r) => r.kind === "subscription").length,
  fragments: fragments.size,
  sources: sources.length,
  parseFailures: failures,
  withSchemaErrors: result.filter((r) => r.schemaErrors.length > 0).map((r) => r.name),
};
writeFileSync(outPath, JSON.stringify({ summary, operations: result }, null, 2) + "\n");
console.log(JSON.stringify(summary, null, 2));
