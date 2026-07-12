/**
 * Geometric outlines of every physics body a Level produces — the SAME geometry
 * simulate.ts/buildLevel feeds to matter-js, but as plain shapes (no engine).
 *
 * Two consumers rely on this being an exact mirror of the sim:
 *  - the client's dev physics-ghost overlay (draw every body over the board so a
 *    physics/visual mismatch is visible on sight)
 *  - a guard test (every SOLID body must line up with what the marble hits)
 *
 * `solid` bodies collide with the marble (they cause bounces and MUST have a
 * visual twin); non-solid bodies are force/teleport zones (no collision).
 */
import type { Level, Part } from './types';
import { WORLD_WIDTH, WORLD_HEIGHT, WALL_THICKNESS } from './constants';

export type SimBody =
  | { shape: 'rect'; x: number; y: number; w: number; h: number; angle: number; solid: boolean; label: string }
  | { shape: 'circle'; x: number; y: number; r: number; solid: boolean; label: string };

/** The four static outer walls that contain the marble (mirrors buildLevel). */
export function worldWalls(): SimBody[] {
  const T = WALL_THICKNESS;
  const rect = (x: number, y: number, w: number, h: number, label: string): SimBody => ({
    shape: 'rect',
    x,
    y,
    w,
    h,
    angle: 0,
    solid: true,
    label,
  });
  return [
    rect(WORLD_WIDTH / 2, -T / 2, WORLD_WIDTH, T, 'wall:top'),
    rect(WORLD_WIDTH / 2, WORLD_HEIGHT + T / 2, WORLD_WIDTH, T, 'wall:bottom'),
    rect(-T / 2, WORLD_HEIGHT / 2, T, WORLD_HEIGHT, 'wall:left'),
    rect(WORLD_WIDTH + T / 2, WORLD_HEIGHT / 2, T, WORLD_HEIGHT, 'wall:right'),
  ];
}

/** The collision/zone body/bodies a single sim Part contributes. */
export function partBodies(part: Part): SimBody[] {
  switch (part.kind) {
    case 'ramp':
    case 'wall':
    case 'trampoline':
    case 'glue':
    case 'conveyor':
      return [{ shape: 'rect', x: part.x, y: part.y, w: part.width, h: part.height, angle: part.angle, solid: true, label: part.kind }];
    case 'anvil':
      // Static box (angle 0) until released; its collision outline is axis-aligned.
      return [{ shape: 'rect', x: part.x, y: part.y, w: part.width, h: part.height, angle: 0, solid: true, label: 'anvil' }];
    case 'bumper':
      return [{ shape: 'circle', x: part.x, y: part.y, r: part.radius, solid: true, label: 'bumper' }];
    case 'fan':
      // Axis-aligned force zone (rotation only affects force direction, not the zone).
      return [{ shape: 'rect', x: part.x, y: part.y, w: part.width, h: part.height, angle: 0, solid: false, label: 'fan:zone' }];
    case 'balloon':
      return [{ shape: 'rect', x: part.x, y: part.y, w: part.width, h: part.height, angle: 0, solid: false, label: 'balloon:zone' }];
    case 'magnet':
      return [{ shape: 'circle', x: part.x, y: part.y, r: part.radius, solid: false, label: 'magnet:zone' }];
    case 'portal':
      return [
        { shape: 'circle', x: part.x, y: part.y, r: part.radius, solid: false, label: 'portal:a' },
        { shape: 'circle', x: part.x2, y: part.y2, r: part.radius, solid: false, label: 'portal:b' },
      ];
  }
}

/** Every physics body in a level: outer walls + each part's body/zone(s). */
export function levelBodies(level: Level): SimBody[] {
  return [...worldWalls(), ...level.parts.flatMap(partBodies)];
}
