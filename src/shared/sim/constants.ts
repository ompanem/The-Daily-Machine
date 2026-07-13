/**
 * Simulation constants — the single source of truth shared by the client
 * (Phaser scene, local test-runs) and the server (official daily run).
 *
 * Determinism depends on every runner using EXACTLY these numbers, so they
 * live in src/shared per the project rules. Do not fork or override them
 * per-platform.
 */

/**
 * Fixed physics timestep in milliseconds (~16.66ms == 60Hz).
 *
 * The simulation is ALWAYS advanced by this exact delta. The engine is never
 * driven by real frame delta-time. Live renderers accumulate real elapsed
 * time and drain it in whole FIXED_DELTA_MS chunks (see the Phaser scene),
 * but the physics itself only ever sees this constant.
 */
export const FIXED_DELTA_MS = 1000 / 60;

/** Downward gravity (matter-js units). */
export const GRAVITY_Y = 1;

/** Playfield bounds (world units). Portrait/tall for a mobile-first board. */
export const WORLD_WIDTH = 1024;
export const WORLD_HEIGHT = 1600;

/** Thickness of the static outer walls that contain the marble. */
export const WALL_THICKNESS = 60;

/** Marble physical properties. */
export const MARBLE_RADIUS = 16;
export const MARBLE_RESTITUTION = 0.35;
export const MARBLE_FRICTION = 0.02;
export const MARBLE_FRICTION_AIR = 0.001;

/** Where the marble is released each run. */
export const SPAWN = { x: 120, y: 80 } as const;

/**
 * Target area; the run "succeeds" when the marble's center enters this radius.
 * The goal is a NON-PHYSICAL success check (not a body — see simulate/levelBodies),
 * so its position affects only the win/distance metric, never a trajectory. It
 * sits at y=1100 (not the world floor at 1600) so the whole spawn→goal play area
 * fits a short mobile slot at FULL WIDTH with the goal visible — no crop. The
 * 1100→1600 band below is the failure runway (a missed marble floors at ~1584,
 * shown via the follow-cam during a run, never needed at idle).
 */
export const GOAL = { x: 880, y: 1100 } as const;
export const GOAL_RADIUS = 44;

/** Hard cap on simulated steps (~20s at 60Hz) so a run always terminates. */
export const MAX_STEPS = Math.round(20000 / FIXED_DELTA_MS);

/** A run ends early once the marble stays slower than this for SETTLE_STEPS. */
export const SETTLE_SPEED = 0.05;
export const SETTLE_STEPS = 90;

/**
 * The seed used for the official daily run. In production this would be
 * derived from the UTC date; here it is a fixed constant so the "official"
 * trajectory is stable and reproducible.
 */
export const DEFAULT_SEED = 20260708;
