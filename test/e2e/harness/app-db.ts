// The app's own database code, run inside the test process: for building the template databases and for the checks
// that look at a database directly rather than through a browser.

import type { Request, Response } from 'express';
import { loadConfig, type Config } from '../../../src/config.js';
import { openDatabase, type Conn, type Database } from '../../../src/db/index.js';
import { Ctx } from '../../../src/http/context.js';
import { html } from '../../../src/lib/html.js';

export interface AppDb {
  db: Database;
  conn: Conn;
  config: Config;
  /**
   * A request context with no request behind it, for the app's repo functions: nobody is signed in, so log entries
   * have no actor, as for a script run from the command line.
   */
  ctx: Ctx;
  close(): Promise<void>;
}

/**
 * Open (creating or upgrading, as the app does when it starts) the SQLite database at `file`. `env` adds settings, e.g.
 * CAMPAIGN_NAME for upgrade 002.
 */
export async function openAppDb(file: string, env: Record<string, string> = {}): Promise<AppDb> {
  const config = loadConfig({ DB_DRIVER: 'sqlite', SQLITE_PATH: file, SESSION_SECRET: 'unused', PASSWORD_COST: '4', ...env });
  const db = await openDatabase(config);
  const conn = db.connect();
  const ctx = new Ctx({} as Request, { setHeader() {} } as unknown as Response, conn, config, async () => html``);
  ctx.memo.set('user', null); // signed out
  return {
    db,
    conn,
    config,
    ctx,
    async close() {
      conn.release();
      await db.close();
    },
  };
}
