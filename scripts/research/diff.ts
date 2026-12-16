// Usage: node --experimental-strip-types scripts/research/diff.ts <harvest.json> <path to the other rule-f.ts>
import { readFileSync } from "node:fs";
import { releaseMatchesScene as now } from "../../src/matching/rule-f.ts";
// The rule to compare against: a path to another checkout's `src/matching/rule-f.ts` (say main's).
const { releaseMatchesScene: before } = (await import(process.argv[3]!)) as typeof import("../../src/matching/rule-f.ts");
const data = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as any[];
let gained = 0, lost = 0, scenesGained = 0;
for (const d of data) {
  const f0 = d.scene; const f = /^Vixen Media Group - /.test(f0.studio ?? "") ? { ...f0, studioAliases: [...f0.studioAliases, "Blacked", "Blacked Raw", "Deeper", "Milfy", "Slayed", "Tushy", "Tushy Raw", "Vixen", "Wifey"] /* its sister Studios, as the client would fill them */ } : f0; const seen = new Set<string>(); let any = false;
  const hadBefore = d.results.some((r: any) => before(f0, r.t));
  for (const r of d.results) {
    const a = before(f0, r.t), b = now(f, r.t);
    if (a === b) continue;
    if (b) gained++; else lost++;
    const k = r.t.replace(/\b(2160p|1080p|720p|480p|XviD|MP4|HEVC|x265|x264|WRB|PRT|XXX|iPT|Team|XvX|XC|NBQ|P2P|AV1|XLeech)\b|[\[\]._ -]/gi, "").toLowerCase();
    if (seen.has(k)) continue; seen.add(k);
    if (!any) { console.log(`\n#${d.i} ${f.studio} | ${f.date} | ${f.title} | ${(f.featured ?? []).slice(0, 3).join(", ")}${hadBefore ? "" : "   <-- Scene newly found"}`); any = true; if (!hadBefore && b) scenesGained++; }
    console.log(`   ${b ? "+" : "-"} ${r.t.slice(0, 130)}`);
  }
}
console.log(`\nreleases gained ${gained}, lost ${lost}; Scenes newly found ${scenesGained}`);
