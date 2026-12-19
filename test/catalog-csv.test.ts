import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, makeApp, setUpDm, toasts, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Longsword', 1, 3, 1500)");
  await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Thieves’ tools', 5, 1, 2500)");
  await dm.get('/dm/catalog');
});

/** Read a file into the review page. */
const read = (csv: string) => dm.post('/dm/catalog/import', { csv });

/** Answer the review page with these lines, as it posts them: rows[n][field]. */
function add(...rows: Record<string, string>[]) {
  const form: Record<string, string> = {};
  rows.forEach((r, i) => {
    for (const [k, v] of Object.entries({ include: '1', line: String(i + 2), name: '', category_id: '5', csv_category: '', weight: '', price: '', description: '', tags: '', ...r })) {
      form[`rows[${i}][${k}]`] = v;
    }
  });
  return dm.post('/dm/catalog/import/confirm', form);
}

/** The names of the campaign's own items, A–Z. */
const ownItems = async () =>
  (await t.conn.all<{ name: string }>('SELECT name FROM items WHERE owner_campaign_id = 1 ORDER BY name')).map((r) => r.name);

/** Whether the line named is ticked on the review page. */
const ticked = (page: string, name: string) => new RegExp(`aria-label="Add line \\d+: ${name}" checked`).test(page);

describe('reading a CSV file of items', () => {
  it('has a form on the catalog page', async () => {
    const page = await dm.get('/dm/catalog');
    expect(page.text).toContain('action="/dm/catalog/import"');
    expect(page.text).toContain('data-csv-into="import-csv"');
  });

  it('shows the items to check, adding nothing', async () => {
    const page = await read('Price,Name,Type,Rarity,Tags,Weight,Desc\n15 gp,Moon Lantern,Consumables,Rare,"Light, magic",2 lbs,"Glows, faintly"\n,Chalk,,,,,');
    expect(page.status).toBe(200);
    expect(page.text).toContain('2 lines in the file.');
    expect(page.text).toContain('Columns not used: Rarity.');
    expect(page.text).toContain('name="rows[0][name]" value="Moon Lantern"');
    expect(page.text).toContain('>Glows, faintly</textarea>');
    expect(page.text).toContain('value="Light, magic"');
    expect(page.text).toMatch(/aria-label="Category of Moon Lantern">\s*<option[^]*?<option value="4" selected>/);
    // No category given: Adventuring Gear.
    expect(page.text).toMatch(/aria-label="Category of Chalk">\s*<option[^]*?<option value="5" selected>/);
    expect(page.text).not.toContain('import-problems');
    expect(ticked(page.text, 'Moon Lantern') && ticked(page.text, 'Chalk')).toBe(true);
    expect(await ownItems()).toEqual([]);
  });

  it('takes the columns in order when there’s no header row', async () => {
    const page = await read('Chalk,Service,0.5,1 cp,White,writing');
    expect(page.text).toContain('value="0.5"');
    expect(page.text).toContain('value="1 cp"');
    expect(page.text).toContain('<option value="9" selected>');
  });

  it('unticks names the catalog has, in any case and with either apostrophe, and names repeated in the file', async () => {
    const page = await read("Name\nLONGSWORD\nThieves' tools\nChalk\nchalk");
    expect(page.text).toContain('2 are already in the catalog');
    expect(page.text.match(/Already in the catalog/g)).toHaveLength(2);
    expect(page.text).toContain('Line 4 has this name too, so this one is unticked.');
    expect(['LONGSWORD', "Thieves' tools", 'Chalk', 'chalk'].map((n) => ticked(page.text, n.replace("'", '&#0?39;')))).toEqual([false, false, true, false]);
  });

  it('keeps what can’t be used in its field, saying what’s wrong', async () => {
    const page = await read(`Name,Category,Weight,Price,Tags\nChalk,Stationery,heavy,cheap,${'x'.repeat(31)}`);
    expect(page.text).toContain('There’s no “Stationery” category. Choose one.');
    expect(page.text).toContain('<option value="" selected>Choose one…</option>');
    expect(page.text).toContain('Make the weight a number of pounds');
    expect(page.text).toContain('value="heavy"');
    expect(page.text).toContain('Write the price like');
    expect(page.text).toContain('value="cheap"');
    expect(page.text).toContain('Keep each tag to 30 characters.');
  });

  it('sends a file it can’t read back to the catalog', async () => {
    for (const [csv, message] of [
      ['Name,Price\n', 'No items in that file. Each line needs an item’s name.'],
      [Array.from({ length: 501 }, (_, i) => `Item ${i}`).join('\n'), 'That file has more than 500 items. Split it into smaller files.'],
      [`Name,Description\nChalk,${'é'.repeat(130_000)}`, 'That file has too much text for one import. Split it into smaller files.'],
    ] as const) {
      const res = await read(csv);
      expect(res.headers.location).toBe('/dm/catalog');
      expect(toasts((await dm.follow(res)).text)).toEqual([message]);
    }
  });
});

describe('adding the items read', () => {
  it('adds the ticked lines to this campaign’s catalog', async () => {
    const res = await add(
      { name: 'Moon  Lantern', category_id: '4', weight: '2.5 lb', price: '1 gp 5 sp', description: 'Glows.\r\nFaintly.', tags: 'Magic, light,magic' },
      { name: 'Chalk' },
      { name: 'Torch', include: '0', price: 'cheap' },
      { name: 'Longsword', include: '0' },
    );
    expect(res.headers.location).toBe('/dm/catalog');
    expect(toasts((await dm.follow(res)).text)).toEqual(['Added 2 items to the catalog.']);
    expect(await ownItems()).toEqual(['Chalk', 'Moon Lantern']);
    const lantern = await t.conn.one("SELECT id, ruleset, category_id, weight, price_cp, description FROM items WHERE name = 'Moon Lantern'");
    expect({ ...lantern, weight: Number(lantern!.weight) }).toMatchObject({ ruleset: '5e', category_id: 4, weight: 2.5, price_cp: 150, description: 'Glows.\nFaintly.' });
    const tags = await t.conn.all<{ tag: string }>('SELECT tag FROM item_tags WHERE item_id = ? ORDER BY tag', [Number(lantern!.id)]);
    expect(tags.map((r) => r.tag)).toEqual(['light', 'magic']);
    expect(Number(await t.conn.val("SELECT price_cp FROM items WHERE name = 'Longsword'"))).toBe(1500);
  });

  it('adds nothing while a ticked line has a problem, and keeps what was typed', async () => {
    const page = await add(
      { name: 'Moon Lantern' },
      { name: 'Longsword', price: '1 gp' },
      { name: 'moon lantern' },
      { name: '', description: 'Nameless' },
      { name: 'Rod', csv_category: 'Rods', category_id: '' },
      { name: 'Anvil', weight: '1000000', price: '99999999 gp' },
      { name: 'Scroll', description: 'x'.repeat(1001) },
    );
    expect(page.status).toBe(200);
    expect(toasts(page.text)).toEqual(['Some items need another look before they can be added. Nothing has been added yet.']);
    expect(page.text).toContain('The catalog already has an item with this name.');
    expect(page.text).toContain('Line 2 has this name too. Change one, or untick it.');
    expect(page.text).toContain('Give the item a name');
    expect(page.text).toContain('>Nameless</textarea>');
    expect(page.text).toContain('There’s no “Rods” category. Choose one.');
    expect(page.text).toContain('Make the weight a number of pounds');
    expect(page.text).toContain('Write the price like');
    expect(page.text).toContain('Keep the description to 1,000 characters.');
    expect(await ownItems()).toEqual([]);
  });

  it('adds nothing when the database finds a name taken partway through', async () => {
    // MySQL and MariaDB compare names without their accents, so there the second of these is the first again.
    const res = await add({ name: 'Epee' }, { name: 'Épée' });
    if (res.status === 303) {
      expect(await ownItems()).toHaveLength(2);
    } else {
      expect(res.text).toContain('The catalog already has an item with this name.');
      expect(await ownItems()).toEqual([]);
    }
  });

  it('checks an import carried on with, adding nothing', async () => {
    const form = { action: 'check', 'rows[0][name]': 'Chalk', 'rows[0][include]': '1', 'rows[0][category_id]': '5', 'rows[0][price]': 'cheap' };
    const page = await dm.post('/dm/catalog/import/confirm', form);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Write the price like');
    expect(toasts(page.text)).toEqual([]);
    expect(await ownItems()).toEqual([]);
  });

  it('asks for at least one tick', async () => {
    const page = await add({ name: 'Chalk', include: '0' });
    expect(toasts(page.text)).toEqual(['Tick at least one item to add.']);
    expect(page.text).toContain('value="Chalk"');
    expect(await ownItems()).toEqual([]);
  });

  it('takes a full file of 500 items, through both pages', async () => {
    const names = Array.from({ length: 500 }, (_, i) => `Item ${i}`);
    const page = await read('Name,Description\n' + names.map((n) => `${n},${'Words and more. '.repeat(50)}`).join('\n'));
    expect(page.text).toContain('500 lines in the file.');
    const res = await add(...names.map((name) => ({ name, description: 'Words and more. '.repeat(50), weight: '1', price: '1 gp' })));
    expect(res.status).toBe(303);
    expect(await ownItems()).toHaveLength(500);
  }, 30_000);

  it('leaves other campaigns’ catalogs alone', async () => {
    await add({ name: 'Moon Lantern' });
    await dm.post('/dm/campaigns', { name: 'Second' });
    const page = await read('Name\nMoon Lantern');
    expect(page.text).not.toContain('Already in the catalog');
    expect((await add({ name: 'Moon Lantern', price: '9 gp' })).status).toBe(303);
    const prices = await t.conn.all<{ price_cp: number }>("SELECT price_cp FROM items WHERE name = 'Moon Lantern' ORDER BY owner_campaign_id");
    expect(prices.map((r) => Number(r.price_cp))).toEqual([0, 900]);
  });
});
