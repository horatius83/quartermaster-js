// Each campaign's own prices, weights and descriptions over the shared template catalog, and its own items.

import { beforeEach, describe, expect, it } from 'vitest';
import { adoptHomebrew } from '../src/db/index.js';
import { Browser, hxPost, makeApp, setUpDm, toastsOf, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let rope: number;
let bryn: number;

/** Add a template item (owner 0) or a campaign's own. */
async function addItem(name: string, weight: number, price: number, owner = 0, categoryId = 5): Promise<number> {
  return (
    await t.conn.run('INSERT INTO items (ruleset, owner_campaign_id, name, category_id, weight, price_cp) VALUES (?, ?, ?, ?, ?, ?)', [
      '5e',
      owner,
      name,
      categoryId,
      weight,
      price,
    ])
  ).insertId;
}

/** Start a second 5e campaign and switch to it. Returns its id. */
async function secondCampaign(): Promise<number> {
  await dm.post('/dm/campaigns', { name: 'Ironhold', ruleset: '5e' });
  const id = Number(await t.conn.val("SELECT id FROM campaigns WHERE name = 'Ironhold'"));
  await dm.post('/dm/campaigns/switch', { campaign_id: String(id) });
  return id;
}

async function switchTo(id: number) {
  await dm.post('/dm/campaigns/switch', { campaign_id: String(id) });
}

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  rope = await addItem('Rope', 10, 100);
  await dm.get('/dm/party');
  await dm.post('/dm/party', { name: 'Bryn' });
  bryn = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
});

describe('the give form', () => {
  it('keeps a changed weight and value for the campaign, and the pack shows them', async () => {
    await dm.get(`/dm/inventory/${bryn}`);
    const res = await hxPost(dm, `/dm/inventory/${bryn}/give`, { item: 'Rope', quantity: '2', weight: '5', price: '3 gp', changed: 'weight,price' }, { 'HX-Target': 'tbody#inv-body' });
    expect(toastsOf(res)[0]!.message).toBe('Gave 2 × Rope to Bryn. Rope now weighs 5 lb and is worth 3 gp in this campaign.');
    // The template is untouched; the campaign has its own values.
    expect(await t.conn.one('SELECT weight, price_cp FROM items WHERE id = ?', [rope])).toEqual({ weight: 10, price_cp: 100 });
    expect(await t.conn.one('SELECT weight, price_cp, description FROM campaign_items WHERE campaign_id = 1 AND item_id = ?', [rope])).toEqual({
      weight: 5,
      price_cp: 300,
      description: null,
    });
    expect(res.text).toContain('10 lb'); // 2 × 5 lb
  });

  it('leaves the catalog’s values alone unless the DM changed them for this item', async () => {
    await dm.get(`/dm/inventory/${bryn}`);
    // Values left over from another name, or sent before the catalog's were filled in: not marked as changed.
    let res = await hxPost(dm, `/dm/inventory/${bryn}/give`, { item: 'Rope', quantity: '1', weight: '2', price: '50 gp' }, { 'HX-Target': 'tbody#inv-body' });
    expect(toastsOf(res)[0]!.message).toBe('Gave 1 × Rope to Bryn.');
    // A blank Value keeps the catalog's even when marked.
    res = await hxPost(dm, `/dm/inventory/${bryn}/give`, { item: 'Rope', quantity: '1', weight: '10', price: '', changed: 'price' }, { 'HX-Target': 'tbody#inv-body' });
    expect(toastsOf(res)[0]!.message).toBe('Gave 1 × Rope to Bryn.');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM campaign_items'))).toBe(0);
  });

  it('changes nothing when the give is refused', async () => {
    const haul = (await t.conn.run("INSERT INTO loot (campaign_id, name, coin_cp, status, created_at) VALUES (1, 'Chest', 0, 'draft', '2026-12-01 00:00:00')"))
      .insertId;
    await dm.get(`/dm/loot/${haul}`);
    // The add fails partway, as one refused by a haul closed in another tab meanwhile would.
    await t.conn.run(
      t.conn.driver === 'mysql'
        ? "CREATE TRIGGER refuse_loot BEFORE INSERT ON loot_items FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'refused'"
        : "CREATE TRIGGER refuse_loot BEFORE INSERT ON loot_items BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    await hxPost(dm, `/dm/loot/${haul}/add`, { item: 'Rope', quantity: '1', price: '50 gp', changed: 'price' });
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM campaign_items'))).toBe(0);
  });

  it('keeps a changed value when the item goes into a loot haul', async () => {
    const haul = (await t.conn.run("INSERT INTO loot (campaign_id, name, coin_cp, status, created_at) VALUES (1, 'Chest', 0, 'draft', '2026-12-01 00:00:00')"))
      .insertId;
    await dm.get(`/dm/loot/${haul}`);
    const res = await hxPost(dm, `/dm/loot/${haul}/add`, { item: 'rope', quantity: '1', weight: '10', price: '50 gp', changed: 'weight,price' });
    expect(res.status).toBeLessThan(400);
    expect(await t.conn.val('SELECT price_cp FROM campaign_items WHERE campaign_id = 1 AND item_id = ?', [rope])).toBe(5000);
    const page = await dm.get(`/dm/loot/${haul}`);
    expect(page.text).toContain('50 gp');
  });

  it('puts a new item in the campaign’s own catalog, which other campaigns don’t see', async () => {
    await dm.get(`/dm/inventory/${bryn}`);
    await hxPost(dm, `/dm/inventory/${bryn}/give`, { item: 'Moonstone', category_id: '8', quantity: '1', weight: '0.1', price: '50 gp' }, { 'HX-Target': 'tbody#inv-body' });
    expect(await t.conn.one("SELECT owner_campaign_id, price_cp FROM items WHERE name = 'Moonstone'")).toEqual({ owner_campaign_id: 1, price_cp: 5000 });
    await secondCampaign();
    expect((await dm.get('/dm/catalog')).text).not.toContain('Moonstone');
    expect((await dm.get('/dm/catalog/suggest?item=moon')).text).not.toContain('Moonstone');
    // The other campaign can have its own Moonstone.
    await dm.get('/dm/catalog');
    expect(toastsOf(await hxPost(dm, '/dm/catalog', { name: 'Moonstone', price: '1 gp' }))[0]!.message).toBe('Added Moonstone to the catalog.');
  });
});

describe('the catalog page', () => {
  it('changes a template item for this campaign only, and Reset puts it back', async () => {
    await dm.get('/dm/catalog');
    let res = await hxPost(dm, `/dm/catalog/${rope}`, { name: 'Renamed', category_id: '1', weight: '10', price: '9 gp', description: 'Elven' });
    expect(toastsOf(res)[0]!.message).toBe('Saved Rope.');
    expect(res.text).toContain('Catalog: 1 gp');
    expect(res.text).toContain('Reset</button>');
    // Name and category stay the template's; the weight matched it, so only price and description are the campaign's.
    expect(await t.conn.one('SELECT name, category_id, price_cp FROM items WHERE id = ?', [rope])).toEqual({ name: 'Rope', category_id: 5, price_cp: 100 });
    expect(await t.conn.one('SELECT weight, price_cp, description FROM campaign_items WHERE item_id = ?', [rope])).toEqual({
      weight: null,
      price_cp: 900,
      description: 'Elven',
    });

    // Another campaign still sees the template's.
    await secondCampaign();
    expect((await dm.get('/dm/catalog')).text).toMatch(/name="price" value="1 gp"/);
    await switchTo(1);

    await dm.get('/dm/catalog');
    res = await hxPost(dm, `/dm/catalog/${rope}/reset`);
    expect(toastsOf(res)[0]!.message).toBe('Rope is back to the catalog’s price, weight, description and tags.');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM campaign_items'))).toBe(0);
  });

  it('keeps a template item’s tags to the campaign that changed them', async () => {
    await t.conn.run("INSERT INTO item_tags (item_id, tag) VALUES (?, 'gear')", [rope]);
    await dm.get('/dm/catalog');
    let res = await hxPost(dm, `/dm/catalog/${rope}`, { name: 'Rope', weight: '10', price: '1 gp', description: '', tags: 'cursed' });
    expect(res.text).toContain('Catalog: gear');
    expect(await t.conn.all('SELECT tag FROM item_tags WHERE item_id = ?', [rope])).toEqual([{ tag: 'gear' }]);
    const hx = { 'HX-Request': 'true', 'HX-Target': 'tbody#catalog-body' };
    expect((await dm.get('/dm/catalog?tag[]=cursed', hx)).text).toContain('value="Rope"');
    expect((await dm.get('/dm/catalog?tag[]=gear', hx)).text).not.toContain('value="Rope"');

    await secondCampaign();
    expect((await dm.get('/dm/catalog?tag[]=gear', hx)).text).toContain('value="Rope"');
    expect((await dm.get('/dm/catalog?tag[]=cursed', hx)).text).not.toContain('value="Rope"');
    await switchTo(1);

    // Back to the template's tags: the campaign follows the template again.
    await dm.get('/dm/catalog');
    res = await hxPost(dm, `/dm/catalog/${rope}`, { name: 'Rope', weight: '10', price: '1 gp', description: '', tags: 'gear' });
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM campaign_items'))).toBe(0);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM campaign_item_tags'))).toBe(0);
  });

  it('doesn’t count a textarea’s line breaks as a changed description', async () => {
    await t.conn.run("UPDATE items SET description = 'One.\nTwo.' WHERE id = ?", [rope]);
    await dm.get('/dm/catalog');
    await hxPost(dm, `/dm/catalog/${rope}`, { name: 'Rope', weight: '10', price: '1 gp', description: 'One.\r\nTwo.' });
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM campaign_items'))).toBe(0);
  });

  it('won’t reset the campaign’s own item', async () => {
    const mine = await addItem('Lucky coin', 0, 1, 1);
    await dm.get('/dm/catalog');
    expect(toastsOf(await hxPost(dm, `/dm/catalog/${mine}/reset`))[0]!.message).toBe(
      'Lucky coin is this campaign’s own item, so there’s no catalog version to go back to.',
    );
  });

  it('won’t delete a template item, but deletes the campaign’s own', async () => {
    const mine = await addItem('Lucky coin', 0, 1, 1);
    await dm.get('/dm/catalog');
    expect(toastsOf(await hxPost(dm, `/dm/catalog/${rope}/delete`))[0]!.message).toBe(
      'Rope is in the 5e catalog every campaign starts from, so it can’t be deleted.',
    );
    expect(toastsOf(await hxPost(dm, `/dm/catalog/${mine}/delete`))[0]!.message).toBe('Deleted Lucky coin.');
  });

  it('counts only this campaign’s uses', async () => {
    await t.conn.run("INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (?, ?, 1, '')", [bryn, rope]);
    await secondCampaign();
    const page = await dm.get('/dm/catalog');
    expect(page.text).toMatch(new RegExp(`id="cr-${rope}">[^]*?<td class="muted">—</td>`));
  });
});

describe('copying a store to another campaign', () => {
  it('gives the copy’s shelves that campaign’s item, or a copy of this one as its own', async () => {
    const mine = await addItem('Lucky coin', 0, 1, 1);
    const store = (await t.conn.run("INSERT INTO stores (campaign_id, name, kind, blurb, is_open, created_at) VALUES (1, 'Anvil', '', '', 1, '2026-01-01')")).insertId;
    await t.conn.run('INSERT INTO store_stock (store_id, item_id, notes, price_cp, quantity) VALUES (?, ?, ?, 7, 1), (?, ?, ?, 100, 1)', [store, mine, '', store, rope, '']);
    const other = await secondCampaign();
    await switchTo(1);
    await dm.get(`/dm/stores/${store}`);
    await dm.post(`/dm/stores/${store}/copy`, { campaign_id: String(other) });
    const copied = await t.conn.all<{ name: string; owner_campaign_id: number }>(
      `SELECT i.name, i.owner_campaign_id FROM store_stock st JOIN items i ON i.id = st.item_id JOIN stores s ON s.id = st.store_id
        WHERE s.campaign_id = ? ORDER BY i.name`,
      [other],
    );
    expect(copied).toEqual([
      { name: 'Lucky coin', owner_campaign_id: other },
      { name: 'Rope', owner_campaign_id: 0 },
    ]);
  });
});

describe('upgrade 021', () => {
  it('gives each made-up item only one campaign used to that campaign, and leaves the SRD’s in the template', async () => {
    await t.conn.run("INSERT INTO campaigns (owner_user_id, name, ruleset, created_at) VALUES (1, 'Second', '5e', '2026-01-01')");
    const shared = await addItem('Shared thing', 1, 1);
    const lonely = await addItem('Lonely thing', 1, 1);
    const unused = await addItem('Unused thing', 1, 1);
    const srd = await addItem('Longsword', 3, 1500, 0, 1);
    await t.conn.run("INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (?, ?, 1, ''), (?, ?, 1, ''), (?, ?, 1, '')", [
      bryn,
      shared,
      bryn,
      lonely,
      bryn,
      srd,
    ]);
    await t.conn.run("INSERT INTO party_items (campaign_id, item_id, quantity, notes) VALUES (2, ?, 1, '')", [shared]);
    expect(await adoptHomebrew(t.conn)).toBe(1);
    const owners = await t.conn.all<{ id: number; owner_campaign_id: number }>('SELECT id, owner_campaign_id FROM items WHERE id IN (?, ?, ?, ?) ORDER BY id', [
      shared,
      lonely,
      unused,
      srd,
    ]);
    expect(owners).toEqual([
      { id: shared, owner_campaign_id: 0 },
      { id: lonely, owner_campaign_id: 1 },
      { id: unused, owner_campaign_id: 0 },
      { id: srd, owner_campaign_id: 0 },
    ]);
  });
});

describe('a campaign’s own items when the campaign changes', () => {
  it('take an older campaign’s unused own items along when its system is set', async () => {
    await t.conn.run('UPDATE campaigns SET ruleset_open = 1');
    const mine = await addItem('Lucky coin', 0, 1, 1);
    await dm.get('/dm/campaigns');
    await dm.post('/dm/campaigns/1/ruleset', { ruleset: '3.5e' });
    expect(await t.conn.one('SELECT ruleset, owner_campaign_id FROM items WHERE id = ?', [mine])).toEqual({ ruleset: '3.5e', owner_campaign_id: 1 });
  });

  it('go with a deleted campaign', async () => {
    const other = await secondCampaign();
    const mine = await addItem('Lucky coin', 0, 1, other);
    await switchTo(1);
    await dm.get('/dm/campaigns');
    await dm.post(`/dm/campaigns/${other}/delete`);
    expect(await t.conn.val('SELECT 1 FROM campaigns WHERE id = ?', [other])).toBeNull();
    expect(await t.conn.val('SELECT 1 FROM items WHERE id = ?', [mine])).toBeNull();
    expect(await t.conn.val('SELECT 1 FROM items WHERE id = ?', [rope])).toBe(1);
  });
});

describe('a bundle the campaign has repriced', () => {
  it('gives its single pieces the campaign’s share', async () => {
    const ammo = Number(await t.conn.val("SELECT id FROM categories WHERE slug = 'ammunition'"));
    const arrows = await addItem('Arrows (20)', 1, 100, 0, ammo);
    await t.conn.run('INSERT INTO campaign_items (campaign_id, item_id, price_cp) VALUES (1, ?, 2000)', [arrows]);
    await dm.get(`/dm/inventory/${bryn}`);
    await hxPost(dm, `/dm/inventory/${bryn}/give`, { item: 'Arrows (20)', quantity: '1' }, { 'HX-Target': 'tbody#inv-body' });
    const single = await t.conn.one<{ id: number; price_cp: number; owner_campaign_id: number }>("SELECT id, price_cp, owner_campaign_id FROM items WHERE name = 'Arrows'");
    // The template's piece is a twentieth of the template's price; this campaign's, of its own.
    expect(single).toMatchObject({ price_cp: 5, owner_campaign_id: 0 });
    expect(await t.conn.val('SELECT price_cp FROM campaign_items WHERE campaign_id = 1 AND item_id = ?', [single!.id])).toBe(100);
  });
});
