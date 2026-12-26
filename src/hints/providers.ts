// The Hint providers (2026-11-24): Stremio addons whose torrents carry release names a Scene can
// be Matched to by rule (f). Each is a setting, on by default, with its address built in and
// declared in the manifest's network permissions; one more setting, Ask Hint providers, turns all
// of them off.
//
// | Provider | Asked on Play | Walked in the background (`hints/catalogues.ts`) |
// |---|---|---|
// | TPB 4K Porn | yes: `stash:<id>`, ~0.1 s | `stashdb_cat` (StashDB ids), `xxx_recent`, `xxx_fhd_recent` |
// | Porn Tube | no: no per-Scene lookup | `tpdb_catalog`, newest first |
// | Adult Stremio Addon | no: search takes 12–15 s | `recent` (PornRips releases) |
//
// **Nothing waits on a provider that is down or slow.** Every request has a short timeout, and a
// failure sets the provider aside for a while (`HEALTH_KEY`), longer each time it fails in a row,
// so neither Play nor a job spends time on it until then. One success clears it.
//
// Research: docs/research/tpb-addon.md, porn-tube-addon.md, adult-stremio-addon.md.

import { readSettings } from "../catalogue/scope.ts";
import type { Host } from "../host.ts";

export type ProviderId = "tpb" | "porntube" | "asa";

export interface HintProvider {
  id: ProviderId;
  label: string;
  /** The bool setting that turns it on (on when unset). */
  setting: string;
  /** Its address, without a trailing slash. */
  base: string;
}

export const PROVIDERS: Readonly<Record<ProviderId, HintProvider>> = {
  tpb: { id: "tpb", label: "TPB 4K Porn", setting: "tpbHints", base: "https://tpb-adult-addon.click" },
  porntube: { id: "porntube", label: "Porn Tube", setting: "porntubeHints", base: "https://ptube.ers.pw" },
  asa: { id: "asa", label: "Adult Stremio Addon", setting: "asaHints", base: "https://asa.00696900.xyz" },
};

export const HEALTH_KEY = "hints/health";
/** How long a provider is set aside after 1, 2, 3 or more failures in a row. */
export const BACKOFF_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000];

export interface ProviderHealth {
  failures: number;
  /** Not asked before this time (ms). */
  until?: number;
  error?: string;
  /** When it last answered (ms). */
  okAt?: number;
}

export type HealthMap = Partial<Record<ProviderId, ProviderHealth>>;

/** The switch over all three: off, no provider is asked, whatever its own switch says. */
export const HINT_PROVIDERS_SETTING = "hintProviders";

/** Whether the Owner left Ask Hint providers and the provider's own switch on (both on when unset). Settings that cannot be read ask nobody: a hint is only a help, and the Owner may have turned them off. */
export async function providerOn(host: Host, id: ProviderId): Promise<boolean> {
  const settings = await readSettings(host).catch(() => null);
  if (!settings) return false;
  const on = (raw: unknown) => raw !== false && raw !== "false";
  return on(settings[HINT_PROVIDERS_SETTING]) && on(settings[PROVIDERS[id].setting]);
}

export async function readHealth(host: Host): Promise<HealthMap> {
  try {
    const raw = await host.kv.get(HEALTH_KEY);
    return raw ? (JSON.parse(raw) as HealthMap) : {};
  } catch {
    return {};
  }
}

/** Whether the provider is on and not set aside just now. */
export async function providerReady(host: Host, id: ProviderId, now: number, health?: HealthMap): Promise<boolean> {
  if (!(await providerOn(host, id))) return false;
  const h = (health ?? (await readHealth(host)))[id];
  return !h?.until || now >= h.until;
}

/** The providers on and not set aside, in table order. */
export async function readyProviders(host: Host, now: number): Promise<HintProvider[]> {
  const health = await readHealth(host);
  const out: HintProvider[] = [];
  for (const p of Object.values(PROVIDERS)) if (await providerReady(host, p.id, now, health)) out.push(p);
  return out;
}

/** Record how a request to the provider went. Never throws. */
export async function noteOutcome(host: Host, id: ProviderId, ok: boolean, now: number, error?: string): Promise<void> {
  try {
    const health = await readHealth(host);
    const before = health[id];
    if (ok) {
      if (before && before.failures === 0 && before.okAt !== undefined && now - before.okAt < 60 * 60_000) return;
      health[id] = { failures: 0, okAt: now };
    } else {
      const failures = (before?.failures ?? 0) + 1;
      const wait = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1]!;
      health[id] = { failures, until: now + wait, error: error?.slice(0, 200), okAt: before?.okAt };
    }
    await host.kv.put(HEALTH_KEY, JSON.stringify(health));
  } catch {
    // Health is a convenience: a failed write only means the provider is asked again sooner.
  }
}

/** An addon's JSON answer. Some addons send raw control characters inside strings, which JSON refuses. */
export function parseAddonJson(body: string): unknown {
  return JSON.parse(body.replace(/[\u0000-\u001f]/g, " "));
}
