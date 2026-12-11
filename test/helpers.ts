import request from 'supertest';
import type { Response } from 'supertest';
import { createApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { openDatabase, type Conn, type Database } from '../src/db/index.js';
import { closeLater, freshDatabase, onMysql } from './mysql/databases.js';

export interface TestApp {
  app: ReturnType<typeof createApp>;
  db: Database;
  config: Config;
  /** A connection for checking and arranging rows directly. */
  conn: Conn;
}

/**
 * The app on a fresh in-memory SQLite database, or a fresh MySQL / MariaDB one under `npm run test:mysql`, hashing
 * passwords at bcrypt's lowest cost.
 */
export async function makeApp(env: Record<string, string> = {}): Promise<TestApp> {
  const database = onMysql ? await freshDatabase() : { DB_DRIVER: 'sqlite', SQLITE_PATH: ':memory:' };
  const config = loadConfig({ ...database, SESSION_SECRET: 'test-secret', PASSWORD_COST: '4', ...env });
  const db = await openDatabase(config);
  if (onMysql) closeLater(db);
  return { app: createApp({ config, db }), db, config, conn: db.connect() };
}

const CSRF = /name="_csrf" value="([0-9a-f]+)"|"X-CSRF-Token": "([0-9a-f]+)"/;

/** A browser with its own cookies, which picks up the CSRF token from each page it loads. */
export class Browser {
  readonly agent: ReturnType<typeof request.agent>;
  csrf = '';

  constructor(app: TestApp['app']) {
    this.agent = request.agent(app);
  }

  private remember(res: Response): Response {
    const m = CSRF.exec(res.text ?? '');
    if (m) this.csrf = m[1] ?? m[2]!;
    return res;
  }

  async get(path: string, headers: Record<string, string> = {}): Promise<Response> {
    return this.remember(await this.agent.get(path).set(headers));
  }

  /** Post a form, with the CSRF token unless the form says otherwise. Loads `path`'s page first if no token is known yet. */
  async post(path: string, form: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<Response> {
    if (this.csrf === '') await this.get('/login');
    return this.remember(await this.agent.post(path).type('form').set(headers).send({ _csrf: this.csrf, ...form }));
  }

  /** Follow a redirect's Location (a 303) or HX-Redirect header. */
  async follow(res: Response): Promise<Response> {
    const to = res.headers.location ?? res.headers['hx-redirect'];
    if (!to) throw new Error(`Not a redirect: ${res.status}`);
    return this.get(to);
  }
}

/** Run setup, leaving `browser` signed in as the first DM, running a campaign named "Sunken Crown". */
export async function setUpDm(t: TestApp, browser = new Browser(t.app), username = 'dm', password = 'dungeon123'): Promise<Browser> {
  await browser.get('/setup');
  const res = await browser.post('/setup', { username, password, campaign: 'Sunken Crown', ruleset: '5e' });
  if (res.status !== 303) throw new Error(`Setup failed: ${res.status} ${res.text}`);
  return browser;
}

/** The text of every toast or flash on a page. */
export function toasts(page: string): string[] {
  return [...page.matchAll(/<p class="toast toast-\w+">([^<]*)<\/p>/g)].map((m) => m[1]!);
}

/** An htmx post from `browser`'s page, as the app's hx-post buttons and forms send them. */
export function hxPost(browser: Browser, path: string, form: Record<string, unknown> | string = {}, headers: Record<string, string> = {}) {
  return browser.agent.post(path).type('form').set({ 'HX-Request': 'true', 'X-CSRF-Token': browser.csrf, ...headers }).send(form);
}

/** The toasts an htmx response's HX-Trigger header asks for. */
export function toastsOf(res: { headers: Record<string, string | undefined> }): { message: string; kind: string }[] {
  return JSON.parse(res.headers['hx-trigger'] ?? '{"qm-toast":{"items":[]}}')['qm-toast'].items;
}
