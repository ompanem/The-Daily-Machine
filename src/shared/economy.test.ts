import { describe, it, expect } from 'vitest';
import {
  DAILY_POINTS,
  findOverlappingPart,
  placementCost,
  placementPoints,
  validatePlacement,
  type PathPoint,
  type PlacementContext,
} from './economy';
import type { PlacedPart } from './placement';
import type { PlaceablePartType } from './catalog';

function placed(overrides: Partial<PlacedPart> & { type: PlaceablePartType }): PlacedPart {
  return {
    id: overrides.id ?? 'p1',
    type: overrides.type,
    x: overrides.x ?? 500,
    y: overrides.y ?? 500,
    rotation: overrides.rotation ?? 0,
    authorUserId: overrides.authorUserId ?? 'u1',
    authorUsername: overrides.authorUsername ?? 'alice',
    placedDay: overrides.placedDay ?? '2026-07-08',
    ...(overrides.x2 !== undefined ? { x2: overrides.x2 } : {}),
    ...(overrides.y2 !== undefined ? { y2: overrides.y2 } : {}),
  };
}

const emptyCtx: PlacementContext = {
  existing: [],
  yesterdayPath: [],
  pointsSpent: 0,
  portalCountToday: 0,
};

describe('findOverlappingPart — concurrent-conflict attribution', () => {
  it('returns the existing part (with its author) that a placement overlaps', () => {
    const existing = [placed({ type: 'wall', x: 500, y: 500, authorUsername: 'bob' })];
    const hit = findOverlappingPart({ type: 'ramp', x: 505, y: 505, rotation: 0 }, existing);
    expect(hit?.authorUsername).toBe('bob');
  });

  it('returns null when the placement overlaps nothing', () => {
    const existing = [placed({ type: 'wall', x: 100, y: 100 })];
    expect(findOverlappingPart({ type: 'ramp', x: 900, y: 900, rotation: 0 }, existing)).toBeNull();
  });
});

describe('placementCost — path-proximity multiplier', () => {
  const path: PathPoint[] = [{ x: 500, y: 500 }];

  it('charges base cost when far from yesterday\'s path', () => {
    const pts = placementPoints('ramp', 900, 900);
    expect(placementCost('ramp', pts, path)).toBe(3);
  });

  it('charges 1.5x rounded UP when within 100 units of the path', () => {
    const pts = placementPoints('ramp', 520, 500); // 20 units away
    expect(placementCost('ramp', pts, path)).toBe(5); // ceil(3 * 1.5) = 5
  });

  it('rounds up for every part type', () => {
    const near = placementPoints('ramp', 500, 500);
    const expected: Record<PlaceablePartType, number> = {
      ramp: 5, // ceil(4.5)
      wall: 5, // ceil(4.5)
      trampoline: 6, // ceil(6)
      conveyor: 6,
      glue: 6,
      fan: 8, // ceil(7.5)
      balloon: 8,
      magnet: 9, // ceil(9)
      portal: 12, // ceil(12)
      anvil: 14, // ceil(13.5)
    };
    for (const [type, cost] of Object.entries(expected)) {
      const pts =
        type === 'portal'
          ? placementPoints('portal', 500, 500, 500, 500)
          : placementPoints(type as PlaceablePartType, near[0]!.x, near[0]!.y);
      expect(placementCost(type as PlaceablePartType, pts, path)).toBe(cost);
    }
  });

  it('treats a boundary-distance point (exactly 100) as near', () => {
    const pts = placementPoints('ramp', 600, 500); // exactly 100 away
    expect(placementCost('ramp', pts, path)).toBe(5);
  });
});

describe('daily point limit', () => {
  it('gives every user 10 points per day', () => {
    expect(DAILY_POINTS).toBe(10);
  });

  it('rejects a placement the user cannot afford', () => {
    const res = validatePlacement(
      { type: 'anvil', x: 500, y: 500, rotation: 0 }, // cost 9
      { ...emptyCtx, pointsSpent: 2 } // only 8 remaining
    );
    expect(res).toEqual({ ok: false, reason: 'not enough points' });
  });

  it('allows a placement that exactly spends the remaining points', () => {
    const res = validatePlacement(
      { type: 'ramp', x: 500, y: 500, rotation: 0 }, // cost 3
      { ...emptyCtx, pointsSpent: 7 } // exactly 3 remaining
    );
    expect(res).toEqual({ ok: true, cost: 3 });
  });

  it('applies the multiplier before the affordability check', () => {
    const res = validatePlacement(
      { type: 'fan', x: 500, y: 500, rotation: 0 }, // base 5, near path -> 8
      { ...emptyCtx, yesterdayPath: [{ x: 500, y: 500 }], pointsSpent: 3 } // 7 remaining
    );
    expect(res).toEqual({ ok: false, reason: 'not enough points' });
  });
});

describe('portal daily limit', () => {
  it('allows the first portal of the day', () => {
    const res = validatePlacement(
      { type: 'portal', x: 300, y: 300, rotation: 0, x2: 700, y2: 900 },
      { ...emptyCtx, portalCountToday: 0 }
    );
    expect(res).toEqual({ ok: true, cost: 8 });
  });

  it('rejects a second portal in the same day', () => {
    const res = validatePlacement(
      { type: 'portal', x: 300, y: 300, rotation: 0, x2: 700, y2: 900 },
      { ...emptyCtx, portalCountToday: 1 }
    );
    expect(res).toEqual({ ok: false, reason: 'portal limit reached for today' });
  });

  it('rejects a portal missing its exit endpoint', () => {
    const res = validatePlacement(
      { type: 'portal', x: 300, y: 300, rotation: 0 },
      { ...emptyCtx }
    );
    expect(res).toEqual({ ok: false, reason: 'portal requires an exit endpoint' });
  });
});

describe('overlap rejection', () => {
  it('rejects a part overlapping an existing one', () => {
    const res = validatePlacement(
      { type: 'ramp', x: 500, y: 530, rotation: 0 }, // 30 units from existing
      { ...emptyCtx, existing: [placed({ type: 'ramp', x: 500, y: 500 })] }
    );
    expect(res).toEqual({ ok: false, reason: 'overlaps an existing part' });
  });

  it('allows a part clear of existing footprints', () => {
    const res = validatePlacement(
      { type: 'ramp', x: 500, y: 700, rotation: 0 }, // 200 units away > 55+55
      { ...emptyCtx, existing: [placed({ type: 'ramp', x: 500, y: 500 })] }
    );
    expect(res).toEqual({ ok: true, cost: 3 });
  });

  it('rejects when either portal endpoint overlaps an existing part', () => {
    const res = validatePlacement(
      { type: 'portal', x: 100, y: 100, rotation: 0, x2: 500, y2: 510 },
      { ...emptyCtx, existing: [placed({ type: 'ramp', x: 500, y: 500 })] }
    );
    expect(res).toEqual({ ok: false, reason: 'overlaps an existing part' });
  });
});

describe('bounds rejection', () => {
  it('rejects a part whose footprint leaves the board', () => {
    const res = validatePlacement(
      { type: 'ramp', x: 10, y: 10, rotation: 0 }, // radius 55 -> off the top-left
      { ...emptyCtx }
    );
    expect(res).toEqual({ ok: false, reason: 'part is outside the board' });
  });
});
