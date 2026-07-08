export type InitResponse = {
  type: "init";
  postId: string;
  count: number;
  username: string;
};

export type IncrementResponse = {
  type: "increment";
  postId: string;
  count: number;
};

export type DecrementResponse = {
  type: "decrement";
  postId: string;
  count: number;
};

// --- Official daily run (determinism fallback) ---------------------------
// The official run is simulated ONCE (server-side), its keyframe trajectory
// stored in Redis, and every client plays back those exact keyframes. This
// guarantees an identical run for all viewers regardless of device/browser,
// sidestepping cross-platform floating-point non-determinism.

import type { Keyframe, SimOutcome } from "./sim/types";

export type OfficialRunResponse = {
  type: "official-run";
  postId: string;
  seed: number;
  outcome: SimOutcome;
  /** FNV-1a fingerprint of the stored keyframes. */
  hash: string;
  /** The recorded trajectory clients replay. */
  keyframes: Keyframe[];
  /** true if served from Redis, false if simulated fresh on this request. */
  cached: boolean;
};
