import { defineConfig, devices } from '@playwright/test';
import { baseUrlFor, ROOT, serverEnv, WORKERS } from './test/e2e/harness/env.js';

// End-to-end tests in real browsers. Each worker has a server and a database of its own (test/e2e/harness/env.ts),
// put back to a seeded template before every test (test/e2e/harness/harness.ts).
export default defineConfig({
  testDir: './test/e2e',
  globalSetup: './test/e2e/global-setup.ts',
  // Every test resets its worker's database first, so any test can run on any worker.
  fullyParallel: true,
  workers: WORKERS,
  forbidOnly: !!process.env.CI,
  // One retry everywhere: on Windows a browser sometimes hangs closing a test's context after its steps passed (see
  // the README), and the retry turns that into a test reported as flaky rather than a failed run.
  retries: 1,
  reporter: process.env.CI ? [['github'], ['list']] : [['list'], ['html', { open: 'never' }]],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
  ],
  // One server per worker, the app as `npm run dev` runs it (without restarting on changes). A server already
  // listening on one of the ports stops the run instead of being reused: it could be another checkout's, on a database
  // the tests don't reset.
  webServer: Array.from({ length: WORKERS }, (_, worker) => ({
    command: 'node --import tsx src/server.ts',
    cwd: ROOT,
    env: serverEnv(worker),
    url: `${baseUrlFor(worker)}/login`,
    reuseExistingServer: false,
    stdout: 'ignore' as const,
    stderr: 'pipe' as const,
    timeout: 60_000,
  })),
});
