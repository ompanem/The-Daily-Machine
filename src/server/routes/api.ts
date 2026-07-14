import { Hono } from 'hono';
import { context, redis, reddit } from '@devvit/web/server';
import type {
  DecrementResponse,
  IncrementResponse,
  InitResponse,
  OfficialRunResponse,
  OfficialRunResult,
  PlacePartRequest,
  PlacePartResponse,
  MachineStateResponse,
  MachineVersionResponse,
  DailyReportResponse,
  SoundPrefResponse,
} from '../../shared/api';
import { getReport } from '../core/dailyRun';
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
 * The official daily run — PLAYBACK ONLY. The run is simulated once by the daily
 * scheduler job (dailyRun.ts) and stored; this endpoint only ever hands back that
 * stored trajectory, so every client replays identical keyframes (Matter.js is
 * not bit-identical across devices).
 *
 * It deliberately NEVER fresh-simulates. Simulating the current board on request
 * would be a live sim of whatever is placed right now — indistinguishable from
 * TEST RUN, which reads as a bug. With nothing valid stored we answer
 * `status: 'none'` and the client says when the first run lands.
 */
api.get('/official-run', async (c) => {
  const { postId } = context;
  if (!postId) {
    return c.json<ErrorResponse>(
      { status: 'error', message: 'postId is required' },
      400
    );
  }

  const stored = await redis.get(officialRunKey(postId));
  if (stored) {
    const run = JSON.parse(stored) as Partial<Omit<OfficialRunResponse, 'cached'>>;
    // Replay only a run that is the NEW format (has day + partCount) AND was
    // simulated against the CURRENT level geometry. Runs from the old buggy code
    // lack these fields; runs from a prior GEOMETRY_REVISION would show the marble
    // bouncing off terrain that is no longer drawn. Either way the run is
    // DISCARDED (reported as 'none') — never recomputed here. The next daily job
    // writes a fresh one against current geometry.
    if (run.day && run.partCount !== undefined && run.keyframes && run.geomVersion === GEOMETRY_REVISION) {
      return c.json<OfficialRunResult>({
        ...(run as Omit<OfficialRunResponse, 'cached'>),
        status: 'ok',
        cached: true,
      });
    }
  }

  return c.json<OfficialRunResult>({ type: 'official-run', status: 'none' });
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

