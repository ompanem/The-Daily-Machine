/**
 * Idle board fit — pure so it is unit-testable without Phaser.
 *
 * MOBILE (width ≤ phoneMaxW): WIDTH WINS. The playfield fills the viewport width
 * (edge-to-edge, frame flush) and is top-anchored; on a short slot the goal sits
 * below the fold (the scene shows a crop hint + a one-time reveal pan). This is
 * the explicit product call: a phone should feel full-bleed, not letterboxed.
 *
 * DESKTOP (width > phoneMaxW, incl. the ~700px Reddit desktop webview): show the
 * board goal-aware — scale = min(fit-to-width up to the cap, availH/GOAL.y). The
 * goal sits at world y=GOAL.y, a short failure runway above the floor; bounding by
 * availH/GOAL.y crops only that runway strip (below the goal), never the goal
 * itself. The phoneMaxW split (well below the desktop webview width) keeps the
 * fill-width crop path OUT of desktop.
 */
import { WORLD_WIDTH, WORLD_HEIGHT, GOAL, GOAL_VIS_CLEARANCE } from '../../shared/sim/constants';

/** World-y that must stay on-screen: the goal's visible BOTTOM (basket + glow +
 *  breathing), not just its center — else the basket clips at the bottom edge. */
const GOAL_BOTTOM_Y = GOAL.y + GOAL_VIS_CLEARANCE;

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
      : Math.min(fitW, maxBoardW / WORLD_WIDTH, availH / GOAL_BOTTOM_Y); // DESKTOP: keep the WHOLE goal on-screen
  return {
    scale,
    boardTop: hudH,
    // Board window is clamped to the slot; on mobile the tray matte hides whatever
    // (dead strip and/or goal) falls below it.
    boardAreaH: Math.min(WORLD_HEIGHT * scale, availH),
    insetX: (width - WORLD_WIDTH * scale) / 2,
  };
}

/** True if the WHOLE goal (basket + glow + breathing, i.e. down to GOAL_BOTTOM_Y)
 *  is on-screen at idle — always on desktop; only tall-enough mobile slots. When
 *  false, the scene shows the crop hint + reveal pan. */
export function goalVisible(fit: BoardFit): boolean {
  const goalBottomScreenY = fit.boardTop + GOAL_BOTTOM_Y * fit.scale;
  return goalBottomScreenY <= fit.boardTop + fit.boardAreaH + 0.5;
}
