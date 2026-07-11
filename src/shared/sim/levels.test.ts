import { describe, it, expect } from 'vitest';
import { LEVELS, getLevel, nextLevelNumber, isLastLevel } from './levels';

describe('level progression', () => {
  it('getLevel clamps to the valid range', () => {
    expect(getLevel(1).id).toBe(1);
    expect(getLevel(2).id).toBe(2);
    expect(getLevel(0).id).toBe(1); // below range -> first
    expect(getLevel(999).id).toBe(LEVELS.length); // above range -> last
  });

  it('nextLevelNumber advances and clamps at the last level', () => {
    expect(nextLevelNumber(1)).toBe(2);
    expect(nextLevelNumber(2)).toBe(3);
    expect(nextLevelNumber(LEVELS.length)).toBe(LEVELS.length);
  });

  it('each level moves the goal further out than the previous', () => {
    for (let i = 1; i < LEVELS.length; i++) {
      const prev = LEVELS[i - 1]!;
      const cur = LEVELS[i]!;
      const prevD = Math.hypot(prev.goal.x - prev.spawn.x, prev.goal.y - prev.spawn.y);
      const curD = Math.hypot(cur.goal.x - cur.spawn.x, cur.goal.y - cur.spawn.y);
      expect(curD).toBeGreaterThan(prevD);
    }
  });

  it('isLastLevel is true only at the final level', () => {
    expect(isLastLevel(LEVELS.length)).toBe(true);
    expect(isLastLevel(1)).toBe(false);
  });
});
