import { redis } from '@devvit/web/server';
import type { PlacedPart } from '../../shared/placement';
import type { PathPoint } from '../../shared/economy';
import { DAILY_POINTS } from '../../shared/economy';
import type { Keyframe } from '../../shared/sim/types';
import type { MachineStateResponse } from '../../shared/api';
import { previousUtcDayKey } from '../../shared/day';

// --- Redis key layout (all scoped by post + UTC day) --------------------
const partsKey = (postId: string, day: string): string => `machine:${postId}:${day}:parts`;
const pointsKey = (postId: string, day: string, userId: string): string =>
  `points:${postId}:${day}:${userId}`;
const portalKey = (postId: string, day: string, userId: string): string =>
  `portal:${postId}:${day}:${userId}`;
const seqKey = (postId: string, day: string): string => `seq:${postId}:${day}`;
const pathKey = (postId: string, day: string): string => `path:${postId}:${day}`;

async function getInt(key: string): Promise<number> {
  const raw = await redis.get(key);
  return raw ? parseInt(raw, 10) : 0;
}

/** All parts placed on the board for the given day. */
export async function getParts(postId: string, day: string): Promise<PlacedPart[]> {
  const all = await redis.hGetAll(partsKey(postId, day));
  if (!all) return [];
  return Object.values(all).map((json) => JSON.parse(json) as PlacedPart);
}

export async function getPointsSpent(
  postId: string,
  day: string,
  userId: string
): Promise<number> {
  return getInt(pointsKey(postId, day, userId));
}

export async function getPortalCount(
  postId: string,
  day: string,
  userId: string
): Promise<number> {
  return getInt(portalKey(postId, day, userId));
}

/**
 * Yesterday's recorded marble path (for path-proximity pricing). Falls back to
 * today's stored official path when no prior day exists yet — a dev-time stand-in
 * until the daily scheduler starts recording real previous-day runs.
 */
export async function getYesterdayPath(postId: string, day: string): Promise<PathPoint[]> {
  const prev = await redis.get(pathKey(postId, previousUtcDayKey(new Date())));
  if (prev) return JSON.parse(prev) as PathPoint[];
  const today = await redis.get(pathKey(postId, day));
  if (today) return JSON.parse(today) as PathPoint[];
  return [];
}

/** Downsample a keyframe trajectory into a compact path for proximity checks. */
export function keyframesToPath(keyframes: Keyframe[], stride = 3): PathPoint[] {
  const path: PathPoint[] = [];
  for (let i = 0; i < keyframes.length; i += stride) {
    const k = keyframes[i];
    if (k) path.push({ x: k.x, y: k.y });
  }
  return path;
}

export async function storeOfficialPath(
  postId: string,
  day: string,
  keyframes: Keyframe[]
): Promise<void> {
  await redis.set(pathKey(postId, day), JSON.stringify(keyframesToPath(keyframes)));
}

/** Persist a validated placement and debit the author's points. */
export async function commitPlacement(
  postId: string,
  day: string,
  part: PlacedPart,
  cost: number
): Promise<void> {
  await redis.hSet(partsKey(postId, day), { [part.id]: JSON.stringify(part) });
  await redis.incrBy(pointsKey(postId, day, part.authorUserId), cost);
  if (part.type === 'portal') {
    await redis.incrBy(portalKey(postId, day, part.authorUserId), 1);
  }
}

/** A per-day monotonic id for a new part. */
export async function nextPartId(postId: string, day: string): Promise<string> {
  const n = await redis.incrBy(seqKey(postId, day), 1);
  return `${day}-${n}`;
}

export async function buildMachineState(
  postId: string,
  day: string,
  userId: string
): Promise<MachineStateResponse> {
  const [parts, spent, portals, yesterdayPath] = await Promise.all([
    getParts(postId, day),
    getPointsSpent(postId, day, userId),
    getPortalCount(postId, day, userId),
    getYesterdayPath(postId, day),
  ]);
  return {
    type: 'machine-state',
    postId,
    day,
    parts,
    remainingPoints: DAILY_POINTS - spent,
    dailyPoints: DAILY_POINTS,
    portalsPlacedToday: portals,
    yesterdayPath,
  };
}

// --- DEV TOOLS (remove before submission) --------------------------------
// Convenience resets so placement can be tested repeatedly without waiting for
// the daily rollover. Not part of the real game economy.

/** Reset one user's daily budget (points spent + portal count) for the day. */
export async function resetUserBudget(
  postId: string,
  day: string,
  userId: string
): Promise<void> {
  await redis.del(pointsKey(postId, day, userId), portalKey(postId, day, userId));
}

/** Wipe every part placed on the board for the day (and reset the id counter). */
export async function clearBoard(postId: string, day: string): Promise<void> {
  await redis.del(partsKey(postId, day), seqKey(postId, day));
}
