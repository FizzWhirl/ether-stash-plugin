// Every ThePornDB, Lookups, StashDB, Scope and Scene index key family the code writes is in the storage budget's table (`src/storage.ts`):
// the 10,000-key quota is shared, so a new family must be counted there (final review, 2026-12-19).

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

const SRC = join(import.meta.dirname, "..", "src");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
}

it("lists every theporndb/, lookups/, stashdb/, scope/ and scene-index/ key family in the storage budget", () => {
  // The table's keys: a literal one, or a family up to its first `<…>`.
  const listed = [...readFileSync(join(SRC, "storage.ts"), "utf8").matchAll(/`((?:theporndb|lookups|stashdb|scope|scene-index)\/[^`]*)`/g)].map((m) => m[1]!);
  const isListed = (f: string) => listed.some((k) => k === f || k === `${f}/` || (k.includes("<") && f.startsWith(k.slice(0, k.indexOf("<")))) || k.startsWith(`${f}/<`));
  const families = new Set<string>();
  for (const file of sources(SRC)) {
    // A key's literal start, up to its first interpolation: `"theporndb/merge/log"`, `` `theporndb/history/${…}` ``; never a file name.
    for (const m of readFileSync(file, "utf8").matchAll(/["`]((?:theporndb|lookups|stashdb|scope|scene-index)\/[a-z][a-z/-]*)(?![a-z/.-])/g)) families.add(m[1]!.replace(/\/$/, ""));
  }
  const unlisted = [...families].filter((f) => !isListed(f));
  assert.deepEqual(unlisted, [], "add each to the table in src/storage.ts, with its size");
});
