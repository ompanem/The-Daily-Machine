import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { PlacedPart } from '../../shared/placement';

// In-memory Redis mock (strings + hashes) covering the subset machine.ts uses.
const h = vi.hoisted(() => {
  const strings = new Map<string, string>();
  const hashes = new Map<string, Map<string, string>>();
  const redis = {
    get: async (k: string) => strings.get(k),
    set: async (k: string, v: string) => {
      strings.set(k, v);
    },
    incrBy: async (k: string, n: number) => {
      const next = parseInt(strings.get(k) ?? '0', 10) + n;
      strings.set(k, String(next));
      return next;
    },
    del: async (...keys: string[]) => {
      for (const k of keys) {
        strings.delete(k);
        hashes.delete(k);
      }
    },
    hSet: async (k: string, obj: Record<string, string>) => {
      const hash = hashes.get(k) ?? new Map<string, string>();
      for (const [f, v] of Object.entries(obj)) hash.set(f, v);
      hashes.set(k, hash);
      return Object.keys(obj).length;
    },
    hGetAll: async (k: string) => {
      const hash = hashes.get(k);
      return hash ? Object.fromEntries(hash) : {};
    },
    hKeys: async (k: string) => {
      const hash = hashes.get(k);
      return hash ? [...hash.keys()] : [];
    },
  };
  return { strings, hashes, redis };
});

vi.mock('@devvit/web/server', () => ({ redis: h.redis, context: {}, reddit: {} }));

import {
  commitPlacement,
  getAllParts,
  getDays,
  hasPlacedToday,
  resetUserPlacement,
  clearBoard,
  postBoardKeys,
  officialRunKey,
} from './machine';

const POST = 't3_abc';

function part(id: string, x: number, y: number): PlacedPart {
  return {
    id,
    type: 'ramp',
    x,
    y,
    rotation: 0,
    authorUserId: 'u1',
    authorUsername: 'alice',
    placedDay: '2026-07-08',
  };
}

beforeEach(() => {
  h.strings.clear();
  h.hashes.clear();
});

describe('cumulative board across days', () => {
  it('getAllParts unions every indexed day', async () => {
    await commitPlacement(POST, '2026-07-08', part('d1-1', 100, 100));
    await commitPlacement(POST, '2026-07-09', part('d2-1', 200, 200));
    await commitPlacement(POST, '2026-07-09', part('d2-2', 300, 300));

    expect((await getDays(POST)).sort()).toEqual(['2026-07-08', '2026-07-09']);
    const all = await getAllParts(POST);
    expect(all.map((p) => p.id).sort()).toEqual(['d1-1', 'd2-1', 'd2-2']);
  });
});

describe('postBoardKeys (pure) — the whole-post key set', () => {
  it('includes official-run, day index, and per-day parts/seq for each day', () => {
    const keys = postBoardKeys(POST, ['2026-07-08', '2026-07-09']);
    expect(keys).toContain(officialRunKey(POST));
    expect(keys).toContain(`machine:${POST}:days`);
    for (const day of ['2026-07-08', '2026-07-09']) {
      expect(keys).toContain(`machine:${POST}:${day}:parts`);
      expect(keys).toContain(`seq:${POST}:${day}`);
    }
  });
});

describe('clearBoard wipes the whole post (multi-day)', () => {
  it('removes parts from ALL days, the official run, and the day index', async () => {
    await commitPlacement(POST, '2026-07-08', part('d1-1', 100, 100));
    await commitPlacement(POST, '2026-07-09', part('d2-1', 200, 200));
    await h.redis.set(officialRunKey(POST), '{"stored":true}');

    expect((await getAllParts(POST)).length).toBe(2);

    await clearBoard(POST);

    expect(await getAllParts(POST)).toEqual([]);
    expect(await getDays(POST)).toEqual([]);
    expect(await h.redis.get(officialRunKey(POST))).toBeUndefined();
  });

  it('does NOT touch per-user placement flags (that is the reset tool)', async () => {
    await commitPlacement(POST, '2026-07-08', part('d1-1', 100, 100));
    expect(await hasPlacedToday(POST, '2026-07-08', 'u1')).toBe(true);
    await clearBoard(POST);
    expect(await hasPlacedToday(POST, '2026-07-08', 'u1')).toBe(true);
  });

  it('the dev clear flow (clear + reset caller) leaves an empty, buildable board', async () => {
    // /api/dev/clear-board composes these so a moderator can iterate: parts gone
    // AND the caller can place again (their daily flag reset).
    await commitPlacement(POST, '2026-07-08', part('d1-1', 100, 100));
    await clearBoard(POST);
    await resetUserPlacement(POST, '2026-07-08', 'u1');
    expect(await getAllParts(POST)).toEqual([]);
    expect(await hasPlacedToday(POST, '2026-07-08', 'u1')).toBe(false);
  });
});

describe('one part per player per day', () => {
  it('commitPlacement marks the author as done for that day only', async () => {
    await commitPlacement(POST, '2026-07-08', part('d1-1', 100, 100));
    expect(await hasPlacedToday(POST, '2026-07-08', 'u1')).toBe(true);
    // A different day is fresh (the daily rollover re-enables placement).
    expect(await hasPlacedToday(POST, '2026-07-09', 'u1')).toBe(false);
    // A different user is independent.
    expect(await hasPlacedToday(POST, '2026-07-08', 'u2')).toBe(false);
  });

  it('resetUserPlacement clears a user\'s flag (dev tool)', async () => {
    await commitPlacement(POST, '2026-07-08', part('d1-1', 100, 100));
    await resetUserPlacement(POST, '2026-07-08', 'u1');
    expect(await hasPlacedToday(POST, '2026-07-08', 'u1')).toBe(false);
    // The part stays on the board — only eligibility resets.
    expect((await getAllParts(POST)).length).toBe(1);
  });
});
