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

/**
 * One control-surface style shared by every button, chip, card and toggle, so
 * the whole UI reads as a single system: consistent corner radius, a soft top
 * bevel highlight (not a hard glare), a calm uniform outline (parts carry their
 * own color via the sprite — the frame stays quiet), and one press response.
 */
export const UI = {
  radius: 12, // corner radius for every rounded control
  radiusSm: 9, // inner/nested radius (bevel strip, small chips)
  bevelAlpha: 0.1, // top highlight strip — softer than a bright glare
  stroke: COLORS.steel, // calm, uniform outline color
  strokeAlpha: 0.5,
  strokeW: 1.5,
  pressScale: 0.96, // gentle push-in on press
  pressDarken: 0.22, // overlay alpha while pressed
} as const;
