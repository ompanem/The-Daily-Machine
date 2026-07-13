import { describe, it, expect, vi } from 'vitest';
import type { DailyRunReport } from '../../shared/api';

// dailyRun imports redis/reddit at module load; stub them (buildDailyComment is pure).
vi.mock('@devvit/web/server', () => ({ redis: {}, reddit: {}, context: {} }));

import { buildDailyComment } from './dailyRun';

function report(over: Partial<DailyRunReport>): DailyRunReport {
  return {
    type: 'daily-run-report',
    day: '2026-07-09',
    level: 1,
    outcome: 'stuck',
    distanceToGoal: 300,
    previousDistance: 450,
    progress: 0.7,
    goldenCog: { partId: 'p1', type: 'ramp', author: 'alice' },
    wrench: { partId: 'p2', type: 'anvil', author: 'bob' },
    contributorCount: 4,
    solved: false,
    ...over,
  };
}

describe('buildDailyComment', () => {
  it('credits Golden Cog and Wrench with u/ handles, gently', () => {
    const text = buildDailyComment(report({}));
    expect(text).toContain('🥇');
    expect(text).toContain('u/alice');
    expect(text).toContain('🔧');
    expect(text).toContain('u/bob');
    // gentle, no shaming
    expect(text.toLowerCase()).not.toMatch(/fault|blame|ruined|failed you|idiot/);
    expect(text).toContain("tomorrow's the day");
  });

  it('shows distance-vs-yesterday and a ⚙️ progress bar and next-run note', () => {
    const text = buildDailyComment(report({}));
    expect(text).toContain('closer than yesterday'); // 300 < 450
    expect(text).toContain('⚙️');
    expect(text).toContain('Next run in 24h');
  });

  it('reads sanely on an empty day-zero board (0 contributors, no cog/wrench)', () => {
    const text = buildDailyComment(
      report({ contributorCount: 0, goldenCog: null, wrench: null, previousDistance: null, progress: 0 })
    );
    expect(text).toContain('No parts placed yet');
    expect(text).not.toContain('0 engineers'); // no hollow "0 engineers placed a part"
    expect(text).not.toContain('🥇');
    expect(text).not.toContain('🔧');
    expect(text).toContain('Next run in 24h');
  });

  it('celebrates and advances the level when solved', () => {
    const text = buildDailyComment(report({ solved: true, level: 2, progress: 1 }));
    expect(text).toContain('SOLVED');
    expect(text).toContain('Level 3 begins now'); // nextLevelNumber(2)
    expect(text).not.toContain('🔧'); // no wrench on a solve
  });
});
