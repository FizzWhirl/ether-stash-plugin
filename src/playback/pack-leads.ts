// Scenes held only inside packs (plan §5.1 step 5; Ether v0.3.17, #644).
//
// Many Scenes are only on offer inside a multi-Scene release: a performer's or a Studio's whole
// catalogue as one torrent or NZB ("Mega Pack", "SiteRip", "Collection"). Ether 0.3.17 lists the
// files inside a release (`sources.resolve({kind: "release_files"})`) and honours a plugin's
// file choice (`release.file` / `release.fileIndex`) on Usenet as on debrid. So when the Scene's
// own searches found nothing that plays now, the prepare job:
//
// 1. asks the TPB addon's curated MegaPacks (`megapacks_all`, when the owner set the addon up):
//    packs named after one of the Scene's performers or its Studio; a pack video whose Studio,
//    release date and title Match the Scene by rule (f) gives the pack's info hash;
// 2. otherwise searches the owner's indexers for packs (`<performer> pack`, `<Studio> siterip`);
// 3. lists the files of packs that can play now (debrid-cached torrents, NZBs), finds the Scene's
//    file by the in-pack rule (`matching/in-pack.ts`), and hands Ether the pack with that file
//    chosen.
//
// Costs: a listing queries the debrid service or fetches the NZB through its indexer (one grab,
// 15–20 s). Packs listed before are free; new ones are listed a few per job call
// (`MAX_LISTINGS_PER_CALL`), the job continuing across calls (`PackRun`) until a pack holds the
// Scene, the leads run out, or `MAX_PACK_LISTINGS` for the Scene. Each pack's video file list is
// kept for good in a durable blob (`PackStore`), so a second Scene from the same pack is matched
// without listing it again; the Scene's own record keeps the pack Release it found.

import type { Host, ReleaseFile } from "../host.ts";
import { fetchAll, type Fetched } from "../http-many.ts";
import { performerMatches, releaseMatchesScene, studioMatches, type SceneFacts } from "../matching/rule-f.ts";
import { isQuotaError } from "../storage.ts";
import { packSearch } from "./pack-search-cache.ts";
import { coverOf, PackIndex, titleYear, type PackSpan } from "./pack-index.ts";
import { NOTHING_ASIDE, type Aside } from "./put-aside.ts";
import { candidatesOf, checkDescriptors, debridTorrent, descriptorOnly, keptKey, keptKeyOf, lastPerformers, leadPerformers, markCached, releaseKey, SEARCH_WAVE, studioWord, type Candidate } from "./search.ts";
import { playsNow } from "./readiness.ts";
import { maySlowStep, tookSlowStep, type CallClock } from "./call-clock.ts";
import { isPackFor, isVideoFile, matchFile, ruleChoice, VIDEO_FILE } from "./pack-rule.ts";
import { PackStore, type ReadPack } from "./pack-store.ts";

/**
 * What the leads ask when the in-pack rule leaves a Pack's files tied: the language model's
 * tie-breaker (`pack-ai.ts`, `PackAsker`), for one prepare call. `choose` answers the rule's pick
 * with what the model said, or null while a question waits (`state.pending`) for the job to ask.
 */
export interface PackTieBreaker {
  /** Whether this Ether has a language model for the plugin. */
  readonly enabled: boolean;
  readonly state: { readonly pending?: unknown };
  choose(facts: SceneFacts, lead: PackLead, files: ReleaseFile[], confirmedOnly?: boolean): Promise<Candidate | null>;
}

/** Pack searches per Scene, on top of its own `MAX_SEARCHES`. */
export const MAX_PACK_SEARCHES = 12;
/**
 * `release_files` calls per Scene, across job calls: each queries debrid or fetches an NZB
 * through its indexer (one grab). Packs listed before are free and not counted.
 */
export const MAX_PACK_LISTINGS = 16;
/** New listings per job call. */
export const MAX_LISTINGS_PER_CALL = 2;
/** Packs kept to list per Scene, in order (a Studio's SiteRip comes in 50+ parts). */
export const MAX_LEADS = 80;
/** A numbered series this long is opened in the middle while none of its parts is placed. */
export const MIDDLE_FIRST_PARTS = 6;
/**
 * No cheap step (a debrid listing, about a second) starts once a call has run this long. Every
 * job call holds one of the plugin's instances, of which Ether lets jobs have all but one: Play's
 * `resolve` and StashFlow's requests share that one (2026-11-22, plan §5.3).
 */
export const PACK_CALL_BUDGET_MS = 10_000;
/**
 * No new pack search or listing starts once the prepare job has looked inside packs this long
 * from the end of the Scene's own searches (`PackRun.packWindowFrom`), so a Scene whose searches
 * find nothing still has the whole window for packs (2026-11-30: twelve such searches took 21 s,
 * and an NZB listing takes 15–20 s). Play waits for the whole job. Seen 2026-11-22: 16 listings over 13 calls took 79 s, six
 * NZB listings of 18–20 s each 132 s, and neither Scene was in them. Packs listed are remembered,
 * so a later Play (after `NOTHING_FOUND_TTL_MS`) lists the next ones.
 */
export const PACK_WINDOW_MS = 30_000;
/** The TPB addon's name as an indexer, on the leads its MegaPacks give. */
const TPB_INDEXER = "TPB 4K Porn";
/** TPB MegaPacks whose video list is read per job. */
export const MAX_TPB_PACKS = 2;
/** The TPB addon's catalogue is read again after this long. */
export const TPB_CATALOGUE_TTL_MS = 24 * 60 * 60 * 1000;
/** How long one request to the TPB addon may take inside the job. */
export const TPB_PACK_TIMEOUT_MS = 5000;
/** The TPB addon's catalogue of curated packs (`mp-*` series). */
export const MEGAPACKS_CATALOGUE = "megapacks_all";
const TPB_CATALOGUE_KEY = "packs/tpb-catalogue";

/**
 * The pack searches for a Scene: the main performer's packs (the first featured one: a Scene often
 * lists its male co-star first), the Studio's site rips, the other featured performers' packs, then
 * the rest's (usually the men), then the Studio's mega packs. Indexers match whole words, so `pack` does not find
 * `Riley.Reid.MegaPACK`: a performer's mega pack is searched for by that word first, then `pack`.
 * Made `SEARCH_WAVE` at a time; the first few ride in the last wave of the Scene's own searches.
 */
export function packQueries(facts: SceneFacts): string[] {
  if (facts.movie) return []; // Packs are named after Performers and Studios for their Scenes, not films.
  const [main, ...restLead] = leadPerformers(facts);
  const out: string[] = [];
  const packsOf = (name: string) => out.push(`${name} megapack`, `${name} pack`);
  if (main) packsOf(main);
  const studio = facts.studio && studioWord(facts.studio).length >= 3 ? studioWord(facts.studio) : null;
  if (studio) out.push(`${studio} siterip`);
  for (const name of restLead) packsOf(name);
  for (const name of lastPerformers(facts)) packsOf(name);
  // The Studio's mega packs by year (`WowGirls.2023.54Clips…MegaPACK`, 2026-11-23), last: earlier
  // it slowed the replayed Plays (50.7% → 49.5% playing within 25 s), and the favourites job
  // (`pack-favourites.ts`) has already listed a favourite Studio's.
  const list = [...new Set(out)].slice(0, MAX_PACK_SEARCHES - (studio ? 1 : 0));
  return studio ? [...list, `${studio} megapack`] : list;
}

// ---- The TPB addon's MegaPacks ------------------------------------------------------------------

/** A pack worth listing, and the file a curated hint pointed at (its own index order). */
export interface PackLead {
  candidate: Candidate;
  pointed?: number;
}

const packRequest = (url: string) => ({ url, headers: { Accept: "application/json" }, timeoutMs: TPB_PACK_TIMEOUT_MS });

/** An addon answer's JSON; throws on a failed request, another status or a body that is not JSON. */
function jsonOf(fetched: Fetched): unknown {
  if (fetched.error) throw fetched.error;
  if (fetched.response.status !== 200) throw new Error(`the addon answered HTTP ${fetched.response.status}`);
  return JSON.parse(fetched.response.body) as unknown;
}

async function fetchJson(host: Host, url: string): Promise<unknown> {
  return jsonOf((await fetchAll(host.http, [packRequest(url)]))[0]!);
}

/** The addon's curated packs as `[id, name]`, from storage when read in the last day. */
async function tpbPackList(host: Host, base: string, now: number): Promise<[string, string][]> {
  let stale: [string, string][] = [];
  try {
    const raw = await host.kv.get(TPB_CATALOGUE_KEY);
    const kept = raw ? (JSON.parse(raw) as { at?: number; packs?: [string, string][] }) : null;
    if (kept && Array.isArray(kept.packs)) {
      if (typeof kept.at === "number" && now - kept.at < TPB_CATALOGUE_TTL_MS) return kept.packs;
      stale = kept.packs;
    }
  } catch {
    // Unreadable: read it again.
  }
  try {
    const answer = (await fetchJson(host, `${base}/catalog/Porn/${MEGAPACKS_CATALOGUE}.json`)) as { metas?: unknown };
    const metas = Array.isArray(answer.metas) ? (answer.metas as { id?: unknown; name?: unknown }[]) : [];
    const packs = metas.flatMap((m): [string, string][] =>
      typeof m.id === "string" && typeof m.name === "string" ? [[m.id, m.name]] : []);
    try {
      await host.kv.put(TPB_CATALOGUE_KEY, JSON.stringify({ at: now, packs }));
    } catch (caught) {
      if (!isQuotaError(caught)) throw caught;
    }
    return packs;
  } catch {
    return stale;
  }
}

/** One video in a MegaPack's meta: `Studio: …\nReleased: YYYY-MM-DD` opens its overview. */
interface PackVideo {
  id?: unknown;
  title?: unknown;
  overview?: unknown;
}

/** A pack video as a release name rule (f) can read: `Studio 2020-04-02 Performer: Title`. */
export function packVideoName(video: PackVideo): string | null {
  if (typeof video.title !== "string") return null;
  const overview = typeof video.overview === "string" ? video.overview : "";
  const studio = /^Studio:\s*(.+)$/m.exec(overview)?.[1]?.trim() ?? "";
  const released = /^Released:\s*(\d{4}-\d{2}-\d{2})/m.exec(overview)?.[1] ?? "";
  return [studio, released, video.title].filter((s) => s !== "").join(" ");
}

/**
 * The TPB addon's MegaPacks that hold this Scene by their own video list: packs named after one of
 * its performers or its Studio (at most `MAX_TPB_PACKS`), a video Matching by rule (f), and that
 * video's stream (pack info hash and file index). Never throws.
 */
export async function tpbPackLeads(host: Host, base: string, facts: SceneFacts, now: number): Promise<PackLead[]> {
  if (facts.movie) return [];
  const packs = (await tpbPackList(host, base, now))
    .filter(([, name]) => performerMatches(facts, name) || studioMatches(facts, name))
    .slice(0, MAX_TPB_PACKS);
  // Every pack's video list in one host call, then every matched video's stream in another
  // (`http.fetchMany`).
  const metas = await fetchAll(host.http, packs.map(([id]) => packRequest(`${base}/meta/Porn/${encodeURIComponent(id)}.json`)));
  const found: { name: string; videoId: string }[] = [];
  packs.forEach(([, name], i) => {
    try {
      const meta = jsonOf(metas[i]!) as { meta?: { videos?: unknown } };
      const videos = Array.isArray(meta.meta?.videos) ? (meta.meta.videos as PackVideo[]) : [];
      const video = videos.find((v) => {
        const line = packVideoName(v);
        return line !== null && typeof v.id === "string" && releaseMatchesScene(facts, line);
      });
      if (video) found.push({ name, videoId: (video.id as string).split(":").map(encodeURIComponent).join(":") });
    } catch {
      // One pack the addon could not answer for: the others still count.
    }
  });
  const answers = await fetchAll(host.http, found.map(({ videoId }) => packRequest(`${base}/stream/Porn/${videoId}.json`)));
  const leads: PackLead[] = [];
  found.forEach(({ name }, i) => {
    try {
      const answer = jsonOf(answers[i]!) as { streams?: unknown };
      const streams = Array.isArray(answer.streams) ? (answer.streams as { infoHash?: unknown; fileIdx?: unknown }[]) : [];
      const stream = streams.find((s) => typeof s.infoHash === "string" && /^[0-9a-f]{40}$/i.test(s.infoHash));
      if (!stream) return;
      leads.push({
        candidate: { infoHash: (stream.infoHash as string).toLowerCase(), title: name, indexer: TPB_INDEXER },
        ...(typeof stream.fileIdx === "number" ? { pointed: stream.fileIdx } : {}),
      });
    } catch {
      // The addon could not give this video's stream: the other packs still count.
    }
  });
  return leads;
}

// ---- Listing and choosing -----------------------------------------------------------------------

/**
 * A pack's files through Ether, or null when it cannot be listed (uncached torrent, NZB refused).
 * A torrent known by descriptor alone is listed by its candidate: Ether fetches the torrent through
 * its indexer, then asks debrid (`release_files`, `internal/plugins/adapters/kindresolver.go` at
 * 9e06f652a); what debrid said is set on `pack.cached`, so a caller can tell an uncached torrent
 * from a listing that failed (`cached` left unset).
 */
export async function listFiles(host: Host, pack: Candidate): Promise<ReleaseFile[] | null> {
  const sources = host.sources;
  if (!sources) return null;
  // Without what was last said of its cache: Ether echoes the candidate's `cached` when no debrid is asked.
  const { file: _file, fileSize: _fileSize, cached: _cached, cachedBy: _cachedBy, ...candidate } = pack;
  try {
    const answer = await sources.resolve(
      pack.infoHash ? { kind: "release_files", infoHash: pack.infoHash } : { kind: "release_files", candidate },
    );
    const listed = candidatesOf(answer)[0] as (Candidate & { files?: unknown }) | undefined;
    if (!listed) return null;
    if (debridTorrent(pack)) {
      // Only a torrent a debrid service holds plays. Ether leaves `cached` out when it is false
      // (`omitempty`, `internal/core/kinditem.go`) and when no debrid service is set up.
      pack.cached = listed.cached === true;
      if (!pack.cached) return null;
    }
    const files = Array.isArray(listed.files) ? (listed.files as Partial<ReleaseFile>[]) : [];
    // No files at all is no listing (Ether leaves `files` out when it has none): read again next time.
    if (files.length === 0) return null;
    return files.flatMap((f) => {
      if (typeof f.index !== "number" || typeof f.path !== "string") return [];
      const index = f.index;
      // The videos inside an archive set, as files of their own (Ether reads the set's directory for an
      // NZB: `release_files` in `internal/plugins/adapters/kindresolver.go`, `ListArchiveMembers`).
      // Only stored (uncompressed) ones stream from Usenet: `usenet_check` refuses a compressed
      // video member (#726, `internal/stream/check_articles.go`). Torrent listings carry none.
      const inside = (Array.isArray(f.members) ? f.members : []).flatMap((m) =>
        m && m.stored === true && typeof m.path === "string" && VIDEO_FILE.test(m.path) ? [{ index, path: m.path, size: typeof m.size === "number" ? m.size : 0, insideArchive: true }] : []);
      return [{ index, path: f.path, size: typeof f.size === "number" ? f.size : 0 }, ...inside];
    });
  } catch {
    return null;
  }
}

/**
 * What listing a pack costs, cheapest first: a debrid query for a torrent with an info hash (about
 * a second); a torrent known by descriptor alone, fetched through its indexer before debrid is
 * asked; an NZB grab (15–20 s).
 */
export const listingCost = (c: Candidate) => (c.infoHash ? 0 : descriptorOnly(c) ? 1 : 2);

/** At most this many matched torrents nobody holds are kept, after the ones that play now. */
export const MAX_DOWNLOADABLE = 2;

/** What the pack search did, for the job's message: the owner's only view of it. */
export interface PackStats {
  /** Pack-like results seen (named after the Scene's performer or Studio, with a pack word). */
  seen: number;
  /** Of those, how many can play now (debrid-cached torrents, NZBs). */
  packs: number;
  /** How many had no info hash, torrent reference or NZB link (a magnet alone included). */
  noLink: number;
  /** Torrents no debrid service holds (asked by info hash, or found so when listed by descriptor). */
  uncached: number;
  /**
   * Torrents known by Ether's descriptor alone (`descriptorOnly`), kept to list: whether debrid
   * holds one is known only once it is listed, when it moves to `packs` or `uncached`.
   */
  unchecked: number;
  /** Packs put aside for this Scene (a failed Play, an incomplete NZB): not looked at. */
  putAside: number;
  /** Packs to list beyond the `MAX_LEADS` kept, in listing order: never listed for this Scene. */
  beyondLeads: number;
  /** `release_files` calls made for this Scene. */
  listings: number;
  /** In the packs listed: video files, and RAR/7z/ZIP parts (whose videos cannot be seen). */
  videos: number;
  archives: number;
  /** Packs listed before (by any Scene) whose remembered files were looked through. */
  known?: number;
  /** Packs not listed because the job ran `PACK_WINDOW_MS`, or a part of a series whose part held only archives. */
  skipped?: number;
  /** Listings that gave no files (an NZB the indexer did not send in time, a refusal): not remembered. */
  unread?: number;
}

export const emptyStats = (): PackStats => ({ seen: 0, packs: 0, noLink: 0, uncached: 0, unchecked: 0, putAside: 0, beyondLeads: 0, listings: 0, videos: 0, archives: 0, known: 0, skipped: 0, unread: 0 });

/**
 * A scene group's release name (`Riley.Reid.Part1.Pack.XXX-U4A`): no spaces, a `-GROUP` at the
 * end. Usenet groups post those as RAR sets, whose file names say nothing about the Scenes inside
 * (seen 2026-11-21: one listing came back as 329 archive parts). Uploaders' own packs (`Riley Reid
 * PART 4 MegaPACK`) hold plain videos.
 */
export const likelyArchived = (name: string) => !/\s/.test(name.trim()) && /-[A-Za-z0-9]{2,12}$/.test(name.trim());

/** A numbered part of a series: `Riley Reid PART 4 MegaPACK` → `{series: "rileyreidmegapack", part: 4}`. */
export function packPart(name: string): { series: string; part: number } | null {
  const m = /(?:^|[^a-z0-9])(?:part|pt|vol(?:ume)?)[ ._-]*0*(\d{1,3})(?![0-9])/i.exec(name);
  if (!m) return null;
  const series = `${name.slice(0, m.index)} ${name.slice(m.index + m[0].length)}`.toLowerCase().replace(/[^a-z]/g, "");
  return { series, part: +m[1]! };
}

/** What the order of a Scene's packs goes by: its day and year, and the packs listed so far (`pack-index.ts`). */
export interface LeadContext {
  /** The Scene's release day (UTC ms), or null. */
  day: number | null;
  year: number | null;
  /** Listed packs in brief, by `keptKey`. */
  spans: Map<string, PackSpan>;
}

/** The Scene's day and year, from `YYYY-MM-DD`. */
export function sceneDayOf(date: string | null | undefined): { day: number | null; year: number | null } {
  const m = date ? /^(\d{4})-(\d{2})-(\d{2})/.exec(date) : null;
  return m ? { day: Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!), year: +m[1]! } : { day: null, year: null };
}

/** A Scene's lead context: its date, and what the index knows of these packs (`keptKey`s). */
export async function leadContext(host: Host, facts: SceneFacts, keys: string[]): Promise<LeadContext> {
  const spans = new Map<string, PackSpan>();
  const index = new PackIndex(host);
  for (const key of new Set(keys)) {
    const span = await index.get(key).catch(() => null);
    if (span) spans.set(key, span);
  }
  return { ...sceneDayOf(facts.date), spans };
}

/**
 * The part of a numbered series the Scene's day should be in, from the parts listed so far
 * (2026-11-23): SiteRips are posted in date order, so a part's days place the others. Between two
 * known parts, by their middle days; past the ends, by the nearest part's pace (its own days per
 * part, at least a month). Null when no part of the series names its days.
 */
export function seriesTarget(series: string, day: number | null, spans: Iterable<PackSpan>): number | null {
  if (day === null) return null;
  // [middle day, part, days it spans]
  const points: [number, number, number][] = [];
  for (const span of spans) {
    const part = packPart(span.t);
    if (part?.series !== series || span.lo === undefined || span.hi === undefined) continue;
    if (day >= span.lo && day <= span.hi) return part.part;
    points.push([(span.lo + span.hi) / 2, part.part, span.hi - span.lo]);
  }
  if (points.length === 0) return null;
  points.sort((a, b) => a[0] - b[0]);
  const month = 30 * 86_400_000;
  if (points.length === 1) {
    const [mid, part, width] = points[0]!;
    return part + (day - mid) / Math.max(month, width);
  }
  let i = points.findIndex((p) => p[0] >= day);
  if (i === -1) i = points.length - 1;
  if (i === 0) i = 1;
  const [d0, p0] = points[i - 1]!;
  const [d1, p1] = points[i]!;
  const pace = d1 === d0 ? month : (d1 - d0) / (p1 - p0 || 1);
  return p0 + (day - d0) / pace;
}

/**
 * The order packs are listed in, likeliest and cheapest first: the TPB addon's curated MegaPacks
 * (their video already Matched); then packs whose listed days cover the Scene's date, those not
 * listed yet, and last those whose days are all elsewhere (`pack-index.ts`); plain videos before
 * scene groups' RAR sets; packs named with the Scene's year before others, and those named with
 * another year last (2026-11-23); debrid-cached torrents (a debrid query, about a second), then
 * torrents known by Ether's descriptor alone (a torrent grab through the indexer, then debrid),
 * before NZBs (an NZB grab, 15–20 s); then a numbered series from the part the Scene's date should be in
 * (`seriesTarget`), or while none of it is listed from its middle part (`MIDDLE_FIRST_PARTS` or more
 * parts) or part 1, outwards; then the largest.
 * Stable: the same leads and context list the same way.
 */
export function orderLeads(leads: PackLead[], ctx?: LeadContext): PackLead[] {
  const spans = ctx?.spans ?? new Map<string, PackSpan>();
  const parts = new Map<string, number[]>();
  for (const l of leads) {
    const part = packPart(l.candidate.title ?? "");
    if (part) parts.set(part.series, [...(parts.get(part.series) ?? []), part.part]);
  }
  const targets = new Map<string, number>();
  for (const [series, list] of parts) {
    const known = seriesTarget(series, ctx?.day ?? null, spans.values());
    const sorted = [...list].sort((a, b) => a - b);
    // Unplaced: a long series is opened in the middle, whose days halve the search; a short one from part 1.
    targets.set(series, known ?? (sorted.length >= MIDDLE_FIRST_PARTS ? sorted[Math.floor((sorted.length - 1) / 2)]! : sorted[0]!));
  }
  const rankOf = (l: PackLead) => {
    const name = l.candidate.title ?? "";
    const part = packPart(name);
    const cover = coverOf(spans.get(keptKeyOf(l.candidate)), ctx?.day ?? null);
    const year = titleYear(name);
    return {
      tpb: l.candidate.indexer === TPB_INDEXER ? 0 : 1,
      cover: cover === "in" ? 0 : cover === "unknown" ? 1 : 2,
      archived: likelyArchived(name) ? 1 : 0,
      year: !ctx?.year || year === null ? 1 : year === ctx.year ? 0 : 2,
      cost: listingCost(l.candidate),
      series: part ? 0 : 1,
      seriesName: part?.series ?? "",
      distance: part ? Math.abs(part.part - targets.get(part.series)!) : 0,
      part: part?.part ?? 0,
      size: l.candidate.size ?? 0,
      name,
    };
  };
  return leads
    .map((l) => ({ l, r: rankOf(l) }))
    .sort((a, b) =>
      a.r.tpb - b.r.tpb ||
      a.r.cover - b.r.cover ||
      a.r.archived - b.r.archived ||
      a.r.year - b.r.year ||
      a.r.cost - b.r.cost ||
      a.r.series - b.r.series ||
      a.r.seriesName.localeCompare(b.r.seriesName) ||
      a.r.distance - b.r.distance ||
      a.r.part - b.r.part ||
      b.r.size - a.r.size ||
      a.r.name.localeCompare(b.r.name))
    .map(({ l }) => l);
}

/** The pack with `file` chosen. */
export const withFile = (lead: PackLead, file: ReleaseFile): Candidate => ({ ...lead.candidate, fileIndex: file.index, file: file.path, fileSize: file.size, ...(file.insideArchive ? { insideArchive: true } : {}) });

/** A Pack's files less those put aside for the Scene (a file found the wrong length, say). */
export const filesLeft = (lead: PackLead, files: ReleaseFile[], aside: Aside): ReleaseFile[] =>
  aside === NOTHING_ASIDE ? files : files.filter((f) => !aside.has(withFile(lead, f)));

/**
 * The pack with the Scene's file chosen, from a pack's list; null when the Scene is not in it.
 * With an `asker` (the prepare job, an Ether with a language model), a pack whose best files tie
 * or where the rule finds nothing may instead be answered from the model's remembered answer, or
 * become the run's pending question (`asker.state.pending`, answered null here): the job asks it
 * as a step of its own (`pack-ai.ts`). A confident rule match never goes to the model.
 */
async function chooseIn(facts: SceneFacts, lead: PackLead, all: ReleaseFile[], aside: Aside, asker?: PackTieBreaker): Promise<Candidate | null> {
  // A file put aside for the Scene (the wrong length) is not chosen again; the Pack's others are.
  const files = filesLeft(lead, all, aside);
  if (asker) return asker.choose(facts, lead, files);
  const file = matchFile(facts, files, lead.pointed, lead.candidate.title);
  return file ? withFile(lead, file) : null;
}

const ARCHIVE_PART = /\.(?:rar|r\d{2}|7z|zip|\d{3})$/i;

/** Where a Scene's pack search stands: packs to list, searches still to make, and what it did. */
export interface PackSearchState {
  /** Packs to list, in listing order (`orderLeads`). */
  leads: PackLead[];
  /** Indexer searches not made yet (`packQueries`). */
  queries: string[];
  /** Packs already considered (`releaseKey`), so none is counted or listed twice. */
  tried: string[];
  /** Pack searches made. */
  searches: number;
  /** Made from Background work (`SearchState.savedOnly`). */
  savedOnly?: boolean;
  stats: PackStats;
  /** Whole releases the last performers' title searches found that do not play now (stored with the rest). */
  found?: Candidate[];
}

/**
 * A torrent known by descriptor alone, once its Scene's file is chosen from its remembered list:
 * whether debrid holds it is asked now (`checkDescriptors`), once, and the pack is counted where
 * the answer puts it. Answers whether it plays now; any other pack is answered as it stands.
 */
async function descriptorPlays(host: Host, lead: PackLead, stats: PackStats): Promise<boolean> {
  if (!descriptorOnly(lead.candidate) || lead.candidate.cached !== undefined) return playsNow(lead.candidate);
  await checkDescriptors(host, [lead.candidate], 1);
  countDescriptor(lead.candidate, stats);
  return playsNow(lead.candidate);
}

/** The Pack's file chosen, with what debrid said of the Pack (`descriptorPlays`). */
const withCacheOf = (found: Candidate, pack: Candidate): Candidate => ({ ...found, cached: pack.cached, ...(pack.cachedBy ? { cachedBy: pack.cachedBy } : {}) });

/** A torrent known by descriptor alone, now that debrid answered for it: counted as playing or not cached. */
function countDescriptor(c: Candidate, stats: PackStats): void {
  if (c.cached === undefined) return;
  stats.unchecked--;
  if (c.cached) stats.packs++;
  else stats.uncached++;
}

/**
 * Consider packs found: count them, skip those without a link or not cached, match packs listed
 * before (by any Scene) at once, for free, and add the rest to the leads.
 */
async function take(
  host: Host,
  facts: SceneFacts,
  aside: Aside,
  state: PackSearchState,
  leads: PackLead[],
  asker?: PackTieBreaker,
): Promise<Candidate | null> {
  const store = new PackStore(host);
  const tried = new Set(state.tried);
  const untried: PackLead[] = [];
  for (const lead of leads) {
    // Kept without an NZB link's API key: `tried` is stored with the run. A pack with nothing to
    // key it by is kept by its name, so a second search's copy is not counted again.
    const key = keptKeyOf(lead.candidate) || `x:${lead.candidate.title ?? ""}`;
    // Each pack is counted once, under why it is not looked at if it is not.
    if (tried.has(key)) continue;
    tried.add(key);
    state.tried.push(key);
    state.stats.seen++;
    // No info hash, torrent reference or NZB (a magnet alone included): nothing debrid or Usenet can be asked about.
    if (!debridTorrent(lead.candidate) && !lead.candidate.nzbRef) {
      state.stats.noLink++;
      continue;
    }
    if (aside.has(lead.candidate)) {
      state.stats.putAside++;
      continue;
    }
    untried.push(lead);
  }
  await markCached(host, untried.map((l) => l.candidate));
  // A torrent known by descriptor alone is kept to list: listing it says whether debrid holds it.
  const described = untried.filter((l) => descriptorOnly(l.candidate) && l.candidate.cached === undefined);
  const usable = untried.filter((l) => playsNow(l.candidate) || described.includes(l));
  state.stats.uncached += untried.length - usable.length;
  state.stats.unchecked += described.length;
  state.stats.packs += usable.length - described.length;
  for (const lead of usable) {
    // A question waits for the model: the rest are matched after it, as leads (free when listed before).
    if (asker?.state.pending) {
      state.leads.push(lead);
      continue;
    }
    const files = await store.get(releaseKey(lead.candidate));
    if (!files) {
      state.leads.push(lead);
      continue;
    }
    state.stats.known = (state.stats.known ?? 0) + 1;
    const found = await chooseIn(facts, lead, files, aside, asker);
    if (found && (await descriptorPlays(host, lead, state.stats))) return withCacheOf(found, lead.candidate);
  }
  return null;
}

/**
 * Start a Scene's pack search: the TPB addon's MegaPacks first (`base`, when set up). When one of
 * them is to be listed, the indexer searches wait for a later step (a curated pack whose video
 * Matched likely holds the Scene); otherwise they run now. Search errors propagate.
 */
export async function startPackSearch(
  host: Host,
  facts: SceneFacts,
  aside: Aside,
  now: number,
  base: string | null,
  /** Pack searches already made alongside the Scene's own (`findReleases`), by query. */
  answered: ReadonlyMap<string, unknown> = new Map(),
  /** The job call's clock: the indexers' pack searches wait for a later call once it has run long. */
  budget?: CallClock,
  /** The language model's tie-breaker (`pack-ai.ts`), in the prepare job when Ether has a model. */
  asker?: PackTieBreaker,
  /** Made from Background work (`SearchState.savedOnly`). */
  savedOnly = false,
): Promise<{ found: Candidate | null; state: PackSearchState }> {
  const state: PackSearchState = { leads: [], queries: host.sources ? packQueries(facts) : [], tried: [], searches: 0, stats: emptyStats(), ...(savedOnly ? { savedOnly } : {}) };
  if (base && host.sources) {
    const found = await take(host, facts, aside, state, await tpbPackLeads(host, base, facts, now), asker);
    if (found) return { found, state };
    if (state.leads.length > 0 || asker?.state.pending) {
      // The answers in hand are kept as leads, after the curated packs.
      const more = await takeAnswered(host, facts, aside, state, answered, asker);
      if (more) return { found: more, state };
      state.leads = orderLeads(state.leads, await leadContext(host, facts, [...state.tried]));
      return { found: null, state };
    }
  }
  return {
    found: (await takeAnswered(host, facts, aside, state, answered, asker)) ?? (await searchPacks(host, facts, aside, state, budget, asker)),
    state,
  };
}

/** The packs one search's answer names that may hold the Scene. */
const packLeadsOf = (facts: SceneFacts, answer: unknown): PackLead[] =>
  candidatesOf(answer)
    .filter((c) => typeof c.title === "string" && isPackFor(facts, c.title))
    .map((candidate) => ({ candidate }));

/** Take the packs from searches already answered, and drop those searches from the queue. */
async function takeAnswered(
  host: Host,
  facts: SceneFacts,
  aside: Aside,
  state: PackSearchState,
  answered: ReadonlyMap<string, unknown>,
  asker?: PackTieBreaker,
): Promise<Candidate | null> {
  const done = state.queries.filter((q) => answered.has(q));
  if (done.length === 0) return null;
  state.queries = state.queries.filter((q) => !answered.has(q));
  return take(host, facts, aside, state, done.flatMap((q) => packLeadsOf(facts, answered.get(q))), asker);
}

/**
 * Make the pack searches left (`packQueries`: at most `MAX_PACK_SEARCHES`), `SEARCH_WAVE` at a
 * time, matching packs listed before as they come and stopping at one that holds the Scene; the
 * packs to list join the leads, in listing order. Search errors propagate.
 */
export async function searchPacks(
  host: Host,
  facts: SceneFacts,
  aside: Aside,
  state: PackSearchState,
  budget?: CallClock,
  asker?: PackTieBreaker,
): Promise<Candidate | null> {
  const sources = host.sources;
  while (sources && state.queries.length > 0) {
    // A wave at a time: packs the wave found are listed before the next wave, and no wave starts
    // once the call has run `SLOW_STEP_BEFORE_MS` (the next call carries on), or while a question
    // waits for the model.
    if (state.leads.length > 0 || asker?.state.pending) break;
    if (budget && (budget.windowOver || !maySlowStep(budget))) break;
    tookSlowStep(budget);
    const wave = state.queries.splice(0, SEARCH_WAVE);
    state.searches += wave.length;
    // A pack search is any Scene's of that performer or Studio, so its answer is kept for a day
    // (`pack-search-cache.ts`).
    const answers = await Promise.all(wave.map((query) => packSearch(host, query, Date.now(), { savedOnly: state.savedOnly })));
    const leads = wave.flatMap((_, i) => packLeadsOf(facts, answers[i]));
    const found = await take(host, facts, aside, state, leads, asker);
    if (found) return found;
  }
  // Every lead is kept (up to `MAX_LEADS`): the order changes as packs are listed, and
  // `MAX_PACK_LISTINGS` bounds what is listed.
  const ordered = orderLeads(state.leads, await leadContext(host, facts, [...state.tried]));
  state.stats.beyondLeads += Math.max(0, ordered.length - MAX_LEADS);
  state.leads = ordered.slice(0, MAX_LEADS);
  return null;
}

/**
 * A numbered series' other parts, once one part held only RAR/7z/ZIP parts: a poster packs every
 * part the same way, and an archive's videos cannot be seen (seen 2026-11-22: ten listings of one
 * Scene's job, 196 archive parts and no video). Takes them off `leads`; answers how many.
 */
function dropSeries(leads: PackLead[], listed: PackLead): number {
  const series = packPart(listed.candidate.title ?? "")?.series;
  if (!series) return 0;
  const before = leads.length;
  const kept = leads.filter((l) => packPart(l.candidate.title ?? "")?.series !== series);
  leads.splice(0, leads.length, ...kept);
  return before - kept.length;
}

/** How a job call lists packs: its clock, and the new listings it has made. */
export interface ListingBudget extends CallClock {
  listed: number;
}

/**
 * List packs from the front of `leads` (taken off as they are tried) until one holds the Scene:
 * at most `MAX_LISTINGS_PER_CALL` new listings, a debrid listing (about a second) started only in
 * the first `PACK_CALL_BUDGET_MS` of the call and an NZB listing (a grab, 15–20 s) only in the
 * first `SLOW_STEP_BEFORE_MS`, and `MAX_PACK_LISTINGS` for the Scene in all (`stats.listings`).
 * A pack listed meanwhile (by another Scene's job) is matched for free. Listing errors skip that
 * pack. Stops when a pack leaves a question for the model (`asker.state.pending`).
 */
export async function listPacks(
  host: Host,
  facts: SceneFacts,
  leads: PackLead[],
  stats: PackStats,
  now: number,
  budget: ListingBudget,
  asker?: PackTieBreaker,
  /** Packs this Scene already considered (`keptKey`): their days place a series' other parts. */
  known: string[] = [],
  /** What is put aside for the Scene: a Pack's file found the wrong length is not chosen again. */
  aside: Aside = NOTHING_ASIDE,
): Promise<Candidate | null> {
  const store = new PackStore(host);
  let ctx: LeadContext | null = null;
  // A question waiting for the model is asked first, as a step of its own.
  while (leads.length > 0 && !asker?.state.pending) {
    const lead = leads[0]!;
    const key = releaseKey(lead.candidate);
    let files = await store.get(key, now);
    if (!files) {
      // An NZB, or a torrent known by descriptor alone: a grab through its indexer, 5-20 s.
      const slow = !lead.candidate.infoHash;
      const spent =
        budget.windowOver ||
        budget.listed >= MAX_LISTINGS_PER_CALL ||
        stats.listings >= MAX_PACK_LISTINGS ||
        (slow ? !maySlowStep(budget) : budget.listed > 0 && budget.clock() - budget.startedAt >= PACK_CALL_BUDGET_MS);
      if (spent) return null;
      if (slow) tookSlowStep(budget);
      budget.listed++;
      stats.listings++;
      leads.shift();
      const described = descriptorOnly(lead.candidate) && lead.candidate.cached === undefined;
      files = await listFiles(host, lead.candidate);
      if (described) countDescriptor(lead.candidate, stats);
      if (!files) {
        // A torrent debrid does not hold is counted so (`countDescriptor`); anything else could not be read.
        if (!(described && lead.candidate.cached === false)) stats.unread = (stats.unread ?? 0) + 1;
        continue;
      }
      const videos = files.filter(isVideoFile).length;
      const archives = files.filter((f) => ARCHIVE_PART.test(f.path)).length;
      stats.videos += videos;
      stats.archives += archives;
      const span = await store.put(key, files, now, lead.candidate);
      if (videos === 0 && archives > 0) stats.skipped = (stats.skipped ?? 0) + dropSeries(leads, lead);
      // What this pack's days say about the rest (a series' other parts) changes their order.
      if (span.lo !== undefined && leads.length > 1) {
        ctx ??= await leadContext(host, facts, [...known, ...leads.map((l) => keptKeyOf(l.candidate))]);
        ctx.spans.set(keptKey(key), span);
        leads.splice(0, leads.length, ...orderLeads(leads, ctx));
      }
    } else {
      stats.known = (stats.known ?? 0) + 1;
      leads.shift();
    }
    const found = await chooseIn(facts, lead, files, aside, asker);
    if (found && (await descriptorPlays(host, lead, stats))) return withCacheOf(found, lead.candidate);
  }
  return null;
}

/** The most packs read before that one Play opens (a debrid check each, for a torrent) before its own searches. */
const MAX_KNOWN_OPENED = 8;

/**
 * Packs read before that may hold the Scene, looked in before its own searches (2026-11-30): live,
 * `Die Sperma-Madonna` was in a Pack an earlier Play had read, but its twelve searches found
 * nothing first, and StashFlow had stopped waiting by the time the Pack was looked in (64 s). Packs
 * named after the Scene's Studio or a performer (`isPackFor`) are matched by the rule first, all of
 * them, for free; then the language model is asked (as the job's next step, `asker.state.pending`)
 * only about a pack whose days cover the Scene's date (`coverOf`) and where the rule ties or finds
 * nothing, so a Scene from elsewhere costs no question before its searches. Before the searches
 * only a confident rule match or the model's own pick is played: a tie the model does not settle
 * waits for the pack search, where the rule's pick stands. Without a model the rule's pick stands
 * here too.
 */
export async function knownPacks(host: Host, facts: SceneFacts, aside: Aside, asker?: PackTieBreaker): Promise<Candidate | null> {
  const { day, year } = sceneDayOf(facts.date);
  const store = new PackStore(host);
  const spans = new Map((await new PackIndex(host).all().catch(() => [] as [string, PackSpan][])).filter(([, span]) => isPackFor(facts, span.t)));
  // The pack search's own order (`orderLeads`): days covering the Scene's first, plain videos before
  // archive sets, the Scene's year, a series from the part its days point to.
  const kept = new Map<string, ReadPack>();
  for (const key of spans.keys()) {
    const pack = await store.withRelease(key);
    if (pack && !aside.has(pack.release)) kept.set(key, { ...pack, files: filesLeft({ candidate: pack.release }, pack.files, aside) });
  }
  const named = orderLeads([...kept.values()].map(({ release }) => ({ candidate: release })), { day, year, spans }).map((lead) => {
    const key = keptKeyOf(lead.candidate);
    return [spans.get(key)!, kept.get(key)!] as const;
  });
  let opened = 0;
  /** The pack as a lead, when it plays now (a torrent a debrid service holds, or an NZB). */
  const open = async (release: Candidate): Promise<PackLead | null> => {
    if (opened >= MAX_KNOWN_OPENED) return null;
    opened++;
    const lead: PackLead = { candidate: { ...release } };
    await markCached(host, [lead.candidate]);
    // A torrent known by descriptor alone: debrid is asked through `release_files`.
    await checkDescriptors(host, [lead.candidate], 1);
    return playsNow(lead.candidate) ? lead : null;
  };
  const toAsk: ReadPack[] = [];
  for (const [span, pack] of named) {
    const rule = ruleChoice(facts, pack.files, undefined, pack.release.title);
    // Without a model the rule's pick stands, a tie's too, as in the pack search (`chooseIn`).
    if (rule.best && (rule.tied.length < 2 || !asker?.enabled)) {
      const lead = await open(pack.release);
      if (lead) {
        await store.touch(keptKeyOf(pack.release), Date.now());
        return withFile(lead, rule.best);
      }
    } else if (asker?.enabled && coverOf(span, day) === "in") {
      toAsk.push(pack);
    }
  }
  for (const { release, files } of toAsk) {
    const lead = await open(release);
    if (!lead) continue;
    const found = await asker!.choose(facts, lead, files, true);
    if (found || asker!.state.pending) return found;
  }
  return null;
}
