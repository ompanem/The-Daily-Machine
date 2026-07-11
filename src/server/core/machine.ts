import { redis } from '@devvit/web/server';
import type { PlacedPart } from '../../shared/placement';
import type { PathPoint } from '../../shared/economy';
import { DAILY_POINTS } from '../../shared/economy';
import type { Keyframe } from '../../shared/sim/types';
import type { MachineStateResponse } from '../../shared/api';
import { previousUtcDayKey, utcDayKey } from '../../shared/day';

// --- Redis key layout ----------------------------------------------------
// Placements are day-keyed but the board is CUMULATIVE: a per-post `days` index
// records every day that received a part, and getAllParts() unions them.
const partsKey = (postId: string, day: string): string => `machine:${postId}:${day}:parts`;
const pointsKey = (postId: string, day: string, userId: string): string =>
  `points:${postId}:${day}:${userId}`;
const portalKey = (postId: string, day: string, userId: string): string =>
  `portal:${postId}:${day}:${userId}`;
const seqKey = (postId: string, day: string): string => `seq:${postId}:${day}`;
const pathKey = (postId: string, day: string): string => `path:${postId}:${day}`;
const levelKey = (postId: string): string => `level:${postId}`;
/** Index (hash: day -> "1") of every day this post received a placement. */
const daysKey = (postId: string): string => `machine:${postId}:days`;
/** Stored official-run keyframes for a post. */
export const officialRunKey = (postId: string): string => `official-run:${postId}`;

async function getInt(key: string): Promise<number> {
  const raw = await redis.get(key);
  return raw ? parseInt(raw, 10) : 0;
}

/** All parts placed on the board for a single day. */
export async function getParts(postId: string, day: string): Promise<PlacedPart[]> {
  const all = await redis.hGetAll(partsKey(postId, day));
  if (!all) return [];
  return Object.values(all).map((json) => JSON.parse(json) as PlacedPart);
}

/** Every UTC day on which this post received at least one placement. */
export async function getDays(postId: string): Promise<string[]> {
  return redis.hKeys(daysKey(postId));
}

/**
 * ACCUMULATION: every part on the board across ALL days. The board is
 * cumulative — yesterday's parts stay put — so this unions each day's parts
 * hash via the per-post day index. Points and portal counts, by contrast, are
 * day-keyed and reset at rollover.
 */
export async function getAllParts(postId: string): Promise<PlacedPart[]> {
  const days = await getDays(postId);
  const perDay = await Promise.all(days.map((d) => getParts(postId, d)));
  return perDay.flat();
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
 * Yesterday's recorded marble path (for path-proximity pricing). Populated by
 * the daily scheduler; empty until the first official run records a path.
 */
export async function getYesterdayPath(postId: string): Promise<PathPoint[]> {
  const prev = await redis.get(pathKey(postId, previousUtcDayKey(new Date())));
  return prev ? (JSON.parse(prev) as PathPoint[]) : [];
}

/** The current daily-machine post id (set on creation; read by the scheduler). */
const currentPostKey = (): string => 'daily-machine:current-post';
export async function setCurrentPost(postId: string): Promise<void> {
  await redis.set(currentPostKey(), postId);
}
export async function getCurrentPost(): Promise<string | undefined> {
  return redis.get(currentPostKey());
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

/** Persist a validated placement, index its day, and debit the author's points. */
export async function commitPlacement(
  postId: string,
  day: string,
  part: PlacedPart,
  cost: number
): Promise<void> {
  // Independent writes — run them in one parallel wave to cut round-trips.
  const writes: Promise<unknown>[] = [
    redis.hSet(partsKey(postId, day), { [part.id]: JSON.stringify(part) }),
    redis.hSet(daysKey(postId), { [day]: '1' }), // record the day for accumulation
    redis.incrBy(pointsKey(postId, day, part.authorUserId), cost),
  ];
  if (part.type === 'portal') {
    writes.push(redis.incrBy(portalKey(postId, day, part.authorUserId), 1));
  }
  await Promise.all(writes);
}

/** A per-day monotonic id for a new part. */
export async function nextPartId(postId: string, day: string): Promise<string> {
  const n = await redis.incrBy(seqKey(postId, day), 1);
  return `${day}-${n}`;
}

/**
 * Cheap freshness signal (one Redis read): today's placement count and the id of
 * the last part placed today. Clients poll this and only pull full machine-state
 * when `lastPartId` changes. The per-day seq counter equals the number of
 * successful placements that day (nextPartId is called only after validation).
 */
export async function getBoardVersion(
  postId: string,
  day: string
): Promise<{ partCount: number; lastPartId: string | null }> {
  const n = await getInt(seqKey(postId, day));
  return { partCount: n, lastPartId: n > 0 ? `${day}-${n}` : null };
}

/** Current level number for this post (1 until the first solve). */
export async function getLevelNumber(postId: string): Promise<number> {
  return (await getInt(levelKey(postId))) || 1;
}

export async function setLevelNumber(postId: string, n: number): Promise<void> {
  await redis.set(levelKey(postId), String(n));
}

export async function buildMachineState(
  postId: string,
  day: string,
  userId: string
): Promise<MachineStateResponse> {
  const [parts, spent, portals, yesterdayPath, level] = await Promise.all([
    getAllParts(postId), // cumulative board across all days
    getPointsSpent(postId, day, userId),
    getPortalCount(postId, day, userId),
    getYesterdayPath(postId),
    getLevelNumber(postId),
  ]);
  return {
    type: 'machine-state',
    postId,
    day,
    level,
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

/**
 * Every Redis key holding this post's board across the given days — used for a
 * full wipe. Pure (no I/O) so it can be unit-tested.
 */
export function postBoardKeys(postId: string, days: string[]): string[] {
  const keys = [officialRunKey(postId), daysKey(postId)];
  for (const day of days) {
    keys.push(partsKey(postId, day), seqKey(postId, day), pathKey(postId, day));
  }
  return keys;
}

/**
 * Wipe the WHOLE post: every day's parts hash + id counter + stored marble
 * path, plus the official-run keyframes and the day index. The old version
 * deleted only today's keys, so parts placed on other days — which the
 * cumulative board still renders — survived. Does not touch points/portal
 * counters (those belong to the reset tool).
 */
export async function clearBoard(postId: string): Promise<void> {
  const days = await getDays(postId);
  const today = utcDayKey();
  const all = days.includes(today) ? days : [...days, today];
  await redis.del(...postBoardKeys(postId, all));
}

/**
 * Fresh board for a NEW level: wipe all placements (parts + id counters + day
 * index) but KEEP the official run and reports so the solving run stays
 * replayable. Used on level-up, not by the dev clear tool.
 */
export async function resetBoardParts(postId: string): Promise<void> {
  const days = await getDays(postId);
  const keys: string[] = [daysKey(postId)];
  for (const day of days) keys.push(partsKey(postId, day), seqKey(postId, day));
  await redis.del(...keys);
}
