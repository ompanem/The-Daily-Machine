import { describe, it, expect } from 'vitest';
import { computeBoardFit, goalVisible } from './boardFit';
import { WORLD_WIDTH } from '../../shared/sim/constants';

// The chrome heights the scene passes in (kept in sync with MachineSim consts).
const HUD = 44;
const ACTION = 50;
const INSET = 6;
const CAP = 720;
const PHONE = 500; // width <= PHONE => mobile fill-to-width

// Tray height scales with the card size per breakpoint — mirror the scene's
// computeTrayMetrics so each case uses the real reserved height for its width.
function trayHeightForWidth(width: number): number {
  const cardW = Math.min(Math.max(Math.floor((width - 6) / 5) - 6, 64), 96);
  return Math.round(cardW * 1.16) + 8 * 2;
}
const th = trayHeightForWidth;
const fit = (w: number, h: number) => computeBoardFit(w, h, HUD, ACTION, th(w), INSET, CAP, PHONE);

describe('board fit — mobile fills width, desktop shows the whole board', () => {
  // DESKTOP (width > PHONE): the whole board is visible (goal on-screen), centered.
  const DESKTOP: Array<[number, number, string]> = [
    [1400, 900, 'wide desktop'],
    [1050, 950, 'desktop window'],
    [700, 950, 'reddit desktop webview (~700px)'],
  ];
  for (const [w, h, label] of DESKTOP) {
    it(`desktop ${label} (${w}x${h}): whole board, goal on-screen, centered`, () => {
      const f = fit(w, h);
      expect(goalVisible(f)).toBe(true);
      const availH = h - HUD - ACTION - th(w);
      expect(f.boardAreaH).toBeLessThanOrEqual(availH + 0.5);
      expect(WORLD_WIDTH * f.scale).toBeLessThanOrEqual(w + 0.5);
      const rightGutter = w - (f.insetX + WORLD_WIDTH * f.scale);
      expect(f.insetX).toBeCloseTo(rightGutter, 6); // centered
    });
  }

  // MOBILE (width <= PHONE): ALWAYS edge-to-edge; goal on-screen only when the
  // slot is tall enough (short slots put the goal below the fold — by design).
  const PHONES: Array<[number, number, boolean, string]> = [
    [375, 812, true, 'tall phone'],
    [390, 844, true, 'tall phone 2'],
    [390, 760, true, 'taller phone slot (goal still fits)'],
    [375, 667, false, 'short phone'],
    [390, 620, false, 'reported phone webview (short iframe slot)'],
  ];
  for (const [w, h, goalFits, label] of PHONES) {
    it(`mobile ${label} (${w}x${h}): edge-to-edge, goal ${goalFits ? 'visible' : 'below fold'}`, () => {
      const f = fit(w, h);
      expect(f.insetX).toBeLessThanOrEqual(INSET / 2 + 0.5); // frame flush at both edges
      expect(WORLD_WIDTH * f.scale).toBeCloseTo(w - INSET, 0); // fills the width
      expect(goalVisible(f)).toBe(goalFits);
    });
  }

  it('the desktop webview (700px) does NOT fall into the mobile fill path', () => {
    // Regression guard: the phone split is well below the desktop webview width,
    // so 700px stays whole-board (goal visible), never edge-to-edge-with-crop.
    const f = fit(700, 950);
    expect(f.insetX).toBeGreaterThan(INSET); // gutters => desktop path
    expect(goalVisible(f)).toBe(true);
  });

  it('the reported phone (390x620) is now edge-to-edge, goal below the fold', () => {
    const f = fit(390, 620);
    expect(f.insetX).toBeLessThanOrEqual(INSET / 2 + 0.5);
    expect(goalVisible(f)).toBe(false); // scene shows the crop hint + reveal pan
  });
});
