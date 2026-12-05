import mysql from 'mysql2/promise';
import type { Config } from '../config.js';
import { DbError, type Conn, type Database, type Params, type Row, type RunResult } from './types.js';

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

/**
 * A request's MySQL connection, taken from the pool on its first query and handed back when the request ends, so a
 * transaction or GET_LOCK() covers everything the request does in between.
 */
class MysqlConn implements Conn {
  readonly driver = 'mysql' as const;
  readonly forUpdate = ' FOR UPDATE';
  private conn: mysql.PoolConnection | null = null;
  private connecting: Promise<mysql.PoolConnection> | null = null;
  private inTx = false;

  constructor(private readonly pool: mysql.Pool) {}

  get inTransaction(): boolean {
    return this.inTx;
  }

  private async connection(): Promise<mysql.PoolConnection> {
    if (this.conn) return this.conn;
    this.connecting ??= this.pool.getConnection().then((c) => (this.conn = c));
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

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inTx) {
      throw new Error('Transactions do not nest.');
    }
    await this.query('START TRANSACTION', []);
    this.inTx = true;
    try {
      const result = await fn();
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
    if (this.conn) {
      this.conn.release();
      this.conn = null;
    }
    this.connecting = null;
  }
}

export class MysqlDatabase implements Database {
  readonly driver = 'mysql' as const;

  private constructor(private readonly pool: mysql.Pool) {}

  static async open(cfg: Config['mysql']): Promise<MysqlDatabase> {
    const pool = mysql.createPool({
      host: cfg.host,
      port: cfg.port,
      database: cfg.database,
      user: cfg.user,
      password: cfg.password,
      charset: 'utf8mb4',
      // Dates come back as 'YYYY-MM-DD HH:MM:SS' text, the same on MySQL as on SQLite, and DECIMAL weights as numbers.
      dateStrings: true,
      decimalNumbers: true,
      supportBigNumbers: true,
      timezone: 'Z',
      connectionLimit: 10,
      waitForConnections: true,
    });
    pool.on('connection', (conn) => {
      conn.query("SET time_zone = '+00:00'");
    });
    return new MysqlDatabase(pool);
  }

  connect(): MysqlConn {
    return new MysqlConn(this.pool);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
