import type { Level, Part, Vec2 } from './types';
import { SPAWN, GOAL } from './constants';
import { placedToSimPart, placedToSimParts, type PlacedPart } from '../placement';

/**
 * Level progression. Each solved level advances to the next: the goal moves
 * further and the fixed scaffolding shifts. `seedParts` are fixed terrain that
 * every run collides with (rendered as blueprint terrain, no author credit).
 * Level 1 is a PURE EMPTY BOARD — the community builds everything; later levels
 * may add terrain as a low-pop watchability aid.
 */
/** Default board capacity: placement closes for the day at this many parts. */
export const DEFAULT_MAX_PARTS = 60;

/**
 * Geometry revision. BUMP THIS whenever any level's spawn/goal/seedParts change.
 * It is stamped into each stored official-run record; a run whose stamp differs
 * from the current revision was simulated against DIFFERENT geometry, so it is
 * invalidated (recomputed against the current board) rather than replayed on top
 * of geometry it no longer matches — which would show the marble bouncing off
 * terrain that isn't drawn. History (past daily reports) is unaffected: those are
 * text records, not replayed trajectories.
 *
 * rev 2: removed Level 1's seed ramp — Level 1 is now a pure empty board.
 * rev 3: moved the goal up to y=1100 (was 1500) so a short mobile slot renders
 *        full-width with the goal visible; all levels' goals stay in that band.
 * rev 4: shrank WORLD_HEIGHT 1600→1160 (floor just below the goal) and nudged the
 *        goal up to y=1050; levels' goal band rebased to match.
 */
export const GEOMETRY_REVISION = 4;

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
  // Level 1: PURE EMPTY BOARD — walls, spawn, goal only. No seed terrain; the
  // community builds the entire machine. (If this ever changes, bump GEOMETRY_REVISION.)
  { id: 1, spawn: { x: SPAWN.x, y: SPAWN.y }, goal: { x: GOAL.x, y: GOAL.y }, seedParts: [], maxParts: DEFAULT_MAX_PARTS },
  // Level 2: goal pushed further across (harder), kept in the y≤1100 band so it
  // stays full-width + goal-visible on mobile. PLACEHOLDER terrain — not yet designed.
  {
    id: 2,
    spawn: { x: SPAWN.x, y: SPAWN.y },
    goal: { x: 960, y: 1050 },
    seedParts: [ramp(260, 420, 22), ramp(760, 820, -20)],
    maxParts: DEFAULT_MAX_PARTS,
  },
  // Level 3: goal further still (more horizontal distance), same band.
  // PLACEHOLDER terrain — seedParts here are not yet designed; tune before ship.
  {
    id: 3,
    spawn: { x: 120, y: 80 },
    goal: { x: 1010, y: 1050 },
    seedParts: [ramp(320, 380, 16), ramp(720, 700, -18), ramp(400, 980, 20)],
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
