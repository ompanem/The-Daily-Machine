import { describe, it, expect } from 'vitest';
import { computeBoardFit, goalVisible } from './boardFit';
import { WORLD_WIDTH, GOAL, GOAL_RADIUS } from '../../shared/sim/constants';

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
    [724, 596, 'wide-short desktop preview'],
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

  // MOBILE (width <= PHONE): ALWAYS edge-to-edge. With the goal at y=1050 the
  // whole spawn→goal area fits full-width on real phone slots (incl. the reported
  // 375x596 / 390x620); only an EXTREME-short slot still drops the goal below the
  // fold (then the scene shows the crop hint + reveal pan).
  const PHONES: Array<[number, number, boolean, string]> = [
    [375, 812, true, 'tall phone'],
    [390, 844, true, 'tall phone 2'],
    [390, 760, true, 'taller phone slot'],
    [375, 667, true, 'short phone (goal now fits)'],
    [375, 596, true, 'reported slot 375x596 (goal now fits)'],
    [390, 620, true, 'reported phone webview (goal now fits)'],
    [375, 560, false, 'extreme-short slot (goal below fold → crop hint)'],
  ];
  for (const [w, h, goalFits, label] of PHONES) {
    it(`mobile ${label} (${w}x${h}): edge-to-edge, goal ${goalFits ? 'visible' : 'below fold'}`, () => {
      const f = fit(w, h);
      expect(f.insetX).toBeLessThanOrEqual(INSET / 2 + 0.5); // frame flush at both edges
      expect(WORLD_WIDTH * f.scale).toBeCloseTo(w - INSET, 0); // fills the width
      expect(goalVisible(f)).toBe(goalFits);
    });
  }

  it('the ~700px desktop webview shows the goal (goal-aware desktop path)', () => {
    // 700 > PHONE, so it takes the goal-aware branch and the goal is always on
    // screen (the original desktop-crop regression guard). With the shorter world
    // it now also fills the width, so "gutters" is no longer the distinguishing
    // marker — goal-visibility is.
    const f = fit(700, 950);
    expect(goalVisible(f)).toBe(true);
    expect(WORLD_WIDTH * f.scale).toBeLessThanOrEqual(700 + 0.5); // never wider than the slot
  });

  it('the WHOLE goal basket (rim + breathing) clears the bottom at short slots', () => {
    // Not just the goal CENTER: the basket rim bottom (GOAL.y + GOAL_RADIUS) must
    // sit a few px above the window bottom, at the wide-short desktop preview and
    // the shortest mobile slot.
    for (const [w, h] of [
      [724, 596],
      [375, 596],
    ] as const) {
      const f = fit(w, h);
      const basketBottom = f.boardTop + (GOAL.y + GOAL_RADIUS) * f.scale;
      const windowBottom = f.boardTop + f.boardAreaH;
      expect(basketBottom).toBeLessThanOrEqual(windowBottom - 4); // ≥4px breathing below the rim
      expect(goalVisible(f)).toBe(true);
    }
  });

  it('the reported slot (375x596) is now edge-to-edge AND goal-visible', () => {
    // The point of moving the goal up (now y=1050) in a shorter world: this slot
    // gets both at once, with no crop hint / reveal pan needed.
    const f = fit(375, 596);
    expect(f.insetX).toBeLessThanOrEqual(INSET / 2 + 0.5); // edge-to-edge
    expect(WORLD_WIDTH * f.scale).toBeCloseTo(375 - INSET, 0); // fills the width
    expect(goalVisible(f)).toBe(true); // goal on-screen — the fix
  });
});
