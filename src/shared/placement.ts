import type { PlaceablePartType } from './catalog';
import type { Part } from './sim/types';

/**
 * A user-placed part as stored in Redis. This is the economy/ownership record;
 * it is converted to one or more physics `Part`s (see sim/types) before running
 * the simulation.
 *
 * `x2`/`y2` are only present for portals (the exit endpoint).
 */
export type PlacedPart = {
  id: string;
  type: PlaceablePartType;
  x: number;
  y: number;
  /** rotation in radians */
  rotation: number;
  authorUserId: string;
  authorUsername: string;
  /** UTC day the part was placed, YYYY-MM-DD */
  placedDay: string;
  x2?: number;
  y2?: number;
};

/**
 * Physics tuning for each placeable type. Force-field sizes here may exceed the
 * catalog device size (a small fan pushes a larger volume of air, etc.).
 */
const SIM_PARAMS = {
  ramp: { restitution: 0.2 },
  wall: { restitution: 0.0 },
  trampoline: { restitution: 1.6 },
  conveyor: { width: 170, height: 18, surfaceForce: 0.0016 },
  glue: { width: 90, height: 90 },
  fan: { width: 150, height: 190, force: 0.0012 },
  balloon: { width: 120, height: 150, force: 0.0006, contactLimitMs: 3000 },
  magnet: { radius: 130, strength: 0.0014 },
  portal: { radius: 30 },
  anvil: { width: 64, height: 84, density: 0.05 },
} as const;

/** Convert one placed part into the physics part(s) the simulation consumes. */
export function placedToSimPart(p: PlacedPart): Part {
  switch (p.type) {
    case 'ramp':
      return { kind: 'ramp', x: p.x, y: p.y, width: 160, height: 18, angle: p.rotation, restitution: SIM_PARAMS.ramp.restitution };
    case 'wall':
      return { kind: 'wall', x: p.x, y: p.y, width: 20, height: 140, angle: p.rotation, restitution: SIM_PARAMS.wall.restitution };
    case 'trampoline':
      return { kind: 'trampoline', x: p.x, y: p.y, width: 150, height: 22, angle: p.rotation, restitution: SIM_PARAMS.trampoline.restitution };
    case 'conveyor':
      return { kind: 'conveyor', x: p.x, y: p.y, width: SIM_PARAMS.conveyor.width, height: SIM_PARAMS.conveyor.height, angle: p.rotation, surfaceForce: SIM_PARAMS.conveyor.surfaceForce };
    case 'glue':
      return { kind: 'glue', x: p.x, y: p.y, width: SIM_PARAMS.glue.width, height: SIM_PARAMS.glue.height, angle: p.rotation };
    case 'fan':
      return { kind: 'fan', x: p.x, y: p.y, width: SIM_PARAMS.fan.width, height: SIM_PARAMS.fan.height, angle: p.rotation, force: SIM_PARAMS.fan.force };
    case 'balloon':
      return { kind: 'balloon', x: p.x, y: p.y, width: SIM_PARAMS.balloon.width, height: SIM_PARAMS.balloon.height, force: SIM_PARAMS.balloon.force, contactLimitMs: SIM_PARAMS.balloon.contactLimitMs };
    case 'magnet':
      return { kind: 'magnet', x: p.x, y: p.y, radius: SIM_PARAMS.magnet.radius, strength: SIM_PARAMS.magnet.strength };
    case 'portal':
      return { kind: 'portal', x: p.x, y: p.y, x2: p.x2 ?? p.x, y2: p.y2 ?? p.y, radius: SIM_PARAMS.portal.radius };
    case 'anvil':
      return { kind: 'anvil', x: p.x, y: p.y, width: SIM_PARAMS.anvil.width, height: SIM_PARAMS.anvil.height, density: SIM_PARAMS.anvil.density };
  }
}

export function placedToSimParts(parts: PlacedPart[]): Part[] {
  return parts.map(placedToSimPart);
}
