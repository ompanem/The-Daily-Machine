import { Scene } from 'phaser';
import * as Phaser from 'phaser';
import type { Keyframe } from '../../shared/sim/types';
import type { OfficialRunResponse } from '../../shared/api';
import {
  simulate,
  hashKeyframes,
  buildDefaultLevel,
  DEFAULT_SEED,
  FIXED_DELTA_MS,
  WORLD_WIDTH,
  WORLD_HEIGHT,
  MARBLE_RADIUS,
  GOAL_RADIUS,
} from '../../shared/sim';

/**
 * Determinism-proof scene.
 *
 * The physics is NOT run live here. Instead this scene calls the shared
 * headless `simulate()` core to produce a keyframe trajectory, then replays
 * it using a FIXED-TIMESTEP ACCUMULATOR: real frame delta is accumulated and
 * drained in whole FIXED_DELTA_MS chunks, so playback advances one recorded
 * keyframe per physics step regardless of the display's refresh rate.
 *
 * This is exactly the production model: local "test runs" re-simulate on the
 * client; the "official run" is fetched (keyframes stored server-side) and
 * replayed the same way.
 */
export class MachineSim extends Scene {
  private world!: Phaser.GameObjects.Container;
  private marble!: Phaser.GameObjects.Arc;
  private statusText!: Phaser.GameObjects.Text;
  private hudText!: Phaser.GameObjects.Text;
  private testButton!: Phaser.GameObjects.Container;
  private officialButton!: Phaser.GameObjects.Container;

  private keyframes: Keyframe[] = [];
  private frame = 0;
  private accumulator = 0;
  private playing = false;
  private fanBlades: Phaser.GameObjects.Container[] = [];

  // Determinism proof state.
  private lastHash: string | null = null;
  private runs = 0;
  private matches = 0;
  private source = '';

  constructor() {
    super('MachineSim');
  }

  create(): void {
    this.cameras.main.setBackgroundColor(0x10131a);

    this.world = this.add.container(0, 0);
    this.drawLevel();

    this.marble = this.add.circle(0, 0, MARBLE_RADIUS, 0xffd700).setStrokeStyle(3, 0x7a5c00);
    this.world.add(this.marble);

    this.hudText = this.add
      .text(0, 0, '', {
        fontFamily: 'monospace',
        fontSize: '16px',
        color: '#e8eefc',
        align: 'left',
      })
      .setOrigin(0, 0);

    this.statusText = this.add
      .text(0, 0, '', {
        fontFamily: 'Arial Black',
        fontSize: '18px',
        color: '#8fe3a0',
      })
      .setOrigin(0.5, 0);

    this.testButton = this.makeButton('▶  LOCAL TEST RUN', 0x2b6cff, () => this.runLocal());
    this.officialButton = this.makeButton('🏆  OFFICIAL RUN', 0x8a5cff, () => {
      void this.runOfficial();
    });

    this.refreshLayout();
    this.scale.on('resize', () => this.refreshLayout());

    // Kick off with a local run so the board is alive immediately.
    this.runLocal();
  }

  // --- running / playback -------------------------------------------------

  private runLocal(): void {
    const result = simulate({ seed: DEFAULT_SEED });
    const hash = hashKeyframes(result.keyframes);
    this.registerRun('LOCAL', hash);
    this.startPlayback(result.keyframes, `local · seed ${result.seed} · ${result.outcome}`);
  }

  private async runOfficial(): Promise<void> {
    this.statusText.setText('fetching official run…');
    try {
      const res = await fetch('/api/official-run');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as OfficialRunResponse;
      this.registerRun('OFFICIAL', data.hash);
      this.startPlayback(
        data.keyframes,
        `official · ${data.cached ? 'cached' : 'fresh'} · ${data.outcome}`
      );
    } catch (err) {
      // In dev preview without a running server this simply won't be available.
      this.statusText.setText('official run unavailable (needs server)');
      console.error('official run fetch failed:', err);
    }
  }

  /** Track hashes so repeated runs visibly prove they match. */
  private registerRun(source: string, hash: string): void {
    this.source = source;
    this.runs += 1;
    if (this.lastHash === null || hash === this.lastHash) this.matches += 1;
    else this.matches = 1; // hash changed — reset the streak
    this.lastHash = hash;
    this.updateHud();
  }

  private startPlayback(keyframes: Keyframe[], label: string): void {
    this.keyframes = keyframes;
    this.frame = 0;
    this.accumulator = 0;
    this.playing = keyframes.length > 0;
    this.statusText.setText(label);
    const first = keyframes[0];
    if (first) this.marble.setPosition(first.x, first.y);
  }

  override update(_time: number, delta: number): void {
    // Cosmetic fan spin.
    this.fanBlades.forEach((b) => (b.rotation += 0.15));

    if (!this.playing) return;

    // Fixed-timestep accumulator: drain real elapsed time in 16.66ms chunks.
    this.accumulator += delta;
    while (this.accumulator >= FIXED_DELTA_MS) {
      this.accumulator -= FIXED_DELTA_MS;
      this.frame += 1;
      if (this.frame >= this.keyframes.length) {
        this.frame = this.keyframes.length - 1;
        this.playing = false;
        break;
      }
    }

    const kf = this.keyframes[this.frame];
    if (kf) this.marble.setPosition(kf.x, kf.y);
  }

  // --- static geometry ----------------------------------------------------

  private drawLevel(): void {
    const level = buildDefaultLevel();

    // Board backdrop + border.
    const board = this.add
      .rectangle(WORLD_WIDTH / 2, WORLD_HEIGHT / 2, WORLD_WIDTH, WORLD_HEIGHT, 0x0a0d13)
      .setStrokeStyle(4, 0x2a3242);
    this.world.add(board);

    for (const part of level.parts) {
      switch (part.kind) {
        case 'ramp': {
          const r = this.add
            .rectangle(part.x, part.y, part.width, part.height, 0x5b6b8c)
            .setStrokeStyle(2, 0x8fa3c8);
          r.setRotation(part.angle);
          this.world.add(r);
          break;
        }
        case 'trampoline': {
          const r = this.add
            .rectangle(part.x, part.y, part.width, part.height, 0x2fd07a)
            .setStrokeStyle(2, 0x0f7a44);
          r.setRotation(part.angle);
          this.world.add(r);
          break;
        }
        case 'bumper': {
          const c = this.add
            .circle(part.x, part.y, part.radius, 0xff5d73)
            .setStrokeStyle(3, 0x8a1f30);
          this.world.add(c);
          break;
        }
        case 'fan': {
          const zone = this.add
            .rectangle(part.x, part.y, part.width, part.height, 0x2b6cff, 0.12)
            .setStrokeStyle(1, 0x2b6cff);
          this.world.add(zone);
          const blades = this.add.container(part.x, part.y);
          for (let i = 0; i < 4; i++) {
            const blade = this.add.rectangle(0, 0, 60, 12, 0x9db8ff);
            blade.setRotation((i * Math.PI) / 2);
            blades.add(blade);
          }
          this.world.add(blades);
          this.fanBlades.push(blades);
          break;
        }
      }
    }

    // Goal marker.
    const goal = this.add.circle(level.goal.x, level.goal.y, GOAL_RADIUS, 0xffd700, 0.18);
    goal.setStrokeStyle(3, 0xffd700);
    this.world.add(goal);
    const spawn = this.add.circle(level.spawn.x, level.spawn.y, 6, 0xffffff, 0.6);
    this.world.add(spawn);
  }

  // --- ui / layout --------------------------------------------------------

  private makeButton(
    label: string,
    color: number,
    onClick: () => void
  ): Phaser.GameObjects.Container {
    const bg = this.add.rectangle(0, 0, 240, 48, color).setStrokeStyle(2, 0xffffff, 0.4);
    const txt = this.add
      .text(0, 0, label, { fontFamily: 'Arial Black', fontSize: '16px', color: '#ffffff' })
      .setOrigin(0.5);
    const container = this.add.container(0, 0, [bg, txt]);
    container.setSize(240, 48);
    container.setInteractive(
      new Phaser.Geom.Rectangle(-120, -24, 240, 48),
      Phaser.Geom.Rectangle.Contains
    );
    container.on('pointerover', () => bg.setAlpha(0.85));
    container.on('pointerout', () => bg.setAlpha(1));
    container.on('pointerdown', onClick);
    return container;
  }

  private updateHud(): void {
    const hash = this.lastHash ?? '—';
    this.hudText.setText(
      [
        'THE DAILY MACHINE — determinism proof',
        `keyframes : ${this.keyframes.length}`,
        `${this.source.toLowerCase()} hash : ${hash}`,
        `runs : ${this.runs}   identical streak : ${this.matches}/${this.runs}`,
        this.matches === this.runs && this.runs > 1 ? '✓ every run reproduced exactly' : '',
      ]
        .filter(Boolean)
        .join('\n')
    );
  }

  private refreshLayout(): void {
    const { width, height } = this.scale;
    this.cameras.resize(width, height);

    // Fit the tall world into the available space, leaving room for HUD/buttons.
    const topPad = 96;
    const bottomPad = 70;
    const usableH = Math.max(100, height - topPad - bottomPad);
    const scale = Math.min(width / WORLD_WIDTH, usableH / WORLD_HEIGHT);
    const offsetX = (width - WORLD_WIDTH * scale) / 2;
    const offsetY = topPad + (usableH - WORLD_HEIGHT * scale) / 2;
    this.world.setScale(scale).setPosition(offsetX, offsetY);

    this.hudText.setPosition(12, 10);
    this.statusText.setPosition(width / 2, topPad - 26);

    const by = height - bottomPad / 2 - 6;
    this.testButton.setPosition(width / 2 - 130, by);
    this.officialButton.setPosition(width / 2 + 130, by);
  }
}
