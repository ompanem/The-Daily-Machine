import { Scene } from 'phaser';
import { COLORS } from '../render/theme';

/**
 * Thin pass-through between Boot and the board. The feed splash is the entry
 * point (BUILD → expand), and MachineSim builds every visual procedurally
 * (generateTextures) and loads its own state in create(), so there are no assets
 * to preload and no menu to sit through — we go straight to the machine.
 */
export class Preloader extends Scene {
  constructor() {
    super('Preloader');
  }

  init(): void {
    // Match the board's ground so the hand-off is a seamless blueprint, not a
    // flash of white (or the old template background).
    this.cameras.main.setBackgroundColor(COLORS.bgDeep);
  }

  create(): void {
    this.scene.start('MachineSim');
  }
}
