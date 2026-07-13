/**
 * Idle board fit — pure so it is unit-testable without Phaser.
 *
 * The standing rule: at ANY viewport the idle camera shows the WHOLE world
 * (spawn → goal) and no control is clipped. So the scale is the smallest of
 *  - fit-to-width  (edge-to-edge, up to the desktop cap), and
 *  - fit-to-height (guarantees the goal is on-screen).
 * On a tall phone fit-to-width wins → the playfield spans the viewport width; on
 * a short/wide slot (incl. the ~700px desktop webview) fit-to-height wins → the
 * whole board shows with blueprint side gutters. There is deliberately NO
 * width-threshold branch — that let the fill-width (crop) path leak into desktop
 * widths and push the goal below the fold.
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
    availH / WORLD_HEIGHT // fit height — keeps the goal on-screen
  );
  return {
    scale,
    boardTop: hudH,
    boardAreaH: WORLD_HEIGHT * scale, // ≤ availH because scale ≤ availH/WORLD_HEIGHT
    insetX: (width - WORLD_WIDTH * scale) / 2,
  };
}

/** True if the goal — and therefore the whole world — is visible at idle. */
export function goalVisible(fit: BoardFit): boolean {
  const goalScreenY = fit.boardTop + GOAL.y * fit.scale;
  return goalScreenY <= fit.boardTop + fit.boardAreaH + 0.5;
}
