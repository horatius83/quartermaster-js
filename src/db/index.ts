import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR, type Config } from '../config.js';
import { MysqlDatabase } from './mysql.js';
import { SqliteDatabase } from './sqlite.js';
import { DbError, type Conn, type Database } from './types.js';

export * from './types.js';

const SQL_DIR = path.join(ROOT_DIR, 'sql');

/**
 * Upgrades in sql/upgrade-<name>.<driver>.sql, oldest first, each with a query that only succeeds once that upgrade has
 * been applied. The same files and probes as the PHP app's, so either app can open the other's database.
 */
export const UPGRADES: ReadonlyArray<readonly [name: string, probe: string]> = [
  ['001-inventory-log', 'SELECT 1 FROM inventory_log LIMIT 1'],
  ['002-campaigns', 'SELECT campaign_id FROM inventory_log LIMIT 1'],
  ['003-admin', 'SELECT 1 FROM user_log LIMIT 1'],
  ['004-sign-in', 'SELECT 1 FROM login_attempts LIMIT 1'],
  ['005-item-tags', 'SELECT 1 FROM item_tags LIMIT 1'],
  ['006-rulesets', 'SELECT ruleset FROM campaigns LIMIT 1'],
  ['007-system-choice', 'SELECT ruleset_open FROM campaigns LIMIT 1'],
  ['008-sales', 'SELECT 1 FROM sales LIMIT 1'],
  ['009-stock-notes', 'SELECT notes FROM store_stock LIMIT 1'],
  ['010-requests', 'SELECT 1 FROM requests LIMIT 1'],
  ['011-party-purse', 'SELECT 1 FROM party_items LIMIT 1'],
  ['012-haggled-prices', 'SELECT list_price_cp FROM cart_items LIMIT 1'],
  ['013-store-bias', 'SELECT 1 FROM store_prices LIMIT 1'],
  // This app's own from here on: the PHP app stops at 013 and ignores the tables these add.
  ['014-loot', 'SELECT 1 FROM loot_box LIMIT 1'],
  ['015-loot-quantities', 'SELECT quantity FROM loot_claims LIMIT 1'],
  ['016-on-sale', 'SELECT 1 FROM stock_on_sale LIMIT 1'],
  ['017-pools', 'SELECT 1 FROM cart_pledges LIMIT 1'],
  ['018-multi-campaign', 'SELECT 1 FROM join_requests LIMIT 1'],
  ['019-open-packs', 'SELECT packs_open FROM campaigns LIMIT 1'],
  ['020-pack-pins', 'SELECT 1 FROM pack_pins LIMIT 1'],
  ['021-campaign-items', 'SELECT 1 FROM campaign_items LIMIT 1'],
  ['022-pack-viewers', 'SELECT 1 FROM pack_viewers LIMIT 1'],
];

/** The bundled SRD items' names for each system, as srdNameKey() in src/repo/spells.ts keys them. */
function srdNameKeys(): Map<string, Set<string>> {
  const keys = new Map<string, Set<string>>();
  const dir = path.join(ROOT_DIR, 'data');
  for (const file of fs.readdirSync(dir)) {
    const m = /^srd-(.+?)(-magic)?\.json$/.exec(file);
    if (!m || m[1]!.endsWith('-spells') || m[1]!.endsWith('-moved')) continue;
    const data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as { items?: { name: string }[] };
    const set = keys.get(m[1]!) ?? new Set<string>();
    for (const item of data.items ?? []) set.add(item.name.replaceAll('’', "'").toLowerCase());
    keys.set(m[1]!, set);
  }
  return keys;
}

/**
 * Upgrade 021 makes the catalog every campaign shares a template, and the items a DM makes up their own campaign's.
 * Items a DM made up before it are in the template, so each one only a single campaign of its system has used goes to
 * that campaign. SRD items stay in the template, and so does what several campaigns, or none, have used.
 */
export async function adoptHomebrew(conn: Conn): Promise<number> {
  const srd = srdNameKeys();
  const rows = await conn.all<{ id: number; name: string; ruleset: string; campaign_id: number }>(
    `SELECT DISTINCT i.id, i.name, i.ruleset, u.campaign_id
       FROM items i
       JOIN (SELECT inv.item_id, ch.campaign_id FROM inventory inv JOIN characters ch ON ch.id = inv.character_id
             UNION SELECT pi.item_id, pi.campaign_id FROM party_items pi
             UNION SELECT li.item_id, l.campaign_id FROM loot_items li JOIN loot l ON l.id = li.loot_id
             UNION SELECT lb.item_id, lb.campaign_id FROM loot_box lb
             UNION SELECT st.item_id, s.campaign_id FROM store_stock st JOIN stores s ON s.id = st.store_id
             UNION SELECT ci.item_id, s.campaign_id FROM cart_items ci JOIN carts c ON c.id = ci.cart_id JOIN stores s ON s.id = c.store_id
             UNION SELECT sa.item_id, ch.campaign_id FROM sales sa JOIN characters ch ON ch.id = sa.character_id
             UNION SELECT lg.item_id, lg.campaign_id FROM inventory_log lg WHERE lg.item_id IS NOT NULL) u ON u.item_id = i.id
       JOIN campaigns cp ON cp.id = u.campaign_id AND cp.ruleset = i.ruleset
      WHERE i.owner_campaign_id = 0`,
  );
  const campaignsOf = new Map<number, Set<number>>();
  for (const r of rows) {
    if (srd.get(r.ruleset)?.has(r.name.replaceAll('’', "'").toLowerCase())) continue;
    const set = campaignsOf.get(Number(r.id)) ?? new Set<number>();
    set.add(Number(r.campaign_id));
    campaignsOf.set(Number(r.id), set);
  }
  let adopted = 0;
  for (const [id, campaigns] of campaignsOf) {
    if (campaigns.size !== 1) continue;
    await conn.run('UPDATE items SET owner_campaign_id = ? WHERE id = ?', [[...campaigns][0]!, id]);
    adopted++;
  }
  return adopted;
}

/** A .sql file's statements: comment lines dropped, split on semicolons. */
export function sqlStatements(sql: string): string[] {
  return sql
    .replace(/^\s*--.*$/gm, '')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

async function probe(conn: Conn, sql: string): Promise<boolean> {
  try {
    await conn.all(sql);
    return true;
  } catch {
    return false;
  }
}

/** True when an upgrade statement failed only because an earlier, interrupted run already made that change. */
export function alreadyApplied(e: unknown): boolean {
  if (!(e instanceof DbError)) return false;
  // MySQL/MariaDB: duplicate column, duplicate index name, dropped index already gone, duplicate foreign key name.
  if (e.errno !== null && [1060, 1061, 1091, 1826].includes(e.errno)) return true;
  // MariaDB reports a duplicate foreign key name as "Can't create table (errno: 121 ...)".
  if (e.errno === 1005 && e.message.includes('errno: 121')) return true;
  return e.message.includes('duplicate column name'); // SQLite
}

/** Whether every upgrade is in. Each is checked, not just the last: ones written side by side can ship out of order. */
async function upToDate(conn: Conn): Promise<boolean> {
  for (const [, sql] of UPGRADES) {
    if (!(await probe(conn, sql))) return false;
  }
  return true;
}

/**
 * Bring a database created by an older version up to date by running the upgrades it is missing. Runs once when the app
 * starts: a deploy restarts the app, so that's when a new upgrade first runs.
 *
 * MySQL can't roll back schema changes, so an upgrade that stops partway is finished by the next run: statements that
 * fail only because their change is already there are skipped. A named lock keeps two processes from upgrading at once.
 * SQLite runs the upgrades in one transaction instead.
 */
export async function applyUpgrades(conn: Conn, campaignName: string | null = null): Promise<string[]> {
  if (await upToDate(conn)) return [];
  const mysql = conn.driver === 'mysql';
  const applied: string[] = [];
  const run = async () => {
    for (const [name, probeSql] of UPGRADES) {
      if (await probe(conn, probeSql)) continue; // includes upgrades another process finished while we waited
      const file = path.join(SQL_DIR, `upgrade-${name}.${conn.driver}.sql`);
      for (const statement of sqlStatements(fs.readFileSync(file, 'utf8'))) {
        try {
          await conn.run(statement);
        } catch (e) {
          if (!alreadyApplied(e)) throw e;
        }
      }
      // The upgrade names the campaign holding the existing data "My Campaign"; use the name the old config used.
      if (name === '002-campaigns' && campaignName) {
        await conn.run('UPDATE campaigns SET name = ? WHERE id = 1', [[...campaignName].slice(0, 100).join('')]);
      }
      if (name === '021-campaign-items') {
        await adoptHomebrew(conn);
      }
      applied.push(name);
    }
  };
  if (mysql) {
    if (Number(await conn.val("SELECT GET_LOCK('quartermaster_upgrade', 60)")) !== 1) {
      throw new Error('Timed out waiting for another process to finish upgrading the database.');
    }
    try {
      await run();
    } finally {
      await conn.val("SELECT RELEASE_LOCK('quartermaster_upgrade')");
    }
  } else {
    // Upgrade 018 rebuilds characters, which other tables point at. Dropping the old table with foreign keys on would
    // delete or empty those rows, and SQLite only lets them be switched off outside a transaction. So they're off while
    // the upgrades run, and the rebuilt table's keys are checked before it all commits.
    // Only new breakage stops it: an older database may already hold rows like that, from before foreign keys were on.
    await conn.run('PRAGMA foreign_keys = OFF');
    try {
      await conn.transaction(async () => {
        const before = (await conn.all('PRAGMA foreign_key_check')).length;
        await run();
        const after = (await conn.all('PRAGMA foreign_key_check')).length;
        if (after > before) {
          throw new Error(`Upgrading left ${after - before} row(s) pointing at something that isn't there, so it was undone.`);
        }
      });
    } finally {
      await conn.run('PRAGMA foreign_keys = ON');
    }
  }
  return applied;
}

/**
 * Add the Service category to a database from before it, which the schema now seeds. A row rather than a schema change,
 * so it isn't an upgrade (those are told apart by a query that fails until they run): it's checked on every start
 * instead, and safe to run again.
 *
 * Two processes starting at once could both find it missing and both add it, and the second would stop on the unique
 * name. So the adding happens under the lock the upgrades take, checking again once it's held; a database that has the
 * row already (every start after the first) doesn't wait for the lock.
 */
export async function ensureServiceCategory(conn: Conn): Promise<void> {
  const missing = "SELECT COUNT(*) FROM categories WHERE slug = 'service' OR name = 'Service'";
  if (Number(await conn.val(missing)) > 0) return;
  await conn.withLock('upgrade', async () => {
    if (Number(await conn.val(missing)) > 0) return;
    await conn.run("INSERT INTO categories (name, slug, sort_order) VALUES ('Service', 'service', 9)");
  });
}

/**
 * Upgrade 018 lets a login play a character in each campaign by dropping characters' one-character-per-login key by
 * its usual name, uq_characters_user. A MySQL database that named it otherwise would keep it, and a player's second
 * character would then fail to save, so any unique key on user_id alone is dropped here, on every start after 018.
 * (On SQLite, 018 rebuilds the table, which takes any such key with it.)
 */
export async function dropOneCharacterPerLoginKey(conn: Conn): Promise<void> {
  if (conn.driver !== 'mysql' || !(await probe(conn, UPGRADES.find(([name]) => name === '018-multi-campaign')![1]))) return;
  const keys = await conn.all<{ name: string }>(
    `SELECT index_name AS name FROM information_schema.statistics
      WHERE table_schema = DATABASE() AND table_name = 'characters' AND non_unique = 0
      GROUP BY index_name HAVING COUNT(*) = 1 AND MAX(column_name) = 'user_id'`,
  );
  for (const { name } of keys) {
    try {
      await conn.run(`ALTER TABLE characters DROP INDEX \`${name.replaceAll('`', '``')}\``);
    } catch (e) {
      if (!alreadyApplied(e)) throw e; // another process starting at once dropped it first
    }
  }
}

/**
 * Upgrade 021 lets each campaign have its own item of a name the template or another campaign has, by dropping items'
 * unique key on (ruleset, name) by its usual name, uq_items_ruleset_name. A MySQL database that named it otherwise
 * would keep it, and a campaign's own item would fail to save, so any unique key on items that is (ruleset, name), or
 * name alone, is dropped here, on every start after 021. (On SQLite, 021 rebuilds the table, which takes them with it.)
 */
export async function dropOldItemNameKeys(conn: Conn): Promise<void> {
  if (conn.driver !== 'mysql' || !(await probe(conn, UPGRADES.find(([name]) => name === '021-campaign-items')![1]))) return;
  const keys = await conn.all<{ name: string }>(
    `SELECT index_name AS name FROM information_schema.statistics
      WHERE table_schema = DATABASE() AND table_name = 'items' AND non_unique = 0 AND index_name <> 'PRIMARY'
      GROUP BY index_name
     HAVING GROUP_CONCAT(column_name ORDER BY seq_in_index) IN ('ruleset,name', 'name')`,
  );
  for (const { name } of keys) {
    try {
      await conn.run(`ALTER TABLE items DROP INDEX \`${name.replaceAll('`', '``')}\``);
    } catch (e) {
      if (!alreadyApplied(e)) throw e; // another process starting at once dropped it first
    }
  }
}

/** Where express-session keeps sessions. Not in sql/schema.*.sql, so a database the PHP app also uses is unaffected. */
const SESSIONS_TABLE = {
  mysql: `CREATE TABLE IF NOT EXISTS qm_sessions (
    sid        VARCHAR(128) NOT NULL PRIMARY KEY,
    data       MEDIUMTEXT NOT NULL,
    expires_at BIGINT NOT NULL,
    INDEX ix_qm_sessions_expires (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  sqlite: `CREATE TABLE IF NOT EXISTS qm_sessions (
    sid        TEXT NOT NULL PRIMARY KEY,
    data       TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
} as const;

/**
 * Open the database and get it ready: a new database gets the schema, an old one its missing upgrades, and either the
 * sessions table.
 */
export async function openDatabase(config: Config): Promise<Database> {
  const db = config.driver === 'sqlite' ? await SqliteDatabase.open(config.sqlitePath) : await MysqlDatabase.open(config.mysql);
  const conn = db.connect();
  try {
    if (!(await probe(conn, 'SELECT 1 FROM users LIMIT 1'))) {
      // An empty database: load the schema.
      const schema = fs.readFileSync(path.join(SQL_DIR, `schema.${config.driver}.sql`), 'utf8');
      for (const statement of sqlStatements(schema)) {
        await conn.run(statement);
      }
    }
    if (db instanceof SqliteDatabase) db.allowSchemaEdits(true);
    try {
      await applyUpgrades(conn, config.campaignName);
    } finally {
      if (db instanceof SqliteDatabase) db.allowSchemaEdits(false);
    }
    await dropOneCharacterPerLoginKey(conn);
    await dropOldItemNameKeys(conn);
    await ensureServiceCategory(conn);
    await conn.run(SESSIONS_TABLE[config.driver]);
    if (config.driver === 'sqlite') {
      await conn.run('CREATE INDEX IF NOT EXISTS ix_qm_sessions_expires ON qm_sessions (expires_at)');
    }
  } catch (e) {
    conn.release();
    await db.close().catch(() => undefined);
    throw e;
  }
  conn.release();
  return db;
}
