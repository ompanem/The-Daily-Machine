/** Shared simulation types (no runtime dependencies). */

export type Vec2 = { x: number; y: number };

/**
 * A single recorded frame of the marble's trajectory.
 * `t` is elapsed simulated milliseconds; `x`/`y` are world coordinates.
 * This is the ONLY thing clients need to replay the official run.
 */
export type Keyframe = { t: number; x: number; y: number };

export type PartKind = 'ramp' | 'bumper' | 'trampoline' | 'fan';

/**
 * A hardcoded machine part. Ramps/trampolines are angled boxes, bumpers are
 * circles, fans are rectangular force zones. All parts are static (they never
 * move under physics); the fan's effect is an explicit lateral force applied
 * to the marble while it is inside the zone.
 */
export type Part =
  | {
      kind: 'ramp' | 'trampoline';
      x: number;
      y: number;
      width: number;
      height: number;
      /** rotation in radians */
      angle: number;
      restitution: number;
    }
  | {
      kind: 'bumper';
      x: number;
      y: number;
      radius: number;
      restitution: number;
    }
  | {
      kind: 'fan';
      x: number;
      y: number;
      width: number;
      height: number;
      /** lateral force (matter-js units) applied while the marble is inside */
      force: number;
    };

export type Level = {
  spawn: Vec2;
  goal: Vec2;
  parts: Part[];
};

export type SimOutcome = 'goal' | 'stuck' | 'timeout';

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
