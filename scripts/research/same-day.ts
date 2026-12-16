// Usage: node --experimental-strip-types scripts/research/same-day.ts <harvest.json>...
// What `withoutOtherScenes` leaves out of each Scene's matching results in a harvest.
import { readFileSync } from "node:fs";
import { releaseMatchesScene, withoutOtherScenes } from "../../src/matching/rule-f.ts";
let scenes = 0, changed = 0, emptied = 0, dropped = 0;
for (const file of process.argv.slice(2)) {
  for (const d of JSON.parse(readFileSync(file, "utf8")) as any[]) {
    const seen = new Set<string>();
    const matched = (d.results as { t: string }[]).filter((r) => !seen.has(r.t) && seen.add(r.t) && releaseMatchesScene(d.scene, r.t)).map((r) => ({ title: r.t }));
    if (matched.length === 0) continue;
    scenes++;
    const kept = new Set(withoutOtherScenes(d.scene, matched).map((r) => r.title));
    if (kept.size === matched.length) continue;
    changed++; dropped += matched.length - kept.size; if (kept.size === 0) emptied++;
    console.log(`\n${d.scene.studio} | ${d.scene.date} | ${d.scene.title} | ${(d.scene.featured ?? []).slice(0, 3).join(", ")}`);
    for (const r of matched) console.log(`   ${kept.has(r.title) ? " " : "-"} ${r.title.slice(0, 130)}`);
  }
}
console.log(`\nScenes with a match ${scenes}; changed ${changed}; releases left out ${dropped}; Scenes left with none ${emptied}`);
