// The view toolkit of the Owner's pages (Status, Diagnostics, Local library):
// the two-column table and its rows, the action button, and how a size, a share and a time read.
// One module, so a row or a time is drawn and worded the same on every page.

import { span } from "../numbers.ts";

export type Tone = "default" | "negative" | "positive" | "warning" | "muted";
export interface Row {
  key: string;
  label: string;
  value: string;
  tone: Tone;
}

/**
 * Pages of Ether's console the add-on's own send the Owner to. Whole paths: Ether's link cell is a
 * plain link (`CellLink`, `web/src/viewspec/cells.tsx`, v0.4.2-beta.10), so the console's own `/ether`
 * is part of it. A plugin's pages are in no menu of Ether's, so each links to the others.
 */
const PAGES = "/ether/p/community.fizzwhirl.adult-scenes";
export const PLACES = {
  status: { link: "Status", href: `${PAGES}/status` },
  local: { link: "Local library", href: `${PAGES}/local-library` },
  diagnostics: { link: "Diagnostics", href: `${PAGES}/diagnostics` },
  integrations: { link: "Integrations", href: "/ether/services" },
  setup: { link: "Plugin setup", href: "/ether/plugins/installed?plugin=community.fizzwhirl.adult-scenes" },
} as const;
export type Place = keyof typeof PLACES;

/** A row with the place it is put right; one without a place has both empty, which draws nothing. */
export interface LinkedRow extends Row {
  link: string;
  href: string;
}

export const linked = (r: Row, place: Place | null): LinkedRow => ({ ...r, ...(place ? PLACES[place] : { link: "", href: "" }) });

const linkCell = { kind: "link", field: { $: "link" }, href: { $: "href" } } as const;

/** `table`, with each row's place as a link in a third column. */
export const linkedTable = (rows: string) => {
  const plain = table(rows);
  return { ...plain, columns: [...plain.columns, { header: "$t:statusWhere", cell: linkCell }] };
};

const OTHERS = {
  status: "What the add-on is doing, and anything that needs you",
  local: "Scans of your own folders, and what they found",
  diagnostics: "Numbers for tracking down a problem",
} as const;

/** The panel at the foot of each page that opens the other two, bound to `data.pages` (`otherPages`). */
export const PAGES_PANEL: { readonly kind: "panel"; readonly title: string; readonly blocks: readonly unknown[] } = {
  kind: "panel",
  title: "$t:pagesPanel",
  blocks: [
    {
      kind: "table",
      variant: "app",
      rows: { $: "pages" },
      rowKey: { $: "key" },
      columns: [
        { header: "$t:pagesPage", cell: linkCell },
        { header: "$t:pagesHolds", cell: { kind: "text", field: { $: "holds" }, tone: "muted" } },
      ],
    },
  ],
};

export interface PageRow {
  key: string;
  link: string;
  href: string;
  holds: string;
}

export const otherPages = (page: keyof typeof OTHERS): PageRow[] =>
  (Object.keys(OTHERS) as (keyof typeof OTHERS)[]).filter((k) => k !== page).map((key) => ({ key, ...PLACES[key], holds: OTHERS[key] }));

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
