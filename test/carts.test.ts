import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, hxPost, makeApp, setUpDm, toastsOf, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let bryn: number;
let store: number;
let cart: number;
let swordLine: number;
let ropeLine: number;

async function signature(): Promise<string> {
  const page = await dm.get('/dm/carts');
  return JSON.parse(/hx-vals='([^']*)'/.exec(page.text)![1]!.replaceAll('&quot;', '"')).seen;
}

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
  await dm.post('/dm/party', { name: 'Bryn' });
  bryn = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
  await t.conn.run('UPDATE characters SET coin_cp = 5000 WHERE id = ?', [bryn]);
  store = (await t.conn.run("INSERT INTO stores (campaign_id, name, kind, is_open, created_at) VALUES (1, 'The Rusty Anvil', 'Smithy', 1, '2026-01-01 00:00:00')")).insertId;
  const sword = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Longsword', 1, 3, 1500)")).insertId;
  const rope = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Rope', 5, 10, 100)")).insertId;
  await t.conn.run('INSERT INTO store_stock (store_id, item_id, notes, price_cp, quantity) VALUES (?, ?, ?, 1500, 2), (?, ?, ?, 100, NULL)', [store, sword, '', store, rope, '']);
  cart = (
    await t.conn.run(
      "INSERT INTO carts (character_id, store_id, status, player_note, created_at, submitted_at) VALUES (?, ?, 'submitted', 'For the dragon', '2026-01-01 00:00:00', '2026-01-01 00:05:00')",
      [bryn, store],
    )
  ).insertId;
  swordLine = (await t.conn.run('INSERT INTO cart_items (cart_id, item_id, notes, quantity, unit_price_cp) VALUES (?, ?, ?, 2, 1500)', [cart, sword, ''])).insertId;
  ropeLine = (await t.conn.run('INSERT INTO cart_items (cart_id, item_id, notes, quantity, unit_price_cp) VALUES (?, ?, ?, 3, 100)', [cart, rope, ''])).insertId;
});

describe('cart review', () => {
  it('lists the carts waiting, with what the purse holds after', async () => {
    const page = await dm.get('/dm/carts');
    expect(page.status).toBe(200);
    expect(page.text).toContain('<h3 class="card-title" style="font-size:34px">Bryn</h3>');
    expect(page.text).toContain('at The Rusty Anvil · sent');
    expect(page.text).toContain('“For the dragon”');
    expect(page.text).toContain('Purse: 50 gp → 17 gp after purchase.');
    expect(page.text).toContain('<span id="cart-badge" class="badge">1</span>');
  });

  it('says when nothing waits', async () => {
    await t.conn.run('DELETE FROM carts');
    expect((await dm.get('/dm/carts')).text).toContain('No carts are waiting. Players send them from the shops you open.');
  });

  it('approves: pays from the purse, fills the pack, lowers the stock and logs it all', async () => {
    const seen = await signature();
    const res = await hxPost(dm, `/dm/carts/${cart}/approve`, { seen });
    expect(toastsOf(res)).toEqual([{ message: 'Approved. Bryn paid 33 gp.', kind: 'ok' }]);
    expect(res.text).toContain('<span class="status status-approved">Approved</span>');
    expect(res.text).toContain('<span id="cart-badge" class="badge badge-empty" hx-swap-oob="true"></span>');
    expect(Number(await t.conn.val('SELECT coin_cp FROM characters WHERE id = ?', [bryn]))).toBe(1700);
    expect(await t.conn.all('SELECT item_id, quantity FROM inventory ORDER BY item_id')).toEqual([
      { item_id: 1, quantity: 2 },
      { item_id: 2, quantity: 3 },
    ]);
    expect(await t.conn.all('SELECT quantity FROM store_stock ORDER BY id')).toEqual([{ quantity: 0 }, { quantity: null }]);
    expect(await t.conn.all('SELECT action, item_name, quantity, coin_cp, detail FROM inventory_log ORDER BY id')).toEqual([
      { action: 'purchase', item_name: expect.any(String), quantity: expect.any(Number), coin_cp: 0, detail: 'Bought at The Rusty Anvil' },
      { action: 'purchase', item_name: expect.any(String), quantity: expect.any(Number), coin_cp: 0, detail: 'Bought at The Rusty Anvil' },
      { action: 'purchase', item_name: '', quantity: 0, coin_cp: -3300, detail: 'Paid at The Rusty Anvil' },
    ]);
    // Settled now: a second click is refused.
    expect(toastsOf(await hxPost(dm, `/dm/carts/${cart}/approve`, { seen }))[0]!.message).toBe('That cart has already been handled.');
    expect((await dm.get('/dm/carts')).text).toContain('Recently settled');
  });

  it('charges for a service and logs it, without putting it in the pack', async () => {
    const service = Number(await t.conn.val("SELECT id FROM categories WHERE slug = 'service'"));
    const bath = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Hot bath', ?, 0, 50)", [service])).insertId;
    await t.conn.run("INSERT INTO store_stock (store_id, item_id, notes, price_cp, quantity) VALUES (?, ?, 'With soap', 50, 3)", [store, bath]);
    await t.conn.run("INSERT INTO cart_items (cart_id, item_id, notes, quantity, unit_price_cp) VALUES (?, ?, 'With soap', 2, 50)", [cart, bath]);
    expect((await dm.get('/dm/carts')).text).toContain('<span class="tag tag-sm tag-service">Service</span>');
    const res = await hxPost(dm, `/dm/carts/${cart}/approve`, { seen: await signature() });
    expect(toastsOf(res)).toEqual([{ message: 'Approved. Bryn paid 34 gp.', kind: 'ok' }]);
    expect(Number(await t.conn.val('SELECT coin_cp FROM characters WHERE id = ?', [bryn]))).toBe(1600);
    expect(await t.conn.all('SELECT item_id FROM inventory ORDER BY item_id')).toEqual([{ item_id: 1 }, { item_id: 2 }]);
    expect(await t.conn.val('SELECT quantity FROM store_stock WHERE item_id = ?', [bath])).toBe(1);
    expect(await t.conn.one("SELECT item_name, notes, quantity, coin_cp, detail FROM inventory_log WHERE action = 'service'")).toEqual({
      item_name: 'Hot bath',
      notes: 'With soap',
      quantity: 2,
      coin_cp: 0,
      detail: 'Hired at The Rusty Anvil',
    });
    const history = await dm.get(`/dm/history/${bryn}`);
    expect(history.text).toContain('<span class="delta">2 ×</span>');
    expect(history.text).toContain('Paid for a service<div class="muted small">Hired at The Rusty Anvil</div>');
  });

  it('pays from the party purse while the campaign shares one', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1, purse_cp = 4000');
    await t.conn.run('UPDATE characters SET coin_cp = 0');
    const res = await hxPost(dm, `/dm/carts/${cart}/approve`, { seen: await signature() });
    expect(toastsOf(res)).toEqual([{ message: 'Approved. The party purse paid 33 gp for Bryn’s cart.', kind: 'ok' }]);
    expect(Number(await t.conn.val('SELECT purse_cp FROM campaigns'))).toBe(700);
    expect(await t.conn.one('SELECT party, coin_cp, detail FROM inventory_log WHERE coin_cp <> 0')).toEqual({
      party: 1,
      coin_cp: -3300,
      detail: 'Paid at The Rusty Anvil, for Bryn',
    });
  });

  it('won’t approve a cart that changed since the page showed it, and shows it as it is', async () => {
    const seen = await signature();
    await t.conn.run('UPDATE cart_items SET quantity = 1 WHERE id = ?', [swordLine]);
    const res = await hxPost(dm, `/dm/carts/${cart}/approve`, { seen });
    expect(toastsOf(res)).toEqual([{ message: 'This cart changed since you opened it. Check it again before approving.', kind: 'error' }]);
    expect(res.text).toMatch(new RegExp(`^<article id="cart-${cart}"`));
    expect(res.text).toContain(`id="cq-${swordLine}" type="number" min="0" name="quantity" value="1"`);
    expect(await t.conn.val('SELECT status FROM carts')).toBe('submitted');
  });

  it('refuses a cart the purse can’t cover, or the shelf can’t fill', async () => {
    await t.conn.run('UPDATE characters SET coin_cp = 3000');
    expect(toastsOf(await hxPost(dm, `/dm/carts/${cart}/approve`, { seen: await signature() }))[0]!.message).toBe(
      'Bryn is short 3 gp. Adjust the cart or their purse first.',
    );
    expect((await dm.get('/dm/carts')).text).toContain('Short on coin: purse holds 30 gp, needs 3 gp more.');
    await t.conn.run('UPDATE characters SET coin_cp = 5000');
    await t.conn.run('UPDATE store_stock SET quantity = 1 WHERE item_id = 1');
    expect((await dm.get('/dm/carts')).text).toContain('Only 1 in stock');
    expect(toastsOf(await hxPost(dm, `/dm/carts/${cart}/approve`, { seen: await signature() }))[0]!.message).toBe('Only 1 × Longsword left in stock.');
    await t.conn.run('DELETE FROM store_stock WHERE item_id = 1');
    expect(toastsOf(await hxPost(dm, `/dm/carts/${cart}/approve`, { seen: await signature() }))[0]!.message).toBe(
      'Longsword is no longer sold here. Set its quantity to 0 first.',
    );
    expect(Number(await t.conn.val('SELECT coin_cp FROM characters'))).toBe(5000);
  });

  it('declines, with a note for the player', async () => {
    const res = await hxPost(dm, `/dm/carts/${cart}/decline`, { dm_note: 'Closed for the festival' });
    expect(toastsOf(res)).toEqual([{ message: 'Declined Bryn’s cart.', kind: 'ok' }]);
    expect(res.text).toContain('Your note: “Closed for the festival”');
    expect(await t.conn.one('SELECT status, dm_note FROM carts')).toEqual({ status: 'declined', dm_note: 'Closed for the festival' });
  });

  it('can’t reach another campaign’s cart', async () => {
    await dm.post('/dm/campaigns', { name: 'Second' });
    expect(toastsOf(await hxPost(dm, `/dm/carts/${cart}/decline`))[0]!.message).toBe('No such cart.');
    expect(toastsOf(await hxPost(dm, `/dm/cart-items/${ropeLine}`, { quantity: '1' }))[0]!.message).toBe('That line is gone.');
    expect(await t.conn.val('SELECT status FROM carts')).toBe('submitted');
  });
});

describe('adjusting a cart before approving it', () => {
  it('changes a quantity, keeps it when the field is emptied, and removes the line at 0', async () => {
    let res = await hxPost(dm, `/dm/cart-items/${ropeLine}`, { quantity: '5' });
    expect(res.text).toMatch(new RegExp(`^<article id="cart-${cart}"`));
    expect(Number(await t.conn.val('SELECT quantity FROM cart_items WHERE id = ?', [ropeLine]))).toBe(5);
    await hxPost(dm, `/dm/cart-items/${ropeLine}`, { quantity: '' });
    expect(Number(await t.conn.val('SELECT quantity FROM cart_items WHERE id = ?', [ropeLine]))).toBe(5);
    res = await hxPost(dm, `/dm/cart-items/${ropeLine}`, { quantity: '0' });
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM cart_items'))).toBe(1);
    expect(res.text).not.toContain('Rope');
  });

  it('haggles a price for this cart alone, and puts it back at the listed price', async () => {
    let res = await hxPost(dm, `/dm/cart-items/${swordLine}/price`, { price: '12 gp' });
    expect(toastsOf(res)).toEqual([{ message: 'Longsword now costs 12 gp each, in this cart only.', kind: 'ok' }]);
    expect(res.text).toContain('· listed at 15 gp');
    expect(await t.conn.one('SELECT unit_price_cp, list_price_cp FROM cart_items WHERE id = ?', [swordLine])).toEqual({ unit_price_cp: 1200, list_price_cp: 1500 });
    expect(Number(await t.conn.val('SELECT price_cp FROM store_stock WHERE item_id = 1'))).toBe(1500);

    const approve = await hxPost(dm, `/dm/carts/${cart}/approve`, { seen: await signature() });
    expect(toastsOf(approve)[0]!.message).toBe('Approved. Bryn paid 27 gp.');
    expect(await t.conn.val("SELECT detail FROM inventory_log WHERE item_name = 'Longsword'")).toBe('Bought at The Rusty Anvil, for 12 gp each (listed at 15 gp)');
  });

  it('puts a blank price back at the listed one', async () => {
    await hxPost(dm, `/dm/cart-items/${swordLine}/price`, { price: '12 gp' });
    const res = await hxPost(dm, `/dm/cart-items/${swordLine}/price`, { price: '' });
    expect(toastsOf(res)).toEqual([{ message: 'Longsword is back at its listed price, 15 gp each.', kind: 'ok' }]);
    expect(await t.conn.one('SELECT unit_price_cp, list_price_cp FROM cart_items WHERE id = ?', [swordLine])).toEqual({ unit_price_cp: 1500, list_price_cp: null });
  });

  it('refuses a price it can’t read, and a cart already settled', async () => {
    expect(toastsOf(await hxPost(dm, `/dm/cart-items/${swordLine}/price`, { price: 'a bargain' }))[0]!.message).toBe(
      'Type one price, such as 3 gp, 5 sp or 1 gp 5 sp.',
    );
    await t.conn.run("UPDATE carts SET status = 'declined'");
    expect(toastsOf(await hxPost(dm, `/dm/cart-items/${swordLine}`, { quantity: '1' }))[0]!.message).toBe('That cart has already been handled.');
  });
});
