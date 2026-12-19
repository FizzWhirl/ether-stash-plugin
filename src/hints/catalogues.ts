// The Hint providers' catalogues, walked by the recent-release feed (`playback/feed.ts`) every time
// it reads the indexers (2026-11-24). Each poll reads, from every provider that is on and not set
// aside (`providers.ts`):
//
// - **TPB 4K Porn**: `stashdb_cat`, the StashDB Scenes it holds torrents for, newest first, plus
//   one deeper page each poll (`tpbSkip`, starting again from the top after the last page), so
//   over time every Scene it knows is looked at; and `xxx_recent` / `xxx_fhd_recent`, whose ids
//   (`jstrm:<base64 JSON>`) carry the release name (`t`) and info hash (`h`) themselves.
// - **Porn Tube**: `tpdb_catalog`, newest first; each new entry's `/stream` gives its torrents with
//   full release names (`TheLifeErotic.26.11.22.Hitomi.Hairy.2.XXX.720p.HEVC.x265.PRT`). The entry's
//   id is its ThePornDB Scene's number (`porndb:11876860`), handed on with each release
//   (`tpdbNumber`), so a ThePornDB Catalogue reads that Scene first.
// - **Adult Stremio Addon**: `recent`; a `pornrips:` id is the release name as a slug
//   (`evilangel-26-11-23-lacey-jayne-xxx-1080p-hevc-x265-prt`) and its `/stream` the info hash.
//   Its `knaben:` entries carry no release name and are skipped.
//
// Release names go into the feed's queue and are matched to StashDB Scenes as the indexers' are.
// StashDB ids from `stashdb_cat` go into their own queue and are asked about one by one, as Play
// does. Every request has `CATALOGUE_TIMEOUT_MS`; a provider whose requests all fail is set aside
// and the others carry on.

import type { Host, HostFetchRequest } from "../host.ts";
import { fetchAll, type Fetched } from "../http-many.ts";
import type { Candidate } from "../playback/search.ts";
import { errorMessage } from "./tpb.ts";
import { noteOutcome, parseAddonJson, PROVIDERS, readyProviders, type ProviderId } from "./providers.ts";

export const CATALOGUE_TIMEOUT_MS = 5000;
/** At most this many new entries' streams are read per provider per poll. */
export const STREAMS_PER_POLL = 24;
/** TPB's `stashdb_cat` page size. */
export const TPB_PAGE = 20;

/** A Hint provider's release, with its ThePornDB Scene's number when the provider names one. */
export type HintCandidate = Candidate & { tpdbNumber?: number };

export interface HintPoll {
  /** Release names with info hashes, for the feed's queue. */
  candidates: HintCandidate[];
  /** StashDB Scene ids TPB holds torrents for. */
  stashIds: string[];
  /** Keys read for the first time this poll, to remember as seen. */
  seen: string[];
  /** The next deeper `stashdb_cat` page. */
  tpbSkip: number;
  /** Providers that failed this poll, with why. */
  errors: string[];
}

interface Meta {
  id?: unknown;
}

interface Stream {
  infoHash?: unknown;
  title?: unknown;
  description?: unknown;
  behaviorHints?: { filename?: unknown; videoSize?: unknown } | null;
}

const HASH = /^[0-9a-f]{40}$/i;

function metasOf(f: Fetched | undefined): Meta[] | null {
  if (!f?.response || f.response.status !== 200) return null;
  try {
    const parsed = parseAddonJson(f.response.body) as { metas?: unknown };
    return Array.isArray(parsed.metas) ? (parsed.metas as Meta[]) : [];
  } catch {
    return null;
  }
}

function streamsOf(f: Fetched | undefined): Stream[] | null {
  if (!f?.response || f.response.status !== 200) return null;
  try {
    const parsed = parseAddonJson(f.response.body) as { streams?: unknown };
    return Array.isArray(parsed.streams) ? (parsed.streams as Stream[]) : [];
  } catch {
    return null;
  }
}

const whyFailed = (f: Fetched | undefined) => (f?.error ? errorMessage(f.error) : f?.response ? `HTTP ${f.response.status}` : "no answer");

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Base64 or base64url text as UTF-8 (QuickJS may lack `atob` and `TextDecoder`). */
export function fromBase64(s: string): string {
  let bytes = "";
  let acc = 0;
  let bits = 0;
  for (const c of s) {
    const v = c === "+" || c === "-" ? 62 : c === "/" || c === "_" ? 63 : B64.indexOf(c);
    if (v < 0) continue;
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes += "%" + ((acc >> bits) & 0xff).toString(16).padStart(2, "0");
    }
  }
  try {
    return decodeURIComponent(bytes);
  } catch {
    return bytes.replace(/%([0-9a-f]{2})/g, (_w, h: string) => String.fromCharCode(Number.parseInt(h, 16)));
  }
}

/** A TPB `jstrm:` id's release, when it names one. */
export function jstrmRelease(id: string): Candidate | null {
  if (!id.startsWith("jstrm:")) return null;
  try {
    const o = JSON.parse(fromBase64(id.slice("jstrm:".length))) as { h?: unknown; t?: unknown };
    if (typeof o.h !== "string" || !HASH.test(o.h) || typeof o.t !== "string" || !o.t.trim()) return null;
    return { infoHash: o.h.toLowerCase(), title: o.t.trim(), indexer: PROVIDERS.tpb.label };
  } catch {
    return null;
  }
}

/** A PornRips slug as a release name: `evilangel-26-11-23-lacey-jayne-xxx-1080p` → `evilangel 26 11 23 lacey jayne xxx 1080p`. */
export const slugName = (slug: string) => slug.replace(/[-_.]+/g, " ").trim();

/** The line of a Porn Tube stream's text that is its release name (the one with a `YY.MM.DD` date). */
export function releaseLine(stream: Stream): string | null {
  const texts = [stream.title, stream.description, stream.behaviorHints?.filename].filter((t): t is string => typeof t === "string");
  const lines = texts.flatMap((t) => t.split(/\r?\n/)).map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => /(?:^|[ ._-])\d{2}[ ._-]\d{2}[ ._-]\d{2}(?:[ ._-]|$)/.test(l)) ?? null;
}

const get = (url: string): HostFetchRequest => ({ url, headers: { Accept: "application/json" }, timeoutMs: CATALOGUE_TIMEOUT_MS });

/**
 * One poll of every ready provider's catalogues. `seen` holds keys already read (never re-read);
 * nothing here throws, and a provider that fails costs only its own requests.
 */
export async function pollHintCatalogues(host: Host, now: number, seen: ReadonlySet<string>, tpbSkip = 0): Promise<HintPoll> {
  const out: HintPoll = { candidates: [], stashIds: [], seen: [], tpbSkip, errors: [] };
  const ready = new Set((await readyProviders(host, now)).map((p) => p.id));
  if (ready.size === 0) return out;
  const fresh = (key: string) => !seen.has(key) && !out.seen.includes(key);

  // Round 1: the catalogue pages.
  const pages: { provider: ProviderId; name: string; request: HostFetchRequest }[] = [];
  const tpb = PROVIDERS.tpb.base;
  if (ready.has("tpb")) {
    pages.push({ provider: "tpb", name: "stashdb", request: get(`${tpb}/catalog/Porn/stashdb_cat.json`) });
    if (tpbSkip > 0) pages.push({ provider: "tpb", name: "stashdb-deep", request: get(`${tpb}/catalog/Porn/stashdb_cat/skip=${tpbSkip}.json`) });
    pages.push({ provider: "tpb", name: "recent", request: get(`${tpb}/catalog/Porn/xxx_recent.json`) });
    pages.push({ provider: "tpb", name: "recent", request: get(`${tpb}/catalog/Porn/xxx_fhd_recent.json`) });
  }
  if (ready.has("porntube")) pages.push({ provider: "porntube", name: "new", request: get(`${PROVIDERS.porntube.base}/catalog/movie/tpdb_catalog.json`) });
  if (ready.has("asa")) pages.push({ provider: "asa", name: "recent", request: get(`${PROVIDERS.asa.base}/catalog/porn/recent.json`) });
  const answers = await fetchAll(host.http, pages.map((p) => p.request));

  const worked = new Map<ProviderId, boolean>();
  const why = new Map<ProviderId, string>();
  const toStream: { provider: ProviderId; id: string }[] = [];
  pages.forEach((page, i) => {
    const metas = metasOf(answers[i]);
    if (metas === null) {
      if (!worked.get(page.provider)) why.set(page.provider, whyFailed(answers[i]));
      return;
    }
    worked.set(page.provider, true);
    if (page.name === "stashdb" || page.name === "stashdb-deep") {
      if (page.name === "stashdb-deep") out.tpbSkip = metas.length === 0 ? 0 : tpbSkip + TPB_PAGE;
      for (const m of metas) {
        const id = typeof m.id === "string" && m.id.startsWith("stash:") ? m.id.slice("stash:".length) : null;
        if (!id || !fresh(`tpb:stash:${id}`)) continue;
        out.seen.push(`tpb:stash:${id}`);
        out.stashIds.push(id);
      }
    } else if (page.provider === "tpb") {
      for (const m of metas) {
        const c = typeof m.id === "string" ? jstrmRelease(m.id) : null;
        if (!c || !fresh(`tpb:${c.infoHash}`)) continue;
        out.seen.push(`tpb:${c.infoHash}`);
        out.candidates.push(c);
      }
    } else {
      const prefix = page.provider === "porntube" ? "porndb:" : "pornrips:";
      for (const m of metas) {
        if (typeof m.id !== "string" || !m.id.startsWith(prefix) || !fresh(`${page.provider}:${m.id}`)) continue;
        if (toStream.filter((t) => t.provider === page.provider).length >= STREAMS_PER_POLL) break;
        toStream.push({ provider: page.provider, id: m.id });
      }
    }
  });
  // The first page of `stashdb_cat` starts the deep walk one page down.
  if (worked.get("tpb") && tpbSkip === 0) out.tpbSkip = TPB_PAGE;

  // Round 2: the new entries' torrents.
  const streams = await fetchAll(
    host.http,
    toStream.map((t) => get(`${PROVIDERS[t.provider].base}/stream/movie/${encodeURIComponent(t.id)}.json`)),
  );
  toStream.forEach((t, i) => {
    const list = streamsOf(streams[i]);
    if (list === null) {
      if (!worked.get(t.provider)) why.set(t.provider, whyFailed(streams[i]));
      return;
    }
    // Read: not asked again, whatever it held.
    out.seen.push(`${t.provider}:${t.id}`);
    for (const s of list) {
      if (typeof s.infoHash !== "string" || !HASH.test(s.infoHash)) continue;
      const title = t.provider === "asa" ? slugName(t.id.slice("pornrips:".length)) : releaseLine(s);
      if (!title) continue;
      const size = Number(s.behaviorHints?.videoSize);
      // Digits only: `Number` would read `0x1F` as 31.
      const digits = t.provider === "porntube" ? t.id.slice("porndb:".length) : "";
      const tpdbNumber = /^[0-9]{1,15}$/.test(digits) ? Number(digits) : 0;
      out.candidates.push({
        ...(tpdbNumber > 0 ? { tpdbNumber } : {}),
        infoHash: s.infoHash.toLowerCase(),
        title,
        indexer: PROVIDERS[t.provider].label,
        ...(Number.isFinite(size) && size > 0 ? { size } : {}),
      });
      if (t.provider === "asa") break;
    }
  });

  for (const id of ready) {
    const ok = worked.get(id) === true;
    await noteOutcome(host, id, ok, now, ok ? undefined : why.get(id));
    if (!ok) out.errors.push(`${PROVIDERS[id].label}: ${why.get(id) ?? "no answer"}`);
  }
  return out;
}
