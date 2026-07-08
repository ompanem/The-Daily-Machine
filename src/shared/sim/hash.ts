import type { Keyframe } from './types';

/**
 * FNV-1a 32-bit hash over a canonical serialization of the trajectory.
 * Two keyframe arrays hash identically iff every (t, x, y) matches exactly.
 * Used to prove determinism cheaply (and to fingerprint a stored official run).
 */
export function hashKeyframes(keyframes: Keyframe[]): string {
  let h = 0x811c9dc5;
  const str = keyframes.map((k) => `${k.t}|${k.x}|${k.y}`).join(';');
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
