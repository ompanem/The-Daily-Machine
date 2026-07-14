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
// The official run is simulated ONCE by the daily job, its keyframe trajectory
// stored in Redis, and every client plays back those exact keyframes. This
// guarantees an identical run for all viewers regardless of device/browser,
// sidestepping cross-platform floating-point non-determinism.
//
// OFFICIAL is playback-ONLY: the endpoint never simulates on demand. A fresh
// on-press simulation would be indistinguishable from TEST RUN and reads as a
// bug — so with no stored run the client is told `status: "none"` and shows
// "the first run is tonight" instead.

import type { Keyframe, SimOutcome } from "./sim/types";
import type { PlacedPart } from "./placement";

/** A stored official run, ready to replay. */
export type OfficialRunResponse = {
  type: "official-run";
  status: "ok";
  postId: string;
  /** UTC day this run was simulated for (labels the replay). */
  day: string;
  seed: number;
  outcome: SimOutcome;
  /** FNV-1a fingerprint of the stored keyframes. */
  hash: string;
  /** The recorded trajectory clients replay. */
  keyframes: Keyframe[];
  /** Board size (placed-part count) this run was simulated against — for staleness. */
  partCount: number;
  /** Level-geometry revision this run was simulated against; a mismatch with the
   *  current GEOMETRY_REVISION means it must NOT be replayed (see NoOfficialRun). */
  geomVersion: number;
  /** true if served from Redis (always, now that on-demand sim is gone). */
  cached: boolean;
};

/**
 * Nothing to replay yet: the daily job hasn't run for this post/level, or the
 * stored run was simulated against older geometry (self-heal — it is discarded
 * rather than replayed on a board it no longer matches). Either way the client
 * says "first run tonight"; it never simulates one itself.
 */
export type NoOfficialRunResponse = {
  type: "official-run";
  status: "none";
};

export type OfficialRunResult = OfficialRunResponse | NoOfficialRunResponse;

// --- Daily run report ----------------------------------------------------

/** A part credited in the daily report (Golden Cog / Wrench). */
export type CogCredit = { partId: string; type: string; author: string };

export type DailyRunReport = {
  type: "daily-run-report";
  day: string;
  level: number;
  outcome: SimOutcome;
  /** rounded world-unit distance from the marble's final rest to the goal */
  distanceToGoal: number;
  /** yesterday's distance for the same-or-prior level, or null */
  previousDistance: number | null;
  /** 0..1 fraction of the spawn→goal distance covered */
  progress: number;
  goldenCog: CogCredit | null;
  wrench: CogCredit | null;
  contributorCount: number;
  solved: boolean;
};

export type DailyReportResponse = {
  type: "daily-report";
  report: DailyRunReport | null;
  /** epoch ms of the next 00:00 UTC official run */
  nextRunUtc: number;
};

// --- Part economy & placement -------------------------------------------

/** Snapshot of the shared machine for the current UTC day. */
export type MachineStateResponse = {
  type: "machine-state";
  postId: string;
  day: string;
  /** Current level number — so the client test-run builds the same Level the official run uses. */
  level: number;
  /** Every part on the cumulative board (all days, all users). */
  parts: PlacedPart[];
  /** Has THIS user already placed their one part today? */
  hasPlacedToday: boolean;
  /** Board capacity for the current level; placement closes at this many parts. */
  maxParts: number;
};

/**
 * Cheap freshness signal for polling. Clients fetch this (one Redis read) on a
 * timer / tab focus and only pull the full machine-state when `lastPartId`
 * changes — so detecting another player's placement costs almost nothing.
 */
export type MachineVersionResponse = {
  type: 'machine-version';
  day: string;
  /** How many parts have been placed today. */
  partCount: number;
  /** Id of the most recent part today, or null if none yet. */
  lastPartId: string | null;
};

/** Per-user sound preference (GET reads, POST `{ muted }` writes). */
export type SoundPrefResponse = {
  type: "sound-pref";
  muted: boolean;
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
      state: MachineStateResponse;
    }
  | {
      type: "place-part";
      status: "rejected";
      reason: string;
    };
