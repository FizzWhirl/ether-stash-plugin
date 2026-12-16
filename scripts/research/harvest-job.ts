// The research harvest job (docs/research/release-matching.md, "Studio names release names do not
// follow", "Scenes with series codes"): for a fixed sample of Scenes it makes searches and keeps
// every raw result in KV so matching can be studied offline. It is not part of the add-on.
//
// To run one: write the sample (`sample.py` → `sample.json`, `sample-coded.py` → `sample-coded.json`),
// set the run in `harvest-run.json`, then on a throwaway Ether (never live: a job's searches take
// the places of the add-on's own):
//
//   live-harvest up && live-harvest install --research && live-harvest run research
//   live-harvest dump out.json research/<prefix>/
//
// `install --research` builds from `entry.ts` here, which routes the job beside the add-on's own
// routes; `src/` is never edited. A job gets a tenth of an indexer's daily limit (`live-harvest up`
// prints each), so count the run's searches against it first. Give each run a new `prefix`.
import type { Host } from "../../src/host.ts";
import type { SceneFacts } from "../../src/matching/rule-f.ts";
import { candidatesOf, cleanTitle, markCached, searchKey, searchQueries, studioWord } from "../../src/playback/search.ts";
import STUDIO_SAMPLE from "./sample.json" with { type: "json" };
import CODED_SAMPLE from "./sample-coded.json" with { type: "json" };
import RUN from "./harvest-run.json" with { type: "json" };

/**
 * One run (`harvest-run.json`): which sample, the KV prefix for its state and results, which
 * searches ("studio": today's and the studio-naming ideas; "code": the code alone and joined), and
 * the indexers it leaves out.
 */
interface Run {
  sample: "studio" | "coded";
  prefix: string;
  searches: "studio" | "code";
  skipIndexers: string[];
}
const run = RUN as Run;
const SAMPLE = run.sample === "coded" ? CODED_SAMPLE : STUDIO_SAMPLE;
const CODED = run.searches === "code";
const SKIP = run.skipIndexers;

export const RESEARCH_ACTION = "/ether/action/research";
export const RESEARCH_JOB = "/ether/job/research";
// Outside the results' prefix, so `dump` reads results alone.
const STATE = `research-state/${run.prefix}`;
const RESULT = (i: number) => `research/${run.prefix}/${i}`;
const CALL_BUDGET_MS = 45_000;
const SCENES_AT_ONCE = 3;
const MAX_EXTRA = 14;

interface Sampled extends SceneFacts {
  id: string | null;
  set: string;
}
type Tagged = { idea: string; query: string };

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

/** A Studio name without what release names leave out: a bracketed tail, a site suffix, accents. */
function bare(name: string): string {
  return fold(name)
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\.(com|net|tv|xxx|org)$/i, "")
    .replace(/\s*-?\s*\b(compilations?|behind the scenes|intimates)\s*$/i, "")
    .trim();
}

/** The two sides of a collab (`TeamSkeet X Lethal Hardcore`), else the name alone. */
const sides = (name: string) => name.split(/\s+[xX×]\s+/).map((s) => s.trim()).filter(Boolean);

/** One name as release names might write it: joined, and with `&` as `and` or dropped. */
function spellings(name: string): string[] {
  const b = bare(name);
  return [...new Set([studioWord(b.replace(/&/g, " and ")), studioWord(b)])].filter((w) => w.length >= 3);
}

const VMG_SITES = ["Vixen", "Blacked", "Tushy", "Deeper", "BlackedRaw", "TushyRaw", "Slayed", "Milfy"];

/** The code alone as StashDB writes it, and joined with no separator (`SSIS-123` → `SSIS123`). */
function codeQueries(s: Sampled): Tagged[] {
  const code = s.code?.trim();
  if (!code) return [];
  return [{ idea: "code", query: code }, { idea: "code-joined", query: code.replace(/[^A-Za-z0-9]/g, "") }];
}

function queriesFor(s: Sampled): Tagged[] {
  // The coded run makes only the code searches: a job gets a tenth of NZBGeek's daily limit (200),
  // and the add-on's other searches for 60 Scenes would be about 600.
  if (CODED) {
    const seen = new Set<string>();
    return codeQueries(s).filter((t) => !seen.has(searchKey(t.query)) && seen.add(searchKey(t.query)));
  }
  const today: Tagged[] = searchQueries(s).map((query) => ({ idea: "today", query }));
  const extra: Tagged[] = [];
  const m = s.date ? /^(\d{4})-(\d{2})-(\d{2})/.exec(s.date) : null;
  const d = m ? `${m[1]!.slice(2)} ${m[2]} ${m[3]}` : "";
  const clean = cleanTitle(s);
  const studio = s.studio ?? "";
  const parts = sides(studio);
  if (parts.length > 1) {
    // Each side of a collab with the date; the partner with the title; the sides joined without the x.
    for (const p of parts) for (const w of spellings(p)) if (d) extra.push({ idea: "side-date", query: `${w} ${d}` });
    for (const w of spellings(parts[1]!).slice(0, 1)) if (clean) extra.push({ idea: "partner-title", query: `${w} ${clean}` });
    if (d) extra.push({ idea: "sides-joined-date", query: `${parts.map((p) => studioWord(bare(p))).join("")} ${d}` });
  } else if (studio) {
    for (const w of spellings(studio)) {
      if (d) extra.push({ idea: "bare-studio-date", query: `${w} ${d}` });
      if (clean) extra.push({ idea: "bare-studio-title", query: `${w} ${clean}` });
    }
  }
  // The parent and aliases without `(Network)` and the like, with the date.
  for (const alias of (s.studioAliases ?? []).slice(0, 3)) for (const w of spellings(alias).slice(0, 1)) if (d) extra.push({ idea: "bare-alias-date", query: `${w} ${d}` });
  // Vixen Media Group's own Studios release under their site names.
  if (/^Vixen Media Group\b/i.test(studio) && d) for (const site of VMG_SITES) extra.push({ idea: "vmg-site-date", query: `${site} ${d}` });
  // The other featured performers with the date (today only the first is searched).
  const lead = s.featured && s.featured.length > 0 ? s.featured : (s.credited ?? s.performers);
  if (d) for (const name of lead.slice(1, 4)) extra.push({ idea: "performer-date", query: `${name} ${d}` });
  const seen = new Set(today.map((t) => searchKey(t.query)));
  const kept = extra.filter((t) => {
    const k = searchKey(t.query);
    if (k === "" || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return [...today, ...kept.slice(0, MAX_EXTRA)];
}

interface Row {
  t: string;
  s?: number;
  p: "usenet" | "torrent";
  c: boolean;
  x?: string;
  q: number[];
}

async function harvest(host: Host, scene: Sampled, at: number): Promise<{ searches: number; results: number; answered: number; why: string }> {
  const queries = queriesFor(scene);
  const rows = new Map<string, Row>();
  const log = await Promise.all(
    queries.map(async ({ idea, query }, qi) => {
      const t0 = Date.now();
      try {
        const answer = await host.sources!.resolve({ kind: "indexer_search", query, category: "adult", skipIndexers: SKIP });
        const candidates = candidatesOf(answer);
        const ms = Date.now() - t0;
        const ix = (answer as { indexers?: { name?: string; status?: string; results?: number; error?: string }[] } | null)?.indexers;
        await markCached(host, candidates);
        for (const c of candidates) {
          if (!c.title) continue;
          const key = `${c.title}|${c.size ?? ""}|${c.infoHash ? "t" : "u"}`;
          const row = rows.get(key) ?? { t: c.title, s: c.size, p: c.infoHash ? "torrent" : "usenet", c: c.cached === true, x: c.indexer, q: [] };
          if (c.cached === true) row.c = true;
          row.q.push(qi);
          rows.set(key, row);
        }
        return { idea, query, n: candidates.length, ms, ix: ix?.map((x) => `${x.name}:${x.status ?? ""}:${x.results ?? ""}${x.error ? ":" + String(x.error).slice(0, 80) : ""}`) };
      } catch (e) {
        return { idea, query, n: 0, ms: Date.now() - t0, error: (e instanceof Error ? e.message : String(e)).slice(0, 200) };
      }
    }),
  );
  await host.kv.put(RESULT(at), JSON.stringify({ i: at, scene, queries: log, results: [...rows.values()] }));
  // An indexer that answered says so in the answer's `indexers`; the rest are `skipped`, or an
  // error such as `missing_definition` or `budget_exhausted` (100 background searches a day).
  const answered = log.filter((q) => (q.ix ?? []).some((x) => x.includes(":answered:"))).length;
  return { searches: log.length, results: rows.size, answered, why: log.find((q) => q.ix)?.ix?.join(" ") ?? log.find((q) => q.error)?.error ?? "" };
}

export async function researchStep(host: Host): Promise<{ done?: boolean; continueInMs?: number; progress: string; failed?: string }> {
  const sample = SAMPLE as unknown as Sampled[];
  const raw = await host.kv.get(STATE);
  const state = raw ? (JSON.parse(raw) as { i: number; searches: number; results: number }) : { i: 0, searches: 0, results: 0 };
  const started = Date.now();
  while (state.i < sample.length && Date.now() - started < CALL_BUDGET_MS) {
    const batch = sample.slice(state.i, state.i + SCENES_AT_ONCE).map((scene, k) => ({ scene, at: state.i + k }));
    const done = await Promise.all(batch.map(({ scene, at }) => harvest(host, scene, at)));
    // A batch no indexer answered is no harvest: stop, and say what the indexers said instead.
    if (done.every((d) => d.answered === 0)) {
      return { failed: `Research stopped at Scene ${state.i}: no indexer answered a search (${done[0]?.why ?? ""}).`.slice(0, 900), progress: "" };
    }
    for (const d of done) {
      state.searches += d.searches;
      state.results += d.results;
    }
    state.i += batch.length;
    await host.kv.put(STATE, JSON.stringify(state));
  }
  const progress = `Research: ${state.i} of ${sample.length} Scenes, ${state.searches} searches, ${state.results} results.`;
  return state.i >= sample.length ? { done: true, progress } : { continueInMs: 1000, progress };
}
