import type { Level, Part } from './types';
import { SPAWN, GOAL } from './constants';

const deg = (d: number): number => (d * Math.PI) / 180;

/**
 * The built-in daily level: 20 hardcoded parts forming a descending
 * obstacle course — 12 ramps at varied angles, 6 bumpers, 1 high-restitution
 * trampoline, and 1 rotating fan (a lateral force zone).
 *
 * Coordinates are world units within WORLD_WIDTH x WORLD_HEIGHT. The layout
 * is intentionally hardcoded (not procedurally generated) so it is identical
 * for every runner.
 */
export const DEFAULT_PARTS: Part[] = [
  // --- ramps (12) --------------------------------------------------------
  { kind: 'ramp', x: 220, y: 250, width: 340, height: 20, angle: deg(20), restitution: 0.2 },
  { kind: 'ramp', x: 700, y: 400, width: 340, height: 20, angle: deg(-20), restitution: 0.2 },
  { kind: 'ramp', x: 420, y: 300, width: 180, height: 18, angle: deg(-15), restitution: 0.2 },
  { kind: 'ramp', x: 250, y: 560, width: 320, height: 20, angle: deg(25), restitution: 0.2 },
  { kind: 'ramp', x: 780, y: 700, width: 320, height: 20, angle: deg(-22), restitution: 0.2 },
  { kind: 'ramp', x: 600, y: 620, width: 190, height: 18, angle: deg(15), restitution: 0.2 },
  { kind: 'ramp', x: 300, y: 850, width: 300, height: 20, angle: deg(18), restitution: 0.2 },
  { kind: 'ramp', x: 150, y: 780, width: 170, height: 18, angle: deg(-30), restitution: 0.2 },
  { kind: 'ramp', x: 720, y: 980, width: 300, height: 20, angle: deg(-18), restitution: 0.2 },
  { kind: 'ramp', x: 890, y: 900, width: 170, height: 18, angle: deg(30), restitution: 0.2 },
  { kind: 'ramp', x: 220, y: 1120, width: 280, height: 20, angle: deg(28), restitution: 0.2 },
  { kind: 'ramp', x: 820, y: 1210, width: 260, height: 20, angle: deg(-26), restitution: 0.2 },

  // --- bumpers (6) -------------------------------------------------------
  { kind: 'bumper', x: 512, y: 470, radius: 30, restitution: 0.9 },
  { kind: 'bumper', x: 400, y: 720, radius: 26, restitution: 0.9 },
  { kind: 'bumper', x: 630, y: 840, radius: 26, restitution: 0.9 },
  { kind: 'bumper', x: 500, y: 1040, radius: 30, restitution: 0.9 },
  { kind: 'bumper', x: 320, y: 1280, radius: 24, restitution: 0.9 },
  { kind: 'bumper', x: 720, y: 1330, radius: 24, restitution: 0.9 },

  // --- trampoline (1): high restitution launches the marble back up ------
  { kind: 'trampoline', x: 512, y: 1440, width: 220, height: 24, angle: 0, restitution: 1.5 },

  // --- fan (1): lateral force zone that nudges the marble toward the goal -
  { kind: 'fan', x: 560, y: 1150, width: 260, height: 220, angle: 0, force: 0.0009 },
];

export function buildDefaultLevel(): Level {
  return {
    spawn: { x: SPAWN.x, y: SPAWN.y },
    goal: { x: GOAL.x, y: GOAL.y },
    parts: DEFAULT_PARTS,
  };
}
