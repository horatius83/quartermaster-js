// npm run test:mysql
// Runs the tests that use a database (vitest.mysql.config.ts) against throwaway MySQL and MariaDB containers, removing
// them afterwards. Needs Docker and npm install. The first run downloads the images. Arguments after -- go to Vitest,
// e.g. npm run test:mysql -- test/mysql
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import mysql from 'mysql2/promise';

const ROOT = path.resolve(import.meta.dirname, '../..');
const IMAGES = ['mysql:8.4', 'mariadb:11.4'];
const CONTAINER = `qm-js-mysql-test-${process.pid}`; // so two checkouts' runs don't remove each other's
const PASSWORD = randomBytes(12).toString('hex');

const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8' });
const cleanUp = () => docker('rm', '-f', '-v', CONTAINER);

/** The container's log, which says why a server stopped. */
const logsOf = () => {
  const logs = docker('logs', '--tail', '40', CONTAINER);
  return (logs.stdout + logs.stderr).trim();
};

/**
 * Wait for the server to answer. Its first start sets the data folder up, with the network off, then restarts, and a
 * mistake in its settings only stops it then.
 */
async function waitFor(port) {
  let last;
  for (let tries = 0; tries < 120; tries++) {
    if (docker('inspect', '--format', '{{.State.Running}}', CONTAINER).stdout.trim() !== 'true') {
      throw new Error(`The database stopped before it took connections:\n${logsOf()}`);
    }
    try {
      const conn = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root', password: PASSWORD, allowPublicKeyRetrieval: true, connectTimeout: 2000 });
      const [rows] = await conn.query('SELECT VERSION() AS version');
      await conn.end();
      return rows[0].version;
    } catch (e) {
      last = e;
      await sleep(1000);
    }
  }
  throw new Error('The database never came up.', { cause: last });
}

async function test(image) {
  console.log(`\n=== ${image} ===`);
  // Its files stay in memory, since every test makes a database. Docker picks a free port, on this machine only.
  const started = docker(
    'run', '-d', '--name', CONTAINER, '-p', '127.0.0.1::3306', '--tmpfs', '/var/lib/mysql',
    '-e', `MYSQL_ROOT_PASSWORD=${PASSWORD}`, '-e', `MARIADB_ROOT_PASSWORD=${PASSWORD}`,
    image, '--max-connections=1000',
  );
  if (started.status !== 0) throw new Error(`Couldn’t start ${image}: ${started.stderr || started.error}`);
  const published = docker('port', CONTAINER, '3306/tcp').stdout.trim();
  const port = Number(published.split(':').pop());
  if (!published || !Number.isInteger(port) || port < 1) {
    // Usually the server stopped as soon as it started; its log says why.
    throw new Error(`${image} has no port to connect to:\n${logsOf()}`);
  }
  console.log(`Version ${await waitFor(port)}, on port ${port}`);

  const vitest = spawn(
    process.execPath,
    [path.join(ROOT, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'vitest.mysql.config.ts', ...process.argv.slice(2)],
    { cwd: ROOT, stdio: 'inherit', env: { ...process.env, QM_TEST_MYSQL_PORT: String(port), QM_TEST_MYSQL_PASSWORD: PASSWORD } },
  );
  return new Promise((resolve, reject) => {
    vitest.on('error', reject);
    vitest.on('exit', (code) => resolve(code === 0));
  });
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    cleanUp();
    process.exit(1);
  });
}

const failed = [];
for (const image of IMAGES) {
  try {
    if (!(await test(image))) failed.push(image);
  } catch (e) {
    console.error(e);
    failed.push(image);
  } finally {
    cleanUp();
  }
}
console.log(failed.length ? `\nFailed on ${failed.join(' and ')}.` : '\nAll passed.');
process.exit(failed.length ? 1 : 0);
