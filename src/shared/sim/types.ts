/** Shared simulation types (no runtime dependencies). */

export type Vec2 = { x: number; y: number };

/**
 * A single recorded frame of the marble's trajectory.
 * `t` is elapsed simulated milliseconds; `x`/`y` are world coordinates.
 * This is the ONLY thing clients need to replay the official run.
 */
export type Keyframe = { t: number; x: number; y: number };

export type PartKind =
  | 'ramp'
  | 'wall'
  | 'bumper'
  | 'trampoline'
  | 'conveyor'
  | 'glue'
  | 'fan'
  | 'balloon'
  | 'magnet'
  | 'portal'
  | 'anvil';

/**
 * A part as the headless physics understands it (geometry + behavior). This is
 * distinct from a user-placed part (see shared/placement.ts) — placed parts are
 * converted into these before simulation.
 *
 * Solid parts (ramp/wall/trampoline/bumper/glue/conveyor) are static bodies.
 * Zone parts (fan/balloon/magnet/portal) apply forces or teleports via math
 * while the marble is inside them — no collision body. The anvil starts static
 * and is released into a dynamic body when the marble passes beneath it.
 */
export type Part =
  // Solid angled boxes.
  | {
      kind: 'ramp' | 'wall' | 'trampoline';
      x: number;
      y: number;
      width: number;
      height: number;
      /** rotation in radians */
      angle: number;
      restitution: number;
    }
  // Solid circle that bounces.
  | {
      kind: 'bumper';
      x: number;
      y: number;
      radius: number;
      restitution: number;
    }
  // Solid box that kills the marble's momentum while it is in contact.
  | {
      kind: 'glue';
      x: number;
      y: number;
      width: number;
      height: number;
      angle: number;
    }
  // Solid box that imparts a surface velocity along its facing direction.
  | {
      kind: 'conveyor';
      x: number;
      y: number;
      width: number;
      height: number;
      angle: number;
      /** tangential force applied while the marble rides the surface */
      surfaceForce: number;
    }
  // Directional force zone (no collision).
  | {
      kind: 'fan';
      x: number;
      y: number;
      width: number;
      height: number;
      angle: number;
      /** force magnitude applied along the facing direction */
      force: number;
    }
  // Upward force zone that expires after contactLimitMs of cumulative contact.
  | {
      kind: 'balloon';
      x: number;
      y: number;
      width: number;
      height: number;
      /** upward force magnitude */
      force: number;
      contactLimitMs: number;
    }
  // Radial attraction zone (no collision).
  | {
      kind: 'magnet';
      x: number;
      y: number;
      radius: number;
      /** pull force magnitude toward the center */
      strength: number;
    }
  // Paired teleport. Entering either endpoint moves the marble to the other.
  | {
      kind: 'portal';
      x: number;
      y: number;
      x2: number;
      y2: number;
      radius: number;
    }
  // Heavy body, held static until the marble passes below, then dropped.
  | {
      kind: 'anvil';
      x: number;
      y: number;
      width: number;
      height: number;
      density: number;
    };

export type Level = {
  spawn: Vec2;
  goal: Vec2;
  parts: Part[];
};

/**
 * How a run ended:
 *  - goal:    marble center entered the goal radius
 *  - floored: marble reached the board floor (fell to the bottom) — a defined fail
 *  - stuck:   marble settled below SETTLE_SPEED somewhere off the floor
 *  - timeout: hit MAX_STEPS still moving
 */
export type SimOutcome = 'goal' | 'floored' | 'stuck' | 'timeout';

export type SimConfig = {
  seed: number;
  /** Optional level override; defaults to the built-in daily level. */
  level?: Level;
};

export type SimResult = {
  seed: number;
  keyframes: Keyframe[];
  outcome: SimOutcome;
  steps: number;
};
