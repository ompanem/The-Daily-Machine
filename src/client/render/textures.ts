import * as Phaser from 'phaser';
import { COLORS } from './theme';

/**
 * Procedural texture generation. Everything the game draws is produced here at
 * scene-create time — no external image files. Textures are generated ONCE and
 * reused, so nothing is re-rasterized per frame.
 */

export const TEX = {
  marble: 'tex-marble',
  glowGreen: 'tex-glow-green',
  glowOrange: 'tex-glow-orange',
  glowBlue: 'tex-glow-blue',
  belt: 'tex-belt',
  spark: 'tex-spark',
} as const;

function rgba(color: number, a: number): string {
  const c = Phaser.Display.Color.IntegerToColor(color);
  return `rgba(${c.red},${c.green},${c.blue},${a})`;
}

/** Radial-gradient glass sphere (gold), with a specular highlight top-left. */
function makeMarble(scene: Phaser.Scene): void {
  if (scene.textures.exists(TEX.marble)) return;
  const size = 48;
  const canvas = scene.textures.createCanvas(TEX.marble, size, size);
  if (!canvas) return;
  const ctx = canvas.getContext();
  const r = size * 0.46;
  const grd = ctx.createRadialGradient(size * 0.36, size * 0.34, 1, size * 0.5, size * 0.5, r);
  grd.addColorStop(0, '#fff6d2');
  grd.addColorStop(0.35, '#ffdd7a');
  grd.addColorStop(0.78, '#e0a02e');
  grd.addColorStop(1, '#7d4f10');
  ctx.fillStyle = grd;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, r, 0, Math.PI * 2);
  ctx.fill();
  // specular dot
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.beginPath();
  ctx.arc(size * 0.34, size * 0.31, size * 0.08, 0, Math.PI * 2);
  ctx.fill();
  canvas.refresh();
}

/** Soft radial glow used for the goal, portals, magnet field. */
function makeGlow(scene: Phaser.Scene, key: string, color: number): void {
  if (scene.textures.exists(key)) return;
  const size = 128;
  const canvas = scene.textures.createCanvas(key, size, size);
  if (!canvas) return;
  const ctx = canvas.getContext();
  const grd = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0, rgba(color, 0.85));
  grd.addColorStop(0.5, rgba(color, 0.35));
  grd.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = grd;
  ctx.fillRect(0, 0, size, size);
  canvas.refresh();
}

/** A tileable conveyor-belt segment with a bright chevron. */
function makeBelt(scene: Phaser.Scene): void {
  if (scene.textures.exists(TEX.belt)) return;
  const w = 40;
  const h = 20;
  const g = scene.make.graphics({ x: 0, y: 0 }, false);
  g.fillStyle(COLORS.brassDark, 1).fillRect(0, 0, w, h);
  g.fillStyle(COLORS.steelDark, 1).fillRect(0, 0, w, 2).fillRect(0, h - 2, w, 2);
  g.lineStyle(4, COLORS.brassLight, 1);
  g.beginPath();
  g.moveTo(6, 5);
  g.lineTo(18, h / 2);
  g.lineTo(6, h - 5);
  g.strokePath();
  g.beginPath();
  g.moveTo(24, 5);
  g.lineTo(36, h / 2);
  g.lineTo(24, h - 5);
  g.strokePath();
  g.generateTexture(TEX.belt, w, h);
  g.destroy();
}

/** Small soft dot for dust / confetti / trail particles. */
function makeSpark(scene: Phaser.Scene): void {
  if (scene.textures.exists(TEX.spark)) return;
  const size = 16;
  const canvas = scene.textures.createCanvas(TEX.spark, size, size);
  if (!canvas) {
    // Fallback: a flat circle if canvas textures are unavailable.
    const g = scene.make.graphics({ x: 0, y: 0 }, false);
    g.fillStyle(0xffffff, 1).fillCircle(size / 2, size / 2, size / 2 - 1);
    g.generateTexture(TEX.spark, size, size);
    g.destroy();
    return;
  }
  const ctx = canvas.getContext();
  const grd = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grd;
  ctx.fillRect(0, 0, size, size);
  canvas.refresh();
}

/** Generate every texture the scene needs. Safe to call more than once. */
export function generateTextures(scene: Phaser.Scene): void {
  makeMarble(scene);
  makeGlow(scene, TEX.glowGreen, COLORS.goalGlow);
  makeGlow(scene, TEX.glowOrange, COLORS.portalA);
  makeGlow(scene, TEX.glowBlue, COLORS.portalB);
  makeBelt(scene);
  makeSpark(scene);
}
