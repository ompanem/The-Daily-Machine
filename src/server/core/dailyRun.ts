import { redis, reddit } from '@devvit/web/server';
import { utcDayKey, previousUtcDayKey } from '../../shared/day';
import { simulate } from '../../shared/sim/simulate';
import { hashKeyframes } from '../../shared/sim/hash';
import { MARBLE_RADIUS } from '../../shared/sim/constants';
import { getLevel, nextLevelNumber } from '../../shared/sim/levels';
import { analyzeRun, type ContactPart } from '../../shared/sim/report';
import { placedToSimParts, type PlacedPart } from '../../shared/placement';
import { PART_CATALOG } from '../../shared/catalog';
import type { CogCredit, DailyRunReport, OfficialRunResponse } from '../../shared/api';
import { getAllParts, officialRunKey, resetBoardParts, storeOfficialPath } from './machine';

// --- Redis keys ----------------------------------------------------------
const levelKey = (postId: string): string => `level:${postId}`;
const reportKey = (postId: string, day: string): string => `report:${postId}:${day}`;
const postedKey = (postId: string, day: string): string => `report-posted:${postId}:${day}`;
const advancedKey = (postId: string, day: string): string => `advanced:${postId}:${day}`;
const solvedKey = (postId: string, level: number): string => `solved:${postId}:${level}`;

export async function getLevelNumber(postId: string): Promise<number> {
  const raw = await redis.get(levelKey(postId));
  return raw ? parseInt(raw, 10) : 1;
}

export async function getReport(postId: string, day: string): Promise<DailyRunReport | null> {
  const raw = await redis.get(reportKey(postId, day));
  return raw ? (JSON.parse(raw) as DailyRunReport) : null;
}

/** Deterministic per-(level, day) seed so the official run is reproducible. */
function seedForDay(levelId: number, day: string): number {
  let h = 2166136261;
  const s = `${levelId}:${day}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function credit(part: PlacedPart | undefined): CogCredit | null {
  return part ? { partId: part.id, type: part.type, author: part.authorUsername } : null;
}

/** Narrow a raw id string to a post thing-id (t3_...) for submitComment. */
function isPostThingId(id: string): id is `t3_${string}` {
  return id.startsWith('t3_');
}

/**
 * Run the daily cycle for a post: freeze the cumulative board, run + store the
 * official simulation, credit Golden Cog / Wrench, store the report, handle
 * solve/level-up + rollover, and post the Reddit comment. Every side effect is
 * individually idempotent (guarded by day-keyed flags) so scheduler retries are
 * safe. `force` re-runs even if today already ran (dev).
 */
export async function runDailyCycle(
  postId: string,
  opts: { force?: boolean } = {}
): Promise<DailyRunReport> {
  const day = utcDayKey();
  let report = await getReport(postId, day);

  if (!report || opts.force) {
    report = await computeAndStoreReport(postId, day);
  }

  // Idempotent side effects — safe to call on every retry.
  if (report.solved) await advanceLevelOnce(postId, day, report.level);
  await postReportOnce(postId, day, report, opts.force ?? false);

  return report;
}

async function computeAndStoreReport(postId: string, day: string): Promise<DailyRunReport> {
  const levelNum = await getLevelNumber(postId);
  const level = getLevel(levelNum);
  const placed = await getAllParts(postId); // FREEZE the day's list

  const result = simulate({
    seed: seedForDay(level.id, day),
    level: {
      spawn: level.spawn,
      goal: level.goal,
      parts: [...level.seedParts, ...placedToSimParts(placed)],
    },
  });

  // Store official run + tomorrow's proximity corridor.
  const run: Omit<OfficialRunResponse, 'cached'> = {
    type: 'official-run',
    postId,
    seed: result.seed,
    outcome: result.outcome,
    hash: hashKeyframes(result.keyframes),
    keyframes: result.keyframes,
  };
  await redis.set(officialRunKey(postId), JSON.stringify(run));
  await storeOfficialPath(postId, day, result.keyframes);

  // Credit only PLACED parts (they carry an author); seed scaffolding does not.
  const contactParts: ContactPart[] = placed.map((p) => ({
    id: p.id,
    x: p.x,
    y: p.y,
    ...(p.x2 !== undefined ? { x2: p.x2 } : {}),
    ...(p.y2 !== undefined ? { y2: p.y2 } : {}),
    footprint: PART_CATALOG[p.type].footprintRadius,
  }));
  const solved = result.outcome === 'goal';
  const analysis = analyzeRun(result.keyframes, contactParts, level.goal, MARBLE_RADIUS, solved);
  const byId = new Map(placed.map((p) => [p.id, p]));
  const prev = await getReport(postId, previousUtcDayKey(new Date()));

  const report: DailyRunReport = {
    type: 'daily-run-report',
    day,
    level: levelNum,
    outcome: result.outcome,
    distanceToGoal: Math.round(analysis.finalDistance),
    previousDistance: prev ? prev.distanceToGoal : null,
    progress: analysis.progress,
    goldenCog: credit(analysis.goldenCogId ? byId.get(analysis.goldenCogId) : undefined),
    wrench: credit(analysis.wrenchId ? byId.get(analysis.wrenchId) : undefined),
    contributorCount: new Set(placed.map((p) => p.authorUserId)).size,
    solved,
  };
  await redis.set(reportKey(postId, day), JSON.stringify(report));
  return report;
}

/** Advance to the next level and start a fresh board — at most once per day. */
async function advanceLevelOnce(postId: string, day: string, solvedLevel: number): Promise<void> {
  if (await redis.get(advancedKey(postId, day))) return;
  await redis.set(advancedKey(postId, day), '1');
  await redis.set(levelKey(postId), String(nextLevelNumber(solvedLevel)));
  await resetBoardParts(postId);
}

/** Post the Reddit report comment at most once per day. */
async function postReportOnce(
  postId: string,
  day: string,
  report: DailyRunReport,
  force: boolean
): Promise<void> {
  if (!force && (await redis.get(postedKey(postId, day)))) return;
  if (!isPostThingId(postId)) {
    console.error(`daily report: not a post id: ${postId}`);
    return;
  }
  try {
    await reddit.submitComment({ id: postId, text: buildDailyComment(report) });
    await redis.set(postedKey(postId, day), '1');
    if (report.solved) {
      await redis.set(
        solvedKey(postId, report.level),
        JSON.stringify({ contributorCount: report.contributorCount, day })
      );
    }
  } catch (err) {
    console.error('daily report comment failed:', err);
  }
}

function progressBar(p: number): string {
  const n = 12;
  const filled = Math.round(Math.max(0, Math.min(1, p)) * n);
  return '⚙️'.repeat(filled) + '▫️'.repeat(n - filled);
}

/** The Daily Run Report comment. Golden Cog celebrated; Wrench credited gently. */
export function buildDailyComment(r: DailyRunReport): string {
  const bar = progressBar(r.progress);
  const lines: string[] = [];

  if (r.solved) {
    lines.push(`# 🎉 SOLVED! Level ${r.level} cleared!`);
    lines.push('');
    lines.push(`The marble reached the goal — built by **${r.contributorCount}** contributor(s). ${bar} 100%`);
    if (r.goldenCog) {
      lines.push('');
      lines.push(`🥇 **Golden Cog** — u/${r.goldenCog.author}'s ${r.goldenCog.type} drove it home.`);
    }
    lines.push('');
    lines.push(`**Level ${nextLevelNumber(r.level)} begins now** — fresh board, the goal has moved further. ⏭️ Next run in 24h.`);
    return lines.join('\n');
  }

  lines.push(`# ⚙️ The Daily Machine — Level ${r.level}`);
  lines.push('');
  let cmp = '';
  if (r.previousDistance !== null) {
    if (r.distanceToGoal < r.previousDistance) cmp = ` — ▲ **${r.previousDistance - r.distanceToGoal}** closer than yesterday`;
    else if (r.distanceToGoal > r.previousDistance) cmp = ` — ▼ ${r.distanceToGoal - r.previousDistance} farther than yesterday`;
    else cmp = ' — even with yesterday';
  }
  lines.push(`Distance to goal: **${r.distanceToGoal}**${cmp}`);
  lines.push(`${bar} ${Math.round(r.progress * 100)}% of the way there`);
  if (r.goldenCog) {
    lines.push('');
    lines.push(`🥇 **Golden Cog** — u/${r.goldenCog.author}'s ${r.goldenCog.type} pushed the marble furthest. Nice work.`);
  }
  if (r.wrench) {
    lines.push('');
    lines.push(`🔧 **Wrench** — the marble came to rest at u/${r.wrench.author}'s ${r.wrench.type}. So close — tomorrow's the day.`);
  }
  lines.push('');
  lines.push(`Contributors today: **${r.contributorCount}**. ⏭️ Next run in 24h.`);
  return lines.join('\n');
}
