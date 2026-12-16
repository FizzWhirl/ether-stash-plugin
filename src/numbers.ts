// A count as the Owner reads it, for every page and job message alike.

/**
 * Thousands separators by hand: QuickJS's `toLocaleString` ignores the locale and prints
 * "2000" (measured on Ether v0.3.15).
 */
export function n(value: number): string {
  return String(Math.trunc(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
