# The Daily Machine — Devvit Web game (Reddit Games with a Hook hackathon)

## What this game is
A communal contraption game. Every player places ONE machine part per day
onto a shared physics board, trying to get a marble from the spawn to the
goal. Once a day at a fixed UTC time, THE MACHINE RUNS — one official
simulation everyone watches. Players get a personal "test run" button for
instant private simulations anytime. Failure is content: the daily replay
highlights what broke and who placed it.

## Platform rules — DO NOT VIOLATE
- This is a Devvit Web app from the official Phaser starter template.
  Do NOT restructure it, replace the build setup, or rewrite devvit.json,
  vite.config.ts, or the tools/tsconfig files unless explicitly asked.
- Follow the patterns in AGENTS.md and the existing code.
- Architecture: src/client (Phaser, runs in Reddit's webview),
  src/server (Hono routes on Devvit's serverless runtime),
  src/shared (types shared between them).
- Client and server communicate ONLY via fetch to endpoints defined in
  src/server/routes. Redis, the Reddit API, and the scheduler exist ONLY
  server-side. Never import server modules into client code.
- NO localStorage, sessionStorage, or IndexedDB in the client — the
  webview sandbox does not reliably persist them. All persistence goes
  through server endpoints to Redis.
- Mobile-first: design for ~375px portrait webview; touch is the primary
  input. Desktop is secondary.
- Server runtime is serverless: no long-lived processes, no setInterval
  for game logic. Recurring work uses Devvit's scheduler.
- When unsure about a Devvit API, say so and check the current docs
  (developers.reddit.com/docs) or the devvit MCP — do not guess from
  training data.

## Physics rules (source of truth)
- The official daily simulation must be deterministic and identical for
  every viewer: fixed 16.66ms timestep, seeded, simulated once
  server-side (or once locally then stored); all clients play back the
  stored {t, x, y} keyframe trajectory. Clients may run local test
  simulations freely, but the official run is always keyframe playback.

## Game economy (source of truth)
- Every user gets 10 placement points per day. Points do NOT bank
  across days.
- Part costs: ramp 3, wall 3, trampoline 4, conveyor 4, glue 4, fan 5,
  balloon 5, magnet 6, portal-pair 8 (max 1 per user per day), anvil 9.
- Placing within ~100 world units of yesterday's recorded marble path
  costs 1.5x, rounded up.
- One part placement is permanent for that day's run; no deleting other
  players' parts.

## Daily cycle
- Scheduler job at fixed UTC time: freeze the day's part list, run the
  official simulation, store keyframes + outcome in Redis, then post the
  Daily Run Report comment: distance-to-goal vs yesterday, the Golden
  Cog (part that advanced the marble most, with author u/name), the
  Wrench (part where it failed, credited gently), countdown to next run.
- On success: celebrate, then start the next, harder level the next day.
- Low-population fallback: the game must never look broken with few
  players — seed levels must be playable/watchable from day one.

## Code conventions
- TypeScript strict. Small modules. Game constants (costs, points,
  timestep, cull time) live in src/shared so client and server agree.
- Write tests for physics determinism and the economy logic (vitest).
- Prefer extending existing template patterns over adding new ones.