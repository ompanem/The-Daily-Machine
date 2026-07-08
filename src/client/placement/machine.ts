/**
 * Pure placement state machine — no Phaser, no DOM, unit-testable.
 *
 * The scene used to track placement with two ad-hoc booleans (`selected` +
 * `ghostFollowing`) mutated in many handlers, which let controls get gated on
 * the wrong state. This centralizes the transitions so that:
 *   - rotate / nudge work in BOTH `following` and `locked`,
 *   - move only repositions while `following` (mouse hover, or an active touch
 *     drag), never after a mouse "drop" locks the ghost,
 *   - touch selection starts `locked` (a dead-zone so the ghost doesn't jump to
 *     the first stray touch), while mouse selection starts `following` (the
 *     cursor is already a precise pointer, so hover-follow is wanted).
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

/** After a drop, whether the ghost should keep following the pointer. */
export type DropResult = 'follow' | 'lock';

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

  /** Enter placement. Touch starts locked (dead-zone); mouse starts following. */
  select(type: T, x: number, y: number, viaTouch: boolean): void {
    this.ghost = { type, x, y, rotation: 0, portalStage: 'entry' };
    this.state = viaTouch ? 'locked' : 'following';
  }

  /** Pointer moved; repositions the ghost only while following. */
  move(x: number, y: number): boolean {
    if (this.state !== 'following' || !this.ghost) return false;
    this.setActive(x, y);
    return true;
  }

  /**
   * Pointer pressed/dropped at a point. Commits the active endpoint, then:
   *  - portal ENTRY advances to EXIT and keeps following,
   *  - touch keeps following (so a drag can fine-tune),
   *  - mouse locks (so the cursor can leave for Confirm without dragging it).
   */
  drop(x: number, y: number, viaTouch: boolean): DropResult {
    if (!this.ghost || this.state === 'idle') return 'lock';
    this.setActive(x, y);
    const g = this.ghost;
    if (this.deps.isPortal(g.type) && g.portalStage === 'entry') {
      g.portalStage = 'exit';
      this.state = 'following';
      return 'follow';
    }
    this.state = viaTouch ? 'following' : 'locked';
    return this.state === 'following' ? 'follow' : 'lock';
  }

  /** Rotate the ghost. Works in following AND locked; no-op for fixed parts. */
  rotate(delta: number): boolean {
    if (!this.ghost || !this.deps.isRotatable(this.ghost.type)) return false;
    this.ghost.rotation += delta;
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

  /** True when the ghost is a portal whose two endpoints are both placed. */
  isPortalComplete(): boolean {
    return (
      !!this.ghost &&
      this.deps.isPortal(this.ghost.type) &&
      this.ghost.portalStage === 'exit'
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
