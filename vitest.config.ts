import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The simulation core is headless (no DOM); run it in plain Node.
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // matter-js can crash a worker thread when several suites import it at once;
    // run suites sequentially in forked processes for reliable, isolated runs.
    pool: 'forks',
    fileParallelism: false,
  },
});
