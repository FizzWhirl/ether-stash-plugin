// A random order without holding the list: which place of `count` the seed puts at place `at`.

/** One round's mixing of half a place with the seed. */
function mixed(half: number, seed: number, round: number): number {
  let h = Math.imul(half + 0x9e3779b9 + round, 0x85ebca6b) ^ seed;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Each place from 0 to `count` - 1 once, over `at` from 0 to `count` - 1: a Feistel network over the
 * next power of four, walked on while it lands past the end.
 */
export function shuffledPlace(seed: number, count: number, at: number): number {
  let bits = 1;
  while (4 ** bits < count) bits++;
  const side = 2 ** bits;
  let place = at;
  do {
    let left = Math.floor(place / side);
    let right = place % side;
    for (let round = 0; round < 4; round++) [left, right] = [right, (left ^ mixed(right, seed, round)) & (side - 1)];
    place = left * side + right;
  } while (place >= count);
  return place;
}
