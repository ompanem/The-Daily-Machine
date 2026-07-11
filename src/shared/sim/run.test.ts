import { describe, it, expect } from 'vitest';
import { simulate } from './simulate';
import { hashKeyframes } from './hash';
import { buildRunLevel, getLevel, seedForDay } from './levels';
import { WORLD_WIDTH, WORLD_HEIGHT, MARBLE_RADIUS, DEFAULT_SEED } from './constants';
import type { PlacedPart } from '../placement';

function placed(over: Partial<PlacedPart> & { type: PlacedPart['type'] }): PlacedPart {
  return {
    id: over.id ?? 'p',
    type: over.type,
    x: over.x ?? 0,
    y: over.y ?? 0,
    rotation: over.rotation ?? 0,
    authorUserId: over.authorUserId ?? 'u',
    authorUsername: over.authorUsername ?? 'u',
    placedDay: over.placedDay ?? '2026-07-11',
    ...(over.x2 !== undefined ? { x2: over.x2 } : {}),
    ...(over.y2 !== undefined ? { y2: over.y2 } : {}),
  };
}

/**
 * Determinism cross-check: the official run (server) and the test run (client)
 * must feed IDENTICAL inputs to simulate() for the same board. Both build their
 * Level through buildRunLevel + seedForDay, so identical board => identical
 * keyframes. (This is exactly the invariant that was broken when the official
 * endpoint simulated the empty default level and the test run omitted seedParts.)
 */
describe('official vs test-run input parity', () => {
  const level = getLevel(1);
  const day = '2026-07-11';
  const board: PlacedPart[] = [
    placed({ id: '1', type: 'ramp', x: 300, y: 500, rotation: 0.3 }),
    placed({ id: '2', type: 'wall', x: 600, y: 800 }),
    placed({ id: '3', type: 'trampoline', x: 450, y: 1100 }),
  ];

  it('the same board yields byte-identical runs via the shared builders', () => {
    const official = simulate({ seed: seedForDay(level.id, day), level: buildRunLevel(level, board) });
    const testRun = simulate({ seed: seedForDay(level.id, day), level: buildRunLevel(level, board) });
    expect(testRun.outcome).toBe(official.outcome);
    expect(hashKeyframes(testRun.keyframes)).toBe(hashKeyframes(official.keyframes));
  });

  it('the board run differs from the empty default level (the old official bug)', () => {
    // The old /api/official-run fresh path did `simulate({ seed: DEFAULT_SEED })`,
    // i.e. the hardcoded default course with NONE of the board's parts — a wholly
    // different trajectory. Guard that these can never be conflated again.
    const boardRun = simulate({ seed: seedForDay(level.id, day), level: buildRunLevel(level, board) });
    const emptyDefault = simulate({ seed: DEFAULT_SEED });
    expect(hashKeyframes(boardRun.keyframes)).not.toBe(hashKeyframes(emptyDefault.keyframes));
  });

  it('seedForDay is stable and varies by level/day', () => {
    expect(seedForDay(1, '2026-07-11')).toBe(seedForDay(1, '2026-07-11'));
    expect(seedForDay(1, '2026-07-11')).not.toBe(seedForDay(2, '2026-07-11'));
    expect(seedForDay(1, '2026-07-11')).not.toBe(seedForDay(1, '2026-07-12'));
  });
});

describe('board-edge outcomes', () => {
  const emptyLevel = (goal = { x: 60, y: 60 }) => ({ spawn: { x: 512, y: 60 }, goal, parts: [] });

  it('a marble that falls to the bottom ends as "floored" at the floor', () => {
    const r = simulate({ seed: 1, level: emptyLevel() }); // goal out of the way
    expect(r.outcome).toBe('floored');
    const last = r.keyframes[r.keyframes.length - 1]!;
    // Rests on the floor: center within a marble radius of WORLD_HEIGHT.
    expect(last.y + MARBLE_RADIUS).toBeGreaterThanOrEqual(WORLD_HEIGHT - 1);
  });

  it('the marble never escapes the world (walls, ceiling, floor all contain it)', () => {
    // A fan shoving the marble hard toward the right wall must not tunnel out.
    const level = {
      spawn: { x: 512, y: 60 },
      goal: { x: 60, y: 60 },
      parts: [
        { kind: 'fan' as const, x: 512, y: 400, width: 900, height: 700, angle: 0, force: 0.02 },
      ],
    };
    const r = simulate({ seed: 3, level });
    for (const k of r.keyframes) {
      expect(k.x).toBeGreaterThanOrEqual(0);
      expect(k.x).toBeLessThanOrEqual(WORLD_WIDTH);
      expect(k.y).toBeGreaterThanOrEqual(0);
      expect(k.y).toBeLessThanOrEqual(WORLD_HEIGHT);
    }
  });

  it('a goal sitting near the floor still counts as a win, not a floor-out', () => {
    // Goal essentially on the floor line; a marble entering it should read 'goal'
    // because the goal check runs before the floor check.
    const level = { spawn: { x: 512, y: 60 }, goal: { x: 512, y: WORLD_HEIGHT - MARBLE_RADIUS - 10 }, parts: [] };
    const r = simulate({ seed: 1, level });
    expect(r.outcome).toBe('goal');
  });
});
