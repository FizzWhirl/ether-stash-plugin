// A count, and a length of time, as they are read: on every page, in a job's message and in an app.

/**
 * Thousands separators by hand: QuickJS's `toLocaleString` ignores the locale and prints
 * "2000" (measured on Ether v0.3.15).
 */
export function n(value: number): string {
  return String(Math.trunc(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** A count with its noun, plural but for one: "1 Scene", "2,000 Scenes". */
export const count = (k: number, one: string): string => `${n(k)} ${one}${k === 1 ? "" : "s"}`;

/** A length of time in words: "12 minutes", "3 hours", "2 days" (at least a minute). */
export function span(ms: number): string {
  const abs = Math.abs(ms);
  const [count, unit] =
    abs < 90 * 60_000 ? [Math.max(1, Math.round(abs / 60_000)), "minute"] : abs < 36 * 3_600_000 ? [Math.round(abs / 3_600_000), "hour"] : [Math.round(abs / 86_400_000), "day"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}
