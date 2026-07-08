import { describe, it, expect } from 'vitest';
import { simulate } from './simulate';
import { hashKeyframes } from './hash';
import { DEFAULT_SEED } from './constants';

describe('simulation determinism', () => {
  it('same seed + same parts => byte-identical trajectory (equal hashes)', () => {
    const a = simulate({ seed: DEFAULT_SEED });
    const b = simulate({ seed: DEFAULT_SEED });

    // Sanity: the marble actually moved through a non-trivial run.
    expect(a.keyframes.length).toBeGreaterThan(50);

    // Same length, same outcome, same hash, deep-equal keyframes.
    expect(b.keyframes.length).toBe(a.keyframes.length);
    expect(b.outcome).toBe(a.outcome);
    expect(hashKeyframes(a.keyframes)).toBe(hashKeyframes(b.keyframes));
    expect(b.keyframes).toEqual(a.keyframes);
  });

  it('is stable across many repeated runs (no drift)', () => {
    const reference = hashKeyframes(simulate({ seed: DEFAULT_SEED }).keyframes);
    for (let i = 0; i < 5; i++) {
      expect(hashKeyframes(simulate({ seed: DEFAULT_SEED }).keyframes)).toBe(reference);
    }
  });

  it('different seeds produce different trajectories', () => {
    const a = simulate({ seed: DEFAULT_SEED });
    const b = simulate({ seed: DEFAULT_SEED + 12345 });
    expect(hashKeyframes(a.keyframes)).not.toBe(hashKeyframes(b.keyframes));
  });
});
