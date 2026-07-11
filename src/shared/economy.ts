import { PART_CATALOG, isLaunchPart, isPlaceableType, type PlaceablePartType } from './catalog';
import type { PlacedPart } from './placement';
import { WORLD_WIDTH, WORLD_HEIGHT } from './sim/constants';

export type PathPoint = { x: number; y: number };

/** The point(s) a placement occupies — two for a portal, one otherwise. */
export function placementPoints(
  type: PlaceablePartType,
  x: number,
  y: number,
  x2?: number,
  y2?: number
): PathPoint[] {
  if (type === 'portal') {
    return [
      { x, y },
      { x: x2 ?? x, y: y2 ?? y },
    ];
  }
  return [{ x, y }];
}

function portalPoints(part: PlacedPart): PathPoint[] {
  return placementPoints(part.type, part.x, part.y, part.x2, part.y2);
}

/** Each footprint-circle fully inside the world bounds. */
export function isInsideBounds(
  type: PlaceablePartType,
  points: PathPoint[],
  worldWidth = WORLD_WIDTH,
  worldHeight = WORLD_HEIGHT
): boolean {
  const r = PART_CATALOG[type].footprintRadius;
  return points.every(
    (p) => p.x - r >= 0 && p.x + r <= worldWidth && p.y - r >= 0 && p.y + r <= worldHeight
  );
}

/** Footprint circles of two parts intersect (any endpoint pair). */
export function footprintsOverlap(
  type: PlaceablePartType,
  points: PathPoint[],
  other: PlacedPart
): boolean {
  const rNew = PART_CATALOG[type].footprintRadius;
  const rOther = PART_CATALOG[other.type].footprintRadius;
  const sum = rNew + rOther;
  const otherPoints = portalPoints(other);
  for (const a of points) {
    for (const b of otherPoints) {
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      if (dx * dx + dy * dy < sum * sum) return true;
    }
  }
  return false;
}

export type PlacementRequest = {
  type: string;
  x: number;
  y: number;
  rotation: number;
  x2?: number;
  y2?: number;
};

/**
 * Everything the pure placement check needs. The economy is "one part per player
 * per day" — no points, no cost — plus a per-level board capacity.
 */
export type PlacementContext = {
  existing: PlacedPart[];
  /** Has this user already placed their one part today? */
  hasPlacedToday: boolean;
  /** Total parts already on the board (for the capacity cap). */
  boardPartCount: number;
  /** Per-level board capacity. */
  maxParts: number;
};

export type PlacementResult = { ok: true } | { ok: false; reason: string };

/**
 * The authoritative placement check, shared by the server (enforcement) and the
 * client (live preview). Pure: no Redis, no clock. Rules, in order:
 * known type → available (launch part) → one-per-day → board capacity →
 * inside bounds → no overlap.
 */
export function validatePlacement(req: PlacementRequest, ctx: PlacementContext): PlacementResult {
  if (!isPlaceableType(req.type)) {
    return { ok: false, reason: `unknown part type "${req.type}"` };
  }
  if (!isLaunchPart(req.type)) {
    return { ok: false, reason: `that part isn't available yet` };
  }
  const type = req.type;

  if (ctx.hasPlacedToday) {
    return { ok: false, reason: `you've placed today's part — the machine runs at midnight` };
  }
  if (ctx.boardPartCount >= ctx.maxParts) {
    return { ok: false, reason: `the machine is at capacity — watch tonight's run!` };
  }

  const points = placementPoints(type, req.x, req.y, req.x2, req.y2);
  if (!isInsideBounds(type, points)) {
    return { ok: false, reason: 'part is outside the board' };
  }
  for (const other of ctx.existing) {
    if (footprintsOverlap(type, points, other)) {
      return { ok: false, reason: 'overlaps an existing part' };
    }
  }
  return { ok: true };
}

/**
 * The first existing part whose footprint overlaps this placement, or null.
 * Used to attribute a concurrent-placement rejection to the player who took the
 * spot ("that spot was just taken by u/X"). Kept separate from validatePlacement
 * so that function's result shape and tests stay unchanged.
 */
export function findOverlappingPart(
  req: PlacementRequest,
  existing: PlacedPart[]
): PlacedPart | null {
  if (!isPlaceableType(req.type)) return null;
  const points = placementPoints(req.type, req.x, req.y, req.x2, req.y2);
  for (const other of existing) {
    if (footprintsOverlap(req.type, points, other)) return other;
  }
  return null;
}
