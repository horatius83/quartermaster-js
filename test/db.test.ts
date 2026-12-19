import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Sqlite from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { DbError, UPGRADES, alreadyApplied, ensureServiceCategory, openDatabase, sqlStatements, type Conn, type Database } from '../src/db/index.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const SQL = path.join(import.meta.dirname, '..', 'sql');

let opened: Database | null = null;
let dir: string | null = null;

afterEach(async () => {
  await opened?.close();
  opened = null;
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = null;
});

function tempFile(): string {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-test-'));
  return path.join(dir, 'qm.sqlite');
}

async function open(file: string): Promise<Database> {
  opened = await openDatabase(loadConfig({ DB_DRIVER: 'sqlite', SQLITE_PATH: file, SESSION_SECRET: 'x' }));
  return opened;
}

describe('sqlStatements', () => {
  it('drops comment lines and splits on semicolons', () => {
    expect(sqlStatements('-- a comment; with a semicolon\nCREATE TABLE a (x INT);\n  -- indented\nINSERT INTO a VALUES (1);\n')).toEqual([
      'CREATE TABLE a (x INT)',
      'INSERT INTO a VALUES (1)',
    ]);
  });
});

describe('alreadyApplied', () => {
  it('knows the errors a half-finished upgrade leaves', () => {
    expect(alreadyApplied(new DbError('Duplicate column name', 1060, 'ER_DUP_FIELDNAME'))).toBe(true);
    expect(alreadyApplied(new DbError("Can't create table (errno: 121 \"Duplicate key\")", 1005, null))).toBe(true);
    expect(alreadyApplied(new DbError('duplicate column name: notes', null, 'SQLITE_ERROR'))).toBe(true);
    expect(alreadyApplied(new DbError('no such table: x', null, 'SQLITE_ERROR'))).toBe(false);
    expect(alreadyApplied(new Error('duplicate column name'))).toBe(false);
  });
});

describe('openDatabase', () => {
  it('gives a new database the whole schema, with every upgrade already in it', async () => {
    const db = await open(':memory:');
    const conn = db.connect();
    for (const [, probe] of UPGRADES) {
      await expect(conn.all(probe)).resolves.toBeDefined();
    }
    expect(Number(await conn.val('SELECT COUNT(*) FROM categories'))).toBeGreaterThan(0);
    expect(Number(await conn.val('SELECT COUNT(*) FROM qm_sessions'))).toBe(0);
  });

  it('runs an upgrade it’s missing even when a later one is already in', async () => {
    const file = tempFile();
    await (await open(file)).close();
    const old = new Sqlite(file);
    old.exec('DROP TABLE loot_box');
    old.close();
    const conn = (await open(file)).connect();
    await expect(conn.all('SELECT 1 FROM loot_box')).resolves.toEqual([]);
  });

  it('upgrades a database from before campaigns, keeping its data', async () => {
    // The schema from before campaigns, upgrade 001, and a little data.
    const file = tempFile();
    const old = new Sqlite(file);
    old.exec(fs.readFileSync(path.join(FIXTURES, 'schema-before-campaigns.sqlite.sql'), 'utf8'));
    old.exec(fs.readFileSync(path.join(SQL, 'upgrade-001-inventory-log.sqlite.sql'), 'utf8'));
    old.exec(`
      INSERT INTO users (username, password_hash, role, created_at) VALUES ('dm', 'x', 'dm', '2026-01-01 00:00:00'), ('bryn', 'x', 'player', '2026-01-01 00:00:00');
      INSERT INTO characters (user_id, name, coin_cp, created_at) VALUES (2, 'Bryn', 100, '2026-01-01 00:00:00'), (NULL, 'Hireling', 0, '2026-01-01 00:00:00');
      INSERT INTO stores (name, is_open, created_at) VALUES ('Anvil', 1, '2026-01-01 00:00:00');
      INSERT INTO inventory_log (character_id, character_name, action, quantity, created_at) VALUES (1, 'Bryn', 'give', 1, '2026-01-01 00:00:00');`);
    old.close();

    const db = await open(file);
    const conn = db.connect();
    for (const [, probe] of UPGRADES) {
      await expect(conn.all(probe)).resolves.toBeDefined();
    }
    const campaigns = await conn.all('SELECT id, name, owner_user_id FROM campaigns');
    expect(campaigns).toEqual([{ id: 1, name: 'My Campaign', owner_user_id: 1 }]);
    expect((await conn.all('SELECT campaign_id FROM characters ORDER BY id')).map((r) => r.campaign_id)).toEqual([1, 1]);
    expect((await conn.all('SELECT campaign_id FROM stores')).map((r) => r.campaign_id)).toEqual([1]);
    // Upgrade 018 rebuilt characters without touching what points at them: the history still names Bryn, the id counter
    // carried over, and foreign keys are back on.
    expect(await conn.all('SELECT id, user_id, name FROM characters ORDER BY id')).toEqual([
      { id: 1, user_id: 2, name: 'Bryn' },
      { id: 2, user_id: null, name: 'Hireling' },
    ]);
    expect(await conn.val('SELECT character_id FROM inventory_log')).toBe(1);
    expect(await conn.val("SELECT seq FROM sqlite_sequence WHERE name = 'characters'")).toBe(2);
    expect(await conn.val('PRAGMA foreign_keys')).toBe(1);
    // A login now plays one character in each campaign, not one in all.
    const add = (campaign: number) =>
      conn.run("INSERT INTO characters (campaign_id, user_id, name, created_at) VALUES (?, 2, 'Bryn II', '2026-01-01 00:00:00')", [campaign]);
    await expect(add(1)).rejects.toThrow(/UNIQUE/);
    await conn.run("INSERT INTO campaigns (name, created_at) VALUES ('Second', '2026-01-01 00:00:00')");
    await add(2);
    expect(Number(await conn.val('SELECT COUNT(*) FROM characters WHERE user_id = 2'))).toBe(2);
    // Upgrade 003 widened the role check, so an admin can be added.
    await conn.run("INSERT INTO users (username, password_hash, role, created_at) VALUES ('admin', 'x', 'admin', '2026-01-01 00:00:00')");
    expect(Number(await conn.val("SELECT COUNT(*) FROM users WHERE role = 'admin'"))).toBe(1);
    // And the Service category the schema now seeds, once however often it opens.
    expect(await conn.all("SELECT name, sort_order FROM categories WHERE slug = 'service'")).toEqual([{ name: 'Service', sort_order: 9 }]);
    await ensureServiceCategory(conn);
    expect(Number(await conn.val("SELECT COUNT(*) FROM categories WHERE slug = 'service'"))).toBe(1);
  });

  it('rebuilds items for upgrade 021 without losing what points at them', async () => {
    const file = tempFile();
    await (await open(file)).close();
    // A database as upgrade 020 left it: items without owners, and no campaign_items.
    const old = new Sqlite(file);
    old.pragma('foreign_keys = OFF');
    old.exec(`
      CREATE TABLE items_old (id INTEGER PRIMARY KEY AUTOINCREMENT, ruleset TEXT NOT NULL DEFAULT '5e', name TEXT NOT NULL COLLATE NOCASE,
        category_id INTEGER NOT NULL REFERENCES categories(id), weight REAL NOT NULL DEFAULT 0, price_cp INTEGER NOT NULL DEFAULT 0,
        description TEXT NULL, UNIQUE (ruleset, name));
      DROP TABLE items;
      ALTER TABLE items_old RENAME TO items;
      DROP TABLE campaign_items;
      INSERT OR IGNORE INTO campaigns (id, name, ruleset, created_at) VALUES (1, 'First', '5e', '2026-01-01 00:00:00');
      INSERT INTO characters (campaign_id, name, created_at) VALUES (1, 'Bryn', '2026-01-01 00:00:00');
      INSERT INTO items (id, name, category_id, weight, price_cp) VALUES (7, 'Trinket', 8, 1, 5), (9, 'Rope', 5, 10, 100);
      DELETE FROM items WHERE id = 9;
      INSERT INTO item_tags (item_id, tag) VALUES (7, 'odd');
      INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (1, 7, 2, '');`);
    old.close();
    const conn = (await open(file)).connect();
    expect(await conn.all('SELECT id, owner_campaign_id, name FROM items')).toEqual([{ id: 7, owner_campaign_id: 1, name: 'Trinket' }]);
    expect(await conn.val('SELECT tag FROM item_tags WHERE item_id = 7')).toBe('odd');
    expect(await conn.val('SELECT quantity FROM inventory WHERE item_id = 7')).toBe(2);
    expect(await conn.val("SELECT seq FROM sqlite_sequence WHERE name = 'items'")).toBe(9);
    // Two campaigns can now each have their own Trinket, but not two.
    await conn.run("INSERT INTO items (ruleset, owner_campaign_id, name, category_id) VALUES ('5e', 2, 'Trinket', 8)");
    await expect(conn.run("INSERT INTO items (ruleset, owner_campaign_id, name, category_id) VALUES ('5e', 1, 'trinket', 8)")).rejects.toThrow(/UNIQUE/);
  });

  it('upgrades a database that already had a row pointing at nothing', async () => {
    const file = tempFile();
    await (await open(file)).close();
    // A character whose login was deleted while foreign keys were off, and an upgrade still to run.
    const old = new Sqlite(file);
    old.pragma('foreign_keys = OFF');
    old.exec("INSERT INTO characters (campaign_id, user_id, name, created_at) VALUES (1, 99, 'Orphan', '2026-01-01 00:00:00'); DROP TABLE cart_pledges");
    old.close();
    const conn = (await open(file)).connect();
    await expect(conn.all('SELECT 1 FROM cart_pledges')).resolves.toEqual([]);
    expect(await conn.val("SELECT user_id FROM characters WHERE name = 'Orphan'")).toBe(99);
  });

  it('names the upgraded campaign from CAMPAIGN_NAME', async () => {
    const file = tempFile();
    const old = new Sqlite(file);
    old.exec(fs.readFileSync(path.join(FIXTURES, 'schema-before-campaigns.sqlite.sql'), 'utf8'));
    old.close();
    opened = await openDatabase(loadConfig({ DB_DRIVER: 'sqlite', SQLITE_PATH: file, SESSION_SECRET: 'x', CAMPAIGN_NAME: 'The Old Game' }));
    expect(await opened.connect().val('SELECT name FROM campaigns WHERE id = 1')).toBe('The Old Game');
  });
});

describe('ensureServiceCategory', () => {
  /** A connection that answers the Service check from `found` in turn, and records the lock and the inserts. */
  function fakeConn(found: number[]) {
    const calls: string[] = [];
    const conn = {
      driver: 'mysql',
      val: async () => found.shift() ?? 1,
      run: async (sql: string) => {
        calls.push(sql.startsWith('INSERT') ? 'insert' : sql);
        return { insertId: 1, changes: 1 };
      },
      withLock: async (name: string, fn: () => Promise<unknown>) => {
        calls.push(`lock ${name}`);
        return fn();
      },
    } as unknown as Conn;
    return { conn, calls };
  }

  it('doesn’t take the lock when the category is there', async () => {
    const { conn, calls } = fakeConn([1]);
    await ensureServiceCategory(conn);
    expect(calls).toEqual([]);
  });

  it('adds it under the upgrade lock', async () => {
    const { conn, calls } = fakeConn([0, 0]);
    await ensureServiceCategory(conn);
    expect(calls).toEqual(['lock upgrade', 'insert']);
  });

  it('adds nothing when another process added it while this one waited for the lock', async () => {
    const { conn, calls } = fakeConn([0, 1]);
    await ensureServiceCategory(conn);
    expect(calls).toEqual(['lock upgrade']);
  });
});

describe('SQLite connections', () => {
  it('rolls a failed transaction back', async () => {
    const db = await open(':memory:');
    const conn = db.connect();
    await expect(
      conn.transaction(async () => {
        await conn.run("INSERT INTO users (username, password_hash, role, created_at) VALUES ('x', 'x', 'dm', '2026-01-01 00:00:00')");
        throw new Error('stop');
      }),
    ).rejects.toThrow('stop');
    expect(Number(await conn.val('SELECT COUNT(*) FROM users'))).toBe(0);
  });

  it('keeps another request out while a transaction is open', async () => {
    const db = await open(':memory:');
    const a = db.connect();
    const b = db.connect();
    const order: string[] = [];
    let inside!: () => void;
    const entered = new Promise<void>((resolve) => (inside = resolve));
    const tx = a.transaction(async () => {
      inside();
      await new Promise((r) => setTimeout(r, 20));
      order.push('a writes');
      await a.run("INSERT INTO users (username, password_hash, role, created_at) VALUES ('a', 'x', 'dm', '2026-01-01 00:00:00')");
    });
    await entered;
    const read = b.val('SELECT COUNT(*) FROM users').then((n) => order.push(`b reads ${n}`));
    await Promise.all([tx, read]);
    expect(order).toEqual(['a writes', 'b reads 1']);
  });

  it('refuses nested transactions and reports duplicates', async () => {
    const db = await open(':memory:');
    const conn = db.connect();
    await expect(conn.transaction(() => conn.transaction(async () => 1))).rejects.toThrow('do not nest');
    await conn.run("INSERT INTO users (username, password_hash, role, created_at) VALUES ('dup', 'x', 'dm', '2026-01-01 00:00:00')");
    const err = await conn
      .run("INSERT INTO users (username, password_hash, role, created_at) VALUES ('DUP', 'x', 'dm', '2026-01-01 00:00:00')")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DbError);
    expect((err as DbError).isDuplicate).toBe(true);
  });
});
