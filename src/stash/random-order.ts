// A random order that stays put while a list is scrolled: the same seed gives the same pages.

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** The seed in a Stash sort (`random_<seed>`), else one drawn now. */
export function randomSeed(sort: string): number {
  const seeded = /^random_(\d+)$/.exec(sort);
  return seeded ? Number(seeded[1]) % 2147483647 || 1 : Math.floor(Math.random() * 2147483646) + 1;
}

/**
 * Which of a list's pages its random order shows `n`th (from 1; null past the last), and that
 * page's own shuffle: a seeded order that uses each page once. `pages` is the rows over the page's
 * size: a part page left over comes last, as StashFlow takes a short page as the end.
 */
export function randomBatch(seed: number, pages: number, n: number): { at: number | null; shuffle: <T>(rows: T[]) => T[] } {
  let state = seed;
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const whole = Math.max(1, Math.floor(pages));
  // `step` shares no factor with `whole`, so `start + i * step` visits every page once.
  const start = Math.floor(next() * whole);
  let step = 1 + Math.floor(next() * whole);
  while (gcd(step, whole) !== 1) step++;
  return {
    at: n <= whole ? 1 + ((start + (n - 1) * step) % whole) : n <= Math.ceil(pages) ? n : null,
    shuffle: (rows) => {
      // The shuffle within a page is that page's own.
      for (let i = 1; i < n; i++) next();
      const list = [...rows];
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [list[i], list[j]] = [list[j]!, list[i]!];
      }
      return list;
    },
  };
}
