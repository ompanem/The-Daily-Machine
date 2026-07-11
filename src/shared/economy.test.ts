import { describe, it, expect } from 'vitest';
import { findOverlappingPart, placementPoints, validatePlacement, type PlacementContext } from './economy';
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

const ctx = (over: Partial<PlacementContext> = {}): PlacementContext => ({
  existing: [],
  hasPlacedToday: false,
  boardPartCount: 0,
  maxParts: 60,
  ...over,
});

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

describe('validatePlacement — launch scope', () => {
  it('accepts a launch part', () => {
    expect(validatePlacement({ type: 'ramp', x: 500, y: 500, rotation: 0 }, ctx())).toEqual({ ok: true });
  });

  it('rejects an unknown type', () => {
    const res = validatePlacement({ type: 'banana', x: 500, y: 500, rotation: 0 }, ctx());
    expect(res).toEqual({ ok: false, reason: 'unknown part type "banana"' });
  });

  it('rejects a real-but-not-launch part (e.g. portal)', () => {
    const res = validatePlacement({ type: 'portal', x: 300, y: 300, rotation: 0, x2: 700, y2: 900 }, ctx());
    expect(res).toEqual({ ok: false, reason: `that part isn't available yet` });
  });
});

describe('validatePlacement — one part per player per day', () => {
  it('accepts when the user has not placed yet', () => {
    expect(validatePlacement({ type: 'ramp', x: 500, y: 500, rotation: 0 }, ctx({ hasPlacedToday: false }))).toEqual({ ok: true });
  });

  it('rejects a second placement in the same day', () => {
    const res = validatePlacement({ type: 'ramp', x: 500, y: 500, rotation: 0 }, ctx({ hasPlacedToday: true }));
    expect(res).toEqual({ ok: false, reason: `you've placed today's part — the machine runs at midnight` });
  });
});

describe('validatePlacement — board capacity', () => {
  it('accepts below capacity', () => {
    expect(validatePlacement({ type: 'ramp', x: 500, y: 500, rotation: 0 }, ctx({ boardPartCount: 59, maxParts: 60 }))).toEqual({ ok: true });
  });

  it('rejects at capacity', () => {
    const res = validatePlacement({ type: 'ramp', x: 500, y: 500, rotation: 0 }, ctx({ boardPartCount: 60, maxParts: 60 }));
    expect(res).toEqual({ ok: false, reason: `the machine is at capacity — watch tonight's run!` });
  });

  it('one-per-day is reported before capacity', () => {
    const res = validatePlacement(
      { type: 'ramp', x: 500, y: 500, rotation: 0 },
      ctx({ hasPlacedToday: true, boardPartCount: 60, maxParts: 60 })
    );
    expect(res).toEqual({ ok: false, reason: `you've placed today's part — the machine runs at midnight` });
  });
});

describe('validatePlacement — geometry', () => {
  it('rejects a part overlapping an existing one', () => {
    const res = validatePlacement(
      { type: 'ramp', x: 500, y: 530, rotation: 0 }, // 30 units from existing (55+55 radii)
      ctx({ existing: [placed({ type: 'ramp', x: 500, y: 500 })], boardPartCount: 1 })
    );
    expect(res).toEqual({ ok: false, reason: 'overlaps an existing part' });
  });

  it('allows a part clear of existing footprints', () => {
    const res = validatePlacement(
      { type: 'ramp', x: 500, y: 700, rotation: 0 }, // 200 units away > 55+55
      ctx({ existing: [placed({ type: 'ramp', x: 500, y: 500 })], boardPartCount: 1 })
    );
    expect(res).toEqual({ ok: true });
  });

  it('rejects a part whose footprint leaves the board', () => {
    const res = validatePlacement({ type: 'ramp', x: 10, y: 10, rotation: 0 }, ctx());
    expect(res).toEqual({ ok: false, reason: 'part is outside the board' });
  });
});

describe('placementPoints — occupied points', () => {
  it('is one point for a normal part', () => {
    expect(placementPoints('ramp', 100, 200)).toEqual([{ x: 100, y: 200 }]);
  });

  it('is two points for a portal (both endpoints)', () => {
    expect(placementPoints('portal', 100, 200, 300, 400)).toEqual([
      { x: 100, y: 200 },
      { x: 300, y: 400 },
    ]);
  });
});
