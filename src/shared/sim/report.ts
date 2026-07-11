import type { Keyframe, Vec2 } from './types';

/** A placed part reduced to what run-analysis needs (position + reach + id). */
export type ContactPart = {
  id: string;
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  footprint: number;
};

export type RunAnalysis = {
  startDistance: number;
  finalDistance: number;
  /** 0..1 fraction of the spawn→goal distance covered. */
  progress: number;
  /** Part whose contact advanced the marble most toward the goal. */
  goldenCogId: string | null;
  /** Last part the marble touched before a non-goal run ended (null on goal). */
  wrenchId: string | null;
};

function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

/**
 * Analyze a recorded official run to credit parts. Pure (no Phaser/Redis) so it
 * runs identically server-side and in tests.
 *
 * Golden Cog: the part with the greatest total advancement-toward-goal
 * accumulated across the frames where the marble was in contact with it.
 * Wrench: the last part contacted before the run ended, only for non-goal runs.
 */
export function analyzeRun(
  keyframes: Keyframe[],
  parts: ContactPart[],
  goal: Vec2,
  marbleRadius: number,
  reachedGoal: boolean
): RunAnalysis {
  if (keyframes.length === 0) {
    return { startDistance: 0, finalDistance: 0, progress: 0, goldenCogId: null, wrenchId: null };
  }
  const first = keyframes[0]!;
  const last = keyframes[keyframes.length - 1]!;
  const startDistance = dist(first.x, first.y, goal.x, goal.y);
  const finalDistance = dist(last.x, last.y, goal.x, goal.y);
  const progress = startDistance > 0 ? Math.max(0, Math.min(1, 1 - finalDistance / startDistance)) : 0;

  const advance = new Map<string, number>();
  let lastContactId: string | null = null;
  let lastContactFrame = -1;

  for (let i = 1; i < keyframes.length; i++) {
    const prev = keyframes[i - 1]!;
    const cur = keyframes[i]!;
    const delta = dist(prev.x, prev.y, goal.x, goal.y) - dist(cur.x, cur.y, goal.x, goal.y);

    // Find the closest part in contact this frame (for the "last touched" credit).
    let closestId: string | null = null;
    let closestD = Infinity;
    for (const p of parts) {
      const reach = p.footprint + marbleRadius + 6;
      const dA = dist(cur.x, cur.y, p.x, p.y);
      const dB = p.x2 !== undefined && p.y2 !== undefined ? dist(cur.x, cur.y, p.x2, p.y2) : Infinity;
      const d = Math.min(dA, dB);
      if (d <= reach) {
        if (delta > 0) advance.set(p.id, (advance.get(p.id) ?? 0) + delta);
        if (d < closestD) {
          closestD = d;
          closestId = p.id;
        }
      }
    }
    if (closestId !== null) {
      lastContactFrame = i;
      lastContactId = closestId;
    }
  }
  void lastContactFrame;

  let goldenCogId: string | null = null;
  let best = 0;
  for (const [id, adv] of advance) {
    if (adv > best) {
      best = adv;
      goldenCogId = id;
    }
  }

  return {
    startDistance,
    finalDistance,
    progress,
    goldenCogId,
    wrenchId: reachedGoal ? null : lastContactId,
  };
}
