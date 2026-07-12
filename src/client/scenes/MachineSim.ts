import { Scene } from 'phaser';
import * as Phaser from 'phaser';
import type { Keyframe, SimOutcome } from '../../shared/sim/types';
import {
  simulate,
  hashKeyframes,
  FIXED_DELTA_MS,
  WORLD_WIDTH,
  WORLD_HEIGHT,
  MARBLE_RADIUS,
  GOAL_RADIUS,
  SPAWN,
  GOAL,
  getLevel,
  buildRunLevel,
  seedForDay,
  levelBodies,
  partBodies,
} from '../../shared/sim';
import { LAUNCH_PARTS, PART_CATALOG, type PlaceablePartType } from '../../shared/catalog';
import { type PlacedPart } from '../../shared/placement';
import { validatePlacement, type PlacementContext } from '../../shared/economy';
import type {
  MachineStateResponse,
  MachineVersionResponse,
  OfficialRunResponse,
  PlacePartRequest,
  PlacePartResponse,
  DailyReportResponse,
  DailyRunReport,
  SoundPrefResponse,
} from '../../shared/api';
import { COLORS, CSS, GRID_MINOR, GRID_MAJOR } from '../render/theme';
import { generateTextures, TEX } from '../render/textures';
import { buildPartView, type PartView } from '../render/partViews';
import { PlacementMachine } from '../placement/machine';
import { SFX } from '../audio/sound';

const HUD_H = 46;
const ACTION_H = 56;
const TRAY_H = 96;
const GHOST_LIFT = 80; // ghost floats this many screen px above the FINGER (touch only)
const RUN_ZOOM = 1.4;
const GHOST_LERP = 0.4; // ghost eases toward its target (smooths throttled moves)
const DRAG_THRESH = 12; // px before a card press commits to place (vertical) vs scroll (horizontal)

// Direct-manipulation rotation (selection ring + one handle), all in SCREEN px.
const RING_PAD = 12; // selection-ring outline padding around the part
const HANDLE_STEM = 40; // gap from the part's top edge up to the handle
const HANDLE_R = 13; // handle visual radius
const HANDLE_HIT = 44; // handle hit-area size (min touch target; top-left origin)
const ROT_SNAP = Math.PI / 12; // snap rotation to 15° increments …
const ROT_SNAP_TOL = (4 * Math.PI) / 180; // … when within 4° of one

// Floating ✓/✕ chips beside the selected part.
const CHIP_R = 22; // chip half-size = the 44px touch target
const CHIP_GAP = 14; // gap from the part edge to the chip cluster
const CHIP_STACK = 26; // vertical offset of each chip from the part centre
const CHIP_DELAY_MS = 150; // fade chips back this long after a drag/rotate ends
const TRAY_EASE = 0.2; // tray content eases toward its scroll target each frame
const TRAY_FLING = 9; // release velocity -> fling distance multiplier

// Tray sizing. Sized so all 5 launch cards fit a 375px portrait webview with no
// scrolling: contentW = 2*EDGE + 5*STRIDE = 371 <= 375, and STRIDE >= CARD_W so
// adjacent card tap-zones never overlap (verified by the tray-bounds math).
const CARD_W = 64;
const CARD_H = 78;
const CARD_STRIDE = 71;
const TRAY_EDGE = 8; // left/right content padding

// Input depths so the action row / place panel win hit-testing over the tray.
const DEPTH_ACTION = 8;
const DEPTH_PANEL = 20;

// Bright blueprint cyan for fixed level terrain (seedParts) — reads as drawn ON
// the blueprint grid, unmistakably distinct from the brass player parts.
const BLUEPRINT = 0x5cc8ff;

// DEV TOOLS (remove before submission): perf overlay (FPS + input→handler
// latency) and per-fetch duration logging, to diagnose input latency.
const DEV_PERF = true;

// DEV TOOLS (remove before submission): hit-area visualizer. Draws every
// interactive object's hit-rect in screen space so overlapping / oversized /
// phantom (hidden-but-still-interactive) hit areas are visible. Toggle with
// the 'H' key at runtime. Tests the input-starvation / hit-area-overlap
// hypothesis behind the ~2s button latency.
const DEV_HITVIZ = true;

// DEV TOOLS (remove before submission): physics-ghost overlay. Draws every sim
// body's outline (walls + seed scaffolding + placed parts) over the board so a
// physics/visual mismatch — the marble bouncing where nothing is drawn — is
// visible on sight. Toggle with the 'P' key at runtime.
const DEV_PHYSVIZ = true;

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
  /** Fixed level scaffolding (seedParts) drawn as blueprint terrain (not parts). */
  private seedGfx!: Phaser.GameObjects.Graphics;
  private seedLevel = -1; // level whose seedParts are currently drawn
  private marble!: Phaser.GameObjects.Image;
  private marbleShadow!: Phaser.GameObjects.Ellipse;
  private marbleBaseScale = 1;
  /** Gentle idle bob at the spawn chute; killed while a run plays. */
  private marbleBob: Phaser.Tweens.Tween | null = null;
  /** Pending post-run "return to spawn" timer, so a new run can cancel it. */
  private runResetTimer: Phaser.Time.TimerEvent | undefined = undefined;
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

  // Selection ring + rotation handle (screen space, positioned each frame over
  // the ghost). The whole ring rotates with the part so the handle orbits the
  // centre; dragging the handle drives machine.setRotation().
  private selRing!: Phaser.GameObjects.Container;
  private ringGfx!: Phaser.GameObjects.Graphics;
  private handle!: Phaser.GameObjects.Container;
  private rotText!: Phaser.GameObjects.Text;
  /** Offset between the part angle and the pointer angle when the handle grab began. */
  private rotGrabOffset = 0;
  /** Last 15° snap index landed on, so the tick pulse fires once per detent. */
  private lastSnapIndex = NaN;

  // input routing / tray scrolling
  private inputMode: 'none' | 'pendingCard' | 'placing' | 'trayScroll' | 'rotating' = 'none';
  private pendingCardType: PlaceablePartType | null = null;
  private dragStartX = 0;
  private dragStartY = 0;
  private trayStartContentX = 0;
  private trayLastPointerX = 0;
  private trayVel = 0;
  private trayTargetX = 0;

  // Floating ✓/✕ chips near the selected part (replaces the docked panel).
  private chipGroup!: Phaser.GameObjects.Container;
  private confirmChip!: Phaser.GameObjects.Container;
  private cancelChip!: Phaser.GameObjects.Container;
  private chipsVisible = false;
  /** Chips fade back in only after this scene-clock time (a ~150ms post-drag delay). */
  private chipReadyAt = 0;
  /** Last known ghost validity, so the ✓ chip pulses once on invalid→valid. */
  private lastGhostValid = false;
  /** A press on empty board with a valid ghost confirms on release (if not dragged). */
  private pendingEmptyConfirm = false;

  // Multiplayer freshness
  /** true while our own place-part POST is in flight — pauses remote merges. */
  private placementInFlight = false;
  /** last board version id we've reconciled, to detect others' placements. */
  private lastKnownPartId: string | null = null;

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

  // DEV physics-ghost overlay (draws sim bodies over the board, in world space)
  private physViz!: Phaser.GameObjects.Graphics;
  private physVizOn = false;

  // Every makeButton container, for the DEV miss-logger. lastButtonFireAt is the
  // performance.now() of the most recent button activation.
  private buttons: Phaser.GameObjects.Container[] = [];
  private lastButtonFireAt = -1;
  private optimisticSeq = 0;
  private pointsChipText!: Phaser.GameObjects.Text;
  private dayChipText!: Phaser.GameObjects.Text;
  private trayContent!: Phaser.GameObjects.Container;
  private cards: Phaser.GameObjects.Container[] = [];
  private costText!: Phaser.GameObjects.Text;
  private testBtn!: Btn;
  private officialBtn!: Btn;
  private soundToggle!: Phaser.GameObjects.Container;
  private soundIcon!: Phaser.GameObjects.Text;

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

    this.seedGfx = this.add.graphics(); // blueprint terrain (seedParts)
    this.trailLayer = this.add.container(0, 0);
    this.partsLayer = this.add.container(0, 0);
    this.ghostLayer = this.add.container(0, 0);
    this.fxLayer = this.add.container(0, 0);
    this.guide = this.add.graphics();
    this.physViz = this.add.graphics().setDepth(50).setVisible(false); // dev physics overlay

    this.marbleShadow = this.add.ellipse(SPAWN.x, SPAWN.y + MARBLE_RADIUS, MARBLE_RADIUS * 2.2, MARBLE_RADIUS * 0.9, 0x000000, 0.35);
    this.marble = this.add.image(SPAWN.x, SPAWN.y, TEX.marble).setDisplaySize(MARBLE_RADIUS * 2, MARBLE_RADIUS * 2);
    this.marbleBaseScale = this.marble.scaleY;

    // seedGfx (blueprint terrain) sits below player parts; physViz above all in-world.
    this.world.add([this.seedGfx, this.trailLayer, this.partsLayer, this.guide, this.ghostLayer, this.marbleShadow, this.marble, this.fxLayer, this.physViz]);

    for (let i = 0; i < 18; i++) {
      const t = this.add.image(0, 0, TEX.marble).setVisible(false);
      this.trail.push(t);
      this.trailLayer.add(t);
    }

    this.dust = this.add.particles(0, 0, TEX.spark, { lifespan: 500, speed: { min: 20, max: 90 }, scale: { start: 0.6, end: 0 }, alpha: { start: 0.8, end: 0 }, tint: COLORS.brassLight, emitting: false });
    this.confetti = this.add.particles(0, 0, TEX.spark, { lifespan: 1100, speedY: { min: -260, max: -120 }, speedX: { min: -160, max: 160 }, gravityY: 420, scale: { start: 0.8, end: 0.2 }, tint: [COLORS.green, COLORS.brass, COLORS.portalA, COLORS.portalB, COLORS.chalk], emitting: false });
    this.world.add([this.dust, this.confetti]);

    this.setupHud();
    this.setupSelectionRing();
    this.setupTray();
    this.setupChips();
    this.setupActionButtons();
    this.setupSoundToggle();
    this.setupDevPanel();

    this.refreshLayout();
    this.scale.on('resize', () => this.refreshLayout());

    // Web Audio must be created/resumed inside a user gesture; every pointerdown
    // is a cheap idempotent resume (no-op once running).
    this.input.on('pointerdown', () => SFX.resume());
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
    if (DEV_PHYSVIZ) {
      this.input.keyboard?.on('keydown-P', () => {
        this.physVizOn = !this.physVizOn;
        this.physViz.setVisible(this.physVizOn);
        if (!this.physVizOn) this.physViz.clear();
      });
    }
    // Esc cancels placement (desktop).
    this.input.keyboard?.on('keydown-ESC', () => {
      if (this.machine.selected) this.cancelPlacement();
    });
    // Arrow keys nudge the selected part for fine positioning (desktop). Touch
    // relies on the forgiving body/handle grips instead.
    const arrows: Array<[string, number, number]> = [
      ['keydown-LEFT', -2, 0],
      ['keydown-RIGHT', 2, 0],
      ['keydown-UP', 0, -2],
      ['keydown-DOWN', 0, 2],
    ];
    for (const [key, dx, dy] of arrows) {
      this.input.keyboard?.on(key, () => {
        if (this.machine.selected) this.nudge(dx, dy);
      });
    }

    this.startMarbleBob(); // idle marble gently bobs at the chute — "ready to run"

    void this.loadState();
    void this.loadDailyReport();
    void this.loadSoundPref();

    // Multiplayer freshness: poll the cheap version signal so other players'
    // placements appear without a reload, plus an immediate check on tab focus.
    this.time.addEvent({ delay: 25000, loop: true, callback: () => void this.pollVersion() });
    this.onVisibility = () => {
      if (!document.hidden) void this.pollVersion();
    };
    document.addEventListener('visibilitychange', this.onVisibility);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      if (this.onVisibility) document.removeEventListener('visibilitychange', this.onVisibility);
    });
  }

  private onVisibility?: () => void;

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
    this.renderSeedParts();
    this.redrawParts();
    this.refreshTray();
    this.updateHud();
    // Reset the freshness cursor to the board's TRUE current version so polling
    // only reacts to placements after this load. Must adopt `null` when the board
    // is empty (e.g. right after Clear board) — using `?? lastKnownPartId` would
    // keep a stale pre-clear cursor, so the next poll sees a "change" and
    // re-merges the cleared parts back in. Keep the old cursor only if the version
    // fetch itself failed.
    const v = await this.fetchVersion();
    if (v) this.lastKnownPartId = v.lastPartId;
  }

  /** One cheap version read; null on failure. */
  private async fetchVersion(): Promise<MachineVersionResponse | null> {
    try {
      const res = await this.timedFetch('/api/machine-version');
      if (!res.ok) return null;
      return (await res.json()) as MachineVersionResponse;
    } catch {
      return null;
    }
  }

  /**
   * Cheap poll: if the board version changed (someone else placed), pull full
   * state. Runs on a timer and on tab re-focus. Skipped during our own in-flight
   * placement and during playback.
   */
  private async pollVersion(): Promise<void> {
    if (this.placementInFlight || this.playing) return;
    const v = await this.fetchVersion();
    if (!v) return;
    if (v.lastPartId !== this.lastKnownPartId) {
      this.lastKnownPartId = v.lastPartId;
      await this.refreshFromServer(true);
    }
  }

  /**
   * Pull authoritative machine-state and merge in any parts we don't have yet,
   * animating each in. `dueToRemote` toasts who placed. Never disturbs the ghost
   * or an in-flight optimistic placement.
   */
  private async refreshFromServer(dueToRemote: boolean): Promise<void> {
    if (this.placementInFlight || this.playing) return;
    let incoming: MachineStateResponse;
    try {
      const res = await this.timedFetch('/api/machine-state');
      if (!res.ok) return;
      incoming = (await res.json()) as MachineStateResponse;
    } catch {
      return;
    }
    const currentIds = new Set((this.state?.parts ?? []).map((p) => p.id));
    const newParts = incoming.parts.filter((p) => !currentIds.has(p.id));
    const incomingIds = new Set(incoming.parts.map((p) => p.id));
    const removedAny = (this.state?.parts ?? []).some(
      (p) => !incomingIds.has(p.id) && !p.id.startsWith('optimistic')
    );

    this.state = incoming;
    if (removedAny) {
      this.redrawParts(); // e.g. a mod cleared the board — rebuild wholesale
    } else {
      for (const p of newParts) {
        this.addPartView(p);
        this.landPart(p); // bounce it in
      }
    }
    this.renderSeedParts(); // re-render scaffolding if the level changed
    this.refreshTray();
    this.updateHud();
    // A newly-arrived part may now overlap our in-progress ghost — re-validate.
    if (this.machine.selected) this.evaluateGhost();
    if (dueToRemote && newParts.length > 0) {
      const last = newParts[newParts.length - 1];
      const who = last?.authorUsername ?? 'someone';
      this.showToast(
        newParts.length === 1 ? `new part placed by u/${who}` : `${newParts.length} new parts placed`
      );
    }
  }

  private redrawParts(): void {
    for (const pv of this.placedViews) pv.view.destroy();
    this.placedViews = [];
    for (const part of this.state?.parts ?? []) this.addPartView(part);
  }

  /**
   * Draw the current level's fixed scaffolding (seedParts) as BLUEPRINT TERRAIN,
   * not as parts. buildRunLevel feeds these into every sim, so they collide with
   * the marble and MUST be drawn (else it "bounces off empty space") — but they
   * are level geometry, not player placements, so they get a deliberately
   * different visual language: cyan outline + diagonal hatch (drawn ON the
   * blueprint grid), no brass palette, no animation, no author attribution, and
   * exempt from the placed-part flash/land effects (they aren't PartViews).
   * Rebuilt only when the level changes. Uses partBodies() so the outline is the
   * marble's EXACT collision geometry.
   */
  private renderSeedParts(): void {
    const level = this.state?.level ?? 1;
    if (level === this.seedLevel) return; // already drawn for this level
    this.seedLevel = level;
    const g = this.seedGfx;
    g.clear();
    for (const part of getLevel(level).seedParts) {
      for (const b of partBodies(part)) {
        if (!b.solid) continue; // scaffolding is solid terrain
        if (b.shape === 'circle') {
          g.fillStyle(BLUEPRINT, 0.08).fillCircle(b.x, b.y, b.r);
          g.lineStyle(2, BLUEPRINT, 0.85).strokeCircle(b.x, b.y, b.r);
        } else {
          this.drawBlueprintRect(g, b.x, b.y, b.w, b.h, b.angle);
        }
      }
    }
  }

  /**
   * A rotated rect in blueprint style: translucent cyan fill, crisp cyan
   * outline, and 45° hatch lines clipped to the rect (computed in the rect's
   * local frame, then rotated into world space).
   */
  private drawBlueprintRect(
    g: Phaser.GameObjects.Graphics,
    cx: number,
    cy: number,
    w: number,
    h: number,
    angle: number
  ): void {
    const hw = w / 2;
    const hh = h / 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const toWorld = (lx: number, ly: number): Phaser.Math.Vector2 =>
      new Phaser.Math.Vector2(cx + lx * cos - ly * sin, cy + lx * sin + ly * cos);
    const corners = [toWorld(-hw, -hh), toWorld(hw, -hh), toWorld(hw, hh), toWorld(-hw, hh)];

    g.fillStyle(BLUEPRINT, 0.08).fillPoints(corners, true);
    // 45° hatch: line y = x + c, clipped to x in [-hw,hw] and y in [-hh,hh].
    g.lineStyle(1, BLUEPRINT, 0.32);
    for (let c = -(hw + hh); c <= hw + hh; c += 13) {
      const x0 = Math.max(-hw, -hh - c);
      const x1 = Math.min(hw, hh - c);
      if (x0 >= x1) continue;
      const a = toWorld(x0, x0 + c);
      const b = toWorld(x1, x1 + c);
      g.lineBetween(a.x, a.y, b.x, b.y);
    }
    g.lineStyle(2, BLUEPRINT, 0.85).strokePoints(corners, true, true);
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
    view.cone?.setAlpha(0.45); // fainter than the ghost, still readable at a glance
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

  /** True when the board has reached its per-level capacity. */
  private boardFull(): boolean {
    return !!this.state && this.state.parts.length >= this.state.maxParts;
  }

  private updateHud(): void {
    // Left chip: this player's one-part-per-day placement status.
    const placed = this.state?.hasPlacedToday ?? false;
    this.pointsChipText
      .setText(placed ? '✓ placed today' : '⚙ your part awaits')
      .setColor(placed ? CSS.green : CSS.brass);
    // Right chip: presence (distinct authors among TODAY's parts) + capacity.
    const day = this.state?.day;
    const engineers = new Set(
      (this.state?.parts ?? []).filter((p) => p.placedDay === day).map((p) => p.authorUserId)
    ).size;
    const eng = engineers === 1 ? '1 engineer' : `${engineers} engineers`;
    const count = this.state?.parts.length ?? 0;
    const cap = this.state?.maxParts ?? 0;
    this.dayChipText.setText(
      this.boardFull() ? `board full · ${count}/${cap}` : `👷 ${eng} today · ${count}/${cap}`
    );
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

  /**
   * DEV physics-ghost overlay: draw every sim body over the board (in world
   * space) so a physics/visual mismatch is visible on sight. RED = solid
   * collision body (must have a visual twin — the marble bounces off these);
   * CYAN = force/teleport zone (no collision). Uses the exact same inputs as a
   * run: buildRunLevel(level, placed, ghost) → levelBodies.
   */
  private drawPhysViz(): void {
    const g = this.physViz;
    g.clear();
    const level = getLevel(this.state?.level ?? 1);
    const runLevel = buildRunLevel(level, this.state?.parts ?? [], this.ghostAsPlaced() ?? undefined);
    for (const b of levelBodies(runLevel)) {
      const color = b.solid ? 0xff3b3b : 0x00e5ff;
      g.lineStyle(b.solid ? 2 : 1, color, b.solid ? 0.9 : 0.5);
      if (b.shape === 'circle') {
        g.strokeCircle(b.x, b.y, b.r);
      } else {
        const hw = b.w / 2;
        const hh = b.h / 2;
        const cos = Math.cos(b.angle);
        const sin = Math.sin(b.angle);
        const pts = [
          [-hw, -hh],
          [hw, -hh],
          [hw, hh],
          [-hw, hh],
        ].map(([lx, ly]) => new Phaser.Math.Vector2(b.x + lx! * cos - ly! * sin, b.y + lx! * sin + ly! * cos));
        g.strokePoints(pts, true, true);
      }
    }
  }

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
        displayOriginX?: number;
        displayOriginY?: number;
        getWorldTransformMatrix?: (t?: Phaser.GameObjects.Components.TransformMatrix) => Phaser.GameObjects.Components.TransformMatrix;
      };
      const selfVisible = ancestorsVisible && any.visible !== false && (any.alpha ?? 1) > 0;
      const hitArea = any.input?.hitArea as Phaser.Geom.Rectangle | undefined;
      if (any.input?.enabled && hitArea instanceof Phaser.Geom.Rectangle && any.getWorldTransformMatrix) {
        any.getWorldTransformMatrix(mat);
        // Phaser's hit-test adds displayOrigin to the local pointer before the
        // hitArea test, so the region actually tested is the hitArea translated
        // by -displayOrigin (in the object's position-centered local space).
        // Subtract it here so the drawn rect is the TRUE tappable region — not
        // the raw hitArea, which would hide exactly the offset bug we hunt.
        const dox = any.displayOriginX ?? 0;
        const doy = any.displayOriginY ?? 0;
        const corners: [number, number][] = [
          [hitArea.x - dox, hitArea.y - doy],
          [hitArea.x + hitArea.width - dox, hitArea.y - doy],
          [hitArea.x + hitArea.width - dox, hitArea.y + hitArea.height - doy],
          [hitArea.x - dox, hitArea.y + hitArea.height - doy],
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
    // A tap-select (not a drag) is at rest immediately; let the chips fade in.
    if (!drag) this.chipReadyAt = this.time.now + 150;
  }

  private cancelPlacement(): void {
    this.machine.cancel();
    this.ghostView?.destroy();
    this.ghostView = null;
    this.guide.clear();
    this.selRing.setVisible(false);
    this.rotText.setVisible(false);
    this.inputMode = 'none';
    this.pendingCardType = null;
    this.pendingEmptyConfirm = false;
    this.hideChips();
    this.highlightSelectedCard(null);
  }

  // --- selection ring + rotation handle -----------------------------------

  /**
   * The direct-manipulation control: a subtle outline around the selected part
   * with ONE rotation handle on a stem above it (the PowerPoint/Canva pattern).
   * Screen-space, so the handle stays a reliable 44px touch target at any zoom.
   * The whole ring rotates with the part; the handle orbits the centre.
   */
  private setupSelectionRing(): void {
    this.ringGfx = this.add.graphics();
    const grip = this.add.circle(0, 0, HANDLE_R, COLORS.brassLight, 1).setStrokeStyle(2, COLORS.bgDeep);
    this.handle = this.add.container(0, 0, [grip]);
    this.handle.setSize(HANDLE_HIT, HANDLE_HIT);
    // Top-left-origin hit area (see makeButton) so the full 44px grip is tappable.
    this.handle.setInteractive(new Phaser.Geom.Rectangle(0, 0, HANDLE_HIT, HANDLE_HIT), Phaser.Geom.Rectangle.Contains);
    this.handle.on('pointerdown', () => this.beginRotate());
    this.selRing = this.add
      .container(0, 0, [this.ringGfx, this.handle])
      .setVisible(false)
      .setDepth(DEPTH_PANEL - 1);
  }

  /**
   * Position/redraw the ring over the ghost each frame. Shown only for a settled
   * (locked) single-centre part — hidden while the body is being dragged or idle.
   * Non-rotatable parts get the ring without the handle. Degree readout appears
   * only WHILE rotating.
   */
  private updateSelectionRing(): void {
    const g = this.machine.ghost;
    const show = !!g && this.machine.locked && g.type !== 'portal';
    this.selRing.setVisible(show);
    if (!g || !show) {
      if (this.handle.input) this.handle.input.enabled = false;
      if (this.inputMode !== 'rotating') this.rotText.setVisible(false);
      return;
    }
    const e = PART_CATALOG[g.type];
    const sx = this.cam.ox + g.x * this.cam.scale;
    const sy = this.cam.oy + g.y * this.cam.scale;
    const halfW = (e.width / 2) * this.cam.scale + RING_PAD;
    const halfH = (e.height / 2) * this.cam.scale + RING_PAD;
    const handleY = -(halfH + HANDLE_STEM + HANDLE_R);

    this.selRing.setPosition(sx, sy).setRotation(g.rotation);
    this.ringGfx.clear();
    this.ringGfx.lineStyle(1.5, COLORS.chalk, 0.55).strokeRoundedRect(-halfW, -halfH, halfW * 2, halfH * 2, 6);
    if (e.rotatable) {
      this.ringGfx.lineStyle(2, COLORS.chalk, 0.55).lineBetween(0, -halfH, 0, handleY + HANDLE_R);
    }
    this.handle.setVisible(e.rotatable).setPosition(0, handleY);
    if (this.handle.input) this.handle.input.enabled = e.rotatable;
    // The degree readout is no longer persistent — it flashes briefly on each 15°
    // snap (see flashSnapDegree). The handle position itself communicates angle.
  }

  /** Briefly flash the snapped angle above the part, then fade — no persistent text. */
  private flashSnapDegree(rad: number): void {
    const g = this.machine.ghost;
    if (!g) return;
    const e = PART_CATALOG[g.type];
    const sx = this.cam.ox + g.x * this.cam.scale;
    const sy = this.cam.oy + g.y * this.cam.scale;
    const halfH = (e.height / 2) * this.cam.scale + RING_PAD;
    const deg = ((Math.round((rad * 180) / Math.PI) % 360) + 360) % 360;
    this.rotText
      .setText(`${deg}°`)
      .setPosition(sx, sy - (halfH + HANDLE_STEM + HANDLE_R + 16))
      .setVisible(true)
      .setAlpha(1);
    this.tweens.killTweensOf(this.rotText);
    this.tweens.add({
      targets: this.rotText,
      alpha: 0,
      delay: 250,
      duration: 450,
      onComplete: () => this.rotText.setVisible(false),
    });
  }

  // --- floating confirm/cancel chips --------------------------------------

  /** The bottom of the usable board (above the action row + tray). */
  private boardBottom(): number {
    return this.scale.height - TRAY_H - ACTION_H;
  }

  /**
   * Show the chips beside the part only when it's at rest; the instant a drag
   * (body or rotation) begins they hide, and they fade back CHIP_DELAY_MS after
   * release. Called every frame.
   */
  private updateChips(): void {
    const g = this.machine.ghost;
    const atRest = !!g && this.machine.locked && this.inputMode === 'none' && g.type !== 'portal';
    if (!atRest || this.time.now < this.chipReadyAt) {
      this.hideChips();
      return;
    }
    this.positionChips();
    if (!this.chipsVisible) {
      this.chipsVisible = true;
      this.chipGroup.setVisible(true);
      this.setGroupInteractive(this.chipGroup, true);
      this.tweens.killTweensOf(this.chipGroup);
      this.tweens.add({ targets: this.chipGroup, alpha: 1, duration: 120 });
    }
  }

  /** Instant hide (a drag just began, or nothing is selected). */
  private hideChips(): void {
    if (!this.chipsVisible && this.chipGroup.alpha === 0 && !this.chipGroup.visible) return;
    this.chipsVisible = false;
    this.setGroupInteractive(this.chipGroup, false);
    this.tweens.killTweensOf(this.chipGroup);
    this.chipGroup.setAlpha(0).setVisible(false);
  }

  /**
   * Place the two chips on whichever side of the part has more free board space,
   * clamped inside the board and biased away from the rotation handle.
   */
  private positionChips(): void {
    const g = this.machine.ghost;
    if (!g) return;
    const e = PART_CATALOG[g.type];
    const sx = this.cam.ox + g.x * this.cam.scale;
    const sy = this.cam.oy + g.y * this.cam.scale;
    const halfW = (e.width / 2) * this.cam.scale + RING_PAD;
    const off = halfW + CHIP_GAP + CHIP_R; // centre→chip-centre distance
    const left = CHIP_R + 4;
    const right = this.scale.width - CHIP_R - 4;
    const top = this.boardTop + CHIP_R + 4;
    const bottom = this.boardBottom() - CHIP_R - 4;

    // Prefer the side with more free space …
    const freeR = right - (sx + off);
    const freeL = sx - off - left;
    let side = freeR >= freeL ? 1 : -1;
    // … but bias away from the rotation handle if it juts out on that side.
    if (e.rotatable) {
      const halfH = (e.height / 2) * this.cam.scale + RING_PAD;
      const handleDX = (halfH + HANDLE_STEM + HANDLE_R) * Math.sin(g.rotation); // + = handle right
      if (Math.sign(handleDX) === side && Math.abs(handleDX) > halfW && (side === 1 ? freeL : freeR) > 0) {
        side = -side;
      }
    }
    const cx = Phaser.Math.Clamp(sx + side * off, left, right);
    const cyTop = Phaser.Math.Clamp(sy - CHIP_STACK, top, bottom);
    const cyBot = Phaser.Math.Clamp(sy + CHIP_STACK, top, bottom);
    this.confirmChip.setPosition(cx, cyTop);
    this.cancelChip.setPosition(cx, cyBot);
    this.costText.setPosition(cx, cyTop - CHIP_R - 4);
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
    this.ghostView.cone?.setAlpha(1); // bright force-zone cone while placing a fan
    this.ghostLayer.add(this.ghostView.root);
    this.ghostTarget = { x: g.x, y: g.y };
    this.ghostView.root.setPosition(g.x, g.y);
    this.updateSelectionRing();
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
    this.updateSelectionRing();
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

  /** True when a screen point is on the board (above the action row + tray). */
  private inBoardZone(p: Phaser.Input.Pointer): boolean {
    return p.y > this.boardTop && p.y < this.boardBottom();
  }

  /** True when the pointer is over a visible, interactive chip. */
  private pointerOverChips(p: Phaser.Input.Pointer): boolean {
    if (!this.chipsVisible) return false;
    return (
      this.confirmChip.getBounds().contains(p.x, p.y) || this.cancelChip.getBounds().contains(p.x, p.y)
    );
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

  /** The placement rules context from the current server state. */
  private placeCtx(): PlacementContext {
    const s = this.state;
    return {
      existing: s?.parts ?? [],
      hasPlacedToday: s?.hasPlacedToday ?? false,
      boardPartCount: s?.parts.length ?? 0,
      maxParts: s?.maxParts ?? Infinity,
    };
  }

  private evaluateGhost(): void {
    const g = this.machine.ghost;
    if (!g || !this.state) return;
    const result = validatePlacement(this.ghostReq(), this.placeCtx());
    if (result.ok) {
      this.costText.setVisible(false); // no cost to show — the ✓ chip signals ready
      this.ghostView?.root.setAlpha(0.75);
      this.setChipEnabled(this.confirmChip, true);
      if (!this.lastGhostValid) this.pulseChip(this.confirmChip); // pulse once on invalid→valid
    } else {
      this.costText.setText(result.reason).setColor(CSS.red).setVisible(true);
      this.ghostView?.root.setAlpha(0.4);
      this.setChipEnabled(this.confirmChip, false);
    }
    this.lastGhostValid = result.ok;
  }

  /** Dim + disable (or restore) a chip. Interactivity is also gated by the group. */
  private setChipEnabled(chip: Phaser.GameObjects.Container, enabled: boolean): void {
    chip.setData('enabled', enabled);
    chip.setAlpha(enabled ? 1 : 0.4);
  }

  /** One-shot scale pulse — used when the ghost becomes valid. */
  private pulseChip(chip: Phaser.GameObjects.Container): void {
    this.tweens.killTweensOf(chip);
    chip.setScale(1);
    this.tweens.add({ targets: chip, scale: 1.3, duration: 110, yoyo: true, ease: 'Quad.out' });
  }

  /**
   * OPTIMISTIC confirm: the part appears INSTANTLY, then the POST reconciles in
   * the background — so placement never waits ~2s on the Devvit round-trip. On
   * rejection/failure we roll the board back and toast. One part per day: the
   * optimistic state flips hasPlacedToday so the tray/HUD update immediately.
   */
  private async confirmPlacement(): Promise<void> {
    const g = this.machine.ghost;
    if (!g || !this.state || this.confirmChip.getData('enabled') === false) return;
    const req = this.ghostReq();

    const check = validatePlacement(req, this.placeCtx());
    if (!check.ok) {
      this.showToast(`can't place: ${check.reason}`);
      SFX.refuse();
      return;
    }

    // Pause remote merges for the whole optimistic→reconcile window (set before
    // the local apply so a poll can't briefly drop the optimistic part).
    this.placementInFlight = true;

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
      hasPlacedToday: true, // one part per day — spent now
    };
    this.cancelPlacement();
    this.addPartView(optimistic);
    this.landPart(optimistic);
    this.refreshTray();
    this.updateHud();
    this.showToast(`placed your ${req.type} — the machine runs at midnight`);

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
        this.lastKnownPartId = data.placed.id; // our own placement isn't "remote"
        this.refreshTray();
        this.updateHud();
      } else {
        // e.g. "that spot was just taken by u/X" — show it verbatim, not "rejected:".
        this.rollbackPlacement(prevState, data.reason);
        this.time.delayedCall(0, () => void this.refreshFromServer(false)); // pull the winner's part in
      }
    } catch (err) {
      console.error('place-part failed:', err);
      this.rollbackPlacement(prevState, 'placement failed — rolled back');
    } finally {
      this.placementInFlight = false;
    }
  }

  /** Undo an optimistic placement: restore prior state + board, toast why. */
  private rollbackPlacement(prevState: MachineStateResponse, msg: string): void {
    this.state = prevState;
    this.redrawParts(); // rebuild from restored parts (drops the optimistic one)
    this.refreshTray();
    this.updateHud();
    this.showToast(msg);
    SFX.refuse(); // gentle "nuh-uh" — the placement didn't stick
  }

  /** Thunk: the freshly placed part bounces in with a dust puff. */
  private landPart(placed: PlacedPart): void {
    const pv = this.placedViews.find((v) => v.x === placed.x && v.y === placed.y && v.type === placed.type);
    if (!pv) return;
    pv.view.root.setScale(1.35);
    this.tweens.add({ targets: pv.view.root, scale: 1, duration: 260, ease: 'Back.out' });
    this.dust.explode(10, placed.x, placed.y);
    SFX.place(); // soft "thunk" on set-down
  }

  // ======================================================================
  // simulation / playback
  // ======================================================================

  /** The live ghost as a PlacedPart (test runs only), or null. */
  private ghostAsPlaced(): PlacedPart | null {
    const g = this.machine.ghost;
    if (!g) return null;
    return {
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
  }

  /**
   * A private preview run of the CURRENT board (+ the ghost being placed). Uses
   * the SAME shared level/seed builders as the official run so a test run is a
   * faithful preview — the client sim and server sim now feed identical inputs
   * to simulate() (the test-vs-official "floating" bug was three different input
   * sets: this path, the daily job, and the on-demand endpoint).
   */
  private runLocalTest(): void {
    const level = getLevel(this.state?.level ?? 1);
    const day = this.state?.day ?? 'preview';
    const result = simulate({
      seed: seedForDay(level.id, day),
      level: buildRunLevel(level, this.state?.parts ?? [], this.ghostAsPlaced() ?? undefined),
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
      const data = (await res.json()) as OfficialRunResponse;
      // Staleness: the official run is a frozen snapshot; if the live board has a
      // different part count, say so instead of looking like broken physics.
      const liveCount = this.state?.parts.length ?? 0;
      const stale = data.partCount !== liveCount;
      this.showToast(
        stale
          ? `official run · ${data.day} · board changed since (${data.partCount}→${liveCount}) — ▶ TEST for live`
          : `official run · ${data.day} · ${data.outcome}`
      );
      this.startPlayback(data.keyframes, data.outcome);
    } catch (err) {
      console.error('official run fetch failed:', err);
      this.showToast('official run unavailable (needs server)');
    }
  }

  private startPlayback(keyframes: Keyframe[], outcome: SimOutcome): void {
    if (keyframes.length === 0) return;
    if (this.machine.selected) this.cancelPlacement();
    // Cancel any pending post-run reset + the idle bob, and restore the marble.
    this.runResetTimer?.remove();
    this.runResetTimer = undefined;
    this.stopMarbleBob();
    this.tweens.killTweensOf(this.marble);
    this.marble.setAlpha(1).setScale(this.marbleBaseScale);
    this.marbleShadow.setAlpha(0.35);
    this.keyframes = keyframes;
    this.frame = 0;
    this.accumulator = 0;
    this.playing = true;
    this.playOutcome = outcome;
    SFX.whoosh(); // the marble is off — rising whoosh as the run starts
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
    if (this.playOutcome === 'goal') {
      this.celebrateGoal(kf.x, kf.y);
    } else {
      this.triggerFailure(kf.x, kf.y);
      // Closure after a miss: how far the marble got.
      const dist = Math.round(Math.hypot(kf.x - GOAL.x, kf.y - GOAL.y));
      this.showToast(`${this.playOutcome} · ${dist}u to goal`);
    }
    // Let the result land, then return the marble to the chute so the board
    // always looks "ready to run" when idle (a marble lying on the floor reads
    // as broken). Applies to every outcome: goal, floored, stuck.
    this.runResetTimer = this.time.delayedCall(1500, () => this.returnMarbleToSpawn());
  }

  /** Fade the marble from wherever the run ended back to the spawn chute, idle. */
  private returnMarbleToSpawn(): void {
    if (this.playing) return; // a new run started during the wait — leave it be
    this.tweens.killTweensOf(this.marble);
    this.tweens.killTweensOf(this.marbleShadow);
    this.tweens.add({ targets: this.marbleShadow, alpha: 0, duration: 240 });
    this.tweens.add({
      targets: this.marble,
      alpha: 0,
      duration: 240,
      onComplete: () => {
        this.marble.setPosition(SPAWN.x, SPAWN.y).setScale(this.marbleBaseScale);
        this.marbleShadow.setPosition(SPAWN.x, SPAWN.y + MARBLE_RADIUS + 2);
        this.tweens.add({ targets: this.marbleShadow, alpha: 0.35, duration: 260 });
        this.tweens.add({
          targets: this.marble,
          alpha: 1,
          duration: 260,
          onComplete: () => this.startMarbleBob(),
        });
      },
    });
  }

  /** Gentle hover at the chute so the idle board reads as ready to run. */
  private startMarbleBob(): void {
    if (this.playing || this.marbleBob) return;
    this.marble.setPosition(SPAWN.x, SPAWN.y);
    this.marbleBob = this.tweens.add({
      targets: this.marble,
      y: SPAWN.y - 6,
      duration: 1100,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.inOut',
    });
  }

  private stopMarbleBob(): void {
    this.marbleBob?.remove();
    this.marbleBob = null;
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
        // Pitch the boing by how fast the marble hit (world units/frame → 0..1).
        SFX.boing(Math.min(1, this.marbleSpeed() / 12));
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
    SFX.goal(); // small ascending arpeggio
  }

  private triggerFailure(x: number, y: number): void {
    // Red flash overlay (screen space) + camera shake + ring at stuck point.
    const flash = this.add.rectangle(this.scale.width / 2, this.scale.height / 2, this.scale.width, this.scale.height, COLORS.red, 0.4);
    this.tweens.add({ targets: flash, alpha: 0, duration: 450, onComplete: () => flash.destroy() });
    this.tweens.add({ targets: this, shakeX: 10, duration: 60, yoyo: true, repeat: 4, onComplete: () => (this.shakeX = 0) });
    const ring = this.add.circle(x, y, MARBLE_RADIUS, 0x000000, 0).setStrokeStyle(4, COLORS.red);
    this.fxLayer.add(ring);
    this.tweens.add({ targets: ring, scale: 3, alpha: 0, duration: 600, onComplete: () => ring.destroy() });
    SFX.fail(); // muted descending tone
  }

  /** Marble speed at the current frame, in world units per frame (for SFX pitch). */
  private marbleSpeed(): number {
    const a = this.keyframes[this.frame];
    const b = this.keyframes[this.frame - 1];
    if (!a || !b) return 0;
    return Math.hypot(a.x - b.x, a.y - b.y);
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
    }
  }

  override update(_time: number, delta: number): void {
    this.updateCamera();
    this.updateTrayScroll();
    this.updateGhostLerp();
    this.updateSelectionRing();
    this.updateChips();
    this.updateBanner();
    this.checkTweenLeak();
    if (this.hitVizOn) this.drawHitViz();
    if (this.physVizOn) this.drawPhysViz();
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
    left.fillStyle(COLORS.panel, 0.9).fillRoundedRect(8, 7, 152, HUD_H - 14, 8);
    this.pointsChipText = this.add.text(18, HUD_H / 2, '', { fontFamily: 'Arial Black', fontSize: '12px', color: CSS.brass }).setOrigin(0, 0.5);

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

    // Launch scope: the tray renders only the five launch parts. They fit 375px
    // without scrolling, so there are no chevrons — the row is centered and
    // locked (see clampTray). No geometry mask: Phaser 4 WebGL no-ops setMask,
    // and nothing overflows to clip anyway.
    LAUNCH_PARTS.forEach((type) => {
      const card = this.makeCard(type);
      this.cards.push(card);
      this.trayContent.add(card);
    });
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
    icon.cone?.setVisible(false); // no force-zone cone on the tiny tray icon
    icon.root.setScale(iconScale);

    // No cost badge: every part is free and equally available (one per day).
    const label = this.add.text(0, h / 2 - 20, e.label, { fontFamily: 'monospace', fontSize: '9px', color: CSS.chalk }).setOrigin(0.5);
    const glow = this.add.graphics().setVisible(false);
    glow.lineStyle(3, COLORS.green, 1).strokeRoundedRect(-w / 2 - 2, -h / 2 - 2, w + 4, h + 4, 10);

    const card = this.add.container(0, 0, [glow, bg, icon.root, label]);
    card.setData('type', type);
    card.setData('glow', glow);
    card.setSize(w, h);
    // No per-card input handler: press/drag/tap is resolved geometrically in the
    // scene's pointer routing (cardTypeAt) so a card press can flow into a drag.
    return card;
  }

  /** Dim the whole tray once the player has placed today or the board is full. */
  private refreshTray(): void {
    const available = !(this.state?.hasPlacedToday ?? false) && !this.boardFull();
    for (const card of this.cards) {
      card.setData('available', available);
      card.setAlpha(available ? 1 : 0.4);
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

  /**
   * A small 🔈/🔇 mute toggle in the HUD corner. Reflects SFX.isMuted(); tapping
   * flips it, plays a confirmation tick, and persists per-user (server-side).
   */
  private setupSoundToggle(): void {
    const bg = this.add.circle(0, 0, 18, COLORS.panel, 0.95).setStrokeStyle(1, COLORS.steelDark);
    this.soundIcon = this.add.text(0, 0, '🔈', { fontSize: '16px' }).setOrigin(0.5);
    this.soundToggle = this.add.container(0, 0, [bg, this.soundIcon]).setDepth(DEPTH_PANEL + 1);
    this.soundToggle.setSize(44, 44);
    // Top-left origin hit area (see makeButton): Phaser adds displayOrigin, so a
    // centered rect would leave only a quadrant tappable.
    this.soundToggle.setInteractive(new Phaser.Geom.Rectangle(0, 0, 44, 44), Phaser.Geom.Rectangle.Contains);
    this.soundToggle.on('pointerdown', () => this.toggleSound());
    this.refreshSoundIcon();
  }

  private refreshSoundIcon(): void {
    this.soundIcon.setText(SFX.isMuted() ? '🔇' : '🔈').setAlpha(SFX.isMuted() ? 0.6 : 1);
  }

  private toggleSound(): void {
    SFX.resume(); // this tap is a user gesture — unlock audio if it wasn't yet
    const muted = SFX.toggleMuted();
    this.refreshSoundIcon();
    if (!muted) SFX.tick(); // audible confirmation only when turning sound ON
    void this.timedFetch('/api/sound-pref', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ muted }),
    }).catch(() => {}); // best-effort; a failed persist just won't survive reload
  }

  private async loadSoundPref(): Promise<void> {
    try {
      const res = await this.timedFetch('/api/sound-pref');
      if (!res.ok) return;
      const data = (await res.json()) as SoundPrefResponse;
      SFX.setMuted(data.muted);
      this.refreshSoundIcon();
    } catch {
      /* preference is non-critical — default to unmuted */
    }
  }

  // --- DEV TOOLS (remove before submission) --------------------------------
  // A 🛠 toggle in the HUD corner expanding to Reset placement / Clear board,
  // hitting the moderator-guarded /api/dev/* endpoints for fast iteration.

  private setupDevPanel(): void {
    const bg = this.add.circle(0, 0, 18, COLORS.panel, 0.95).setStrokeStyle(1, COLORS.steelDark);
    const icon = this.add.text(0, 0, '🛠', { fontSize: '18px' }).setOrigin(0.5);
    this.devToggle = this.add.container(0, 0, [bg, icon]).setDepth(DEPTH_PANEL + 1);
    this.devToggle.setSize(44, 44);
    // Top-left origin hit area (see makeButton): Phaser adds displayOrigin, so a
    // centered rect would leave only a quadrant of the 🛠 toggle tappable.
    this.devToggle.setInteractive(new Phaser.Geom.Rectangle(0, 0, 44, 44), Phaser.Geom.Rectangle.Contains);
    this.devToggle.on('pointerdown', () => this.toggleDevPanel()); // fire on down (slop-immune)

    const reset = this.makeButton('Reset placement', 132, 40, COLORS.portalB, () => void this.runDevAction('reset-placement'));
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

  private async runDevAction(action: 'reset-placement' | 'clear-board'): Promise<void> {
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
      this.showToast(action === 'reset-placement' ? 'dev: placement reset' : 'dev: board cleared');
      await this.loadState(); // re-fetch machine-state so the scene updates now
      if (this.machine.selected) this.evaluateGhost();
    } catch (err) {
      console.error(`dev ${action} failed:`, err);
      this.showToast('dev: action failed (server?)');
    }
  }

  /**
   * Two floating chips (✓ confirm, ✕ cancel) that appear beside the selected
   * part at rest and follow it. Grouped so setGroupInteractive can gate them and
   * the DEV miss-logger covers them (each chip registers like a button). A small
   * cost/validity readout floats with them.
   */
  private setupChips(): void {
    this.confirmChip = this.makeChip('✓', COLORS.green, 'confirm', () => void this.confirmPlacement());
    this.cancelChip = this.makeChip('✕', COLORS.red, 'cancel', () => this.cancelPlacement());
    this.costText = this.add
      .text(0, 0, '', { fontFamily: 'monospace', fontSize: '11px', color: CSS.green, backgroundColor: '#0d1b2acc', padding: { x: 5, y: 2 }, align: 'center' })
      .setOrigin(0.5, 1);
    this.chipGroup = this.add
      .container(0, 0, [this.confirmChip, this.cancelChip, this.costText])
      .setDepth(DEPTH_PANEL)
      .setVisible(false)
      .setAlpha(0);
    this.setGroupInteractive(this.chipGroup, false); // hidden at start — no phantom hit areas
  }

  /**
   * A 44px circular action chip. Fires on pointerDOWN (slop-immune, like every
   * button) with a top-left-origin hit area, registers in `buttons` so the DEV
   * miss-logger covers it, and stamps lastButtonFireAt.
   */
  private makeChip(icon: string, fill: number, label: string, onClick: () => void): Phaser.GameObjects.Container {
    const bg = this.add.circle(0, 0, 20, fill, 1).setStrokeStyle(2, COLORS.bgDeep);
    const txt = this.add.text(0, 0, icon, { fontFamily: 'Arial Black', fontSize: '20px', color: '#ffffff' }).setOrigin(0.5);
    const c = this.add.container(0, 0, [bg, txt]);
    c.setSize(HANDLE_HIT, HANDLE_HIT);
    c.setData('enabled', true);
    c.setData('label', `chip:${label}`);
    c.setInteractive(new Phaser.Geom.Rectangle(0, 0, HANDLE_HIT, HANDLE_HIT), Phaser.Geom.Rectangle.Contains);
    c.on('pointerdown', () => {
      if (c.getData('enabled') === false) return;
      this.lastButtonFireAt = performance.now();
      c.setScale(0.9);
      onClick();
    });
    c.on('pointerup', () => c.setScale(1));
    c.on('pointerout', () => c.setScale(1));
    this.buttons.push(c);
    return c;
  }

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
    // The hit area MUST use top-left origin (0,0,w,h), NOT centered (-w/2,-h/2).
    // Phaser's input hit-test adds the object's displayOrigin (w/2, h/2 for a
    // sized container) to the local pointer before testing the hitArea — so a
    // centered rect shifts the effective hit region by half the button, leaving
    // only the top-left quadrant tappable. Top-left origin cancels the shift and
    // makes the hit region coincide exactly with the centered visual (proven in
    // the tray/button-bounds math). This matches Phaser's own default hitArea.
    container.setInteractive(new Phaser.Geom.Rectangle(0, 0, w, h), Phaser.Geom.Rectangle.Contains);
    container.setData('label', label);
    const press = (on: boolean): void => {
      if (container.getData('enabled') === false) return;
      container.setScale(on ? 0.95 : 1);
      darken.setAlpha(on ? 1 : 0);
    };
    // Fire on pointerDOWN, not up: a button must be immune to finger/mouse slop
    // between down and up (a small move must never be reclassified as a drag and
    // discard the tap). Board/tray drag-start keeps its own DRAG_THRESH; buttons
    // have none. pointerup/out only clear the pressed visual.
    container.on('pointerdown', () => {
      press(true);
      if (container.getData('enabled') === false) return;
      this.lastButtonFireAt = performance.now(); // for the DEV miss-logger
      onClick();
    });
    container.on('pointerup', () => press(false));
    container.on('pointerout', () => press(false));
    this.buttons.push(container);
    return { container, bg, darken };
  }

  /**
   * DEV: if a pointerdown lands inside a visible, enabled button's visual bounds
   * but no button handler fires within 200ms, warn — so any future hit-area or
   * routing regression self-diagnoses instead of silently eating taps. Called at
   * the very top of onPointerDown (before its early returns).
   */
  private logButtonMissIfAny(p: Phaser.Input.Pointer): void {
    if (!DEV_PERF) return;
    const downX = p.x;
    const downY = p.y;
    for (const c of this.buttons) {
      if (c.getData('enabled') === false || !c.visible || c.parentContainer?.visible === false) continue;
      const b = c.getBounds();
      if (!b.contains(downX, downY)) continue;
      const label = c.getData('label') as string;
      const downAt = performance.now();
      this.time.delayedCall(200, () => {
        if (this.lastButtonFireAt >= downAt - 5) return; // a button fired for this press
        const ap = this.input.activePointer;
        const dd = Math.hypot(ap.x - downX, ap.y - downY);
        console.warn(
          `[MachineSim] BUTTON MISS: "${label}" pressed at (${downX.toFixed(0)},${downY.toFixed(0)}) but no handler fired within 200ms (pointer moved ${dd.toFixed(1)}px).`
        );
      });
      return; // topmost matching button only
    }
  }

  /**
   * Toggle the hit areas of every interactive descendant of a show/hide-able
   * group, so a hidden (or sliding-away) panel never swallows a tap meant for
   * the tray/buttons beneath it. Call with `false` when the group hides and
   * `true` when it shows — symmetric with visibility. Covers the place panel
   * and dev panel (the tray has no interactive children).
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
    this.logButtonMissIfAny(p);

    // SELECTED: the handle and chips have their own handlers; a press on/near the
    // body grabs it to move; a press on empty board (valid ghost) confirms on up.
    if (this.machine.selected) {
      if (this.pointerOverHandle(p) || this.pointerOverChips(p)) return; // their handlers fire
      if (this.machine.locked && this.inBoardZone(p)) {
        if (this.pointerNearGhost(p)) {
          this.machine.grab(); // hides chips (inputMode leaves 'none')
          this.inputMode = 'placing';
          this.dragGhostTo(p);
        } else if (this.confirmChip.getData('enabled') !== false) {
          // Tap empty board with a valid ghost → confirm on release (if not dragged).
          this.pendingEmptyConfirm = true;
          this.dragStartX = p.x;
          this.dragStartY = p.y;
        }
      }
      return;
    }
    // IDLE: figure out what the tray-band press is for.
    if (p.y <= this.scale.height - TRAY_H) return;

    this.dragStartX = p.x;
    this.dragStartY = p.y;
    this.trayStartContentX = this.trayContent.x;
    this.trayLastPointerX = p.x;
    this.trayVel = 0;
    const type = this.cardTypeAt(p);
    if (type && this.canPlaceNow()) {
      // Pressed a card: defer — up-drag places it, sideways-drag scrolls, tap selects.
      this.inputMode = 'pendingCard';
      this.pendingCardType = type;
    } else {
      // Pressed a card while ineligible → say why; else empty tray → scroll.
      if (type) {
        this.showToast(this.placeBlockedReason());
        SFX.refuse();
      }
      this.inputMode = 'trayScroll';
    }
  }

  /** Can this player still place today? */
  private canPlaceNow(): boolean {
    return !(this.state?.hasPlacedToday ?? false) && !this.boardFull();
  }

  /** Friendly reason placement is closed for this player right now. */
  private placeBlockedReason(): string {
    if (this.boardFull()) return 'the machine is at capacity — watch tonight’s run!';
    return 'you’ve placed today’s part — the machine runs at midnight';
  }

  private onPointerMove(p: Phaser.Input.Pointer): void {
    // A move past the tap slop cancels the "tap empty board to confirm" gesture.
    if (this.pendingEmptyConfirm && Math.hypot(p.x - this.dragStartX, p.y - this.dragStartY) > DRAG_THRESH) {
      this.pendingEmptyConfirm = false;
    }
    if (this.inputMode === 'rotating') {
      this.rotateHandleTo(p);
      return;
    }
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
    // Tap on empty board with a valid ghost confirms (if the finger didn't drag).
    if (this.pendingEmptyConfirm) {
      this.pendingEmptyConfirm = false;
      if (this.machine.selected && this.confirmChip.getData('enabled') !== false) {
        void this.confirmPlacement();
      }
      return;
    }
    if (this.inputMode === 'rotating') {
      // Rotation ends; chips fade back after a short delay.
      this.inputMode = 'none';
      this.rotText.setVisible(false);
      this.chipReadyAt = this.time.now + CHIP_DELAY_MS;
      return;
    }
    if (this.inputMode === 'placing') {
      // Release sets the ghost down (locked). Does NOT commit — chip/tap confirms.
      this.machine.release();
      this.guide.clear();
      this.syncGhost();
      this.chipReadyAt = this.time.now + CHIP_DELAY_MS; // chips fade back ~150ms after release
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

  /** True when the pointer is over the (visible, enabled) rotation handle. */
  private pointerOverHandle(p: Phaser.Input.Pointer): boolean {
    if (!this.selRing.visible || !this.handle.visible || this.handle.input?.enabled === false) return false;
    return this.handle.getBounds().contains(p.x, p.y);
  }

  /** Handle pressed → start rotating; record the grab offset so it doesn't jump. */
  private beginRotate(): void {
    const g = this.machine.ghost;
    if (!g || !PART_CATALOG[g.type].rotatable) return;
    this.inputMode = 'rotating';
    const p = this.input.activePointer;
    const cx = this.cam.ox + g.x * this.cam.scale;
    const cy = this.cam.oy + g.y * this.cam.scale;
    // The handle sits along local -Y (base angle -π/2 from +X), so the part angle
    // that puts the handle under the pointer is (pointerAngle + π/2).
    const pointerAng = Math.atan2(p.y - cy, p.x - cx);
    this.rotGrabOffset = g.rotation - (pointerAng + Math.PI / 2);
    this.lastSnapIndex = NaN;
  }

  /**
   * Rotate the part so the handle follows the pointer angle around the centre.
   * Snaps to 15° when within 4° (with a one-shot tick pulse), free otherwise.
   */
  private rotateHandleTo(p: Phaser.Input.Pointer): void {
    const g = this.machine.ghost;
    if (!g) return;
    const cx = this.cam.ox + g.x * this.cam.scale;
    const cy = this.cam.oy + g.y * this.cam.scale;
    const pointerAng = Math.atan2(p.y - cy, p.x - cx);
    let target = pointerAng + Math.PI / 2 + this.rotGrabOffset;
    const idx = Math.round(target / ROT_SNAP);
    const detent = idx * ROT_SNAP;
    if (Math.abs(this.angDelta(target, detent)) <= ROT_SNAP_TOL) {
      target = detent;
      if (idx !== this.lastSnapIndex) {
        this.pulseHandle(); // tick feel
        this.flashSnapDegree(detent); // brief "45°" flash at the detent
        this.lastSnapIndex = idx;
      }
    } else {
      this.lastSnapIndex = NaN;
    }
    this.machine.setRotation(target);
    this.syncGhost();
    this.assertRotationApplied();
  }

  /** Brief scale pulse on the handle — the "tick" felt when snapping to a detent. */
  private pulseHandle(): void {
    this.tweens.killTweensOf(this.handle);
    this.handle.setScale(1);
    this.tweens.add({ targets: this.handle, scale: 1.35, duration: 70, yoyo: true, ease: 'Quad.out' });
    SFX.tick(); // tiny click at each 15° detent
  }

  /** Shortest signed angular difference a-b, in (-π, π]. */
  private angDelta(a: number, b: number): number {
    return Math.atan2(Math.sin(a - b), Math.cos(a - b));
  }

  /** The card type under a tray-band pointer, or null (regardless of availability). */
  private cardTypeAt(p: Phaser.Input.Pointer): PlaceablePartType | null {
    if (p.y < this.scale.height - TRAY_H) return null;
    for (let i = 0; i < this.cards.length; i++) {
      const screenX = this.trayContent.x + TRAY_EDGE + CARD_W / 2 + i * CARD_STRIDE;
      if (Math.abs(p.x - screenX) <= CARD_W / 2) {
        const card = this.cards[i];
        if (!card) return null;
        return card.getData('type') as PlaceablePartType;
      }
    }
    return null;
  }

  /**
   * Resting x for the tray content. The five launch cards are narrower than a
   * 375px webview, so there is nothing to scroll: the row is centered and
   * locked, which also makes the (now inert) drag/fling scroll paths no-ops.
   * The clamp arm only engages on a viewport narrower than the content — a
   * sub-375px fallback where drag-scroll still works, just without chevrons.
   */
  private clampTray(x: number): number {
    const contentW = TRAY_EDGE * 2 + this.cards.length * CARD_STRIDE;
    if (contentW <= this.scale.width) return Math.round((this.scale.width - contentW) / 2);
    return Phaser.Math.Clamp(x, this.scale.width - contentW, 0);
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

    // Action buttons row (just above the tray). The mute toggle tucks into the
    // bottom-left corner of this row — a thumb-friendly HUD corner clear of the
    // centered TEST/OFFICIAL buttons.
    const actionY = height - TRAY_H - ACTION_H / 2;
    this.testBtn.container.setPosition(width / 2 - 72, actionY);
    this.officialBtn.container.setPosition(width / 2 + 72, actionY);
    this.soundToggle.setPosition(26, actionY);

    // Tray band along the bottom. Cards are children of trayContent (at
    // trayBaseY); only their x is laid out here — y (lift) is set on selection.
    // All five launch cards fit without scrolling; clampTray centers the row.
    this.trayBaseY = height - TRAY_H / 2;
    this.trayContent.y = this.trayBaseY;
    this.cards.forEach((card, i) => {
      card.x = TRAY_EDGE + CARD_W / 2 + i * CARD_STRIDE;
    });
    this.trayContent.x = this.clampTray(this.trayContent.x);
    this.trayTargetX = this.trayContent.x;
    // The floating ✓/✕ chips are positioned per-frame beside the part (updateChips).
  }
}

type Btn = {
  container: Phaser.GameObjects.Container;
  bg: Phaser.GameObjects.Graphics;
  darken: Phaser.GameObjects.Graphics;
};
