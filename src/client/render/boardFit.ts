/**
 * Idle board fit — pure so it is unit-testable without Phaser.
 *
 * The standing rule: at ANY viewport the idle camera keeps the GOAL (and the
 * spawn) on-screen and clips no control. The scale is the smallest of:
 *  - fit-to-width  (edge-to-edge, up to the desktop cap), and
 *  - GOAL-fit-to-height: availH / GOAL.y (NOT / WORLD_HEIGHT).
 * The goal sits at world y=GOAL.y (1500), above a ~100-unit dead strip that ends
 * at the world floor (1600). Bounding scale by availH/GOAL.y lets the strip
 * *below* the goal crop off the bottom (hidden by the tray matte) while the goal
 * itself stays visible — so fit-to-width (edge-to-edge) wins on far more slots
 * than a WORLD_HEIGHT bound would allow, restoring the edge-to-edge look the
 * fill-width builds had, but WITHOUT ever hiding the goal.
 *
 * On a tall phone fit-to-width wins → the playfield spans the viewport width; on
 * a genuinely short slot the goal-fit wins → the board shows with side gutters,
 * goal still on-screen. No width-threshold branch (that let the fill-width crop
 * path leak into desktop widths and push the goal below the fold).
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
  maxBoardW: number
): BoardFit {
  const availH = Math.max(120, height - hudH - actionH - trayH);
  const scale = Math.min(
    (width - boardInset) / WORLD_WIDTH, // fit width (edge-to-edge, minus inset)
    maxBoardW / WORLD_WIDTH, // desktop cap
    availH / GOAL.y // keep the GOAL on-screen; the dead strip below it may crop
  );
  return {
    scale,
    boardTop: hudH,
    // May exceed availH now (scale can be up to availH/GOAL.y): clamp to the slot
    // so the board window ends at availH; the tray matte hides the cropped strip.
    boardAreaH: Math.min(WORLD_HEIGHT * scale, availH),
    insetX: (width - WORLD_WIDTH * scale) / 2,
  };
}

/** True if the goal — and therefore the whole world — is visible at idle. */
export function goalVisible(fit: BoardFit): boolean {
  const goalScreenY = fit.boardTop + GOAL.y * fit.scale;
  return goalScreenY <= fit.boardTop + fit.boardAreaH + 0.5;
}
