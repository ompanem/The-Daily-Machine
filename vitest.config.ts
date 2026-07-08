import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The simulation core is headless (no DOM); run it in plain Node.
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
