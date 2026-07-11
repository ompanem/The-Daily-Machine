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

/** Steps a portal is disabled after firing, so the marble can leave the exit. */
const PORTAL_COOLDOWN_STEPS = 18;

function addStaticBox(
  bodies: Matter.Body[],
  x: number,
  y: number,
  w: number,
  h: number,
  angle: number,
  restitution: number,
  friction = 0.4
): Matter.Body {
  const body = Bodies.rectangle(x, y, w, h, { isStatic: true, angle, restitution, friction });
  bodies.push(body);
  return body;
}

/** Axis-aligned zone test (rotation is ignored for zone membership). */
function inBox(cx: number, cy: number, w: number, h: number, px: number, py: number): boolean {
  return px >= cx - w / 2 && px <= cx + w / 2 && py >= cy - h / 2 && py <= cy + h / 2;
}

function within(cx: number, cy: number, r: number, px: number, py: number): boolean {
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}

/** Per-part mutable runtime state used by the step loop (kept deterministic). */
type Runtime =
  | { part: Extract<Part, { kind: 'fan' }>; kind: 'fan' }
  | { part: Extract<Part, { kind: 'magnet' }>; kind: 'magnet' }
  | { part: Extract<Part, { kind: 'glue' }>; kind: 'glue' }
  | { part: Extract<Part, { kind: 'conveyor' }>; kind: 'conveyor' }
  | { part: Extract<Part, { kind: 'balloon' }>; kind: 'balloon'; contactMs: number }
  | { part: Extract<Part, { kind: 'portal' }>; kind: 'portal'; cooldown: number }
  | { part: Extract<Part, { kind: 'anvil' }>; kind: 'anvil'; body: Matter.Body; released: boolean };

function buildLevel(engine: Matter.Engine, level: Level): { marble: Matter.Body; runtimes: Runtime[] } {
  const bodies: Matter.Body[] = [];
  const runtimes: Runtime[] = [];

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

  for (const part of level.parts) {
    switch (part.kind) {
      case 'ramp':
      case 'wall':
      case 'trampoline':
        addStaticBox(bodies, part.x, part.y, part.width, part.height, part.angle, part.restitution);
        break;
      case 'glue':
        addStaticBox(bodies, part.x, part.y, part.width, part.height, part.angle, 0, 1);
        runtimes.push({ kind: 'glue', part });
        break;
      case 'conveyor':
        addStaticBox(bodies, part.x, part.y, part.width, part.height, part.angle, 0, 0.02);
        runtimes.push({ kind: 'conveyor', part });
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
        runtimes.push({ kind: 'fan', part });
        break;
      case 'magnet':
        runtimes.push({ kind: 'magnet', part });
        break;
      case 'balloon':
        runtimes.push({ kind: 'balloon', part, contactMs: 0 });
        break;
      case 'portal':
        runtimes.push({ kind: 'portal', part, cooldown: 0 });
        break;
      case 'anvil': {
        const body = Bodies.rectangle(part.x, part.y, part.width, part.height, {
          isStatic: true,
          density: part.density,
          friction: 0.6,
        });
        bodies.push(body);
        runtimes.push({ kind: 'anvil', part, body, released: false });
        break;
      }
    }
  }

  const marble = Bodies.circle(level.spawn.x, level.spawn.y, MARBLE_RADIUS, {
    restitution: MARBLE_RESTITUTION,
    friction: MARBLE_FRICTION,
    frictionAir: MARBLE_FRICTION_AIR,
  });

  Composite.add(engine.world, [...bodies, marble]);
  return { marble, runtimes };
}

/** Apply every zone/stateful part's effect for this step, before integration. */
function applyRuntimes(runtimes: Runtime[], marble: Matter.Body): void {
  const mx = marble.position.x;
  const my = marble.position.y;

  for (const rt of runtimes) {
    switch (rt.kind) {
      case 'fan': {
        const p = rt.part;
        if (inBox(p.x, p.y, p.width, p.height, mx, my)) {
          Body.applyForce(marble, marble.position, {
            x: Math.cos(p.angle) * p.force,
            y: Math.sin(p.angle) * p.force,
          });
        }
        break;
      }
      case 'balloon': {
        const p = rt.part;
        if (rt.contactMs < p.contactLimitMs && inBox(p.x, p.y, p.width, p.height, mx, my)) {
          Body.applyForce(marble, marble.position, { x: 0, y: -p.force });
          rt.contactMs += FIXED_DELTA_MS;
        }
        break;
      }
      case 'magnet': {
        const p = rt.part;
        if (within(p.x, p.y, p.radius, mx, my)) {
          const dx = p.x - mx;
          const dy = p.y - my;
          const dist = Math.sqrt(dx * dx + dy * dy) || 1;
          Body.applyForce(marble, marble.position, {
            x: (dx / dist) * p.strength,
            y: (dy / dist) * p.strength,
          });
        }
        break;
      }
      case 'glue': {
        const p = rt.part;
        // Slightly expanded zone so the marble sticks on contact with the pad.
        if (inBox(p.x, p.y, p.width + MARBLE_RADIUS, p.height + MARBLE_RADIUS, mx, my)) {
          Body.setVelocity(marble, { x: 0, y: 0 });
          Body.setAngularVelocity(marble, 0);
        }
        break;
      }
      case 'conveyor': {
        const p = rt.part;
        if (inBox(p.x, p.y, p.width + MARBLE_RADIUS, p.height + MARBLE_RADIUS * 2, mx, my)) {
          Body.applyForce(marble, marble.position, {
            x: Math.cos(p.angle) * p.surfaceForce,
            y: Math.sin(p.angle) * p.surfaceForce,
          });
        }
        break;
      }
      case 'portal': {
        const p = rt.part;
        if (rt.cooldown > 0) {
          rt.cooldown -= 1;
          break;
        }
        if (within(p.x, p.y, p.radius, mx, my)) {
          Body.setPosition(marble, { x: p.x2, y: p.y2 });
          rt.cooldown = PORTAL_COOLDOWN_STEPS;
        } else if (within(p.x2, p.y2, p.radius, mx, my)) {
          Body.setPosition(marble, { x: p.x, y: p.y });
          rt.cooldown = PORTAL_COOLDOWN_STEPS;
        }
        break;
      }
      case 'anvil': {
        const p = rt.part;
        // Release once the marble has passed below the anvil's horizontal span.
        if (!rt.released && my > p.y && mx > p.x - p.width / 2 && mx < p.x + p.width / 2) {
          Body.setStatic(rt.body, false);
          rt.released = true;
        }
        break;
      }
    }
  }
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

  const { marble, runtimes } = buildLevel(engine, level);

  // Seed-dependent initial nudge: makes the trajectory a reproducible function
  // of the seed (same seed => identical, different seed => diverges).
  const jitterVx = (rng() * 2 - 1) * 0.8;
  Body.setVelocity(marble, { x: jitterVx, y: 0 });

  const keyframes: Keyframe[] = [];
  let outcome: SimOutcome = 'timeout';
  let slowStreak = 0;
  let step = 0;

  for (; step < MAX_STEPS; step++) {
    applyRuntimes(runtimes, marble);

    Engine.update(engine, FIXED_DELTA_MS);

    // Containment: the outer walls + ceiling normally bounce the marble, but an
    // extreme force could tunnel it through in a single step. Clamp the marble's
    // centre into the play area on the left/right/top so escaping is impossible
    // (the floor is handled as the 'floored' outcome below). Deterministic — the
    // same inputs always clamp identically — so this doesn't affect determinism.
    if (marble.position.x < MARBLE_RADIUS) {
      Body.setPosition(marble, { x: MARBLE_RADIUS, y: marble.position.y });
    } else if (marble.position.x > WORLD_WIDTH - MARBLE_RADIUS) {
      Body.setPosition(marble, { x: WORLD_WIDTH - MARBLE_RADIUS, y: marble.position.y });
    }
    if (marble.position.y < MARBLE_RADIUS) {
      Body.setPosition(marble, { x: marble.position.x, y: MARBLE_RADIUS });
    } else if (marble.position.y > WORLD_HEIGHT - MARBLE_RADIUS) {
      Body.setPosition(marble, { x: marble.position.x, y: WORLD_HEIGHT - MARBLE_RADIUS });
    }

    const t = round2((step + 1) * FIXED_DELTA_MS);
    const x = round2(marble.position.x);
    const y = round2(marble.position.y);
    keyframes.push({ t, x, y });

    // Reached the goal? (checked before the floor so a goal sitting near the
    // bottom still counts as a win rather than a floor-out.)
    const dx = marble.position.x - level.goal.x;
    const dy = marble.position.y - level.goal.y;
    if (dx * dx + dy * dy <= GOAL_RADIUS * GOAL_RADIUS) {
      outcome = 'goal';
      step++;
      break;
    }

    // Reached the board floor? Defined fail outcome — the marble fell to the
    // bottom. (Side walls and the ceiling are solid and simply contain the
    // marble; only the floor ends the run.)
    if (marble.position.y + MARBLE_RADIUS >= WORLD_HEIGHT) {
      outcome = 'floored';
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
