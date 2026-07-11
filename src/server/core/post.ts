import { reddit } from '@devvit/web/server';
import { setCurrentPost } from './machine';

export const createPost = async () => {
  const post = await reddit.submitCustomPost({
    title: 'the-daily-machine',
  });
  // Record it as THE daily-machine post so the (post-less) scheduler can find it.
  await setCurrentPost(post.id);
  return post;
};
