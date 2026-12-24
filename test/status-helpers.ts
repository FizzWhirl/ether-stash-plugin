// Shared by the Status and Diagnostics page tests: a host that counts its stored reads, and
// readers of a page's panels and rows.

import { PAGES_PANEL } from "../src/status/view.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

export const NOW = Date.parse("2026-11-22T12:00:00Z");
export const MIN = 60_000;
export const HOUR = 60 * MIN;

/** A host that counts its storage reads and fails any network or source call. */
export function counted(h = new MemoryHost()) {
  const reads = { get: 0, list: 0, bytes: 0 };
  const kv = h.kv;
  const get = kv.get.bind(kv);
  const list = kv.list.bind(kv);
  kv.get = (key: string) => {
    reads.get++;
    const v = get(key) as string | null;
    reads.bytes += v?.length ?? 0;
    return v;
  };
  kv.list = (prefix?: string) => {
    reads.list++;
    return list(prefix);
  };
  const refuse = () => {
    throw new Error("an owner page must not use the network");
  };
  (h as { http: unknown }).http = { fetch: refuse, fetchToCache: refuse };
  h.sources = new Proxy({}, { get: refuse }) as MemoryHost["sources"];
  return { h, reads };
}

export const put = (h: MemoryHost, key: string, v: unknown) => h.kv.put(key, typeof v === "string" ? v : JSON.stringify(v));

export const value = (rows: { key: string; value: string }[], key: string) => rows.find((r) => r.key === key)?.value ?? "";

/** The titles of a page's panels, in order, but the one at the foot of every page (`PAGES_PANEL`). */
export const panelTitles = (spec: { body: readonly unknown[] }) => (spec.body as { kind: string; title?: string }[]).filter((b) => b.kind === "panel" && b.title !== PAGES_PANEL.title).map((b) => b.title);
