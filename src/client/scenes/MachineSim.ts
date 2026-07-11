import { Scene } from 'phaser';
import * as Phaser from 'phaser';
import type { Keyframe, Part, SimOutcome } from '../../shared/sim/types';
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
import { validatePlacement, DAILY_POINTS } from '../../shared/economy';
import type {
  MachineStateResponse,
  PlacePartRequest,
  PlacePartResponse,
  DailyReportResponse,
  DailyRunReport,
} from '../../shared/api';
import { COLORS, CSS, GRID_MINOR, GRID_MAJOR } from '../render/theme';
import { generateTextures, TEX } from '../render/textures';
import { buildPartView, type PartView } from '../render/partViews';
import { PlacementMachine } from '../placement/machine';

const HUD_H = 46;
const ACTION_H = 56;
const TRAY_H = 96;
const GHOST_LIFT = 80; // ghost floats this many screen px above the FINGER (touch only)
const RUN_ZOOM = 1.4;
const PANEL_HALF_H = 88; // half-height of the place panel
const GHOST_LERP = 0.4; // ghost eases toward its target (smooths throttled moves)
const DRAG_THRESH = 12; // px before a card press commits to place (vertical) vs scroll (horizontal)
const TRAY_EASE = 0.2; // tray content eases toward its scroll target each frame
const TRAY_FLING = 9; // release velocity -> fling distance multiplier

// Tray sizing. Stride is tuned so ~4.5 cards show at 375px (the .5 is the peek).
const CARD_W = 72;
const CARD_H = 78;
const CARD_STRIDE = 82;
const TRAY_EDGE = 8; // left/right content padding

// Input depths so chevrons/panel win hit-testing over the tray cards beneath.
const DEPTH_CHEVRON = 6;
const DEPTH_ACTION = 8;
const DEPTH_PANEL = 20;

// DEV TOOLS (remove before submission): perf overlay (FPS + input→handler
// latency) and per-fetch duration logging, to diagnose input latency.
const DEV_PERF = true;

// DEV TOOLS (remove before submission): hit-area visualizer. Draws every
// interactive object's hit-rect in screen space so overlapping / oversized /
// phantom (hidden-but-still-interactive) hit areas are visible. Toggle with
// the 'H' key at runtime. Tests the input-starvation / hit-area-overlap
// hypothesis behind the ~2s button latency.
const DEV_HITVIZ = true;

type PlacedView = {
  view: PartView;
  type: PlaceablePartType;
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  footprint: number;
  cooldown: number;
  triggered: boolean;
};

type Cam = { scale: number; ox: number; oy: number };

export class MachineSim extends Scene {
  // world + layers
  private world!: Phaser.GameObjects.Container;
  private partsLayer!: Phaser.GameObjects.Container;
  private trailLayer!: Phaser.GameObjects.Container;
  private ghostLayer!: Phaser.GameObjects.Container;
  private fxLayer!: Phaser.GameObjects.Container;
  private marble!: Phaser.GameObjects.Image;
  private marbleShadow!: Phaser.GameObjects.Ellipse;
  private marbleBaseScale = 1;
  private goalGlow!: Phaser.GameObjects.Image;
  private guide!: Phaser.GameObjects.Graphics;

  // camera (manual pan/zoom of the world container)
  private cam: Cam = { scale: 1, ox: 0, oy: 0 };
  private fitScale = 1;
  private boardTop = HUD_H;
  private boardAreaH = 100;
  private shakeX = 0;

  // playback
  private keyframes: Keyframe[] = [];
  private frame = 0;
  private accumulator = 0;
  private playing = false;
  private playOutcome: SimOutcome = 'timeout';
  private trail: Phaser.GameObjects.Image[] = [];
  private trailIdx = 0;

  // server state
  private state: MachineStateResponse | null = null;
  private placedViews: PlacedView[] = [];

  // placement (all placement state lives in the pure machine)
  private machine = new PlacementMachine<PlaceablePartType>({
    isRotatable: (t) => PART_CATALOG[t].rotatable,
    isPortal: (t) => t === 'portal',
  });
  private ghostView: PartView | null = null;
  /** The non-portal ghost eases toward this target each frame (position only). */
  private ghostTarget = { x: 0, y: 0 };
  /** Rotation indicator (arrow on the ghost). */
  private rotArrow!: Phaser.GameObjects.Container;
  private rotText!: Phaser.GameObjects.Text;

  // input routing / tray scrolling
  private inputMode: 'none' | 'pendingCard' | 'placing' | 'trayScroll' = 'none';
  private pendingCardType: PlaceablePartType | null = null;
  private dragStartX = 0;
  private dragStartY = 0;
  private trayMoved = false;
  private trayStartContentX = 0;
  private trayLastPointerX = 0;
  private trayVel = 0;
  private trayTargetX = 0;
  private panelVisible = false;
  private leftChevron!: Phaser.GameObjects.Container;
  private rightChevron!: Phaser.GameObjects.Container;

  // ui
  private toast!: Phaser.GameObjects.Text;
  private bannerText!: Phaser.GameObjects.Text;
  private dailyReport: DailyRunReport | null = null;
  private nextRunUtc = 0;
  private lastBannerSec = -1;
  private tweenLeakFrame = 0;

  // DEV perf instrumentation
  private perfText!: Phaser.GameObjects.Text;
  private lastInputLatency = 0;

  // DEV hit-area visualizer
  private hitViz!: Phaser.GameObjects.Graphics;
  private hitVizText!: Phaser.GameObjects.Text;
  private hitVizOn = DEV_HITVIZ;
  private optimisticSeq = 0;
  private pointsChipText!: Phaser.GameObjects.Text;
  private dayChipText!: Phaser.GameObjects.Text;
  private trayContent!: Phaser.GameObjects.Container;
  private cards: Phaser.GameObjects.Container[] = [];
  private placePanel!: Phaser.GameObjects.Container;
  private costText!: Phaser.GameObjects.Text;
  private confirmBtn!: Btn;
  private testBtn!: Btn;
  private officialBtn!: Btn;

  // --- DEV TOOLS (remove before submission) ---
  private devToggle!: Phaser.GameObjects.Container;
  private devPanel!: Phaser.GameObjects.Container;
  private devOpen = false;

  // particles
  private dust!: Phaser.GameObjects.Particles.ParticleEmitter;
  private confetti!: Phaser.GameObjects.Particles.ParticleEmitter;

  constructor() {
    super('MachineSim');
  }

  create(): void {
    this.cameras.main.setBackgroundColor(COLORS.bgDeep);
    generateTextures(this);

    this.world = this.add.container(0, 0);
    this.setupBoard();

    this.trailLayer = this.add.container(0, 0);
    this.partsLayer = this.add.container(0, 0);
    this.ghostLayer = this.add.container(0, 0);
    this.fxLayer = this.add.container(0, 0);
    this.guide = this.add.graphics();

    this.marbleShadow = this.add.ellipse(SPAWN.x, SPAWN.y + MARBLE_RADIUS, MARBLE_RADIUS * 2.2, MARBLE_RADIUS * 0.9, 0x000000, 0.35);
    this.marble = this.add.image(SPAWN.x, SPAWN.y, TEX.marble).setDisplaySize(MARBLE_RADIUS * 2, MARBLE_RADIUS * 2);
    this.marbleBaseScale = this.marble.scaleY;

    this.buildRotArrow();

    this.world.add([this.trailLayer, this.partsLayer, this.guide, this.ghostLayer, this.rotArrow, this.marbleShadow, this.marble, this.fxLayer]);

    for (let i = 0; i < 18; i++) {
      const t = this.add.image(0, 0, TEX.marble).setVisible(false);
      this.trail.push(t);
      this.trailLayer.add(t);
    }

    this.dust = this.add.particles(0, 0, TEX.spark, { lifespan: 500, speed: { min: 20, max: 90 }, scale: { start: 0.6, end: 0 }, alpha: { start: 0.8, end: 0 }, tint: COLORS.brassLight, emitting: false });
    this.confetti = this.add.particles(0, 0, TEX.spark, { lifespan: 1100, speedY: { min: -260, max: -120 }, speedX: { min: -160, max: 160 }, gravityY: 420, scale: { start: 0.8, end: 0.2 }, tint: [COLORS.green, COLORS.brass, COLORS.portalA, COLORS.portalB, COLORS.chalk], emitting: false });
    this.world.add([this.dust, this.confetti]);

    this.setupHud();
    this.setupTray();
    this.setupPlacePanel();
    this.setupActionButtons();
    this.setupDevPanel();

    this.refreshLayout();
    this.scale.on('resize', () => this.refreshLayout());

    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => this.onPointerDown(p));
    this.input.on('pointermove', (p: Phaser.Input.Pointer) => this.onPointerMove(p));
    this.input.on('pointerup', (p: Phaser.Input.Pointer) => this.onPointerUp(p));
    this.input.on(
      'wheel',
      (_p: Phaser.Input.Pointer, _over: Phaser.GameObjects.GameObject[], dx: number, dy: number) =>
        this.onWheel(dx, dy)
    );
    // DEV: 'H' toggles the hit-area visualizer.
    if (DEV_HITVIZ) {
      this.input.keyboard?.on('keydown-H', () => {
        this.hitVizOn = !this.hitVizOn;
        this.hitViz.setVisible(this.hitVizOn);
        this.hitVizText.setVisible(this.hitVizOn);
        if (!this.hitVizOn) this.hitViz.clear();
      });
    }
    // Esc cancels placement (desktop).
    this.input.keyboard?.on('keydown-ESC', () => {
      if (this.machine.selected) this.cancelPlacement();
    });

    void this.loadState();
    void this.loadDailyReport();
  }

  // ======================================================================
  // board
  // ======================================================================

  private setupBoard(): void {
    const bg = this.add.rectangle(WORLD_WIDTH / 2, WORLD_HEIGHT / 2, WORLD_WIDTH, WORLD_HEIGHT, COLORS.bgBoard);

    const grid = this.add.graphics();
    grid.lineStyle(1, COLORS.gridMinor, 0.5);
    for (let x = 0; x <= WORLD_WIDTH; x += GRID_MINOR) grid.lineBetween(x, 0, x, WORLD_HEIGHT);
    for (let y = 0; y <= WORLD_HEIGHT; y += GRID_MINOR) grid.lineBetween(0, y, WORLD_WIDTH, y);
    grid.lineStyle(1.5, COLORS.gridMajor, 0.6);
    for (let x = 0; x <= WORLD_WIDTH; x += GRID_MAJOR) grid.lineBetween(x, 0, x, WORLD_HEIGHT);
    for (let y = 0; y <= WORLD_HEIGHT; y += GRID_MAJOR) grid.lineBetween(0, y, WORLD_WIDTH, y);

    // Riveted metal borders around the world edges.
    const borders = this.add.graphics();
    const t = 14;
    borders.fillStyle(COLORS.steelDark, 1);
    borders.fillRect(0, 0, WORLD_WIDTH, t);
    borders.fillRect(0, WORLD_HEIGHT - t, WORLD_WIDTH, t);
    borders.fillRect(0, 0, t, WORLD_HEIGHT);
    borders.fillRect(WORLD_WIDTH - t, 0, t, WORLD_HEIGHT);
    borders.fillStyle(COLORS.rivet, 0.9);
    for (let x = 20; x < WORLD_WIDTH; x += 64) {
      borders.fillCircle(x, t / 2, 2.5);
      borders.fillCircle(x, WORLD_HEIGHT - t / 2, 2.5);
    }
    for (let y = 20; y < WORLD_HEIGHT; y += 64) {
      borders.fillCircle(t / 2, y, 2.5);
      borders.fillCircle(WORLD_WIDTH - t / 2, y, 2.5);
    }

    // Spawn chute: a small brass funnel above the release point.
    const chute = this.add.graphics();
    chute.fillStyle(COLORS.brass, 1);
    chute.fillRect(SPAWN.x - 34, SPAWN.y - 46, 8, 44);
    chute.fillRect(SPAWN.x + 18, SPAWN.y - 46, 8, 44);
    chute.fillStyle(COLORS.brassDark, 1);
    chute.fillRect(SPAWN.x - 34, SPAWN.y - 46, 60, 6);

    // Goal basket: a glowing green bracket.
    this.goalGlow = this.add.image(GOAL.x, GOAL.y, TEX.glowGreen).setDisplaySize(GOAL_RADIUS * 4, GOAL_RADIUS * 4);
    const basket = this.add.graphics();
    basket.lineStyle(6, COLORS.green, 1);
    basket.beginPath();
    basket.moveTo(GOAL.x - GOAL_RADIUS, GOAL.y - GOAL_RADIUS);
    basket.lineTo(GOAL.x - GOAL_RADIUS, GOAL.y + GOAL_RADIUS);
    basket.lineTo(GOAL.x + GOAL_RADIUS, GOAL.y + GOAL_RADIUS);
    basket.lineTo(GOAL.x + GOAL_RADIUS, GOAL.y - GOAL_RADIUS);
    basket.strokePath();
    this.tweens.add({ targets: this.goalGlow, scale: this.goalGlow.scale * 1.15, alpha: 0.6, duration: 1100, yoyo: true, repeat: -1, ease: 'Sine.inOut' });

    this.world.add([bg, grid, this.goalGlow, basket, chute, borders]);
  }

  // ======================================================================
  // server state + rendering
  // ======================================================================

  private async loadState(): Promise<void> {
    try {
      const res = await this.timedFetch('/api/machine-state');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.state = (await res.json()) as MachineStateResponse;
    } catch (err) {
      console.error('machine-state fetch failed:', err);
      this.showToast('offline preview — server unavailable');
    }
    this.redrawParts();
    this.refreshTray();
    this.updateHud();
  }

  private redrawParts(): void {
    for (const pv of this.placedViews) pv.view.destroy();
    this.placedViews = [];
    for (const part of this.state?.parts ?? []) this.addPartView(part);
  }

  /** Build + register the view for one part (used by redraw and optimistic add). */
  private addPartView(part: PlacedPart): void {
    const view = buildPartView(this, part.type, {
      x: part.x,
      y: part.y,
      rotation: part.rotation,
      ...(part.x2 !== undefined ? { x2: part.x2 } : {}),
      ...(part.y2 !== undefined ? { y2: part.y2 } : {}),
    });
    this.partsLayer.add(view.root);
    this.placedViews.push({
      view,
      type: part.type,
      x: part.x,
      y: part.y,
      ...(part.x2 !== undefined ? { x2: part.x2 } : {}),
      ...(part.y2 !== undefined ? { y2: part.y2 } : {}),
      footprint: PART_CATALOG[part.type].footprintRadius,
      cooldown: 0,
      triggered: false,
    });
  }

  /** fetch() wrapper that logs request duration when DEV_PERF is on. */
  private async timedFetch(url: string, opts?: RequestInit): Promise<Response> {
    const t0 = performance.now();
    try {
      return await fetch(url, opts);
    } finally {
      if (DEV_PERF) console.log(`[fetch] ${url} ${(performance.now() - t0).toFixed(0)}ms`);
    }
  }

  private updateHud(): void {
    const remaining = this.state?.remainingPoints ?? DAILY_POINTS;
    const portals = this.state?.portalsPlacedToday ?? 0;
    this.pointsChipText.setText(`⚙ ${remaining}/${DAILY_POINTS} pts`);
    this.dayChipText.setText(`${this.state?.day ?? 'preview'}  ·  ${portals}/1 portal`);
  }

  private async loadDailyReport(): Promise<void> {
    try {
      const res = await this.timedFetch('/api/daily-report');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as DailyReportResponse;
      this.dailyReport = data.report;
      this.nextRunUtc = data.nextRunUtc;
    } catch (err) {
      console.error('daily-report fetch failed:', err);
    }
    this.lastBannerSec = -1; // force a redraw
    this.updateBanner();
  }

  /** Outcome summary + live countdown to the next official run. */
  private updateBanner(): void {
    const remainMs = Math.max(0, this.nextRunUtc - Date.now());
    const sec = Math.floor(remainMs / 1000);
    if (sec === this.lastBannerSec) return; // once per second
    this.lastBannerSec = sec;

    const countdown = this.nextRunUtc
      ? `${String(Math.floor(sec / 3600)).padStart(2, '0')}:${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`
      : '—';

    const r = this.dailyReport;
    let summary = 'no official run yet';
    if (r) {
      if (r.solved) {
        summary = `Lv ${r.level} SOLVED 🎉`;
      } else {
        let trend = '';
        if (r.previousDistance !== null) {
          trend = r.distanceToGoal < r.previousDistance ? ' ▲' : r.distanceToGoal > r.previousDistance ? ' ▼' : ' =';
        }
        summary = `Lv ${r.level} · ${r.distanceToGoal}u to goal${trend}`;
      }
    }
    this.bannerText.setText(`${summary}  ·  next run ${countdown}`);
  }

  /**
   * Regression guard for the orphaned-tween leak (this session's 2s-latency
   * bug): part views register looping tweens; destroying only `root` leaves them
   * running forever and eventually starves input. A healthy board has well under
   * ~120 active tweens; warn loudly (once per ~4s) if it balloons.
   */
  private checkTweenLeak(): void {
    this.tweenLeakFrame++;
    if (DEV_PERF && this.tweenLeakFrame % 15 === 0) {
      const active = this.tweens.getTweens().length;
      const fps = Math.round(this.game.loop.actualFps);
      this.perfText.setText(
        `FPS ${fps} · in→handler ${this.lastInputLatency.toFixed(0)}ms · tweens ${active}`
      );
    }
    if (this.tweenLeakFrame % 240 !== 0) return;
    const active = this.tweens.getTweens().length;
    if (active > 400) {
      console.warn(
        `[MachineSim] TWEEN LEAK: ${active} active tweens — a part view was destroyed with root.destroy() instead of view.destroy(). This starves input.`
      );
    }
  }

  /**
   * DEV hit-area visualizer. Walks the display list for every object with an
   * enabled Rectangle hit area, transforms its hit-rect into screen space and
   * draws it. Colors encode the failure modes we're hunting:
   *  - cyan   = live, on-screen interactive rect (normal)
   *  - orange = interactive but NOT rendered (hidden/alpha-0 or hidden ancestor)
   *             — a phantom hit area that still eats taps (input-starvation bug)
   *  - magenta (thick) = its AABB overlaps another live rect — competing hit
   *             targets, where hit-test order decides who wins the tap.
   * Redrawn every frame so panel slides / tray scroll stay accurate.
   */
  private drawHitViz(): void {
    const g = this.hitViz;
    g.clear();

    type Hit = { pts: Phaser.Math.Vector2[]; minX: number; minY: number; maxX: number; maxY: number; rendered: boolean; overlap: boolean };
    const hits: Hit[] = [];
    const mat = new Phaser.GameObjects.Components.TransformMatrix();

    const walk = (obj: Phaser.GameObjects.GameObject, ancestorsVisible: boolean): void => {
      const any = obj as unknown as {
        input?: Phaser.Types.Input.InteractiveObject;
        visible?: boolean;
        alpha?: number;
        list?: Phaser.GameObjects.GameObject[];
        getWorldTransformMatrix?: (t?: Phaser.GameObjects.Components.TransformMatrix) => Phaser.GameObjects.Components.TransformMatrix;
      };
      const selfVisible = ancestorsVisible && any.visible !== false && (any.alpha ?? 1) > 0;
      const hitArea = any.input?.hitArea as Phaser.Geom.Rectangle | undefined;
      if (any.input?.enabled && hitArea instanceof Phaser.Geom.Rectangle && any.getWorldTransformMatrix) {
        any.getWorldTransformMatrix(mat);
        const corners: [number, number][] = [
          [hitArea.x, hitArea.y],
          [hitArea.x + hitArea.width, hitArea.y],
          [hitArea.x + hitArea.width, hitArea.y + hitArea.height],
          [hitArea.x, hitArea.y + hitArea.height],
        ];
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        const pts = corners.map(([x, y]) => {
          const v = mat.transformPoint(x, y, new Phaser.Math.Vector2()) as Phaser.Math.Vector2;
          minX = Math.min(minX, v.x);
          minY = Math.min(minY, v.y);
          maxX = Math.max(maxX, v.x);
          maxY = Math.max(maxY, v.y);
          return v;
        });
        hits.push({ pts, minX, minY, maxX, maxY, rendered: selfVisible, overlap: false });
      }
      if (any.list) for (const child of any.list) walk(child, selfVisible);
    };
    for (const child of this.children.list) walk(child, true);

    // AABB overlap flags among on-screen rects only.
    let overlapCount = 0;
    for (const a of hits) {
      if (!a.rendered) continue;
      for (const b of hits) {
        if (a === b || !b.rendered) continue;
        if (a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY) {
          a.overlap = true;
          break;
        }
      }
    }

    let phantom = 0;
    for (const h of hits) {
      let color = 0x00e5ff; // cyan: normal
      let width = 1;
      if (!h.rendered) {
        color = 0xff9500; // orange: phantom hit area
        phantom++;
      } else if (h.overlap) {
        color = 0xff2bd6; // magenta: overlapping live targets
        width = 2;
        overlapCount++;
      }
      g.lineStyle(width, color, 0.9);
      g.fillStyle(color, 0.08);
      g.fillPoints(h.pts, true);
      g.strokePoints(h.pts, true, true);
    }

    this.hitVizText.setText(`HITVIZ(H) ${hits.length} rects · ${overlapCount} overlapping · ${phantom} phantom`);
  }

  private showToast(msg: string): void {
    this.toast.setText(msg).setAlpha(1);
    this.tweens.killTweensOf(this.toast);
    this.tweens.add({ targets: this.toast, alpha: 0, delay: 1800, duration: 600 });
  }

  // ======================================================================
  // placement flow
  // ======================================================================

  /**
   * Enter placement. `drag` = the gesture is already dragging (came off a card
   * drag), so the ghost starts following; otherwise it's a tap and the ghost is
   * dropped locked at (x, y).
   */
  private beginPlacement(type: PlaceablePartType, x: number, y: number, drag: boolean): void {
    if (this.playing) return;
    this.machine.select(type, x, y, drag);
    this.buildGhost();
    this.showToast(
      type === 'portal'
        ? 'drag ENTRY onto the board, release, then grab again for EXIT'
        : drag
          ? 'drag onto the board & release, then Confirm'
          : 'drag the ghost to place it, then Confirm'
    );
    this.evaluateGhost();
    this.highlightSelectedCard(type);
    this.syncPanel();
    this.updateChevrons();
  }

  private cancelPlacement(): void {
    this.machine.cancel();
    this.ghostView?.destroy();
    this.ghostView = null;
    this.guide.clear();
    this.rotArrow.setVisible(false);
    this.rotText.setVisible(false);
    this.inputMode = 'none';
    this.pendingCardType = null;
    this.syncPanel();
    this.highlightSelectedCard(null);
    this.updateChevrons();
  }

  /** Panel is shown only in the LOCKED state (hidden while dragging/idle). */
  private syncPanel(): void {
    this.showPlacePanel(this.machine.locked);
  }

  // --- rotation indicator -------------------------------------------------

  private buildRotArrow(): void {
    const g = this.add.graphics();
    // An arrow pointing along the part's +x (its rotation) in world units.
    g.lineStyle(4, COLORS.chalk, 0.95).lineBetween(0, 0, 54, 0);
    g.fillStyle(COLORS.chalk, 0.95).fillTriangle(54, -9, 54, 9, 70, 0);
    this.rotArrow = this.add.container(0, 0, [g]).setVisible(false);
  }

  /** Show the arrow + degree readout for a rotatable ghost; hide otherwise. */
  private updateRotationIndicator(): void {
    const g = this.machine.ghost;
    const show = !!g && PART_CATALOG[g.type].rotatable;
    this.rotArrow.setVisible(show);
    if (g && show) {
      this.rotArrow.setRotation(g.rotation);
      const deg = Math.round((g.rotation * 180) / Math.PI);
      this.rotText.setText(`${deg}°`).setVisible(true);
    } else {
      this.rotText.setVisible(false);
    }
  }

  /**
   * Build the ghost object ONCE (per selection / portal-stage / type change).
   * Repositioning during moves goes through syncGhost(), which never rebuilds a
   * non-portal ghost — the old code rebuilt (destroy + recreate + new tweens)
   * on every pointer move, which flooded the scene and made controls feel dead.
   */
  private buildGhost(): void {
    this.ghostView?.destroy();
    const g = this.machine.ghost;
    if (!g) {
      this.ghostView = null;
      return;
    }
    this.ghostView = buildPartView(this, g.type, {
      x: g.x,
      y: g.y,
      rotation: g.rotation,
      ...(g.x2 !== undefined ? { x2: g.x2 } : {}),
      ...(g.y2 !== undefined ? { y2: g.y2 } : {}),
    });
    this.ghostView.root.setAlpha(0.7);
    this.ghostLayer.add(this.ghostView.root);
    this.ghostTarget = { x: g.x, y: g.y };
    this.ghostView.root.setPosition(g.x, g.y);
    this.updateRotationIndicator();
  }

  /**
   * Reflect the machine's ghost into the view. Position eases via the lerp
   * target; ROTATION is applied directly and immediately here (a discrete
   * control) so it can never be lost to update-loop timing — this was the
   * rotation bug: rotation only rode the position lerp toward `ghostTarget.rot`
   * and never had an explicit, verifiable apply.
   */
  private syncGhost(): void {
    const g = this.machine.ghost;
    if (!g || !this.ghostView) return;
    if (g.type === 'portal') {
      this.buildGhost();
    } else {
      this.ghostTarget = { x: g.x, y: g.y };
      this.ghostView.root.setRotation(g.rotation);
    }
    this.updateRotationIndicator();
    this.evaluateGhost();
  }

  /** Convert a screen pointer to the ghost's world point (lifted on touch). */
  private pointerGhostWorld(p: Phaser.Input.Pointer): {
    wx: number;
    wy: number;
    fingerWy: number;
    touch: boolean;
  } {
    const touch = p.wasTouch;
    const wx = (p.x - this.cam.ox) / this.cam.scale;
    const fingerWy = (p.y - this.cam.oy) / this.cam.scale;
    const wy = touch ? fingerWy - GHOST_LIFT / this.cam.scale : fingerWy;
    return { wx, wy, fingerWy, touch };
  }

  private drawGuide(x: number, fingerWy: number, ghostWy: number): void {
    this.guide.clear();
    this.guide.lineStyle(2, COLORS.chalk, 0.5);
    this.guide.lineBetween(x, fingerWy, x, ghostWy);
    this.guide.fillStyle(COLORS.chalk, 0.6);
    this.guide.fillCircle(x, fingerWy, 4);
  }

  /** True when a screen point is on the board (above the place panel/tray). */
  private inBoardZone(p: Phaser.Input.Pointer): boolean {
    return p.y > this.boardTop && p.y < this.placePanelScreenTop();
  }

  private rotateGhost(delta = Math.PI / 12): void {
    if (!this.machine.rotate(delta)) return;
    this.syncGhost();
    this.assertRotationApplied();
  }

  /**
   * Regression guard: rotation is applied to the view directly in syncGhost
   * (setRotation, not a lerp), so the view MUST equal the machine state now.
   * If a future refactor drops back to lerp-only or the wrong node, this fires
   * loudly instead of the feature silently dying (it has died twice).
   */
  private assertRotationApplied(): void {
    const g = this.machine.ghost;
    if (
      g &&
      this.ghostView &&
      g.type !== 'portal' &&
      Math.abs(this.ghostView.root.rotation - g.rotation) > 1e-4
    ) {
      console.warn(
        `[MachineSim] ROTATION REGRESSION: machine=${g.rotation.toFixed(3)} view=${this.ghostView.root.rotation.toFixed(3)} — rotation not bound to the view.`
      );
    }
  }

  private nudge(dx: number, dy: number): void {
    if (this.machine.nudge(dx, dy)) this.syncGhost();
  }

  private ghostReq(): PlacePartRequest {
    const g = this.machine.ghost!;
    return {
      type: g.type,
      x: g.x,
      y: g.y,
      rotation: g.rotation,
      ...(g.x2 !== undefined ? { x2: g.x2 } : {}),
      ...(g.y2 !== undefined ? { y2: g.y2 } : {}),
    };
  }

  private evaluateGhost(): void {
    const g = this.machine.ghost;
    if (!g || !this.state) return;
    const result = validatePlacement(this.ghostReq(), {
      existing: this.state.parts,
      yesterdayPath: this.state.yesterdayPath,
      pointsSpent: this.state.dailyPoints - this.state.remainingPoints,
      portalCountToday: this.state.portalsPlacedToday,
    });
    if (result.ok) {
      const surcharge = result.cost > PART_CATALOG[g.type].cost ? '  (1.5× path)' : '';
      this.costText.setText(`cost ${result.cost}${surcharge}`).setColor(CSS.green);
      this.ghostView?.root.setAlpha(0.75);
      this.setBtnEnabled(this.confirmBtn, true);
    } else {
      this.costText.setText(result.reason).setColor(CSS.red);
      this.ghostView?.root.setAlpha(0.4);
      this.setBtnEnabled(this.confirmBtn, false);
    }
  }

  /**
   * OPTIMISTIC confirm: the part appears and is debited INSTANTLY, then the POST
   * reconciles in the background — so placement never waits ~2s on the Devvit
   * round-trip. On rejection/failure we roll the board + points back and toast.
   */
  private async confirmPlacement(): Promise<void> {
    const g = this.machine.ghost;
    if (!g || !this.state || this.confirmBtn.container.getData('enabled') === false) return;
    const req = this.ghostReq();

    // Local validation gives us the cost for the optimistic debit.
    const check = validatePlacement(req, {
      existing: this.state.parts,
      yesterdayPath: this.state.yesterdayPath,
      pointsSpent: this.state.dailyPoints - this.state.remainingPoints,
      portalCountToday: this.state.portalsPlacedToday,
    });
    if (!check.ok) {
      this.showToast(`can't place: ${check.reason}`);
      return;
    }

    // Apply locally, immediately.
    const optimistic: PlacedPart = {
      id: `optimistic-${++this.optimisticSeq}`,
      type: g.type,
      x: g.x,
      y: g.y,
      rotation: g.rotation,
      authorUserId: 'me',
      authorUsername: 'you',
      placedDay: this.state.day,
      ...(g.x2 !== undefined ? { x2: g.x2 } : {}),
      ...(g.y2 !== undefined ? { y2: g.y2 } : {}),
    };
    const prevState = this.state;
    this.state = {
      ...prevState,
      parts: [...prevState.parts, optimistic],
      remainingPoints: prevState.remainingPoints - check.cost,
      portalsPlacedToday: prevState.portalsPlacedToday + (g.type === 'portal' ? 1 : 0),
    };
    this.cancelPlacement();
    this.addPartView(optimistic);
    this.landPart(optimistic);
    this.refreshTray();
    this.updateHud();
    this.showToast(`placed ${req.type} for ${check.cost} pts`);

    // Reconcile with the server in the background.
    try {
      const res = await this.timedFetch('/api/place-part', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(req),
      });
      const data = (await res.json()) as PlacePartResponse;
      if (data.status === 'ok') {
        // Authoritative state; the optimistic view already matches its position,
        // so just adopt the numbers (no redraw = no flash).
        this.state = data.state;
        this.refreshTray();
        this.updateHud();
      } else {
        this.rollbackPlacement(prevState, `rejected: ${data.reason}`);
      }
    } catch (err) {
      console.error('place-part failed:', err);
      this.rollbackPlacement(prevState, 'placement failed — rolled back');
    }
  }

  /** Undo an optimistic placement: restore prior state + board, toast why. */
  private rollbackPlacement(prevState: MachineStateResponse, msg: string): void {
    this.state = prevState;
    this.redrawParts(); // rebuild from restored parts (drops the optimistic one)
    this.refreshTray();
    this.updateHud();
    this.showToast(msg);
  }

  /** Thunk: the freshly placed part bounces in with a dust puff. */
  private landPart(placed: PlacedPart): void {
    const pv = this.placedViews.find((v) => v.x === placed.x && v.y === placed.y && v.type === placed.type);
    if (!pv) return;
    pv.view.root.setScale(1.35);
    this.tweens.add({ targets: pv.view.root, scale: 1, duration: 260, ease: 'Back.out' });
    this.dust.explode(10, placed.x, placed.y);
  }

  // ======================================================================
  // simulation / playback
  // ======================================================================

  private buildLevelParts(includeGhost: boolean): Part[] {
    const parts = placedToSimParts(this.state?.parts ?? []);
    const g = this.machine.ghost;
    if (includeGhost && g) {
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
    const tag = this.machine.selected ? ' +ghost' : '';
    this.showToast(`test run${tag} · ${result.outcome} · ${hashKeyframes(result.keyframes)}`);
    this.startPlayback(result.keyframes, result.outcome);
  }

  private async runOfficial(): Promise<void> {
    this.showToast('fetching official run…');
    try {
      const res = await this.timedFetch('/api/official-run');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { keyframes: Keyframe[]; outcome: SimOutcome; cached: boolean };
      this.showToast(`official · ${data.cached ? 'cached' : 'fresh'} · ${data.outcome}`);
      this.startPlayback(data.keyframes, data.outcome);
    } catch (err) {
      console.error('official run fetch failed:', err);
      this.showToast('official run unavailable (needs server)');
    }
  }

  private startPlayback(keyframes: Keyframe[], outcome: SimOutcome): void {
    if (keyframes.length === 0) return;
    if (this.machine.selected) this.cancelPlacement();
    this.keyframes = keyframes;
    this.frame = 0;
    this.accumulator = 0;
    this.playing = true;
    this.playOutcome = outcome;
    for (const pv of this.placedViews) {
      pv.cooldown = 0;
      pv.triggered = false;
    }
    const first = keyframes[0]!;
    this.marble.setPosition(first.x, first.y);
  }

  private endPlayback(): void {
    this.playing = false;
    const kf = this.keyframes[this.frame];
    if (!kf) return;
    if (this.playOutcome === 'goal') this.celebrateGoal(kf.x, kf.y);
    else this.triggerFailure(kf.x, kf.y);
  }

  private spawnTrail(): void {
    const img = this.trail[this.trailIdx % this.trail.length];
    this.trailIdx++;
    if (!img) return;
    this.tweens.killTweensOf(img);
    img.setVisible(true).setPosition(this.marble.x, this.marble.y).setScale(this.marbleBaseScale * 0.8).setAlpha(0.5);
    this.tweens.add({ targets: img, alpha: 0, scale: this.marbleBaseScale * 0.2, duration: 420, onComplete: () => img.setVisible(false) });
  }

  private handlePartTouches(mx: number, my: number): void {
    for (const pv of this.placedViews) {
      if (pv.cooldown > 0) {
        pv.cooldown--;
        continue;
      }
      const reach = pv.footprint + MARBLE_RADIUS + 6;
      const near = this.dist2(mx, my, pv.x, pv.y) < reach * reach || (pv.x2 !== undefined && pv.y2 !== undefined && this.dist2(mx, my, pv.x2, pv.y2) < reach * reach);
      if (!near) continue;
      pv.view.flash();
      pv.cooldown = 16;
      if (pv.type === 'trampoline') {
        pv.view.trigger();
        this.squashMarble();
      } else if (pv.type === 'anvil' && !pv.triggered && my > pv.y) {
        pv.view.trigger();
        pv.triggered = true;
      }
    }
  }

  private squashMarble(): void {
    this.tweens.killTweensOf(this.marble);
    this.tweens.add({ targets: this.marble, scaleX: this.marbleBaseScale * 1.3, scaleY: this.marbleBaseScale * 0.7, duration: 90, yoyo: true, onComplete: () => this.marble.setScale(this.marbleBaseScale) });
  }

  private celebrateGoal(x: number, y: number): void {
    this.confetti.explode(60, x, y);
    this.tweens.add({ targets: this.goalGlow, scale: this.goalGlow.scale * 1.6, duration: 250, yoyo: true });
  }

  private triggerFailure(x: number, y: number): void {
    // Red flash overlay (screen space) + camera shake + ring at stuck point.
    const flash = this.add.rectangle(this.scale.width / 2, this.scale.height / 2, this.scale.width, this.scale.height, COLORS.red, 0.4);
    this.tweens.add({ targets: flash, alpha: 0, duration: 450, onComplete: () => flash.destroy() });
    this.tweens.add({ targets: this, shakeX: 10, duration: 60, yoyo: true, repeat: 4, onComplete: () => (this.shakeX = 0) });
    const ring = this.add.circle(x, y, MARBLE_RADIUS, 0x000000, 0).setStrokeStyle(4, COLORS.red);
    this.fxLayer.add(ring);
    this.tweens.add({ targets: ring, scale: 3, alpha: 0, duration: 600, onComplete: () => ring.destroy() });
  }

  private dist2(ax: number, ay: number, bx: number, by: number): number {
    const dx = ax - bx;
    const dy = ay - by;
    return dx * dx + dy * dy;
  }

  /**
   * Single scroll model: the tray content eases toward trayTargetX every frame.
   * Drag sets both directly; release flings the target; paging & wheel set the
   * target. Nothing tweens trayContent.x directly, so nothing fights this loop.
   */
  private updateTrayScroll(): void {
    if (this.inputMode !== 'trayScroll') {
      this.trayContent.x = Phaser.Math.Linear(this.trayContent.x, this.trayTargetX, TRAY_EASE);
    }
    this.updateChevrons();
  }

  /**
   * Ease the (non-portal) ghost POSITION toward its target so it never stutters
   * when the webview throttles move events. Rotation is applied directly in
   * syncGhost (not here) so it's instant and unambiguous.
   */
  private updateGhostLerp(): void {
    const g = this.machine.ghost;
    if (!g || !this.ghostView) return;
    const root = this.ghostView.root;
    if (g.type !== 'portal') {
      root.x = Phaser.Math.Linear(root.x, this.ghostTarget.x, GHOST_LERP);
      root.y = Phaser.Math.Linear(root.y, this.ghostTarget.y, GHOST_LERP);
      // Keep the rotation arrow pinned to the eased ghost position.
      if (this.rotArrow.visible) this.rotArrow.setPosition(root.x, root.y);
    }
    // Float the degree readout above the ghost, in readable screen space.
    if (this.rotText.visible) {
      const gx = g.type === 'portal' ? g.x : root.x;
      const gy = g.type === 'portal' ? g.y : root.y;
      this.rotText.setPosition(this.cam.ox + gx * this.cam.scale, this.cam.oy + gy * this.cam.scale - 30);
    }
  }

  override update(_time: number, delta: number): void {
    this.updateCamera();
    this.updateTrayScroll();
    this.updateGhostLerp();
    this.updateBanner();
    this.checkTweenLeak();
    if (this.hitVizOn) this.drawHitViz();
    if (!this.playing) return;

    let eff = delta;
    const remaining = this.keyframes.length - this.frame;
    if (this.playOutcome !== 'goal' && remaining < 30) eff *= 0.35; // slow-mo into failure

    this.accumulator += eff;
    while (this.accumulator >= FIXED_DELTA_MS) {
      this.accumulator -= FIXED_DELTA_MS;
      this.frame++;
      if (this.frame % 3 === 0) this.spawnTrail();
      if (this.frame >= this.keyframes.length) {
        this.frame = this.keyframes.length - 1;
        this.endPlayback();
        break;
      }
    }
    const kf = this.keyframes[this.frame];
    if (kf) {
      this.marble.setPosition(kf.x, kf.y);
      this.marbleShadow.setPosition(kf.x, kf.y + MARBLE_RADIUS + 2);
      this.handlePartTouches(kf.x, kf.y);
    }
  }

  // ======================================================================
  // camera
  // ======================================================================

  private idleCam(): Cam {
    const scale = this.fitScale;
    return {
      scale,
      ox: (this.scale.width - WORLD_WIDTH * scale) / 2,
      oy: this.boardTop + (this.boardAreaH - WORLD_HEIGHT * scale) / 2,
    };
  }

  private followCam(mx: number, my: number): Cam {
    const scale = this.fitScale * RUN_ZOOM;
    const ox = this.clampOffset(this.scale.width / 2 - mx * scale, 0, this.scale.width, WORLD_WIDTH * scale);
    const oy = this.clampOffset(
      this.boardTop + this.boardAreaH / 2 - my * scale,
      this.boardTop,
      this.boardTop + this.boardAreaH,
      WORLD_HEIGHT * scale
    );
    return { scale, ox, oy };
  }

  private clampOffset(desired: number, viewMin: number, viewMax: number, contentLen: number): number {
    const viewLen = viewMax - viewMin;
    if (contentLen <= viewLen) return viewMin + (viewLen - contentLen) / 2;
    return Phaser.Math.Clamp(desired, viewMax - contentLen, viewMin);
  }

  private updateCamera(): void {
    const target = this.playing ? this.followCam(this.marble.x, this.marble.y) : this.idleCam();
    const k = 0.12;
    this.cam.scale = Phaser.Math.Linear(this.cam.scale, target.scale, k);
    this.cam.ox = Phaser.Math.Linear(this.cam.ox, target.ox, k);
    this.cam.oy = Phaser.Math.Linear(this.cam.oy, target.oy, k);
    this.world.setScale(this.cam.scale).setPosition(this.cam.ox + this.shakeX, this.cam.oy);
  }

  // ======================================================================
  // ui: hud, tray, buttons, place panel
  // ======================================================================

  private setupHud(): void {
    const left = this.add.graphics();
    left.fillStyle(COLORS.panel, 0.9).fillRoundedRect(8, 7, 132, HUD_H - 14, 8);
    this.pointsChipText = this.add.text(20, HUD_H / 2, '', { fontFamily: 'Arial Black', fontSize: '15px', color: CSS.brass }).setOrigin(0, 0.5);

    this.dayChipRight = this.add.graphics();
    this.dayChipText = this.add.text(0, HUD_H / 2, '', { fontFamily: 'monospace', fontSize: '12px', color: CSS.dim }).setOrigin(1, 0.5);

    // Daily summary + countdown banner, pinned just under the HUD bar.
    this.bannerText = this.add
      .text(0, HUD_H + 3, '', { fontFamily: 'monospace', fontSize: '12px', color: CSS.chalk, backgroundColor: '#0d1b2acc', padding: { x: 8, y: 3 }, align: 'center' })
      .setOrigin(0.5, 0)
      .setDepth(DEPTH_ACTION);

    this.toast = this.add.text(0, HUD_H + 30, '', { fontFamily: 'monospace', fontSize: '13px', color: CSS.chalk, backgroundColor: '#0d1b2acc', padding: { x: 8, y: 3 } }).setOrigin(0.5, 0).setDepth(DEPTH_PANEL).setAlpha(0);

    // Screen-space degree readout that floats above the ghost (kept readable).
    this.rotText = this.add
      .text(0, 0, '', { fontFamily: 'Arial Black', fontSize: '13px', color: CSS.chalk, backgroundColor: '#0d1b2acc', padding: { x: 5, y: 2 } })
      .setOrigin(0.5, 1)
      .setDepth(DEPTH_PANEL)
      .setVisible(false);

    // DEV perf overlay (top-left, below HUD): FPS + input→handler latency.
    this.perfText = this.add
      .text(10, HUD_H + 26, '', { fontFamily: 'monospace', fontSize: '11px', color: '#7CFC00', backgroundColor: '#000000aa', padding: { x: 4, y: 2 } })
      .setOrigin(0, 0)
      .setDepth(DEPTH_PANEL + 2)
      .setVisible(DEV_PERF);

    // DEV hit-area visualizer overlay: highest depth so it draws over everything.
    this.hitViz = this.add.graphics().setDepth(DEPTH_PANEL + 50).setVisible(this.hitVizOn);
    this.hitVizText = this.add
      .text(10, HUD_H + 44, '', { fontFamily: 'monospace', fontSize: '10px', color: '#00e5ff', backgroundColor: '#000000cc', padding: { x: 4, y: 2 } })
      .setOrigin(0, 0)
      .setDepth(DEPTH_PANEL + 51)
      .setVisible(this.hitVizOn);
  }

  private dayChipRight!: Phaser.GameObjects.Graphics;

  private setupTray(): void {
    this.trayContent = this.add.container(0, 0);

    PART_TYPES.forEach((type) => {
      const card = this.makeCard(type);
      this.cards.push(card);
      this.trayContent.add(card);
    });

    // No geometry mask: Phaser 4 WebGL doesn't support container.setMask (it
    // warns and no-ops). The tray band is full width and cards only scroll
    // horizontally, so cards leaving either end are already clipped by the
    // canvas edge — the mask was doing nothing here.

    this.leftChevron = this.makeChevron(-1);
    this.rightChevron = this.makeChevron(1);
  }

  /**
   * A tappable end-of-tray chevron. dir -1 = left, 1 = right. Given a 44x44 hit
   * area and an explicit high depth so it wins hit-testing over the peeking card
   * beneath it (previously a 32px area under the card let taps hit the card).
   */
  private makeChevron(dir: number): Phaser.GameObjects.Container {
    const bg = this.add.circle(0, 0, 18, COLORS.bgDeep, 0.8).setStrokeStyle(1, COLORS.steelDark);
    const arrow = this.add.text(0, 0, dir < 0 ? '‹' : '›', { fontFamily: 'Arial Black', fontSize: '24px', color: CSS.chalk }).setOrigin(0.5, 0.55);
    const c = this.add.container(0, 0, [bg, arrow]).setAlpha(0).setDepth(DEPTH_CHEVRON);
    c.setSize(44, 44);
    c.setInteractive(new Phaser.Geom.Rectangle(-22, -22, 44, 44), Phaser.Geom.Rectangle.Contains);
    c.on('pointerup', () => {
      if (this.trayMoved) return; // was a drag, not a tap
      this.pageTray(dir);
    });
    return c;
  }

  private makeCard(type: PlaceablePartType): Phaser.GameObjects.Container {
    const e = PART_CATALOG[type];
    const w = CARD_W;
    const h = CARD_H;
    const bg = this.add.graphics();
    bg.fillStyle(COLORS.panel, 1).fillRoundedRect(-w / 2, -h / 2, w, h, 8);
    bg.lineStyle(2, e.color, 0.8).strokeRoundedRect(-w / 2, -h / 2, w, h, 8);

    const iconScale = 40 / Math.max(e.width, e.height);
    const icon = buildPartView(this, type, type === 'portal' ? { x: -14, y: -6, rotation: 0, x2: 14, y2: -6 } : { x: 0, y: -8, rotation: 0 });
    icon.root.setScale(iconScale);

    const label = this.add.text(0, h / 2 - 20, e.label, { fontFamily: 'monospace', fontSize: '9px', color: CSS.chalk }).setOrigin(0.5);
    const coin = this.add.circle(w / 2 - 12, -h / 2 + 12, 11, COLORS.brassDark).setStrokeStyle(2, COLORS.brassLight);
    const coinText = this.add.text(w / 2 - 12, -h / 2 + 12, `${e.cost}`, { fontFamily: 'Arial Black', fontSize: '12px', color: '#1a1200' }).setOrigin(0.5);
    const glow = this.add.graphics().setVisible(false);
    glow.lineStyle(3, COLORS.green, 1).strokeRoundedRect(-w / 2 - 2, -h / 2 - 2, w + 4, h + 4, 10);

    const card = this.add.container(0, 0, [glow, bg, icon.root, label, coin, coinText]);
    card.setData('type', type);
    card.setData('coinText', coinText);
    card.setData('glow', glow);
    card.setSize(w, h);
    // No per-card input handler: press/drag/tap is resolved geometrically in the
    // scene's pointer routing (cardTypeAt) so a card press can flow into a drag.
    return card;
  }

  private refreshTray(): void {
    const remaining = this.state?.remainingPoints ?? DAILY_POINTS;
    const portals = this.state?.portalsPlacedToday ?? 0;
    for (const card of this.cards) {
      const type = card.getData('type') as PlaceablePartType;
      const e = PART_CATALOG[type];
      const affordable = e.cost <= remaining && !(type === 'portal' && portals >= 1);
      card.setData('affordable', affordable);
      card.setAlpha(affordable ? 1 : 0.4);
      const coinText = card.getData('coinText') as Phaser.GameObjects.Text;
      coinText.setColor(affordable ? '#1a1200' : CSS.red);
    }
  }

  private highlightSelectedCard(type: PlaceablePartType | null): void {
    for (const card of this.cards) {
      const glow = card.getData('glow') as Phaser.GameObjects.Graphics;
      const isSel = card.getData('type') === type;
      glow.setVisible(isSel);
      // Cards live inside trayContent (which sits at trayBaseY), so lift is local.
      card.y = isSel ? -8 : 0;
    }
  }

  private trayBaseY = 0;

  private setupActionButtons(): void {
    // ACTION_H - 12 = 44 (min touch target height).
    this.testBtn = this.makeButton('▶ TEST RUN', 132, ACTION_H - 12, COLORS.portalB, () => this.runLocalTest());
    this.officialBtn = this.makeButton('🏆 OFFICIAL', 132, ACTION_H - 12, 0x8a5cff, () => void this.runOfficial());
    this.testBtn.container.setDepth(DEPTH_ACTION);
    this.officialBtn.container.setDepth(DEPTH_ACTION);
  }

  // --- DEV TOOLS (remove before submission) --------------------------------
  // A 🛠 toggle in the HUD corner expanding to Reset points / Clear board,
  // hitting the moderator-guarded /api/dev/* endpoints for fast iteration.

  private setupDevPanel(): void {
    const bg = this.add.circle(0, 0, 18, COLORS.panel, 0.95).setStrokeStyle(1, COLORS.steelDark);
    const icon = this.add.text(0, 0, '🛠', { fontSize: '18px' }).setOrigin(0.5);
    this.devToggle = this.add.container(0, 0, [bg, icon]).setDepth(DEPTH_PANEL + 1);
    this.devToggle.setSize(44, 44);
    this.devToggle.setInteractive(new Phaser.Geom.Rectangle(-22, -22, 44, 44), Phaser.Geom.Rectangle.Contains);
    this.devToggle.on('pointerup', () => this.toggleDevPanel());

    const reset = this.makeButton('Reset points', 132, 40, COLORS.portalB, () => void this.runDevAction('reset-points'));
    const clear = this.makeButton('Clear board', 132, 40, COLORS.red, () => void this.runDevAction('clear-board'));
    reset.container.setPosition(0, 0);
    clear.container.setPosition(0, 46);
    this.devPanel = this.add
      .container(0, 0, [reset.container, clear.container])
      .setDepth(DEPTH_PANEL + 1)
      .setVisible(false);
    this.setGroupInteractive(this.devPanel, false); // hidden at start — no phantom hit areas
  }

  private toggleDevPanel(): void {
    this.devOpen = !this.devOpen;
    this.devPanel.setVisible(this.devOpen);
    this.setGroupInteractive(this.devPanel, this.devOpen);
  }

  private async runDevAction(action: 'reset-points' | 'clear-board'): Promise<void> {
    try {
      const res = await this.timedFetch(`/api/dev/${action}`, { method: 'POST' });
      if (res.status === 403) {
        this.showToast('dev: moderators only');
        return;
      }
      if (!res.ok) {
        this.showToast('dev: action failed');
        return;
      }
      this.showToast(action === 'reset-points' ? 'dev: points reset' : 'dev: board cleared');
      await this.loadState(); // re-fetch machine-state so the scene updates now
      if (this.machine.selected) this.evaluateGhost();
    } catch (err) {
      console.error(`dev ${action} failed:`, err);
      this.showToast('dev: action failed (server?)');
    }
  }

  private setupPlacePanel(): void {
    // Panel is 360x176 (half-height PANEL_HALF_H). All controls are >= 44px.
    const panelBg = this.add.graphics();
    panelBg.fillStyle(COLORS.panel, 0.97).fillRoundedRect(-180, -PANEL_HALF_H, 360, PANEL_HALF_H * 2, 14);
    panelBg.lineStyle(1, COLORS.steelDark, 1).strokeRoundedRect(-180, -PANEL_HALF_H, 360, PANEL_HALF_H * 2, 14);
    this.costText = this.add.text(0, -64, '', { fontFamily: 'monospace', fontSize: '14px', color: CSS.green }).setOrigin(0.5);

    // Nudge / rotate row (five 44x44 controls, centered).
    const rotate = this.makeButton('⟳', 44, 44, COLORS.steelDark, () => this.rotateGhost());
    const up = this.makeButton('▲', 44, 44, COLORS.steelDark, () => this.nudge(0, -4));
    const down = this.makeButton('▼', 44, 44, COLORS.steelDark, () => this.nudge(0, 4));
    const left = this.makeButton('◀', 44, 44, COLORS.steelDark, () => this.nudge(-4, 0));
    const right = this.makeButton('▶', 44, 44, COLORS.steelDark, () => this.nudge(4, 0));
    const cancel = this.makeButton('✕ Cancel', 150, 44, COLORS.red, () => this.cancelPlacement());
    this.confirmBtn = this.makeButton('✓ Confirm', 150, 44, COLORS.green, () => void this.confirmPlacement());

    left.container.setPosition(-100, -14);
    up.container.setPosition(-50, -14);
    down.container.setPosition(0, -14);
    right.container.setPosition(50, -14);
    rotate.container.setPosition(100, -14);
    cancel.container.setPosition(-90, 50);
    this.confirmBtn.container.setPosition(90, 50);

    this.placePanel = this.add.container(0, 0, [
      panelBg,
      this.costText,
      left.container,
      up.container,
      down.container,
      right.container,
      rotate.container,
      cancel.container,
      this.confirmBtn.container,
    ]);
    this.placePanel.setVisible(false).setDepth(DEPTH_PANEL);
    this.setGroupInteractive(this.placePanel, false); // hidden at start — no phantom hit areas
  }

  private showPlacePanel(show: boolean): void {
    if (show === this.panelVisible) return; // idempotent — don't re-tween
    this.panelVisible = show;
    // Enable on show; disable immediately on hide so the sliding-away panel
    // stops intercepting taps before it finishes animating off.
    this.setGroupInteractive(this.placePanel, show);
    this.tweens.killTweensOf(this.placePanel);
    if (show) {
      this.placePanel.setVisible(true);
      this.placePanel.y = this.placePanelHiddenY();
      this.tweens.add({ targets: this.placePanel, y: this.placePanelY, duration: 220, ease: 'Back.out' });
    } else {
      this.tweens.add({
        targets: this.placePanel,
        y: this.placePanelHiddenY(),
        duration: 180,
        onComplete: () => {
          if (!this.panelVisible) this.placePanel.setVisible(false);
        },
      });
    }
  }

  private placePanelY = 0;

  // ---- button factory with bevel + press state --------------------------

  private makeButton(label: string, w: number, h: number, fill: number, onClick: () => void): Btn {
    const bg = this.add.graphics();
    bg.fillStyle(fill, 1).fillRoundedRect(-w / 2, -h / 2, w, h, 10);
    bg.fillStyle(0xffffff, 0.14).fillRoundedRect(-w / 2 + 2, -h / 2 + 2, w - 4, h / 2.6, 8);
    const darken = this.add.graphics().setAlpha(0);
    darken.fillStyle(0x000000, 0.28).fillRoundedRect(-w / 2, -h / 2, w, h, 10);
    const txt = this.add.text(0, 0, label, { fontFamily: 'Arial Black', fontSize: '13px', color: '#ffffff' }).setOrigin(0.5);
    const container = this.add.container(0, 0, [bg, darken, txt]);
    container.setSize(w, h);
    container.setData('enabled', true);
    container.setInteractive(new Phaser.Geom.Rectangle(-w / 2, -h / 2, w, h), Phaser.Geom.Rectangle.Contains);
    const press = (on: boolean): void => {
      if (container.getData('enabled') === false) return;
      container.setScale(on ? 0.95 : 1);
      darken.setAlpha(on ? 1 : 0);
    };
    container.on('pointerdown', () => press(true));
    container.on('pointerout', () => press(false));
    container.on('pointerup', () => {
      press(false);
      if (container.getData('enabled') === false) return;
      onClick();
    });
    return { container, bg, darken };
  }

  private setBtnEnabled(btn: Btn, enabled: boolean): void {
    btn.container.setData('enabled', enabled);
    btn.container.setAlpha(enabled ? 1 : 0.4);
  }

  /**
   * Toggle the hit areas of every interactive descendant of a show/hide-able
   * group, so a hidden (or sliding-away) panel never swallows a tap meant for
   * the tray/buttons beneath it. Call with `false` when the group hides and
   * `true` when it shows — symmetric with visibility. (Chevrons self-guard in
   * setChevron; this covers the place panel and dev panel.)
   */
  private setGroupInteractive(root: Phaser.GameObjects.Container, enabled: boolean): void {
    const walk = (obj: Phaser.GameObjects.GameObject): void => {
      const any = obj as unknown as {
        input?: Phaser.Types.Input.InteractiveObject | null;
        list?: Phaser.GameObjects.GameObject[];
      };
      if (any.input) any.input.enabled = enabled;
      if (any.list) for (const child of any.list) walk(child);
    };
    for (const child of root.list) walk(child);
  }

  // ======================================================================
  // input routing
  // ======================================================================

  private onPointerDown(p: Phaser.Input.Pointer): void {
    // DEV: measure browser-event → handler latency (reveals input starvation).
    if (DEV_PERF && p.event) this.lastInputLatency = performance.now() - p.event.timeStamp;

    // SELECTED: pressing on/near the locked ghost grabs it to drag again.
    if (this.machine.selected) {
      if (this.machine.locked && this.inBoardZone(p) && this.pointerNearGhost(p)) {
        this.machine.grab();
        this.inputMode = 'placing';
        this.syncPanel(); // hide panel while dragging
        this.dragGhostTo(p);
      }
      return;
    }
    // IDLE: figure out what the tray-band press is for.
    if (p.y <= this.scale.height - TRAY_H) return;
    this.trayMoved = false;
    if (this.overChevron(p)) return; // let the chevron's own handler page it

    this.dragStartX = p.x;
    this.dragStartY = p.y;
    this.trayStartContentX = this.trayContent.x;
    this.trayLastPointerX = p.x;
    this.trayVel = 0;
    const type = this.cardTypeAt(p);
    if (type) {
      // Pressed a card: defer — up-drag places it, sideways-drag scrolls, tap selects.
      this.inputMode = 'pendingCard';
      this.pendingCardType = type;
    } else {
      // Pressed empty tray: scroll.
      this.inputMode = 'trayScroll';
    }
  }

  private onPointerMove(p: Phaser.Input.Pointer): void {
    if (this.inputMode === 'placing') {
      this.dragGhostTo(p);
      return;
    }
    if (this.inputMode === 'pendingCard') {
      const dx = p.x - this.dragStartX;
      const dy = p.y - this.dragStartY;
      if (Math.abs(dx) > DRAG_THRESH && Math.abs(dx) >= Math.abs(dy)) {
        // Sideways → scroll the tray.
        this.inputMode = 'trayScroll';
        this.trayScrollTo(p);
      } else if (Math.abs(dy) > DRAG_THRESH && this.pendingCardType) {
        // Up onto the board → pick the card up as a drag.
        const { wx, wy } = this.pointerGhostWorld(p);
        this.beginPlacement(this.pendingCardType, wx, wy, true);
        this.inputMode = 'placing';
        this.dragGhostTo(p);
      }
      return;
    }
    if (this.inputMode === 'trayScroll') this.trayScrollTo(p);
  }

  private onPointerUp(_p: Phaser.Input.Pointer): void {
    if (this.inputMode === 'placing') {
      // Release sets the ghost down (locked). Does NOT commit — Confirm does.
      this.machine.release();
      this.guide.clear();
      this.syncGhost();
      this.syncPanel(); // show panel
      if (this.machine.ghost?.type === 'portal' && !this.machine.isPortalComplete()) {
        this.showToast('grab again to drag the EXIT, then Confirm');
      }
    } else if (this.inputMode === 'pendingCard' && this.pendingCardType) {
      // A tap (no drag) selects into a locked ghost at board center.
      this.beginPlacement(this.pendingCardType, WORLD_WIDTH / 2, WORLD_HEIGHT / 2, false);
    } else if (this.inputMode === 'trayScroll') {
      this.trayTargetX = this.clampTray(this.trayContent.x + this.trayVel * TRAY_FLING);
    }
    this.inputMode = 'none';
    this.pendingCardType = null;
  }

  private onWheel(dx: number, dy: number): void {
    if (this.machine.selected) {
      // Wheel rotates the ghost (works in following AND locked).
      this.rotateGhost((dy > 0 ? 1 : -1) * (Math.PI / 24));
      return;
    }
    // Otherwise scroll the tray (horizontal wheel, or vertical/shift wheel).
    const amt = Math.abs(dx) > Math.abs(dy) ? dx : dy;
    this.trayTargetX = this.clampTray(this.trayTargetX - amt * 0.6);
  }

  /** Drag the ghost to follow a pointer (lifted 80px on touch, with a guide). */
  private dragGhostTo(p: Phaser.Input.Pointer): void {
    const { wx, wy, fingerWy, touch } = this.pointerGhostWorld(p);
    this.machine.drag(wx, wy);
    if (touch) this.drawGuide(wx, fingerWy, wy);
    else this.guide.clear();
    this.syncGhost();
  }

  private trayScrollTo(p: Phaser.Input.Pointer): void {
    this.trayMoved = true;
    this.trayVel = p.x - this.trayLastPointerX;
    this.trayLastPointerX = p.x;
    this.trayContent.x = this.clampTray(this.trayStartContentX + (p.x - this.dragStartX));
    this.trayTargetX = this.trayContent.x;
  }

  /** True when the pointer is on/near the ghost's active endpoint (grab test). */
  private pointerNearGhost(p: Phaser.Input.Pointer): boolean {
    const g = this.machine.ghost;
    if (!g) return false;
    const wx = (p.x - this.cam.ox) / this.cam.scale;
    const wy = (p.y - this.cam.oy) / this.cam.scale;
    const exit = g.type === 'portal' && g.portalStage === 'exit';
    const ax = exit ? (g.x2 ?? g.x) : g.x;
    const ay = exit ? (g.y2 ?? g.y) : g.y;
    const r = PART_CATALOG[g.type].footprintRadius + 40;
    return this.dist2(wx, wy, ax, ay) <= r * r;
  }

  /** The affordable card type under a tray-band pointer, or null. */
  private cardTypeAt(p: Phaser.Input.Pointer): PlaceablePartType | null {
    if (p.y < this.scale.height - TRAY_H) return null;
    for (let i = 0; i < this.cards.length; i++) {
      const screenX = this.trayContent.x + TRAY_EDGE + CARD_W / 2 + i * CARD_STRIDE;
      if (Math.abs(p.x - screenX) <= CARD_W / 2) {
        const card = this.cards[i];
        if (!card || card.getData('affordable') === false) return null;
        return card.getData('type') as PlaceablePartType;
      }
    }
    return null;
  }

  private overChevron(p: Phaser.Input.Pointer): boolean {
    const near = (c: Phaser.GameObjects.Container): boolean =>
      c.alpha > 0.1 && Math.abs(p.x - c.x) <= 24 && Math.abs(p.y - c.y) <= 24;
    return near(this.leftChevron) || near(this.rightChevron);
  }

  /** Page the tray by ~3 cards when a chevron is tapped. */
  private pageTray(dir: number): void {
    this.trayTargetX = this.clampTray(this.trayTargetX - dir * CARD_STRIDE * 3);
  }

  /** Board region excludes the place panel only while it's actually shown. */
  private placePanelScreenTop(): number {
    return this.panelVisible ? this.placePanelY - PANEL_HALF_H : this.scale.height;
  }

  private trayMinX(): number {
    const contentW = TRAY_EDGE * 2 + this.cards.length * CARD_STRIDE;
    return Math.min(0, this.scale.width - contentW);
  }

  private clampTray(x: number): number {
    return Phaser.Math.Clamp(x, this.trayMinX(), 0);
  }

  private updateChevrons(): void {
    const x = this.trayContent.x;
    // Hidden while placing (the tray is covered by the place panel then).
    const leftTarget = this.machine.selected || x >= -1 ? 0 : 0.9;
    const rightTarget = this.machine.selected || x <= this.trayMinX() + 1 ? 0 : 0.9;
    this.setChevron(this.leftChevron, leftTarget);
    this.setChevron(this.rightChevron, rightTarget);
  }

  /**
   * Ease a chevron's alpha and, crucially, disable its hit area when faded out
   * so an invisible chevron never swallows a tap meant for the card beneath it.
   */
  private setChevron(chevron: Phaser.GameObjects.Container, target: number): void {
    const a = Phaser.Math.Linear(chevron.alpha, target, 0.3);
    chevron.setAlpha(a);
    if (chevron.input) chevron.input.enabled = a > 0.1;
  }

  // ======================================================================
  // layout
  // ======================================================================

  private refreshLayout(): void {
    const { width, height } = this.scale;
    this.cameras.resize(width, height);

    this.boardTop = HUD_H;
    this.boardAreaH = Math.max(120, height - HUD_H - ACTION_H - TRAY_H);
    this.fitScale = Math.min(width / WORLD_WIDTH, this.boardAreaH / WORLD_HEIGHT);

    if (!this.playing) {
      this.cam = this.idleCam();
      this.world.setScale(this.cam.scale).setPosition(this.cam.ox, this.cam.oy);
    }

    // HUD
    this.dayChipRight.clear();
    this.dayChipRight.fillStyle(COLORS.panel, 0.9).fillRoundedRect(width - 200, 7, 192, HUD_H - 14, 8);
    this.dayChipText.setPosition(width - 16, HUD_H / 2);
    this.bannerText.setPosition(width / 2, HUD_H + 3);
    this.toast.setPosition(width / 2, HUD_H + 30);

    // DEV TOOLS (remove before submission): 🛠 toggle + panel, top-right corner.
    this.devToggle.setPosition(width - 26, HUD_H + 26);
    this.devPanel.setPosition(width - 82, HUD_H + 64);

    // Action buttons row (just above the tray).
    const actionY = height - TRAY_H - ACTION_H / 2;
    this.testBtn.container.setPosition(width / 2 - 72, actionY);
    this.officialBtn.container.setPosition(width / 2 + 72, actionY);

    // Tray band along the bottom. Cards are children of trayContent (at
    // trayBaseY); only their x is laid out here — y (lift) is set on selection.
    // Stride is fixed so ~4.5 cards show at 375px (the half-card is the peek).
    this.trayBaseY = height - TRAY_H / 2;
    this.trayContent.y = this.trayBaseY;
    this.cards.forEach((card, i) => {
      card.x = TRAY_EDGE + CARD_W / 2 + i * CARD_STRIDE;
    });
    this.trayContent.x = this.clampTray(this.trayContent.x);
    this.trayTargetX = this.trayContent.x;

    // Chevron affordances pinned to the tray band edges.
    this.leftChevron.setPosition(24, this.trayBaseY);
    this.rightChevron.setPosition(width - 24, this.trayBaseY);
    this.updateChevrons();

    // Place panel sits just above the action row so the board stays usable and
    // TEST/OFFICIAL remain tappable during placement.
    this.placePanelY = height - TRAY_H - ACTION_H - PANEL_HALF_H - 8;
    this.placePanel.setPosition(width / 2, this.placePanel.visible ? this.placePanelY : this.placePanelHiddenY());
  }

  private placePanelHiddenY(): number {
    return this.scale.height + PANEL_HALF_H + 20;
  }
}

type Btn = {
  container: Phaser.GameObjects.Container;
  bg: Phaser.GameObjects.Graphics;
  darken: Phaser.GameObjects.Graphics;
};
