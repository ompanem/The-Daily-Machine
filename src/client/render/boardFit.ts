/**
 * Idle board fit — pure so it is unit-testable without Phaser.
 *
 * MOBILE (width ≤ phoneMaxW): WIDTH WINS. The playfield fills the viewport width
 * (edge-to-edge, frame flush) and is top-anchored; on a short slot the goal sits
 * below the fold (the scene shows a crop hint + a one-time reveal pan). This is
 * the explicit product call: a phone should feel full-bleed, not letterboxed.
 *
 * DESKTOP (width > phoneMaxW, incl. the ~700px Reddit desktop webview): show the
 * WHOLE board, goal-aware — scale = min(fit-to-width up to the cap, availH/GOAL.y).
 * The goal sits at world y=GOAL.y (1500) above a ~100-unit dead strip to the floor
 * (1600); bounding by availH/GOAL.y crops only that strip, never the goal, and
 * centers the board with blueprint side gutters. The phoneMaxW split (well below
 * the desktop webview width) keeps the fill-width crop path OUT of desktop.
 */
import { WORLD_WIDTH, WORLD_HEIGHT, GOAL } from '../../shared/sim/constants';

export type BoardFit = {
  /** world→screen scale for the idle camera */
  scale: number;
  /** screen y of the board's top edge (directly under the HUD) */
  boardTop: number;
  /** on-screen board height; always ≤ the available height (whole board fits) */
  boardAreaH: number;
  /** screen x of the board's left edge (centered; ~inset/2 on a phone) */
  insetX: number;
};

export function computeBoardFit(
  width: number,
  height: number,
  hudH: number,
  actionH: number,
  trayH: number,
  boardInset: number,
  maxBoardW: number,
  phoneMaxW: number
): BoardFit {
  const availH = Math.max(120, height - hudH - actionH - trayH);
  const fitW = (width - boardInset) / WORLD_WIDTH;
  const scale =
    width <= phoneMaxW
      ? fitW // MOBILE: width wins — fill to width, goal may crop on a short slot
      : Math.min(fitW, maxBoardW / WORLD_WIDTH, availH / GOAL.y); // DESKTOP: whole board, goal-aware
  return {
    scale,
    boardTop: hudH,
    // Board window is clamped to the slot; on mobile the tray matte hides whatever
    // (dead strip and/or goal) falls below it.
    boardAreaH: Math.min(WORLD_HEIGHT * scale, availH),
    insetX: (width - WORLD_WIDTH * scale) / 2,
  };
}

/** True if the goal is on-screen at idle (always on desktop; only tall-enough
 *  mobile slots). When false, the scene shows the crop hint + reveal pan. */
export function goalVisible(fit: BoardFit): boolean {
  const goalScreenY = fit.boardTop + GOAL.y * fit.scale;
  return goalScreenY <= fit.boardTop + fit.boardAreaH + 0.5;
}
