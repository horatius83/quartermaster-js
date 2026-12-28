import type { Driver } from '../config.js';

/** A row as the database returns it. Repo functions narrow it to their own row types. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;
export type Param = string | number | bigint | boolean | null | undefined;
export type Params = readonly Param[];

export interface RunResult {
  insertId: number;
  changes: number;
}

/**
 * One request's connection: every query a request makes goes through it, so a
 * transaction or a named lock it starts covers everything it does until it ends.
 */
export interface Conn {
  readonly driver: Driver;
  all<T = Row>(sql: string, params?: Params): Promise<T[]>;
  one<T = Row>(sql: string, params?: Params): Promise<T | null>;
  /** The first column of the first row, or null when there's no row. */
  val<T = unknown>(sql: string, params?: Params): Promise<T | null>;
  run(sql: string, params?: Params): Promise<RunResult>;
  /** Run `fn` inside a transaction; rolls back and rethrows on any error. Transactions don't nest. */
  transaction<T>(fn: (tx: TxConn) => Promise<T>): Promise<T>;
  /**
   * Run `fn` holding a MySQL named lock, so only one request at a time runs it. For checks over a set of rows that row
   * locks can't cover (how many admins are left). SQLite, used only for local development, goes without.
   */
  withLock<T>(name: string, fn: () => Promise<T>): Promise<T>;
  readonly inTransaction: boolean;
  /** Hand the connection back, once nothing more will be asked of it. Safe to call more than once. */
  release(): void;
}

/** A connection inside a transaction. Only transaction() hands one out, so a query can't lock rows outside one. */
export interface TxConn extends Conn {
  /** Row-locking suffix for SELECTs (SQLite locks the whole file instead). */
  readonly forUpdate: string;
}

export interface Database {
  readonly driver: Driver;
  connect(): Conn;
  /** A connection for the session store, which can need one while a request still holds its own. */
  connectForSession(): Conn;
  close(): Promise<void>;
}

/** Thrown for a database error, with the driver's error number (MySQL) and message. */
export class DbError extends Error {
  constructor(
    message: string,
    readonly errno: number | null,
    readonly code: string | null,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'DbError';
  }

  /** True for a duplicate key, such as a username or item name that's already taken. */
  get isDuplicate(): boolean {
    return this.errno === 1062 || this.code === 'SQLITE_CONSTRAINT_UNIQUE' || this.code === 'SQLITE_CONSTRAINT_PRIMARYKEY';
  }
}
