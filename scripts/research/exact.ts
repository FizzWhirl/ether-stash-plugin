// Usage: node --experimental-strip-types scripts/research/exact.ts <harvest.json> <set,set,…>
import { readFileSync } from "node:fs";
import { dateNear, releaseMatchesScene, titleMatches } from "../../src/matching/rule-f.ts";
const data = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as any[];
const sets = new Set(process.argv[3]!.split(","));
const norm = (t: string) => t.replace(/\b(2160p|1080p|720p|480p|XviD|MP4|HEVC|x265|x264|WRB|PRT|XXX|iPT|Team|XvX|XC|TGxXX|HD|WEBRip|SD|KTR|NBQ|P2P|GAPFiLL|INTERNAL)\b|[\[\]._ -]/gi, "").toLowerCase();
for (const d of data) {
  const f = d.scene;
  if (!sets.has(f.set)) continue;
  if (d.results.some((r: any) => releaseMatchesScene(f, r.t))) continue;
  const tw = f.title.toLowerCase().split(/[^a-z0-9]+/).filter((w: string) => w.length > 3);
  const rows = d.results.filter((r: any) => dateNear(f.date, r.t, 1) || titleMatches(f, r.t) || (tw.length && tw.filter((w: string) => r.t.toLowerCase().includes(w)).length >= Math.min(2, tw.length)));
  const seen = new Set<string>();
  console.log(`\n#${d.i} ${f.studio} | ${f.date} | ${f.title} | ${(f.featured ?? []).slice(0, 3).join(", ")}  (${d.results.length} results)`);
  for (const r of rows) { const k = norm(r.t); if (seen.has(k)) continue; seen.add(k); if (seen.size > 9) break; console.log(`    [${[...new Set(r.q.map((i: number) => d.queries[i].idea))].join(",")}] ${r.t.slice(0, 120)}`); }
}
