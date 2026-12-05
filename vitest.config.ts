import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Each test file builds its own app on its own in-memory SQLite database, so files can run side by side.
    pool: 'forks',
  },
});
