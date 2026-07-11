import type { Part, Vec2 } from './types';
import { SPAWN, GOAL } from './constants';

/**
 * Level progression. Each solved level advances to the next: the goal moves
 * further and the fixed scaffolding shifts. `seedParts` are present from day one
 * so a level is watchable even with no player placements (low-pop fallback).
 */
export type LevelDef = {
  id: number;
  spawn: Vec2;
  goal: Vec2;
  seedParts: Part[];
};

const ramp = (x: number, y: number, angleDeg: number): Part => ({
  kind: 'ramp',
  x,
  y,
  width: 180,
  height: 18,
  angle: (angleDeg * Math.PI) / 180,
  restitution: 0.2,
});

export const LEVELS: LevelDef[] = [
  // Level 1: the original board — gentle, close goal.
  { id: 1, spawn: { x: SPAWN.x, y: SPAWN.y }, goal: { x: GOAL.x, y: GOAL.y }, seedParts: [ramp(300, 500, 18)] },
  // Level 2: goal pushed to the far corner; a scaffold ramp to build from.
  {
    id: 2,
    spawn: { x: SPAWN.x, y: SPAWN.y },
    goal: { x: 900, y: 1540 },
    seedParts: [ramp(260, 420, 22), ramp(760, 820, -20)],
  },
  // Level 3: goal pushed to the far-bottom corner; terrain shifted.
  {
    id: 3,
    spawn: { x: 120, y: 80 },
    goal: { x: 960, y: 1580 },
    seedParts: [ramp(320, 380, 16), ramp(720, 700, -18), ramp(400, 1050, 20)],
  },
];

export function getLevel(n: number): LevelDef {
  const idx = Math.min(Math.max(1, n), LEVELS.length) - 1;
  return LEVELS[idx]!;
}

/** The next level number, clamped to the last defined level. */
export function nextLevelNumber(current: number): number {
  return Math.min(current + 1, LEVELS.length);
}

export function isLastLevel(n: number): boolean {
  return n >= LEVELS.length;
}
