import { randomBytes } from 'node:crypto';
import { isIP, isIPv4 } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The project root: the folder holding package.json, sql/ and public/ (one up from src/ or dist/). */
export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export type Driver = 'mysql' | 'sqlite';

export interface Config {
  driver: Driver;
  mysql: {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
    /** Connect over TLS, always checking the server's certificate; null connects without. */
    tls: { caPath: string | null; checkHost: boolean } | null;
    /**
     * Without TLS, MySQL 8's caching_sha2_password may ask for the password encrypted with a key the server sends.
     * Nothing proves whose key it is, so anyone on the network path could send their own and recover the password.
     */
    allowPublicKeyRetrieval: boolean;
  };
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
  /** bcrypt cost for new password hashes; null uses bcrypt's usual 10. Only the tests lower it. */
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

/** A setting that's on or off, or null when it isn't set. Anything else is refused, rather than read as off. */
function parseSwitch(name: string, value: string | undefined, choices = '"true" or "false"'): boolean | null {
  if (value === undefined || value === '') return null;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  throw new Error(`${name} must be ${choices}, not "${value}".`);
}

/** DB_SSL and DB_SSL_CA. A mistake in either is an error: carrying on without TLS would go unnoticed. */
function parseTls(env: Env, host: string): Config['mysql']['tls'] {
  const caPath = env.DB_SSL_CA || null;
  if (env.DB_SSL === 'verify-ca') {
    // Without the host name, any certificate from a public authority would do, and anyone can get one of those.
    if (!caPath) throw new Error('DB_SSL=verify-ca needs DB_SSL_CA, the certificate authority to trust.');
    return { caPath, checkHost: false };
  }
  if (parseSwitch('DB_SSL', env.DB_SSL, '"true", "verify-ca" or "false"')) {
    // Given an address, mysql2 names no server, and Node then checks the certificate is for "localhost" instead.
    if (isIP(host)) {
      throw new Error('DB_SSL=true needs a host name in DB_HOST, not an IP address. Use the name on the certificate, or DB_SSL=verify-ca.');
    }
    return { caPath, checkHost: true };
  }
  if (caPath) throw new Error('DB_SSL_CA is set but DB_SSL is off. Set DB_SSL to "true" or "verify-ca", or remove DB_SSL_CA.');
  return null;
}

/**
 * Whether a database host is this machine, going by its name alone. A forwarder listening here could still pass the
 * connection on to another machine, which is what DB_ALLOW_PUBLIC_KEY_RETRIEVAL=false is for.
 */
function isLoopback(host: string): boolean {
  return host.toLowerCase() === 'localhost' || host === '::1' || (isIPv4(host) && host.startsWith('127.'));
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
  const dbHost = env.DB_HOST || 'localhost'; // as mysql2 reads an empty one
  const usesMysql = driver === 'mysql'; // a leftover MySQL setting shouldn't stop an app on SQLite
  const cost = env.PASSWORD_COST ? Number(env.PASSWORD_COST) : null;
  const browseMax = Number(env.SUGGEST_BROWSE_MAX);
  return {
    driver,
    mysql: {
      host: dbHost,
      port: Number(env.DB_PORT ?? 3306),
      database: env.DB_NAME ?? '',
      user: env.DB_USER ?? '',
      password: env.DB_PASSWORD ?? '',
      tls: usesMysql ? parseTls(env, dbHost) : null,
      allowPublicKeyRetrieval:
        usesMysql && (parseSwitch('DB_ALLOW_PUBLIC_KEY_RETRIEVAL', env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL) ?? isLoopback(dbHost)),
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
