// Usage: node --experimental-strip-types scripts/research/analyse.ts <harvest.json> [all|gaps|<set>]
import { readFileSync } from "node:fs";
import { dateNear, performerMatches, releaseMatchesScene, studioMatches, titleMatches } from "../../src/matching/rule-f.ts";
const data = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as any[];
const verbose = process.argv[3] ?? "";
const bySet = new Map<string, any>();
for (const d of data) {
  const f = d.scene;
  const nToday = d.queries.filter((q: any) => q.idea === "today").length;
  const rows = d.results.map((r: any) => {
    const today = r.q.some((i: number) => i < nToday);
    const ideas = [...new Set(r.q.map((i: number) => d.queries[i].idea))];
    const match = releaseMatchesScene(f, r.t);
    const exact = dateNear(f.date, r.t, 0), near = dateNear(f.date, r.t, 2);
    const perf = performerMatches(f, r.t), title = titleMatches(f, r.t), studio = studioMatches(f, r.t);
    // Loose oracle, for hand review: the day and a performer or the title; or performer and title.
    const plausible = (near && (perf || title)) || (perf && title);
    return { ...r, today, ideas, match, exact, near, perf, title, studio, plausible };
  });
  const foundToday = rows.some((r: any) => r.match && r.today);
  const foundAny = rows.some((r: any) => r.match);
  const plausibleAny = rows.some((r: any) => r.plausible);
  const refusedPlausible = rows.filter((r: any) => r.plausible && !r.match);
  const s = bySet.get(f.set) ?? { n: 0, foundToday: 0, foundExtraOnly: 0, plausibleOnly: 0, nothing: 0 };
  s.n++;
  if (foundToday) s.foundToday++;
  else if (foundAny) s.foundExtraOnly++;
  else if (plausibleAny) s.plausibleOnly++;
  else s.nothing++;
  bySet.set(f.set, s);
  const show = verbose === "all" || (verbose === "gaps" && !foundToday) || verbose === f.set;
  if (show) {
    console.log(`\n#${d.i} [${f.set}] ${f.studio} | ${f.date} | ${f.title} | ${(f.featured?.length ? f.featured : f.credited).slice(0, 4).join(", ")} | aliases: ${(f.studioAliases ?? []).join("; ")}`);
    console.log(`   ${foundToday ? "FOUND TODAY" : foundAny ? "FOUND ONLY BY NEW SEARCHES" : plausibleAny ? "PLAUSIBLE BUT REFUSED" : "nothing"}   queries: ${d.queries.map((q: any) => `${q.idea}:${q.n}`).join(" ")}`);
    const interesting = rows.filter((r: any) => r.match || r.plausible || (r.exact && (r.studio || r.perf)));
    const seen = new Set<string>();
    for (const r of interesting) {
      const k = r.t.replace(/\b(2160p|1080p|720p|480p|XviD|MP4|HEVC|x265|x264|WRB|PRT|XXX|iPT|Team|XvX|XC|TGxXX|HD|WEBRip|SD|mp4|KTR|NBQ|P2P|GAYMEN)\b|[\[\]._ -]/gi, "").toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      console.log(`   ${r.match ? "MATCH " : "refuse"} ${r.today ? "today" : "NEW  "} d:${r.exact ? "=" : r.near ? "~" : "-"} p:${r.perf ? "y" : "n"} t:${r.title ? "y" : "n"} s:${r.studio ? "y" : "n"} [${r.ideas.join(",")}] ${r.t}`);
      if (seen.size >= 10) break;
    }
  }
}
console.log("\nset                 n  foundToday  onlyByNewSearch  plausibleButRefused  nothing");
for (const [k, s] of bySet) console.log(`${k.padEnd(18)} ${String(s.n).padStart(3)} ${String(s.foundToday).padStart(8)} ${String(s.foundExtraOnly).padStart(14)} ${String(s.plausibleOnly).padStart(18)} ${String(s.nothing).padStart(12)}`);
