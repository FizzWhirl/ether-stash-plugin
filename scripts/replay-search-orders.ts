// Replays search orders over the recorded indexer answers and prints how fast each finds a release
// that plays now (docs/research/release-matching.md, "Search order, replayed").
//
// Run: `node scripts/replay-search-orders.ts [--set random|labelled|riley] [--search-ms N]`.
// Speed first: the share of Scenes with a release that plays within Ether's 25 s Play window (at
// each assumed contention between parallel searches, and their mean), then the median and 90th
// percentile time to it; then the share found at all. Searches are reported only.

import { readFileSync } from "node:fs";

import { releaseMatchesScene } from "../src/matching/rule-f.ts";
import { chosenOrder, ORDERS, type NamedOrder } from "../src/testing/search-orders.ts";
import { CONTENTIONS, remembered, replayScenes, rileyListedPacks, robustScore, type HarvestFixture } from "../src/testing/search-replay.ts";

const args = process.argv.slice(2);
const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const read = (name: string) => JSON.parse(readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url), "utf8"));
const fixture = read("search-harvest-2026-11-21.json") as HarvestFixture;
const listed = rileyListedPacks(read("riley-reid-packs-2026-11-21.json"));
const costs = { ...fixture.costs, ...(opt("--search-ms") ? { searchMs: Number(opt("--search-ms")) } : {}) };
const scenes = replayScenes(fixture).filter((s) => !opt("--set") || s.set === opt("--set"));

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
const sec = (ms: number) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)} s` : "–");
console.log(`${scenes.length} Scenes; a search costs ${sec(costs.searchMs)} unless measured; a pack listing ${sec(costs.listingMs)}.`);
console.log(
  `| Order | ${CONTENTIONS.map((c) => `≤25 s, contention ${c}`).join(" | ")} | mean | median | p90 | found | searches | via pack | pack leads only | unrecorded |`,
);
console.log(`|---|${CONTENTIONS.map(() => "---").join("|")}|---|---|---|---|---|---|---|---|`);
const matches = remembered(releaseMatchesScene);
const chosen: NamedOrder = { name: "**chosen** (`searchQueries`, `packQueries`, `SEARCH_WAVE` at a time)", order: chosenOrder };
for (const o of [...ORDERS, chosen]) {
  const r = robustScore(scenes, o.order, matches, costs, listed, o.legacyStop === true);
  const s = r.free;
  console.log(
    `| ${o.name} | ${r.inWindow.map(pct).join(" | ")} | ${pct(r.meanInWindow)} | ${sec(s.medianMs)} | ${sec(s.p90Ms)} | ${pct(s.found)} | ${s.searches.toFixed(1)} | ${s.viaPack} | ${s.packLeads} | ${s.unrecorded} |`,
  );
}
