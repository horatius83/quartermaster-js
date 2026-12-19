import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, makeApp, setUpDm, toasts, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let bryn: number;

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
  await dm.post('/dm/party', { name: 'Bryn', username: 'bryn', password: 'adventure' });
  bryn = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
  await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Longsword', 1, 3, 1500)");
  await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Potion of Healing', 4, 0.5, 5000)");
  await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Inn stay', 9, 0, 50)");
  await dm.get(`/dm/inventory/${bryn}`);
});

/** Bryn's pack as "qty × name (notes)", A–Z, then by notes: databases differ on the order of ties. */
async function pack(): Promise<string[]> {
  const rows = await t.conn.all<{ quantity: number; name: string; notes: string }>(
    'SELECT inv.quantity, i.name, inv.notes FROM inventory inv JOIN items i ON i.id = inv.item_id WHERE inv.character_id = ? ORDER BY i.name, inv.notes',
    [bryn],
  );
  return rows.map((r) => `${r.quantity} × ${r.name}${r.notes ? ` (${r.notes})` : ''}`);
}

/** The review page's rows as posted back: rows[n][field]. */
function rowsForm(rows: Record<string, string>[], action = 'add'): Record<string, string> {
  const form: Record<string, string> = { action };
  rows.forEach((r, i) => {
    for (const [k, v] of Object.entries({ include: '1', line: String(i + 2), csv_name: r.item ?? '', quantity: '1', notes: '', category_id: '5', weight: '', price: '', was_found: '0', ...r })) {
      form[`rows[${i}][${k}]`] = v;
    }
  });
  return form;
}

describe('importing a CSV file into a pack', () => {
  it('has a form on the pack’s page', async () => {
    const page = await dm.get(`/dm/inventory/${bryn}`);
    expect(page.text).toContain(`action="/dm/inventory/${bryn}/import"`);
    expect(page.text).toContain('data-csv-into="import-csv"');
  });

  it('matches each line to the catalog, and offers close matches for the rest', async () => {
    const page = await dm.post(`/dm/inventory/${bryn}/import`, { csv: 'Item,Qty,Notes\nlongsword,2,+1\nHealing potions,3,\nBag of Marbles,1,' });
    expect(page.status).toBe(200);
    expect(page.text).toContain('Import into Bryn’s Pack');
    expect(page.text).toContain('3 lines in the file.');
    expect(page.text).toContain('2 aren’t in the catalog.');
    expect(page.text).toContain('name="rows[0][item]"');
    expect(page.text).toMatch(/In the catalog<\/span>\s*<div class="muted small import-status">Weapon · 15 gp · 3 lb/);
    expect(page.text).toContain('data-use-item="Potion of Healing"');
    // Nothing goes in until the DM says so.
    expect(await pack()).toEqual([]);
  });

  it('sends a file it can’t read back to the pack', async () => {
    const res = await dm.post(`/dm/inventory/${bryn}/import`, { csv: 'Item,Qty\n' });
    expect(res.headers.location).toBe(`/dm/inventory/${bryn}`);
    expect(toasts((await dm.follow(res)).text)).toEqual(['No items in that file. Each line needs an item’s name.']);
  });

  it('adds the ticked lines, using catalog items and adding new ones to the catalog', async () => {
    const res = await dm.post(
      `/dm/inventory/${bryn}/import/confirm`,
      rowsForm([
        { item: 'Longsword', quantity: '2', notes: '+1', was_found: '1' },
        { item: 'Potion of Healing', csv_name: 'Healing potions', quantity: '3' },
        { item: 'Bag of Marbles', quantity: '1', category_id: '5', weight: '2', price: '1 sp' },
        { item: 'Torch', include: '0' },
      ]),
    );
    expect(res.headers.location).toBe(`/dm/inventory/${bryn}`);
    expect(toasts((await dm.follow(res)).text)).toEqual(['Added 6 items (3 lines) to Bryn’s pack. 1 is new in the catalog.']);
    expect(await pack()).toEqual(['1 × Bag of Marbles', '2 × Longsword (+1)', '3 × Potion of Healing']);
    expect(await t.conn.one("SELECT category_id, weight, price_cp FROM items WHERE name = 'Bag of Marbles'")).toMatchObject({ category_id: 5, weight: 2, price_cp: 10 });
    expect(await t.conn.val("SELECT COUNT(*) FROM items WHERE name = 'Torch'")).toBe(0);
    expect(await t.conn.val("SELECT COUNT(*) FROM inventory_log WHERE character_id = ? AND action = 'give' AND detail = 'From a CSV file'", [bryn])).toBe(3);
  });

  it('shows the page again, adding nothing, while a line has a problem', async () => {
    const page = await dm.post(
      `/dm/inventory/${bryn}/import/confirm`,
      rowsForm([
        { item: 'Longsword', quantity: 'two' },
        { item: 'Inn stay' },
        { item: 'Mystery', price: 'cheap' },
      ]),
    );
    expect(page.status).toBe(200);
    expect(toasts(page.text)).toEqual(['Some items need another look before they can go in the pack.']);
    expect(page.text).toContain('Make the quantity a whole number');
    expect(page.text).toContain('Inn stay is a service');
    expect(page.text).toContain('Write the value like');
    expect(await pack()).toEqual([]);
  });

  it('flags a line renamed away from the catalog, so its details get checked', async () => {
    const page = await dm.post(`/dm/inventory/${bryn}/import/confirm`, rowsForm([{ item: 'Longsord', was_found: '1' }]));
    expect(page.text).toContain('That name isn’t in the catalog, so it will be added to it.');
    expect(await pack()).toEqual([]);
  });

  it('looks the names up again without adding anything', async () => {
    const page = await dm.post(`/dm/inventory/${bryn}/import/confirm`, rowsForm([{ item: 'Potion of Healing', csv_name: 'Healing potions' }], 'check'));
    expect(page.text).toContain('Every item is in the catalog.');
    expect(page.text).toContain('The file says “Healing potions”.');
    expect(toasts(page.text)).toEqual([]);
    expect(await pack()).toEqual([]);
  });

  it('uses this campaign’s catalog: its own values and items, and not another campaign’s', async () => {
    const sword = Number(await t.conn.val("SELECT id FROM items WHERE name = 'Longsword'"));
    await t.conn.run('INSERT INTO campaign_items (campaign_id, item_id, price_cp) VALUES (1, ?, 2000)', [sword]);
    await dm.post(`/dm/inventory/${bryn}/import/confirm`, rowsForm([{ item: 'Moon Lantern' }, { item: 'moon lantern', notes: 'lit' }]));
    expect(await t.conn.val("SELECT owner_campaign_id FROM items WHERE name = 'Moon Lantern'")).toBe(1);
    expect(await pack()).toEqual(['1 × Moon Lantern', '1 × Moon Lantern (lit)']);
    expect((await dm.post(`/dm/inventory/${bryn}/import`, { csv: 'Item\nLongsword' })).text).toContain('Weapon · 20 gp · 3 lb');

    await dm.post('/dm/campaigns', { name: 'Second' });
    await dm.post('/dm/party', { name: 'Odo' });
    const odo = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Odo'"));
    const page = await dm.post(`/dm/inventory/${odo}/import`, { csv: 'Item\nMoon Lantern\nLong sword' });
    expect(page.text).toContain('2 aren’t in the catalog.');
    expect(page.text).not.toContain('data-use-item="Moon Lantern"');
    expect(page.text).toMatch(/title="Weapon · 15 gp · 3 lb">Longsword</);
  });

  it('matches a name with either apostrophe, and adds one new item for both', async () => {
    await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Thieves’ tools', 5, 1, 2500)");
    const page = await dm.post(`/dm/inventory/${bryn}/import`, { csv: "Item\nThieves' tools" });
    expect(page.text).toContain('Every item is in the catalog.');
    await dm.post(`/dm/inventory/${bryn}/import/confirm`, rowsForm([{ item: "Thieves' tools" }, { item: 'Smith’s hammer' }, { item: "Smith's hammer" }]));
    expect(await pack()).toEqual(['2 × Smith’s hammer', '1 × Thieves’ tools']);
    expect(Number(await t.conn.val("SELECT COUNT(*) FROM items WHERE name LIKE 'Thieves%' OR name LIKE 'Smith%'"))).toBe(2);
  });

  it('adds an import once, however often it’s sent', async () => {
    const page = await dm.post(`/dm/inventory/${bryn}/import`, { csv: 'Item\nLongsword' });
    const import_id = /name="import_id" value="(\w+)"/.exec(page.text)![1]!;
    const form = { ...rowsForm([{ item: 'Longsword' }]), import_id };
    expect(toasts((await dm.follow(await dm.post(`/dm/inventory/${bryn}/import/confirm`, form))).text)).toEqual(['Added 1 item (1 line) to Bryn’s pack.']);
    const again = await dm.post(`/dm/inventory/${bryn}/import/confirm`, form);
    expect(toasts((await dm.follow(again)).text)).toEqual(['That import has already been added.']);
    expect(await pack()).toEqual(['1 × Longsword']);
    // The same file read again is another import.
    const next = await dm.post(`/dm/inventory/${bryn}/import`, { csv: 'Item\nLongsword' });
    expect(next.text).not.toContain(import_id);
  });

  it('won’t add a name or notes that are too long, and keeps them to shorten', async () => {
    const page = await dm.post(`/dm/inventory/${bryn}/import/confirm`, rowsForm([{ item: 'Longsword', notes: 'x'.repeat(256) }, { item: 'n'.repeat(151) }]));
    expect(page.text).toContain('x'.repeat(256));
    expect(page.text).toContain('n'.repeat(151));
    expect(page.text).toContain('Keep the notes to 255 characters.');
    expect(page.text).toContain('Keep the name to 150 characters.');
    expect(await pack()).toEqual([]);
  });

  it('refuses a file whose review page would be too much to send back', async () => {
    const csv = 'Item,Notes\n' + Array.from({ length: 500 }, (_, i) => `${'ж'.repeat(30)}${i},${'ж'.repeat(210)}`).join('\n');
    const res = await dm.post(`/dm/inventory/${bryn}/import`, { csv });
    expect(res.headers.location).toBe(`/dm/inventory/${bryn}`);
    expect(toasts((await dm.follow(res)).text)).toEqual(['That file has too much text for one import. Split it into smaller files.']);
  });

  it('searches the catalog from a line’s item field', async () => {
    const res = await dm.get('/dm/catalog/suggest?rows%5B3%5D%5Bitem%5D=potion');
    expect(res.text).toContain('data-value="Potion of Healing"');
  });

  it('is only for DMs', async () => {
    const player = new Browser(t.app);
    await player.post('/login', { username: 'bryn', password: 'adventure' });
    const res = await player.post(`/dm/inventory/${bryn}/import`, { csv: 'Longsword' });
    expect(res.status).not.toBe(200);
    expect(await pack()).toEqual([]);
  });
});

describe('exporting My pack', () => {
  it('downloads the pack as CSV, which imports back as it was', async () => {
    const sword = Number(await t.conn.val("SELECT id FROM items WHERE name = 'Longsword'"));
    await t.conn.run("INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (?, ?, 2, '+1, \"Dawnbringer\"')", [bryn, sword]);
    const player = new Browser(t.app);
    await player.post('/login', { username: 'bryn', password: 'adventure' });
    expect((await player.get('/pack')).text).toContain('href="/pack/csv" download');

    const res = await player.get('/pack/csv');
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="bryn-pack.csv"');
    expect(res.text).toBe('﻿Item,Quantity,Category,Weight each (lb),Value each,Notes\r\nLongsword,2,Weapon,3,15 gp,"\'+1, ""Dawnbringer"""\r\n');

    const page = await dm.post(`/dm/inventory/${bryn}/import`, { csv: res.text });
    expect(page.text).toContain('Every item is in the catalog.');
    expect(page.text).toContain('value="+1, &quot;Dawnbringer&quot;"');
  });

  it('is only for players', async () => {
    expect((await dm.get('/pack/csv')).headers.location).toBe('/');
  });
});
