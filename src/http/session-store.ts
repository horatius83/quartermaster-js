import session from 'express-session';
import type { Database } from '../db/index.js';

declare module 'express-session' {
  interface SessionData {
    user_id: number;
    /** The login's session_version when it signed in; a new password bumps it, signing this session out. */
    session_version: number;
    csrf: string;
    /** The campaign a DM is running now. */
    campaign_id: number;
    flash: { message: string; kind: 'ok' | 'warn' | 'error' }[];
    /** Form input kept by backWithError() for the page it sends the browser back to. */
    old_input: { path: string; fields: Record<string, string | string[]>; at: number };
    admin_exists: boolean;
    /** The last few CSV imports added, by the id on their review page (handlers/import-rows.ts). */
    imports_done: string[];
    /** How the player last chose to sort My pack. */
    pack_sort: 'category' | 'name' | 'weight';
    /** And which way. */
    pack_dir: 'asc' | 'desc';
  }
}

/** How long a session lasts: 30 days. */
export const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** Sessions kept in the app's own database (table qm_sessions), so they survive restarts and redeploys. */
export class DbSessionStore extends session.Store {
  private lastPurge = 0;

  constructor(private readonly db: Database) {
    super();
  }

  private async use<T>(fn: (conn: ReturnType<Database['connect']>) => Promise<T>): Promise<T> {
    const conn = this.db.connectForSession();
    try {
      return await fn(conn);
    } finally {
      conn.release();
    }
  }

  private expiry(sess: session.SessionData): number {
    const expires = sess.cookie?.expires;
    return expires ? new Date(expires).getTime() : Date.now() + SESSION_LIFETIME_MS;
  }

  override get(sid: string, callback: (err: unknown, session?: session.SessionData | null) => void): void {
    this.use((conn) => conn.one<{ data: string; expires_at: number }>('SELECT data, expires_at FROM qm_sessions WHERE sid = ?', [sid]))
      .then((row) => {
        if (!row || Number(row.expires_at) < Date.now()) return callback(null, null);
        callback(null, JSON.parse(row.data) as session.SessionData);
      })
      .catch((e) => callback(e));
  }

  override set(sid: string, sess: session.SessionData, callback?: (err?: unknown) => void): void {
    const data = JSON.stringify(sess);
    const expires = this.expiry(sess);
    this.use(async (conn) => {
      const updated = await conn.run('UPDATE qm_sessions SET data = ?, expires_at = ? WHERE sid = ?', [data, expires, sid]);
      if (updated.changes === 0) {
        try {
          await conn.run('INSERT INTO qm_sessions (sid, data, expires_at) VALUES (?, ?, ?)', [sid, data, expires]);
        } catch {
          // Another request for the same new session inserted it first (MySQL counts an unchanged row as not updated).
          await conn.run('UPDATE qm_sessions SET data = ?, expires_at = ? WHERE sid = ?', [data, expires, sid]);
        }
      }
      // Now and then, clear out sessions that have run out.
      if (Date.now() - this.lastPurge > 60 * 60 * 1000) {
        this.lastPurge = Date.now();
        await conn.run('DELETE FROM qm_sessions WHERE expires_at < ?', [Date.now()]);
      }
    })
      .then(() => callback?.())
      .catch((e) => callback?.(e));
  }

  override destroy(sid: string, callback?: (err?: unknown) => void): void {
    this.use((conn) => conn.run('DELETE FROM qm_sessions WHERE sid = ?', [sid]))
      .then(() => callback?.())
      .catch((e) => callback?.(e));
  }

  override touch(sid: string, sess: session.SessionData, callback?: (err?: unknown) => void): void {
    this.use((conn) => conn.run('UPDATE qm_sessions SET expires_at = ? WHERE sid = ?', [this.expiry(sess), sid]))
      .then(() => callback?.())
      .catch((e) => callback?.(e));
  }
}
