import { describe, it, expect } from 'vitest';
import { levelBodies, partBodies, worldWalls } from './bodies';
import { buildRunLevel, getLevel } from './levels';
import type { PlacedPart } from '../placement';
import type { Part } from './types';

describe('sim bodies — the overlay/render source of truth', () => {
  it('has four solid outer walls', () => {
    const walls = worldWalls();
    expect(walls).toHaveLength(4);
    expect(walls.every((w) => w.solid)).toBe(true);
  });

  it('Level 1 is a pure empty board — only the four walls, no seed terrain', () => {
    const level = getLevel(1);
    expect(level.seedParts).toEqual([]);
    const bodies = levelBodies(buildRunLevel(level, []));
    // Nothing solid beyond the four world walls.
    expect(bodies.filter((b) => b.solid)).toHaveLength(4);
  });

  it('includes a level with seed scaffolding as SOLID bodies (must be rendered)', () => {
    // Regression guard for "marble bounces off empty space": buildRunLevel feeds
    // seedParts into every sim, so they collide — they must be rendered. Level 2
    // still carries (placeholder) terrain: a ramp at (260,420), 180 wide.
    const level = getLevel(2);
    const bodies = levelBodies(buildRunLevel(level, []));
    const seed = bodies.find((b) => b.shape === 'rect' && b.solid && b.x === 260 && b.y === 420);
    expect(seed).toBeDefined();
    expect(seed).toMatchObject({ shape: 'rect', w: 180, solid: true }); // 180 != catalog ramp 160
  });

  it('renders each placed part as a matching solid body', () => {
    const level = getLevel(1);
    const placed: PlacedPart = {
      id: '1',
      type: 'wall',
      x: 600,
      y: 800,
      rotation: 0.3,
      authorUserId: 'u',
      authorUsername: 'u',
      placedDay: '2026-07-11',
    };
    const bodies = levelBodies(buildRunLevel(level, [placed]));
    const w = bodies.find((b) => b.shape === 'rect' && b.solid && b.x === 600 && b.y === 800);
    expect(w).toMatchObject({ shape: 'rect', angle: 0.3, solid: true });
  });

  it('classifies force zones as NON-solid (no collision, no visual-twin requirement)', () => {
    const fan: Part = { kind: 'fan', x: 100, y: 100, width: 150, height: 190, angle: 0, force: 0.001 };
    const magnet: Part = { kind: 'magnet', x: 200, y: 200, radius: 130, strength: 0.001 };
    expect(partBodies(fan).every((b) => !b.solid)).toBe(true);
    expect(partBodies(magnet).every((b) => !b.solid)).toBe(true);
  });

  it('emits both endpoints for a portal', () => {
    const portal: Part = { kind: 'portal', x: 10, y: 20, x2: 30, y2: 40, radius: 30 };
    const bodies = partBodies(portal);
    expect(bodies).toHaveLength(2);
    expect(bodies.map((b) => b.shape === 'circle' && [b.x, b.y])).toEqual([
      [10, 20],
      [30, 40],
    ]);
  });
});
