import { Hono } from 'hono';
import { context, redis, reddit } from '@devvit/web/server';
import type {
  DecrementResponse,
  IncrementResponse,
  InitResponse,
  OfficialRunResponse,
  PlacePartRequest,
  PlacePartResponse,
  MachineStateResponse,
  MachineVersionResponse,
  DailyReportResponse,
  SoundPrefResponse,
} from '../../shared/api';
import { getReport, officialRunRecord, simulateOfficial } from '../core/dailyRun';
import { previousUtcDayKey } from '../../shared/day';
import { findOverlappingPart, validatePlacement } from '../../shared/economy';
import type { PlaceablePartType } from '../../shared/catalog';
import { getLevel, GEOMETRY_REVISION } from '../../shared/sim/levels';
import type { PlacedPart } from '../../shared/placement';
import { utcDayKey } from '../../shared/day';
import {
  buildMachineState,
  commitPlacement,
  getAllParts,
  getBoardVersion,
  getLevelNumber,
  hasPlacedToday,
  nextPartId,
  officialRunKey,
} from '../core/machine';

type ErrorResponse = {
  status: 'error';
  message: string;
};

export const api = new Hono();

api.get('/init', async (c) => {
  const { postId } = context;

  if (!postId) {
    console.error('API Init Error: postId not found in devvit context');
    return c.json<ErrorResponse>(
      {
        status: 'error',
        message: 'postId is required but missing from context',
      },
      400
    );
  }

  try {
    const [count, username] = await Promise.all([
      redis.get('count'),
      reddit.getCurrentUsername(),
    ]);

    return c.json<InitResponse>({
      type: 'init',
      postId: postId,
      count: count ? parseInt(count) : 0,
      username: username ?? 'anonymous',
    });
  } catch (error) {
    console.error(`API Init Error for post ${postId}:`, error);
    let errorMessage = 'Unknown error during initialization';
    if (error instanceof Error) {
      errorMessage = `Initialization failed: ${error.message}`;
    }
    return c.json<ErrorResponse>(
      { status: 'error', message: errorMessage },
      400
    );
  }
});

api.post('/increment', async (c) => {
  const { postId } = context;
  if (!postId) {
    return c.json<ErrorResponse>(
      {
        status: 'error',
        message: 'postId is required',
      },
      400
    );
  }

  const count = await redis.incrBy('count', 1);
  return c.json<IncrementResponse>({
    count,
    postId,
    type: 'increment',
  });
});

api.post('/decrement', async (c) => {
  const { postId } = context;
  if (!postId) {
    return c.json<ErrorResponse>(
      {
        status: 'error',
        message: 'postId is required',
      },
      400
    );
  }

  const count = await redis.incrBy('count', -1);
  return c.json<DecrementResponse>({
    count,
    postId,
    type: 'decrement',
  });
});

/**
 * The official daily run. Simulated ONCE server-side, cached in Redis, then
 * replayed identically by every client — the fallback for Matter.js not being
 * bit-identical across devices. (The scheduler that freezes the day's parts
 * and triggers this is a later step; this endpoint is the storage + playback
 * half, so a client can already fetch a stable, shared trajectory.)
 */
api.get('/official-run', async (c) => {
  const { postId } = context;
  if (!postId) {
    return c.json<ErrorResponse>(
      { status: 'error', message: 'postId is required' },
      400
    );
  }

  const key = officialRunKey(postId);

  const stored = await redis.get(key);
  if (stored) {
    const run = JSON.parse(stored) as Partial<Omit<OfficialRunResponse, 'cached'>>;
    // Serve the cache only if it's the NEW format (has day + partCount) AND was
    // simulated against the CURRENT level geometry. Runs from the old buggy code
    // lack these fields; runs from a prior GEOMETRY_REVISION (e.g. Level 1 before
    // its seed ramp was removed) would replay the marble bouncing off terrain
    // that's no longer drawn — both fall through and recompute so they self-heal.
    if (run.day && run.partCount !== undefined && run.keyframes && run.geomVersion === GEOMETRY_REVISION) {
      return c.json<OfficialRunResponse>({ ...(run as Omit<OfficialRunResponse, 'cached'>), cached: true });
    }
  }

  // No stored run yet (before the first daily job): simulate the CURRENT board
  // via the SAME authoritative path the daily job uses — level scaffolding +
  // every placed part — never the empty default level. Cache it so all viewers
  // replay identical keyframes.
  const day = utcDayKey();
  const { result, placed } = await simulateOfficial(postId, day);
  const run = officialRunRecord(postId, day, result, placed.length);
  await redis.set(key, JSON.stringify(run));

  return c.json<OfficialRunResponse>({ ...run, cached: false });
});

/** Latest daily run report (today's if it has run, else yesterday's) + next run time. */
api.get('/daily-report', async (c) => {
  const { postId } = context;
  if (!postId) {
    return c.json<ErrorResponse>({ status: 'error', message: 'postId is required' }, 400);
  }
  const now = new Date();
  const report =
    (await getReport(postId, utcDayKey())) ?? (await getReport(postId, previousUtcDayKey(now)));
  const next = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0)
  );
  return c.json<DailyReportResponse>({
    type: 'daily-report',
    report,
    nextRunUtc: next.getTime(),
  });
});

/** Current shared machine + this user's remaining points + yesterday's path. */
api.get('/machine-state', async (c) => {
  const { postId, userId } = context;
  if (!postId) {
    return c.json<ErrorResponse>({ status: 'error', message: 'postId is required' }, 400);
  }
  const day = utcDayKey();
  const state = await buildMachineState(postId, day, userId ?? 'anonymous');
  return c.json<MachineStateResponse>(state);
});

/** Cheap freshness signal for polling — see MachineVersionResponse. */
api.get('/machine-version', async (c) => {
  const { postId } = context;
  if (!postId) {
    return c.json<ErrorResponse>({ status: 'error', message: 'postId is required' }, 400);
  }
  const day = utcDayKey();
  const version = await getBoardVersion(postId, day);
  return c.json<MachineVersionResponse>({ type: 'machine-version', day, ...version });
});

/** Validate and record a single part placement for the current user/day. */
api.post('/place-part', async (c) => {
  const { postId, userId } = context;
  if (!postId) {
    return c.json<ErrorResponse>({ status: 'error', message: 'postId is required' }, 400);
  }
  if (!userId) {
    return c.json<PlacePartResponse>(
      { type: 'place-part', status: 'rejected', reason: 'you must be logged in to place parts' },
      200
    );
  }

  const body = await c.req.json<PlacePartRequest>();
  const day = utcDayKey();

  const [existing, placedToday, levelNum] = await Promise.all([
    getAllParts(postId), // overlap + capacity against the whole cumulative board
    hasPlacedToday(postId, day, userId),
    getLevelNumber(postId),
  ]);

  // One part per player per day + board capacity + geometry + launch scope.
  const result = validatePlacement(body, {
    existing,
    hasPlacedToday: placedToday,
    boardPartCount: existing.length,
    maxParts: getLevel(levelNum).maxParts,
  });

  if (!result.ok) {
    // Attribute a concurrent-overlap rejection to whoever took the spot, so the
    // client can toast "that spot was just taken by u/X" instead of a vague msg.
    let reason = result.reason;
    if (reason === 'overlaps an existing part') {
      const other = findOverlappingPart(body, existing);
      if (other) reason = `that spot was just taken by u/${other.authorUsername}`;
    }
    return c.json<PlacePartResponse>({ type: 'place-part', status: 'rejected', reason }, 200);
  }

  const username = (await reddit.getCurrentUsername()) ?? 'anonymous';
  const id = await nextPartId(postId, day);
  const placed: PlacedPart = {
    id,
    type: body.type as PlaceablePartType, // validated as a launch part above
    x: body.x,
    y: body.y,
    rotation: body.rotation,
    authorUserId: userId,
    authorUsername: username,
    placedDay: day,
    ...(body.x2 !== undefined ? { x2: body.x2 } : {}),
    ...(body.y2 !== undefined ? { y2: body.y2 } : {}),
  };

  await commitPlacement(postId, day, placed);
  const state = await buildMachineState(postId, day, userId);

  return c.json<PlacePartResponse>({ type: 'place-part', status: 'ok', placed, state });
});

// --- Sound preference (per user) -----------------------------------------
// A single boolean mute flag persisted per user in Redis (no localStorage —
// the webview sandbox doesn't reliably keep it). Not post-scoped so the
// preference follows the user across posts.

const soundPrefKey = (userId: string): string => `sound-muted:${userId}`;

api.get('/sound-pref', async (c) => {
  const { userId } = context;
  if (!userId) return c.json<SoundPrefResponse>({ type: 'sound-pref', muted: false });
  const stored = await redis.get(soundPrefKey(userId));
  return c.json<SoundPrefResponse>({ type: 'sound-pref', muted: stored === '1' });
});

api.post('/sound-pref', async (c) => {
  const { userId } = context;
  const body = await c.req.json<{ muted?: boolean }>();
  const muted = body.muted === true;
  if (userId) await redis.set(soundPrefKey(userId), muted ? '1' : '0');
  return c.json<SoundPrefResponse>({ type: 'sound-pref', muted });
});

