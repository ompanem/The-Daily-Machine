import { describe, it, expect } from 'vitest';
import { PlacementMachine } from './machine';
import { PART_CATALOG, type PlaceablePartType } from '../../shared/catalog';

function machine() {
  return new PlacementMachine<PlaceablePartType>({
    isRotatable: (t) => PART_CATALOG[t].rotatable,
    isPortal: (t) => t === 'portal',
  });
}

describe('PlacementMachine — selection & follow', () => {
  it('mouse selection starts in following (hover-follow)', () => {
    const m = machine();
    m.select('ramp', 100, 100, false);
    expect(m.state).toBe('following');
    expect(m.selected).toBe(true);
  });

  it('touch selection starts locked (dead-zone, no jump to stray touch)', () => {
    const m = machine();
    m.select('ramp', 100, 100, true);
    expect(m.state).toBe('locked');
  });

  it('move repositions while following but is ignored once locked', () => {
    const m = machine();
    m.select('ramp', 0, 0, false); // following
    expect(m.move(50, 60)).toBe(true);
    expect([m.ghost?.x, m.ghost?.y]).toEqual([50, 60]);

    m.drop(200, 200, false); // mouse drop -> locked
    expect(m.state).toBe('locked');
    expect(m.move(999, 999)).toBe(false); // ignored
    expect([m.ghost?.x, m.ghost?.y]).toEqual([200, 200]);
  });

  it('mouse drop locks, touch drop keeps following', () => {
    const mouse = machine();
    mouse.select('wall', 0, 0, false);
    expect(mouse.drop(10, 10, false)).toBe('lock');
    expect(mouse.state).toBe('locked');

    const touch = machine();
    touch.select('wall', 0, 0, true);
    expect(touch.drop(10, 10, true)).toBe('follow');
    expect(touch.state).toBe('following');
  });
});

describe('PlacementMachine — rotate/nudge work in EVERY selected state (the bug)', () => {
  it('rotates a locked ghost (regression: dead after drop)', () => {
    const m = machine();
    m.select('ramp', 0, 0, false);
    m.drop(100, 100, false); // -> locked
    expect(m.state).toBe('locked');
    const before = m.ghost!.rotation;
    expect(m.rotate(Math.PI / 12)).toBe(true);
    expect(m.ghost!.rotation).toBeCloseTo(before + Math.PI / 12);
  });

  it('rotates a following ghost too', () => {
    const m = machine();
    m.select('ramp', 0, 0, false); // following
    expect(m.rotate(0.5)).toBe(true);
    expect(m.ghost!.rotation).toBeCloseTo(0.5);
  });

  it('nudges a locked ghost', () => {
    const m = machine();
    m.select('ramp', 0, 0, false);
    m.drop(100, 100, false); // locked
    expect(m.nudge(4, -4)).toBe(true);
    expect([m.ghost!.x, m.ghost!.y]).toEqual([104, 96]);
  });

  it('does not rotate fixed parts (magnet/anvil/portal), but still nudges them', () => {
    for (const type of ['magnet', 'anvil', 'portal'] as PlaceablePartType[]) {
      const m = machine();
      m.select(type, 0, 0, false);
      expect(m.rotate(1)).toBe(false);
      expect(m.ghost!.rotation).toBe(0);
      expect(m.nudge(4, 0)).toBe(true);
    }
  });
});

describe('PlacementMachine — portal two-stage placement', () => {
  it('mouse: entry drop advances to exit (still following), second drop locks', () => {
    const m = machine();
    m.select('portal', 0, 0, false);
    expect(m.ghost!.portalStage).toBe('entry');

    expect(m.drop(100, 100, false)).toBe('follow'); // entry placed -> exit
    expect(m.ghost!.portalStage).toBe('exit');
    expect(m.state).toBe('following');
    expect([m.ghost!.x, m.ghost!.y]).toEqual([100, 100]);

    m.move(300, 400); // moves the EXIT endpoint
    expect([m.ghost!.x2, m.ghost!.y2]).toEqual([300, 400]);

    expect(m.drop(320, 420, false)).toBe('lock'); // exit placed -> locked
    expect(m.state).toBe('locked');
    expect([m.ghost!.x2, m.ghost!.y2]).toEqual([320, 420]);
    expect(m.isPortalComplete()).toBe(true);
  });

  it('nudge after portal exit moves the exit endpoint', () => {
    const m = machine();
    m.select('portal', 0, 0, false);
    m.drop(100, 100, false); // -> exit stage
    m.drop(300, 300, false); // exit at 300,300, locked
    m.nudge(4, 4);
    expect([m.ghost!.x2, m.ghost!.y2]).toEqual([304, 304]);
    expect([m.ghost!.x, m.ghost!.y]).toEqual([100, 100]); // entry untouched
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
    expect(m.move(1, 1)).toBe(false);
    expect(m.rotate(1)).toBe(false);
  });
});
