import { describe, it, expect } from 'vitest';
import { computeBoardFit, goalVisible } from './boardFit';
import { WORLD_WIDTH } from '../../shared/sim/constants';

// The chrome heights the scene passes in (kept in sync with MachineSim consts).
const HUD = 44;
const ACTION = 50;
const INSET = 6;
const CAP = 720;
// Tray height scales with the card size per breakpoint; these are the values the
// scene computes (cardH + 2*8). Phone ~78+16=94, desktop 96*1.16→111+16=127.
const TRAY_PHONE = 94;
const TRAY_DESK = 127;

type Case = { w: number; h: number; tray: number; label: string; edge?: boolean };
const CASES: Case[] = [
  { w: 1400, h: 900, tray: TRAY_DESK, label: 'wide desktop' },
  { w: 1050, h: 950, tray: TRAY_DESK, label: 'desktop window' },
  { w: 700, h: 950, tray: TRAY_DESK, label: 'reddit desktop webview (~700px)' },
  { w: 375, h: 812, tray: TRAY_PHONE, label: 'tall phone', edge: true },
  { w: 390, h: 844, tray: TRAY_PHONE, label: 'tall phone 2', edge: true },
  { w: 375, h: 667, tray: TRAY_PHONE, label: 'short phone' },
];

describe('idle board fit — whole world always visible, nothing clipped', () => {
  for (const c of CASES) {
    it(`${c.label} (${c.w}x${c.h}): goal visible & board within the viewport`, () => {
      const fit = computeBoardFit(c.w, c.h, HUD, ACTION, c.tray, INSET, CAP);
      // The goal (bottom of the world) is on-screen at idle.
      expect(goalVisible(fit)).toBe(true);
      // The whole board fits the available height (no vertical clip).
      const availH = c.h - HUD - ACTION - c.tray;
      expect(fit.boardAreaH).toBeLessThanOrEqual(availH + 0.5);
      // The board fits the viewport width (no horizontal clip) and is centered.
      expect(WORLD_WIDTH * fit.scale).toBeLessThanOrEqual(c.w + 0.5);
      expect(fit.insetX).toBeGreaterThanOrEqual(0);
    });
  }

  it('tall phones stay edge-to-edge (playfield spans the viewport width)', () => {
    for (const c of CASES.filter((x) => x.edge)) {
      const fit = computeBoardFit(c.w, c.h, HUD, ACTION, c.tray, INSET, CAP);
      expect(fit.insetX).toBeLessThanOrEqual(INSET / 2 + 0.5); // flush minus the tiny inset
    }
  });

  it('the ~700px desktop webview no longer crops the goal (the regression)', () => {
    const fit = computeBoardFit(700, 950, HUD, ACTION, TRAY_DESK, INSET, CAP);
    expect(goalVisible(fit)).toBe(true);
  });
});
