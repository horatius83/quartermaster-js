// Where the end-to-end tests' servers listen and keep their databases. Shared by playwright.config.ts, global setup
// and the tests themselves, so all three agree.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '../../..');

/** How many Playwright workers run at once; each gets a server and a database of its own. */
export const WORKERS = Number(process.env.QM_E2E_WORKERS) || 4;

/**
 * The first worker's server port; worker n listens on BASE_PORT + n. QM_E2E_PORT moves them, e.g. to run beside
 * another checkout's run.
 */
export const BASE_PORT = Number(process.env.QM_E2E_PORT) || 8199;

/** Which worker this process is: Playwright numbers them from 0 in TEST_PARALLEL_INDEX, reused when a worker restarts. */
export const workerIndex = (): number => Number(process.env.TEST_PARALLEL_INDEX ?? 0);

export const portFor = (worker: number): number => BASE_PORT + worker;

export const baseUrlFor = (worker: number): string => `http://127.0.0.1:${portFor(worker)}`;

/**
 * The test databases' folder: /dev/shm (memory-backed) when there is one, else the system temp folder. On a disk,
 * SQLite waits for every write to reach it, which slows every test; the files are rebuilt for every test anyway.
 */
const DB_DIR = (() => {
  try {
    fs.accessSync('/dev/shm', fs.constants.W_OK);
    return '/dev/shm';
  } catch {
    return os.tmpdir();
  }
})();

/**
 * A test database's path. Names include the base port, so runs on different ports never share files. `which` is a
 * worker's number, 'seeded' / 'empty' for the templates resets copy from, or a scratch name.
 */
export const dbPath = (which: number | string): string => path.join(DB_DIR, `quartermaster-e2e-${BASE_PORT}-${which}.sqlite`);

/** Signs the test servers' session cookies; harness.ts signs hand-made sessions with it too. */
export const SESSION_SECRET = 'quartermaster-e2e';

/** The environment a worker's server runs with. Every setting is given, so a developer's .env can't change it. */
export function serverEnv(worker: number): Record<string, string> {
  return {
    DB_DRIVER: 'sqlite',
    SQLITE_PATH: dbPath(worker),
    PORT: String(portFor(worker)),
    SESSION_SECRET,
    BASE_PATH: '',
    TRUST_PROXY: 'false',
    // Lets tests act as visitors from different addresses (see the wrong-password tests in password.spec.ts).
    CLIENT_IP_HEADER: 'x-test-client-ip',
    // bcrypt's lowest cost: the default takes ~0.1 s per hash, and every test signs in.
    PASSWORD_COST: '4',
    // Browsing a category lists this many items at a time, so the demo's categories are long enough to show "Show more".
    SUGGEST_BROWSE_MAX: '4',
    CAMPAIGN_NAME: '',
    DEBUG: '1',
  };
}
