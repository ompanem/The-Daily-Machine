import Matter from 'matter-js';
import type { Level, Part, SimConfig, SimResult, Keyframe, SimOutcome } from './types';
import { mulberry32 } from './rng';
import { buildDefaultLevel } from './level';
import {
  FIXED_DELTA_MS,
  GRAVITY_Y,
  WORLD_WIDTH,
  WORLD_HEIGHT,
  MARBLE_RADIUS,
  MARBLE_RESTITUTION,
  MARBLE_FRICTION,
  MARBLE_FRICTION_AIR,
  MAX_STEPS,
  GOAL_RADIUS,
  SETTLE_SPEED,
  SETTLE_STEPS,
} from './constants';

const { Engine, Composite, Bodies, Body } = Matter;

/** Round to 2 decimals so stored/serialized keyframes are compact and stable. */
const round2 = (n: number): number => Math.round(n * 100) / 100;

const WALL_THICKNESS = 60;

function addStaticBox(
  bodies: Matter.Body[],
  x: number,
  y: number,
  w: number,
  h: number,
  angle: number,
  restitution: number
): void {
  bodies.push(
    Bodies.rectangle(x, y, w, h, {
      isStatic: true,
      angle,
      restitution,
      friction: 0.4,
    })
  );
}

function addPart(bodies: Matter.Body[], part: Part): void {
  switch (part.kind) {
    case 'ramp':
    case 'trampoline':
      addStaticBox(bodies, part.x, part.y, part.width, part.height, part.angle, part.restitution);
      break;
    case 'bumper':
      bodies.push(
        Bodies.circle(part.x, part.y, part.radius, {
          isStatic: true,
          restitution: part.restitution,
          friction: 0.02,
        })
      );
      break;
    case 'fan':
      // The fan is a sensor: it never collides, it only marks a force zone.
      bodies.push(
        Bodies.rectangle(part.x, part.y, part.width, part.height, {
          isStatic: true,
          isSensor: true,
        })
      );
      break;
  }
}

/** True when the marble's center is within the fan's rectangular zone. */
function insideFan(part: Extract<Part, { kind: 'fan' }>, x: number, y: number): boolean {
  return (
    x >= part.x - part.width / 2 &&
    x <= part.x + part.width / 2 &&
    y >= part.y - part.height / 2 &&
    y <= part.y + part.height / 2
  );
}

/**
 * Run the headless deterministic simulation and return the recorded
 * trajectory. No Phaser, no DOM, no wall-clock — safe for vitest and for the
 * Devvit server. Same `seed` + same `level` always yields identical output
 * within a given JS engine.
 */
export function simulate(config: SimConfig): SimResult {
  const level: Level = config.level ?? buildDefaultLevel();

  // Our own deterministic, seeded RNG. No Math.random / Date anywhere.
  // matter-js's collision solver and integrator use no randomness, so seeding
  // THIS stream — consumed below for the marble's initial nudge — is what makes
  // the whole trajectory a reproducible function of `seed`.
  const rng = mulberry32(config.seed);

  const engine = Engine.create({
    // Sleeping introduces threshold-dependent state changes; disable it so
    // every step is fully determined by the fixed timestep.
    enableSleeping: false,
  });
  engine.gravity.x = 0;
  engine.gravity.y = GRAVITY_Y;

  const bodies: Matter.Body[] = [];

  // Outer walls keep the marble on the board.
  addStaticBox(bodies, WORLD_WIDTH / 2, -WALL_THICKNESS / 2, WORLD_WIDTH, WALL_THICKNESS, 0, 0.1);
  addStaticBox(
    bodies,
    WORLD_WIDTH / 2,
    WORLD_HEIGHT + WALL_THICKNESS / 2,
    WORLD_WIDTH,
    WALL_THICKNESS,
    0,
    0.1
  );
  addStaticBox(bodies, -WALL_THICKNESS / 2, WORLD_HEIGHT / 2, WALL_THICKNESS, WORLD_HEIGHT, 0, 0.1);
  addStaticBox(
    bodies,
    WORLD_WIDTH + WALL_THICKNESS / 2,
    WORLD_HEIGHT / 2,
    WALL_THICKNESS,
    WORLD_HEIGHT,
    0,
    0.1
  );

  for (const part of level.parts) addPart(bodies, part);

  const marble = Bodies.circle(level.spawn.x, level.spawn.y, MARBLE_RADIUS, {
    restitution: MARBLE_RESTITUTION,
    friction: MARBLE_FRICTION,
    frictionAir: MARBLE_FRICTION_AIR,
  });

  // Seed-dependent initial nudge: makes the trajectory a reproducible function
  // of the seed (same seed => identical, different seed => diverges).
  const jitterVx = (rng() * 2 - 1) * 0.8;
  Body.setVelocity(marble, { x: jitterVx, y: 0 });

  Composite.add(engine.world, [...bodies, marble]);

  const fans = level.parts.filter((p): p is Extract<Part, { kind: 'fan' }> => p.kind === 'fan');

  const keyframes: Keyframe[] = [];
  let outcome: SimOutcome = 'timeout';
  let slowStreak = 0;
  let step = 0;

  for (; step < MAX_STEPS; step++) {
    // Apply fan forces BEFORE integrating this step.
    for (const fan of fans) {
      if (insideFan(fan, marble.position.x, marble.position.y)) {
        Body.applyForce(marble, marble.position, { x: fan.force, y: 0 });
      }
    }

    Engine.update(engine, FIXED_DELTA_MS);

    const t = round2((step + 1) * FIXED_DELTA_MS);
    const x = round2(marble.position.x);
    const y = round2(marble.position.y);
    keyframes.push({ t, x, y });

    // Reached the goal?
    const dx = marble.position.x - level.goal.x;
    const dy = marble.position.y - level.goal.y;
    if (dx * dx + dy * dy <= GOAL_RADIUS * GOAL_RADIUS) {
      outcome = 'goal';
      step++;
      break;
    }

    // Settled / stuck?
    if (marble.speed < SETTLE_SPEED) {
      slowStreak++;
      if (slowStreak >= SETTLE_STEPS) {
        outcome = 'stuck';
        step++;
        break;
      }
    } else {
      slowStreak = 0;
    }
  }

  return { seed: config.seed, keyframes, outcome, steps: step };
}
