/**
 * The parts catalog — the single source of truth for what players can place,
 * what it costs, and its footprint. Imported by BOTH client (tray UI, ghost
 * preview, affordability) and server (placement validation) so they can never
 * disagree. Costs are fixed by the game economy (see CLAUDE.md).
 */

export type PlaceablePartType =
  | 'ramp'
  | 'wall'
  | 'trampoline'
  | 'conveyor'
  | 'glue'
  | 'fan'
  | 'balloon'
  | 'magnet'
  | 'portal'
  | 'anvil';

export type CatalogEntry = {
  type: PlaceablePartType;
  label: string;
  /** Placement-point cost before any path-proximity multiplier. */
  cost: number;
  /** Max placements of this type per user per day; null = unlimited. */
  maxPerDay: number | null;
  /** Whether the player can rotate this part while placing. */
  rotatable: boolean;
  /** Device size (world units) used for the ghost preview and AABB. */
  width: number;
  height: number;
  /**
   * Bounding-circle radius (world units) used for overlap and bounds checks.
   * Covers only the physical device, not any force field it projects.
   */
  footprintRadius: number;
  /** UI accent color (hex int for Phaser). */
  color: number;
};

export const PART_CATALOG: Record<PlaceablePartType, CatalogEntry> = {
  ramp: { type: 'ramp', label: 'Ramp', cost: 3, maxPerDay: null, rotatable: true, width: 160, height: 18, footprintRadius: 55, color: 0x5b6b8c },
  wall: { type: 'wall', label: 'Wall', cost: 3, maxPerDay: null, rotatable: true, width: 20, height: 140, footprintRadius: 55, color: 0x8a8f99 },
  trampoline: { type: 'trampoline', label: 'Trampoline', cost: 4, maxPerDay: null, rotatable: true, width: 150, height: 22, footprintRadius: 55, color: 0x2fd07a },
  conveyor: { type: 'conveyor', label: 'Conveyor', cost: 4, maxPerDay: null, rotatable: true, width: 170, height: 18, footprintRadius: 60, color: 0xe0a030 },
  glue: { type: 'glue', label: 'Glue', cost: 4, maxPerDay: null, rotatable: true, width: 90, height: 90, footprintRadius: 48, color: 0xc86bd8 },
  fan: { type: 'fan', label: 'Fan', cost: 5, maxPerDay: null, rotatable: true, width: 96, height: 96, footprintRadius: 52, color: 0x2b6cff },
  balloon: { type: 'balloon', label: 'Balloon', cost: 5, maxPerDay: null, rotatable: false, width: 80, height: 96, footprintRadius: 48, color: 0xff8fb0 },
  magnet: { type: 'magnet', label: 'Magnet', cost: 6, maxPerDay: null, rotatable: false, width: 70, height: 70, footprintRadius: 42, color: 0xff5d73 },
  portal: { type: 'portal', label: 'Portal', cost: 8, maxPerDay: 1, rotatable: false, width: 56, height: 56, footprintRadius: 30, color: 0x00e0d0 },
  anvil: { type: 'anvil', label: 'Anvil', cost: 9, maxPerDay: null, rotatable: false, width: 64, height: 84, footprintRadius: 46, color: 0x9aa0a6 },
};

/** Catalog entries in tray display order (ascending cost). */
export const PART_TYPES: PlaceablePartType[] = [
  'ramp',
  'wall',
  'trampoline',
  'conveyor',
  'glue',
  'fan',
  'balloon',
  'magnet',
  'portal',
  'anvil',
];

/**
 * The subset of parts players can newly place at launch (hackathon scope).
 * Exactly five so the tray fits a 375px portrait webview with no scrolling or
 * chevrons. The client renders only these; the server rejects placement of any
 * type outside this set (see the place-part route). The full PART_CATALOG is
 * intentionally retained: accumulated/historical parts must still render and
 * re-simulate, and the economy rules for every type stay valid — LAUNCH_PARTS
 * gates only what a player can newly place today, not what the board contains.
 */
export const LAUNCH_PARTS: PlaceablePartType[] = ['ramp', 'wall', 'trampoline', 'conveyor', 'fan'];

export function isPlaceableType(value: string): value is PlaceablePartType {
  return Object.prototype.hasOwnProperty.call(PART_CATALOG, value);
}

/** True if `value` is a part players can newly place at launch. */
export function isLaunchPart(value: string): value is PlaceablePartType {
  return (LAUNCH_PARTS as string[]).includes(value);
}
