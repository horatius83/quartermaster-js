import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, hxPost, makeApp, setUpDm, toastsOf, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;

/** Add an item to the template (owner 0) or a campaign's own catalog. */
async function addItem(name: string, categoryId = 1, ruleset = '5e', price = 100, owner = 0): Promise<number> {
  return (
    await t.conn.run('INSERT INTO items (ruleset, owner_campaign_id, name, category_id, weight, price_cp) VALUES (?, ?, ?, ?, 1, ?)', [
      ruleset,
      owner,
      name,
      categoryId,
      price,
    ])
  ).insertId;
}

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
});

describe('the catalog page', () => {
  it('lists this system’s items in pages of 50', async () => {
    for (let i = 1; i <= 52; i++) {
      await addItem(`Item ${String(i).padStart(2, '0')}`);
    }
    await addItem('Other system thing', 1, '3.5e');
    const page = await dm.get('/dm/catalog');
    expect(page.status).toBe(200);
    expect(page.text).toContain('Showing 1–50 of 52 · page 1 of 2');
    expect(page.text).not.toContain('Other system thing');
    const second = await dm.get('/dm/catalog?page=2', { 'HX-Request': 'true', 'HX-Target': 'tbody#catalog-body' });
    expect(second.text).toMatch(/^<tbody id="catalog-body">/);
    expect(second.text).toContain('value="Item 52"');
    expect(second.text).toContain('Showing 51–52 of 52 · page 2 of 2');
    expect(second.text).toContain('<div id="catalog-pager" hx-swap-oob="true">');
  });

  it('filters by name, category and tags', async () => {
    const sword = await addItem('Longsword', 1);
    await addItem('Rope', 5);
    await t.conn.run("INSERT INTO item_tags (item_id, tag) VALUES (?, 'martial')", [sword]);
    const hx = { 'HX-Request': 'true', 'HX-Target': 'tbody#catalog-body' };
    expect((await dm.get('/dm/catalog?q=rop', hx)).text).toContain('value="Rope"');
    expect((await dm.get('/dm/catalog?q=rop', hx)).text).not.toContain('value="Longsword"');
    expect((await dm.get('/dm/catalog?cat=weapon', hx)).text).not.toContain('value="Rope"');
    const tagged = await dm.get('/dm/catalog?tag[]=martial', hx);
    expect(tagged.text).toContain('value="Longsword"');
    expect(tagged.text).not.toContain('value="Rope"');
    expect((await dm.get('/dm/catalog?q=zzz', hx)).text).toContain('No items match.');

    const page = await dm.get('/dm/catalog?tag[]=martial');
    expect(page.text).toContain('name="tag[]" value="martial" checked>');
  });

  it('keeps a ticked tag in the filter after its last item loses it', async () => {
    const res = await dm.get('/dm/catalog?tag[]=gone', { 'HX-Request': 'true', 'HX-Target': 'div#tag-filter' });
    expect(res.text).toMatch(/^<div id="tag-filter"/);
    expect(res.text).toContain('name="tag[]" value="gone" checked data-unused="1">');
  });
});

describe('adding to the catalog', () => {
  it('adds an item with its tags and redraws the table', async () => {
    await dm.get('/dm/catalog');
    const res = await hxPost(dm, '/dm/catalog', { name: 'Lantern', category_id: '5', weight: '2', price: '5 gp', description: 'Bright', tags: 'light, Light, fire' });
    expect(toastsOf(res)).toEqual([{ message: 'Added Lantern to the catalog.', kind: 'ok' }]);
    expect(JSON.parse(res.headers['hx-trigger']!)).toMatchObject({ 'qm-reset': { form: '#catalog-form' }, 'qm-tags-changed': true });
    expect(res.text).toContain('value="Lantern"');
    expect(await t.conn.one('SELECT ruleset, owner_campaign_id, category_id, weight, price_cp, description FROM items')).toEqual({
      ruleset: '5e',
      owner_campaign_id: 1,
      category_id: 5,
      weight: 2,
      price_cp: 500,
      description: 'Bright',
    });
    expect((await t.conn.all('SELECT tag FROM item_tags ORDER BY tag')).map((r) => r.tag)).toEqual(['fire', 'light']);
  });

  it('refuses a missing name, a name already there, a bad price and a long tag', async () => {
    await addItem('Lantern');
    await dm.get('/dm/catalog');
    expect(toastsOf(await hxPost(dm, '/dm/catalog', { name: '' }))[0]!.message).toBe('Give the item a name.');
    expect(toastsOf(await hxPost(dm, '/dm/catalog', { name: 'lantern' }))[0]!.message).toBe('“lantern” is already in this campaign’s catalog.');
    expect(toastsOf(await hxPost(dm, '/dm/catalog', { name: 'Torch', price: 'cheap' }))[0]!.message).toBe(
      'Write prices like “15 gp”, “5 sp” or “1 gp 5 sp”.',
    );
    expect(toastsOf(await hxPost(dm, '/dm/catalog', { name: 'Torch', tags: 'x'.repeat(60) }))[0]!.message).toMatch(/^Keep each tag to \d+ characters\./);
  });
});

describe('a catalog row', () => {
  let id: number;

  beforeEach(async () => {
    id = await addItem('Longsword', 1, '5e', 1500, 1);
    await addItem('Shortsword', 1, '5e', 100, 1);
    await dm.get('/dm/catalog');
  });

  it('saves in place', async () => {
    const res = await hxPost(dm, `/dm/catalog/${id}`, { name: 'Longsword', category_id: '1', weight: '3', price: '15 gp', description: '', tags: 'martial' });
    expect(toastsOf(res)).toEqual([{ message: 'Saved Longsword.', kind: 'ok' }]);
    expect(res.text).toMatch(new RegExp(`^<tr id="cr-${id}">`));
    expect(JSON.parse(res.headers['hx-trigger']!)['qm-tags-changed']).toBe(true);
    expect(await t.conn.val('SELECT tag FROM item_tags')).toBe('martial');
  });

  it('redraws the table when the edit takes it out of the filters', async () => {
    const res = await hxPost(dm, `/dm/catalog/${id}`, { name: 'Greatsword', category_id: '1', weight: '6', price: '50 gp', q: 'long' });
    expect(toastsOf(res)).toEqual([{ message: 'Saved Greatsword. It no longer matches the filters, so it’s hidden.', kind: 'ok' }]);
    expect(res.headers['hx-retarget']).toBe('#catalog-body');
    expect(res.text).toContain('No items match.');
  });

  it('won’t take another item’s name, or a bad price', async () => {
    expect(toastsOf(await hxPost(dm, `/dm/catalog/${id}`, { name: 'Shortsword', price: '1 gp' }))[0]!.message).toBe(
      'This campaign already has an item called “Shortsword”.',
    );
    expect(toastsOf(await hxPost(dm, `/dm/catalog/${id}`, { name: 'Longsword', price: '' }))[0]!.message).toBe('Write prices like “15 gp”, “5 sp” or “1 gp 5 sp”.');
  });

  it('is deleted unless something holds it', async () => {
    await dm.post('/dm/party', { name: 'Bryn' });
    await t.conn.run('INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (1, ?, 1, ?)', [id, '']);
    expect(toastsOf(await hxPost(dm, `/dm/catalog/${id}/delete`))[0]!.message).toBe(
      'Longsword is in a pack, a party stash, a store, a cart, an open offer to sell, loot still to hand out or the loot box, so it can’t be deleted.',
    );
    await t.conn.run('DELETE FROM inventory');
    const res = await hxPost(dm, `/dm/catalog/${id}/delete`);
    expect(toastsOf(res)).toEqual([{ message: 'Deleted Longsword.', kind: 'ok' }]);
    expect(res.text).not.toContain('value="Longsword"');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM items'))).toBe(1);
  });
});
