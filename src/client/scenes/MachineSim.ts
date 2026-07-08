import { Scene } from 'phaser';
import * as Phaser from 'phaser';
import type { Keyframe, Part } from '../../shared/sim/types';
import {
  simulate,
  hashKeyframes,
  DEFAULT_SEED,
  FIXED_DELTA_MS,
  WORLD_WIDTH,
  WORLD_HEIGHT,
  MARBLE_RADIUS,
  GOAL_RADIUS,
  SPAWN,
  GOAL,
} from '../../shared/sim';
import { PART_CATALOG, PART_TYPES, type PlaceablePartType } from '../../shared/catalog';
import { placedToSimParts, placedToSimPart, type PlacedPart } from '../../shared/placement';
import {
  validatePlacement,
  placementPoints,
  DAILY_POINTS,
  PATH_PROXIMITY_DISTANCE,
} from '../../shared/economy';
import type {
  MachineStateResponse,
  PlacePartRequest,
  PlacePartResponse,
} from '../../shared/api';

const PANEL_H = 212;
const TOP_H = 58;

type Ghost = {
  type: PlaceablePartType;
  x: number;
  y: number;
  rotation: number;
  // portal exit endpoint + which endpoint we are currently placing
  x2?: number;
  y2?: number;
  portalStage: 'entry' | 'exit';
};

/**
 * The communal machine board + placement UI.
 *
 * - Fetches shared machine state (all players' parts, my remaining points,
 *   yesterday's path) from the server and renders it.
 * - Part tray: tap a part to select (greyed when unaffordable). A ghost follows
 *   your finger; rotate/confirm/cancel below. Cost updates live and shows the
 *   1.5x path-proximity surcharge.
 * - TEST RUN simulates locally (current parts + your pending ghost) so you can
 *   preview before committing — private, never stored.
 * - OFFICIAL RUN is always keyframe playback of the server-stored trajectory.
 */
export class MachineSim extends Scene {
  // world / layers
  private world!: Phaser.GameObjects.Container;
  private pathLayer!: Phaser.GameObjects.Graphics;
  private partsLayer!: Phaser.GameObjects.Container;
  private ghostLayer!: Phaser.GameObjects.Container;
  private marble!: Phaser.GameObjects.Arc;
  private worldScale = 1;
  private offsetX = 0;
  private offsetY = 0;

  // playback (fixed-timestep accumulator)
  private keyframes: Keyframe[] = [];
  private frame = 0;
  private accumulator = 0;
  private playing = false;

  // server state
  private state: MachineStateResponse | null = null;

  // placement
  private selected: Ghost | null = null;

  // ui
  private pointsText!: Phaser.GameObjects.Text;
  private statusText!: Phaser.GameObjects.Text;
  private tray: Phaser.GameObjects.Container[] = [];
  private placeBar!: Phaser.GameObjects.Container;
  private costText!: Phaser.GameObjects.Text;
  private confirmBtn!: Phaser.GameObjects.Container;
  private validityRing!: Phaser.GameObjects.Arc;

  constructor() {
    super('MachineSim');
  }

  create(): void {
    this.cameras.main.setBackgroundColor(0x10131a);

    this.world = this.add.container(0, 0);
    this.pathLayer = this.add.graphics();
    this.partsLayer = this.add.container(0, 0);
    this.ghostLayer = this.add.container(0, 0);
    const board = this.add
      .rectangle(WORLD_WIDTH / 2, WORLD_HEIGHT / 2, WORLD_WIDTH, WORLD_HEIGHT, 0x0a0d13)
      .setStrokeStyle(4, 0x2a3242);
    const goal = this.add.circle(GOAL.x, GOAL.y, GOAL_RADIUS, 0xffd700, 0.18).setStrokeStyle(3, 0xffd700);
    const spawn = this.add.circle(SPAWN.x, SPAWN.y, 8, 0xffffff, 0.7);
    this.marble = this.add.circle(SPAWN.x, SPAWN.y, MARBLE_RADIUS, 0xffd700).setStrokeStyle(3, 0x7a5c00);
    this.world.add([board, this.pathLayer, goal, spawn, this.partsLayer, this.ghostLayer, this.marble]);

    this.validityRing = this.add.circle(0, 0, 10, 0xffffff, 0).setStrokeStyle(3, 0x2fd07a);
    this.ghostLayer.add(this.validityRing);

    // HUD
    this.pointsText = this.add
      .text(12, 10, '', { fontFamily: 'monospace', fontSize: '15px', color: '#e8eefc' })
      .setOrigin(0, 0);
    this.statusText = this.add
      .text(0, 34, '', { fontFamily: 'monospace', fontSize: '13px', color: '#8fb7ff' })
      .setOrigin(0.5, 0);

    this.buildTray();
    this.buildPlaceBar();
    this.buildActionButtons();

    this.refreshLayout();
    this.scale.on('resize', () => this.refreshLayout());

    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => this.onBoardPointer(p, true));
    this.input.on('pointermove', (p: Phaser.Input.Pointer) => this.onBoardPointer(p, false));

    void this.loadState();
  }

  // --- server state -------------------------------------------------------

  private async loadState(): Promise<void> {
    try {
      const res = await fetch('/api/machine-state');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.state = (await res.json()) as MachineStateResponse;
      this.redrawParts();
      this.redrawPath();
      this.refreshTray();
      this.updateHud();
    } catch (err) {
      this.statusText.setText('offline preview — server state unavailable');
      console.error('machine-state fetch failed:', err);
      this.updateHud();
    }
  }

  private updateHud(): void {
    const remaining = this.state?.remainingPoints ?? DAILY_POINTS;
    const portals = this.state?.portalsPlacedToday ?? 0;
    this.pointsText.setText(
      `THE DAILY MACHINE\npoints: ${remaining}/${DAILY_POINTS}   portals today: ${portals}/1`
    );
  }

  // --- rendering ----------------------------------------------------------

  private redrawParts(): void {
    this.partsLayer.removeAll(true);
    for (const part of this.state?.parts ?? []) {
      const view = this.makePartView(part.type, part.rotation, part.x2, part.y2, part.x, part.y);
      this.partsLayer.add(view);
    }
  }

  private redrawPath(): void {
    this.pathLayer.clear();
    const path = this.state?.yesterdayPath ?? [];
    if (path.length < 2) return;
    // A faint corridor showing where placement costs 1.5x (within ~100 units).
    this.pathLayer.lineStyle(PATH_PROXIMITY_DISTANCE * 2, 0xffcc33, 0.06);
    this.pathLayer.beginPath();
    const first = path[0]!;
    this.pathLayer.moveTo(first.x, first.y);
    for (let i = 1; i < path.length; i++) this.pathLayer.lineTo(path[i]!.x, path[i]!.y);
    this.pathLayer.strokePath();
  }

  /**
   * Build a display object for a part centered at its world position.
   * Non-portal parts live in a rotated sub-container; portals draw both
   * endpoints and a link.
   */
  private makePartView(
    type: PlaceablePartType,
    rotation: number,
    x2: number | undefined,
    y2: number | undefined,
    x: number,
    y: number
  ): Phaser.GameObjects.Container {
    const e = PART_CATALOG[type];
    const root = this.add.container(0, 0);

    if (type === 'portal') {
      const a = this.add.circle(x, y, e.width / 2, e.color, 0.5).setStrokeStyle(3, e.color);
      const bx = x2 ?? x;
      const by = y2 ?? y;
      const b = this.add.circle(bx, by, e.width / 2, e.color, 0.5).setStrokeStyle(3, 0xffffff);
      const link = this.add.graphics();
      link.lineStyle(2, e.color, 0.5);
      link.beginPath();
      link.moveTo(x, y);
      link.lineTo(bx, by);
      link.strokePath();
      root.add([link, a, b]);
      return root;
    }

    const dev = this.add.container(x, y);
    if (type === 'magnet') {
      const field = this.add.circle(0, 0, 130, e.color, 0.05);
      const core = this.add.circle(0, 0, e.width / 2, e.color, 0.85).setStrokeStyle(3, 0x8a1f30);
      dev.add([field, core]);
    } else if (type === 'balloon') {
      const body = this.add.ellipse(0, 0, e.width, e.height, e.color, 0.9).setStrokeStyle(2, 0xffffff);
      dev.add(body);
    } else {
      const box = this.add.rectangle(0, 0, e.width, e.height, e.color).setStrokeStyle(2, 0xffffff, 0.5);
      dev.add(box);
      if (type === 'fan' || type === 'conveyor') {
        const arrow = this.add.triangle(e.width / 2 - 6, 0, 0, -6, 0, 6, 10, 0, 0xffffff, 0.8);
        dev.add(arrow);
      }
      dev.setRotation(rotation);
    }
    root.add(dev);
    return root;
  }

  // --- placement flow -----------------------------------------------------

  private selectType(type: PlaceablePartType): void {
    this.selected = {
      type,
      x: WORLD_WIDTH / 2,
      y: WORLD_HEIGHT / 2,
      rotation: 0,
      portalStage: 'entry',
    };
    this.rebuildGhost();
    this.placeBar.setVisible(true);
    this.statusText.setText(
      type === 'portal' ? 'tap to set portal ENTRY, then EXIT' : 'drag on the board, then Confirm'
    );
    this.evaluateGhost();
  }

  private cancelPlacement(): void {
    this.selected = null;
    this.placeBar.setVisible(false);
    this.ghostView?.destroy();
    this.ghostView = null;
    this.validityRing.setVisible(false);
    this.statusText.setText('');
  }

  private ghostView: Phaser.GameObjects.Container | null = null;

  private rebuildGhost(): void {
    this.ghostView?.destroy();
    if (!this.selected) {
      this.ghostView = null;
      return;
    }
    const g = this.selected;
    this.ghostView = this.makePartView(g.type, g.rotation, g.x2, g.y2, g.x, g.y);
    this.ghostView.setAlpha(0.6);
    this.ghostLayer.add(this.ghostView);
    // keep the validity ring drawn on top of the ghost
    this.ghostLayer.bringToTop(this.validityRing);
  }

  private onBoardPointer(p: Phaser.Input.Pointer, isDown: boolean): void {
    if (!this.selected) return;
    // Ignore touches over the bottom UI panel.
    if (p.y > this.scale.height - PANEL_H || p.y < TOP_H) return;

    const wx = (p.x - this.offsetX) / this.worldScale;
    const wy = (p.y - this.offsetY) / this.worldScale;
    const g = this.selected;

    if (g.type === 'portal') {
      if (g.portalStage === 'entry') {
        g.x = wx;
        g.y = wy;
        if (isDown) g.portalStage = 'exit';
      } else {
        g.x2 = wx;
        g.y2 = wy;
      }
    } else {
      g.x = wx;
      g.y = wy;
    }
    this.rebuildGhost();
    this.evaluateGhost();
  }

  private rotateGhost(): void {
    if (!this.selected) return;
    if (!PART_CATALOG[this.selected.type].rotatable) return;
    this.selected.rotation += Math.PI / 12;
    this.rebuildGhost();
    this.evaluateGhost();
  }

  /** Run the shared validator locally to preview cost / affordability. */
  private evaluateGhost(): void {
    if (!this.selected || !this.state) return;
    const g = this.selected;
    const req: PlacePartRequest = {
      type: g.type,
      x: g.x,
      y: g.y,
      rotation: g.rotation,
      ...(g.x2 !== undefined ? { x2: g.x2 } : {}),
      ...(g.y2 !== undefined ? { y2: g.y2 } : {}),
    };
    const result = validatePlacement(req, {
      existing: this.state.parts,
      yesterdayPath: this.state.yesterdayPath,
      pointsSpent: this.state.dailyPoints - this.state.remainingPoints,
      portalCountToday: this.state.portalsPlacedToday,
    });

    const pts = placementPoints(g.type, g.x, g.y, g.x2, g.y2);
    const anchor = pts[pts.length - 1]!;
    this.validityRing.setVisible(true).setPosition(anchor.x, anchor.y);

    if (result.ok) {
      const base = PART_CATALOG[g.type].cost;
      const surcharge = result.cost > base ? '  (1.5x path)' : '';
      this.costText.setText(`cost ${result.cost}${surcharge}`).setColor('#8fe3a0');
      this.validityRing.setStrokeStyle(3, 0x2fd07a);
      this.setConfirmEnabled(true);
    } else {
      this.costText.setText(result.reason).setColor('#ff8f8f');
      this.validityRing.setStrokeStyle(3, 0xff5d73);
      this.setConfirmEnabled(false);
    }
  }

  private async confirmPlacement(): Promise<void> {
    if (!this.selected || !this.state) return;
    const g = this.selected;
    const req: PlacePartRequest = {
      type: g.type,
      x: g.x,
      y: g.y,
      rotation: g.rotation,
      ...(g.x2 !== undefined ? { x2: g.x2 } : {}),
      ...(g.y2 !== undefined ? { y2: g.y2 } : {}),
    };
    this.statusText.setText('placing…');
    try {
      const res = await fetch('/api/place-part', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(req),
      });
      const data = (await res.json()) as PlacePartResponse;
      if (data.status === 'ok') {
        this.state = data.state;
        this.cancelPlacement();
        this.redrawParts();
        this.redrawPath();
        this.refreshTray();
        this.updateHud();
        this.statusText.setText(`placed ${req.type} for ${data.cost} pts`);
      } else {
        this.statusText.setText(`rejected: ${data.reason}`);
      }
    } catch (err) {
      this.statusText.setText('placement failed (server unavailable)');
      console.error('place-part failed:', err);
    }
  }

  // --- simulation / playback ---------------------------------------------

  /** Build the physics level from current parts (+ pending ghost if valid). */
  private buildLevelParts(includeGhost: boolean): Part[] {
    const parts = placedToSimParts(this.state?.parts ?? []);
    if (includeGhost && this.selected) {
      const g = this.selected;
      const ghostPlaced: PlacedPart = {
        id: 'ghost',
        type: g.type,
        x: g.x,
        y: g.y,
        rotation: g.rotation,
        authorUserId: 'me',
        authorUsername: 'me',
        placedDay: this.state?.day ?? 'preview',
        ...(g.x2 !== undefined ? { x2: g.x2 } : {}),
        ...(g.y2 !== undefined ? { y2: g.y2 } : {}),
      };
      parts.push(placedToSimPart(ghostPlaced));
    }
    return parts;
  }

  private runLocalTest(): void {
    const result = simulate({
      seed: DEFAULT_SEED,
      level: { spawn: { x: SPAWN.x, y: SPAWN.y }, goal: { x: GOAL.x, y: GOAL.y }, parts: this.buildLevelParts(true) },
    });
    const withGhost = this.selected ? ' +ghost' : '';
    this.startPlayback(
      result.keyframes,
      `test run${withGhost} · ${result.outcome} · ${hashKeyframes(result.keyframes)}`
    );
  }

  private async runOfficial(): Promise<void> {
    this.statusText.setText('fetching official run…');
    try {
      const res = await fetch('/api/official-run');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { keyframes: Keyframe[]; outcome: string; cached: boolean };
      this.startPlayback(data.keyframes, `official · ${data.cached ? 'cached' : 'fresh'} · ${data.outcome}`);
    } catch (err) {
      this.statusText.setText('official run unavailable (needs server)');
      console.error('official run fetch failed:', err);
    }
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

  // --- ui construction ----------------------------------------------------

  private buildTray(): void {
    for (const type of PART_TYPES) {
      const e = PART_CATALOG[type];
      const bg = this.add.rectangle(0, 0, 66, 50, 0x1b2230).setStrokeStyle(2, e.color);
      const swatch = this.add.rectangle(0, -13, 26, 9, e.color);
      const label = this.add.text(0, 1, e.label, { fontFamily: 'monospace', fontSize: '10px', color: '#cdd7ea' }).setOrigin(0.5);
      const cost = this.add.text(0, 15, `${e.cost}p`, { fontFamily: 'Arial Black', fontSize: '12px', color: '#ffd700' }).setOrigin(0.5);
      const chip = this.add.container(0, 0, [bg, swatch, label, cost]);
      chip.setData('type', type);
      chip.setData('bg', bg);
      chip.setSize(66, 50);
      chip.setInteractive(new Phaser.Geom.Rectangle(-33, -25, 66, 50), Phaser.Geom.Rectangle.Contains);
      chip.on('pointerdown', () => {
        if (chip.getData('affordable') === false) return;
        this.selectType(type);
      });
      this.tray.push(chip);
    }
  }

  private refreshTray(): void {
    const remaining = this.state?.remainingPoints ?? DAILY_POINTS;
    const portals = this.state?.portalsPlacedToday ?? 0;
    for (const chip of this.tray) {
      const type = chip.getData('type') as PlaceablePartType;
      const e = PART_CATALOG[type];
      const portalBlocked = type === 'portal' && portals >= 1;
      const affordable = e.cost <= remaining && !portalBlocked;
      chip.setData('affordable', affordable);
      chip.setAlpha(affordable ? 1 : 0.35);
    }
  }

  private buildPlaceBar(): void {
    this.costText = this.add.text(0, 0, '', { fontFamily: 'monospace', fontSize: '14px', color: '#8fe3a0' }).setOrigin(0.5);
    const rotateBtn = this.smallButton('⟳ Rotate', 0x3a4256, () => this.rotateGhost());
    this.confirmBtn = this.smallButton('✓ Confirm', 0x1f7a44, () => void this.confirmPlacement());
    const cancelBtn = this.smallButton('✕ Cancel', 0x7a2330, () => this.cancelPlacement());
    this.placeBar = this.add.container(0, 0, [this.costText, rotateBtn, cancelBtn, this.confirmBtn]);
    this.placeBar.setData('rotate', rotateBtn);
    this.placeBar.setData('cancel', cancelBtn);
    this.placeBar.setVisible(false);
  }

  private setConfirmEnabled(enabled: boolean): void {
    this.confirmBtn.setAlpha(enabled ? 1 : 0.4);
    this.confirmBtn.setData('enabled', enabled);
  }

  private buildActionButtons(): void {
    this.testBtn = this.smallButton('▶ TEST RUN', 0x2b6cff, () => this.runLocalTest());
    this.officialBtn = this.smallButton('🏆 OFFICIAL', 0x8a5cff, () => void this.runOfficial());
  }

  private testBtn!: Phaser.GameObjects.Container;
  private officialBtn!: Phaser.GameObjects.Container;

  private smallButton(label: string, color: number, onClick: () => void): Phaser.GameObjects.Container {
    const w = 120;
    const bg = this.add.rectangle(0, 0, w, 40, color).setStrokeStyle(2, 0xffffff, 0.35);
    const txt = this.add.text(0, 0, label, { fontFamily: 'Arial Black', fontSize: '13px', color: '#ffffff' }).setOrigin(0.5);
    const c = this.add.container(0, 0, [bg, txt]);
    c.setSize(w, 40);
    c.setInteractive(new Phaser.Geom.Rectangle(-w / 2, -20, w, 40), Phaser.Geom.Rectangle.Contains);
    c.on('pointerover', () => bg.setAlpha(0.85));
    c.on('pointerout', () => bg.setAlpha(1));
    c.on('pointerdown', () => {
      if (c.getData('enabled') === false) return;
      onClick();
    });
    return c;
  }

  // --- layout -------------------------------------------------------------

  private refreshLayout(): void {
    const { width, height } = this.scale;
    this.cameras.resize(width, height);

    const usableH = Math.max(120, height - TOP_H - PANEL_H);
    this.worldScale = Math.min(width / WORLD_WIDTH, usableH / WORLD_HEIGHT);
    this.offsetX = (width - WORLD_WIDTH * this.worldScale) / 2;
    this.offsetY = TOP_H + (usableH - WORLD_HEIGHT * this.worldScale) / 2;
    this.world.setScale(this.worldScale).setPosition(this.offsetX, this.offsetY);

    this.statusText.setPosition(width / 2, 34);

    // Bottom panel, stacked top-to-bottom:
    //   row 1: TEST / OFFICIAL   row 2: place bar (when placing)   rows 3-4: tray
    const panelTop = height - PANEL_H;

    this.testBtn.setPosition(width / 2 - 66, panelTop + 20);
    this.officialBtn.setPosition(width / 2 + 66, panelTop + 20);

    const barY = panelTop + 66;
    this.costText.setPosition(width / 2, barY - 18);
    const rotateBtn = this.placeBar.getData('rotate') as Phaser.GameObjects.Container;
    const cancelBtn = this.placeBar.getData('cancel') as Phaser.GameObjects.Container;
    rotateBtn.setPosition(width / 2 - 130, barY);
    cancelBtn.setPosition(width / 2, barY);
    this.confirmBtn.setPosition(width / 2 + 130, barY);

    // Tray: two rows of five.
    const cols = 5;
    const gapX = Math.min(72, width / cols);
    const startX = width / 2 - gapX * 2;
    const trayTop = panelTop + 118;
    this.tray.forEach((chip, i) => {
      const row = Math.floor(i / cols);
      const col = i % cols;
      chip.setPosition(startX + col * gapX, trayTop + row * 56);
    });
  }
}
