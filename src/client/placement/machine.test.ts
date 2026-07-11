import { describe, it, expect } from 'vitest';
import { PlacementMachine } from './machine';
import { PART_CATALOG, type PlaceablePartType } from '../../shared/catalog';

function machine() {
  return new PlacementMachine<PlaceablePartType>({
    isRotatable: (t) => PART_CATALOG[t].rotatable,
    isPortal: (t) => t === 'portal',
  });
}

describe('PlacementMachine — drag-and-drop transitions', () => {
  it('card tap selects into locked at the given spot', () => {
    const m = machine();
    m.select('ramp', 100, 200, false);
    expect(m.state).toBe('locked');
    expect([m.ghost?.x, m.ghost?.y]).toEqual([100, 200]);
  });

  it('card drag selects straight into following', () => {
    const m = machine();
    m.select('ramp', 0, 0, true);
    expect(m.state).toBe('following');
  });

  it('follows during drag and locks on release', () => {
    const m = machine();
    m.select('ramp', 0, 0, true); // following
    expect(m.drag(50, 60)).toBe(true);
    expect([m.ghost?.x, m.ghost?.y]).toEqual([50, 60]);
    m.release();
    expect(m.state).toBe('locked');
    expect(m.drag(999, 999)).toBe(false); // locked: drag ignored
    expect([m.ghost?.x, m.ghost?.y]).toEqual([50, 60]);
  });

  it('grab re-enters following and can be dragged and re-locked repeatedly', () => {
    const m = machine();
    m.select('wall', 10, 10, false); // locked
    expect(m.grab()).toBe(true);
    expect(m.state).toBe('following');
    m.drag(20, 20);
    m.release();
    expect(m.state).toBe('locked');
    expect([m.ghost?.x, m.ghost?.y]).toEqual([20, 20]);

    // grab again
    expect(m.grab()).toBe(true);
    m.drag(30, 40);
    m.release();
    expect([m.ghost?.x, m.ghost?.y]).toEqual([30, 40]);
  });

  it('grab only works from locked', () => {
    const m = machine();
    m.select('ramp', 0, 0, true); // following
    expect(m.grab()).toBe(false);
  });
});

describe('PlacementMachine — rotate/nudge work in every selected state', () => {
  it('rotates a locked ghost', () => {
    const m = machine();
    m.select('ramp', 0, 0, false); // locked
    const before = m.ghost!.rotation;
    expect(m.rotate(Math.PI / 12)).toBe(true);
    expect(m.ghost!.rotation).toBeCloseTo(before + Math.PI / 12);
  });

  it('rotates a following ghost', () => {
    const m = machine();
    m.select('ramp', 0, 0, true); // following
    expect(m.rotate(0.5)).toBe(true);
    expect(m.ghost!.rotation).toBeCloseTo(0.5);
  });

  it('setRotation sets an absolute angle on rotatable parts, in any selected state', () => {
    const m = machine();
    m.select('ramp', 0, 0, false); // locked
    expect(m.setRotation(1.2)).toBe(true);
    expect(m.ghost!.rotation).toBeCloseTo(1.2);
    m.grab(); // following
    expect(m.setRotation(-0.7)).toBe(true);
    expect(m.ghost!.rotation).toBeCloseTo(-0.7);
  });

  it('setRotation no-ops on fixed parts', () => {
    const m = machine();
    m.select('magnet', 0, 0, false);
    expect(m.setRotation(1)).toBe(false);
    expect(m.ghost!.rotation).toBe(0);
  });

  it('nudges a locked ghost', () => {
    const m = machine();
    m.select('ramp', 0, 0, false);
    expect(m.nudge(4, -4)).toBe(true);
    expect([m.ghost!.x, m.ghost!.y]).toEqual([4, -4]);
  });

  it('does not rotate fixed parts (magnet/anvil/portal) but still nudges them', () => {
    for (const type of ['magnet', 'anvil', 'portal'] as PlaceablePartType[]) {
      const m = machine();
      m.select(type, 0, 0, false);
      expect(m.rotate(1)).toBe(false);
      expect(m.ghost!.rotation).toBe(0);
      expect(m.nudge(4, 0)).toBe(true);
    }
  });
});

describe('PlacementMachine — portal two-endpoint placement via drags', () => {
  it('entry drag/release advances to exit; second drag/release completes it', () => {
    const m = machine();
    m.select('portal', 0, 0, true); // following, entry
    expect(m.ghost!.portalStage).toBe('entry');
    m.drag(100, 100);
    m.release(); // entry placed -> exit stage, locked
    expect(m.ghost!.portalStage).toBe('exit');
    expect(m.state).toBe('locked');
    expect([m.ghost!.x, m.ghost!.y]).toEqual([100, 100]);
    expect(m.isPortalComplete()).toBe(false);

    m.grab(); // grab to place the exit
    m.drag(300, 400); // moves the EXIT endpoint
    expect([m.ghost!.x2, m.ghost!.y2]).toEqual([300, 400]);
    m.release();
    expect(m.state).toBe('locked');
    expect(m.isPortalComplete()).toBe(true);
    expect([m.ghost!.x, m.ghost!.y]).toEqual([100, 100]); // entry untouched
  });

  it('nudge after portal exit moves the exit endpoint only', () => {
    const m = machine();
    m.select('portal', 0, 0, true);
    m.drag(100, 100);
    m.release(); // exit stage
    m.grab();
    m.drag(300, 300);
    m.release();
    m.nudge(4, 4);
    expect([m.ghost!.x2, m.ghost!.y2]).toEqual([304, 304]);
    expect([m.ghost!.x, m.ghost!.y]).toEqual([100, 100]);
  });
});

describe('PlacementMachine — cancel', () => {
  it('returns to idle and clears the ghost', () => {
    const m = machine();
    m.select('ramp', 5, 5, false);
    m.cancel();
    expect(m.state).toBe('idle');
    expect(m.selected).toBe(false);
    expect(m.ghost).toBeNull();
    expect(m.grab()).toBe(false);
    expect(m.rotate(1)).toBe(false);
  });
});
