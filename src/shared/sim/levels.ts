import type { Level, Part, Vec2 } from './types';
import { SPAWN, GOAL } from './constants';
import { placedToSimPart, placedToSimParts, type PlacedPart } from '../placement';

/**
 * Level progression. Each solved level advances to the next: the goal moves
 * further and the fixed scaffolding shifts. `seedParts` are present from day one
 * so a level is watchable even with no player placements (low-pop fallback).
 */
/** Default board capacity: placement closes for the day at this many parts. */
export const DEFAULT_MAX_PARTS = 60;

export type LevelDef = {
  id: number;
  spawn: Vec2;
  goal: Vec2;
  seedParts: Part[];
  /** Board capacity for this level (player placements + seed scaffolding). */
  maxParts: number;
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
  { id: 1, spawn: { x: SPAWN.x, y: SPAWN.y }, goal: { x: GOAL.x, y: GOAL.y }, seedParts: [ramp(300, 500, 18)], maxParts: DEFAULT_MAX_PARTS },
  // Level 2: goal pushed to the far corner; a scaffold ramp to build from.
  {
    id: 2,
    spawn: { x: SPAWN.x, y: SPAWN.y },
    goal: { x: 900, y: 1540 },
    seedParts: [ramp(260, 420, 22), ramp(760, 820, -20)],
    maxParts: DEFAULT_MAX_PARTS,
  },
  // Level 3: goal pushed to the far-bottom corner; terrain shifted.
  {
    id: 3,
    spawn: { x: 120, y: 80 },
    goal: { x: 960, y: 1580 },
    seedParts: [ramp(320, 380, 16), ramp(720, 700, -18), ramp(400, 1050, 20)],
    maxParts: DEFAULT_MAX_PARTS,
  },
];

export function getLevel(n: number): LevelDef {
  const idx = Math.min(Math.max(1, n), LEVELS.length) - 1;
  return LEVELS[idx]!;
}

/**
 * The SINGLE source of truth for what a run simulates: the level's fixed
 * scaffolding (`seedParts`) plus every player-placed part, plus an optional live
 * ghost (test runs only). The official daily run, the on-demand official run,
 * and the client test run ALL build their Level through this, so they can never
 * silently diverge (that divergence was the test-vs-official "floating" bug).
 */
export function buildRunLevel(level: LevelDef, placed: PlacedPart[], ghost?: PlacedPart): Level {
  const parts: Part[] = [...level.seedParts, ...placedToSimParts(placed)];
  if (ghost) parts.push(placedToSimPart(ghost));
  return { spawn: level.spawn, goal: level.goal, parts };
}

/**
 * Deterministic per-(level, day) seed so the official run is reproducible and
 * every runner (server daily job, on-demand endpoint, client preview) agrees.
 * Shared so client and server compute the identical value.
 */
export function seedForDay(levelId: number, day: string): number {
  let h = 2166136261;
  const s = `${levelId}:${day}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** The next level number, clamped to the last defined level. */
export function nextLevelNumber(current: number): number {
  return Math.min(current + 1, LEVELS.length);
}

export function isLastLevel(n: number): boolean {
  return n >= LEVELS.length;
}
