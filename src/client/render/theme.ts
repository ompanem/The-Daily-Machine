/**
 * "Blueprint workshop" theme — the single palette for the whole client.
 * Numeric colors for Phaser objects; matching CSS strings for Text styles.
 * No external assets: everything is drawn from these constants.
 */

export const COLORS = {
  bgDeep: 0x0d1b2a, // deep blueprint blue-black
  bgBoard: 0x0a1622,
  panel: 0x102030,
  gridMinor: 0x17324a, // faint cyan grid line
  gridMajor: 0x2b5f86, // brighter grid line every 128
  brass: 0xd4a24e, // warm brass/copper accent for parts
  brassLight: 0xf0c37a,
  brassDark: 0x9c7434,
  steel: 0x8a94a6,
  steelDark: 0x556074,
  rivet: 0xe7d9b0,
  chalk: 0xf2f4f0, // chalk-white UI text
  dim: 0x9fb2c4,
  green: 0x4bd07a, // confirm / success
  red: 0xe4573f, // cancel / fail
  amber: 0xe0a641,
  portalA: 0xe8802b, // orange ring
  portalB: 0x2b9fe8, // blue ring
  magnet: 0xd83a3a,
  marbleCore: 0xffe9a8,
  goalGlow: 0x6cf0b0,
} as const;

export const CSS = {
  chalk: '#f2f4f0',
  dim: '#9fb2c4',
  green: '#4bd07a',
  red: '#e4573f',
  brass: '#d4a24e',
} as const;

export const GRID_MINOR = 32;
export const GRID_MAJOR = 128;
