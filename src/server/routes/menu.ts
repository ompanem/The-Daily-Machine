import { Hono } from 'hono';
import type { UiResponse } from '@devvit/web/shared';
import { context } from '@devvit/web/server';
import { createPost } from '../core/post';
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

// Moderator-only post menu item (forUserType:"moderator" in devvit.json): run
// today's official simulation immediately instead of waiting for the 00:00 UTC
// scheduler — for seeding the first run and hosting an on-demand showing.
menu.post('/force-daily-run', async (c) => {
  const { postId } = context;
  if (!postId) {
    return c.json<UiResponse>({ showToast: 'No post context' }, 400);
  }
  try {
    const report = await runDailyCycle(postId, { force: true });
    return c.json<UiResponse>(
      { showToast: `The machine ran — ${report.outcome} (Lv ${report.level})` },
      200
    );
  } catch (error) {
    console.error(`force-daily-run failed: ${error}`);
    return c.json<UiResponse>({ showToast: 'Daily run failed' }, 400);
  }
});
