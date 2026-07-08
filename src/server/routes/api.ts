import { Hono } from 'hono';
import { context, redis, reddit } from '@devvit/web/server';
import type {
  DecrementResponse,
  IncrementResponse,
  InitResponse,
  OfficialRunResponse,
} from '../../shared/api';
import { simulate } from '../../shared/sim/simulate';
import { hashKeyframes } from '../../shared/sim/hash';
import { DEFAULT_SEED } from '../../shared/sim/constants';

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

  const key = `official-run:${postId}`;

  const stored = await redis.get(key);
  if (stored) {
    const run = JSON.parse(stored) as Omit<OfficialRunResponse, 'cached'>;
    return c.json<OfficialRunResponse>({ ...run, cached: true });
  }

  const result = simulate({ seed: DEFAULT_SEED });
  const run: Omit<OfficialRunResponse, 'cached'> = {
    type: 'official-run',
    postId,
    seed: result.seed,
    outcome: result.outcome,
    hash: hashKeyframes(result.keyframes),
    keyframes: result.keyframes,
  };
  await redis.set(key, JSON.stringify(run));

  return c.json<OfficialRunResponse>({ ...run, cached: false });
});
