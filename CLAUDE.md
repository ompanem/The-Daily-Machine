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
- ONE part per player per day — no points, no per-part costs. Every part
  is free and equally available. Placing is tracked per-user-per-day
  (`placed:{post}:{day}:{user}`); a second placement is rejected until the
  daily rollover ("you've placed today's part — the machine runs at
  midnight"). validatePlacement enforces: known type → launch part →
  one-per-day → board capacity → inside bounds → no overlap.
- Board capacity: per-level `maxParts` (LevelDef, default 60). At capacity
  placement closes for the day, server-enforced ("the machine is at
  capacity — watch tonight's run!").
- Launch scope: only LAUNCH_PARTS (ramp, wall, trampoline, conveyor, fan)
  are placeable; the other catalog parts stay defined (sim/render) but
  flagged off.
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

## Architecture as built
- Sim core `src/shared/sim` (headless, no Phaser): `simulate()` steps
  matter-js at a fixed 1000/60ms delta, seeded (mulberry32); returns
  `{t,x,y}` keyframes + outcome. Deterministic WITHIN one JS engine, but
  matter-js uses sin/cos/atan2 that aren't bit-identical across
  engines/CPUs — so cross-device re-simulation of the official run is
  forbidden: it is simulated ONCE server-side and every client plays back
  the stored keyframes. Local test-runs re-simulate freely (private).
- Placement UX `src/client/placement/machine.ts`: pure `PlacementMachine`
  (idle→following→locked). True drag-and-drop — drag a part off the tray
  onto the board, RELEASE = set down (locked), not commit; grab it again
  to re-drag; Confirm commits (POST /api/place-part). Rotate/nudge work in
  every selected state. Unit-tested; the scene only renders it.
- Render `src/client/render`: theme.ts (palette), textures.ts (procedural
  canvas/graphics textures, generated once), partViews.ts (animated part
  sprites). No external image files.
- Redis keys (`src/server/core/machine.ts`): `machine:{post}:{day}:parts`
  (hash), `machine:{post}:days` (day index for ACCUMULATION — the board is
  cumulative across days), `seq/points/portal:{post}:{day}[:{user}]`,
  `path:{post}:{day}`, `official-run:{post}`. Points/portals reset daily;
  parts accumulate. `getAllParts()` unions all indexed days.
- Endpoints (`src/server/routes`): GET /api/machine-state, /api/official-run,
  /api/daily-report; POST /api/place-part. /api/official-run is PLAYBACK-ONLY —
  it hands back the stored run or `{status:'none'}`, and NEVER simulates on
  demand (an on-press sim of the live board is indistinguishable from TEST RUN
  and reads as a bug). `simulateOfficial` is called from exactly ONE place: the
  daily job. Stale stored runs (old format, or geomVersion ≠ current) are
  DISCARDED, not re-simulated — the next daily job writes a fresh one.
  Scheduler task `daily-run` (00:00 UTC) → POST
  /internal/cron/daily-run runs the daily cycle (src/server/core/dailyRun.ts:
  freeze → sim → Golden Cog/Wrench → report + comment → level-up on solve;
  every side effect idempotent). Menu: post-create + dev reset/clear/force-run.

## Known caveats
- The scheduler is app-level (no post context); it runs the cycle for the
  post id recorded at creation (`daily-machine:current-post`) — one active
  daily-machine post per install.
- Placement is NOT transactional: points are read, validated, then
  debited; two simultaneous placements by one user could both pass.
- Dev tools have been stripped (workstream 1). The one surviving moderator
  tool is "Run the machine now" (post ··· menu, forUserType:"moderator" →
  /internal/menu/force-daily-run) — gated by Reddit's OWN forUserType, so it
  needs no app-side moderator check. There is deliberately NO isModerator in
  machine-state and no currentUserIsModerator(): they were removed once their
  only consumer (the fitInfo debug readout) was stripped, since they cost
  reddit.getCurrentUsername()+getModerators() on EVERY buildMachineState —
  i.e. every machine-state fetch AND every place-part, on the hot placement
  path. If mod-only client UI is ever added, reintroduce the check there and
  keep it OFF the placement path.
- Rotation lesson: discrete controls (rotate) apply directly via
  `setRotation`, never through the position lerp — a lerp-only binding
  once made rotation silently fail.

## Session state
- DONE + committed: (4) seed scaffolding = blueprint terrain (cyan outline+hatch
  via partBodies, no anim/attribution, exempt from part FX); (5) post-run marble
  returns to spawn chute ~1.5s after outcome + idle bob + distance-to-goal flash
  on a miss; (1) STRIP dev tools — removed DEV_PERF/DEV_HITVIZ/DEV_PHYSVIZ flags,
  HITVIZ/physViz overlays, in-scene 🛠 panel + /api/dev/*, and the two dev menu
  items; KEPT force-daily-run (relabeled "Run the machine now"); added
  `isModerator` to machine-state as the mod-only-UI gate (SINCE REMOVED — see the
  final debug-strip note); (2) HUD copy pass —
  per-state banner ("⏳ first run in …" pre-run), outcomeLabel() (no sim jargon),
  de-jargoned toasts (dropped keyframe hash), toast wordWraps to viewport;
  (3) layout recomposition — full-viewport blueprint backdrop (drawBackdrop) so
  the surround is never dead gutter, anchored HUD bar + tray band, mute DOCKED
  into HUD top-right (no longer floating in the action row), shared UI style in
  theme.ts (UI = radius/bevel/press/stroke) applied to buttons/chips/cards/toggle,
  calm steel card outline + quiet part-color accent bar, and breakpoint tray
  sizing (computeTrayMetrics/styleCard: ~67px cards @375 → 96px desktop, sprite
  is the hero). Card size/tray height are now instance fields, not module consts.
  Gates green, 66 tests; (6) sound pass 2 — added SFX.select (tray pluck),
  SFX.chip (confirm rises / cancel falls), SFX.contact (rate-limited ~80ms woody
  knock for wall/ramp/conveyor contacts; trampoline keeps boing, fan silent),
  and the rolling loop was INCLUDED (not skipped): one managed brown-noise voice
  (roll/rollStop) whose lowpass+level follow marble speed, driven from
  this.playing EVERY frame so it stops within one frame on every run-end path,
  plus rollStop on mute / tab-hide / scene shutdown.
- (3-CORRECTION) PLAYFIELD now fills the viewport WIDTH at phone widths, not just
  the backdrop: fit-to-WIDTH (fitScale=(width-BOARD_INSET=6)/WORLD_WIDTH, ~3px/
  side, riveted frame flush). World taller than a short slot is CROPPED via opaque
  top/bottom mattes (hudBar/trayBand redrawn opaque — Phaser-4 WebGL no-ops
  setMask), board TOP-anchored (idleCam oy=boardTop) to keep the spawn/marble
  visible. Desktop caps at MAX_BOARD_W=560 and shows the whole board on the
  backdrop. WORLD_WIDTH/HEIGHT (1024×1600) UNCHANGED — official-run + seed replay
  parity intact. Caveat: NO idle camera pan, so on short/wide slots (screen height
  < ~200+width*1.56, e.g. 375×667) the GOAL crops out at idle; tall phones
  (≥~786px @375) show the whole board with no gutter. Follow-up if it bites in
  playtest: clamped idle drag-pan. Report — playfield/viewport: 375→369/375,
  430→424/430.
- (3-DESKTOP) MAX_BOARD_W 560→720 + shaved vertical chrome (ACTION_H 54→50 w/
  button ACTION_H-6=44; TRAY_PAD_V 12→8) so the board grows when the window has
  room.
- (3-REGRESSION FIX) The MAX_BOARD_W=720 raise had widened the fill-width branch
  to ≤726px, so the ~700px Reddit DESKTOP webview fell into edge-to-edge fill and
  cropped the goal below the fold. FIX: idle fit is now a single pure
  min(fit-width, cap, fit-height) with NO width-threshold branch — the whole world
  is ALWAYS visible at idle (goal on-screen), nothing clipped. Extracted to pure
  `src/client/render/boardFit.ts` (computeBoardFit + goalVisible) with
  boardFit.test.ts asserting goal-visible at 1400×900 / 1050×950 / 700×950 /
  375×812 / 375×667. Tall phones stay edge-to-edge (insetX≈3); short/wide slots
  show the whole board with side gutters. Mattes still clip the zoomed follow-cam
  during PLAY. Board px (goal always visible): 1400×900→435×679, 1050×950→467×729,
  700×950→467×729, 375×812→369×577 (edge-to-edge), 375×667→307×479 (gutters).
- (HUD copy fix) presence chip "0 engineers · 2/60" read as a contradiction →
  now "👷 N today · count/cap" (distinct builders TODAY vs cumulative board
  fill); "🔒 board full · count/cap" when full. Dropped "engineers"/"parts" words
  to guarantee no wrap at 375px.
- (MOBILE fit — NOT a bug, explained) Reported phone showed gutters not
  edge-to-edge. Diagnosed via the screenshot's board/viewport width ratio (~0.70,
  DPR-independent): the Reddit app IFRAME reports a SHORT slot (~390×620; board
  area only ~1.1× width after ~191px HUD/actions/tray → board-slot aspect ~0.91 vs
  portrait world 0.64). At that slot edge-to-edge is IMPOSSIBLE without cropping
  the goal — the OLD fill-width build cropped it 134px (goal hidden behind the
  tray matte; user didn't notice). min-fit correctly shows the whole board with
  side gutters (goal protected). Game uses Phaser.Scale.RESIZE so scale.w/h = real
  iframe CSS px. Added mod-only `fitInfo` readout (w×h/avail/tray/scale/EDGE|GUT/
  goalY|N, isModerator-gated) to capture exact live dims, and boardFit.test.ts now
  has the reported-phone case (390×620: whole board, gutters, goal visible + a
  guard that the old path would have cropped). Tall phones (≥~790px slot @390)
  still go edge-to-edge.
- (GOAL-AWARE fit — corrects the above) Empirical reconstruction across commits
  showed the goal sits at world y=GOAL.y=1500 (drawn at a FIXED GOAL regardless of
  level), above a ~100u dead strip to the floor (1600). The fill-width builds
  (a77dcc7/c352464) top-anchored + cropped, hiding the goal behind the OPAQUE tray
  matte whenever availH<~562 (slot height<~754 @390); min-fit (WORLD_HEIGHT bound)
  needlessly guttered whenever availH<600 (<~791 @390) — so slots in ~754–791 that
  the fill-width era showed edge-to-edge+goal got regressed to gutters. FIX: bound
  scale by availH/GOAL.y (1500) not availH/WORLD_HEIGHT (1600), so only the dead
  strip below the goal crops (hidden by matte) and edge-to-edge is restored as soon
  as the GOAL fits — strictly more edge-to-edge than min-fit at every height, goal
  ALWAYS visible. @390: 620→gutter(ratio .75)/goal✓, 700→gutter(.89)/goal✓,
  750→near-edge(.98)/goal✓, ≥754→EDGE/goal✓. Chrome shave was NOT the culprit
  (it grew availH). Note: goalGlow/basket are drawn at fixed GOAL (1500) for all
  levels — separate pre-existing visual-goal-doesn't-move issue, not touched.
- (FIT-VS-RENDER + MOBILE EDGE-TO-EDGE) Off-center board on live phone: fit math is
  provably centered (insetX symmetric, unit-tested), so divergence = RENDER != fit.
  updateCamera now SNAPS to the fit once idle+settled (no stale RUN_ZOOM/follow-cam
  decay); fitInfo readout prints FIT vs RENDER live (s fit/rend, ox fit/rend, gut
  L/R) — mod-only. THEN, per explicit call "width wins on mobile": boardFit gained a
  PHONE branch (width<=PHONE_MAX_W=500 → fill-to-width edge-to-edge, top-anchor,
  goal may drop below fold; >500 incl. ~700px desktop webview → goal-aware whole
  board, NO leak since 500<700). Crop affordance: gradient + "▼ goal" chevron at the
  crop edge (cropHint) + ONE first-load reveal pan (introPanT: drift down to goal,
  hold, settle top; cancels on first pointerdown). @375x596: BEFORE gutters(.74)/
  goal-visible → AFTER EDGE(.98,inset3)/goal-below-fold+hint. Tall phones + desktop
  unchanged. boardFit.test.ts rewritten for the mobile-fills-width/desktop-whole
  contract (78 tests). The mod-only fitInfo readout confirmed the live dims and
  has since been STRIPPED (see the debug-strip note at the end).
- (GOAL MOVED UP — the real fix) Audit found the goal is a NON-PHYSICAL success
  check (simulate checks marble-in-radius; not a body — moving it changes NO
  trajectory), and it sat at world y=1500 in a 1600 world for no physics reason.
  Threshold math: 375x596 fills width + shows the goal iff GOAL.y <= availH/scale
  = 408/0.360 = 1132. Moved GOAL 1500→1100 (constants.ts) → the user's slot now
  renders FULL-WIDTH + GOAL-VISIBLE, no chevron/pan (goalCropped=false; affordance
  kept as fallback for extreme-short <584px slots, tested at 375x560). Play area
  80→1100 = 1020x1024 (near-square, mobile-native); 1100→1600 is the failure
  runway (missed marble floors ~1584, seen via follow-cam only). geomVersion 2→3
  (invalidates stored runs, self-heal). Levels 2/3 goals also moved into the
  y=1100 band (960/1010 x, placeholder). Fixed the pre-existing "goal drawn at
  fixed GOAL for all levels" bug: goalGlow/basket now repositioned per level via
  renderGoal() in renderSeedParts; miss-distance uses the current level's goal.
  User chose "reset level 1 now" → needs a FRESH post on deploy (discards the
  93%-solve). Gates green, 80 tests.
- (WORLD RESHAPE — geomVersion 4) Finished the reshape: WORLD_HEIGHT 1600→1160
  (floor 66u below the basket bottom GOAL.y+GOAL_RADIUS=1094 — short failure
  runway, no dead strip) and goal nudged 1100→1050. World is now 1024×1160
  (aspect 0.883). Everything derives from the constants (walls/grid/floor/spawn/
  placement bounds/simulate/boardFit — grepped, no hardcoded 1600). Levels 2/3
  goals rebased to y=1050 (x 960/1010; L3 seed ramp moved 1050→980 off the goal
  line); geomVersion 3→4 (stored runs self-heal). goalGlow/basket already per-level
  (renderGoal); miss-distance uses the level goal. boardFit.ts desktop doc
  de-stale'd; the 700px test now guards goal-visibility (not gutters — the shorter
  world makes 700px fill-width too). REPORT — 375×596 (mobile): board 369×408,
  FULL-WIDTH (inset 3), goal VISIBLE, 82u failure-runway shown below goal + 28u
  world cropped by matte. 700×950 (desktop): board 694×729, FULL-WIDTH (inset 3),
  goal VISIBLE, 26u below-goal shown + 84u cropped. Gates green, 80 tests.
- ALL production-cleanup workstreams (1,2,3,6) DONE + committed. Gates green, 66
  tests. Hackathon submission deadline 2026-07-15.
- OUTSTANDING: live-webview visual + audio pass is UNVERIFIED here — no headless
  browser and Devvit playtest needs interactive auth; ws1/2/3/6 verified only by
  type-check/lint/build/tests + layout/width math. Before submitting, run
  `devvit playtest` and eyeball: HUD copy at 375px, the blueprint backdrop +
  docked mute + tray cards at 375px AND desktop, and listen to the new cues
  (especially that the rolling loop always stops).
- (DEBUG STRIP — production clean) The mod-only `fitInfo` readout is GONE: readout
  text, its per-frame update loop, the isModerator gate for it, and the client
  `isModerator` field + its state sync (its only reader was fitInfo) all removed;
  the orphaned GOAL_VIS_CLEARANCE import went with it. Swept the client: zero
  `fitInfo`, zero "DEV TOOLS (remove before submission)" banners, zero DEV_*/DEBUG_*
  flags, zero console.log, zero debug-facing rendering. KEPT (not debug UI — console
  -only regression guards that render nothing and fire only on a real bug): the
  tween-leak `console.warn` and `assertRotationApplied`; plus `console.error` on
  genuine fetch failures.
- (SERVER isModerator REMOVED — latency win, closes the note above) Once fitInfo
  went, `MachineStateResponse.isModerator` and `currentUserIsModerator()` had zero
  consumers but still cost reddit.getCurrentUsername()+getModerators() on EVERY
  buildMachineState (every machine-state fetch AND every place-part, on the hot
  placement path). Both removed, plus the now-unused reddit/context imports in
  machine.ts. No mod client UI is shipping, and "Run the machine now" is gated by
  Reddit's own forUserType, so nothing needed it. buildMachineState is now pure
  Redis: getAllParts + hasPlacedToday + getLevelNumber.
- SEALED FINAL BUILD: nothing debug-facing renders; no dev flags/banners/console
  .log; the only console output is the tween-leak + rotation regression guards and
  fetch-failure console.errors. Gates green (type-check, lint, build, 82 tests).
