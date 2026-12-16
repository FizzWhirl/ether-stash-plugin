// Time Ether's filter lists and filtered browse pages for one library, against ADR-0003's
// thresholds.
//
//   ETHER_URL=http://host:port ETHER_TOKEN=<owner token> node bench/synthetic-items/time-library.mjs
//       times the "Synthetic items" library (found by name)
//
//   ... node bench/synthetic-items/time-library.mjs --library 3 --facets genre,year
//       times another library (e.g. your movies) on the given fields, as the hardware check
//
// Routes (Ether v0.3.14, internal/app/libraries_console.go), under /ether/api/libraries:
//   GET /{id}/facets/{field}?limit=500                 a filter list, as the console opens it
//   GET /{id}/items?limit=60&facet.<field>=<value>     a filtered browse page
// Both need the owner's token, sent as `Authorization: Bearer` (internal/admin/auth.go).
//
// Thresholds (docs/adr/0003-whole-stashdb-in-ether.md): a filter list at or over 1 s, or a
// filtered browse page at or over 500 ms, triggers the fallback. Each request runs REPEAT times
// and the median is judged, so one cold-cache outlier does not decide it; the max is reported.

const base = (process.env.ETHER_URL ?? "").replace(/\/+$/, "");
const token = process.env.ETHER_TOKEN ?? "";
if (!base || !token) {
  console.error("Set ETHER_URL (e.g. http://192.168.1.10:8080) and ETHER_TOKEN (the owner's token).");
  process.exit(2);
}

const args = process.argv.slice(2);
const arg = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const REPEAT = Number(arg("--repeat") ?? 5);
const LIST_LIMIT_MS = 1000;
const BROWSE_LIMIT_MS = 500;
const PAGE = 60;

async function get(path) {
  const started = performance.now();
  const res = await fetch(`${base}/ether/api/libraries${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  const text = await res.text();
  const ms = performance.now() - started;
  if (!res.ok) throw new Error(`${res.status} on ${path}: ${text.slice(0, 200)}`);
  return { ms, body: text ? JSON.parse(text) : null };
}

async function timed(path) {
  const runs = [];
  let body = null;
  for (let i = 0; i < REPEAT; i++) {
    const r = await get(path);
    runs.push(r.ms);
    body = r.body;
  }
  runs.sort((a, b) => a - b);
  return { median: runs[Math.floor(runs.length / 2)], max: runs[runs.length - 1], body };
}

async function findLibrary() {
  const explicit = arg("--library");
  const { body } = await get("/");
  const libs = body?.libraries ?? [];
  const lib = explicit
    ? libs.find((l) => String(l.id) === explicit)
    : libs.find((l) => l.name === "Synthetic items" || l.pluginId === "local.bench.synthetic-items");
  if (!lib) {
    console.error(`Library not found. Libraries: ${libs.map((l) => `${l.id}=${l.name}`).join(", ")}`);
    process.exit(2);
  }
  return lib;
}

const rows = [];
function record(kind, label, result, limit) {
  const verdict = result.median >= limit ? "FAIL" : "ok";
  rows.push({ kind, label, medianMs: Math.round(result.median), maxMs: Math.round(result.max), limitMs: limit, verdict });
  console.log(`${verdict.padEnd(4)} ${kind.padEnd(7)} ${label.padEnd(44)} median ${String(Math.round(result.median)).padStart(6)} ms   max ${String(Math.round(result.max)).padStart(6)} ms`);
}

const lib = await findLibrary();
const facets = (arg("--facets") ?? "studio,performers,tags,available,hinted,year").split(",");
console.log(`Library ${lib.id} "${lib.name}"${lib.itemCount != null ? `, ${lib.itemCount} items` : ""}; ${REPEAT} runs each\n`);

// Filter lists, keeping each one's values to build realistic filters from.
const values = {};
for (const field of facets) {
  const r = await timed(`/${lib.id}/facets/${encodeURIComponent(field)}?limit=500`);
  values[field] = r.body?.values ?? [];
  record("list", `${field} (${values[field].length}${r.body?.truncated ? "+, truncated" : ""} values)`, r, LIST_LIMIT_MS);
}

// Browse pages: unfiltered, then one common and one rare value per field, then a combination.
const browse = async (label, query) => {
  const r = await timed(`/${lib.id}/items?limit=${PAGE}${query ? `&${query}` : ""}`);
  record("browse", label, r, BROWSE_LIMIT_MS);
};
await browse("unfiltered", "");
const pick = (field, which) => {
  const list = values[field] ?? [];
  if (list.length === 0) return null;
  const byCount = [...list].sort((a, b) => b.count - a.count);
  return which === "common" ? byCount[0].value : byCount[byCount.length - 1].value;
};
for (const field of facets) {
  for (const which of ["common", "rare"]) {
    const v = pick(field, which);
    if (v != null) await browse(`${field} = ${which} (${v})`, `facet.${field}=${encodeURIComponent(v)}`);
  }
}
const a = facets[0];
const b = facets.find((f) => f !== a && (values[f] ?? []).length > 0);
if (a && b && pick(a, "common") != null && pick(b, "common") != null) {
  await browse(`${a} + ${b} (both common)`, `facet.${a}=${encodeURIComponent(pick(a, "common"))}&facet.${b}=${encodeURIComponent(pick(b, "common"))}`);
}
const q = arg("--search") ?? "water";
await browse(`search "${q}"`, `q=${encodeURIComponent(q)}`);

const failed = rows.filter((r) => r.verdict === "FAIL");
console.log(`\n${failed.length === 0 ? "All within thresholds." : `${failed.length} over threshold: ADR-0003's fallback applies (unless the hardware check also fails).`}`);
const out = arg("--out");
if (out) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), base, library: { id: lib.id, name: lib.name, itemCount: lib.itemCount }, repeat: REPEAT, rows }, null, 2) + "\n");
  console.log(`Wrote ${out}`);
}
process.exitCode = failed.length === 0 ? 0 : 1;
