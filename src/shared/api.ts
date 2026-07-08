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
import type { PlacedPart } from "./placement";
import type { PathPoint } from "./economy";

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

// --- Part economy & placement -------------------------------------------

/** Snapshot of the shared machine for the current UTC day. */
export type MachineStateResponse = {
  type: "machine-state";
  postId: string;
  day: string;
  /** All parts placed on the board today (every user's). */
  parts: PlacedPart[];
  /** Placement points this user has left today (10 minus spent). */
  remainingPoints: number;
  dailyPoints: number;
  /** How many portals THIS user has placed today (limit 1). */
  portalsPlacedToday: number;
  /** Yesterday's recorded marble path; near it, placement costs 1.5x. */
  yesterdayPath: PathPoint[];
};

/** Body for POST /api/place-part. `x2`/`y2` are the portal exit endpoint. */
export type PlacePartRequest = {
  type: string;
  x: number;
  y: number;
  rotation: number;
  x2?: number;
  y2?: number;
};

/** Success adds the placed part and returns the refreshed machine state. */
export type PlacePartResponse =
  | {
      type: "place-part";
      status: "ok";
      /** The part that was just placed (with server-assigned id/author). */
      placed: PlacedPart;
      /** Points this placement cost (including any proximity multiplier). */
      cost: number;
      state: MachineStateResponse;
    }
  | {
      type: "place-part";
      status: "rejected";
      reason: string;
    };
