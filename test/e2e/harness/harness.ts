// What the end-to-end tests do to a worker's database directly, rather than through a browser: put it back to the demo
// seed, arrange states only an older version (or a hand-edited database) could leave, and check what the app's own
// code makes of them.

import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Sqlite from 'better-sqlite3';
import { sqlStatements } from '../../../src/db/index.js';
import { parsePrice } from '../../../src/lib/money.js';
import { now, parseTags } from '../../../src/lib/text.js';
import { createCampaign } from '../../../src/repo/campaigns.js';
import { categories, categoryById, createItem, MAX_TAG_LENGTH, setItemTags, withItemTags } from '../../../src/repo/items.js';
import { SRD_RULESETS, SRD_SETS, srdItems, type SrdSet } from '../../../src/repo/srd.js';
import { scrollLevel, srdNameKey } from '../../../src/repo/spells.js';
import { STOCK_NOTES_MAX } from '../../../src/repo/stores.js';
import { createLogin } from '../../../src/repo/users.js';
import { openAppDb } from './app-db.js';
import { baseUrlFor, dbPath, ROOT, SESSION_SECRET, workerIndex } from './env.js';

/** This worker's server, which the browser's baseURL points at too. */
export const baseUrl = (): string => baseUrlFor(workerIndex());

/** This worker's database: its server's SQLITE_PATH. */
const workerDb = (): string => dbPath(workerIndex());

/** A plain connection to this worker's database, beside the server's own, for a quick look or change. */
function withWorkerDb<T>(fn: (db: Sqlite.Database) => T): T {
  const db = new Sqlite(workerDb());
  db.pragma('busy_timeout = 5000');
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/**
 * Put this worker's database back to the demo seed, or with `empty`, to a fresh install's (the schema, no logins), from
 * the templates global-setup.ts builds once per run.
 *
 * The server keeps its database open, so the file can't simply be replaced. SQLite's backup API copies the template's
 * pages into it instead, under SQLite's own locks, and the server's connection sees the new contents on its next query.
 * The app keeps nothing from the database in memory between requests (sessions live in the database too), so that's a
 * clean slate.
 */
export async function resetDatabase({ empty = false } = {}): Promise<void> {
  const template = new Sqlite(dbPath(empty ? 'empty' : 'seeded'), { readonly: true, fileMustExist: true });
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        await template.backup(workerDb());
        return;
      } catch (e) {
        // The backup's own connection doesn't wait for locks: a request the previous test left in flight may still be
        // writing.
        if (attempt >= 20 || !/SQLITE_BUSY|locked/i.test(String(e))) throw e;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  } finally {
    template.close();
  }
}

/** Have the database refuse to take anything out of a cart, as if it failed there, until the next reset. */
export function refuseCartRemovals(): void {
  withWorkerDb((db) => db.exec("CREATE TRIGGER refuse_cart_removal BEFORE DELETE ON cart_items BEGIN SELECT RAISE(ABORT, 'refused'); END"));
}

/** Make a seeded campaign look like one from before systems, whose system can still be set once. */
export function openCampaignSystem(name: string): void {
  withWorkerDb((db) => db.prepare('UPDATE campaigns SET ruleset_open = 1 WHERE name = ?').run(name));
}

/** After an empty reset: an upgraded database with a campaign but no DM yet, whose character holds a 5e item. */
export async function makeOwnerlessCampaign(): Promise<void> {
  const app = await openAppDb(workerDb());
  try {
    const { conn, ctx } = app;
    const campaign = (await conn.run("INSERT INTO campaigns (name, ruleset, ruleset_open, created_at) VALUES ('Unnamed', '5e', 1, ?)", [now()])).insertId;
    const character = (await conn.run('INSERT INTO characters (campaign_id, name, created_at) VALUES (?, ?, ?)', [campaign, 'Bryn', now()])).insertId;
    const item = await createItem(ctx, '5e', 'Old sword', Number((await categories(ctx))[0]!.id), 3, 700, 'Well used.');
    await conn.run('INSERT INTO inventory (character_id, item_id, quantity) VALUES (?, ?, 1)', [character, item.id]);
  } finally {
    await app.close();
  }
}

/**
 * Plays one request with a hand-made session for the seeded DM (user 2), as a browser holding that session's cookie
 * would, and reports who the app took it for and which of the session's keys are left afterwards.
 *   legacy  = a session from before session versions existed (no session_version key)
 *   current = a session signed in under the DM's current session_version
 *   deleted = a session whose login no longer exists
 */
export async function checkSession(kind: 'legacy' | 'current' | 'deleted'): Promise<{ user: string | null; sessionKeys: string[] }> {
  const sid = randomBytes(16).toString('hex');
  const session: Record<string, unknown> = {
    cookie: { originalMaxAge: null, httpOnly: true, path: '/', sameSite: 'lax' },
    user_id: 2,
    old_input: { path: '/dm/party', fields: { name: 'Left behind' }, at: Math.floor(Date.now() / 1000) },
  };
  if (kind === 'current') {
    session.session_version = withWorkerDb((db) => (db.prepare('SELECT session_version FROM users WHERE id = 2').get() as { session_version: number }).session_version);
  } else if (kind === 'deleted') {
    session.user_id = 999;
    session.session_version = 0;
  }
  withWorkerDb((db) =>
    db.prepare('INSERT INTO qm_sessions (sid, data, expires_at) VALUES (?, ?, ?)').run(sid, JSON.stringify(session), Date.now() + 3_600_000),
  );
  // The cookie express-session sets: the id, signed as its cookie-signature module does.
  const signature = createHmac('sha256', SESSION_SECRET).update(sid).digest('base64').replace(/=+$/, '');
  const cookie = `qm_session=${encodeURIComponent(`s:${sid}.${signature}`)}`;
  // The DM's dashboard opens only for a signed-in DM, and sends anyone else to the login page.
  const response = await fetch(`${baseUrl()}/dm`, { headers: { cookie }, redirect: 'manual' });
  await response.arrayBuffer();
  const signedInAs = response.status === 200 ? 'dm' : null;
  const row = withWorkerDb((db) => db.prepare('SELECT data FROM qm_sessions WHERE sid = ?').get(sid) as { data: string } | undefined);
  const left = row ? Object.keys(JSON.parse(row.data) as object).filter((key) => key !== 'cookie') : [];
  return { user: signedInAs, sessionKeys: left };
}

/**
 * Checks every row of the bundled SRD data against what the catalog accepts. A bad row would otherwise only surface
 * when an admin clicks the button.
 */
export async function checkSrdData(): Promise<{ problems: string[] }> {
  const app = await openAppDb(':memory:');
  try {
    const slugs = (await categories(app.ctx)).map((c) => c.slug);
    const problems: string[] = [];
    const tableReference =
      /\b(?:roll(?:ed|s)?|see|consult|use|using|shown|appears?|listed|given|determined?)\b[^.;]{0,30}?\btables?\b|\btables?\s+(?:below|above|that follows|shows?|lists?|gives?)\b|\bfollowing\s+tables?\b/i;
    // The pattern has to catch the references the data once had, and leave furniture alone.
    const samples: Record<string, boolean> = {
      'roll on the table below.': true,
      'Use the following tables to determine': true,
      'appear on the Tools table': true,
      'The table shows examples': true,
      'shown on the table as examples': true,
      'roll on the Creature Type table': true,
      'it is set on the table to activate': false,
      'The cloth can be spread over a table.': false,
    };
    for (const [text, want] of Object.entries(samples)) {
      if (tableReference.test(text) !== want) problems.push(`the table check gets "${text}" wrong`);
    }
    const sets = Object.keys(SRD_SETS) as SrdSet[];
    const sameTags = (tags: string[]) => JSON.stringify(tags) === JSON.stringify(parseTags(tags.join(',')));
    const length = (text: string) => [...text].length;
    for (const ruleset of SRD_RULESETS) {
      // Names are compared across a system's sets too: the catalog holds both, so a name in each would load only once.
      const seen = new Set<string>();
      for (const set of sets) {
        const rows = srdItems(ruleset, set);
        if (rows.length < 100) problems.push(`${ruleset} ${set}: only ${rows.length} rows`);
        for (const { name, category: slug, weight, price, tags, description } of rows) {
          const where = `${ruleset} ${set} ${name}`;
          const key = srdNameKey(name);
          if (seen.has(key)) problems.push(`${where}: listed twice`);
          seen.add(key);
          if (length(name) > 150) problems.push(`${where}: name too long`);
          if (!slugs.includes(slug)) problems.push(`${where}: no category ${slug}`);
          if (set === 'magic' && slug !== 'magic') problems.push(`${where}: a magic item outside the Magic Item category`);
          // The SRD prices some nonmagical items in its magic tables (a mithral shirt, an adamantine dagger); they belong
          // with the gear.
          if (set === 'magic' && /\bno aura\b|\(nonmagical\)/i.test(description)) problems.push(`${where}: a nonmagical item among the magic items`);
          if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) problems.push(`${where}: bad weight`);
          const cp = parsePrice(price);
          if (cp === null) problems.push(`${where}: can't read the price ${price}`);
          // The price column is an INT of copper pieces, and a cart of a few of them still has to fit in one.
          if (cp !== null && cp > 100_000_000) problems.push(`${where}: price too high`);
          // The SRD's tables (a bag of tricks' animals, a slaying arrow's creature types) are dropped when its text is
          // condensed, so a description that still sends the reader to one has lost what it refers to.
          if (tableReference.test(description)) problems.push(`${where}: refers to a table that isn't there`);
          // A row's save cuts a description to this length, so a longer one would silently lose its end.
          if (length(description) > 1000) problems.push(`${where}: description too long`);
          // Rows are compared with what the database reads back, so tags must already be in parseTags()'s form.
          if (!sameTags(tags)) problems.push(`${where}: tags not sorted lowercase`);
          for (const tag of tags) {
            if (length(tag) > MAX_TAG_LENGTH) problems.push(`${where}: tag too long`);
          }
        }
      }
      // Loading a set re-files the items an earlier version put in another set, so each must be in the set it names, in
      // a category the catalog has, with tags in parseTags()'s form.
      const movedFile = path.join(ROOT, 'data', `srd-${ruleset}-moved.json`);
      const moved = fs.existsSync(movedFile)
        ? (JSON.parse(fs.readFileSync(movedFile, 'utf8')) as { sets: Partial<Record<SrdSet, Record<string, OldSrdItem>>> }).sets
        : {};
      for (const set of sets) {
        const names = new Set(srdItems(ruleset, set).map((item) => srdNameKey(item.name)));
        for (const [name, { category: slug, tags }] of Object.entries(moved[set] ?? {})) {
          const key = srdNameKey(name);
          if (!names.has(key)) problems.push(`${ruleset} moved ${key}: not in the ${set} set`);
          if (!slugs.includes(slug) || !sameTags(tags)) problems.push(`${ruleset} moved ${key}: bad old category or tags`);
        }
      }
      // Every spell scroll the system's items have must give its level, or its notes would be offered every spell.
      for (const { name } of srdItems(ruleset, 'magic')) {
        if (scrollLevel(name) === -1) problems.push(`${ruleset} magic ${name}: a scroll whose name gives no spell level`);
      }

      // The spells suggested for a scroll's notes.
      const spellFile = path.join(ROOT, 'data', `srd-${ruleset}-spells.json`);
      if (!fs.existsSync(spellFile)) {
        problems.push(`${ruleset}: no spell list`);
        continue;
      }
      const levels = (JSON.parse(fs.readFileSync(spellFile, 'utf8')) as { levels: Record<string, string[] | Record<string, string[]>> }).levels;
      let count = 0;
      for (const [level, spells] of Object.entries(levels)) {
        if (!/^\d$/.test(level)) {
          problems.push(`${ruleset} spells: a level ${level}`);
          continue;
        }
        const entries: [string, string[] | null][] = Array.isArray(spells) ? spells.map((name) => [name, null]) : Object.entries(spells);
        const names: string[] = [];
        for (const [name, lists] of entries) {
          const where = `${ruleset} spells ${level} ${name}`;
          names.push(srdNameKey(name));
          count++;
          // Picked, a name fills a shelf line's notes, which keep only so much.
          if (typeof name !== 'string' || name === '' || length(name) > STOCK_NOTES_MAX) problems.push(`${where}: bad name`);
          if (lists !== null && (!Array.isArray(lists) || lists.length === 0 || lists.some((l) => typeof l !== 'string' || l === ''))) {
            problems.push(`${where}: bad class lists`);
          }
        }
        for (const twice of new Set(names.filter((name, i) => names.indexOf(name) !== i))) {
          problems.push(`${ruleset} spells ${level} ${twice}: listed twice`);
        }
      }
      // SRD 5.1 has 319 spells; the 3.5e lists have more than 600 spells, some under several levels.
      if (count < 300) problems.push(`${ruleset} spells: only ${count}`);
    }
    return { problems };
  } finally {
    await app.close();
  }
}

/** What an earlier version of the data gave an item it filed in another set. */
interface OldSrdItem {
  category: string;
  tags: string[];
  description: string;
}

/** The 3.5e gear an earlier version of the data loaded as magic items, by name. */
function movedGear(): Record<string, OldSrdItem> {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'srd-3.5e-moved.json'), 'utf8')).sets.gear;
}

/** A moved SRD item as readMovedSrdItems() reads it back. */
export type MovedItem = { category: string; weight: number; tags: string[]; description: string | null };

/**
 * Put the loaded 3.5e gear's moved items back the way an earlier version of the data loaded them, as magic items, then
 * make a few of a DM's own changes: Elven chain gets a description, a tag and a weight of the DM's, the Darkwood shield
 * is moved to Gear by hand, and the Dwarven plate is a magic item of the DM's own, without the SRD table's tags.
 */
export async function misfileSrdItems(): Promise<void> {
  const app = await openAppDb(workerDb());
  try {
    const { conn, ctx } = app;
    const slugIds = Object.fromEntries((await categories(ctx)).map((c) => [c.slug, Number(c.id)]));
    const itemId = async (name: string) => Number(await conn.val("SELECT id FROM items WHERE ruleset = '3.5e' AND name = ?", [name]));
    for (const [name, { category: slug, tags, description }] of Object.entries(movedGear())) {
      const id = await itemId(name);
      await conn.run('UPDATE items SET category_id = ?, weight = 0, description = ? WHERE id = ?', [slugIds[slug]!, description, id]);
      await ctx.transaction((ctx) => setItemTags(ctx, id, tags));
    }
    const elven = await itemId('Elven chain');
    await conn.run('UPDATE items SET weight = 18, description = ? WHERE id = ?', ['Sela’s, from the elves of Frostgate.', elven]);
    await ctx.transaction((ctx) => setItemTags(ctx, elven, ['armor', 'medium', 'minor', 'sela']));
    await conn.run('UPDATE items SET category_id = ? WHERE id = ?', [slugIds.gear!, await itemId('Darkwood shield')]);
    const plate = await itemId('Dwarven plate');
    await conn.run('UPDATE items SET weight = 0, description = ? WHERE id = ?', ['+2 full plate forged by Moradin’s priests.', plate]);
    await ctx.transaction((ctx) => setItemTags(ctx, plate, ['armor', 'heirloom']));
  } finally {
    await app.close();
  }
}

/** Delete one 3.5e catalog item, so its SRD set is only partly loaded. */
export function dropSrdItem(name: string): void {
  withWorkerDb((db) => db.prepare("DELETE FROM items WHERE ruleset = '3.5e' AND name = ?").run(name));
}

/** The moved items as the 3.5e catalog has them now, by name. */
export async function readMovedSrdItems(): Promise<Record<string, MovedItem>> {
  const app = await openAppDb(workerDb());
  try {
    const { conn, ctx } = app;
    const out: Record<string, MovedItem> = {};
    for (const name of Object.keys(movedGear())) {
      const item = (await conn.one<{ id: number; category_id: number; weight: number; description: string | null }>(
        "SELECT * FROM items WHERE ruleset = '3.5e' AND name = ?",
        [name],
      ))!;
      const [row] = await withItemTags(ctx, [item]);
      out[name] = {
        category: (await categoryById(ctx, Number(item.category_id)))!.slug,
        weight: Number(item.weight),
        tags: row!.tags,
        description: item.description,
      };
    }
    return out;
  } finally {
    await app.close();
  }
}

/** A scratch database for the upgrade checks, emptied first. */
function scratchDb(): string {
  const file = dbPath(`upgrade-${workerIndex()}`);
  for (const suffix of ['', '-journal', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
  return file;
}

const OLD_SCHEMA = path.join(ROOT, 'test', 'fixtures', 'schema-before-campaigns.sqlite.sql');
const upgradeSql = (name: string) => fs.readFileSync(path.join(ROOT, 'sql', `upgrade-${name}.sqlite.sql`), 'utf8');

/**
 * Builds a database as upgrade 005 left it, with an item that packs and tags point at, opens it as the app does when it
 * starts, so upgrade 006 rebuilds the items table, and reports what came out.
 */
export async function upgradeToRulesets(): Promise<unknown> {
  const file = scratchDb();
  const old = new Sqlite(file);
  old.exec(fs.readFileSync(OLD_SCHEMA, 'utf8'));
  for (const upgrade of ['001-inventory-log', '002-campaigns', '003-admin', '004-sign-in', '005-item-tags']) {
    // Upgrade 003 edits sqlite_master to widen a CHECK, which better-sqlite3's defensive mode forbids.
    old.unsafeMode(true);
    old.exec(upgradeSql(upgrade));
    old.unsafeMode(false);
  }
  old.exec(
    `INSERT INTO characters (campaign_id, name, created_at) VALUES (1, 'Bryn', '2026-01-01 00:00:00');
     INSERT INTO items (id, name, category_id, description) VALUES (7, 'Old sword', 1, 'Well used.');
     INSERT INTO items (id, name, category_id) VALUES (9, 'Gone sword', 1);
     DELETE FROM items WHERE id = 9;
     INSERT INTO item_tags (item_id, tag) VALUES (7, 'martial'), (7, 'melee');
     INSERT INTO inventory (character_id, item_id) VALUES (1, 7);`,
  );
  old.close();

  const app = await openAppDb(file);
  try {
    const { conn, ctx } = app;
    const categoryId = Number((await categories(ctx))[0]!.id);
    const items = (await conn.all<{ id: number; name: string; ruleset: string; description: string | null }>('SELECT * FROM items')).map((i) => ({
      id: Number(i.id),
      name: i.name,
      ruleset: i.ruleset,
      description: i.description,
    }));
    const foreignKeyProblems = (await conn.all('PRAGMA foreign_key_check')).length;
    const tags = (await conn.all<{ tag: string }>('SELECT tag FROM item_tags WHERE item_id = 7 ORDER BY tag')).map((r) => r.tag);
    const inventoryItems = (await conn.all<{ item_id: number }>('SELECT item_id FROM inventory')).map((r) => Number(r.item_id));
    const campaignRulesets = (await conn.all<{ ruleset: string }>('SELECT ruleset FROM campaigns')).map((r) => r.ruleset);
    const campaignsOpen = (await conn.all<{ ruleset_open: number }>('SELECT ruleset_open FROM campaigns')).map((r) => Number(r.ruleset_open));
    const newDm = await ctx.transaction((ctx) => createLogin(ctx, 'newdm', 'a-long-enough-password', 'dm', 'Test'));
    const newCampaign = await createCampaign(ctx, 'New', newDm, '3.5e');
    const newCampaignOpen = Number(await conn.val('SELECT ruleset_open FROM campaigns WHERE id = ?', [newCampaign]));

    const other = await createItem(ctx, '3.5e', 'Old sword', categoryId, 1, 100);
    const otherEditionAllowed = Boolean(other);
    const nextItemId = Number(other.id);
    let sameEditionRejected: boolean;
    try {
      await createItem(ctx, '3.5e', 'OLD SWORD', categoryId, 1, 100);
      sameEditionRejected = false;
    } catch {
      sameEditionRejected = true;
    }
    return { campaignRulesets, campaignsOpen, newCampaignOpen, items, tags, inventoryItems, foreignKeyProblems, nextItemId, otherEditionAllowed, sameEditionRejected };
  } finally {
    await app.close();
  }
}

/**
 * Builds a database the way an install from before campaigns left it, opens it as the app does when it starts, so it
 * upgrades itself, and reports what came out.
 *   statementsAlreadyRun = how many statements of upgrade 002 to run by hand first, as if an earlier upgrade stopped
 *     partway.
 *   oddRoleCheck = spell the users table's role CHECK differently; the upgrade should then fail.
 */
export async function upgradeOldDatabase(
  statementsAlreadyRun = 0,
  { oddRoleCheck = false } = {},
): Promise<{
  campaigns: { id: number; name: string; owner: number }[];
  admins: number;
  userLog: number;
  sessionVersions: number[];
  itemTags: number;
  characters: number[];
  stores: number[];
  log: number[];
}> {
  const file = scratchDb();
  const old = new Sqlite(file);
  let schema = fs.readFileSync(OLD_SCHEMA, 'utf8');
  if (oddRoleCheck) {
    // A users table whose CHECK is spelled differently, so upgrade 003 can't widen it.
    schema = schema.replace("CHECK (role IN ('dm','player'))", "CHECK (role IN ('dm', 'player'))");
  }
  old.exec(schema);
  old.exec(upgradeSql('001-inventory-log'));
  old.exec(
    `INSERT INTO users (username, password_hash, role, created_at) VALUES ('dm', 'x', 'dm', '2026-01-01 00:00:00'), ('bryn', 'x', 'player', '2026-01-01 00:00:00');
     INSERT INTO characters (user_id, name, coin_cp, created_at) VALUES (2, 'Bryn', 100, '2026-01-01 00:00:00'), (NULL, 'Hireling', 0, '2026-01-01 00:00:00');
     INSERT INTO stores (name, is_open, created_at) VALUES ('Anvil', 1, '2026-01-01 00:00:00');
     INSERT INTO inventory_log (character_id, character_name, action, quantity, created_at) VALUES (1, 'Bryn', 'give', 1, '2026-01-01 00:00:00'), (NULL, 'Gone', 'give', 1, '2026-01-01 00:00:00');`,
  );
  for (const statement of sqlStatements(upgradeSql('002-campaigns')).slice(0, statementsAlreadyRun)) {
    old.exec(statement);
  }
  old.close();

  const app = await openAppDb(file, { CAMPAIGN_NAME: 'The Old Campaign' });
  try {
    const { conn } = app;
    const campaignOf = async (table: string) => (await conn.all<{ campaign_id: number }>(`SELECT campaign_id FROM ${table} ORDER BY id`)).map((r) => Number(r.campaign_id));
    // The widened role check has to accept an admin, on this same connection and on a fresh one.
    await conn.run("INSERT INTO users (username, password_hash, role, created_at) VALUES ('admin', 'x', 'admin', '2026-01-01 00:00:00')");
    const fresh = new Sqlite(file);
    fresh.exec("INSERT INTO users (username, password_hash, role, created_at) VALUES ('admin2', 'x', 'admin', '2026-01-01 00:00:00')");
    fresh.close();
    return {
      campaigns: (await conn.all<{ id: number; name: string; owner_user_id: number }>('SELECT * FROM campaigns')).map((c) => ({
        id: Number(c.id),
        name: c.name,
        owner: Number(c.owner_user_id),
      })),
      admins: Number(await conn.val("SELECT COUNT(*) FROM users WHERE role = 'admin'")),
      userLog: Number(await conn.val('SELECT COUNT(*) FROM user_log')),
      sessionVersions: (await conn.all<{ session_version: number }>('SELECT session_version FROM users ORDER BY id')).map((r) => Number(r.session_version)),
      itemTags: Number(await conn.val('SELECT COUNT(*) FROM item_tags')),
      characters: await campaignOf('characters'),
      stores: await campaignOf('stores'),
      log: await campaignOf('inventory_log'),
    };
  } finally {
    await app.close();
  }
}
