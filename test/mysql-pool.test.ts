import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDatabase, type Conn, type Database, type Params } from '../src/db/index.js';
import { MysqlDatabase, type PoolConnectionLike, type PoolLike } from '../src/db/mysql.js';
import { Browser, setUpDm } from './helpers.js';

/**
 * Stands in for a mysql2 pool: at most `limit` connections out at once, and anyone past that waits, with no time limit,
 * as mysql2 makes them. Queries run on a SQLite database, each taking a moment as they would over a network.
 */
class FakePool implements PoolLike {
  out = 0;
  /** Each statement, with the number of the connection that ran it. */
  readonly log: { conn: number; sql: string }[] = [];
  private taken = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly sqlite: Conn,
    private readonly limit: number,
  ) {}

  async getConnection(): Promise<PoolConnectionLike> {
    if (this.out < this.limit) this.out++;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    const id = ++this.taken;
    let released = false;
    return {
      query: async (sql, params) => {
        if (released) throw new Error('Query on a released connection.');
        this.log.push({ conn: id, sql });
        await sleep(1);
        return [await this.answer(sql, params as Params), undefined];
      },
      release: () => {
        if (released) throw new Error('Released twice.');
        released = true;
        const next = this.waiting.shift();
        if (next) next();
        else this.out--;
      },
    };
  }

  private async answer(sql: string, params: Params): Promise<unknown> {
    // These tests check which connection a transaction's statements run on, not that they're undone together.
    if (/^(START TRANSACTION|COMMIT|ROLLBACK)$/.test(sql)) return {};
    if (/_LOCK\(/.test(sql)) return [{ ok: 1 }];
    if (/^\s*SELECT/i.test(sql)) return this.sqlite.all(sql.replace(/ FOR UPDATE$/, ''), params);
    const { insertId, changes } = await this.sqlite.run(sql, params);
    return { insertId, affectedRows: changes };
  }

  async end(): Promise<void> {}
}

let sqlite: Database | null = null;

afterEach(async () => {
  await sqlite?.close();
  sqlite = null;
});

async function fakes(waitMs?: number, limits = { requests: 10, sessions: 4 }, env: Record<string, string> = {}) {
  const config = loadConfig({ DB_DRIVER: 'sqlite', SQLITE_PATH: ':memory:', SESSION_SECRET: 'x', PASSWORD_COST: '4', ...env });
  sqlite = await openDatabase(config);
  const requests = new FakePool(sqlite.connect(), limits.requests);
  const sessions = new FakePool(sqlite.connect(), limits.sessions);
  const db = new MysqlDatabase(requests, sessions, waitMs);
  return { app: createApp({ config, db }), config, db, requests, sessions };
}

describe('more requests at once than the pool has connections', () => {
  it('answers them all when each saves its session', async () => {
    const t = await fakes();
    const dm = await setUpDm({ ...t, conn: sqlite!.connect() });
    const answers = await Promise.all(Array.from({ length: 50 }, (_, i) => dm.post('/dm/campaigns/1', { name: `Crown ${i}` })));
    expect(answers.map((r) => r.status)).toEqual(Array(50).fill(303));
    expect([t.requests.out, t.sessions.out]).toEqual([0, 0]);
  });

  it('answers them all when each swaps its session partway through, as signing in does', async () => {
    // Each from its own address: a password being checked counts as a try, and one address gets only a few at a time.
    const t = await fakes(undefined, undefined, { CLIENT_IP_HEADER: 'X-Real-IP' });
    await setUpDm({ ...t, conn: sqlite!.connect() });
    const browsers = Array.from({ length: 30 }, () => new Browser(t.app));
    const answers = await Promise.all(browsers.map((b, i) => b.post('/login', { username: 'dm', password: 'dungeon123' }, { 'X-Real-IP': `203.0.113.${i + 1}` })));
    expect(answers.map((r) => r.headers.location)).toEqual(Array(30).fill('/'));
    expect([t.requests.out, t.sessions.out]).toEqual([0, 0]);
  });
});

describe('a visitor who hangs up', () => {
  it('leaves no connection behind, and the handler keeps the one it had', async () => {
    const t = await fakes();
    const dm = await setUpDm({ ...t, conn: sqlite!.connect() });
    const cookie = dm.agent.jar.getCookies({ path: '/', domain: '127.0.0.1', secure: false, script: false }).toValueString();
    const server = t.app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      t.requests.log.length = 0;
      const body = new URLSearchParams({ _csrf: dm.csrf, shared: '1' }).toString();
      const req = http.request({
        host: '127.0.0.1',
        port: (server.address() as AddressInfo).port,
        method: 'POST',
        path: '/dm/campaigns/1/purse',
        headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', 'content-length': body.length },
      });
      req.on('error', () => undefined);
      req.end(body);
      // Hang up while the purse's transaction is open.
      await expect.poll(() => t.requests.log.some((q) => q.sql === 'START TRANSACTION'), { interval: 1 }).toBe(true);
      req.destroy();
      await expect.poll(() => t.requests.log.some((q) => q.sql === 'COMMIT')).toBe(true);
      await expect.poll(() => [t.requests.out, t.sessions.out]).toEqual([0, 0]);
      expect(new Set(t.requests.log.map((q) => q.conn)).size).toBe(1);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('MysqlConn', () => {
  it('gives up waiting for a connection, and returns one that comes too late', async () => {
    const { db, requests } = await fakes(20, { requests: 1, sessions: 1 });
    const a = db.connect();
    const b = db.connect();
    await a.val('SELECT 1');
    await expect(b.val('SELECT 1')).rejects.toMatchObject({ code: 'POOL_TIMEOUT' });
    b.release();
    a.release(); // now b's place in the queue comes up
    await expect.poll(() => requests.out).toBe(0);
  });

  it('returns a connection that arrives after it was released', async () => {
    const { db, requests } = await fakes();
    const conn = db.connect();
    const query = conn.val('SELECT 1');
    conn.release();
    await expect(query).rejects.toThrow('handed back');
    expect(requests.out).toBe(0);
  });

  it('takes no connection once released', async () => {
    const { db, requests } = await fakes();
    const conn = db.connect();
    await conn.val('SELECT 1');
    conn.release();
    conn.release();
    await expect(conn.val('SELECT 1')).rejects.toThrow('handed back');
    expect(requests.out).toBe(0);
  });
});
