import { describe, it, expect } from 'vitest';
import { analyzeRun, type ContactPart } from './report';
import type { Keyframe } from './types';

const goal = { x: 1000, y: 0 };
const R = 16; // marble radius

// Marble rolls left→right toward the goal, passing part A then part B.
const keyframes: Keyframe[] = [
  { t: 0, x: 100, y: 0 },
  { t: 1, x: 450, y: 0 },
  { t: 2, x: 500, y: 0 },
  { t: 3, x: 750, y: 0 },
  { t: 4, x: 800, y: 0 },
  { t: 5, x: 950, y: 0 },
];
const parts: ContactPart[] = [
  { id: 'A', x: 500, y: 0, footprint: 40 },
  { id: 'B', x: 800, y: 0, footprint: 40 },
];

describe('analyzeRun — Golden Cog / Wrench', () => {
  it('credits the Golden Cog to the part with the most advancement (A > B here)', () => {
    const a = analyzeRun(keyframes, parts, goal, R, false);
    expect(a.goldenCogId).toBe('A'); // A: 350+50=400, B: 250+50=300
  });

  it('names the Wrench as the LAST part touched on a non-goal run', () => {
    const a = analyzeRun(keyframes, parts, goal, R, false);
    expect(a.wrenchId).toBe('B');
  });

  it('has no Wrench when the goal was reached', () => {
    const a = analyzeRun(keyframes, parts, goal, R, true);
    expect(a.wrenchId).toBeNull();
  });

  it('computes progress toward the goal', () => {
    const a = analyzeRun(keyframes, parts, goal, R, false);
    expect(a.startDistance).toBe(900);
    expect(a.finalDistance).toBe(50);
    expect(a.progress).toBeCloseTo(1 - 50 / 900, 5);
  });

  it('returns nulls when no parts are contacted', () => {
    const a = analyzeRun(keyframes, [], goal, R, false);
    expect(a.goldenCogId).toBeNull();
    expect(a.wrenchId).toBeNull();
  });

  it('credits a portal via either endpoint', () => {
    const portal: ContactPart[] = [{ id: 'P', x: 9999, y: 9999, x2: 500, y2: 0, footprint: 40 }];
    const a = analyzeRun(keyframes, portal, goal, R, false);
    expect(a.goldenCogId).toBe('P'); // contact via the exit endpoint at (500,0)
  });
});
