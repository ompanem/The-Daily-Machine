import { Hono } from 'hono';
import type { UiResponse } from '@devvit/web/shared';
import { context } from '@devvit/web/server';
import { createPost } from '../core/post';
import { utcDayKey } from '../../shared/day';
import { clearBoard, resetUserPlacement } from '../core/machine';
import { runDailyCycle } from '../core/dailyRun';

export const menu = new Hono();

menu.post('/post-create', async (c) => {
  try {
    const post = await createPost();

    return c.json<UiResponse>(
      {
        navigateTo: `https://reddit.com/r/${context.subredditName}/comments/${post.id}`,
      },
      200
    );
  } catch (error) {
    console.error(`Error creating post: ${error}`);
    return c.json<UiResponse>(
      {
        showToast: 'Failed to create post',
      },
      400
    );
  }
});

// --- DEV TOOLS (remove before submission) --------------------------------
// Post-level moderator menu items for testing placement repeatedly. There is
// no dev-flag mechanism in this template, so they are just clearly labelled.

menu.post('/reset-placement', async (c) => {
  const { postId, userId } = context;
  if (!postId || !userId) {
    return c.json<UiResponse>({ showToast: 'Dev: no post/user context' }, 400);
  }
  try {
    await resetUserPlacement(postId, utcDayKey(), userId);
    return c.json<UiResponse>({ showToast: 'Dev: you can place another part today' }, 200);
  } catch (error) {
    console.error(`Dev reset-placement failed: ${error}`);
    return c.json<UiResponse>({ showToast: 'Dev: reset failed' }, 400);
  }
});

menu.post('/clear-board', async (c) => {
  const { postId, userId } = context;
  if (!postId) {
    return c.json<UiResponse>({ showToast: 'Dev: no post context' }, 400);
  }
  try {
    await clearBoard(postId);
    // Fresh board should be buildable again — also clear the caller's daily flag.
    if (userId) await resetUserPlacement(postId, utcDayKey(), userId);
    return c.json<UiResponse>({ showToast: 'Dev: board fully cleared (all days)' }, 200);
  } catch (error) {
    console.error(`Dev clear-board failed: ${error}`);
    return c.json<UiResponse>({ showToast: 'Dev: clear failed' }, 400);
  }
});

menu.post('/force-daily-run', async (c) => {
  const { postId } = context;
  if (!postId) {
    return c.json<UiResponse>({ showToast: 'Dev: no post context' }, 400);
  }
  try {
    const report = await runDailyCycle(postId, { force: true });
    return c.json<UiResponse>(
      { showToast: `Dev: ran daily cycle — ${report.outcome} (Lv ${report.level})` },
      200
    );
  } catch (error) {
    console.error(`Dev force-daily-run failed: ${error}`);
    return c.json<UiResponse>({ showToast: 'Dev: daily run failed' }, 400);
  }
});
