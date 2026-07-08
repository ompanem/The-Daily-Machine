import { describe, it, expect } from 'vitest';
import { simulate } from './simulate';
import { hashKeyframes } from './hash';
import { DEFAULT_SEED } from './constants';
import { SPAWN, GOAL } from './constants';
import { placedToSimParts, type PlacedPart } from '../placement';
import { PART_TYPES } from '../catalog';

function placed(type: PlacedPart['type'], x: number, y: number, extra: Partial<PlacedPart> = {}): PlacedPart {
  return {
    id: `${type}-${x}-${y}`,
    type,
    x,
    y,
    rotation: 0.2,
    authorUserId: 'u',
    authorUsername: 'u',
    placedDay: '2026-07-08',
    ...extra,
  };
}

describe('placed parts drive the sim deterministically', () => {
  // One of every placeable type on the board, including a two-endpoint portal.
  const parts: PlacedPart[] = [
    placed('ramp', 200, 300),
    placed('wall', 500, 260),
    placed('trampoline', 300, 900),
    placed('conveyor', 700, 500),
    placed('glue', 850, 1200),
    placed('fan', 400, 700),
    placed('balloon', 620, 1000),
    placed('magnet', 500, 600),
    placed('portal', 200, 500, { x2: 800, y2: 1300 }),
    placed('anvil', 512, 200),
  ];

  const level = {
    spawn: { x: SPAWN.x, y: SPAWN.y },
    goal: { x: GOAL.x, y: GOAL.y },
    parts: placedToSimParts(parts),
  };

  it('covers every catalog type', () => {
    expect(new Set(parts.map((p) => p.type))).toEqual(new Set(PART_TYPES));
  });

  it('runs without throwing and records a trajectory', () => {
    const result = simulate({ seed: DEFAULT_SEED, level });
    expect(result.keyframes.length).toBeGreaterThan(10);
  });

  it('is identical across two runs (all part behaviors included)', () => {
    const a = simulate({ seed: DEFAULT_SEED, level });
    const b = simulate({ seed: DEFAULT_SEED, level });
    expect(hashKeyframes(a.keyframes)).toBe(hashKeyframes(b.keyframes));
    expect(a.keyframes).toEqual(b.keyframes);
  });
});
