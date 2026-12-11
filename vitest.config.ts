import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Needs a MySQL or MariaDB server: npm run test:mysql runs it (vitest.mysql.config.ts).
    exclude: ['test/mysql/**', 'node_modules/**'],
    environment: 'node',
    // Each test file builds its own app on its own in-memory SQLite database, so files can run side by side.
    pool: 'forks',
  },
});
