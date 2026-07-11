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
  getPointsSpent,
  getPortalCount,
  clearBoard,
  postBoardKeys,
  officialRunKey,
  storeOfficialPath,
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
    await commitPlacement(POST, '2026-07-08', part('d1-1', 100, 100), 3);
    await commitPlacement(POST, '2026-07-09', part('d2-1', 200, 200), 3);
    await commitPlacement(POST, '2026-07-09', part('d2-2', 300, 300), 3);

    expect((await getDays(POST)).sort()).toEqual(['2026-07-08', '2026-07-09']);
    const all = await getAllParts(POST);
    expect(all.map((p) => p.id).sort()).toEqual(['d1-1', 'd2-1', 'd2-2']);
  });
});

describe('postBoardKeys (pure) — the whole-post key set', () => {
  it('includes official-run, day index, and per-day parts/seq/path for each day', () => {
    const keys = postBoardKeys(POST, ['2026-07-08', '2026-07-09']);
    expect(keys).toContain(officialRunKey(POST));
    expect(keys).toContain(`machine:${POST}:days`);
    for (const day of ['2026-07-08', '2026-07-09']) {
      expect(keys).toContain(`machine:${POST}:${day}:parts`);
      expect(keys).toContain(`seq:${POST}:${day}`);
      expect(keys).toContain(`path:${POST}:${day}`);
    }
  });
});

describe('clearBoard wipes the whole post (multi-day)', () => {
  it('removes parts from ALL days, the official run, path, and the day index', async () => {
    await commitPlacement(POST, '2026-07-08', part('d1-1', 100, 100), 3);
    await commitPlacement(POST, '2026-07-09', part('d2-1', 200, 200), 3);
    await storeOfficialPath(POST, '2026-07-08', [{ t: 0, x: 1, y: 2 }]);
    await h.redis.set(officialRunKey(POST), '{"stored":true}');

    expect((await getAllParts(POST)).length).toBe(2);

    await clearBoard(POST);

    expect(await getAllParts(POST)).toEqual([]);
    expect(await getDays(POST)).toEqual([]);
    expect(await h.redis.get(officialRunKey(POST))).toBeUndefined();
    expect(await h.redis.get(`path:${POST}:2026-07-08`)).toBeUndefined();
  });

  it('does NOT touch points/portal counters', async () => {
    await commitPlacement(POST, '2026-07-08', part('d1-1', 100, 100), 3);
    // commitPlacement debited points for the author on that day.
    expect(await h.redis.get(`points:${POST}:2026-07-08:u1`)).toBe('3');
    await clearBoard(POST);
    expect(await h.redis.get(`points:${POST}:2026-07-08:u1`)).toBe('3');
  });
});

describe('day rollover — points and portal counters are day-keyed', () => {
  it('a new day starts fresh while the old day retains its spend', async () => {
    await commitPlacement(POST, '2026-07-08', part('d1-1', 100, 100), 3);
    const portal: PlacedPart = { ...part('d1-p', 400, 400), type: 'portal', x2: 500, y2: 500 };
    await commitPlacement(POST, '2026-07-08', portal, 8);

    // Day A accrued spend + portal; day B is untouched (fresh 10 points, 0 portals).
    expect(await getPointsSpent(POST, '2026-07-08', 'u1')).toBe(11);
    expect(await getPortalCount(POST, '2026-07-08', 'u1')).toBe(1);
    expect(await getPointsSpent(POST, '2026-07-09', 'u1')).toBe(0);
    expect(await getPortalCount(POST, '2026-07-09', 'u1')).toBe(0);

    // ...but the parts from day A remain on the cumulative board.
    expect((await getAllParts(POST)).length).toBe(2);
  });
});
