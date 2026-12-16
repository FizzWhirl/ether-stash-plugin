// Reads the coded-Scenes harvest (release-codes ticket 00) for docs/research/release-matching.md:
// what ticket 01 (a code written with any separators) would gain and what ticket 02 (a Release
// carrying another code of the series) would catch, beside today's rule. Both rules are written
// here as docs/release-codes/spec.md describes them; neither is in the add-on.
//   npx tsx scripts/research/coded.ts <harvest.json>   (a `live-harvest` dump; none is kept in the repo, #139)
import { readFileSync } from "node:fs";
import { codeMatches, releaseMatchesScene, type SceneFacts } from "../../src/matching/rule-f.ts";

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== "");

/** The spec's series shape: letters (one word or several), 3-7 digits, at most two letters after. */
const SERIES = /^([A-Za-z][A-Za-z0-9]*?(?:[ ._-]?[A-Za-z]+)*)[ ._-]?(\d{3,7})([A-Za-z]{0,2})$/;
const series = (code: string | null | undefined) => {
  const m = code ? SERIES.exec(code.trim()) : null;
  return m ? { letters: squash(m[1]!), number: Number(m[2]), width: String(Number(m[2])).length, suffix: m[3]!.toLowerCase() } : null;
};

/** Ticket 01: the code's letters and digits as consecutive whole words, however split or joined. */
function squashedRun(code: string, release: string): boolean {
  const want = squash(code);
  if (want.length < 5) return false;
  const w = words(release);
  for (let i = 0; i < w.length; i++) {
    let run = "";
    for (let j = i; j < w.length && run.length < want.length; j++) {
      run += w[j];
      if (run === want) return true;
    }
  }
  return false;
}

const DATE = /\b(\d{2}|(?:19|20)\d{2})[ ._-](0[1-9]|1[0-2])[ ._-](0[1-9]|[12]\d|3[01])\b/g;

/** Ticket 02, read strictly: another code of the Scene's series in the name, or null. */
function anotherCode(code: string, release: string): string | null {
  const own = series(code);
  if (!own) return null;
  const w = words(release.replace(DATE, " "));
  const other = (digits: string, suffix: string) => {
    const n = Number(digits);
    if (String(n).length !== own.width) return false;
    if (n !== own.number) return true;
    return own.suffix !== "" && suffix !== "" && suffix !== own.suffix;
  };
  for (let i = 0; i < w.length; i++) {
    // One word: the letters, then the digits (`ssis124`, `ssis124c`).
    const one = new RegExp(`^${own.letters}(\\d{3,7})([a-z]{0,2})$`).exec(w[i]!);
    if (one && !/^\d+p$/.test(w[i]!.slice(own.letters.length)) && other(one[1]!, one[2]!)) return w[i]!;
    // Words that join to the letters, then one word of digits (`ssis 124`, `fc2 ppv 1234567`).
    let run = "";
    for (let j = i; j < w.length && run.length < own.letters.length; j++) {
      run += w[j];
      if (run === own.letters) {
        const next = w[j + 1];
        const m = next ? /^(\d{3,7})([a-z]{0,2})$/.exec(next) : null;
        if (m && !/^\d+p$/.test(next!) && other(m[1]!, m[2]!)) return `${w.slice(i, j + 1).join(" ")} ${next}`;
      }
    }
  }
  return null;
}

type Row = { t: string; s?: number; p: string; c: boolean; q: number[] };
type Scene = { scene: SceneFacts & { set: string; code: string }; queries: { idea: string; query: string; n: number }[]; results: Row[] };
// The fixture keeps each pass apart (`usenet`, `torrents`); a Scene's names are read together.
const file = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as { usenet: Scene[]; torrents: Scene[] };
const data: Scene[] = file.usenet.map((u, k) => ({ ...u, results: [...u.results, ...(file.torrents[k]?.results ?? [])] }));

let names = 0;
const found = { today: 0, runs: 0, any: 0 };
const gains: string[] = [];
const conflicts: string[] = [];
for (const { scene, results } of data) {
  let today = false, runs = false, any = false;
  for (const r of results) {
    names++;
    const byCode = codeMatches(scene, r.t);
    const byRun = squashedRun(scene.code, r.t);
    const matches = releaseMatchesScene(scene, r.t);
    if (byCode) today = true;
    if (byRun) runs = true;
    if (matches) any = true;
    if (byRun && !byCode) gains.push(`${scene.code} | ${r.t}${matches ? " (Matches today by rule (f))" : ""}`);
    const second = anotherCode(scene.code, r.t);
    if (second && (byCode || byRun || matches)) conflicts.push(`${scene.code} | ${second} | ${r.t}${matches ? " | Matches today" : ""}`);
  }
  if (today) found.today++;
  if (runs) found.runs++;
  if (any) found.any++;
}
console.log(`${data.length} Scenes, ${names} names`);
console.log(`Scenes with a name carrying the code: today ${found.today}, with any separators ${found.runs}; Scenes with a name that Matches today ${found.any}`);
console.log(`\nTicket 01's gains (carries the code only split or joined another way): ${gains.length}`);
for (const g of gains) console.log("  " + g);
console.log(`\nTicket 02's catches (carries or Matches the Scene, and another code of the series): ${conflicts.length}`);
for (const c of conflicts) console.log("  " + c);
const perSet = new Map<string, [number, number, number]>();
for (const { scene, results } of data) {
  const [n, byCode, rows] = perSet.get(scene.set) ?? [0, 0, 0];
  perSet.set(scene.set, [n + 1, byCode + (results.some((r) => codeMatches(scene, r.t)) ? 1 : 0), rows + results.length]);
}
console.log("\nBy set (Scenes, found by code, names):", [...perSet].map(([k, v]) => `${k} ${v.join("/")}`).join("; "));
