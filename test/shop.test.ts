import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, hxPost, makeApp, setUpDm, toastsOf, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let player: Browser;
let bryn: number;
let sela: number;
let store: number;
let sword: number;
let rope: number;

async function addStore(name: string, open = 1): Promise<number> {
  return (await t.conn.run("INSERT INTO stores (campaign_id, name, kind, blurb, is_open, created_at) VALUES (1, ?, 'Shop', 'Mind the anvil', ?, '2026-01-01 00:00:00')", [name, open]))
    .insertId;
}

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
  await dm.post('/dm/party', { name: 'Bryn', username: 'bryn', password: 'adventure' });
  await dm.post('/dm/party', { name: 'Sela' });
  bryn = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
  sela = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Sela'"));
  await t.conn.run('UPDATE characters SET coin_cp = 5000 WHERE id = ?', [bryn]);
  store = await addStore('The Rusty Anvil');
  const swordItem = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Longsword', 1, 3, 1500)")).insertId;
  const ropeItem = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Rope', 5, 10, 100)")).insertId;
  await t.conn.run("INSERT INTO item_tags (item_id, tag) VALUES (?, 'martial')", [swordItem]);
  sword = (await t.conn.run('INSERT INTO store_stock (store_id, item_id, notes, price_cp, quantity) VALUES (?, ?, ?, 1500, 2)', [store, swordItem, ''])).insertId;
  rope = (await t.conn.run('INSERT INTO store_stock (store_id, item_id, notes, price_cp, quantity) VALUES (?, ?, ?, 100, NULL)', [store, ropeItem, ''])).insertId;
  player = new Browser(t.app);
  await player.post('/login', { username: 'bryn', password: 'adventure' });
});

describe('the shops', () => {
  it('opens the first shop open to the player, or says the market is quiet', async () => {
    await addStore('Apothecary', 0);
    expect((await player.get('/shop')).headers.location).toBe(`/shop/${store}`);
    await t.conn.run('UPDATE stores SET is_open = 0');
    const quiet = await player.get('/shop');
    expect(quiet.status).toBe(200);
    expect(quiet.text).toContain('The market is quiet');
  });

  it('keeps a shop closed to those it doesn’t let in', async () => {
    await t.conn.run('UPDATE stores SET restricted = 1');
    await t.conn.run('INSERT INTO store_access (store_id, character_id) VALUES (?, ?)', [store, sela]);
    expect((await player.get(`/shop/${store}`)).status).toBe(404);
  });

  it('sells services, with nothing to carry', async () => {
    const service = Number(await t.conn.val("SELECT id FROM categories WHERE slug = 'service'"));
    const bath = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Hot bath', ?, 0, 50)", [service])).insertId;
    await t.conn.run("INSERT INTO store_stock (store_id, item_id, notes, price_cp, quantity) VALUES (?, ?, '', 50, NULL)", [store, bath]);
    const page = await player.get(`/shop/${store}?cat=service`);
    expect(page.text).toContain('<span class="tag tag-service">Service</span>');
    expect(page.text).toContain('<span>Nothing to carry</span>');
    expect(page.text).not.toContain('Longsword');
  });

  it('shows the wares the player sees, at what they pay there', async () => {
    await t.conn.run('INSERT INTO store_prices (store_id, character_id, price_pct) VALUES (?, ?, 120)', [store, bryn]);
    await t.conn.run('UPDATE store_stock SET restricted = 1 WHERE id = ?', [rope]);
    const page = await player.get(`/shop/${store}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('<h1 class="page-title">The Rusty Anvil</h1>');
    expect(page.text).toContain('“Mind the anvil”');
    expect(page.text).toContain('<span class="price">18 gp</span>');
    expect(page.text).toContain('2 left');
    expect(page.text).not.toContain('Rope');
    expect(page.text).toContain('Nothing here yet. Browse the shelves and add what you need.');
  });

  it('filters by category and tag, redrawing only the wares', async () => {
    const hx = { 'HX-Request': 'true', 'HX-Target': 'div#wares' };
    const weapons = await player.get(`/shop/${store}?cat=weapon`, hx);
    expect(weapons.text).toMatch(/^<div id="wares"/);
    expect(weapons.text).toContain('Longsword');
    expect(weapons.text).not.toContain('<h2 class="card-title">Rope</h2>');
    expect(weapons.text).toContain(`href="/shop/${store}?cat=weapon&amp;tag%5B0%5D=martial"`);
    const tagged = await player.get(`/shop/${store}?tag[0]=martial`, hx);
    expect(tagged.text).not.toContain('<h2 class="card-title">Rope</h2>');
    expect(tagged.text).toContain(`<a class="chip chip-sm" href="/shop/${store}" hx-get="/shop/${store}" hx-target="#wares" hx-swap="outerHTML" hx-push-url="true" aria-current="true">martial</a>`);
    expect((await player.get(`/shop/${store}?tag[]=none`, hx)).text).toContain('Nothing here has all of those tags.');
  });

  it('shows what’s on sale first, at its sale price beside the usual one', async () => {
    await t.conn.run('INSERT INTO store_prices (store_id, character_id, price_pct) VALUES (?, ?, 120)', [store, bryn]);
    expect((await player.get(`/shop/${store}`)).text).not.toContain('On sale');
    await t.conn.run('INSERT INTO stock_on_sale (stock_id, sale_price_cp) VALUES (?, 50)', [rope]);
    let page = (await player.get(`/shop/${store}`)).text;
    expect(page).toContain('<h2 id="on-sale-h">On sale</h2>');
    // Rope is usually listed after the sword, and only once.
    expect(page.indexOf('<h3 class="card-title">Rope</h3>')).toBeGreaterThan(page.indexOf('id="on-sale-h"'));
    expect(page.indexOf('<h3 class="card-title">Rope</h3>')).toBeLessThan(page.indexOf('<h2 class="card-title">Longsword</h2>'));
    expect(page).not.toContain('<h2 class="card-title">Rope</h2>');
    expect(page).toContain('<span class="price">6 sp</span> <span class="price-was">was <s>1 gp 2 sp</s></span>');

    // Featured at its usual price, there's no other to show.
    await t.conn.run('UPDATE stock_on_sale SET sale_price_cp = NULL');
    page = (await player.get(`/shop/${store}`)).text;
    expect(page).toContain('<h3 class="card-title">Rope</h3>');
    expect(page).not.toContain('price-was');

    // The filters cover the sale too, and what's hidden from the player stays hidden.
    expect((await player.get(`/shop/${store}?cat=weapon`)).text).not.toContain('id="on-sale-h"');
    await t.conn.run('UPDATE store_stock SET restricted = 1 WHERE id = ?', [rope]);
    expect((await player.get(`/shop/${store}`)).text).not.toContain('id="on-sale-h"');
  });

  it('is only for players', async () => {
    expect((await dm.get(`/shop/${store}`)).headers.location).toBe('/');
  });
});

describe('the cart', () => {
  beforeEach(async () => {
    await player.get(`/shop/${store}`);
  });

  it('adds wares at what the player pays, up to what’s in stock', async () => {
    await t.conn.run('INSERT INTO store_prices (store_id, character_id, price_pct) VALUES (?, ?, 50)', [store, bryn]);
    let res = await hxPost(player, `/shop/${store}/add`, { stock_id: String(sword) });
    expect(toastsOf(res)).toEqual([{ message: 'Added Longsword to your cart.', kind: 'ok' }]);
    expect(res.text).toMatch(/^<aside id="cart"/);
    expect(res.text).toContain('You’ll have 42 gp 5 sp left.');
    await hxPost(player, `/shop/${store}/add`, { stock_id: String(sword) });
    res = await hxPost(player, `/shop/${store}/add`, { stock_id: String(sword) });
    expect(toastsOf(res)).toEqual([{ message: 'Only 2 × Longsword in stock.', kind: 'error' }]);
    expect(await t.conn.all('SELECT quantity, unit_price_cp FROM cart_items')).toEqual([{ quantity: 2, unit_price_cp: 750 }]);
  });

  it('adds wares on sale at the sale price', async () => {
    await t.conn.run('INSERT INTO store_prices (store_id, character_id, price_pct) VALUES (?, ?, 50)', [store, bryn]);
    await t.conn.run('INSERT INTO stock_on_sale (stock_id, sale_price_cp) VALUES (?, 1000)', [sword]);
    await hxPost(player, `/shop/${store}/add`, { stock_id: String(sword) });
    expect(await t.conn.all('SELECT unit_price_cp FROM cart_items')).toEqual([{ unit_price_cp: 500 }]);
  });

  it('keeps the sale price in a cart sent during the sale, but not once it’s taken back', async () => {
    await t.conn.run('INSERT INTO stock_on_sale (stock_id, sale_price_cp) VALUES (?, 1000)', [sword]);
    await hxPost(player, `/shop/${store}/add`, { stock_id: String(sword) });
    await hxPost(player, `/shop/${store}/submit`);
    await hxPost(dm, `/dm/stock/${sword}/sale`);
    expect(await t.conn.val('SELECT unit_price_cp FROM cart_items')).toBe(1000);
    expect(toastsOf(await hxPost(player, `/shop/${store}/withdraw`))[0]!.message).toBe(
      'Cart withdrawn. You can change it now. Its prices have changed since you sent it.',
    );
    expect(await t.conn.val('SELECT unit_price_cp FROM cart_items')).toBe(1500);
  });

  it('puts a line haggled during a sale back at today’s price once the sale is over and the player changes it', async () => {
    await t.conn.run('INSERT INTO stock_on_sale (stock_id, sale_price_cp) VALUES (?, 1000)', [sword]);
    await hxPost(player, `/shop/${store}/add`, { stock_id: String(sword) });
    await hxPost(player, `/shop/${store}/submit`);
    const line = Number(await t.conn.val('SELECT id FROM cart_items'));
    await hxPost(dm, `/dm/cart-items/${line}/price`, { price: '8 gp' });
    await hxPost(dm, `/dm/stock/${sword}/sale`);
    // The deal stands when the cart comes back, so nothing in it costs more yet.
    expect(toastsOf(await hxPost(player, `/shop/${store}/withdraw`))[0]!.message).toBe('Cart withdrawn. You can change it now.');
    expect(await t.conn.one('SELECT unit_price_cp, list_price_cp FROM cart_items')).toEqual({ unit_price_cp: 800, list_price_cp: 1500 });
    await hxPost(player, `/shop/line/${line}`, { delta: '1' });
    expect(await t.conn.one('SELECT quantity, unit_price_cp, list_price_cp FROM cart_items')).toEqual({ quantity: 2, unit_price_cp: 1500, list_price_cp: null });
  });

  it('refuses wares gone, hidden or sold elsewhere', async () => {
    await t.conn.run('UPDATE store_stock SET restricted = 1 WHERE id = ?', [rope]);
    expect(toastsOf(await hxPost(player, `/shop/${store}/add`, { stock_id: String(rope) }))[0]!.message).toBe('That item is no longer for sale.');
    const other = await addStore('Elsewhere');
    expect(toastsOf(await hxPost(player, `/shop/${other}/add`, { stock_id: String(sword) }))[0]!.message).toBe('That item is not sold here.');
  });

  it('steps a line up and down, and drops it at 0', async () => {
    await hxPost(player, `/shop/${store}/add`, { stock_id: String(rope) });
    const line = Number(await t.conn.val('SELECT id FROM cart_items'));
    let res = await hxPost(player, `/shop/line/${line}`, { delta: '1' });
    expect(res.text).toContain('<output data-count="2" style="min-width:24px;font-size:18px">2</output>');
    expect(res.text).toContain(`data-step-key="line-${line}" data-step-url="/shop/line/${line}"`);
    res = await hxPost(player, `/shop/line/${line}`, { delta: '3' });
    expect(res.text).toContain('<output data-count="5" style="min-width:24px;font-size:18px">5</output>');
    expect(toastsOf(await hxPost(player, `/shop/line/${line}`, { delta: '0' }))[0]!.message).toBe('Change the count by a whole number.');
    res = await hxPost(player, `/shop/line/${line}`, { delta: '-5' });
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM cart_items'))).toBe(0);
    expect(res.text).toContain('Nothing here yet.');
  });

  it('won’t grow a line past the stock, or one no longer for sale', async () => {
    await hxPost(player, `/shop/${store}/add`, { stock_id: String(sword) });
    await hxPost(player, `/shop/${store}/add`, { stock_id: String(sword) });
    const line = Number(await t.conn.val('SELECT id FROM cart_items'));
    expect(toastsOf(await hxPost(player, `/shop/line/${line}`, { delta: '1' }))[0]!.message).toBe('Only 2 in stock.');
    await hxPost(player, `/shop/line/${line}`, { delta: '-1' });
    expect(toastsOf(await hxPost(player, `/shop/line/${line}`, { delta: '2' }))[0]!.message).toBe('Only 2 in stock.');
    await hxPost(player, `/shop/line/${line}`, { delta: '1' });
    await t.conn.run('DELETE FROM store_stock WHERE id = ?', [sword]);
    expect(toastsOf(await hxPost(player, `/shop/line/${line}`, { delta: '1' }))[0]!.message).toBe('That item is no longer for sale.');
    await hxPost(player, `/shop/line/${line}`, { delta: '-1' });
    expect(Number(await t.conn.val('SELECT quantity FROM cart_items'))).toBe(1);
  });

  it('sends the cart to the DM, with the share of prices the player pays, and locks it', async () => {
    expect(toastsOf(await hxPost(player, `/shop/${store}/submit`))[0]!.message).toBe('Add something to your cart first.');
    await t.conn.run('INSERT INTO store_prices (store_id, character_id, price_pct) VALUES (?, ?, 120)', [store, bryn]);
    await hxPost(player, `/shop/${store}/add`, { stock_id: String(rope) });
    const res = await hxPost(player, `/shop/${store}/submit`, { player_note: 'Rope for the cliff' });
    expect(toastsOf(res)).toEqual([{ message: 'Sent to your DM. Coin is only spent once they approve.', kind: 'ok' }]);
    expect(res.text).toContain('Waiting on your DM.');
    expect(res.text).toContain('Your note: “Rope for the cliff”');
    expect(res.text).toContain('Withdraw to make changes');
    expect(await t.conn.one('SELECT status, player_note, price_pct FROM carts')).toEqual({ status: 'submitted', player_note: 'Rope for the cliff', price_pct: 120 });
    expect(toastsOf(await hxPost(player, `/shop/${store}/add`, { stock_id: String(sword) }))[0]!.message).toBe(
      'Your cart is with the DM. Withdraw it to make changes.',
    );
    const line = Number(await t.conn.val('SELECT id FROM cart_items'));
    expect(toastsOf(await hxPost(player, `/shop/line/${line}`, { delta: '1' }))[0]!.message).toBe('Your cart is with the DM. Withdraw it to make changes.');
  });

  it('takes a sent cart back, dropping what’s no longer sold and repricing', async () => {
    await hxPost(player, `/shop/${store}/add`, { stock_id: String(rope) });
    await hxPost(player, `/shop/${store}/add`, { stock_id: String(sword) });
    await hxPost(player, `/shop/${store}/submit`);
    await t.conn.run('DELETE FROM store_stock WHERE id = ?', [rope]);
    await t.conn.run('INSERT INTO store_prices (store_id, character_id, price_pct) VALUES (?, ?, 200)', [store, bryn]);
    const res = await hxPost(player, `/shop/${store}/withdraw`);
    expect(toastsOf(res)).toEqual([
      { message: 'Cart withdrawn. You can change it now. One thing in it is no longer for sale, so it was taken out. Its prices have changed since you sent it.', kind: 'ok' },
    ]);
    expect(await t.conn.all('SELECT unit_price_cp FROM cart_items')).toEqual([{ unit_price_cp: 3000 }]);
    expect(await t.conn.val('SELECT status FROM carts')).toBe('open');
    expect(toastsOf(await hxPost(player, `/shop/${store}/withdraw`))[0]!.message).toBe('There is nothing waiting on the DM.');
  });

  it('pays from the party purse while the party shares one', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1, purse_cp = 1000');
    const res = await hxPost(player, `/shop/${store}/add`, { stock_id: String(sword) });
    expect(res.text).toContain('That’s 5 gp more than the party purse holds.');
    await hxPost(player, `/shop/line/${Number(await t.conn.val('SELECT id FROM cart_items'))}`, { delta: '-1' });
    const rope1 = await hxPost(player, `/shop/${store}/add`, { stock_id: String(rope) });
    expect(rope1.text).toContain('The party purse will have 9 gp left.');
    expect(rope1.text).toContain('It’s paid from the party purse, once your DM approves.');
  });

  it('won’t touch another character’s cart', async () => {
    const cart = (await t.conn.run("INSERT INTO carts (character_id, store_id, status, created_at) VALUES (?, ?, 'open', '2026-01-01 00:00:00')", [sela, store])).insertId;
    const line = (await t.conn.run('INSERT INTO cart_items (cart_id, item_id, notes, quantity, unit_price_cp) VALUES (?, 2, ?, 1, 100)', [cart, ''])).insertId;
    expect(toastsOf(await hxPost(player, `/shop/line/${line}`, { delta: '1' }))[0]!.message).toBe('That line is gone.');
  });
});
