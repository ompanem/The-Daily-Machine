/**
 * Pure placement state machine — no Phaser, no DOM, unit-testable.
 *
 * Drag-and-drop model (same on mouse and touch):
 *   - a drag start (from a tray card, or grabbing the ghost) → `following`
 *   - the pointer moves the ghost while held
 *   - release sets the ghost down → `locked` (release does NOT commit; Confirm does)
 *   - a locked ghost can be grabbed again → `following`, as many times as wanted
 *
 * Rotate / nudge work in BOTH `following` and `locked`. A plain card tap (no
 * drag) selects into `locked` at a default spot so the ghost is immediately
 * adjustable.
 */

export type PlacementState = 'idle' | 'following' | 'locked';

export type GhostState<T extends string> = {
  type: T;
  x: number;
  y: number;
  /** radians */
  rotation: number;
  /** portal exit endpoint */
  x2?: number;
  y2?: number;
  portalStage: 'entry' | 'exit';
};

export type MachineDeps<T extends string> = {
  isRotatable: (type: T) => boolean;
  isPortal: (type: T) => boolean;
};

export class PlacementMachine<T extends string> {
  state: PlacementState = 'idle';
  ghost: GhostState<T> | null = null;

  constructor(private readonly deps: MachineDeps<T>) {}

  get selected(): boolean {
    return this.state !== 'idle';
  }

  get following(): boolean {
    return this.state === 'following';
  }

  get locked(): boolean {
    return this.state === 'locked';
  }

  /**
   * Enter placement with a fresh ghost. `drag=true` begins a drag immediately
   * (used when the gesture started on a tray card and is dragging onto the
   * board); `drag=false` drops it locked at (x, y) (a plain card tap).
   */
  select(type: T, x: number, y: number, drag: boolean): void {
    this.ghost = { type, x, y, rotation: 0, portalStage: 'entry' };
    this.state = drag ? 'following' : 'locked';
  }

  /** Grab a locked ghost to start dragging it again. */
  grab(): boolean {
    if (this.state !== 'locked' || !this.ghost) return false;
    this.state = 'following';
    return true;
  }

  /** Move the active endpoint while dragging. */
  drag(x: number, y: number): boolean {
    if (this.state !== 'following' || !this.ghost) return false;
    this.setActive(x, y);
    return true;
  }

  /**
   * Release (pointer up) — set the ghost down. A portal ENTRY release advances
   * to the EXIT endpoint (still needs a second drag); otherwise → locked.
   */
  release(): void {
    if (this.state !== 'following' || !this.ghost) return;
    const g = this.ghost;
    if (this.deps.isPortal(g.type) && g.portalStage === 'entry') {
      g.portalStage = 'exit';
    }
    this.state = 'locked';
  }

  /** Rotate the ghost by a delta. Works in following AND locked; no-op for fixed parts. */
  rotate(delta: number): boolean {
    if (!this.ghost || !this.deps.isRotatable(this.ghost.type)) return false;
    this.ghost.rotation += delta;
    return true;
  }

  /**
   * Set the ghost's absolute rotation (radians). Used by the direct-manipulation
   * rotation handle, which computes a target angle from the pointer. Works in
   * following AND locked; no-op for fixed parts.
   */
  setRotation(rad: number): boolean {
    if (!this.ghost || !this.deps.isRotatable(this.ghost.type)) return false;
    this.ghost.rotation = rad;
    return true;
  }

  /** Nudge the active endpoint. Works in following AND locked. */
  nudge(dx: number, dy: number): boolean {
    if (!this.ghost || this.state === 'idle') return false;
    const g = this.ghost;
    if (this.deps.isPortal(g.type) && g.portalStage === 'exit') {
      g.x2 = (g.x2 ?? g.x) + dx;
      g.y2 = (g.y2 ?? g.y) + dy;
    } else {
      g.x += dx;
      g.y += dy;
    }
    return true;
  }

  cancel(): void {
    this.ghost = null;
    this.state = 'idle';
  }

  /** True when a portal's second (exit) endpoint has actually been placed. */
  isPortalComplete(): boolean {
    return (
      !!this.ghost &&
      this.deps.isPortal(this.ghost.type) &&
      this.ghost.x2 !== undefined &&
      this.ghost.y2 !== undefined
    );
  }

  private setActive(x: number, y: number): void {
    const g = this.ghost;
    if (!g) return;
    if (this.deps.isPortal(g.type) && g.portalStage === 'exit') {
      g.x2 = x;
      g.y2 = y;
    } else {
      g.x = x;
      g.y = y;
    }
  }
}
