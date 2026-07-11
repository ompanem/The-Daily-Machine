import { describe, expect, it } from 'vitest';
import { LAUNCH_PARTS, PART_CATALOG, isLaunchPart, isPlaceableType } from './catalog';

describe('launch scope', () => {
  it('exposes exactly the five launch parts, in tray order', () => {
    expect(LAUNCH_PARTS).toEqual(['ramp', 'wall', 'trampoline', 'conveyor', 'fan']);
  });

  it('every launch part is a real catalog entry', () => {
    for (const type of LAUNCH_PARTS) {
      expect(PART_CATALOG[type]).toBeDefined();
      expect(PART_CATALOG[type].type).toBe(type);
    }
  });

  it('isLaunchPart accepts launch parts and rejects catalog parts held back', () => {
    for (const type of LAUNCH_PARTS) expect(isLaunchPart(type)).toBe(true);
    for (const type of ['glue', 'balloon', 'magnet', 'portal', 'anvil']) {
      // still valid catalog types (historical/accumulated parts) …
      expect(isPlaceableType(type)).toBe(true);
      // … but not newly placeable at launch.
      expect(isLaunchPart(type)).toBe(false);
    }
  });

  it('rejects unknown types', () => {
    expect(isLaunchPart('banana')).toBe(false);
  });
});
