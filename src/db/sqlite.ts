import fs from 'node:fs';
import path from 'node:path';
import type BetterSqlite3 from 'better-sqlite3';
import { DbError, type Conn, type Database, type Param, type Params, type Row, type RunResult, type TxConn } from './types.js';

/**
 * SQLite, for local development and the tests. better-sqlite3 is synchronous, but a request's work is spread over awaits,
 * so two requests could interleave their statements on the one connection. A mutex keeps a transaction to itself: while
 * one request holds it, every other request's queries wait.
 */
class Mutex {
  private tail: Promise<void> = Promise.resolve();

  async acquire(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => (release = resolve));
    const prev = this.tail;
    this.tail = prev.then(() => next);
    await prev;
    return release;
  }
}

function bind(params: Params): unknown[] {
  return params.map((p: Param) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p));
}

function wrap(e: unknown): never {
  if (e instanceof Error) {
    throw new DbError(e.message, null, (e as { code?: string }).code ?? null, { cause: e });
  }
  throw e;
}

class SqliteConn implements TxConn {
  readonly driver = 'sqlite' as const;
  readonly forUpdate = '';
  private holding: (() => void) | null = null;

  constructor(
    private readonly db: BetterSqlite3.Database,
    private readonly mutex: Mutex,
  ) {}

  get inTransaction(): boolean {
    return this.holding !== null;
  }

  private async locked<T>(fn: () => T): Promise<T> {
    if (this.holding) {
      try {
        return fn();
      } catch (e) {
        wrap(e);
      }
    }
    const release = await this.mutex.acquire();
    try {
      return fn();
    } catch (e) {
      wrap(e);
    } finally {
      release();
    }
  }

  all<T = Row>(sql: string, params: Params = []): Promise<T[]> {
    return this.locked(() => this.db.prepare(sql).all(...bind(params)) as T[]);
  }

  one<T = Row>(sql: string, params: Params = []): Promise<T | null> {
    return this.locked(() => (this.db.prepare(sql).get(...bind(params)) as T | undefined) ?? null);
  }

  val<T = unknown>(sql: string, params: Params = []): Promise<T | null> {
    return this.locked(() => {
      const row = this.db.prepare(sql).raw(true).get(...bind(params)) as unknown[] | undefined;
      return row === undefined ? null : ((row[0] ?? null) as T | null);
    });
  }

  run(sql: string, params: Params = []): Promise<RunResult> {
    return this.locked(() => {
      const info = this.db.prepare(sql).run(...bind(params));
      return { insertId: Number(info.lastInsertRowid), changes: info.changes };
    });
  }

  /** Several statements at once, without parameters (schema files). */
  exec(sql: string): Promise<void> {
    return this.locked(() => {
      this.db.exec(sql);
    });
  }

  async transaction<T>(fn: (tx: TxConn) => Promise<T>): Promise<T> {
    if (this.holding) {
      throw new Error('Transactions do not nest.');
    }
    this.holding = await this.mutex.acquire();
    try {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(this);
        this.db.exec('COMMIT');
        return result;
      } catch (e) {
        if (this.db.inTransaction) this.db.exec('ROLLBACK');
        throw e;
      }
    } finally {
      const release = this.holding;
      this.holding = null;
      release();
    }
  }

  withLock<T>(_name: string, fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  release(): void {
    // Nothing to hand back: every connection shares the one database handle.
  }
}

export class SqliteDatabase implements Database {
  readonly driver = 'sqlite' as const;
  private readonly mutex = new Mutex();

  private constructor(
    private readonly db: BetterSqlite3.Database,
    /** True when the file didn't exist yet, so it needs the schema. */
    readonly isNew: boolean,
  ) {}

  static async open(file: string): Promise<SqliteDatabase> {
    let Sqlite: typeof BetterSqlite3;
    try {
      Sqlite = (await import('better-sqlite3')).default;
    } catch {
      throw new Error('DB_DRIVER=sqlite needs the better-sqlite3 package, a dev dependency: run `npm install` (with dev dependencies).');
    }
    const memory = file === ':memory:';
    const isNew = memory || !fs.existsSync(file);
    if (!memory) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
    }
    const db = new Sqlite(file);
    db.pragma('foreign_keys = ON');
    if (!memory) db.pragma('journal_mode = WAL');
    return new SqliteDatabase(db, isNew);
  }

  /**
   * better-sqlite3 opens databases in SQLite's defensive mode, which forbids editing sqlite_master. Upgrade 003 widens a
   * CHECK that way, so the upgrades run with it off.
   */
  allowSchemaEdits(on: boolean): void {
    this.db.unsafeMode(on);
  }

  connect(): Conn {
    return new SqliteConn(this.db, this.mutex);
  }

  connectForSession(): Conn {
    return this.connect();
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
