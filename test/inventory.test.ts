import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, hxPost, makeApp, setUpDm, toasts, toastsOf, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let bryn: number;
let sela: number;

/** The pack's rows as "qty × name (notes)". */
function stacks(page: string): string[] {
  return [...page.matchAll(/<div class="item-name">([^<]+)<\/div>\s*(?:<div class="muted small">([^<]*)<\/div>)?[\s\S]*?<output[^>]*>(\d+)<\/output>/g)].map(
    (m) => `${m[3]} × ${m[1]}${m[2] ? ` (${m[2]})` : ''}`,
  );
}

async function rowId(characterId: number, name: string): Promise<number> {
  return Number(
    await t.conn.val('SELECT inv.id FROM inventory inv JOIN items i ON i.id = inv.item_id WHERE inv.character_id = ? AND i.name = ?', [characterId, name]),
  );
}

async function give(characterId: number, form: Record<string, string>) {
  return hxPost(dm, `/dm/inventory/${characterId}/give`, form, { 'HX-Target': 'tbody#inv-body' });
}

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
  await dm.post('/dm/party', { name: 'Bryn', carry_capacity: '20' });
  await dm.post('/dm/party', { name: 'Sela' });
  bryn = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
  sela = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Sela'"));
  await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp, description) VALUES ('5e', 'Rope, hempen (50 feet)', 5, 10, 100, 'Sturdy.')");
  await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Longsword', 1, 3, 1500)");
  await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('3.5e', 'Longsword', 1, 4, 1500)");
});

describe('opening packs', () => {
  it('sends Player inventories to the first pack by name', async () => {
    expect((await dm.get('/dm/inventory')).headers.location).toBe(`/dm/inventory/${bryn}`);
  });

  it('sends an empty party to Party & logins', async () => {
    const fresh = await makeApp();
    const b = await setUpDm(fresh);
    const res = await b.get('/dm/inventory');
    expect(res.headers.location).toBe('/dm/party');
    expect(toasts((await b.follow(res)).text)).toContain('Add a character to the party first.');
  });

  it('shows the pack, the sheet and the pills for everyone in the party', async () => {
    const page = await dm.get(`/dm/inventory/${bryn}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('<title>Bryn’s pack');
    expect(page.text).toContain('<h1 class="page-title">Bryn’s Pack</h1>');
    expect(page.text).toContain('This pack is empty. Give them something above.');
    expect(page.text).toMatch(/<a class="pill" href="\/dm\/inventory\/\d+" aria-current="page">Bryn<\/a>/);
    expect(page.text).toContain('>Sela</a>');
    expect(page.text).not.toContain('Party stash');
    expect(page.text).toContain('name="coin_was" value="0"');
    expect(page.text).toContain('Total carried: <strong style="color:var(--ink)">0 lb</strong> of 20 lb');
  });

  it('can’t open another campaign’s pack', async () => {
    await dm.post('/dm/campaigns', { name: 'Second' });
    expect((await dm.get(`/dm/inventory/${bryn}`)).status).toBe(404);
  });

  it('is only for DMs', async () => {
    const anon = new Browser(t.app);
    expect((await anon.get(`/dm/inventory/${bryn}`)).headers.location).toBe('/login');
  });
});

describe('giving an item', () => {
  it('stacks a catalog item, logs it, and redraws the pack and its total', async () => {
    await dm.get(`/dm/inventory/${bryn}`);
    let res = await give(bryn, { item: 'longsword', quantity: '2', category_id: '1', weight: '0', price: '' });
    expect(toastsOf(res)).toEqual([{ message: 'Gave 2 × Longsword to Bryn.', kind: 'ok' }]);
    expect(JSON.parse(res.headers['hx-trigger']!)['qm-reset']).toEqual({ form: '#give-form' });
    expect(res.text).toMatch(/^<tbody id="inv-body">/);
    expect(res.text).toContain('<nav id="inv-filters" class="chips" aria-label="Filter by category" hx-swap-oob="true">');
    expect(res.text).toContain('<p id="carried" class="muted right" style="margin:0" hx-swap-oob="true">');
    expect(stacks(res.text)).toEqual(['2 × Longsword']);

    res = await give(bryn, { item: 'Longsword', quantity: '1' });
    expect(stacks(res.text)).toEqual(['3 × Longsword']);
    res = await give(bryn, { item: 'Longsword', quantity: '1', notes: '+1' });
    expect(stacks(res.text)).toEqual(['3 × Longsword', '1 × Longsword (+1)']);
    expect(res.text).toContain('12 lb'); // 3 × 3 lb for the first stack

    // It used this campaign's system's Longsword, not the 3.5e one.
    expect(await t.conn.val('SELECT DISTINCT i.ruleset FROM inventory inv JOIN items i ON i.id = inv.item_id')).toBe('5e');
    expect(await t.conn.all("SELECT action, item_name, quantity, notes FROM inventory_log WHERE action = 'give' ORDER BY id")).toEqual([
      { action: 'give', item_name: 'Longsword', quantity: 2, notes: '' },
      { action: 'give', item_name: 'Longsword', quantity: 1, notes: '' },
      { action: 'give', item_name: 'Longsword', quantity: 1, notes: '+1' },
    ]);
  });

  it('adds an item the catalog doesn’t have, with what was typed', async () => {
    await dm.get(`/dm/inventory/${bryn}`);
    const res = await give(bryn, { item: 'Moonstone', quantity: '0', category_id: '8', weight: '0.5', price: '2 gp 5 sp' });
    expect(stacks(res.text)).toEqual(['1 × Moonstone']);
    expect(await t.conn.one("SELECT ruleset, category_id, weight, price_cp FROM items WHERE name = 'Moonstone'")).toEqual({
      ruleset: '5e',
      category_id: 8,
      weight: 0.5,
      price_cp: 250,
    });
  });

  it('won’t give a service, from the catalog or typed in new', async () => {
    const service = Number(await t.conn.val("SELECT id FROM categories WHERE slug = 'service'"));
    await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Hot bath', ?, 0, 50)", [service]);
    await dm.get(`/dm/inventory/${bryn}`);
    let res = await give(bryn, { item: 'hot bath', quantity: '1', category_id: '1' });
    expect(toastsOf(res)).toEqual([{ message: 'Hot bath is a service, which can’t be put in a pack or the stash. Stock it in a store instead.', kind: 'error' }]);
    res = await give(bryn, { item: 'Ferry ride', quantity: '1', category_id: String(service) });
    expect(toastsOf(res)[0]!.message).toBe('Ferry ride is a service, which can’t be put in a pack or the stash. Stock it in a store instead.');
    expect(Number(await t.conn.val("SELECT COUNT(*) FROM items WHERE name = 'Ferry ride'"))).toBe(0);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM inventory'))).toBe(0);
  });

  it('marks the pack encumbered past its capacity', async () => {
    await dm.get(`/dm/inventory/${bryn}`);
    const res = await give(bryn, { item: 'Rope, hempen (50 feet)', quantity: '3' });
    expect(res.text).toContain('Total carried: <strong style="color:var(--ink)">30 lb</strong> of 20 lb');
    expect(res.text).toContain('Encumbered');
    expect(res.text).toContain('<summary>About the Rope, hempen (50 feet)</summary>');
  });

  it('needs an item name', async () => {
    await dm.get(`/dm/inventory/${bryn}`);
    const res = await give(bryn, { item: '  ' });
    expect(res.headers['hx-reswap']).toBe('none');
    expect(toastsOf(res)).toEqual([{ message: 'Type the name of the item to give.', kind: 'error' }]);
  });
});

describe('filtering by category', () => {
  beforeEach(async () => {
    await dm.get(`/dm/inventory/${bryn}`);
    await give(bryn, { item: 'Longsword' });
    await give(bryn, { item: 'Rope, hempen (50 feet)' });
  });

  it('draws the whole page filtered', async () => {
    const page = await dm.get(`/dm/inventory/${bryn}?cat=weapon`);
    expect(stacks(page.text)).toEqual(['1 × Longsword']);
    expect(page.text).toContain(`href="/dm/inventory/${bryn}?cat=weapon" hx-get="/dm/inventory/${bryn}?cat=weapon" hx-target="#inv-body" hx-swap="outerHTML" hx-push-url="true" aria-current="true">Weapon</a>`);
  });

  it('answers a chip with just the rows and the chips', async () => {
    const res = await dm.get(`/dm/inventory/${bryn}?cat=tool`, { 'HX-Request': 'true', 'HX-Target': 'tbody#inv-body' });
    expect(res.text).not.toContain('<html');
    expect(res.text).toContain('Nothing of that kind in this pack.');
    expect(res.text).toContain('hx-swap-oob="true"');
  });
});

describe('a pack’s rows', () => {
  let rope: number;

  beforeEach(async () => {
    await dm.get(`/dm/inventory/${bryn}`);
    await give(bryn, { item: 'Rope, hempen (50 feet)', quantity: '2' });
    rope = await rowId(bryn, 'Rope, hempen (50 feet)');
  });

  it('steps a stack up and down, folding the clicks into one log entry, and drops it at zero', async () => {
    let res = await hxPost(dm, `/dm/inv/${rope}/qty`, { delta: '1' });
    expect(res.text).toMatch(new RegExp(`^<tr id="inv-row-${rope}">`));
    expect(res.text).toContain('<output data-count="3">3</output>');
    expect(res.text).toContain('of 20 lb');
    await hxPost(dm, `/dm/inv/${rope}/qty`, { delta: '1' });
    expect(await t.conn.all("SELECT quantity FROM inventory_log WHERE action = 'adjust'")).toEqual([{ quantity: 2 }]);

    res = await hxPost(dm, `/dm/inv/${rope}/qty`, { delta: '-3' });
    expect(res.text).toContain('<output data-count="1">1</output>');
    // More than there are empties the stack, and the history says how many went.
    res = await hxPost(dm, `/dm/inv/${rope}/qty`, { delta: '-9' });
    expect(res.text).toMatch(/^<p id="carried"/);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM inventory'))).toBe(0);
    expect(await t.conn.all("SELECT quantity FROM inventory_log WHERE action = 'adjust' ORDER BY id")).toEqual([{ quantity: 2 }, { quantity: -4 }]);

    res = await hxPost(dm, `/dm/inv/${rope}/qty`, { delta: '1' });
    expect(toastsOf(res)).toEqual([{ message: 'That item is no longer in the pack.', kind: 'error' }]);
  });

  it('refuses a change that isn’t a whole number', async () => {
    for (const delta of ['', '0', '1.5', 'x', '1001', '-1001']) {
      expect(toastsOf(await hxPost(dm, `/dm/inv/${rope}/qty`, { delta }))).toEqual([{ message: 'Change the count by a whole number.', kind: 'error' }]);
    }
    expect(Number(await t.conn.val('SELECT quantity FROM inventory WHERE id = ?', [rope]))).toBe(2);
  });

  it('removes a whole stack', async () => {
    const res = await hxPost(dm, `/dm/inv/${rope}/delete`);
    expect(toastsOf(res)).toEqual([{ message: 'Removed Rope, hempen (50 feet).', kind: 'ok' }]);
    expect(res.text).toContain('0 lb');
    expect(await t.conn.one("SELECT quantity FROM inventory_log WHERE action = 'remove'")).toEqual({ quantity: -2 });
  });

  it('moves a stack to another pack, stacking it there, and logs both sides', async () => {
    await give(sela, { item: 'Rope, hempen (50 feet)', quantity: '1' });
    const res = await hxPost(dm, `/dm/inv/${rope}/move`, { to: String(sela) });
    expect(toastsOf(res)).toEqual([{ message: 'Moved 2 × Rope, hempen (50 feet) to Sela.', kind: 'ok' }]);
    expect(await t.conn.all('SELECT character_id, quantity FROM inventory')).toEqual([{ character_id: sela, quantity: 3 }]);
    expect(await t.conn.all("SELECT character_name, action, quantity, detail FROM inventory_log WHERE action LIKE 'move%' ORDER BY id")).toEqual([
      { character_name: 'Bryn', action: 'move_out', quantity: -2, detail: 'To Sela' },
      { character_name: 'Sela', action: 'move_in', quantity: 2, detail: 'From Bryn' },
    ]);
  });

  it('refuses a move to nobody, to the same pack, or to the stash while there’s none', async () => {
    for (const [to, message] of [
      ['999', 'Pick who should receive it.'],
      [String(bryn), 'Bryn already has it.'],
      ['party', 'This campaign no longer shares a party stash. Reload the page.'],
    ] as const) {
      const res = await hxPost(dm, `/dm/inv/${rope}/move`, { to });
      expect(toastsOf(res)).toEqual([{ message, kind: 'error' }]);
    }
    expect(Number(await t.conn.val('SELECT quantity FROM inventory'))).toBe(2);
  });

  it('leaves what is on offer to sell, to another pack or the party stash', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1');
    await t.conn.run("INSERT INTO sales (character_id, item_id, notes, quantity, asking_cp, status, created_at) VALUES (?, 1, '', 1, 100, 'pending', '2026-01-01')", [bryn]);
    let res = await hxPost(dm, `/dm/inv/${rope}/move`, { to: String(sela) });
    expect(toastsOf(res)).toEqual([{ message: 'Moved 1 × Rope, hempen (50 feet) to Sela.', kind: 'ok' }]);
    res = await hxPost(dm, `/dm/inv/${rope}/move`, { to: 'party' });
    expect(toastsOf(res)).toEqual([{ message: 'All of those are on offer to sell.', kind: 'error' }]);
    expect(await t.conn.all('SELECT character_id, quantity FROM inventory ORDER BY character_id')).toEqual([
      { character_id: bryn, quantity: 1 },
      { character_id: sela, quantity: 1 },
    ]);
  });

  it('moves a stack to the party stash while the campaign shares one', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1');
    const page = await dm.get(`/dm/inventory/${bryn}`);
    expect(page.text).toContain('<option value="party">Party stash</option>');
    expect(page.text).toContain('>Party stash</a>');
    const res = await hxPost(dm, `/dm/inv/${rope}/move`, { to: 'party' });
    expect(toastsOf(res)).toEqual([{ message: 'Moved 2 × Rope, hempen (50 feet) to the party stash.', kind: 'ok' }]);
    expect(await t.conn.all('SELECT campaign_id, quantity FROM party_items')).toEqual([{ campaign_id: 1, quantity: 2 }]);
    expect(await t.conn.one("SELECT character_id, party, detail FROM inventory_log WHERE action = 'move_in'")).toEqual({
      character_id: null,
      party: 1,
      detail: 'From Bryn',
    });
  });

  it('won’t touch another campaign’s stacks', async () => {
    await dm.post('/dm/campaigns', { name: 'Second' });
    const res = await hxPost(dm, `/dm/inv/${rope}/delete`);
    expect(toastsOf(res)).toEqual([{ message: 'That item is no longer in the pack.', kind: 'error' }]);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM inventory'))).toBe(1);
  });
});

describe('the character sheet', () => {
  beforeEach(async () => {
    await dm.get(`/dm/inventory/${bryn}`);
  });

  it('saves coin, class and capacity, applying only the change to the coin', async () => {
    // Coin spent elsewhere after the sheet was drawn isn't overwritten: the sheet showed 0, the DM typed 12 gp 3 sp.
    await t.conn.run('UPDATE characters SET coin_cp = 50 WHERE id = ?', [bryn]);
    const res = await hxPost(dm, `/dm/inventory/${bryn}/sheet`, { coin_was: '0', gp: '12', sp: '3', cp: '0', class_label: 'Rogue 3', carry_capacity: '90' });
    expect(toastsOf(res)).toEqual([{ message: 'Saved Bryn’s purse: 12 gp 8 sp.', kind: 'ok' }]);
    expect(res.text).toMatch(/^<form id="sheet"/);
    expect(res.text).toContain('name="coin_was" value="1280"');
    expect(res.text).toContain('of 90 lb');
    expect(await t.conn.one('SELECT coin_cp, class_label, carry_capacity FROM characters WHERE id = ?', [bryn])).toEqual({
      coin_cp: 1280,
      class_label: 'Rogue 3',
      carry_capacity: 90,
    });
    expect(await t.conn.val("SELECT coin_cp FROM inventory_log WHERE action = 'coin'")).toBe(1230);
  });

  it('leaves the coin alone while the party shares a purse', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1');
    await t.conn.run('UPDATE characters SET coin_cp = 5 WHERE id = ?', [bryn]);
    const res = await hxPost(dm, `/dm/inventory/${bryn}/sheet`, { coin_was: '0', gp: '99', sp: '0', cp: '0', class_label: 'Bard', carry_capacity: '40' });
    expect(toastsOf(res)).toEqual([{ message: 'Saved Bryn’s sheet.', kind: 'ok' }]);
    expect(res.text).toContain('Their coin is in the');
    expect(await t.conn.one('SELECT coin_cp, class_label FROM characters WHERE id = ?', [bryn])).toEqual({ coin_cp: 5, class_label: 'Bard' });
  });
});

describe('catalog suggestions on the give form', () => {
  beforeEach(async () => {
    await dm.get(`/dm/inventory/${bryn}`);
  });

  it('suggests this system’s items whose names contain what was typed', async () => {
    const res = await dm.get('/dm/catalog/suggest?item=sword');
    expect(res.text).toBe(
      '<li role="option" class="suggest-opt" aria-selected="false" data-value="Longsword" data-category-id="1"><span class="suggest-name">Longsword</span><span class="suggest-meta">Weapon · 15 gp · 3 lb</span></li>',
    );
    expect((await dm.get('/dm/catalog/suggest?item=')).text).toBe('');
    expect((await dm.get('/dm/catalog/suggest?item=%25')).text).toBe(''); // % is literal, not a wildcard
  });

  it('browses a category A–Z, in batches', async () => {
    let res = await dm.get('/dm/catalog/suggest?browse=1&category_id=5');
    expect(res.text).toContain('<li class="suggest-head" role="presentation">Adventuring Gear, A–Z <span class="suggest-hint">');
    expect(res.text).toContain('data-value="Rope, hempen (50 feet)"');
    expect(res.text).not.toContain('suggest-more');
    res = await dm.get('/dm/catalog/suggest?browse=1&category_id=6');
    expect(res.text).toContain('No Tool items in the catalog yet.');
    expect((await dm.get('/dm/catalog/suggest?browse=1&category_id=99')).text).toBe('');
  });

  it('offers “Show more…” past a batch', async () => {
    for (let i = 0; i < 301; i++) {
      await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', ?, 6, 1, 1)", [`Tool ${String(i).padStart(3, '0')}`]);
    }
    let res = await dm.get('/dm/catalog/suggest?browse=1&category_id=6');
    expect(res.text.match(/data-value=/g)).toHaveLength(300);
    expect(res.text).toContain('data-more="300" aria-label="Show more Tool items">Show more…</li>');
    res = await dm.get('/dm/catalog/suggest?browse=1&category_id=6&offset=300');
    expect(res.text).not.toContain('suggest-head');
    expect(res.text.match(/data-value=/g)).toHaveLength(1);
  });

  it('shows what the catalog says about the item, for the form to fill in', async () => {
    let res = await dm.get('/dm/catalog/details?item=rope%2C%20hempen%20(50%20feet)&for=give-item');
    expect(res.text).toContain('<textarea id="give-item-description" rows="3" readonly placeholder="The catalog has no description of Rope, hempen (50 feet)." data-found="1" data-name="Rope, hempen (50 feet)" data-price="1 gp" data-weight="10" data-category-id="5">Sturdy.</textarea>');
    res = await dm.get('/dm/catalog/details?item=Moonstone&for=give-item');
    expect(res.text).toContain('placeholder="Not in the catalog yet. Adding it puts it in this campaign’s catalog too, with this category, weight and value." data-found="0"');
    res = await dm.get('/dm/catalog/details?item=&for=%3Cscript%3E');
    expect(res.text).toContain('id="script-description"');
    expect(res.text).toContain('placeholder="Pick an item to read its description."');
  });
});
