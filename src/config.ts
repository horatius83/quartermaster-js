import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The project root: the folder holding package.json, sql/ and public/ (one up from src/ or dist/). */
export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export type Driver = 'mysql' | 'sqlite';

export interface Config {
  driver: Driver;
  mysql: { host: string; port: number; database: string; user: string; password: string };
  /** Only used when driver is 'sqlite'. ':memory:' gives a throwaway database (the tests use it). */
  sqlitePath: string;
  /** Where the app lives under the domain, e.g. '/quartermaster', or '' at the root. */
  basePath: string;
  port: number;
  /** Signs the session cookie. */
  sessionSecret: string;
  /**
   * Express's "trust proxy" setting. Behind a reverse proxy (as on Hostinger's Node.js hosting), the socket's address is
   * the proxy's; trusting it lets req.ip and req.secure come from X-Forwarded-For and X-Forwarded-Proto.
   */
  trustProxy: boolean | number | string;
  /**
   * A request header holding the visitor's real address, set by a CDN such as Cloudflare ('cf-connecting-ip').
   * Wrong-password limits count per address, so without it every visitor looks like the proxy. Leave unset otherwise:
   * visitors could fake the header.
   */
  clientIpHeader: string | null;
  /** bcrypt cost for new password hashes; null uses PHP's default (10). Only the tests lower it. */
  passwordCost: number | null;
  /** Name for the campaign upgrade 002 makes from an old single-campaign database. */
  campaignName: string | null;
  /**
   * How many items browsing a category on the give and stock forms lists at a time, before "Show more…". Only the
   * end-to-end tests lower it, to reach that row with the demo's short categories.
   */
  suggestBrowseMax: number;
  debug: boolean;
}

type Env = Record<string, string | undefined>;

function parseTrustProxy(value: string | undefined): Config['trustProxy'] {
  if (value === undefined || value === '' || value === 'false' || value === '0') return false;
  if (value === 'true') return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value; // e.g. 'loopback', or a list of addresses
}

/** Read the config from environment variables (and a .env file, which server.ts loads first). */
export function loadConfig(env: Env = process.env): Config {
  const driver = (env.DB_DRIVER ?? 'mysql').toLowerCase();
  if (driver !== 'mysql' && driver !== 'sqlite') {
    throw new Error(`DB_DRIVER must be "mysql" or "sqlite", not "${driver}".`);
  }
  let sessionSecret = env.SESSION_SECRET ?? '';
  if (sessionSecret === '') {
    // Fine while developing; in production every restart would sign everyone out.
    console.warn('SESSION_SECRET is not set: using a random one, so restarting the app signs everyone out.');
    sessionSecret = randomBytes(32).toString('hex');
  }
  const cost = env.PASSWORD_COST ? Number(env.PASSWORD_COST) : null;
  const browseMax = Number(env.SUGGEST_BROWSE_MAX);
  return {
    driver,
    mysql: {
      host: env.DB_HOST ?? 'localhost',
      port: Number(env.DB_PORT ?? 3306),
      database: env.DB_NAME ?? '',
      user: env.DB_USER ?? '',
      password: env.DB_PASSWORD ?? '',
    },
    sqlitePath: env.SQLITE_PATH ?? path.join(ROOT_DIR, 'storage', 'quartermaster.sqlite'),
    basePath: (env.BASE_PATH ?? '').replace(/\/+$/, ''),
    port: Number(env.PORT ?? 3000),
    sessionSecret,
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    clientIpHeader: env.CLIENT_IP_HEADER ? env.CLIENT_IP_HEADER.toLowerCase() : null,
    passwordCost: cost !== null && Number.isInteger(cost) && cost >= 4 && cost <= 31 ? cost : null,
    campaignName: env.CAMPAIGN_NAME ?? null,
    suggestBrowseMax: Number.isInteger(browseMax) && browseMax >= 1 ? browseMax : 300,
    debug: env.DEBUG === 'true' || env.DEBUG === '1',
  };
}
