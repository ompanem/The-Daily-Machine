import * as Phaser from 'phaser';
import { PART_CATALOG, type PlaceablePartType } from '../../shared/catalog';
import { COLORS } from './theme';
import { TEX } from './textures';

/**
 * Procedural, animated sprite for one machine part. Everything is built from
 * primitives + continuous tweens (no per-frame redraws). Portals use both
 * endpoints; every other part is a device centered at (x, y), rotated.
 */
export type PartView = {
  root: Phaser.GameObjects.Container;
  kind: PlaceablePartType;
  /** Fan only: the force-zone cone overlay, so callers can set its opacity. */
  cone?: Phaser.GameObjects.Container;
  /** brief white flash when the marble touches this part */
  flash: () => void;
  /** one-shot reaction (anvil rope snap, trampoline stretch) */
  trigger: () => void;
  /**
   * Destroy the view AND kill its looping tweens. MUST be used instead of
   * `root.destroy()` — Phaser does NOT remove tweens when their target is
   * destroyed, so a bare root.destroy() leaks every `repeat: -1` tween forever
   * (fan blades, portal spin, belt, …). Accumulated across redraws this starves
   * the tween manager and tanks input latency.
   */
  destroy: () => void;
};

export type PartGeom = {
  x: number;
  y: number;
  rotation: number;
  x2?: number;
  y2?: number;
};

function rivet(scene: Phaser.Scene, x: number, y: number): Phaser.GameObjects.Arc {
  return scene.add.circle(x, y, 3, COLORS.rivet, 1);
}

export function buildPartView(
  scene: Phaser.Scene,
  type: PlaceablePartType,
  geom: PartGeom
): PartView {
  const e = PART_CATALOG[type];
  const root = scene.add.container(0, 0);
  let trigger: () => void = () => {};

  // Track the persistent (looping) tweens so destroy() can kill them. One-shot
  // tweens (flash/trigger) auto-remove on completion, so they don't leak.
  const loops: Phaser.Tweens.Tween[] = [];
  const loop = (config: Phaser.Types.Tweens.TweenBuilderConfig): void => {
    loops.push(scene.tweens.add(config));
  };
  const destroy = (): void => {
    for (const t of loops) t.remove();
    loops.length = 0;
    root.destroy();
  };

  if (type === 'portal') {
    const ax = geom.x;
    const ay = geom.y;
    const bx = geom.x2 ?? geom.x;
    const by = geom.y2 ?? geom.y;
    const link = scene.add.graphics();
    link.lineStyle(2, COLORS.chalk, 0.25);
    link.beginPath();
    link.moveTo(ax, ay);
    link.lineTo(bx, by);
    link.strokePath();
    root.add(link);
    const ring = (cx: number, cy: number, color: number, texKey: string): void => {
      const glow = scene.add.image(cx, cy, texKey).setDisplaySize(e.width * 1.6, e.width * 1.6).setAlpha(0.5);
      const arc = scene.add.graphics({ x: cx, y: cy });
      arc.lineStyle(5, color, 1);
      arc.beginPath();
      arc.arc(0, 0, e.width / 2, Phaser.Math.DegToRad(0), Phaser.Math.DegToRad(280));
      arc.strokePath();
      root.add([glow, arc]);
      loop({ targets: arc, rotation: Math.PI * 2, duration: 4000, repeat: -1 });
      loop({ targets: glow, scale: 1.12, alpha: 0.75, duration: 900, yoyo: true, repeat: -1 });
    };
    ring(ax, ay, COLORS.portalA, TEX.glowOrange);
    ring(bx, by, COLORS.portalB, TEX.glowBlue);
    const flashDot = scene.add.circle(ax, ay, e.width / 2, 0xffffff, 0).setAlpha(0);
    root.add(flashDot);
    return {
      root,
      kind: type,
      flash: () => scene.tweens.add({ targets: flashDot, alpha: 0.7, duration: 60, yoyo: true }),
      trigger,
      destroy,
    };
  }

  // Non-portal parts: a device container centered at origin, then positioned.
  const dev = scene.add.container(0, 0);
  let cone: Phaser.GameObjects.Container | undefined;

  switch (type) {
    case 'ramp': {
      const plank = scene.add.rectangle(0, 0, e.width, e.height, COLORS.brass).setStrokeStyle(2, COLORS.brassDark);
      dev.add([plank, rivet(scene, -e.width / 2 + 8, 0), rivet(scene, e.width / 2 - 8, 0)]);
      break;
    }
    case 'wall': {
      const plate = scene.add.rectangle(0, 0, e.width, e.height, COLORS.steel).setStrokeStyle(2, COLORS.steelDark);
      dev.add(plate);
      for (let i = -2; i <= 2; i++) dev.add(rivet(scene, 0, i * (e.height / 5)));
      break;
    }
    case 'trampoline': {
      const base = scene.add.rectangle(0, 6, e.width, 10, COLORS.steelDark).setStrokeStyle(2, COLORS.steel);
      const band = scene.add.rectangle(0, -4, e.width - 8, 6, COLORS.green).setStrokeStyle(1, 0xffffff, 0.5);
      dev.add([base, band]);
      trigger = () => scene.tweens.add({ targets: band, scaleY: 2.2, duration: 90, yoyo: true, ease: 'Quad.out' });
      break;
    }
    case 'conveyor': {
      const belt = scene.add.tileSprite(0, 0, e.width, 18, TEX.belt);
      dev.add(belt);
      loop({ targets: belt, tilePositionX: 40, duration: 700, repeat: -1 });
      break;
    }
    case 'glue': {
      const blob = scene.add.ellipse(0, 0, e.width, e.height * 0.8, COLORS.amber, 0.92).setStrokeStyle(2, COLORS.brassDark);
      const drip = scene.add.circle(e.width * 0.2, e.height * 0.3, 5, COLORS.amber, 0.95);
      dev.add([blob, drip]);
      loop({ targets: drip, y: e.height * 0.6, alpha: 0, duration: 1400, repeat: -1, repeatDelay: 400 });
      break;
    }
    case 'fan': {
      // Force-zone cone: a subtle wedge + chevron arrows fading with distance,
      // pointing along +x local (the fan's facing) so it rotates live with the
      // part. Added to `root` (below the housing) and exposed as `cone` so the
      // scene can make it bright on the ghost, faint on placed fans.
      const coneC = scene.add.container(0, 0);
      const reach = 118;
      const near = e.width / 2 - 4;
      const wedge = scene.add.graphics();
      wedge.fillStyle(COLORS.portalB, 0.16);
      wedge.beginPath();
      wedge.moveTo(near, -12);
      wedge.lineTo(near + reach, -46);
      wedge.lineTo(near + reach, 46);
      wedge.lineTo(near, 12);
      wedge.closePath();
      wedge.fillPath();
      coneC.add(wedge);
      // Flowing chevrons: three rows of ">" arrows drifting outward along +x
      // (the wind direction), fading as they reach the far edge, then looping.
      // Pooled graphics + looping x/alpha tweens (same idea as the conveyor
      // belt scroll and the wind streaks below) — no per-frame redraws. The
      // cone rotates with the part, so local +x stays the fan's facing.
      const CH_ROWS = [-26, 0, 26];
      const CH_PER_ROW = 2; // kept low: looping tweens x (up to maxParts) fans
      const CH_SPAN = reach - 24;
      const CH_START = near + 12;
      const CH_DUR = 1600;
      CH_ROWS.forEach((oy, ri) => {
        for (let k = 0; k < CH_PER_ROW; k++) {
          const ch = scene.add.graphics();
          ch.lineStyle(3, COLORS.chalk, 0.95);
          ch.beginPath();
          ch.moveTo(-7, -6);
          ch.lineTo(2, 0);
          ch.lineTo(-7, 6);
          ch.strokePath();
          ch.setPosition(CH_START, oy);
          coneC.add(ch);
          // Stagger by column so a steady stream flows down each row; outer
          // rows lag slightly for a fanned-out feel.
          loop({
            targets: ch,
            x: CH_START + CH_SPAN,
            alpha: { from: 0.95, to: 0 },
            duration: CH_DUR,
            repeat: -1,
            delay: (k * CH_DUR) / CH_PER_ROW + ri * 90,
            ease: 'Sine.out',
          });
        }
      });
      root.add(coneC);
      cone = coneC;
      const housing = scene.add.circle(0, 0, e.width / 2, COLORS.steelDark).setStrokeStyle(3, COLORS.steel);
      const blades = scene.add.container(0, 0);
      for (let i = 0; i < 3; i++) {
        const b = scene.add.ellipse(0, 0, e.width * 0.62, 12, COLORS.brassLight, 0.95);
        b.setRotation((i * Math.PI) / 3);
        blades.add(b);
      }
      const hub = scene.add.circle(0, 0, 5, COLORS.brassDark);
      dev.add([housing, blades, hub]);
      loop({ targets: blades, rotation: Math.PI * 2, duration: 900, repeat: -1 });
      // wind streaks blowing along +x (local), fading outward
      for (let i = 0; i < 3; i++) {
        const streak = scene.add.rectangle(e.width / 2, (i - 1) * 10, 14, 2, COLORS.chalk, 0.6);
        dev.add(streak);
        loop({
          targets: streak,
          x: e.width / 2 + 40,
          alpha: 0,
          duration: 700,
          repeat: -1,
          delay: i * 220,
        });
      }
      break;
    }
    case 'balloon': {
      const body = scene.add.ellipse(0, -6, e.width, e.height, COLORS.portalA, 0.95).setStrokeStyle(2, 0xffffff, 0.4);
      const knot = scene.add.triangle(0, e.height / 2 - 8, -4, 0, 4, 0, 0, 6, COLORS.portalA);
      const string = scene.add.rectangle(0, e.height / 2, 1.5, 16, COLORS.chalk, 0.5);
      dev.add([body, knot, string]);
      loop({ targets: dev, y: -6, duration: 1200, yoyo: true, repeat: -1, ease: 'Sine.inOut' });
      break;
    }
    case 'magnet': {
      const g = scene.add.graphics();
      const r = e.width / 2;
      g.lineStyle(10, COLORS.magnet, 1);
      g.beginPath();
      g.arc(0, 0, r, Phaser.Math.DegToRad(20), Phaser.Math.DegToRad(160));
      g.strokePath();
      // pole tips
      g.fillStyle(0xcfd6e0, 1);
      g.fillRect(-r - 5, -6, 10, 12);
      g.fillRect(r - 5, -6, 10, 12);
      const field = scene.add.image(0, 0, TEX.glowBlue).setDisplaySize(130 * 2, 130 * 2).setAlpha(0.12);
      dev.add([field, g]);
      loop({ targets: field, scale: field.scale * 1.15, alpha: 0.2, duration: 800, yoyo: true, repeat: -1 });
      break;
    }
    case 'anvil': {
      const rope = scene.add.rectangle(0, -e.height, 2, e.height, COLORS.rivet, 0.9);
      const body = scene.add.graphics();
      body.fillStyle(COLORS.steel, 1);
      body.fillRect(-e.width / 2, -6, e.width, 16); // top
      body.fillRect(-e.width / 4, 8, e.width / 2, e.height / 2 - 6); // waist
      body.fillStyle(COLORS.steelDark, 1);
      body.fillTriangle(-e.width / 2, -6, -e.width / 2 - 8, -6, -e.width / 2, 6); // horn
      dev.add([rope, body]);
      trigger = () => {
        scene.tweens.add({ targets: rope, alpha: 0, scaleY: 0, duration: 80 });
        scene.tweens.add({ targets: dev, y: dev.y + 40, duration: 260, ease: 'Quad.in' });
      };
      break;
    }
  }

  const flashOverlay = scene.add.rectangle(0, 0, e.width, e.height, 0xffffff, 0).setAlpha(0);
  dev.add(flashOverlay);
  root.add(dev);
  root.setPosition(geom.x, geom.y);
  if (e.rotatable) root.setRotation(geom.rotation);

  return {
    root,
    kind: type,
    ...(cone ? { cone } : {}),
    flash: () => scene.tweens.add({ targets: flashOverlay, alpha: 0.8, duration: 70, yoyo: true }),
    trigger,
    destroy,
  };
}
