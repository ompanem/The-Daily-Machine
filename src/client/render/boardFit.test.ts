import { describe, it, expect } from 'vitest';
import { computeBoardFit, goalVisible } from './boardFit';
import { WORLD_WIDTH } from '../../shared/sim/constants';

// The chrome heights the scene passes in (kept in sync with MachineSim consts).
const HUD = 44;
const ACTION = 50;
const INSET = 6;
const CAP = 720;
// Tray height scales with the card size per breakpoint — mirror the scene's
// computeTrayMetrics so each case uses the real reserved height for its width.
function trayHeightForWidth(width: number): number {
  const cardW = Math.min(Math.max(Math.floor((width - 6) / 5) - 6, 64), 96);
  return Math.round(cardW * 1.16) + 8 * 2;
}
const th = trayHeightForWidth;

type Case = { w: number; h: number; tray: number; label: string; edge?: boolean };
const CASES: Case[] = [
  { w: 1400, h: 900, tray: th(1400), label: 'wide desktop' },
  { w: 1050, h: 950, tray: th(1050), label: 'desktop window' },
  { w: 700, h: 950, tray: th(700), label: 'reddit desktop webview (~700px)' },
  { w: 375, h: 812, tray: th(375), label: 'tall phone', edge: true },
  { w: 390, h: 844, tray: th(390), label: 'tall phone 2', edge: true },
  { w: 375, h: 667, tray: th(375), label: 'short phone' },
  // Reported phone: the Reddit app iframe reports a SHORT slot (~390x620, board
  // area only ~1.1x the width) — matched to the screenshot's ~0.70 board/viewport
  // width ratio. Too short for even the goal-fit to reach edge-to-edge, so it
  // shows the board with side gutters (goal still on-screen).
  { w: 390, h: 620, tray: th(390), label: 'reported phone webview (short iframe slot)' },
  // A slightly taller slot where the goal-fit reaches edge-to-edge: the dead strip
  // below the goal crops off (hidden by the matte) but the goal stays visible.
  // Under the old WORLD_HEIGHT bound this was gutters; goal-aware restores it.
  { w: 390, h: 760, tray: th(390), label: 'taller phone slot — goal-aware edge-to-edge', edge: true },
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

  it('centers the board: insetX splits the leftover width symmetrically', () => {
    // Guards fit-vs-render centering: the left inset must equal the right gutter,
    // so a correctly-rendered world (world.x = insetX, world.scaleX = scale) is
    // centered. An off-center board on-device therefore means render != fit.
    for (const [w, h] of [
      [375, 596],
      [1400, 900],
      [700, 950],
      [390, 844],
    ] as const) {
      const fit = computeBoardFit(w, h, HUD, ACTION, th(w), INSET, CAP);
      const rightGutter = w - (fit.insetX + WORLD_WIDTH * fit.scale);
      expect(fit.insetX).toBeCloseTo(rightGutter, 6); // symmetric ⇒ centered
      expect(fit.insetX).toBeGreaterThanOrEqual(0);
    }
  });

  it('the ~700px desktop webview no longer crops the goal (the regression)', () => {
    const fit = computeBoardFit(700, 950, HUD, ACTION, th(700), INSET, CAP);
    expect(goalVisible(fit)).toBe(true);
  });

  it('goal-aware fit reaches edge-to-edge as soon as the goal (not the floor) fits', () => {
    // Invariant: whenever the slot is tall enough for fit-to-width to keep the
    // GOAL on-screen (availH >= fitWidthScale * GOAL.y), the fit IS edge-to-edge —
    // it does not needlessly gutter just because the empty strip below the goal
    // would crop. 390x760 is such a slot; 390x620 is not.
    const tall = computeBoardFit(390, 760, HUD, ACTION, th(390), INSET, CAP);
    expect(tall.insetX).toBeLessThanOrEqual(INSET / 2 + 0.5); // edge-to-edge
    expect(goalVisible(tall)).toBe(true);

    const short = computeBoardFit(390, 620, HUD, ACTION, th(390), INSET, CAP);
    expect(short.insetX).toBeGreaterThan(INSET); // gutters — goal wouldn't fit edge-to-edge
    expect(goalVisible(short)).toBe(true);
  });

  it('reported phone (short iframe slot): whole board with gutters, goal protected', () => {
    // At ~390x620 the board slot (after ~191px of HUD/actions/tray) is aspect
    // ~0.91 — too wide for the 0.64 portrait world — so fit-to-height wins and the
    // board is centered with side gutters. The whole board (incl. the goal) shows.
    const fit = computeBoardFit(390, 620, HUD, ACTION, th(390), INSET, CAP);
    expect(goalVisible(fit)).toBe(true);
    expect(fit.insetX).toBeGreaterThan(INSET); // gutters, NOT edge-to-edge
    // Documents the pre-regression trade-off: the OLD fill-to-width path would have
    // set scale = (390-6)/1024 and pushed the goal off the bottom of this slot.
    const oldScale = (390 - INSET) / 1024;
    const oldGoalY = HUD + 1500 * oldScale;
    const oldAvailH = 620 - HUD - ACTION - th(390);
    expect(oldGoalY).toBeGreaterThan(HUD + oldAvailH); // old build cropped the goal here
  });
});
