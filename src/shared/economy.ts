import { PART_CATALOG, isPlaceableType, type PlaceablePartType } from './catalog';
import type { PlacedPart } from './placement';
import { WORLD_WIDTH, WORLD_HEIGHT } from './sim/constants';

/** Every user gets this many placement points per day; they do NOT bank. */
export const DAILY_POINTS = 10;

/** Placing within this many world units of yesterday's path costs more. */
export const PATH_PROXIMITY_DISTANCE = 100;

/** Multiplier applied (then rounded up) when near yesterday's path. */
export const PATH_PROXIMITY_MULTIPLIER = 1.5;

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

/** True if any of the placement's points is within `distance` of the path. */
export function isNearPath(
  points: PathPoint[],
  path: PathPoint[],
  distance = PATH_PROXIMITY_DISTANCE
): boolean {
  const d2 = distance * distance;
  for (const pt of points) {
    for (const p of path) {
      const dx = pt.x - p.x;
      const dy = pt.y - p.y;
      if (dx * dx + dy * dy <= d2) return true;
    }
  }
  return false;
}

/**
 * Cost to place `type` at the given point(s): the base cost, multiplied by
 * PATH_PROXIMITY_MULTIPLIER and rounded UP when near yesterday's path.
 */
export function placementCost(
  type: PlaceablePartType,
  points: PathPoint[],
  yesterdayPath: PathPoint[]
): number {
  const base = PART_CATALOG[type].cost;
  if (isNearPath(points, yesterdayPath)) {
    return Math.ceil(base * PATH_PROXIMITY_MULTIPLIER);
  }
  return base;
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

export function remainingPoints(pointsSpent: number): number {
  return DAILY_POINTS - pointsSpent;
}

export type PlacementRequest = {
  type: string;
  x: number;
  y: number;
  rotation: number;
  x2?: number;
  y2?: number;
};

export type PlacementContext = {
  existing: PlacedPart[];
  yesterdayPath: PathPoint[];
  /** points this user has already spent today */
  pointsSpent: number;
  /** how many portals this user has placed today */
  portalCountToday: number;
};

export type PlacementResult =
  | { ok: true; cost: number }
  | { ok: false; reason: string };

/**
 * The authoritative placement check, shared by the server (enforcement) and the
 * client (live affordability preview). Pure: no Redis, no clock.
 */
export function validatePlacement(
  req: PlacementRequest,
  ctx: PlacementContext
): PlacementResult {
  if (!isPlaceableType(req.type)) {
    return { ok: false, reason: `unknown part type "${req.type}"` };
  }
  const type = req.type;
  const entry = PART_CATALOG[type];

  if (type === 'portal' && (req.x2 === undefined || req.y2 === undefined)) {
    return { ok: false, reason: 'portal requires an exit endpoint' };
  }

  // Per-day limit. Portals are the only limited type today; ctx tracks their
  // count. (Any future limited type would need its own per-type counter.)
  if (type === 'portal' && entry.maxPerDay !== null && ctx.portalCountToday >= entry.maxPerDay) {
    return { ok: false, reason: 'portal limit reached for today' };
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

  const cost = placementCost(type, points, ctx.yesterdayPath);
  if (cost > remainingPoints(ctx.pointsSpent)) {
    return { ok: false, reason: 'not enough points' };
  }

  return { ok: true, cost };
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
