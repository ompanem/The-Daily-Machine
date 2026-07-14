import { Scene } from 'phaser';
import { COLORS } from '../render/theme';

/**
 * First scene on expand-from-splash. Nothing to load: the board's visuals are
 * generated procedurally in MachineSim, so Boot just sets the ground colour and
 * hands off. Boot → Preloader → MachineSim.
 */
export class Boot extends Scene {
  constructor() {
    super('Boot');
  }

  create(): void {
    this.cameras.main.setBackgroundColor(COLORS.bgDeep);
    this.scene.start('Preloader');
  }
}
