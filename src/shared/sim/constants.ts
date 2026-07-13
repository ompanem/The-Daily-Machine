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

/**
 * Playfield bounds (world units). Portrait-ish for a mobile-first board. The
 * height ends ~66u below the goal basket (GOAL.y + GOAL_RADIUS = 1094) — just
 * enough failure runway for a missed marble to floor visibly below the goal,
 * with no dead strip. Walls, grid, floor, placement bounds and the board fit all
 * DERIVE from these constants — nothing hardcodes the extent.
 */
export const WORLD_WIDTH = 1024;
export const WORLD_HEIGHT = 1160;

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
 * NON-PHYSICAL success check (not a body — see simulate/levelBodies), so its
 * position affects only the win/distance metric, never a trajectory. Sits at
 * y=1050, near the bottom of the 1160-tall world, so the whole spawn→goal play
 * area fits a short mobile slot at FULL WIDTH with the goal visible. The marble
 * enters the zone on the way down (goal), or misses and floors ~50u below the
 * basket bottom (a "so close" rest, seen via the follow-cam during a run).
 */
export const GOAL = { x: 880, y: 1050 } as const;
export const GOAL_RADIUS = 44;

/**
 * World units BELOW the goal center that the idle fit keeps on-screen, so the
 * WHOLE goal — basket rim (GOAL_RADIUS=44) plus its glow halo (~GOAL_RADIUS*1.5)
 * and a few px of breathing room — is fully visible, not just the center point.
 * (The desktop fit binds on this, not on GOAL.y.) Kept ≤ ~83 so the shortest
 * real mobile slot (375x596, whole world ≈ y0..1133 shown) still renders it at
 * full width without triggering a crop. Non-physical: render/fit only.
 */
export const GOAL_VIS_CLEARANCE = 72;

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
