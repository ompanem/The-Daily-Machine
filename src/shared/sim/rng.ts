/**
 * Deterministic seeded RNG (mulberry32).
 *
 * Pure integer/float math with no dependence on Math.random, Date, or any
 * platform state — the same seed yields the same stream on every device,
 * browser, and Node. This is what makes "same seed => same run" possible.
 */

/** Returns a function producing a deterministic stream of floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next(): number {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
