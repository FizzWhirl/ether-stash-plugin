// The view toolkit of the Owner's pages (Status, Diagnostics, Local library):
// the two-column table and its rows, the action button, and how a size, a share and a time read.
// One module, so a row or a time is drawn and worded the same on every page.

export type Tone = "default" | "negative" | "positive" | "warning" | "muted";
export interface Row {
  key: string;
  label: string;
  value: string;
  tone: Tone;
}

/** A two-column table of `Row`s bound to `data[rows]`. */
export const table = (rows: string) => ({
  kind: "table",
  variant: "app",
  rows: { $: rows },
  rowKey: { $: "key" },
  columns: [
    { header: "$t:statusWhat", cell: { kind: "text", field: { $: "label" } } },
    { header: "$t:statusNow", cell: { kind: "text", field: { $: "value" }, tone: { $: "tone" } } },
  ],
});

export const button = (label: string, action: string) => ({ kind: "widget", widget: "ether.actionButton", props: { label, action, variant: "outline" } });

export const row = (key: string, label: string, value: string, tone: Tone = "default"): Row => ({ key, label, value, tone });

// ---- Formatting ---------------------------------------------------------------------------------

export const mib = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
export const kib = (bytes: number) => (bytes >= 1024 * 1024 ? mib(bytes) : `${Math.max(1, Math.round(bytes / 1024))} KiB`);
export const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "0%");

/** A length of time in the page's words: "12 minutes", "3 hours", "2 days" (at least a minute). */
export function span(ms: number): string {
  const abs = Math.abs(ms);
  const [count, unit] =
    abs < 90 * 60_000 ? [Math.max(1, Math.round(abs / 60_000)), "minute"] : abs < 36 * 3_600_000 ? [Math.round(abs / 3_600_000), "hour"] : [Math.round(abs / 86_400_000), "day"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** "12 minutes ago", "in 3 hours", "just now". */
export function relative(at: number, now: number): string {
  const ms = at - now;
  if (Math.abs(ms) < 45_000) return "just now";
  return ms < 0 ? `${span(ms)} ago` : `in ${span(ms)}`;
}

/** The server's local time, ISO-like, with its offset ("UTC" when there is none). */
export function localIso(at: number): string {
  const d = new Date(at);
  const offset = -d.getTimezoneOffset();
  const pad = (v: number) => String(v).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (offset === 0) return `${stamp} UTC`;
  const sign = offset > 0 ? "+" : "-";
  return `${stamp} ${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

/** "12 minutes ago (2026-11-22 14:03 UTC)". */
export const when = (at: number, now: number) => `${relative(at, now)} (${localIso(at)})`;
export const whenIso = (iso: string | null | undefined, now: number) => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at) ? when(at, now) : null;
};
