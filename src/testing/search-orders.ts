// The search orders compared in docs/research/release-matching.md ("Search order, replayed"), for
// `scripts/replay-search-orders.ts` and the test that keeps the chosen one the fastest. Never bundled.

import type { SceneFacts } from "../matching/rule-f.ts";
import { packQueries } from "../playback/pack-leads.ts";
import { cleanTitle, lastPerformers, leadPerformers, MAX_SEARCHES, SEARCH_WAVE, searchQueries, studioWord } from "../playback/search.ts";
import { queryKey, type Order, type Step } from "./search-replay.ts";

/** The order the add-on makes: `searchQueries`, then `packQueries`, `SEARCH_WAVE` at a time (the first packs ride in the last own wave). */
export const chosenOrder: Order = (f) => {
  const own: Step[] = searchQueries(f).slice(0, MAX_SEARCHES).map((query) => ({ query, own: true }));
  const packs: Step[] = packQueries(f).map((query) => ({ query, pack: true }));
  return inWaves([...own, ...packs], SEARCH_WAVE);
};

/** The scene code, when rule (f) would trust it. */
export function codeQuery(f: SceneFacts): string[] {
  const code = f.code?.trim();
  return code && /[a-z]/i.test(code) && /\d/.test(code) && code.replace(/[^a-z0-9]/gi, "").length >= 5 ? [code] : [];
}

/** `BrazzersExxtra 26 11 17`. */
export function studioDateQuery(f: SceneFacts): string[] {
  const m = f.date ? /^(\d{4})-(\d{2})-(\d{2})/.exec(f.date) : null;
  return f.studio && m ? [`${studioWord(f.studio)} ${m[1]!.slice(2)} ${m[2]} ${m[3]}`] : [];
}

type Title = "raw" | "clean" | "cleanNoScene" | "cleanThenRaw";

function titlesOf(f: SceneFacts, kind: Title): string[] {
  const raw = f.title.trim();
  if (kind === "raw") return raw ? [raw] : [];
  const clean = cleanTitle(f, kind === "cleanNoScene");
  if (kind === "cleanThenRaw") return [...new Set([clean, raw].filter((t) => t !== ""))];
  return clean ? [clean] : [];
}

const titled = (names: string[], titles: string[]) => names.flatMap((n) => titles.map((t) => `${n} ${t}`));
const own = (queries: string[]): Step[] => queries.map((query) => ({ query, own: true }));
const packsFor = (names: string[]): Step[] => names.flatMap((n) => [{ query: `${n} megapack`, pack: true }, { query: `${n} pack`, pack: true }]);
const siterip = (f: SceneFacts): Step[] => (f.studio && studioWord(f.studio).length >= 3 ? [{ query: `${studioWord(f.studio)} siterip`, pack: true }] : []);

/** Waves of `k` (Infinity: the own searches together, then the pack searches together; -1: all at once). */
export function inWaves(steps: Step[], k: number): Step[][] {
  if (k === -1) return [steps];
  if (k === Infinity) {
    const mine = steps.filter((s) => !s.pack);
    const packs = steps.filter((s) => s.pack);
    return [mine, packs].filter((w) => w.length > 0);
  }
  const out: Step[][] = [];
  for (let i = 0; i < steps.length; i += k) out.push(steps.slice(i, i + k));
  return out;
}

export interface OrderSpec {
  /** Performers' title searches: featured first and the men after them, or StashDB's order. */
  performers?: "featured" | "stashdb";
  /** Where the men's title searches go: with the women's, or after the pack searches. */
  men?: "with" | "afterPacks";
  title?: Title;
  /** Title searches before the Studio-and-date search. */
  titleFirst?: boolean;
  /** Also `<performer> <StudioWord>` after the title searches. */
  performerStudio?: boolean;
  /** Also the title alone, and `<StudioWord> <title>`. */
  titleAlone?: boolean;
  studioTitle?: boolean;
  wave?: number;
  /** Pack searches in waves of this many (default: as `wave`). */
  packWave?: number;
}

/** An order built from a spec: its own searches, then the pack searches (§5.4). */
export function orderOf(spec: OrderSpec): Order {
  return (f) => {
    const titles = titlesOf(f, spec.title ?? "raw");
    const lead = spec.performers === "stashdb" ? (f.credited ?? f.performers) : leadPerformers(f);
    const men = spec.performers === "stashdb" ? [] : lastPerformers(f);
    const titleSearches = [
      ...titled(lead, titles),
      ...(spec.men === "afterPacks" ? [] : titled(men, titles)),
      // Recorded for the cleaned title only.
      ...(spec.titleAlone ? titlesOf(f, "clean") : []),
      ...(spec.studioTitle && f.studio ? titlesOf(f, "clean").map((t) => `${studioWord(f.studio!)} ${t}`) : []),
      ...(spec.performerStudio && f.studio ? lead.map((n) => `${n} ${studioWord(f.studio!)}`) : []),
    ];
    const first = [...codeQuery(f), ...studioDateQuery(f)];
    const mine = own(spec.titleFirst ? [...titleSearches, ...first] : [...first, ...titleSearches]);
    const [main, ...restLead] = lead;
    const packs: Step[] = [
      ...packsFor(main ? [main] : []),
      ...siterip(f),
      ...packsFor(restLead),
      ...(spec.men === "afterPacks" ? titled(men, titles).map((query) => ({ query })) : []),
      ...packsFor(men),
    ];
    if (spec.packWave === undefined) return inWaves([...mine, ...packs], spec.wave ?? 1);
    return [...inWaves(mine, spec.wave ?? 1), ...inWaves(packs, spec.packWave)];
  };
}

export interface NamedOrder {
  name: string;
  order: Order;
  /** Own searches stop at any match, playable or not (the code before 2026-11-21). */
  legacyStop?: boolean;
}

/** `YY MM DD`, or null without a full date. */
function ymd(f: SceneFacts): string | null {
  const m = f.date ? /^(\d{4})-(\d{2})-(\d{2})/.exec(f.date) : null;
  return m ? `${m[1]!.slice(2)} ${m[2]} ${m[3]}` : null;
}

/** The Studio as words (`WowGirls` → `Wow Girls`, `LongMint.com` → `Long Mint`, `Adam & Eve` → `Adam and Eve`). */
export function spacedStudio(name: string): string {
  return name
    .replace(/\.(?:com|net|org|xxx|tv)\b/gi, " ")
    .replace(/&/g, " and ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim();
}

/** The Studio's other names (aliases, the parent and its aliases) as release names write them. */
function aliasWords(f: SceneFacts): string[] {
  const own = f.studio ? studioWord(f.studio).toLowerCase() : "";
  const out = (f.studioAliases ?? []).map((a) => studioWord(a.replace(/\((?:network|aylo)\)/i, ""))).filter((w) => w.length >= 3 && w.toLowerCase() !== own);
  return [...new Set(out)];
}

/**
 * The naming study's search ideas (docs/research/release-matching.md, "Search ideas from the naming
 * study"), each tried with the chosen order: right after the Studio-and-date search, or at the end
 * of the Scene's own searches.
 */
export interface IdeaSpec {
  /** How many lead performers get a `<performer> YY MM DD` search (the chosen order: 1). */
  performerDate?: number;
  /** The performer-date searches at the end of the own searches instead of after Studio-date. */
  performerDateLast?: boolean;
  /** `<Studio spelled as words> YY MM DD` (`Passion HD 26 10 14` beside `PassionHD 26 10 14`). */
  spelling?: boolean;
  /** `<alias or parent> YY MM DD` for this many of the Studio's other names. */
  aliasDate?: number;
  /** `<alias or parent> <cleaned title>` for this many. */
  aliasTitle?: number;
  /** Search the performers' aliases too (each with the titles), as the add-on did until 2026-11-21. */
  aliasPerformers?: boolean;
  /** Where spelling and alias searches go. */
  at?: "afterDate" | "endOwn";
}

export function ideaOrder(spec: IdeaSpec): Order {
  return (facts) => {
    const f = spec.aliasPerformers ? { ...facts, credited: undefined } : facts;
    const d = ymd(f);
    const lead = leadPerformers(f);
    const performerDate = d ? lead.slice(0, spec.performerDate ?? 1).map((n) => `${n} ${d}`) : [];
    const clean = cleanTitle(f);
    const extra = [
      ...(spec.spelling && d && f.studio ? [`${spacedStudio(f.studio)} ${d}`] : []),
      ...(d ? aliasWords(f).slice(0, spec.aliasDate ?? 0).map((w) => `${w} ${d}`) : []),
      ...(clean ? aliasWords(f).slice(0, spec.aliasTitle ?? 0).map((w) => `${w} ${clean}`) : []),
    ];
    const head = [...codeQuery(f), ...studioDateQuery(f), ...(spec.performerDateLast ? [] : performerDate)];
    // The chosen order's other searches, without its own performer-date search.
    const mainDate = d && lead[0] ? queryKey(`${lead[0]} ${d}`) : "";
    const rest = searchQueries(f).filter((q) => queryKey(q) !== mainDate);
    const tail = spec.performerDateLast ? performerDate : [];
    const all = spec.at === "endOwn" ? [...head, ...rest, ...extra, ...tail] : [...head, ...extra, ...rest, ...tail];
    const seen = new Set<string>();
    const mine = all.filter((q) => !seen.has(queryKey(q)) && seen.add(queryKey(q))).slice(0, MAX_SEARCHES);
    return inWaves([...own(mine), ...packQueries(f).map((query) => ({ query, pack: true }))], SEARCH_WAVE);
  };
}

/** Every kind of title search: cleaned then raw, each performer with the Studio, the title alone and with the Studio. */
const ALL: OrderSpec = { men: "with", title: "cleanThenRaw", performerStudio: true, titleAlone: true, studioTitle: true };

/** Every order compared. */
export const ORDERS: NamedOrder[] = [
  { name: "before (code, studio-date, women + title; packs; men + title; men's packs), stop at any match", order: orderOf({ men: "afterPacks" }), legacyStop: true },
  { name: "the same, own searches go on until one plays", order: orderOf({ men: "afterPacks" }) },
  { name: "men + title with the women's, before packs", order: orderOf({ men: "with" }) },
  { name: "StashDB performer order", order: orderOf({ performers: "stashdb" }) },
  { name: "title searches before studio-date", order: orderOf({ men: "with", titleFirst: true }) },
  { name: "cleaned titles", order: orderOf({ men: "with", title: "clean" }) },
  { name: "cleaned titles, Scene N dropped", order: orderOf({ men: "with", title: "cleanNoScene" }) },
  { name: "cleaned, then raw titles", order: orderOf({ men: "with", title: "cleanThenRaw" }) },
  { name: "cleaned + performer + Studio", order: orderOf({ men: "with", title: "clean", performerStudio: true }) },
  { name: "cleaned + title alone + Studio + title", order: orderOf({ men: "with", title: "clean", titleAlone: true, studioTitle: true }) },
  { name: "cleaned titles, 2 at a time", order: orderOf({ men: "with", title: "clean", wave: 2 }) },
  { name: "cleaned titles, 3 at a time", order: orderOf({ men: "with", title: "clean", wave: 3 }) },
  { name: "cleaned titles, all own searches at once, then all pack searches", order: orderOf({ men: "with", title: "clean", wave: Infinity }) },
  { name: "every search at once (own and packs)", order: orderOf({ men: "with", title: "clean", wave: -1 }) },
  ...[1, 2, 3, 4, 6].map((wave) => ({ name: `all title searches, ${wave} at a time`, order: orderOf({ ...ALL, wave }) })),
  ...[4, 5, 6, 8].map((wave) => ({ name: `all title searches, ${wave} at a time, packs apart`, order: orderOf({ ...ALL, wave, packWave: wave }) })),
  { name: "all title searches, own at once, then packs one at a time", order: orderOf({ ...ALL, wave: Infinity, packWave: 1 }) },
  { name: "all title searches, own at once, then packs at once", order: orderOf({ ...ALL, wave: Infinity }) },
  { name: "all title searches, every search at once", order: orderOf({ ...ALL, wave: -1 }) },
  // The naming study's ideas (2026-11-21, second pass), each against the chosen order.
  { name: "chosen before the ideas: no performer-date, performers' aliases searched", order: ideaOrder({ performerDate: 0, aliasPerformers: true }) },
  { name: "chosen before the ideas, StashDB names only", order: ideaOrder({ performerDate: 0 }) },
  { name: "performers' aliases searched with the title too", order: ideaOrder({ aliasPerformers: true }) },
  { name: "performer-date for two lead performers", order: ideaOrder({ performerDate: 2 }) },
  { name: "performer-date for every lead performer", order: ideaOrder({ performerDate: 99 }) },
  { name: "performer-date at the end of the own searches", order: ideaOrder({ performerDateLast: true }) },
  { name: "+ Studio spelled as words, with the date", order: ideaOrder({ spelling: true }) },
  { name: "+ Studio spelled as words, with the date, at the end", order: ideaOrder({ spelling: true, at: "endOwn" }) },
  { name: "Studio spelled as words instead of performer-date", order: ideaOrder({ performerDate: 0, spelling: true }) },
  { name: "+ the first Studio alias or parent with the date", order: ideaOrder({ aliasDate: 1 }) },
  { name: "+ every Studio alias or parent with the date", order: ideaOrder({ aliasDate: 99 }) },
  { name: "+ the first Studio alias or parent with the date, at the end", order: ideaOrder({ aliasDate: 1, at: "endOwn" }) },
  { name: "the first Studio alias or parent with the date instead of performer-date", order: ideaOrder({ performerDate: 0, aliasDate: 1 }) },
  { name: "+ the first Studio alias or parent with the title", order: ideaOrder({ aliasTitle: 1 }) },
  { name: "+ every Studio alias or parent with the title, at the end", order: ideaOrder({ aliasTitle: 99, at: "endOwn" }) },
  { name: "+ spelling and the first alias with the date", order: ideaOrder({ spelling: true, aliasDate: 1 }) },
];
