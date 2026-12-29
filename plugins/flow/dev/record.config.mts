import { defineConfig } from 'vitest/config';

// Records the runs the replay test reads: `npm --prefix dev run record`. Never part of `test`.
export default defineConfig({
  test: {
    root: '..',
    include: ['tests/recorded/record.mts'],
    environment: 'node',
    testTimeout: 120_000,
  },
});
