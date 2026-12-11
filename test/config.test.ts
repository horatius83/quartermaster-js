import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { poolOptions } from '../src/db/mysql.js';

const mysql = (env: Record<string, string> = {}) => loadConfig({ DB_DRIVER: 'mysql', SESSION_SECRET: 'x', ...env }).mysql;
/** What mysql2 is given for these settings. */
const options = (env: Record<string, string> = {}) => poolOptions(mysql(env), 1);

describe('DB_ALLOW_PUBLIC_KEY_RETRIEVAL', () => {
  it('is on by default for a database on this machine', () => {
    expect(mysql().allowPublicKeyRetrieval).toBe(true); // DB_HOST defaults to localhost
    expect(mysql({ DB_HOST: '' })).toMatchObject({ host: 'localhost', allowPublicKeyRetrieval: true });
    for (const host of ['localhost', 'LOCALHOST', '127.0.0.1', '127.0.1.1', '::1']) {
      expect([host, mysql({ DB_HOST: host }).allowPublicKeyRetrieval]).toEqual([host, true]);
    }
  });

  it('is off by default for any other host', () => {
    for (const host of ['db.example.com', 'db', '10.0.0.5', '128.0.0.1', '127.evil.example', '127.0.0.1.example.com', 'localhost.example.com']) {
      expect([host, mysql({ DB_HOST: host }).allowPublicKeyRetrieval]).toEqual([host, false]);
    }
  });

  it('reaches mysql2', () => {
    expect(options({ DB_HOST: 'localhost' }).allowPublicKeyRetrieval).toBe(true);
    expect(options({ DB_HOST: 'db' }).allowPublicKeyRetrieval).toBe(false);
  });

  it('can be set either way', () => {
    expect(mysql({ DB_HOST: 'db', DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'true' }).allowPublicKeyRetrieval).toBe(true);
    expect(mysql({ DB_HOST: 'db', DB_ALLOW_PUBLIC_KEY_RETRIEVAL: '' }).allowPublicKeyRetrieval).toBe(false);
    expect(mysql({ DB_HOST: 'localhost', DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'false' }).allowPublicKeyRetrieval).toBe(false);
    expect(() => mysql({ DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'no' })).toThrow('DB_ALLOW_PUBLIC_KEY_RETRIEVAL must be "true" or "false", not "no".');
  });
});

describe('DB_SSL', () => {
  it('is off unless set', () => {
    for (const env of [{}, { DB_SSL: '' }, { DB_SSL: 'false' }, { DB_SSL: '0' }]) {
      expect(mysql(env as Record<string, string>).tls).toBeNull();
      expect(options(env as Record<string, string>).ssl).toBeUndefined();
    }
  });

  it('checks the certificate and its host name', () => {
    expect(options({ DB_HOST: 'db.example.com', DB_SSL: 'true' }).ssl).toEqual({ rejectUnauthorized: true, verifyIdentity: true });
  });

  it('trusts the authority in DB_SSL_CA, without the host name for verify-ca', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-ca-'));
    try {
      const caPath = path.join(dir, 'ca.pem');
      fs.writeFileSync(caPath, 'a certificate');
      expect(options({ DB_SSL: 'true', DB_SSL_CA: caPath }).ssl).toEqual({
        rejectUnauthorized: true,
        verifyIdentity: true,
        ca: 'a certificate',
      });
      expect(options({ DB_HOST: '10.0.0.5', DB_SSL: 'verify-ca', DB_SSL_CA: caPath }).ssl).toEqual({
        rejectUnauthorized: true,
        verifyIdentity: false,
        ca: 'a certificate',
      });
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });

  it('refuses settings that would quietly connect without TLS, or with a check that proves nothing', () => {
    expect(() => mysql({ DB_SSL: 'required' })).toThrow('DB_SSL must be "true", "verify-ca" or "false", not "required".');
    expect(() => mysql({ DB_SSL: 'verify-ca' })).toThrow('DB_SSL=verify-ca needs DB_SSL_CA');
    expect(() => mysql({ DB_SSL_CA: '/ca.pem' })).toThrow('DB_SSL_CA is set but DB_SSL is off');
  });

  it('refuses to check the host name when DB_HOST is an address', () => {
    for (const host of ['10.0.0.5', '127.0.0.1', '::1']) {
      expect(() => mysql({ DB_HOST: host, DB_SSL: 'true' })).toThrow('DB_SSL=true needs a host name in DB_HOST');
    }
  });
});

describe('an app on SQLite', () => {
  it('ignores mistakes in the MySQL settings', () => {
    const env = { DB_DRIVER: 'sqlite', SESSION_SECRET: 'x', DB_SSL: 'required', DB_SSL_CA: '/ca.pem', DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'no' };
    expect(loadConfig(env).mysql).toMatchObject({ tls: null, allowPublicKeyRetrieval: false });
  });
});
