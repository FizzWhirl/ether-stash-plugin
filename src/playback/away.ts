// A lower resolution first when the viewer is away from home (2026-11-25).
//
// Ether plays a kind's sources in the order the resolver hands them over and tells the resolver
// nothing about where the viewer is (`client` carries only `accept` and `exclude`); its own quality
// profiles (`quality.remote`) are for its movies and series. A 4K release (about 12 Mbit/s) took
// longer to start over the owner's home upload than StashFlow's player waits (it gave up at about
// 5 s), where 1080p (a fifth of it) started.
//
// The adapter's stream request does say where the viewer is: `X-Ether-Origin`, the address the
// app used. A home-network address (private IPv4, `.local`, loopback) is home; anything else (a
// Tailscale `ts.net` name or 100.64/10 address, a public name) is away. The stream route notes the
// Scene as asked for from away (for a minute), and `resolve` then puts the Releases at or below
// the owner's cap first, the others after them as a fall-back. A Release chosen in StashFlow's
// stream menu is played as chosen.
//
// The notes are one stored record (`away/recent`: Scene id → when), whatever any Viewer asks for:
// a note older than its minute leaves at the next write, at most `AWAY_KEPT` are held (the oldest
// dropped), and a Scene is noted only once Ether has listed it for the asking Viewer. The stream
// route's own reply is checked by Ether after the plugin answers, so without that look-up a Viewer
// could have a made-up id stored. Two notes written at the same moment can lose one (read, change,
// put back): that Play is handed the best resolution first, as at home.

import type { Host } from "../host.ts";
import { httpParts } from "../qs.ts";
import { instanceMemory } from "../instance-memory.ts";

export const AWAY_SETTING = "awayMaxResolution";
/** The owner's cap away from home (lines), or 0 for none. */
export const AWAY_DEFAULT = 1080;
/** A note lasts this long: Ether asks the resolver right after the stream request. */
export const AWAY_TTL_MS = 60_000;
/** At most this many Scenes are noted at once (about 55 bytes each): more Plays from away in one minute than a household makes. */
export const AWAY_KEPT = 100;
const KEY = "away/recent";

/** The notes still within their minute, by Scene id. */
async function recentNotes(host: Host, now: number): Promise<Map<string, number>> {
  const raw = await Promise.resolve(host.kv.get(KEY)).catch(() => null);
  const notes = new Map<string, number>();
  if (!raw) return notes;
  try {
    for (const [id, at] of Object.entries(JSON.parse(raw) as Record<string, unknown>)) {
      if (typeof at === "number" && now - at <= AWAY_TTL_MS) notes.set(id, at);
    }
  } catch {
    // An unreadable record is as none: the next note writes it afresh.
  }
  return notes;
}

/** Whether an app's address is outside the home network. */
export function isAway(origin: string | null | undefined): boolean {
  if (!origin) return false;
  // The guest has no `URL` (`qs.ts`); an IPv6 host keeps its brackets and port there.
  const parts = httpParts(origin);
  if (!parts) return false;
  const host = parts.hostname.startsWith("[") ? parts.hostname.slice(1, parts.hostname.indexOf("]")) : parts.hostname;
  if (host === "localhost" || host.endsWith(".local") || host === "::1") return false;
  // IPv6's link-local (fe80::/10) and private (fc00::/7) addresses, by their whole first group and
  // its colon: `fdroid.example.com` is a name.
  if (/^(?:fe[89ab]|f[cd][0-9a-f])[0-9a-f]:/.test(host)) return false;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return !(a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254));
  }
  return true;
}

/** `X-Ether-Origin` from an adapter request's headers. */
export function originHeader(headers: Record<string, string | string[]> | undefined): string | null {
  for (const [k, v] of Object.entries(headers ?? {})) {
    if (k.toLowerCase() === "x-ether-origin") return (Array.isArray(v) ? v[0] : v)?.trim() || null;
  }
  return null;
}

const notedOf = instanceMemory(() => new Map<string, number>());

/**
 * Notes a Scene as asked for from away, when `visible` says the Viewer may see it. Looked at, and
 * written, at most every 20 s per Scene and instance (each Range request comes here) once `visible`
 * answered, yes or no: a Scene the Viewer cannot see still waits its 20 s. A look-up that failed
 * (`visible` rejects) leaves the next request free to look again, so one Ether did not answer in
 * time does not leave the next Play from away uncapped.
 */
export async function noteAway(host: Host, sceneId: string, visible: () => Promise<boolean>, now = Date.now()): Promise<void> {
  const noted = notedOf(host);
  if (now - (noted.get(sceneId) ?? 0) < 20_000) return;
  if (noted.size >= 500) noted.clear();
  // Set before the look-up, so the Range requests that come meanwhile do not look too.
  noted.set(sceneId, now);
  let seen: boolean;
  try {
    seen = await visible();
  } catch {
    if (noted.get(sceneId) === now) noted.delete(sceneId);
    return;
  }
  if (!seen) return;
  const notes = await recentNotes(host, now);
  notes.set(sceneId, now);
  const newest = [...notes].sort((a, b) => b[1] - a[1]).slice(0, AWAY_KEPT);
  await Promise.resolve(host.kv.put(KEY, JSON.stringify(Object.fromEntries(newest)))).catch(() => undefined);
}

/** The cap that applies to this Scene's Play now: the owner's, when it was asked for from away lately; else 0. */
export async function awayCap(host: Host, sceneId: string, now = Date.now()): Promise<number> {
  if (!(await recentNotes(host, now)).has(sceneId)) return 0;
  return ownerAwayCap(host);
}

/** The owner's cap away from home (lines), or 0 for none; the default while the settings cannot be read, as a Play waits on this. */
export async function ownerAwayCap(host: Host): Promise<number> {
  let raw: unknown;
  try {
    raw = (await host.settings?.get())?.[AWAY_SETTING];
  } catch {
    raw = undefined;
  }
  if (raw === undefined || raw === null || raw === "") return AWAY_DEFAULT;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Releases at or below the cap first, each part in its own order; an unknown resolution counts as within. */
export function capFirst<T extends { resolution?: number | null }>(releases: T[], cap: number): T[] {
  if (!cap) return releases;
  const within = releases.filter((c) => !c.resolution || c.resolution <= cap);
  return [...within, ...releases.filter((c) => !within.includes(c))];
}
