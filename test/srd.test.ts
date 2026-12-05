import fs from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { SRD_RULESETS, SRD_SETS, srdItems, type SrdItem, type SrdSet } from '../src/repo/srd.js';
import { Browser, makeApp, setUpDm, toasts, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let admin: Browser;

/** A data file, parsed. */
function dataFile(file: string) {
  return JSON.parse(fs.readFileSync(new URL(`../data/${file}.json`, import.meta.url), 'utf8'));
}

/** The items a set's data has, by name. */
function dataItems(file: string): Map<string, SrdItem> {
  return new Map((dataFile(file).items as SrdItem[]).map((item) => [item.name, item]));
}

async function load(edition: string, set?: string): Promise<string[]> {
  await admin.get('/admin');
  const res = await admin.post('/admin/srd', set === undefined ? { edition } : { edition, set });
  expect(res.headers.location).toBe('/admin');
  return toasts((await admin.follow(res)).text);
}

async function count(ruleset: string): Promise<number> {
  return Number(await t.conn.val('SELECT COUNT(*) FROM items WHERE ruleset = ?', [ruleset]));
}

/** An item put straight into the catalog, as a DM or an earlier version of the data left it. */
async function addItem(ruleset: string, name: string, slug: string, opts: { weight?: number; price?: number; description?: string; tags?: string[] } = {}): Promise<number> {
  const catId = Number(await t.conn.val('SELECT id FROM categories WHERE slug = ?', [slug]));
  const { insertId } = await t.conn.run('INSERT INTO items (ruleset, name, category_id, weight, price_cp, description) VALUES (?, ?, ?, ?, ?, ?)', [
    ruleset,
    name,
    catId,
    opts.weight ?? 0,
    opts.price ?? 0,
    opts.description ?? null,
  ]);
  for (const tag of opts.tags ?? []) {
    await t.conn.run('INSERT INTO item_tags (item_id, tag) VALUES (?, ?)', [insertId, tag]);
  }
  return insertId;
}

async function itemNamed(ruleset: string, name: string) {
  const item = await t.conn.one<{ id: number; slug: string; weight: number; price_cp: number; description: string | null }>(
    'SELECT i.id, c.slug, i.weight, i.price_cp, i.description FROM items i JOIN categories c ON c.id = i.category_id WHERE i.ruleset = ? AND i.name = ?',
    [ruleset, name],
  );
  const tags = (await t.conn.all<{ tag: string }>('SELECT tag FROM item_tags WHERE item_id = ? ORDER BY tag', [item!.id])).map((r) => r.tag);
  return { ...item!, tags };
}

/** The SRD section of the dashboard for one system's set. */
async function section(ruleset: string, set: string): Promise<string> {
  const page = (await admin.get('/admin')).text;
  const start = page.indexOf(`aria-labelledby="srd-${ruleset}-${set}"`);
  expect(start).toBeGreaterThan(-1);
  return page.slice(start, page.indexOf('</section>', start));
}

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/admin-account');
  await dm.post('/dm/admin-account', { username: 'admin', password: 'quartermaster' });
  admin = new Browser(t.app);
  await admin.post('/login', { username: 'admin', password: 'quartermaster' });
});

describe('the data', () => {
  it('gives every item a known category, a price that reads, and a unique name within its system', async () => {
    const slugs = new Set((await t.conn.all<{ slug: string }>('SELECT slug FROM categories')).map((c) => c.slug));
    const { parsePrice } = await import('../src/lib/money.js');
    const { srdNameKey } = await import('../src/repo/spells.js');
    for (const ruleset of SRD_RULESETS) {
      const names = new Set<string>();
      for (const set of Object.keys(SRD_SETS) as SrdSet[]) {
        for (const item of srdItems(ruleset, set)) {
          expect(slugs, `${ruleset} ${item.name}`).toContain(item.category);
          expect(parsePrice(item.price), `${ruleset} ${item.name}: ${item.price}`).not.toBeNull();
          expect(names.has(srdNameKey(item.name)), `${ruleset} ${item.name} twice`).toBe(false);
          names.add(srdNameKey(item.name));
        }
      }
    }
  });

  it('lists each moved item in the set it moved to', () => {
    for (const ruleset of SRD_RULESETS) {
      const file = `../data/srd-${ruleset}-moved.json`;
      if (!fs.existsSync(new URL(file, import.meta.url))) continue;
      const sets = dataFile(`srd-${ruleset}-moved`).sets as Record<SrdSet, Record<string, unknown>>;
      for (const [set, moved] of Object.entries(sets) as [SrdSet, Record<string, unknown>][]) {
        const names = new Set(srdItems(ruleset, set).map((item) => item.name));
        for (const name of Object.keys(moved)) expect(names, `${ruleset} ${set}`).toContain(name);
      }
    }
  });
});

describe('the dashboard', () => {
  it('shows every system’s gear and magic items as not loaded on a new install', async () => {
    const gear5e = await section('5e', 'gear');
    expect(gear5e).toContain('Not loaded');
    expect(gear5e).toContain('None of the 190 gear items are in the 5e catalog yet.');
    expect(gear5e).toContain('hx-confirm="Add 190 5e SRD gear items to the catalog every DM’s 5e campaigns share?"');
    expect(gear5e).toContain('<input type="hidden" name="set" value="gear">');
    expect(gear5e).toMatch(/<button class="btn btn-primary" type="submit">Load 5e SRD gear<\/button>/);
    expect(await section('5e', 'magic')).toContain('None of the 340 magic items are in the 5e catalog yet.');
    expect(await section('3.5e', 'gear')).toContain('None of the 221 gear items are in the 3.5e catalog yet.');
    const magic35 = await section('3.5e', 'magic');
    expect(magic35).toContain('None of the 635 magic items are in the 3.5e catalog yet.');
    expect(magic35).toContain('Load 3.5e SRD magic items');
  });

  it('is the admin’s alone', async () => {
    expect((await dm.get('/admin')).status).toBe(403);
    const res = await dm.post('/admin/srd', { edition: '5e', set: 'gear' });
    expect(res.status).toBe(403);
    expect(await count('5e')).toBe(0);
  });
});

describe('loading the SRD', () => {
  it('adds a system’s gear with its categories, prices, weights and tags, then has nothing left to add', async () => {
    expect(await load('5e', 'gear')).toContain('Added 190 5e SRD gear items.');
    expect(await count('5e')).toBe(190);
    expect(await count('3.5e')).toBe(0);
    const row = dataItems('srd-5e').get('Alchemist’s fire')!;
    const fire = await itemNamed('5e', 'Alchemist’s fire');
    expect(fire).toMatchObject({ slug: row.category, weight: row.weight, price_cp: 5000, description: row.description });
    expect(fire.tags).toEqual([...row.tags].sort());

    const loaded = await section('5e', 'gear');
    expect(loaded).toContain('Loaded');
    expect(loaded).toContain('All 190 gear items are already in the 5e catalog. There’s nothing to add.');
    expect(loaded).toContain('<button class="btn" type="submit" disabled>Load 5e SRD gear</button>');
    expect(loaded).not.toContain('hx-confirm');
    // The magic items are a set of their own.
    expect(await section('5e', 'magic')).toContain('Not loaded');

    expect(await load('5e', 'gear')).toContain('Added 0 5e SRD gear items and skipped 190 already in the catalog.');
    expect(await count('5e')).toBe(190);
  });

  it('adds the magic items, priced by rarity where the SRD gives no price', async () => {
    expect(await load('5e', 'magic')).toContain('Added 340 5e SRD magic items.');
    expect(await itemNamed('5e', 'Adamantine armor')).toMatchObject({ slug: 'magic', price_cp: 50000, tags: ['armor', 'uncommon'] });
    expect(await load('3.5e', 'magic')).toContain('Added 635 3.5e SRD magic items.');
  });

  it('takes a form without a set, from before magic items could be loaded, to mean the gear', async () => {
    expect(await load('3.5e')).toContain('Added 221 3.5e SRD gear items.');
  });

  it('leaves a DM’s own item alone, whichever apostrophe its name has', async () => {
    await addItem('5e', "Alchemist's fire", 'consumable', { price: 100, description: 'Our own.' });
    const partly = await section('5e', 'gear');
    expect(partly).toContain('Partly loaded');
    expect(partly).toContain('1 of 190 gear items are in the 5e catalog. Loading adds the other 189, which were deleted, renamed or never loaded.');
    expect(partly).toContain('hx-confirm="Add 189 5e SRD gear items');

    expect(await load('5e', 'gear')).toContain('Added 189 5e SRD gear items and skipped 1 already in the catalog.');
    expect(await count('5e')).toBe(190);
    expect(await itemNamed('5e', "Alchemist's fire")).toMatchObject({ price_cp: 100, description: 'Our own.' });
  });

  it('takes a sentence about a missing table out of descriptions already in the catalog', async () => {
    await load('5e', 'gear');
    const supplies = await itemNamed('5e', 'Alchemist’s supplies');
    const stale = ' The table shows examples of the most common types of tools, each providing items related to a single craft.';
    await t.conn.run('UPDATE items SET description = ? WHERE id = ?', [supplies.description + stale, supplies.id]);

    const tidy = await section('5e', 'gear');
    expect(tidy).toContain('Needs tidying');
    expect(tidy).toContain('All 190 gear items are in the 5e catalog, but 1 description still mentions a table the catalog doesn’t have.');
    expect(tidy).toContain('hx-confirm="Take the sentence about a missing table out of 1 description in the catalog every DM’s 5e campaigns share?"');

    expect(await load('5e', 'gear')).toContain(
      'Added 0 5e SRD gear items and skipped 190 already in the catalog. 1 description lost a sentence about a table the catalog doesn’t have.',
    );
    expect((await itemNamed('5e', 'Alchemist’s supplies')).description).toBe(supplies.description);
    expect(await section('5e', 'gear')).toContain('Loaded');
  });

  it('moves the 3.5e items an earlier version filed as magic items into the gear, keeping the DM’s changes', async () => {
    const { tags: oldTags, description: oldDescription } = dataFile('srd-3.5e-moved').sets.gear['Adamantine dagger'];
    await addItem('3.5e', 'Adamantine dagger', 'magic', { price: 123, description: oldDescription, tags: [...oldTags, 'cursed'] });
    // Not the old row's: the DM took a tag off, so it's theirs now.
    await addItem('3.5e', 'Adamantine battleaxe', 'magic', { tags: ['minor'] });

    const partly = await section('3.5e', 'gear');
    expect(partly).toContain('Partly loaded');
    expect(partly).toContain('It also moves 1 item an earlier version of the data put in the wrong category from Magic Item to Weapon.');
    expect(partly).toContain('hx-confirm="Add 219 3.5e SRD gear items to the catalog every DM’s 3.5e campaigns share, and move 1 item from Magic Item to Weapon?"');

    expect(await load('3.5e', 'gear')).toContain('Added 219 3.5e SRD gear items and skipped 2 already in the catalog. 1 item moved from Magic Item to Weapon.');
    const row = dataItems('srd-3.5e').get('Adamantine dagger')!;
    expect(await itemNamed('3.5e', 'Adamantine dagger')).toEqual(
      expect.objectContaining({ slug: 'weapon', weight: row.weight, price_cp: 123, description: row.description, tags: [...row.tags, 'cursed'].sort() }),
    );
    expect(await itemNamed('3.5e', 'Adamantine battleaxe')).toMatchObject({ slug: 'magic', tags: ['minor'] });
    expect(await section('3.5e', 'gear')).toContain('Loaded');
  });

  it('refuses a system or a set it has no SRD items for', async () => {
    expect(await load('pf2e', 'gear')).toContain('There are no SRD items to load for Pathfinder 2e.');
    expect(await load('5e', 'spells')).toContain('There are no SRD items of that kind to load.');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM items'))).toBe(0);
  });
});

describe('the catalog page', () => {
  const NOTICE = 'The 5e SRD weapons, armor and gear aren’t in this catalog yet.';

  it('says the SRD gear isn’t loaded, and who can load it', async () => {
    const page = (await dm.get('/dm/catalog')).text;
    expect(page).toContain(`${NOTICE} The admin can load them from their dashboard.`);
    await load('5e', 'gear');
    expect((await dm.get('/dm/catalog')).text).not.toContain(NOTICE);
  });

  it('points to making the admin account when there isn’t one', async () => {
    const solo = await makeApp();
    const page = (await (await setUpDm(solo)).get('/dm/catalog')).text;
    expect(page).toContain(`${NOTICE} An admin can load them from their dashboard, once there is one: <a href="/dm/admin-account">create the admin account</a>.`);
  });

  it('says nothing while an older campaign’s system hasn’t been set', async () => {
    await t.conn.run('UPDATE campaigns SET ruleset_open = 1');
    expect((await dm.get('/dm/catalog')).text).not.toContain(NOTICE);
  });
});
