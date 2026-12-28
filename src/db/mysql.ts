import fs from 'node:fs';
import mysql from 'mysql2/promise';
import type { Config } from '../config.js';
import { DbError, type Conn, type Database, type Params, type Row, type RunResult, type TxConn } from './types.js';

function wrap(e: unknown): never {
  if (e instanceof Error) {
    const err = e as { errno?: number; code?: string };
    throw new DbError(e.message, err.errno ?? null, err.code ?? null, { cause: e });
  }
  throw e;
}

function bind(params: Params): unknown[] {
  return params.map((p) => (p === undefined ? null : p));
}

/** Connections for requests' own queries. */
const REQUEST_CONNECTIONS = 10;
/** Connections for the session store, which needs one while a request still holds its own (see MysqlDatabase). */
const SESSION_CONNECTIONS = 4;
/** How long a query waits for a free connection before it fails, in milliseconds. */
const CONNECTION_WAIT_MS = 10_000;

/** The parts of a mysql2 pool used here, so the tests can stand in for one. */
export interface PoolLike {
  getConnection(): Promise<PoolConnectionLike>;
  end(): Promise<void>;
}
export interface PoolConnectionLike {
  query(sql: string, params: unknown[]): Promise<[unknown, unknown]>;
  release(): void;
}

/**
 * A connection from `pool`, or an error if there is none within `waitMs`: mysql2 itself waits forever. It can't be told
 * to stop waiting either, so a connection that turns up after that goes straight back.
 */
function takeConnection(pool: PoolLike, waitMs: number): Promise<PoolConnectionLike> {
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new DbError(`Couldn’t get a database connection within ${waitMs / 1000} seconds.`, null, 'POOL_TIMEOUT'));
    }, waitMs);
    pool.getConnection().then(
      (conn) => {
        clearTimeout(timer);
        if (late) conn.release();
        else resolve(conn);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * A request's MySQL connection, taken from the pool on its first query and handed back when its handler is done, so a
 * transaction or GET_LOCK() covers everything the request does in between. Once handed back it can't be used again: a
 * query after that would take another connection, with nothing left to return it.
 */
class MysqlConn implements TxConn {
  readonly driver = 'mysql' as const;
  readonly forUpdate = ' FOR UPDATE';
  private conn: PoolConnectionLike | null = null;
  private connecting: Promise<PoolConnectionLike> | null = null;
  private inTx = false;
  private released = false;

  constructor(
    private readonly pool: PoolLike,
    private readonly waitMs: number,
  ) {}

  get inTransaction(): boolean {
    return this.inTx;
  }

  private async connection(): Promise<PoolConnectionLike> {
    if (this.released) throw new Error('This database connection has been handed back.');
    if (this.conn) return this.conn;
    this.connecting ??= takeConnection(this.pool, this.waitMs).then((conn) => {
      if (this.released) {
        conn.release();
        throw new Error('This database connection was handed back before it was ready.');
      }
      return (this.conn = conn);
    });
    return this.connecting;
  }

  private async query(sql: string, params: Params): Promise<unknown> {
    const conn = await this.connection();
    try {
      const [result] = await conn.query(sql, bind(params));
      return result;
    } catch (e) {
      wrap(e);
    }
  }

  async all<T = Row>(sql: string, params: Params = []): Promise<T[]> {
    return (await this.query(sql, params)) as T[];
  }

  async one<T = Row>(sql: string, params: Params = []): Promise<T | null> {
    const rows = (await this.query(sql, params)) as T[];
    return rows[0] ?? null;
  }

  async val<T = unknown>(sql: string, params: Params = []): Promise<T | null> {
    const row = await this.one<Row>(sql, params);
    if (!row) return null;
    const first = Object.values(row)[0];
    return (first ?? null) as T | null;
  }

  async run(sql: string, params: Params = []): Promise<RunResult> {
    const result = (await this.query(sql, params)) as mysql.ResultSetHeader;
    return { insertId: result.insertId, changes: result.affectedRows };
  }

  async transaction<T>(fn: (tx: TxConn) => Promise<T>): Promise<T> {
    if (this.inTx) {
      throw new Error('Transactions do not nest.');
    }
    await this.query('START TRANSACTION', []);
    this.inTx = true;
    try {
      const result = await fn(this);
      await this.query('COMMIT', []);
      return result;
    } catch (e) {
      await this.query('ROLLBACK', []).catch(() => undefined);
      throw e;
    } finally {
      this.inTx = false;
    }
  }

  async withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const lock = 'quartermaster_' + name;
    if (Number(await this.val('SELECT GET_LOCK(?, 10)', [lock])) !== 1) {
      throw new Error('The ledger is busy. Try again in a moment.');
    }
    try {
      return await fn();
    } finally {
      await this.query('SELECT RELEASE_LOCK(?)', [lock]);
    }
  }

  release(): void {
    this.released = true;
    this.conn?.release();
    this.conn = null;
  }
}

/** mysql2's TLS options. It checks the certificate's host name only when asked to, and its issuer unless told not to. */
function sslOptions(tls: Config['mysql']['tls']): mysql.SslOptions | undefined {
  if (!tls) return undefined;
  return {
    rejectUnauthorized: true,
    verifyIdentity: tls.checkHost,
    ...(tls.caPath ? { ca: fs.readFileSync(tls.caPath, 'utf8') } : {}),
  };
}

export function poolOptions(cfg: Config['mysql'], connectionLimit: number): mysql.PoolOptions {
  return {
    host: cfg.host,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    password: cfg.password,
    ssl: sslOptions(cfg.tls),
    allowPublicKeyRetrieval: cfg.allowPublicKeyRetrieval,
    charset: 'utf8mb4',
    // Dates come back as 'YYYY-MM-DD HH:MM:SS' text, the same on MySQL as on SQLite, and DECIMAL weights as numbers.
    dateStrings: true,
    decimalNumbers: true,
    supportBigNumbers: true,
    timezone: 'Z',
    connectionLimit,
    waitForConnections: true,
  };
}

function createPool(cfg: Config['mysql'], connectionLimit: number): mysql.Pool {
  const pool = mysql.createPool(poolOptions(cfg, connectionLimit));
  pool.on('connection', (conn) => {
    void conn.query("SET time_zone = '+00:00'");
  });
  return pool;
}

/**
 * Two pools, because the session store needs a connection while a request still holds one: signing in swaps the session
 * partway through, and a response is sent once its session is saved. From a single pool, enough requests at once would
 * hold every connection while each waited for one more, and none could finish. The session store never waits for a
 * request's connection, so its own pool always frees up.
 */
export class MysqlDatabase implements Database {
  readonly driver = 'mysql' as const;

  constructor(
    private readonly requests: PoolLike,
    private readonly sessions: PoolLike,
    private readonly waitMs = CONNECTION_WAIT_MS,
  ) {}

  static async open(cfg: Config['mysql']): Promise<MysqlDatabase> {
    return new MysqlDatabase(createPool(cfg, REQUEST_CONNECTIONS), createPool(cfg, SESSION_CONNECTIONS));
  }

  connect(): Conn {
    return new MysqlConn(this.requests, this.waitMs);
  }

  connectForSession(): Conn {
    return new MysqlConn(this.sessions, this.waitMs);
  }

  async close(): Promise<void> {
    await Promise.all([this.requests.end(), this.sessions.end()]);
  }
}
