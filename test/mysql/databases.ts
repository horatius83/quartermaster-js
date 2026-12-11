// Throwaway databases on the server test/mysql/run.mjs started, for the tests it runs.

import { randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import type { Database } from '../../src/db/index.js';

const port = process.env.QM_TEST_MYSQL_PORT;

/** Whether this run is on MySQL or MariaDB (npm run test:mysql) rather than SQLite. */
export const onMysql = port !== undefined;

/** The server's superuser: databases are made and dropped as it, and the app signs in as it too. */
const ROOT = { host: '127.0.0.1', port: Number(port), user: 'root', password: process.env.QM_TEST_MYSQL_PASSWORD ?? '' };

const made: string[] = [];
const toClose: Database[] = [];

/** A connection to `database`, or to none, for statements the app wouldn't run. Runs several at a time if asked. */
export function rawConnection(database?: string): Promise<mysql.Connection> {
  return mysql.createConnection({ ...ROOT, database, allowPublicKeyRetrieval: true, multipleStatements: true });
}

/** Make an empty database, and return the settings that point the app at it. */
export async function freshDatabase(): Promise<Record<string, string>> {
  const name = `qm_test_${randomBytes(8).toString('hex')}`;
  const root = await rawConnection();
  try {
    await root.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } finally {
    await root.end();
  }
  made.push(name);
  return {
    DB_DRIVER: 'mysql',
    DB_HOST: ROOT.host,
    DB_PORT: String(ROOT.port),
    DB_NAME: name,
    DB_USER: ROOT.user,
    DB_PASSWORD: ROOT.password,
  };
}

/** Close `db` once its test file is done. */
export function closeLater(db: Database): void {
  toClose.push(db);
}

/** Close and drop everything the test file made. */
export async function dropDatabases(): Promise<void> {
  await Promise.all(toClose.splice(0).map((db) => db.close().catch(() => undefined))); // a test may have closed its own
  const root = await rawConnection();
  try {
    for (const name of made.splice(0)) await root.query(`DROP DATABASE IF EXISTS ${name}`);
  } finally {
    await root.end();
  }
}
