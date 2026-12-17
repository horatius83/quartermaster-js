import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { UPGRADES, openDatabase, sqlStatements, type Conn, type Database } from '../../src/db/index.js';
import { closeLater, freshDatabase, rawConnection } from './databases.js';

const FIRST_VERSION = path.join(import.meta.dirname, '..', 'fixtures', 'schema-first-version.mysql.sql');
const SQL = path.join(import.meta.dirname, '..', '..', 'sql');

const upgradeStatements = (name: string) => sqlStatements(fs.readFileSync(path.join(SQL, `upgrade-${name}.mysql.sql`), 'utf8'));

/** Every upgrade's statements in the order the app runs them. */
const STATEMENTS = UPGRADES.flatMap(([name]) => upgradeStatements(name).map((sql, i) => ({ name, sql, at: i + 1 })));

/**
 * Upgrade 002 counts as done one statement early, when inventory_log gets its campaign_id, so one cut short just there
 * never drops that column's default. Nothing relies on it: the app names the campaign in every entry it logs.
 */
const LEAVES_A_DEFAULT = '002-campaigns 12';

const DATA = `
  INSERT INTO users (username, password_hash, role, created_at) VALUES
    ('dm', 'x', 'dm', '2026-01-01 00:00:00'), ('bryn', 'x', 'player', '2026-01-01 00:00:00');
  INSERT INTO characters (user_id, name, coin_cp, created_at) VALUES
    (2, 'Bryn', 100, '2026-01-01 00:00:00'), (NULL, 'Hireling', 0, '2026-01-01 00:00:00');
  INSERT INTO items (name, category_id, price_cp) VALUES ('Rope', 1, 100);
  INSERT INTO inventory (character_id, item_id, quantity) VALUES (1, 1, 3);
  INSERT INTO stores (name, is_open, created_at) VALUES ('Open shop', 1, '2026-01-01 00:00:00'), ('Gated shop', 1, '2026-01-01 00:00:00');
  INSERT INTO store_access (store_id, character_id) VALUES (2, 1);
  INSERT INTO store_stock (store_id, item_id, price_cp) VALUES (1, 1, 100);
  INSERT INTO carts (character_id, store_id, status, created_at) VALUES (1, 1, 'open', '2026-01-01 00:00:00');
  INSERT INTO cart_items (cart_id, item_id, quantity, unit_price_cp) VALUES (1, 1, 2, 100);`;

/** The PHP app's first version of the database, with some data in it and the first `done` upgrade statements run. */
async function oldDatabase(done = 0): Promise<Record<string, string>> {
  const env = await freshDatabase();
  const conn = await rawConnection(env.DB_NAME);
  try {
    await conn.query(fs.readFileSync(FIRST_VERSION, 'utf8'));
    await conn.query(DATA);
    for (const { sql } of STATEMENTS.slice(0, done)) await conn.query(sql);
  } finally {
    await conn.end();
  }
  return env;
}

/** Open a database as the app does when it starts. */
async function start(env: Record<string, string>): Promise<{ db: Database; conn: Conn }> {
  const db = await openDatabase(loadConfig({ ...env, SESSION_SECRET: 'x' }));
  closeLater(db);
  return { db, conn: db.connect() };
}

/** Every column, index and foreign key, by table. */
async function structure(conn: Conn) {
  const columns = await conn.all(`
    SELECT table_name AS tbl, column_name AS name, column_type AS type, is_nullable AS nullable, column_default AS preset, collation_name AS collation
    FROM information_schema.columns WHERE table_schema = DATABASE() ORDER BY table_name, ordinal_position`);
  const indexes = await conn.all(`
    SELECT table_name AS tbl, index_name AS name, seq_in_index AS seq, column_name AS col, non_unique AS dup
    FROM information_schema.statistics WHERE table_schema = DATABASE() ORDER BY table_name, index_name, seq_in_index`);
  const foreignKeys = await conn.all(`
    SELECT k.table_name AS tbl, k.constraint_name AS name, k.column_name AS col, k.referenced_table_name AS other, k.referenced_column_name AS otherCol, r.delete_rule AS onDelete
    FROM information_schema.key_column_usage k
    JOIN information_schema.referential_constraints r ON r.constraint_schema = k.constraint_schema AND r.constraint_name = k.constraint_name AND r.table_name = k.table_name
    WHERE k.table_schema = DATABASE() ORDER BY k.table_name, k.constraint_name`);
  return { columns, indexes, foreignKeys };
}

/** What a new database looks like, and so what every upgraded one should. */
let wanted: ReturnType<typeof structure> | null = null;
function newStructure() {
  wanted ??= freshDatabase().then(start).then(async ({ conn }) => {
    const built = await structure(conn);
    // The one intended difference: upgrade 007's default lets the campaigns it finds choose their system.
    const open = built.columns.find((c) => c.tbl === 'campaigns' && c.name === 'ruleset_open')!;
    expect(open.preset).toBe('0');
    open.preset = '1';
    return built;
  });
  return wanted;
}

async function expectUpgraded(conn: Conn, cutShort = ''): Promise<void> {
  const built = await structure(conn);
  if (cutShort === LEAVES_A_DEFAULT) {
    const column = built.columns.find((c) => c.tbl === 'inventory_log' && c.name === 'campaign_id')!;
    expect(column.preset).toBe('1');
    column.preset = (await newStructure()).columns.find((c) => c.tbl === 'inventory_log' && c.name === 'campaign_id')!.preset;
  }
  expect(built).toEqual(await newStructure());
  expect(await conn.all('SELECT id, name, owner_user_id, ruleset, ruleset_open FROM campaigns')).toEqual([
    { id: 1, name: 'My Campaign', owner_user_id: 1, ruleset: '5e', ruleset_open: 1 },
  ]);
  expect(await conn.all('SELECT campaign_id, name, coin_cp FROM characters ORDER BY id')).toEqual([
    { campaign_id: 1, name: 'Bryn', coin_cp: 100 },
    { campaign_id: 1, name: 'Hireling', coin_cp: 0 },
  ]);
  // A store with a list of who may shop there keeps it; the other stays open to all.
  expect(await conn.all('SELECT campaign_id, name, restricted FROM stores ORDER BY id')).toEqual([
    { campaign_id: 1, name: 'Open shop', restricted: 0 },
    { campaign_id: 1, name: 'Gated shop', restricted: 1 },
  ]);
  expect(await conn.all('SELECT item_id, notes, quantity, unit_price_cp, list_price_cp FROM cart_items')).toEqual([
    { item_id: 1, notes: '', quantity: 2, unit_price_cp: 100, list_price_cp: null },
  ]);
  expect(await conn.val('SELECT quantity FROM inventory')).toBe(3);
}

describe('upgrading the first version of the database', () => {
  it('gives it the structure of a new one and keeps its data', async () => {
    await expectUpgraded((await start(await oldDatabase())).conn);
  });

  it('works with several copies of the app starting at once', async () => {
    const env = await oldDatabase();
    const copies = await Promise.all([start(env), start(env), start(env)]);
    await expectUpgraded(copies[0]!.conn);
    expect(Number(await copies[0]!.conn.val("SELECT COUNT(*) FROM categories WHERE slug = 'service'"))).toBe(1);
  });

  // MySQL can't undo schema changes, so an upgrade cut short leaves what it did so far, and the next start finishes it.
  it.each(STATEMENTS.map((s, i) => ({ ...s, done: i + 1 })))('finishes after being cut short at statement $at of $name', async ({ name, at, done }) => {
    await expectUpgraded((await start(await oldDatabase(done))).conn, `${name} ${at}`);
  });
});

describe('the one-character-per-login key', () => {
  it('goes whatever it was called, so a login can play in several campaigns', async () => {
    const env = await freshDatabase();
    const { conn } = await start(env);
    // As if the database had named it otherwise, so upgrade 018's DROP INDEX uq_characters_user missed it.
    await conn.run('ALTER TABLE characters ADD UNIQUE KEY user_id (user_id)');
    const again = (await start(env)).conn;
    const keys = await again.all<{ name: string }>(
      "SELECT DISTINCT index_name AS name FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'characters' ORDER BY name",
    );
    expect(keys.map((k) => k.name).sort()).toEqual(['PRIMARY', 'ix_characters_campaign', 'uq_characters_user_campaign']);
  });
});

describe('the old one-name-per-system key on items', () => {
  it('goes whatever it was called, so each campaign can have its own item of a name', async () => {
    const env = await freshDatabase();
    const { conn } = await start(env);
    // As if the database had named it otherwise, so upgrade 021's DROP INDEX uq_items_ruleset_name missed it.
    await conn.run('ALTER TABLE items ADD UNIQUE KEY ruleset (ruleset, name)');
    const again = (await start(env)).conn;
    const keys = await again.all<{ name: string }>(
      "SELECT DISTINCT index_name AS name FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'items' AND non_unique = 0 ORDER BY name",
    );
    expect(keys.map((k) => k.name).sort()).toEqual(['PRIMARY', 'uq_items_ruleset_owner_name']);
  });
});

describe('importing an upgrade by hand', () => {
  // The ones whose comments say it's safe to repeat.
  it.each(['001-inventory-log', '005-item-tags', '008-sales', '010-requests', '014-loot', '016-on-sale', '020-pack-pins'])('%s can be repeated, keeping what’s there', async (name) => {
    const env = await freshDatabase();
    const { conn } = await start(env);
    await conn.run("INSERT INTO items (name, category_id) VALUES ('Rope', 1)");
    await conn.run("INSERT INTO item_tags (item_id, tag) VALUES (1, 'kept')");
    const before = await structure(conn);
    for (const sql of upgradeStatements(name)) await conn.run(sql);
    expect(await structure(conn)).toEqual(before);
    expect(await conn.all('SELECT tag FROM item_tags')).toEqual([{ tag: 'kept' }]);
  });
});
