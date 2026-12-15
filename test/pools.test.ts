import { beforeEach, describe, expect, it } from 'vitest';
import { pledgeShares } from '../src/repo/carts.js';
import { Browser, hxPost, makeApp, setUpDm, toasts, toastsOf, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let bryn: Browser;
let mira: Browser;
let tor: Browser;
const ids: Record<string, number> = {};
let store: number;
let sword: number;
let cart: number;

const coin = async (name: string) => Number(await t.conn.val('SELECT coin_cp FROM characters WHERE id = ?', [ids[name]]));
const pledges = () => t.conn.all('SELECT character_id, amount_cp FROM cart_pledges ORDER BY character_id');

async function signIn(username: string): Promise<Browser> {
  const b = new Browser(t.app);
  await b.post('/login', { username, password: 'adventure' });
  await b.get('/pack');
  return b;
}

/** Post to the Chip in page, giving the message it comes back with. */
async function chip(b: Browser, path: string, form: Record<string, unknown> = {}): Promise<string> {
  const res = await b.post(path, form);
  expect(res.headers.location).toBe('/chip-in');
  return toasts((await b.follow(res)).text)[0]!;
}

async function seen(): Promise<string> {
  const page = await dm.get('/dm/carts');
  return JSON.parse(/hx-vals='([^']*)'/.exec(page.text)![1]!.replaceAll('&quot;', '"')).seen;
}

const approve = async (signature?: string) => toastsOf(await hxPost(dm, `/dm/carts/${cart}/approve`, { seen: signature ?? (await seen()) }))[0]!;
const ask = (on = 1) => hxPost(bryn, `/shop/${store}/pool`, { on });
const submit = () => hxPost(bryn, `/shop/${store}/submit`);

/** Bryn (50 gp) has a 100 gp sword in a cart, at a shop that only lets Bryn in. Mira has 80 gp and Tor 30 gp. */
beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  for (const [name, cp] of [['Bryn', 5000], ['Mira', 8000], ['Tor', 3000]] as const) {
    await dm.post('/dm/party', { name, username: name.toLowerCase(), password: 'adventure' });
    ids[name] = Number(await t.conn.val('SELECT id FROM characters WHERE name = ?', [name]));
    await t.conn.run('UPDATE characters SET coin_cp = ? WHERE id = ?', [cp, ids[name]!]);
  }
  store = (await t.conn.run("INSERT INTO stores (campaign_id, name, is_open, restricted, created_at) VALUES (1, 'The Rusty Anvil', 1, 1, '2026-01-01 00:00:00')")).insertId;
  await t.conn.run('INSERT INTO store_access (store_id, character_id) VALUES (?, ?)', [store, ids.Bryn]);
  const item = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Flametongue', 1, 3, 10000)")).insertId;
  sword = (await t.conn.run("INSERT INTO store_stock (store_id, item_id, notes, price_cp, quantity, restricted) VALUES (?, ?, '', 10000, 3, 1)", [store, item])).insertId;
  await t.conn.run('INSERT INTO stock_viewers (stock_id, character_id) VALUES (?, ?)', [sword, ids.Bryn]);
  bryn = await signIn('bryn');
  mira = await signIn('mira');
  tor = await signIn('tor');
  await hxPost(bryn, `/shop/${store}/add`, { stock_id: sword });
  cart = Number(await t.conn.val('SELECT id FROM carts'));
});

describe('pledgeShares', () => {
  const p = (character_id: number, amount_cp: number) => ({ character_id, name: '', amount_cp, coin_cp: 0 });

  it('charges everyone what they promised while the cart costs at least that', () => {
    expect(pledgeShares(100, [p(1, 60), p(2, 40)]).map((s) => s.pays_cp)).toEqual([60, 40]);
    expect(pledgeShares(500, [p(1, 60)]).map((s) => s.pays_cp)).toEqual([60]);
  });

  it('splits a cheaper cart in proportion, to the copper', () => {
    expect(pledgeShares(50, [p(1, 60), p(2, 40)]).map((s) => s.pays_cp)).toEqual([30, 20]);
    expect(pledgeShares(100, [p(1, 50), p(2, 50), p(3, 50)]).map((s) => s.pays_cp)).toEqual([34, 33, 33]);
    expect(pledgeShares(0, [p(1, 50)]).map((s) => s.pays_cp)).toEqual([0]);
    const big = pledgeShares(1_999_999_999, [p(1, 1_000_000_000), p(2, 1_000_000_000)]);
    expect(big.map((s) => s.pays_cp)).toEqual([1_000_000_000, 999_999_999]);
  });
});

describe('asking the party', () => {
  it('shows the cart to the others only once its player asks, though they can’t use the shop', async () => {
    expect((await mira.get('/chip-in')).text).toContain('Nobody is asking for help');
    const res = await ask();
    expect(toastsOf(res)[0]!.message).toBe('Your party can see this cart now, and chip in.');
    expect(res.text).toContain('Nobody has yet.');
    expect((await mira.get(`/shop/${store}`)).status).toBe(404);
    const page = await mira.get('/chip-in');
    expect(page.text).toContain('Flametongue');
    expect(page.text).toContain('at The Rusty Anvil');
    expect(page.text).toContain('<span id="chip-in-badge" class="badge">1<span class="visually-hidden"> carts to chip in on</span></span>');
    // The one asking can't chip in on their own cart.
    expect((await bryn.get('/chip-in')).text).not.toContain(`action="/chip-in/${cart}"`);
  });

  it('shows the player their own carts asking for help, with a link to the shop and what’s left', async () => {
    expect((await bryn.get('/chip-in')).text).not.toContain('You’re asking for help');
    await ask();
    let page = (await bryn.get('/chip-in')).text;
    expect(page).toContain('You’re asking for help');
    expect(page).toContain(`<a href="/shop/${store}">The Rusty Anvil</a>`);
    expect(page).toContain('Flametongue');
    expect(page).toContain('<span class="price price-lg">100 gp</span>');
    expect(page).toContain('Nobody has chipped in yet.');
    expect(page).toContain('Nobody else is asking for help');
    expect(page).not.toContain('id="chip-in-badge" class="badge">1');

    await chip(mira, `/chip-in/${cart}`, { amount: '60 gp' });
    await chip(tor, `/chip-in/${cart}`, { amount: '15 gp' });
    page = (await bryn.get('/chip-in')).text;
    expect(page).toContain('after 75 gp promised');
    expect(page).toContain('<span class="price price-lg">25 gp</span>');
    expect(page).toMatch(/Mira<\/span>\s*<span class="nowrap">60 gp</);
    expect(page).toMatch(/Tor<\/span>\s*<span class="nowrap">15 gp</);
    // Still there while it's with the DM, and gone once they settle it.
    await submit();
    expect((await bryn.get('/chip-in')).text).toContain('Waiting on DM');
    await approve();
    expect((await bryn.get('/chip-in')).text).not.toContain('You’re asking for help');
  });

  it('leaves a cart off the player’s own list once they stop asking, or the party shares a purse', async () => {
    await ask();
    await ask(0);
    expect((await bryn.get('/chip-in')).text).not.toContain('You’re asking for help');
    await ask();
    await t.conn.run('UPDATE campaigns SET shared_purse = 1');
    expect((await bryn.get('/chip-in')).text).not.toContain('You’re asking for help');
  });

  it('needs something in the cart, and someone to ask', async () => {
    await t.conn.run('DELETE FROM cart_items');
    expect(toastsOf(await ask())[0]!.message).toBe('Add something to your cart first.');
    await t.conn.run('DELETE FROM carts');
    expect(toastsOf(await ask())[0]!.message).toBe('Add something to your cart first.');
    await hxPost(bryn, `/shop/${store}/add`, { stock_id: sword });
    expect((await bryn.get(`/shop/${store}`)).text).toContain('Ask the party to chip in');
    await t.conn.run('UPDATE characters SET user_id = NULL WHERE id <> ?', [ids.Bryn!]);
    expect((await bryn.get(`/shop/${store}`)).text).not.toContain('Ask the party to chip in');
  });

  it('drops what was promised when they stop asking', async () => {
    await ask();
    await chip(mira, `/chip-in/${cart}`, { amount: '20 gp' });
    expect((await bryn.get(`/shop/${store}`)).text).toContain('Stop asking? You’ll lose what your party promised.');
    await ask(0);
    expect(await pledges()).toEqual([]);
    expect((await mira.get('/chip-in')).text).not.toContain('Flametongue');
  });

  it('hides a cart left behind in a shop that closed, except from those who promised it coin', async () => {
    await ask();
    await chip(mira, `/chip-in/${cart}`, { amount: '20 gp' });
    await t.conn.run('UPDATE stores SET is_open = 0');
    expect((await tor.get('/chip-in')).text).not.toContain('Flametongue');
    expect((await mira.get('/chip-in')).text).toContain('Flametongue');
    expect(await chip(mira, `/chip-in/${cart}/withdraw`)).toBe('Took back the 20 gp you promised.');
  });
});

describe('promising coin', () => {
  it('moves nothing, shows the buyer what’s left, and can be changed or taken back', async () => {
    await ask();
    expect(await chip(mira, `/chip-in/${cart}`, { amount: '60 gp' })).toBe(
      'You promised 60 gp toward Bryn’s cart. It stays in your purse until your DM approves.',
    );
    expect(await coin('Mira')).toBe(8000);
    const shop = await bryn.get(`/shop/${store}`);
    expect(shop.text).toContain('<span class="name">Mira</span>');
    expect(shop.text).toContain('You’ll have 10 gp left.');
    expect((await mira.get('/chip-in')).text).toContain('<span id="chip-in-badge" class="badge badge-empty"></span>');
    await chip(mira, `/chip-in/${cart}`, { amount: '25 gp' });
    expect(await pledges()).toEqual([{ character_id: ids.Mira, amount_cp: 2500 }]);
    expect((await bryn.get(`/shop/${store}`)).text).toContain('Your part is 25 gp more than your purse holds.');
    expect(await chip(mira, `/chip-in/${cart}/withdraw`)).toBe('Took back the 25 gp you promised.');
    expect(await pledges()).toEqual([]);
    expect(await chip(mira, `/chip-in/${cart}/withdraw`)).toBe('You haven’t promised anything toward that cart.');
  });

  it('refuses too much, nothing, nonsense, your own cart, and carts not asking', async () => {
    expect(await chip(mira, `/chip-in/${cart}`, { amount: '10 gp' })).toBe('That cart isn’t asking for help any more.');
    expect(await chip(mira, '/chip-in/999', { amount: '10 gp' })).toBe('That cart isn’t asking for help any more.');
    await ask();
    for (const amount of ['', '0', '-5 gp', 'lots', '5 gp or so']) {
      expect(await chip(mira, `/chip-in/${cart}`, { amount })).toMatch(/^Write how much you’ll chip in/);
    }
    expect(await chip(mira, `/chip-in/${cart}`, { amount: '81 gp' })).toBe('You only have 80 gp.');
    expect(await chip(mira, `/chip-in/${cart}`, { amount: '101 gp' })).toBe('Bryn’s cart only needs 100 gp more.');
    expect(await chip(bryn, `/chip-in/${cart}`, { amount: '10 gp' })).toBe('That’s your own cart. You pay whatever the others don’t.');
    await chip(mira, `/chip-in/${cart}`, { amount: '80 gp' });
    expect(await chip(tor, `/chip-in/${cart}`, { amount: '21 gp' })).toBe('Bryn’s cart only needs 20 gp more.');
    await chip(tor, `/chip-in/${cart}`, { amount: '20 gp' });
    expect((await mira.get('/chip-in')).text).toContain('<span class="name muted">Left for Bryn</span><span class="nowrap">0 gp</span>');
  });

  it('is only for the buyer’s own party', async () => {
    await ask();
    const other = (await t.conn.run("INSERT INTO campaigns (owner_user_id, name, created_at) VALUES (1, 'Elsewhere', '2026-01-01 00:00:00')")).insertId;
    await t.conn.run('UPDATE characters SET campaign_id = ? WHERE id = ?', [other, ids.Mira]);
    expect((await mira.get('/chip-in')).text).not.toContain('Flametongue');
    expect(await chip(mira, `/chip-in/${cart}`, { amount: '10 gp' })).toBe('That cart isn’t asking for help any more.');
  });
});

describe('the DM settling a pooled cart', () => {
  beforeEach(async () => {
    await ask();
    await chip(mira, `/chip-in/${cart}`, { amount: '45 gp' });
    await chip(tor, `/chip-in/${cart}`, { amount: '15 gp' });
    await submit();
  });

  it('takes each share from its own purse and the rest from the buyer, and logs it all', async () => {
    const review = (await dm.get('/dm/carts')).text;
    expect(review).toContain('<span class="name muted">Left for Bryn</span><span class="nowrap">40 gp</span>');
    expect(review).toContain('Purse: 50 gp → 10 gp after purchase.');
    expect(await approve()).toEqual({ message: 'Approved. Bryn paid 100 gp, 45 gp of it from Mira and 15 gp from Tor.', kind: 'ok' });
    expect([await coin('Bryn'), await coin('Mira'), await coin('Tor')]).toEqual([1000, 3500, 1500]);
    expect(await t.conn.all('SELECT character_id, quantity FROM inventory')).toEqual([{ character_id: ids.Bryn, quantity: 1 }]);
    expect(await t.conn.all('SELECT character_name, action, coin_cp, detail FROM inventory_log WHERE coin_cp <> 0 ORDER BY id')).toEqual([
      { character_name: 'Mira', action: 'chip_in', coin_cp: -4500, detail: 'To Bryn, for their cart at The Rusty Anvil' },
      { character_name: 'Bryn', action: 'chip_in', coin_cp: 4500, detail: 'From Mira, for the cart at The Rusty Anvil' },
      { character_name: 'Tor', action: 'chip_in', coin_cp: -1500, detail: 'To Bryn, for their cart at The Rusty Anvil' },
      { character_name: 'Bryn', action: 'chip_in', coin_cp: 1500, detail: 'From Tor, for the cart at The Rusty Anvil' },
      { character_name: 'Bryn', action: 'purchase', coin_cp: -10000, detail: 'Paid at The Rusty Anvil' },
    ]);
    expect((await mira.get('/history')).text).toContain('Chipped in<div class="muted small">To Bryn, for their cart at The Rusty Anvil</div>');
    expect((await mira.get('/chip-in')).text).toContain('you paid 45 gp');
    expect((await bryn.get('/pack')).text).toContain('Chipped in: Mira 45 gp, Tor 15 gp');
    expect(await chip(mira, `/chip-in/${cart}/withdraw`)).toBe('Your DM has already settled that cart.');
    expect(await chip(mira, `/chip-in/${cart}`, { amount: '1 gp' })).toBe('That cart isn’t asking for help any more.');
    expect(await coin('Mira')).toBe(3500);
  });

  it('moves no coin when declined', async () => {
    await hxPost(dm, `/dm/carts/${cart}/decline`);
    expect([await coin('Bryn'), await coin('Mira'), await coin('Tor')]).toEqual([5000, 8000, 3000]);
    expect((await mira.get('/chip-in')).text).toContain('you keep your 45 gp');
    // A new cart starts without the party's help.
    await hxPost(bryn, `/shop/${store}/add`, { stock_id: sword });
    expect((await mira.get('/chip-in')).text).not.toContain('Flametongue');
  });

  it('won’t approve shares that changed since the page showed them', async () => {
    const before = await seen();
    await chip(tor, `/chip-in/${cart}`, { amount: '10 gp' });
    expect((await approve(before)).message).toBe('This cart changed since you opened it. Check it again before approving.');
    expect(await coin('Tor')).toBe(3000);
    expect((await approve()).kind).toBe('ok');
    expect(await coin('Tor')).toBe(2000);
  });

  it('moves nothing when someone no longer has what they promised', async () => {
    await t.conn.run('UPDATE characters SET coin_cp = 1000 WHERE id = ?', [ids.Tor]);
    expect((await dm.get('/dm/carts')).text).toContain('Only has 10 gp');
    expect(await approve()).toEqual({
      message: 'Tor promised 15 gp but only has 10 gp. Ask them to change it, or adjust their purse first.',
      kind: 'error',
    });
    expect([await coin('Bryn'), await coin('Mira'), await coin('Tor')]).toEqual([5000, 8000, 1000]);
    expect(await t.conn.val('SELECT COUNT(*) FROM inventory')).toBe(0);
    expect(await t.conn.val('SELECT quantity FROM store_stock')).toBe(3);
  });

  it('still needs the buyer to have their part', async () => {
    await t.conn.run('UPDATE characters SET coin_cp = 3900 WHERE id = ?', [ids.Bryn]);
    expect((await dm.get('/dm/carts')).text).toContain('Short on coin: purse holds 39 gp, needs 1 gp more.');
    expect((await approve()).message).toBe('Bryn is short 1 gp. Adjust the cart or their purse first.');
  });

  it('charges everyone less when the price is haggled below what they promised', async () => {
    const line = Number(await t.conn.val('SELECT id FROM cart_items'));
    const card = await hxPost(dm, `/dm/cart-items/${line}/price`, { price: '40 gp' });
    expect(card.text).toContain('of 45 gp promised, as the cart costs less');
    expect((await approve()).message).toBe('Approved. Bryn paid 40 gp, 30 gp of it from Mira and 10 gp from Tor.');
    expect([await coin('Bryn'), await coin('Mira'), await coin('Tor')]).toEqual([5000, 5000, 2000]);
    expect((await mira.get('/chip-in')).text).toContain('you paid 30 gp');
  });

  it('keeps the promises when the buyer withdraws the cart to change it', async () => {
    await hxPost(bryn, `/shop/${store}/withdraw`);
    expect(await pledges()).toHaveLength(2);
    expect((await mira.get('/chip-in')).text).toContain('Still shopping');
  });
});

describe('a party that shares a purse', () => {
  it('has nothing to chip in on, and drops what was promised when it starts', async () => {
    await ask();
    await chip(mira, `/chip-in/${cart}`, { amount: '20 gp' });
    await submit();
    await dm.post('/dm/campaigns/1/purse', { shared: '1' });
    expect(await pledges()).toEqual([]);
    const page = await mira.get('/chip-in');
    expect(page.text).toContain('Your party shares one purse');
    expect(page.text).not.toContain('Flametongue');
    expect(page.text).not.toContain('chip-in-badge');
    expect((await bryn.get(`/shop/${store}`)).text).not.toContain('asked your party');
    expect(toastsOf(await ask())[0]!.message).toBe('Your party shares one purse, so it already pays for everyone’s carts.');
    expect(await chip(mira, `/chip-in/${cart}`, { amount: '20 gp' })).toBe('Your party shares one purse, so it already pays for everyone’s carts.');
    expect((await approve()).message).toBe('Approved. The party purse paid 100 gp for Bryn’s cart.');
  });

  it('keeps the record of carts settled before it', async () => {
    await ask();
    await chip(mira, `/chip-in/${cart}`, { amount: '60 gp' });
    await submit();
    await approve();
    await dm.post('/dm/campaigns/1/purse', { shared: '1' });
    expect((await mira.get('/chip-in')).text).toContain('you paid 60 gp');
  });
});

it('forgets a character’s promises when they leave the party', async () => {
  await ask();
  await chip(mira, `/chip-in/${cart}`, { amount: '20 gp' });
  await hxPost(dm, `/dm/party/${ids.Mira}/delete`);
  expect(await pledges()).toEqual([]);
});
