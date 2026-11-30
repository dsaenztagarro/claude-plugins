import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    root: '..',
    include: ['**/*.test.mts'],
    exclude: ['**/node_modules/**'],
    environment: 'node',
    // The tests run real git and real gate rounds, many runs at once: five seconds is not a bound they keep under load.
    testTimeout: 30_000,
  },
});
