import { defineConfig } from 'vitest/config';

// The tests that run on a real MySQL or MariaDB. Run by test/mysql/run.mjs (npm run test:mysql), which starts the server
// and says where it is.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: [
      'node_modules/**',
      // These use SQLite or a stand-in for MySQL whatever the server, or no database at all.
      ...['config', 'db', 'form', 'money', 'mysql-pool', 'spells', 'text'].map((name) => `test/${name}.test.ts`),
    ],
    environment: 'node',
    setupFiles: ['test/mysql/setup.ts'],
    // Each test makes a database of its own, so files can run side by side.
    pool: 'forks',
    // Making one takes a moment, longer on a busy machine.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
