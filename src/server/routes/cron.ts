import { Hono } from 'hono';
import { getCurrentPost } from '../core/machine';
import { runDailyCycle } from '../core/dailyRun';

export const cron = new Hono();

/**
 * Daily official run — fired by the scheduler task in devvit.json at 00:00 UTC.
 * The scheduler is app-level (no post context), so it runs the cycle for the
 * post recorded at creation time. Idempotent across retries.
 */
cron.post('/daily-run', async (c) => {
  const postId = await getCurrentPost();
  if (!postId) {
    return c.json({ status: 'skipped', message: 'no daily-machine post yet' }, 200);
  }
  try {
    const report = await runDailyCycle(postId);
    return c.json({ status: 'ok', day: report.day, outcome: report.outcome, solved: report.solved });
  } catch (error) {
    console.error(`Daily run failed: ${error}`);
    return c.json({ status: 'error', message: 'daily run failed' }, 500);
  }
});
